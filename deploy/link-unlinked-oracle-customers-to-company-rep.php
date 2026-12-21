<?php
/**
 * تشغيل مرة واحدة على السيرفر فقط:
 * ربط العملاء المتزامنين من Oracle والذين بلا مندوب بمندوب الشركة (الرمز 1).
 * لا يغيّر أي عميل مربوط بمندوب آخر، ولا يربط عملاء بلا oracle_key.
 *
 * معاينة فقط (افتراضي):
 *   php deploy/link-unlinked-oracle-customers-to-company-rep.php
 *
 * تنفيذ الربط:
 *   php deploy/link-unlinked-oracle-customers-to-company-rep.php --apply
 */
declare(strict_types=1);

$root = dirname(__DIR__);
require_once $root . '/includes/bootstrap.php';

$apply = in_array('--apply', $argv ?? [], true);
$repCode = '1';

$pdo = db();

$hasLinkTable = false;
try {
    $pdo->query('SELECT customer_id FROM crm_customer_sales_rep LIMIT 1');
    $hasLinkTable = true;
} catch (Throwable $e) {
    $hasLinkTable = false;
}

$repSt = $pdo->prepare(
    'SELECT id, code, name_ar, is_active
     FROM crm_sales_rep
     WHERE TRIM(code) = ?
     LIMIT 1'
);
$repSt->execute([$repCode]);
$rep = $repSt->fetch(PDO::FETCH_ASSOC);
if (!$rep) {
    emit_out([
        'ok' => false,
        'error' => 'مندوب الشركة غير موجود: الرمز ' . $repCode,
        'apply' => $apply,
    ]);
    exit(1);
}

$repId = (int) $rep['id'];
if ($repId < 1) {
    emit_out([
        'ok' => false,
        'error' => 'معرّف مندوب الشركة غير صالح',
        'apply' => $apply,
    ]);
    exit(1);
}

$countsBefore = rep_customer_counts($pdo, $hasLinkTable);

$candidatesSql = "
    SELECT c.id, c.code, c.name_ar, IFNULL(c.oracle_key, '') AS oracle_key
    FROM crm_customer c
    WHERE IFNULL(TRIM(c.oracle_key), '') <> ''
      AND (c.sales_rep_id IS NULL OR c.sales_rep_id <= 0)
";
if ($hasLinkTable) {
    $candidatesSql .= "
      AND NOT EXISTS (
          SELECT 1 FROM crm_customer_sales_rep csr WHERE csr.customer_id = c.id
      )
    ";
}
$candidatesSql .= ' ORDER BY c.id';

$candidates = $pdo->query($candidatesSql)->fetchAll(PDO::FETCH_ASSOC);
$candidateCount = count($candidates);

$linked = 0;
$skippedAlreadyOther = 0;
$errors = [];

