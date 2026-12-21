<?php
declare(strict_types=1);

/**
 * تنبيهات العملاء غير المربوطين بمندوب (جرس الترويسة).
 */

function crm_customer_unlinked_notifications_user_can_see(): bool
{
    return user_can('customers');
}

function crm_customer_unlinked_sql_where(string $alias = 'c'): string
{
    $a = preg_replace('/[^a-zA-Z0-9_]/', '', $alias) ?: 'c';
    return '(
      (' . $a . '.sales_rep_id IS NULL OR ' . $a . '.sales_rep_id <= 0)
      AND NOT EXISTS (
        SELECT 1 FROM crm_customer_sales_rep csr
        WHERE csr.customer_id = ' . $a . '.id
      )
    )';
}

function crm_customer_unlinked_notifications_count(PDO $pdo): int
{
    if (!crm_customer_unlinked_notifications_user_can_see()) {
        return 0;
    }
    try {
        $sql = 'SELECT COUNT(*) FROM crm_customer c
                WHERE c.is_active = 1 AND ' . crm_customer_unlinked_sql_where('c');
        return (int) $pdo->query($sql)->fetchColumn();
    } catch (Throwable $e) {
        return 0;
    }
}

/**
 * @return list<array<string,mixed>>
 */
function crm_customer_unlinked_notifications_alerts(PDO $pdo, int $limit = 20): array
{
    if (!crm_customer_unlinked_notifications_user_can_see()) {
        return [];
    }
    $limit = max(1, min(50, $limit));
    try {
        $sql = "SELECT c.id, c.code, c.name_ar, IFNULL(c.oracle_key, '') AS oracle_key
                FROM crm_customer c
                WHERE c.is_active = 1 AND " . crm_customer_unlinked_sql_where('c') . "
                ORDER BY c.id DESC
                LIMIT " . $limit;
        $rows = $pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable $e) {
        return [];
    }
    $out = [];
    $listUrl = function_exists('app_url')
        ? app_url('index.php?r=customers&sales_rep_id=-1')
        : '/customers/list?sales_rep_id=-1';
    foreach ($rows as $row) {
        $id = (int) ($row['id'] ?? 0);
        if ($id < 1) {
            continue;
        }
        $editUrl = function_exists('app_url')
            ? app_url('index.php?r=customers&action=edit&id=' . $id)
            : ('/customers/' . $id);
        $out[] = [
            'id' => $id,
            'customer_code' => (string) ($row['code'] ?? ''),
            'customer_name' => (string) ($row['name_ar'] ?? ''),
            'oracle_key' => (string) ($row['oracle_key'] ?? ''),
            'url' => $editUrl,
            'list_url' => $listUrl,
            'urgency_label' => 'غير مربوط بمندوب',
            'type_label' => 'عميل بلا مندوب',
        ];
    }
    return $out;
}
