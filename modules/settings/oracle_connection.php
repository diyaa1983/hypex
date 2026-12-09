<?php
declare(strict_types=1);

/**
 * إعدادات اتصال Oracle — شاشة مستقلة ضمن إعدادات النظام.
 */

require_once app_path('includes/oracle_pdo.php');

$pdo = db();
$msg = '';
$err = '';
$action = (string) ($_POST['action'] ?? $_GET['action'] ?? '');

if ($action === 'save_config' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    try {
        if (function_exists('verify_csrf') && !verify_csrf($_POST['_csrf'] ?? null)) {
            throw new RuntimeException('انتهت صلاحية الجلسة، أعد المحاولة.');
        }
        $path = oracle_write_local_config([
            'enabled' => isset($_POST['cfg_enabled']),
            'host' => (string) ($_POST['cfg_host'] ?? ''),
            'port' => (int) ($_POST['cfg_port'] ?? 1521),
            'sid' => (string) ($_POST['cfg_sid'] ?? ''),
            'service_name' => (string) ($_POST['cfg_service'] ?? ''),
            'user' => (string) ($_POST['cfg_user'] ?? ''),
            'pass' => (string) ($_POST['cfg_pass'] ?? ''),
            'charset' => (string) ($_POST['cfg_charset'] ?? 'AL32UTF8'),
            'odbc_dsn' => (string) ($_POST['cfg_odbc'] ?? ''),
        ]);
        $msg = "تم حفظ إعداد الاتصال:\n" . $path
            . "\nالحالة: " . (oracle_is_enabled() ? 'مفعّل' : 'غير مفعّل');
        if (!oracle_php_has_oracle_driver()) {
            $msg .= "\nتنبيه: PHP بلا pdo_oci/oci8 — ثبّت Instant Client ثم أعد تشغيل Apache.";
        }
    } catch (Throwable $e) {
        $err = $e->getMessage();
    }
} elseif ($action === 'test') {
    $connInfo = oracle_connect();
    if (!$connInfo['ok']) {
        $err = (string) ($connInfo['message'] ?? 'فشل الاتصال');
    } else {
        $msg = 'نجح الاتصال — المشغّل: ' . ($connInfo['driver'] ?? '') . ' — ' . ($connInfo['message'] ?? '');
        try {
            $one = oracle_query_all($connInfo, 'SELECT USER AS U, BANNER FROM V$VERSION WHERE ROWNUM = 1');
            if ($one) {
                $msg .= ' | USER=' . ($one[0]['U'] ?? $one[0]['u'] ?? '')
                    . ' | ' . ($one[0]['BANNER'] ?? $one[0]['banner'] ?? '');
            }
        } catch (Throwable $e2) {
            /* ignore version probe */
        }
    }
}