if ($apply && $candidateCount > 0) {
    $upd = $pdo->prepare(
        'UPDATE crm_customer
         SET sales_rep_id = ?
         WHERE id = ?
           AND (sales_rep_id IS NULL OR sales_rep_id <= 0)'
    );
    $ins = null;
    if ($hasLinkTable) {
        $ins = $pdo->prepare(
            'INSERT IGNORE INTO crm_customer_sales_rep (customer_id, sales_rep_id, sort_order)
             VALUES (?, ?, 0)'
        );
    }

    $pdo->beginTransaction();
    try {
        foreach ($candidates as $row) {
            $customerId = (int) ($row['id'] ?? 0);
            if ($customerId < 1) {
                continue;
            }

            $cur = $pdo->prepare('SELECT sales_rep_id FROM crm_customer WHERE id = ? LIMIT 1');
            $cur->execute([$customerId]);
            $curRep = $cur->fetchColumn();
            if ($curRep !== false && $curRep !== null && (int) $curRep > 0) {
                $skippedAlreadyOther++;
                continue;
            }
            if ($hasLinkTable) {
                $chk = $pdo->prepare(
                    'SELECT COUNT(*) FROM crm_customer_sales_rep WHERE customer_id = ?'
                );
                $chk->execute([$customerId]);
                if ((int) $chk->fetchColumn() > 0) {
                    $skippedAlreadyOther++;
                    continue;
                }
            }

            $upd->execute([$repId, $customerId]);
            if ($upd->rowCount() < 1) {
                $skippedAlreadyOther++;
                continue;
            }
            if ($ins !== null) {
                $ins->execute([$customerId, $repId]);
            }
            $linked++;
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        $errors[] = $e->getMessage();
        $linked = 0;
    }
}

$countsAfter = rep_customer_counts($pdo, $hasLinkTable);
$otherRepDeltas = [];
foreach ($countsBefore as $code => $beforeN) {
    if ((string) $code === $repCode) {
        continue;
    }
    $afterN = (int) ($countsAfter[$code] ?? 0);
    if ($afterN !== (int) $beforeN) {
        $otherRepDeltas[$code] = [
            'before' => (int) $beforeN,
            'after' => $afterN,
        ];
    }
}

$sample = array_slice(array_map(static function (array $r): array {
    return [
        'id' => (int) $r['id'],
        'code' => (string) $r['code'],
        'name_ar' => (string) $r['name_ar'],
        'oracle_key' => (string) $r['oracle_key'],
    ];
}, $candidates), 0, 20);

emit_out([
    'ok' => $errors === [],
    'mode' => $apply ? 'apply' : 'dry-run',
    'company_rep' => [
        'id' => $repId,
        'code' => (string) $rep['code'],
        'name_ar' => (string) $rep['name_ar'],
        'is_active' => (int) ($rep['is_active'] ?? 0),
    ],
    'has_crm_customer_sales_rep' => $hasLinkTable,
    'candidates' => $candidateCount,
    'linked' => $apply ? $linked : 0,
    'skipped_already_linked' => $skippedAlreadyOther,
    'sample_candidates' => $sample,
    'rep_customer_counts_before' => $countsBefore,
    'rep_customer_counts_after' => $countsAfter,
    'other_reps_changed' => $otherRepDeltas,
    'errors' => $errors,
    'note' => $apply
        ? 'تم الربط للمرشحين فقط. العملاء المربوطون بمندوب آخر لم يُمسّوا.'
        : 'معاينة فقط. أعد التشغيل مع --apply لتنفيذ الربط على السيرفر.',
]);
exit($errors === [] ? 0 : 1);

/**
 * @return array<string,int>
 */
function rep_customer_counts(PDO $pdo, bool $hasLinkTable): array
{
    if ($hasLinkTable) {
        $sql = "
            SELECT r.code, COUNT(DISTINCT c.id) AS n
            FROM crm_sales_rep r
            LEFT JOIN crm_customer c
              ON c.sales_rep_id = r.id
              OR EXISTS (
                  SELECT 1
                  FROM crm_customer_sales_rep csr
                  WHERE csr.customer_id = c.id
                    AND csr.sales_rep_id = r.id
              )
            GROUP BY r.id, r.code
            ORDER BY CAST(r.code AS UNSIGNED), r.code
        ";
    } else {
        $sql = "
            SELECT r.code, COUNT(c.id) AS n
            FROM crm_sales_rep r
            LEFT JOIN crm_customer c ON c.sales_rep_id = r.id
            GROUP BY r.id, r.code
            ORDER BY CAST(r.code AS UNSIGNED), r.code
        ";
    }
    $rows = $pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);
    $out = [];
    foreach ($rows as $row) {
        $out[(string) $row['code']] = (int) $row['n'];
    }
    return $out;
}

function emit_out(array $out): void
{
    $json = json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
    if (PHP_SAPI === 'cli') {
        echo $json . PHP_EOL;
        return;
    }
    header('Content-Type: application/json; charset=utf-8');
    echo $json;
}
