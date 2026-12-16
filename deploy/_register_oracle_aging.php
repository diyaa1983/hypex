<?php
declare(strict_types=1);
/**
 * تسجيل شاشة أعمار الذمم Oracle في sys_screen + صلاحيات ADMINS
 * يُستدعى من UPDATE-oracle-aging-on-server.bat على السيرفر.
 */
$root = dirname(__DIR__);
require_once $root . '/includes/bootstrap.php';

$pdo = db();
$code = 'report_oracle_receivables_aging';
$name = 'أعمار الذمم Oracle';

$st = $pdo->prepare('SELECT id FROM sys_screen WHERE code = ? LIMIT 1');
$st->execute([$code]);
$id = (int) ($st->fetchColumn() ?: 0);

if ($id < 1) {
    $max = (int) $pdo->query('SELECT IFNULL(MAX(sort_order), 0) FROM sys_screen')->fetchColumn();
    $ins = $pdo->prepare(
        'INSERT INTO sys_screen (code, name_ar, screen_type, sort_order) VALUES (?, ?, ?, ?)'
    );
    $ins->execute([$code, $name, 'report', max($max + 1, 250)]);
    $st->execute([$code]);
    $id = (int) ($st->fetchColumn() ?: 0);
    echo "created screen id=$id\n";
} else {
    $upd = $pdo->prepare('UPDATE sys_screen SET name_ar = ? WHERE id = ?');
    $upd->execute([$name, $id]);
    echo "screen exists id=$id\n";
}

if ($id > 0) {
    // صلاحيات من كشف Oracle وكأعمار الذمم + ADMINS
    $pdo->prepare(
        'INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
         SELECT gp.group_id, ?, 1
         FROM sys_screen s_old
         INNER JOIN sys_group_permission gp ON gp.screen_id = s_old.id AND gp.allowed = 1
         WHERE s_old.code IN (?, ?)'
    )->execute([$id, 'report_oracle_customer_statement', 'report_receivables_aging']);

    $pdo->prepare(
        'INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
         SELECT g.id, ?, 1 FROM sys_group g
         WHERE g.code IN (?, ?, ?)'
    )->execute([$id, 'ADMINS', 'administrators', 'admin']);

    echo "permissions synced\n";
}

echo "DONE\n";
