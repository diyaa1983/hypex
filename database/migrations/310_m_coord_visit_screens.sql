-- شاشات هاتف الزيارة: تظهر في صلاحيات تطبيق الموبايل ويمكن منحها لأي مجموعة

INSERT INTO sys_screen (code, name_ar, screen_type, sort_order)
SELECT 'm_coord_route_today', 'جولة اليوم — زيارة', 'screen', 3100
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM sys_screen WHERE code = 'm_coord_route_today');

INSERT INTO sys_screen (code, name_ar, screen_type, sort_order)
SELECT 'm_coord_visit', 'دخول وخروج عند العميل', 'screen', 3110
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM sys_screen WHERE code = 'm_coord_visit');

UPDATE sys_screen SET name_ar = 'جولة اليوم — زيارة' WHERE code = 'm_coord_route_today';
UPDATE sys_screen SET name_ar = 'دخول وخروج عند العميل' WHERE code = 'm_coord_visit';

INSERT IGNORE INTO sys_user_group (user_id, group_id)
SELECT u.id, g.id
FROM sys_user u
INNER JOIN sys_group g ON g.code = 'MOBILE'
WHERE u.coordinator_id IS NOT NULL AND u.coordinator_id > 0;

INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
SELECT g.id, s.id, 1
FROM sys_group g
INNER JOIN sys_screen s ON s.code IN ('m_home', 'm_coord_route_today', 'm_coord_visit')
WHERE g.code IN ('ADMINS', 'administrators', 'admin', 'COORDINATORS');
