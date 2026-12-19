<?php
declare(strict_types=1);

/**
 * أعمار الذمم من Oracle (قراءة فقط من ACCINV.GLVODMF).
 * لا يمس تقرير أعمار الذمم المحلي (sal_receivables_aging_report).
 */

require_once app_path('includes/oracle_statement.php');
require_once app_path('includes/sal_receivables_aging_report.php');
require_once app_path('includes/oracle_customer_sync.php');

function oracle_receivables_aging_account_of(array $party): string
{
    $accountNo = trim((string) ($party['oracle_key'] ?? ''));
    if ($accountNo === '') {
        $accountNo = preg_replace('/\D+/', '', (string) ($party['code'] ?? '')) ?? '';
    }
    if ($accountNo === '' || !preg_match('/^\d+$/', $accountNo)) {
        return '';
    }

    return $accountNo;
}

/**
 * @return list<array<string,mixed>>
 */

/**
 * تحويل MAN_NUM (Oracle) إلى معرفات مندوبي هايبكس عبر رمز البطاقة.
 * خاص بتقرير أعمار الذمم Oracle فقط.
 *
 * @return list<int>
 */
function oracle_receivables_aging_hypex_rep_ids_for_man(PDO $pdo, int $manNum): array
{
    if ($manNum < 1) {
        return [];
    }
    $want = (string) $manNum;
    $ids = [];
    try {
        $rows = $pdo->query('SELECT id, code FROM crm_sales_rep WHERE is_active = 1')->fetchAll(PDO::FETCH_ASSOC) ?: [];
    } catch (Throwable $e) {
        try {
            $rows = $pdo->query('SELECT id, code FROM crm_sales_rep')->fetchAll(PDO::FETCH_ASSOC) ?: [];
        } catch (Throwable $e2) {
            return [];
        }
    }
    foreach ($rows as $r) {
        $code = trim((string) ($r['code'] ?? ''));
        $digits = preg_replace('/\D+/', '', $code) ?? '';
        if ($code === $want || $digits === $want || ((int) $digits === $manNum && $digits !== '')) {
            $id = (int) ($r['id'] ?? 0);
            if ($id > 0) {
                $ids[$id] = $id;
            }
        }
    }

    return array_values($ids);
}


/**
 * @param mixed $raw
 * @return list<int>
 */
function oracle_receivables_aging_id_list($raw): array
{
    if ($raw === null || $raw === '' || $raw === 0 || $raw === '0') {
        return [];
    }
    if (!is_array($raw)) {
        $raw = [$raw];
    }
    $out = [];
    foreach ($raw as $v) {
        $n = (int) $v;
        if ($n > 0) {
            $out[$n] = $n;
        }
    }

    return array_values($out);
}

function oracle_receivables_aging_list_customers(PDO $pdo, $customerId, $salesRepId): array
{
    try {
        oracle_customer_schema_ensure($pdo);
    } catch (Throwable $e) {
        //
    }

    $sql = "SELECT c.id, c.code, c.name_ar, c.oracle_key, c.sales_rep_id,
                   r.name_ar AS sales_rep_name
            FROM crm_customer c
            LEFT JOIN crm_sales_rep r ON r.id = c.sales_rep_id
            WHERE c.is_active = 1
              AND (
                (c.oracle_key IS NOT NULL AND TRIM(c.oracle_key) <> '')
                OR c.code LIKE '112%'
              )";
    $params = [];
    $customerIds = oracle_receivables_aging_id_list($customerId);
    $manNums = oracle_receivables_aging_id_list($salesRepId);
    if ($customerIds !== []) {
        $ph = implode(',', array_fill(0, count($customerIds), '?'));
        $sql .= " AND c.id IN ($ph)";
        foreach ($customerIds as $cid) {
            $params[] = $cid;
        }
    }
    if ($manNums !== []) {
        // sales_rep_id = MAN_NUM من قائمة Oracle.
        // نفلتر بربط العميل الحالي في هايبكس (مندوب أساسي أو متعدد)،
        // ثم نحسب كل ذمم حساب Oracle للعميل (حتى لو نشأت مع مندوب سابق).
        $repIds = [];
        foreach ($manNums as $man) {
            foreach (oracle_receivables_aging_hypex_rep_ids_for_man($pdo, (int) $man) as $rid) {
                $rid = (int) $rid;
                if ($rid > 0) {
                    $repIds[$rid] = $rid;
                }
            }
        }
        $repIds = array_values($repIds);
        if ($repIds === []) {
            return [];
        }
        $ph = implode(',', array_fill(0, count($repIds), '?'));
        $sql .= " AND (
            c.sales_rep_id IN ($ph)
            OR EXISTS (
              SELECT 1 FROM crm_customer_sales_rep csr
              WHERE csr.customer_id = c.id AND csr.sales_rep_id IN ($ph)
            )
        )";
        foreach ($repIds as $rid) {
            $params[] = $rid;
        }
        foreach ($repIds as $rid) {
            $params[] = $rid;
        }
    }
    $sql .= ' ORDER BY c.name_ar';
    $st = $pdo->prepare($sql);
    $st->execute($params);

    return $st->fetchAll(PDO::FETCH_ASSOC) ?: [];
}

