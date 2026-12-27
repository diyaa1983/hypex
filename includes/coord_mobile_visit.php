<?php
declare(strict_types=1);

/**
 * دخول وخروج الزيارة على الهاتف.
 * المنسق يكتب على جولة المنسق، والمندوب — إن مُنحت له الشاشة — يكتب على زيارة المندوب.
 */

require_once app_path('includes/sal_rep_visit.php');
require_once app_path('includes/sal_rep_route.php');
require_once app_path('includes/crm_sales_rep_schema.php');
require_once app_path('includes/sal_invoice_gps.php');
require_once app_path('includes/sql_migration.php');

function coord_mobile_ensure_schema(PDO $pdo): void
{
    static $done = false;
    if ($done) {
        return;
    }
    $done = true;
    try {
        sql_migration_run_file($pdo, 'database/migrations/309_crm_coordinator.sql');
        sql_migration_run_file($pdo, 'database/migrations/310_m_coord_visit_screens.sql');
    } catch (Throwable $e) {
        error_log('coord_mobile_ensure_schema: ' . $e->getMessage());
    }
    try {
        $pdo->query('SELECT checkout_method FROM sal_coord_route_line LIMIT 1');
    } catch (Throwable $e) {
        try {
            $pdo->exec(
                "ALTER TABLE sal_coord_route_line
                 ADD COLUMN checkout_method VARCHAR(20) NULL DEFAULT NULL AFTER checkin_method"
            );
        } catch (Throwable $e2) {
            // already added
        }
    }
}

function coord_mobile_can_visit(): bool
{
    return user_is_system_admin()
        || user_can('m_coord_visit')
        || user_can('m_coord_route_today');
}

/** @return array{kind:string,id:int,name:string}|null */
function coord_mobile_actor(PDO $pdo, int $userId): ?array
{
    if ($userId < 1) {
        return null;
    }
    coord_mobile_ensure_schema($pdo);
    try {
        $st = $pdo->prepare(
            'SELECT u.coordinator_id, u.sales_rep_id, c.name_ar AS coordinator_name
             FROM sys_user u
             LEFT JOIN crm_coordinator c ON c.id = u.coordinator_id
             WHERE u.id = ? LIMIT 1'
        );
        $st->execute([$userId]);
        $row = $st->fetch(PDO::FETCH_ASSOC) ?: [];
    } catch (Throwable $e) {
        return null;
    }
    $coordId = (int) ($row['coordinator_id'] ?? 0);
    if ($coordId > 0) {
        return [
            'kind' => 'coordinator',
            'id' => $coordId,
            'name' => (string) ($row['coordinator_name'] ?? ''),
        ];
    }
    $repId = crm_sales_rep_id_for_user($pdo, $userId);
    if ($repId !== null && $repId > 0) {
        $name = '';
        try {
            $st = $pdo->prepare('SELECT name_ar FROM crm_sales_rep WHERE id = ? LIMIT 1');
            $st->execute([$repId]);
            $name = (string) ($st->fetchColumn() ?: '');
        } catch (Throwable $e) {
            $name = '';
        }

        return ['kind' => 'sales_rep', 'id' => $repId, 'name' => $name];
    }

    return null;
}

function coord_mobile_fmt_time(?string $value): string
{
    $value = trim((string) $value);
    if ($value === '') {
        return '';
    }
    $ts = strtotime($value);

    return $ts ? date('H:i', $ts) : $value;
}

/**
 * @return array{route_date:string,actor:?array,customers:list<array<string,mixed>>,open_customer_id:int}
 */
function coord_mobile_today(PDO $pdo, int $userId, ?string $date = null): array
{
    $date = $date && preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) ? $date : date('Y-m-d');
    $actor = coord_mobile_actor($pdo, $userId);
    $empty = [
        'route_date' => $date,
        'actor' => $actor,
        'customers' => [],
        'open_customer_id' => 0,
    ];
    if ($actor === null) {
        return $empty;
    }
    if ($actor['kind'] === 'sales_rep') {
        return coord_mobile_today_rep($pdo, $actor, $date);
    }

    return coord_mobile_today_coord($pdo, $actor, $date);
}

