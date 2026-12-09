-- شاشة إعدادات اتصال Oracle ضمن إعدادات النظام
INSERT INTO sys_screen (code, name_ar, screen_type, sort_order)
SELECT 'oracle_settings', 'إعدادات اتصال Oracle', 'screen', 525
WHERE NOT EXISTS (SELECT 1 FROM sys_screen WHERE code = 'oracle_settings');

INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
SELECT gp.group_id, s_new.id, 1
FROM sys_screen s_new
INNER JOIN sys_screen s_old ON s_old.code IN ('settings', 'oracle_customers_sync')
INNER JOIN sys_group_permission gp ON gp.screen_id = s_old.id AND gp.allowed = 1
WHERE s_new.code = 'oracle_settings';

INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
SELECT g.id, s.id, 1
FROM sys_group g
CROSS JOIN sys_screen s
WHERE s.code = 'oracle_settings'
  AND g.code IN ('ADMINS', 'administrators', 'admin');
