<?php
declare(strict_types=1);

require_once app_path('includes/coord_mobile_visit.php');

if (!coord_mobile_can_visit()) {
    http_response_code(403);
    echo '<div class="m-alert m-alert--error">لا توجد صلاحية لهذه الشاشة.</div>';
    return;
}

$pdo = db();
$uid = (int) (current_user()['id'] ?? 0);
$date = trim((string) ($_GET['date'] ?? date('Y-m-d')));
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
    $date = date('Y-m-d');
}
$today = coord_mobile_today($pdo, $uid, $date);
$actor = $today['actor'];
$customers = $today['customers'];
$canAct = $date === date('Y-m-d') && (user_can('m_coord_visit') || user_is_system_admin());
$jsV = is_file(app_path('assets/mobile/coord-visit.js'))
    ? (string) filemtime(app_path('assets/mobile/coord-visit.js'))
    : '';
?>
<div class="m-coord-visit" id="coord-visit-root"
     data-date="<?= esc($date) ?>"
     data-can-act="<?= $canAct ? '1' : '0' ?>"
     data-csrf="<?= esc(csrf_token()) ?>"
     data-checkin="<?= esc(app_url('api/mobile_coord_visit_checkin.php')) ?>"
     data-checkout="<?= esc(app_url('api/mobile_coord_visit_checkout.php')) ?>"
     data-ping="<?= esc(app_url('api/user_location_ping.php')) ?>">
    <div class="m-card">
        <h2 class="m-coord-title">جولة اليوم</h2>
        <p class="muted m-coord-sub">
            <?php if ($actor): ?>
                <?= esc($actor['kind'] === 'coordinator' ? 'المنسق' : 'المندوب') ?>:
                <strong><?= esc($actor['name'] !== '' ? $actor['name'] : '—') ?></strong>
                —
            <?php endif; ?>
            التاريخ: <strong dir="ltr"><?= esc($date) ?></strong>
            — العملاء: <strong><?= count($customers) ?></strong>
        </p>
        <p class="muted m-coord-hint">سجّل الدخول عند الوصول والخروج عند المغادرة. يُحفظ الوقت والموقع، ويُرسل الموقع للتتبع طالما الصفحة مفتوحة.</p>
        <p class="m-coord-track" id="coord-track-status">التتبع: بانتظار الموقع…</p>
    </div>

    <?php if ($actor === null): ?>
        <div class="m-alert m-alert--error">الحساب غير مربوط بمنسق أو مندوب.</div>
    <?php elseif ($customers === []): ?>
        <div class="m-alert m-alert--ok">لا توجد جولة معتمدة لهذا التاريخ.</div>
    <?php else: ?>
        <div class="m-coord-list">
            <?php foreach ($customers as $i => $c): ?>
                <?php
                $status = (string) ($c['status'] ?? 'pending');
                $statusLabel = $status === 'open' ? 'داخل العميل' : ($status === 'done' ? 'تمت الزيارة' : 'لم تبدأ');
                ?>
                <article class="m-card m-coord-card" data-customer-id="<?= (int) $c['customer_id'] ?>" data-status="<?= esc($status) ?>">
                    <div class="m-coord-card-head">
                        <span class="m-coord-ord"><?= $i + 1 ?></span>
                        <div>
                            <div class="m-coord-name"><?= esc((string) $c['name']) ?></div>
                            <div class="muted m-coord-meta">
                                <code><?= esc((string) $c['code']) ?></code>
                                <?= !empty($c['has_gps']) ? ' — موقع العميل محدد' : ' — بدون موقع محفوظ للعميل' ?>
                            </div>
                        </div>
                        <span class="m-coord-status m-coord-status--<?= esc($status) ?>"><?= esc($statusLabel) ?></span>
                    </div>
                    <div class="m-coord-times">
                        <span>الدخول: <strong dir="ltr"><?= esc($c['checkin_time'] !== '' ? (string) $c['checkin_time'] : '—') ?></strong></span>
                        <span>الخروج: <strong dir="ltr"><?= esc($c['checkout_time'] !== '' ? (string) $c['checkout_time'] : '—') ?></strong></span>
                    </div>
                    <?php if ($canAct): ?>
                        <div class="m-coord-actions">
                            <?php if ($status !== 'open'): ?>
                                <button type="button" class="m-btn m-btn--primary" data-act="in">تسجيل الدخول</button>
                            <?php endif; ?>
                            <?php if ($status === 'open'): ?>
                                <button type="button" class="m-btn m-btn--secondary" data-act="out">تسجيل الخروج</button>
                            <?php endif; ?>
                        </div>
                    <?php endif; ?>
                    <p class="m-coord-msg" hidden></p>
                </article>
            <?php endforeach; ?>
        </div>
    <?php endif; ?>
</div>
<script src="<?= esc(app_url('assets/mobile/coord-visit.js')) ?><?= $jsV !== '' ? '?v=' . esc($jsV) : '' ?>" defer></script>
