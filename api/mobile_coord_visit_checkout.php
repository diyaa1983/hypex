<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/includes/bootstrap.php';
require_once app_path('includes/mobile_auth.php');
require_once app_path('includes/coord_mobile_visit.php');

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if (!is_logged_in() || !mobile_is_context() || !user_in_mobile_group() || $_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(401);
    echo json_encode(['ok' => false, 'error' => 'unauthorized'], JSON_UNESCAPED_UNICODE);
    exit;
}
if (!user_can('m_coord_visit') && !user_is_system_admin()) {
    http_response_code(403);
    echo json_encode(['ok' => false, 'message' => 'لا توجد صلاحية لتسجيل الدخول والخروج.'], JSON_UNESCAPED_UNICODE);
    exit;
}

$body = json_decode((string) file_get_contents('php://input'), true);
$body = is_array($body) ? $body : $_POST;
if (!verify_csrf($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($body['_csrf'] ?? null))) {
    http_response_code(403);
    echo json_encode(['ok' => false, 'message' => 'انتهت صلاحية الجلسة.'], JSON_UNESCAPED_UNICODE);
    exit;
}

$pdo = db();
$uid = (int) (current_user()['id'] ?? 0);
$customerId = (int) ($body['customer_id'] ?? 0);
$method = (string) ($body['method'] ?? 'GPS');
$gps = sal_rep_visit_parse_gps($body);
$reasonIds = is_array($body['no_order_reason_ids'] ?? null)
    ? array_map('intval', $body['no_order_reason_ids'])
    : [];
$result = coord_mobile_checkout($pdo, $uid, $customerId, $method, $gps, $reasonIds);
http_response_code(!empty($result['ok']) ? 200 : 422);
echo json_encode($result, JSON_UNESCAPED_UNICODE);