$cfg = oracle_config();
$drivers = oracle_php_drivers_status();
$cfgEnabled = oracle_is_enabled();
$cfgPath = (string) ($cfg['_path'] ?? app_path('config/oracle.local.php'));
$savedPass = (string) ($cfg['pass'] ?? '');
$passPlaceholder = is_file($cfgPath) && trim($savedPass) !== '';
$csrf = function_exists('csrf_token') ? csrf_token() : '';
$syncUrl = app_url('index.php?r=oracle_customers_sync');
?>
<div class="card" style="max-width:980px;">
    <h2 style="margin-top:0;">إعدادات اتصال Oracle</h2>
    <p class="muted" style="margin-top:0;">
        إعداد الربط العام مع قاعدة Oracle لهذا السيرفر. مزامنة العملاء وتعيين الجداول من شاشة
        <a href="<?= esc($syncUrl) ?>">تكامل Oracle — العملاء</a>.
    </p>

    <?php if ($msg !== ''): ?>
        <div class="alert alert-success" style="white-space:pre-wrap;"><?= esc($msg) ?></div>
    <?php endif; ?>
    <?php if ($err !== ''): ?>
        <div class="alert alert-error" style="white-space:pre-wrap;"><?= esc($err) ?></div>
    <?php endif; ?>

    <div style="white-space:pre-wrap;padding:0.75rem 1rem;border-radius:10px;margin:0.75rem 0;border:1px solid <?= $cfgEnabled ? '#bbf7d0' : '#fecaca' ?>;background:<?= $cfgEnabled ? '#ecfdf5' : '#fef2f2' ?>;color:<?= $cfgEnabled ? '#166534' : '#991b1b' ?>;">
        <strong>ملف الإعداد</strong><br>
        المسار: <code dir="ltr"><?= esc($cfgPath) ?></code><br>
        الحالة: <?= $cfgEnabled ? 'مفعّل' : 'غير مفعّل' ?>
        <?php if (!$cfgEnabled): ?><br><?= esc(oracle_config_status_message()) ?><?php endif; ?>
    </div>

    <div style="white-space:pre-wrap;padding:0.75rem 1rem;border-radius:10px;margin:0.75rem 0;border:1px solid <?= oracle_php_has_oracle_driver() ? '#bbf7d0' : '#fecaca' ?>;background:<?= oracle_php_has_oracle_driver() ? '#ecfdf5' : '#fef2f2' ?>;color:<?= oracle_php_has_oracle_driver() ? '#166534' : '#991b1b' ?>;">
        <strong>مشغّلات PHP</strong><br>
        pdo_oci: <?= !empty($drivers['pdo_oci']) ? 'موجود' : 'غير محمّل' ?><br>
        oci8: <?= !empty($drivers['oci8']) ? 'موجود' : 'غير محمّل' ?><br>
        pdo_odbc: <?= !empty($drivers['pdo_odbc']) ? 'موجود' : 'غير محمّل' ?>
    </div>

    <h3>إعداد الاتصال</h3>
    <form method="post" class="report-sales-filters" style="margin-bottom:1rem;">
        <input type="hidden" name="action" value="save_config">
        <?php if ($csrf !== ''): ?><input type="hidden" name="_csrf" value="<?= esc($csrf) ?>"><?php endif; ?>
        <input type="hidden" name="cfg_charset" value="<?= esc((string) ($cfg['charset'] ?? 'AL32UTF8')) ?>">
        <div class="form-row" style="flex-wrap:wrap;gap:0.75rem;">
            <label class="field" style="flex:0 0 auto;">
                <span class="field-label">
                    <input type="checkbox" name="cfg_enabled" value="1" <?= !empty($cfg['enabled']) || !is_file($cfgPath) ? 'checked' : '' ?>>
                    مفعّل
                </span>
            </label>
            <label class="field" style="flex:1 1 10rem;">
                <span class="field-label">Host</span>
                <input class="input" name="cfg_host" value="<?= esc((string) ($cfg['host'] ?? '')) ?>" required>
            </label>
            <label class="field" style="flex:0 1 6rem;">
                <span class="field-label">Port</span>
                <input class="input" name="cfg_port" type="number" value="<?= esc((string) ($cfg['port'] ?? 1521)) ?>">
            </label>
            <label class="field" style="flex:1 1 8rem;">
                <span class="field-label">SID</span>
                <input class="input" name="cfg_sid" value="<?= esc((string) ($cfg['sid'] ?? '')) ?>">
            </label>
            <label class="field" style="flex:1 1 8rem;">
                <span class="field-label">Service Name</span>
                <input class="input" name="cfg_service" value="<?= esc((string) ($cfg['service_name'] ?? '')) ?>">
            </label>
            <label class="field" style="flex:1 1 10rem;">
                <span class="field-label">اسم المستخدم</span>
                <input class="input" name="cfg_user" value="<?= esc((string) ($cfg['user'] ?? '')) ?>" required autocomplete="username">
            </label>
            <label class="field" style="flex:1 1 12rem;">
                <span class="field-label">كلمة السر</span>
                <span style="display:flex;align-items:center;gap:.35rem;">
                    <input class="input" id="ora-cfg-pass" type="password" name="cfg_pass" value="<?= esc($savedPass) ?>" autocomplete="current-password" style="flex:1;min-width:0;" <?= $passPlaceholder ? '' : 'required' ?>>
                    <button type="button" class="btn" id="ora-cfg-pass-toggle" title="إظهار / إخفاء كلمة السر" aria-label="إظهار كلمة السر" style="flex:0 0 auto;padding:.45rem .55rem;line-height:0;">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>
                    </button>
                </span>
            </label>
            <label class="field" style="flex:1 1 10rem;">
                <span class="field-label">ODBC DSN</span>
                <input class="input" name="cfg_odbc" value="<?= esc((string) ($cfg['odbc_dsn'] ?? '')) ?>">
            </label>
        </div>
        <div style="margin-top:.85rem;display:flex;flex-wrap:wrap;gap:.5rem;">
            <button class="btn btn-primary" type="submit">حفظ الإعداد على هذا السيرفر</button>
        </div>
    </form>
    <script>
    (function () {
      var input = document.getElementById('ora-cfg-pass');
      var btn = document.getElementById('ora-cfg-pass-toggle');
      if (!input || !btn) return;
      btn.addEventListener('click', function () {
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.setAttribute('aria-label', show ? 'إخفاء كلمة السر' : 'إظهار كلمة السر');
        btn.style.opacity = show ? '1' : '.75';
      });
    })();
    </script>

    <form method="post" style="margin:0 0 1rem;">
        <input type="hidden" name="action" value="test">
        <?php if ($csrf !== ''): ?><input type="hidden" name="_csrf" value="<?= esc($csrf) ?>"><?php endif; ?>
        <button class="btn" type="submit">اختبار الاتصال</button>
        <a class="btn" href="<?= esc($syncUrl) ?>">فتح تكامل العملاء</a>
    </form>
</div>