/** @param array{kind:string,id:int,name:string} $actor */
function coord_mobile_today_coord(PDO $pdo, array $actor, string $date): array
{
    $customers = [];
    $openId = 0;
    try {
        $st = $pdo->prepare(
            'SELECT l.id, l.customer_id, l.sort_order, l.visit_checkin_at, l.visit_checkout_at,
                    l.checkin_method, l.checkout_method,
                    c.code, c.name_ar, c.phone, c.latitude, c.longitude
             FROM sal_coord_route r
             INNER JOIN sal_coord_route_line l ON l.route_id = r.id
             INNER JOIN crm_customer c ON c.id = l.customer_id
             WHERE r.coordinator_id = ? AND r.route_date = ? AND r.is_active = 1
             ORDER BY l.sort_order, l.id'
        );
        $st->execute([(int) $actor['id'], $date]);
        $rows = $st->fetchAll(PDO::FETCH_ASSOC) ?: [];
    } catch (Throwable $e) {
        $rows = [];
    }

    $byCustomer = [];
    foreach ($rows as $row) {
        $cid = (int) ($row['customer_id'] ?? 0);
        if ($cid < 1) {
            continue;
        }
        $byCustomer[$cid] = $row;
    }
    foreach ($byCustomer as $cid => $row) {
        $item = coord_mobile_customer_public($row);
        $customers[] = $item;
        if ($item['status'] === 'open') {
            $openId = $cid;
        }
    }

    return [
        'route_date' => $date,
        'actor' => $actor,
        'customers' => $customers,
        'open_customer_id' => $openId,
    ];
}

/** @param array{kind:string,id:int,name:string} $actor */
function coord_mobile_today_rep(PDO $pdo, array $actor, string $date): array
{
    $data = sal_rep_route_customers_for_date($pdo, (int) $actor['id'], $date);
    $customers = [];
    $openId = 0;
    foreach ($data['customers'] as $c) {
        $cid = (int) ($c['id'] ?? 0);
        $visit = coord_mobile_rep_latest_visit($pdo, (int) $actor['id'], $cid, $date);
        $row = [
            'customer_id' => $cid,
            'code' => (string) ($c['code'] ?? ''),
            'name_ar' => (string) ($c['name'] ?? ''),
            'phone' => '',
            'latitude' => $c['latitude'] ?? null,
            'longitude' => $c['longitude'] ?? null,
            'sort_order' => (int) ($c['sort_order'] ?? 0),
            'visit_checkin_at' => $visit['visit_checkin_at'] ?? null,
            'visit_checkout_at' => $visit['visit_checkout_at'] ?? null,
            'checkin_method' => $visit['checkin_method'] ?? null,
            'checkout_method' => $visit['checkout_method'] ?? null,
        ];
        $item = coord_mobile_customer_public($row);
        $customers[] = $item;
        if ($item['status'] === 'open') {
            $openId = $cid;
        }
    }

    return [
        'route_date' => $date,
        'actor' => $actor,
        'customers' => $customers,
        'open_customer_id' => $openId,
    ];
}

/** @return array<string,mixed> */
function coord_mobile_rep_latest_visit(PDO $pdo, int $repId, int $customerId, string $date): array
{
    try {
        $st = $pdo->prepare(
            'SELECT l.visit_checkin_at, l.visit_checkout_at, l.checkin_method, l.checkout_method
             FROM sal_rep_route_line l
             INNER JOIN sal_rep_route r ON r.id = l.route_id
             WHERE r.sales_rep_id = ? AND r.route_date = ? AND l.customer_id = ?
             ORDER BY l.id DESC LIMIT 1'
        );
        $st->execute([$repId, $date, $customerId]);
        $row = $st->fetch(PDO::FETCH_ASSOC);

        return is_array($row) ? $row : [];
    } catch (Throwable $e) {
        return [];
    }
}

/** @param array<string,mixed> $row */
function coord_mobile_customer_public(array $row): array
{
    $checkin = trim((string) ($row['visit_checkin_at'] ?? ''));
    $checkout = trim((string) ($row['visit_checkout_at'] ?? ''));
    $status = 'pending';
    if ($checkin !== '' && $checkout === '') {
        $status = 'open';
    } elseif ($checkin !== '' && $checkout !== '') {
        $status = 'done';
    }
    $lat = $row['latitude'] ?? null;
    $lng = $row['longitude'] ?? null;
    $hasGps = $lat !== null && $lat !== '' && $lng !== null && $lng !== ''
        && sal_invoice_gps_coords_valid((float) $lat, (float) $lng);

    return [
        'customer_id' => (int) ($row['customer_id'] ?? 0),
        'code' => (string) ($row['code'] ?? ''),
        'name' => (string) ($row['name_ar'] ?? ''),
        'phone' => (string) ($row['phone'] ?? ''),
        'has_gps' => $hasGps,
        'status' => $status,
        'checkin_at' => $checkin !== '' ? $checkin : null,
        'checkout_at' => $checkout !== '' ? $checkout : null,
        'checkin_time' => coord_mobile_fmt_time($checkin),
        'checkout_time' => coord_mobile_fmt_time($checkout),
        'checkin_method' => (string) ($row['checkin_method'] ?? ''),
        'checkout_method' => (string) ($row['checkout_method'] ?? ''),
    ];
}

