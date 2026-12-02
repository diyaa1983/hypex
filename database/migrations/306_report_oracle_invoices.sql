-- فواتير المبيعات Oracle (إجمالي + تفصيلي)
INSERT INTO sys_screen (code, name_ar, screen_type, sort_order)
SELECT 'report_oracle_invoices', 'فواتير المبيعات Oracle', 'report', 257
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM sys_screen WHERE code = 'report_oracle_invoices');

INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
SELECT gp.group_id, s_new.id, 1
FROM sys_screen s_old
INNER JOIN sys_group_permission gp ON gp.screen_id = s_old.id AND gp.allowed = 1
INNER JOIN sys_screen s_new ON s_new.code = 'report_oracle_invoices'
WHERE s_old.code = 'report_oracle_rep_item_sales';

INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
SELECT g.id, s.id, 1
FROM sys_group g
INNER JOIN sys_screen s ON s.code = 'report_oracle_invoices'
WHERE g.code IN ('ADMINS', 'administrators', 'admin');
