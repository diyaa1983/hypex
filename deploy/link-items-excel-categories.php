<?php
/**
 * تشغيل مرة واحدة على السيرفر فقط:
 * ربط inv_item.category_id بفئات النظام (Bleach / Deterganet / Dishwashing / Hand Wash / Others)
 * حسب خريطة excelItemCategories — بدون أي تعديل على كود التقارير.
 *
 *   php deploy/link-items-excel-categories.php
 */
declare(strict_types=1);

$root = dirname(__DIR__);
require_once $root . '/includes/bootstrap.php';

$excelPath = $root . '/hypex-node/src/sales/excelItemCategories.js';
if (!is_file($excelPath)) {
    fwrite(STDERR, "excelItemCategories.js not found\n");
    exit(1);
}

$js = file_get_contents($excelPath);
if ($js === false) {
    fwrite(STDERR, "cannot read excel map\n");
    exit(1);
}

preg_match_all(
    "/\\['([^']*)'\\s*,\\s*'([^']*)'\\s*,\\s*'([^']*)'\\]/",
    $js,
    $m,
    PREG_SET_ORDER
);
if ($m === []) {
    fwrite(STDERR, "no excel rows parsed\n");
    exit(1);
}

$byBarcode = [];
$bySku = [];
foreach ($m as $row) {
    $sku = trim((string) $row[1]);
    $barcode = trim((string) $row[2]);
    $cat = trim((string) $row[3]);
    if ($cat === '') {
        continue;
    }
    if ($barcode !== '') {
        $byBarcode[$barcode] = $cat;
    }
    if ($sku !== '' && !isset($bySku[$sku])) {
        $bySku[$sku] = $cat;
    }
}

$needed = ['Bleach', 'Deterganet', 'Dishwashing', 'Hand Wash', 'Others'];
$pdo = db();
$catIds = [];
foreach ($needed as $name) {
    $st = $pdo->prepare(
        'SELECT id FROM inv_item_category WHERE LOWER(TRIM(name_ar)) = LOWER(?) LIMIT 1'
    );
    $st->execute([$name]);
    $id = (int) ($st->fetchColumn() ?: 0);
    if ($id < 1) {
        $codeSt = $pdo->query('SELECT IFNULL(MAX(id), 0) + 1 FROM inv_item_category');
        $code = (string) ((int) $codeSt->fetchColumn());
        try {
            $ins = $pdo->prepare(
                'INSERT INTO inv_item_category (code, name_ar, is_active) VALUES (?, ?, 1)'
            );
            $ins->execute([$code, $name]);
        } catch (Throwable $e) {
            $ins2 = $pdo->prepare('INSERT INTO inv_item_category (name_ar, is_active) VALUES (?, 1)');
            $ins2->execute([$name]);
        }
        $id = (int) $pdo->lastInsertId();
    }
    $catIds[strtolower($name)] = $id;
}

$items = $pdo->query(
    "SELECT id, sku, barcode, IFNULL(oracle_key, '') AS oracle_key, category_id FROM inv_item"
)->fetchAll(PDO::FETCH_ASSOC);

$updated = 0;
$already = 0;
$unmatched = 0;
$byCat = [];
$upd = $pdo->prepare('UPDATE inv_item SET category_id = ? WHERE id = ?');

foreach ($items as $it) {
    $sku = trim((string) ($it['sku'] ?? ''));
    $barcode = trim((string) ($it['barcode'] ?? ''));
    $okey = trim((string) ($it['oracle_key'] ?? ''));
    $catName = '';
    if ($barcode !== '' && isset($byBarcode[$barcode])) {
        $catName = $byBarcode[$barcode];
    } elseif ($okey !== '' && isset($byBarcode[$okey])) {
        $catName = $byBarcode[$okey];
    } elseif ($sku !== '' && isset($byBarcode[$sku])) {
        $catName = $byBarcode[$sku];
    } elseif ($sku !== '' && isset($bySku[$sku])) {
        $catName = $bySku[$sku];
    } elseif ($barcode !== '' && isset($bySku[$barcode])) {
        $catName = $bySku[$barcode];
    }
    if ($catName === '') {
        $unmatched++;
        continue;
    }
    $cid = $catIds[strtolower($catName)] ?? 0;
    if ($cid < 1) {
        $unmatched++;
        continue;
    }
    $byCat[$catName] = ($byCat[$catName] ?? 0) + 1;
    if ((int) ($it['category_id'] ?? 0) === $cid) {
        $already++;
        continue;
    }
    $upd->execute([$cid, (int) $it['id']]);
    $updated++;
}

$out = [
    'ok' => true,
    'updated' => $updated,
    'already' => $already,
    'unmatched' => $unmatched,
    'total' => count($items),
    'by_cat' => $byCat,
    'note' => 'data only — reports untouched',
];

if (PHP_SAPI === 'cli') {
    echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT) . PHP_EOL;
} else {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
}