/**
 * @param array{lat:?float,lng:?float,accuracy:?float} $gps
 * @return array<string,mixed>
 */
function coord_mobile_checkin(PDO $pdo, int $userId, int $customerId, string $method, array $gps): array
{
    $actor = coord_mobile_actor($pdo, $userId);
    if ($actor === null) {
        return ['ok' => false, 'message' => 'الحساب غير مربوط بمنسق أو مندوب.'];
    }
    if ($actor['kind'] === 'sales_rep') {
        return sal_rep_visit_checkin($pdo, (int) $actor['id'], $customerId, $method, $gps, $userId);
    }

    return coord_mobile_coord_checkin($pdo, (int) $actor['id'], $customerId, $method, $gps);
}

/**
 * @param array{lat:?float,lng:?float,accuracy:?float} $gps
 * @param list<int> $noOrderReasonIds
 * @return array<string,mixed>
 */
function coord_mobile_checkout(
    PDO $pdo,
    int $userId,
    int $customerId,
    string $method,
    array $gps,
    array $noOrderReasonIds = []
): array {
    $actor = coord_mobile_actor($pdo, $userId);
    if ($actor === null) {
        return ['ok' => false, 'message' => 'الحساب غير مربوط بمنسق أو مندوب.'];
    }
    if ($actor['kind'] === 'sales_rep') {
        return sal_rep_visit_checkout(
            $pdo,
            (int) $actor['id'],
            $customerId,
            $method,
            $gps,
            null,
            $noOrderReasonIds,
            $userId
        );
    }

    return coord_mobile_coord_checkout($pdo, (int) $actor['id'], $customerId, $method, $gps);
}

/** @param array{lat:?float,lng:?float,accuracy:?float} $gps */
function coord_mobile_coord_checkin(PDO $pdo, int $coordinatorId, int $customerId, string $method, array $gps): array
{
    coord_mobile_ensure_schema($pdo);
    $method = strtoupper(trim($method)) === 'MANUAL' ? 'MANUAL' : 'GPS';
    $today = date('Y-m-d');
    $line = coord_mobile_coord_line($pdo, $coordinatorId, $customerId, $today);
    if ($line === null) {
        return ['ok' => false, 'message' => 'هذا العميل ليس ضمن جولة اليوم.'];
    }
    if (!empty($line['visit_checkin_at']) && empty($line['visit_checkout_at'])) {
        return ['ok' => false, 'message' => 'يوجد دخول مفتوح لهذا العميل. أكمل الخروج أولاً.'];
    }

    $open = coord_mobile_coord_open_other($pdo, $coordinatorId, $customerId, $today);
    if ($open !== null) {
        return [
            'ok' => false,
            'message' => 'سجّل الخروج من العميل «' . $open . '» أولاً قبل الدخول لعميل آخر.',
        ];
    }

    $gate = coord_mobile_gps_gate($pdo, $customerId, $method, $gps, 'الدخول');
    if (!$gate['ok']) {
        return $gate;
    }

    $lineId = (int) $line['id'];
    if (!empty($line['visit_checkin_at']) && !empty($line['visit_checkout_at'])) {
        $ins = $pdo->prepare(
            'INSERT INTO sal_coord_route_line (route_id, customer_id, sort_order)
             VALUES (?, ?, ?)'
        );
        $ins->execute([(int) $line['route_id'], $customerId, (int) ($line['sort_order'] ?? 0)]);
        $lineId = (int) $pdo->lastInsertId();
    }

    $now = date('Y-m-d H:i:s');
    $pdo->prepare(
        'UPDATE sal_coord_route_line SET
            visit_checkin_at = ?, visit_checkout_at = NULL,
            checkin_method = ?, checkout_method = NULL,
            checkin_lat = ?, checkin_lng = ?,
            checkout_lat = NULL, checkout_lng = NULL
         WHERE id = ?'
    )->execute([$now, $method, $gps['lat'], $gps['lng'], $lineId]);

    return [
        'ok' => true,
        'message' => 'تم تسجيل الدخول الساعة ' . date('H:i', strtotime($now)) . '.',
        'checkin_at' => $now,
    ];
}