/**
 * @param list<string> $accounts
 * @return array<string, list<array{date:string,debit:float,credit:float,ref_no:string,description:string,txn_type:string}>>
 */
function oracle_receivables_aging_fetch_movements_by_account(array $accounts, string $asOf): array
{
    $out = [];
    $accounts = array_values(array_unique(array_filter(
        array_map('strval', $accounts),
        static fn(string $a): bool => $a !== '' && preg_match('/^\d+$/', $a) === 1
    )));
    if ($accounts === [] || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $asOf)) {
        return $out;
    }
    if (!oracle_is_enabled()) {
        return $out;
    }
    $conn = oracle_connect();
    if (!($conn['ok'] ?? false)) {
        return $out;
    }

    $sc = oracle_statement_cfg();
    $own = oracle_stmt_q($sc['owner']);
    $tbl = oracle_stmt_q($sc['table']);
    $accCol = oracle_stmt_q($sc['acc']);
    $dt = oracle_stmt_q($sc['date']);
    $side = oracle_stmt_q($sc['side']);
    $amt = oracle_stmt_q($sc['amount']);
    $num = oracle_stmt_q($sc['num']);
    $rem = oracle_stmt_q($sc['remark']);
    $type = oracle_stmt_q($sc['type']);
    $flag = oracle_stmt_q($sc['flag']);
    $srl = oracle_stmt_q($sc['srl']);
    $fromTbl = $own . '.' . $tbl;
    $debitSide = (int) $sc['debit_side'];
    $creditSide = (int) $sc['credit_side'];

    $chunks = array_chunk($accounts, 200);
    foreach ($chunks as $chunk) {
        $bind = ['as_of' => $asOf];
        $ph = [];
        foreach ($chunk as $i => $acc) {
            $k = 'a' . $i;
            $ph[] = ':' . $k;
            $bind[$k] = $acc;
            if (!isset($out[$acc])) {
                $out[$acc] = [];
            }
        }
        $inList = implode(',', $ph);
        $sql = 'SELECT ' . $accCol . ' AS ACC_NO,
                       ' . $num . ' AS DOC_NO,
                       ' . $dt . ' AS TRN_DATE,
                       ' . $rem . ' AS DESCRIPTION,
                       ' . $side . ' AS SIDE,
                       ' . $amt . ' AS AMOUNT,
                       ' . $type . ' AS DOC_TYPE,
                       ' . $flag . ' AS DOC_FLAG
                FROM ' . $fromTbl . '
                WHERE ' . $accCol . ' IN (' . $inList . ')
                  AND ' . $dt . ' <= TO_DATE(:as_of, \'YYYY-MM-DD\')
                ORDER BY ' . $accCol . ', ' . $dt . ', ' . $num . ', NVL(' . $srl . ', 0)';
        try {
            $rows = oracle_query_all($conn, $sql, $bind);
        } catch (Throwable $e) {
            $sql2 = 'SELECT ' . $accCol . ' AS ACC_NO,
                            ' . $num . ' AS DOC_NO,
                            ' . $dt . ' AS TRN_DATE,
                            ' . $rem . ' AS DESCRIPTION,
                            ' . $side . ' AS SIDE,
                            ' . $amt . ' AS AMOUNT,
                            ' . $type . ' AS DOC_TYPE,
                            ' . $flag . ' AS DOC_FLAG
                     FROM ' . $fromTbl . '
                     WHERE ' . $accCol . ' IN (' . $inList . ')
                       AND ' . $dt . ' <= TO_DATE(:as_of, \'YYYY-MM-DD\')
                     ORDER BY ' . $accCol . ', ' . $dt . ', ' . $num;
            try {
                $rows = oracle_query_all($conn, $sql2, $bind);
            } catch (Throwable $e2) {
                continue;
            }
        }

        foreach ($rows as $r) {
            $accNo = trim(oracle_statement_row_val($r, 'ACC_NO'));
            if ($accNo === '') {
                continue;
            }
            $sideV = (int) (float) oracle_statement_row_val($r, 'SIDE');
            $signed = 0.0;
            foreach (['AMOUNT', 'Amount', 'amount'] as $ak) {
                if (array_key_exists($ak, $r)) {
                    $signed = (float) oracle_statement_cell_str($r[$ak]);
                    break;
                }
            }
            $amount = abs($signed);
            $debit = 0.0;
            $credit = 0.0;
            if ($sideV === $debitSide) {
                $debit = $amount;
            } elseif ($sideV === $creditSide) {
                $credit = $amount;
            } elseif ($signed >= 0) {
                $debit = $amount;
            } else {
                $credit = $amount;
            }
            $flagV = (int) (float) oracle_statement_row_val($r, 'DOC_FLAG');
            $typeV = (int) (float) oracle_statement_row_val($r, 'DOC_TYPE');
            $remark = oracle_statement_clean_description(oracle_statement_row_val($r, 'DESCRIPTION'));
            $docLabel = oracle_statement_doc_type_label($flagV, $typeV, $remark);
            $desc = $remark !== '' ? $remark : $docLabel;
            $out[$accNo][] = [
                'date' => oracle_statement_normalize_date(oracle_statement_row_val($r, 'TRN_DATE')),
                'debit' => $debit,
                'credit' => $credit,
                'ref_no' => oracle_statement_row_val($r, 'DOC_NO'),
                'description' => $desc,
                'txn_type' => $docLabel !== '' ? $docLabel : 'حركة',
            ];
        }
    }

    return $out;
}

/**
 * @param list<array{date:string,debit:float,credit:float,ref_no:string,description:string,txn_type:string}> $movements
 * @return array{d0_30:float,d31_60:float,d61_90:float,d90_plus:float,total:float,detail_lines:list<array<string,mixed>>,balance:float}
 */
function oracle_receivables_aging_buckets_from_movements(array $movements, string $asOf): array
{
    $eps = crm_party_statement_amount_epsilon();
    $openItems = [];
    $balance = 0.0;

    // ترتيب زمني صريح قبل FIFO (تاريخ ثم رقم المستند)
    usort($movements, static function (array $a, array $b): int {
        $da = (string) ($a['date'] ?? '');
        $db = (string) ($b['date'] ?? '');
        if ($da !== $db) {
            return strcmp($da, $db);
        }

        return strcmp((string) ($a['ref_no'] ?? ''), (string) ($b['ref_no'] ?? ''));
    });

    // نفس منطق الأعمار المحلي: كل المدين ثم كل الدائن FIFO من تاريخ الحركة حتى as_of
    foreach ($movements as $row) {
        $debit = (float) ($row['debit'] ?? 0);
        if ($debit > $eps) {
            $balance += $debit;
            $openItems[] = [
                'date' => (string) ($row['date'] ?? ''),
                'remaining' => $debit,
                'ref_no' => (string) ($row['ref_no'] ?? ''),
                'description' => (string) ($row['description'] ?? ''),
                'txn_type' => (string) ($row['txn_type'] ?? ''),
            ];
        }
    }
    foreach ($movements as $row) {
        $credit = (float) ($row['credit'] ?? 0);
        if ($credit > $eps) {
            $balance -= $credit;
            sal_receivables_aging_apply_credit($credit, $openItems);
        }
    }

    $aged = sal_receivables_aging_buckets_from_open($openItems, $asOf);
    $aged = sal_receivables_aging_align_with_ledger_balance($aged, $balance, $asOf);
    $aged['balance'] = round($balance, 6);

    return $aged;
}

/**
 * @param array{customer_id?:int,sales_rep_id?:int,as_of?:string,mode?:string} $filters
 * @return array{
 *   ok:bool,
 *   message:string,
 *   mode:string,
 *   as_of:string,
 *   summary_rows:list<array<string,mixed>>,
 *   detail_groups:list<array<string,mixed>>,
 *   totals:array{d0_30:float,d31_60:float,d61_90:float,d90_plus:float,total:float,balance_due:float},
 *   customer_count:int
 * }
 */
function oracle_report_receivables_aging_build(PDO $pdo, array $filters): array
{
    $customerId = $filters['customer_ids'] ?? ($filters['customer_id'] ?? 0);
    $salesRepId = $filters['sales_rep_ids'] ?? ($filters['sales_rep_id'] ?? 0);
    $asOf = trim((string) ($filters['as_of'] ?? ''));
    $mode = strtolower(trim((string) ($filters['mode'] ?? 'summary')));
    if ($mode !== 'detail') {
        $mode = 'summary';
    }

    $emptyTotals = sal_receivables_aging_empty_buckets();
    $emptyTotals['balance_due'] = 0.0;
    unset($emptyTotals['total']);
    $empty = [
        'ok' => true,
        'message' => '',
        'mode' => $mode,
        'as_of' => $asOf,
        'summary_rows' => [],
        'detail_groups' => [],
        'totals' => $emptyTotals,
        'customer_count' => 0,
    ];

    if ($asOf === '' || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $asOf)) {
        $empty['ok'] = false;
        $empty['message'] = 'تاريخ التقرير غير صالح.';

        return $empty;
    }
    if (!oracle_is_enabled()) {
        $empty['ok'] = false;
        $empty['message'] = oracle_config_status_message();

        return $empty;
    }
    $conn = oracle_connect();
    if (!($conn['ok'] ?? false)) {
        $empty['ok'] = false;
        $empty['message'] = (string) ($conn['message'] ?? 'تعذر الاتصال بـ Oracle.');

        return $empty;
    }

    $customers = oracle_receivables_aging_list_customers($pdo, $customerId, $salesRepId);
    if ($customers === []) {
        $empty['message'] = 'لا يوجد عملاء مرتبطون بـ Oracle وفق الفلاتر.';

        return $empty;
    }

    $accByCust = [];
    $accounts = [];
    foreach ($customers as $cust) {
        $acc = oracle_receivables_aging_account_of($cust);
        if ($acc === '') {
            continue;
        }
        $cid = (int) ($cust['id'] ?? 0);
        $accByCust[$cid] = $acc;
        $accounts[] = $acc;
    }
    if ($accounts === []) {
        $empty['ok'] = false;
        $empty['message'] = 'لا يوجد رقم حساب Oracle للعملاء المحددين.';

        return $empty;
    }

    $byAcc = oracle_receivables_aging_fetch_movements_by_account($accounts, $asOf);

    $summaryRows = [];
    $detailGroups = [];
    $totals = sal_receivables_aging_empty_buckets();
    $totals['balance_due'] = 0.0;
    unset($totals['total']);

    foreach ($customers as $cust) {
        $cid = (int) ($cust['id'] ?? 0);
        $acc = $accByCust[$cid] ?? '';
        if ($acc === '') {
            continue;
        }
        $movements = $byAcc[$acc] ?? [];
        $aged = oracle_receivables_aging_buckets_from_movements($movements, $asOf);
        $balanceDue = (float) ($aged['balance'] ?? 0);
        if (!sal_report_receivables_has_balance_due($balanceDue)) {
            continue;
        }

        $repLabel = sal_report_receivables_rep_label($cust);
        $custName = (string) ($cust['name_ar'] ?? '');
        $row = [
            'customer_id' => $cid,
            'customer_name' => $custName,
            'customer_code' => (string) ($cust['code'] ?? ''),
            'oracle_account' => $acc,
            'sales_rep_name' => $repLabel,
            'customer_display' => sal_report_receivables_customer_with_rep($custName, $repLabel),
            'd0_30' => $aged['d0_30'],
            'd31_60' => $aged['d31_60'],
            'd61_90' => $aged['d61_90'],
            'd90_plus' => $aged['d90_plus'],
            'total' => $balanceDue,
            'ledger_balance' => $balanceDue,
        ];
        $summaryRows[] = $row;

        if ($mode === 'detail') {
            $linesTotal = 0.0;
            foreach ($aged['detail_lines'] as $ln) {
                $linesTotal += (float) ($ln['amount'] ?? 0);
            }
            $detailGroups[] = [
                'customer_id' => $cid,
                'customer_name' => $custName,
                'sales_rep_name' => $repLabel,
                'customer_display' => $row['customer_display'],
                'oracle_account' => $acc,
                'lines' => $aged['detail_lines'],
                'd0_30' => $aged['d0_30'],
                'd31_60' => $aged['d31_60'],
                'd61_90' => $aged['d61_90'],
                'd90_plus' => $aged['d90_plus'],
                'total' => $balanceDue,
                'lines_total' => round($linesTotal, 6),
            ];
        }

        $totals['d0_30'] += $aged['d0_30'];
        $totals['d31_60'] += $aged['d31_60'];
        $totals['d61_90'] += $aged['d61_90'];
        $totals['d90_plus'] += $aged['d90_plus'];
        $totals['balance_due'] += $balanceDue;
    }

    $totals['total'] = $totals['balance_due'];

    return [
        'ok' => true,
        'message' => '',
        'mode' => $mode,
        'as_of' => $asOf,
        'summary_rows' => $summaryRows,
        'detail_groups' => $detailGroups,
        'totals' => $totals,
        'customer_count' => count($summaryRows),
    ];
}
