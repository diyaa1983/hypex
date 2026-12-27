<?php
declare(strict_types=1);

$base = defined('APP_URL_BASE') ? rtrim((string) APP_URL_BASE, '/') : '';
header('Location: ' . $base . '/coordinators', true, 302);
exit;