/** @param array{lat:?float,lng:?float,accuracy:?float} $gps */
function coord_mobile_coord_checkout(PDO $pdo, int $coordinatorId, int $customerId, string $method, array $gps): array
{
    coord_mobile_ensure_schema($pdo);
    $method = strtoupper(trim($method)) === 'MANUAL' ? 'MANUAL' : 'GPS';
    $today = date('Y-m-d');
    $line = coord_mobile_coord_open_line($pdo, $coordinatorId, $customerId, $today);
    if ($line === null) {
        return ['ok' => false, 'message' => 'لا يوجد دخول مفتوح لهذا العميل.'];
    }

    $gate = coord_mobile_gps_gate($pdo, $customerId, $method, $gps, 'الخروج');
    if (!$gate['ok']) {
        return $gate;
    }

    $now = date('Y-m-d H:i:s');
    $pdo->prepare(
        'UPDATE sal_coord_route_line SET
            visit_checkout_at = ?, checkout_method = ?,
            checkout_lat = ?, checkout_lng = ?
         WHERE id = ?'
    )->execute([$now, $method, $gps['lat'], $gps['lng'], (int) $line['id']]);

    return [
        'ok' => true,
        'message' => 'تم تسجيل الخروج الساعة ' . date('H:i', strtotime($now)) . '.',
        'checkout_at' => $now,
    ];
}

/** @return array<string,mixed>|null */
function coord_mobile_coord_line(PDO $pdo, int $coordinatorId, int $customerId, string $date): ?array
{
    $st = $pdo->prepare(
        'SELECT l.*
         FROM sal_coord_route_line l
         INNER JOIN sal_coord_route r ON r.id = l.route_id
         WHERE r.coordinator_id = ? AND r.route_date = ? AND r.is_active = 1 AND l.customer_id = ?
         ORDER BY l.id DESC LIMIT 1'
    );
    $st->execute([$coordinatorId, $date, $customerId]);
    $row = $st->fetch(PDO::FETCH_ASSOC);

    return is_array($row) ? $row : null;
}

/** @return array<string,mixed>|null */
function coord_mobile_coord_open_line(PDO $pdo, int $coordinatorId, int $customerId, string $date): ?array
{
    $st = $pdo->prepare(
        'SELECT l.*
         FROM sal_coord_route_line l
         INNER JOIN sal_coord_route r ON r.id = l.route_id
         WHERE r.coordinator_id = ? AND r.route_date = ? AND r.is_active = 1 AND l.customer_id = ?
           AND l.visit_checkin_at IS NOT NULL AND l.visit_checkout_at IS NULL
         ORDER BY l.id DESC LIMIT 1'
    );
    $st->execute([$coordinatorId, $date, $customerId]);
    $row = $st->fetch(PDO::FETCH_ASSOC);

    return is_array($row) ? $row : null;
}

function coord_mobile_coord_open_other(PDO $pdo, int $coordinatorId, int $customerId, string $date): ?string
{
    $st = $pdo->prepare(
        'SELECT c.name_ar
         FROM sal_coord_route_line l
         INNER JOIN sal_coord_route r ON r.id = l.route_id
         INNER JOIN crm_customer c ON c.id = l.customer_id
         WHERE r.coordinator_id = ? AND r.route_date = ? AND r.is_active = 1
           AND l.visit_checkin_at IS NOT NULL AND l.visit_checkout_at IS NULL
           AND l.customer_id <> ?
         ORDER BY l.visit_checkin_at DESC LIMIT 1'
    );
    $st->execute([$coordinatorId, $date, $customerId]);
    $name = $st->fetchColumn();

    return $name !== false && $name !== null && (string) $name !== '' ? (string) $name : null;
}

/**
 * @param array{lat:?float,lng:?float,accuracy:?float} $gps
 * @return array<string,mixed>
 */
function coord_mobile_gps_gate(PDO $pdo, int $customerId, string $method, array $gps, string $actionLabel): array
{
    if ($gps['lat'] === null || $gps['lng'] === null) {
        return ['ok' => false, 'message' => 'تعذّر قراءة موقع الهاتف. فعّل الموقع ثم أعد المحاولة.'];
    }
    if ($method !== 'GPS') {
        return ['ok' => true];
    }
    if (!sal_rep_visit_geofence_setting_enabled($pdo)) {
        return ['ok' => true];
    }
    $distance = sal_rep_visit_distance_to_customer($pdo, $customerId, $gps['lat'], $gps['lng']);
    if ($distance === null) {
        return ['ok' => true];
    }
    if (!sal_rep_visit_within_geofence($distance, $pdo)) {
        $radius = (int) sal_rep_visit_radius_m($pdo);

        return [
            'ok' => false,
            'suggest_manual' => true,
            'distance_m' => round($distance, 1),
            'visit_radius_m' => $radius,
            'message' => 'أنت خارج حدود العميل عند ' . $actionLabel . ' (' . round($distance) . ' م / المسموح ' . $radius . ' م). يمكن التسجيل يدوياً مع حفظ موقعك.',
        ];
    }

    return ['ok' => true];
}
