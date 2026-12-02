const db = require("./src/db");
(async () => {
  try {
    await db.query("INSERT INTO sys_screen (code, name_ar, screen_type, sort_order) SELECT ?, ?, \"report\", 255 FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM sys_screen WHERE code = ?)", ["report_oracle_rep_cat_totals", "مجاميع الفئات Oracle", "report_oracle_rep_cat_totals"]);
    await db.query("INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed) SELECT gp.group_id, s_new.id, 1 FROM sys_screen s_old INNER JOIN sys_group_permission gp ON gp.screen_id = s_old.id AND gp.allowed = 1 INNER JOIN sys_screen s_new ON s_new.code = ? WHERE s_old.code = ?", ["report_oracle_rep_cat_totals", "report_oracle_rep_item_sales"]);
    await db.query("INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed) SELECT g.id, s.id, 1 FROM sys_group g INNER JOIN sys_screen s ON s.code = ? WHERE g.code IN (\"ADMINS\", \"administrators\", \"admin\")", ["report_oracle_rep_cat_totals"]);
    console.log("OK", await db.query("SELECT id, code, name_ar FROM sys_screen WHERE code = ?", ["report_oracle_rep_cat_totals"]));
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { try { await db.pool.end(); } catch (_) {} }
})();
