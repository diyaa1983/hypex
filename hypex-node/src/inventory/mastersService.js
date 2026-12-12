'use strict';

const db = require('../db');
const companyDecimals = require('../lib/companyDecimals');
const sysAuditLog = require('../system/sysAuditLog');

async function safeQuery(sql, params = []) {
  try {
    return await db.query(sql, params);
  } catch (e) {
    console.error('inventory masters', e.message);
    throw e;
  }
}

async function tableHasColumn(table, column) {
  try {
    await db.query(`SELECT \`${column}\` FROM \`${table}\` LIMIT 1`);
    return true;
  } catch {
    return false;
  }
}

/* ── Warehouses ── */
async function listWarehouses({ q = '' } = {}) {
  const params = [];
  let where = '1=1';
  if (q) {
    where += ` AND (w.name_ar LIKE ? OR IFNULL(w.code,'') LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }
  return safeQuery(
    `SELECT w.id, w.code, w.name_ar, w.is_active
     FROM inv_warehouse w
     WHERE ${where}
     ORDER BY w.id DESC LIMIT 300`,
    params
  );
}

async function getWarehouse(id) {
  const rows = await safeQuery(`SELECT * FROM inv_warehouse WHERE id = ? LIMIT 1`, [Number(id)]);
  return rows[0] || null;
}

async function saveWarehouse(payload, userId = null) {
  const id = Number(payload.id || 0);
  let code = String(payload.code || '').trim();
  const name = String(payload.name_ar || '').trim();
  if (!name) return { ok: false, error: 'اسم المستودع مطلوب.' };

  // رقم المستودع أرقام فقط (مثال: 1)
  if (code && !/^[0-9]+$/.test(code)) {
    return { ok: false, error: 'رقم المستودع يجب أن يكون رقماً فقط (مثال: 1).' };
  }
  if (!code) {
    let nextNo = 1;
    try {
      const maxRows = await safeQuery(
        `SELECT IFNULL(MAX(CAST(code AS UNSIGNED)), 0) AS m
         FROM inv_warehouse
         WHERE code REGEXP '^[0-9]+$'`
      );
      nextNo = Number(maxRows[0]?.m || 0) + 1;
    } catch {
      const maxId = await safeQuery(`SELECT IFNULL(MAX(id), 0) AS m FROM inv_warehouse`);
      nextNo = Number(maxId[0]?.m || 0) + 1;
    }
    code = String(nextNo);
  }
  // تطبيع: بدون أصفار بادئة زائدة باستثناء 0
  code = String(Number(code));

  const dup = id
    ? await safeQuery(`SELECT id FROM inv_warehouse WHERE code = ? AND id <> ? LIMIT 1`, [code, id])
    : await safeQuery(`SELECT id FROM inv_warehouse WHERE code = ? LIMIT 1`, [code]);
  if (dup[0]) return { ok: false, error: 'رقم المستودع مستخدم مسبقاً.' };

  if (id > 0) {
    await safeQuery(`UPDATE inv_warehouse SET code = ?, name_ar = ? WHERE id = ?`, [code, name, id]);
    await sysAuditLog.auditSafe(sysAuditLog.logWarehouse('update', { id, code, name_ar: name }, userId));
    return { ok: true, id, message: 'تم تحديث المستودع.' };
  }
  const [result] = await db.getPool().execute(
    `INSERT INTO inv_warehouse (code, name_ar, is_active) VALUES (?,?,1)`,
    [code, name]
  );
  const newWhId = Number(result.insertId);
  await sysAuditLog.auditSafe(sysAuditLog.logWarehouse('create', { id: newWhId, code, name_ar: name }, userId));
  return { ok: true, id: newWhId, message: 'تم إضافة المستودع.' };
}

async function deleteWarehouse(id, userId = null) {
  const whId = Number(id);
  if (!whId) return { ok: false, error: 'معرّف غير صالح.' };

  try {
    const moves = await safeQuery(
      `SELECT COUNT(*) AS c FROM inv_stock_move WHERE warehouse_id = ?`,
      [whId]
    );
    if (Number(moves[0]?.c || 0) > 0) {
      return { ok: false, error: 'لا يمكن حذف مستودع مرتبط بحركات مخزون.' };
    }
  } catch {
    /* table may not exist */
  }
  try {
    const items = await safeQuery(
      `SELECT COUNT(*) AS c FROM inv_item WHERE default_warehouse_id = ?`,
      [whId]
    );
    if (Number(items[0]?.c || 0) > 0) {
      return { ok: false, error: 'لا يمكن حذف مستودع مرتبط بمواد.' };
    }
  } catch {
    /* */
  }

  const whSnap = await getWarehouse(whId);
  await safeQuery(`DELETE FROM inv_warehouse WHERE id = ?`, [whId]);
  await sysAuditLog.auditSafe(sysAuditLog.logWarehouse('delete', whSnap || whId, userId));
  return { ok: true, message: 'تم حذف المستودع.' };
}

/* ── Items ── */

async function ensureItemCardColumns() {
  const alters = [
    ['name_en', 'VARCHAR(200) NULL DEFAULT NULL'],
    ['default_wholesale', 'DECIMAL(18,6) NOT NULL DEFAULT 0'],
    ['tax_rate_id', 'INT UNSIGNED NULL DEFAULT NULL'],
    ['expiry_date', 'DATE NULL DEFAULT NULL'],
    ['notify_on_expiry', 'TINYINT(1) NOT NULL DEFAULT 0'],
    ['size_id', 'INT UNSIGNED NULL DEFAULT NULL'],
  ];
  for (const [col, def] of alters) {
    if (!(await tableHasColumn('inv_item', col))) {
      try {
        await db.query(`ALTER TABLE inv_item ADD COLUMN \`${col}\` ${def}`);
      } catch (e) {
        console.error('ensureItemCardColumns', col, e.message);
      }
    }
  }
  await ensureItemSizeSchema();
}

/** جدول أحجام المادة التعريفية + شاشة الصلاحيات */
async function ensureItemSizeSchema() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS inv_item_size (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        code VARCHAR(40) NULL DEFAULT NULL,
        name_ar VARCHAR(120) NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        sort_order INT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_inv_item_size_code (code),
        KEY idx_inv_item_size_active (is_active, sort_order, name_ar)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  } catch (e) {
    console.error('ensureItemSizeSchema', e.message || e);
  }
  if (!(await tableHasColumn('inv_item', 'size_id'))) {
    try {
      await db.query(
        `ALTER TABLE inv_item ADD COLUMN size_id INT UNSIGNED NULL DEFAULT NULL, ADD KEY idx_inv_item_size (size_id)`
      );
    } catch (e) {
      console.error('ensureItemSizeSchema size_id', e.message || e);
    }
  }
  try {
    const code = 'item_sizes';
    const nameAr = 'حجم المادة';
    let rows = await safeQuery(`SELECT id FROM sys_screen WHERE code = ? LIMIT 1`, [code]);
    let screenId = Number(rows[0]?.id || 0);
    if (!screenId) {
      const maxRows = await safeQuery(`SELECT IFNULL(MAX(sort_order), 0) AS m FROM sys_screen`);
      const nextOrder = Math.max(Number(maxRows[0]?.m || 0) + 1, 146);
      await safeQuery(
        `INSERT INTO sys_screen (code, name_ar, screen_type, sort_order) VALUES (?, ?, 'screen', ?)`,
        [code, nameAr, nextOrder]
      );
      rows = await safeQuery(`SELECT id FROM sys_screen WHERE code = ? LIMIT 1`, [code]);
      screenId = Number(rows[0]?.id || 0);
    } else {
      await safeQuery(`UPDATE sys_screen SET name_ar = ? WHERE id = ?`, [nameAr, screenId]);
    }
    if (screenId) {
      await safeQuery(
        `INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
         SELECT gp.group_id, ?, 1
         FROM sys_screen s_old
         INNER JOIN sys_group_permission gp ON gp.screen_id = s_old.id AND gp.allowed = 1
         WHERE s_old.code IN ('items', 'item_categories', 'item_units')`,
        [screenId]
      );
      await safeQuery(
        `INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
         SELECT g.id, ?, 1 FROM sys_group g WHERE g.code IN ('ADMINS', 'administrators', 'admin')`,
        [screenId]
      );
      await safeQuery(
        `INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
         SELECT 1, ?, 1 FROM DUAL`,
        [screenId]
      );
    }
  } catch (e) {
    console.error('ensureItemSizeSchema screen', e.message || e);
  }
}

/** رقم العرض على الشاشات والتقارير والفواتير: الباركود فقط (رقم المادة/sku للبطاقة فقط) */
function itemDisplayCode(row) {
  const bc = String(row?.barcode || '').trim();
  if (bc) return bc;
  return String(row?.sku || '').trim();
}

async function itemHasMovements(itemId) {
  const id = Number(itemId);
  if (!id) return false;
  try {
    const m = await safeQuery(
      `SELECT COUNT(*) AS c FROM inv_stock_move WHERE item_id = ? LIMIT 1`,
      [id]
    );
    if (Number(m[0]?.c || 0) > 0) return true;
  } catch {
    /* */
  }
  const tables = [
    'sal_invoice_line',
    'pur_invoice_line',
    'sal_customer_order_line',
    'pur_order_line',
  ];
  for (const t of tables) {
    try {
      const r = await safeQuery(`SELECT COUNT(*) AS c FROM \`${t}\` WHERE item_id = ? LIMIT 1`, [id]);
      if (Number(r[0]?.c || 0) > 0) return true;
    } catch {
      /* */
    }
  }
  return false;
}

async function listItems({ q = '', activeOnly = false } = {}) {
  await ensureItemCardColumns();
  const where = ['1=1'];
  const params = [];
  if (activeOnly) where.push('i.is_active = 1');
  const qTrim = String(q || '').trim();
  const qDigits = qTrim.replace(/\D+/g, '');
  const hasOracleKey = await tableHasColumn('inv_item', 'oracle_key');
  if (qTrim) {
    const like = `%${qTrim}%`;
    const parts = [
      'i.name_ar LIKE ?',
      "IFNULL(i.name_en,'') LIKE ?",
      "IFNULL(i.sku,'') LIKE ?",
      "IFNULL(i.barcode,'') LIKE ?",
      "IFNULL(c.name_ar,'') LIKE ?",
      "IFNULL(c.code,'') LIKE ?",
    ];
    params.push(like, like, like, like, like, like);
    if (hasOracleKey) {
      parts.push("IFNULL(i.oracle_key,'') LIKE ?");
      params.push(like);
    }
    try {
      const hasCatOracle = await tableHasColumn('inv_item_category', 'oracle_key');
      if (hasCatOracle) {
        parts.push("IFNULL(c.oracle_key,'') LIKE ?");
        params.push(like);
      }
    } catch {
      /* ignore */
    }
    if (qDigits) {
      parts.push("REPLACE(IFNULL(i.sku,''),' ','') LIKE ?");
      parts.push("REPLACE(IFNULL(i.barcode,''),' ','') LIKE ?");
      const dLike = `%${qDigits}%`;
      params.push(dLike, dLike);
    }
    where.push(`(${parts.join(' OR ')})`);
  }
  const hasWholesale = await tableHasColumn('inv_item', 'default_wholesale');
  const wholesaleSel = hasWholesale ? 'i.default_wholesale' : '0 AS default_wholesale';
  let packJoin = '';
  let packSel = `'' AS pack_label`;
  try {
    await safeQuery(`SELECT id FROM inv_item_unit LIMIT 1`);
    packJoin = `LEFT JOIN (
        SELECT iu.item_id,
               GROUP_CONCAT(
                 CONCAT(COALESCE(u.name_ar,'وحدة'), ' × ', TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM CAST(iu.factor_to_base AS CHAR))))
                 ORDER BY iu.id SEPARATOR ' · '
               ) AS pack_label
        FROM inv_item_unit iu
        INNER JOIN inv_unit u ON u.id = iu.unit_id
        WHERE IFNULL(iu.is_base,0) = 0 AND iu.factor_to_base > 1
        GROUP BY iu.item_id
      ) pk ON pk.item_id = i.id`;
    packSel = `COALESCE(pk.pack_label,'') AS pack_label`;
  } catch {
    /* جدول الوحدات غير موجود */
  }

  const orderBy = qTrim
    ? `CASE
         WHEN TRIM(IFNULL(i.sku,'')) = ? THEN 0
         WHEN TRIM(IFNULL(i.barcode,'')) = ? THEN 1
         ${hasOracleKey ? "WHEN TRIM(IFNULL(i.oracle_key,'')) = ? THEN 2" : ''}
         WHEN TRIM(IFNULL(i.sku,'')) LIKE ? THEN 3
         WHEN TRIM(IFNULL(i.barcode,'')) LIKE ? THEN 4
         WHEN i.name_ar LIKE ? THEN 5
         ELSE 6
       END, i.name_ar, i.id DESC`
    : `i.id DESC`;
  if (qTrim) {
    const like = `%${qTrim}%`;
    params.push(qTrim, qTrim);
    if (hasOracleKey) params.push(qTrim);
    params.push(like, like, like);
  }

  return safeQuery(
    `SELECT i.id, i.sku, i.barcode, i.name_ar, i.name_en, i.default_cost, i.default_sale,
            ${wholesaleSel}, i.is_active, i.expiry_date,
            c.name_ar AS category_name, u.name_ar AS unit_name, w.name_ar AS warehouse_name,
            ${packSel}
     FROM inv_item i
     LEFT JOIN inv_item_category c ON c.id = i.category_id
     LEFT JOIN inv_unit u ON u.id = i.unit_id
     LEFT JOIN inv_warehouse w ON w.id = i.default_warehouse_id
     ${packJoin}
     WHERE ${where.join(' AND ')}
     ORDER BY ${orderBy}
     LIMIT ${qTrim ? 500 : 300}`,
    params
  );
}

async function getItem(id) {
  await ensureItemCardColumns();
  const rows = await safeQuery(`SELECT i.* FROM inv_item i WHERE i.id = ? LIMIT 1`, [Number(id)]);
  const item = rows[0] || null;
  if (!item) return null;
  item.item_units = await getItemUnits(Number(id));
  item.prices_locked = await itemHasMovements(Number(id));
  item.units_locked = item.prices_locked;
  return item;
}

async function getItemUnits(itemId) {
  const id = Number(itemId);
  if (!id) return [];
  try {
    return await safeQuery(
      `SELECT iu.id, iu.unit_id, iu.factor_to_base, iu.is_base, iu.is_default_issue,
              u.name_ar AS unit_name, u.code AS unit_code
       FROM inv_item_unit iu
       INNER JOIN inv_unit u ON u.id = iu.unit_id
       WHERE iu.item_id = ?
       ORDER BY iu.is_base DESC, iu.is_default_issue DESC, iu.id ASC`,
      [id]
    );
  } catch {
    return [];
  }
}

async function itemLookups() {
  let categories = [];
  let units = [];
  let warehouses = [];
  let taxRates = [];
  try {
    categories = await safeQuery(
      `SELECT id, code, name_ar FROM inv_item_category
       WHERE is_active = 1
         AND (oracle_key IS NULL OR TRIM(IFNULL(oracle_key, '')) = '')
       ORDER BY name_ar LIMIT 300`
    );
  } catch {
    categories = [];
  }
  // إن فشل فلتر oracle_key أو أعاد فارغًا — اعرض كل الفئات النشطة حتى لا تبدو البطاقة «بدون فئة»
  if (!categories.length) {
    try {
      categories = await safeQuery(
        `SELECT id, code, name_ar FROM inv_item_category
         WHERE is_active = 1
         ORDER BY name_ar LIMIT 300`
      );
    } catch {
      try {
        categories = await safeQuery(
          `SELECT id, code, name_ar FROM inv_item_category ORDER BY name_ar LIMIT 300`
        );
      } catch {
        categories = [];
      }
    }
  }
  try {
    units = await safeQuery(`SELECT id, code, name_ar FROM inv_unit WHERE is_active = 1 ORDER BY name_ar LIMIT 300`);
  } catch {
    try {
      units = await safeQuery(`SELECT id, code, name_ar FROM inv_unit ORDER BY name_ar LIMIT 300`);
    } catch {
      units = [];
    }
  }
  try {
    warehouses = await safeQuery(
      `SELECT id, code, name_ar FROM inv_warehouse WHERE is_active = 1 ORDER BY name_ar LIMIT 200`
    );
  } catch {
    warehouses = [];
  }
  try {
    taxRates = await safeQuery(
      `SELECT id, name_ar, rate_percent FROM sys_tax_rate WHERE is_active = 1 ORDER BY sort_order, id LIMIT 100`
    );
  } catch {
    taxRates = [];
  }
  let sizes = [];
  try {
    await ensureItemSizeSchema();
    sizes = await safeQuery(
      `SELECT id, code, name_ar FROM inv_item_size WHERE is_active = 1 ORDER BY sort_order, name_ar LIMIT 300`
    );
  } catch {
    sizes = [];
  }
  return { categories, units, warehouses, taxRates, sizes };
}

async function nextBarcode() {
  try {
    const rows = await safeQuery(
      `SELECT barcode FROM inv_item WHERE barcode REGEXP '^[0-9]+$' ORDER BY LENGTH(barcode) DESC, barcode DESC LIMIT 1`
    );
    const last = String(rows[0]?.barcode || '0');
    const n = Number(last) || 0;
    return String(n + 1).padStart(6, '0');
  } catch {
    const rows = await safeQuery(`SELECT COUNT(*) AS c FROM inv_item`);
    return String(Number(rows[0]?.c || 0) + 1).padStart(6, '0');
  }
}

async function allocateSku(itemId) {
  return 'I' + String(itemId).padStart(6, '0');
}

/**
 * Form arrays may arrive as pack_unit_id (extended:true) or pack_unit_id[] (extended:false).
 */
function bodyArray(payload, keys) {
  for (const k of keys) {
    const raw = payload?.[k];
    if (raw == null || raw === '') continue;
    return Array.isArray(raw) ? raw : [raw];
  }
  return [];
}

/**
 * Parse multi-unit rows: no duplicate unit_id; one base (factor 1).
 * payload:
 *  - unit_id (base)
 *  - pack_unit_id / pack_unit_id[] + pack_factor / pack_factor[] additional issue units
 */
function parsePackUnits(payload, baseUnitId) {
  const baseId = Number(baseUnitId) || 0;
  const seen = new Set();
  if (baseId > 0) seen.add(baseId);

  const ids = bodyArray(payload, ['pack_unit_id', 'pack_unit_id[]']);
  const factors = bodyArray(payload, ['pack_factor', 'pack_factor[]']);

  // legacy single issue_unit_id
  if (!ids.length && Number(payload.issue_unit_id || 0) > 0) {
    ids.push(payload.issue_unit_id);
    factors.push(payload.issue_factor || 1);
  }

  const extras = [];
  for (let i = 0; i < ids.length; i++) {
    const uid = Number(ids[i] || 0);
    if (!uid || seen.has(uid)) continue;
    const factorRaw = factors[i];
    // unit chosen without factor → skip (empty row or incomplete)
    if (factorRaw === '' || factorRaw == null) continue;
    let factor = Number(String(factorRaw).replace(',', '.')) || 0;
    if (factor <= 0) continue;
    // base unit pack row → ignore (base is always factor 1)
    if (uid === baseId) continue;
    seen.add(uid);
    extras.push({ unit_id: uid, factor });
  }
  return { baseUnitId: baseId, extras };
}

async function findPieceUnitId() {
  try {
    const rows = await safeQuery(
      `SELECT id FROM inv_unit
       WHERE code = 'PCS' OR name_ar IN ('قطعة','حبة','pcs','PCS')
       ORDER BY id LIMIT 1`
    );
    return Number(rows[0]?.id || 0) || null;
  } catch {
    return null;
  }
}

/**
 * If pack unit is carton with factor>1 and base is same carton, force base = piece.
 */
async function normalizeBaseAndPacks(baseUnitId, extras) {
  let baseId = Number(baseUnitId) || 0;
  let packList = extras.slice();
  if (!baseId) return { baseUnitId: baseId, extras: packList };

  const baseRow = await safeQuery(`SELECT id, code, name_ar FROM inv_unit WHERE id = ? LIMIT 1`, [baseId]);
  const baseName = String(baseRow[0]?.name_ar || '').trim();
  const baseCode = String(baseRow[0]?.code || '').trim().toUpperCase();

  const isCartonLike = (name, code) => {
    const n = String(name || '').toLowerCase();
    const c = String(code || '').toUpperCase();
    return (
      n.includes('كرتون') ||
      n.includes('كرتونة') ||
      n.includes('carton') ||
      n.includes('box') ||
      c === 'BOX' ||
      c === 'CTN'
    );
  };

  // if user put carton as "base" with a pack factor on same, convert
  const selfPack = packList.find((p) => p.unit_id === baseId && p.factor > 1);
  if (selfPack || (isCartonLike(baseName, baseCode) && packList.some((p) => p.factor > 1 && p.unit_id === baseId))) {
    const pcs = await findPieceUnitId();
    if (pcs && pcs !== baseId) {
      const cartFactor = selfPack?.factor || packList.find((p) => p.unit_id === baseId)?.factor || 1;
      packList = packList.filter((p) => p.unit_id !== baseId && p.unit_id !== pcs);
      packList.unshift({ unit_id: baseId, factor: cartFactor > 1 ? cartFactor : 1 });
      baseId = pcs;
    }
  }

  // remove duplicates again
  const seen = new Set([baseId]);
  packList = packList.filter((p) => {
    if (!p.unit_id || seen.has(p.unit_id) || p.factor <= 0) return false;
    seen.add(p.unit_id);
    return true;
  });

  return { baseUnitId: baseId, extras: packList };
}

async function saveItemUnits(itemId, baseUnitId, extras, locked) {
  if (locked) return;
  const id = Number(itemId);
  if (!id || !baseUnitId) return;
  try {
    await safeQuery(`DELETE FROM inv_item_unit WHERE item_id = ?`, [id]);
    await safeQuery(
      `INSERT INTO inv_item_unit (item_id, unit_id, factor_to_base, is_base, is_default_issue)
       VALUES (?,?,1,1,?)`,
      [id, baseUnitId, extras.length ? 0 : 1]
    );
    let first = true;
    for (const ex of extras) {
      await safeQuery(
        `INSERT INTO inv_item_unit (item_id, unit_id, factor_to_base, is_base, is_default_issue)
         VALUES (?,?,?,0,?)`,
        [id, ex.unit_id, ex.factor, first ? 1 : 0]
      );
      first = false;
    }
  } catch (e) {
    console.error('saveItemUnits', e.message);
  }
}

async function saveItem(payload, userId = null) {
  await ensureItemCardColumns();
  const id = Number(payload.id || 0);
  let sku = String(payload.sku || '').trim();
  let barcode = String(payload.barcode || '').trim();
  const name = String(payload.name_ar || '').trim();
  const nameEn = String(payload.name_en || '').trim();
  const categoryId = Number(payload.category_id || 0) || null;
  const sizeId = Number(payload.size_id || 0) || null;
  let unitId = Number(payload.unit_id || 0) || null;
  const warehouseId = Number(payload.default_warehouse_id || 0) || null;
  const taxRateId = Number(payload.tax_rate_id || 0) || null;
  let cost = Number(String(payload.default_cost || '0').replace(',', '.')) || 0;
  let sale = Number(String(payload.default_sale || '0').replace(',', '.')) || 0;
  let wholesale = Number(String(payload.default_wholesale || '0').replace(',', '.')) || 0;
  const isActive =
    payload.is_active === undefined || payload.is_active === null || payload.is_active === ''
      ? 1
      : payload.is_active === '1' || payload.is_active === 1 || payload.is_active === true || payload.is_active === 'on'
        ? 1
        : 0;
  let expiryDate = String(payload.expiry_date || '').trim();
  if (expiryDate) {
    const { parseDateToIso } = require('../lib/html');
    expiryDate = parseDateToIso(expiryDate, null);
  }
  if (!expiryDate) expiryDate = null;
  const notifyExpiry =
    payload.notify_on_expiry === '1' || payload.notify_on_expiry === 1 || payload.notify_on_expiry === 'on' ? 1 : 0;

  if (!name) return { ok: false, error: 'اسم المادة بالعربي مطلوب.' };
  if (cost < 0 || sale < 0 || wholesale < 0) return { ok: false, error: 'الأسعار يجب أن تكون ≥ 0.' };

  try {
    await companyDecimals.load();
  } catch {
    /* use cache defaults */
  }
  cost = companyDecimals.roundUnit(cost);
  sale = companyDecimals.roundUnit(sale);
  wholesale = companyDecimals.roundUnit(wholesale);

  const hasBarcode = await tableHasColumn('inv_item', 'barcode');
  const hasCategory = await tableHasColumn('inv_item', 'category_id');
  const hasSize = await tableHasColumn('inv_item', 'size_id');
  const hasUnitId = await tableHasColumn('inv_item', 'unit_id');
  const hasWh = await tableHasColumn('inv_item', 'default_warehouse_id');
  const hasNameEn = await tableHasColumn('inv_item', 'name_en');
  const hasWholesale = await tableHasColumn('inv_item', 'default_wholesale');
  const hasTax = await tableHasColumn('inv_item', 'tax_rate_id');
  const hasExpiry = await tableHasColumn('inv_item', 'expiry_date');

  if (hasUnitId && !unitId) return { ok: false, error: 'اختر الوحدة الأساسية (مثال: قطعة).' };

  const pricesLocked = id > 0 ? await itemHasMovements(id) : false;
  const unitsLocked = pricesLocked;

  if (pricesLocked) {
    const cur = await safeQuery(
      `SELECT default_cost, default_sale${hasWholesale ? ', default_wholesale' : ''} FROM inv_item WHERE id = ? LIMIT 1`,
      [id]
    );
    if (!cur[0]) return { ok: false, error: 'المادة غير موجودة.' };
    cost = Number(cur[0].default_cost || 0);
    sale = Number(cur[0].default_sale || 0);
    wholesale = hasWholesale ? Number(cur[0].default_wholesale || 0) : wholesale;
  }

  // multi unit normalize
  let packExtras = [];
  /** When item has movements, base unit stays locked — but allow *first* carton/pack definition if none yet */
  let packWriteAllowed = !unitsLocked;
  if (unitId && !unitsLocked) {
    const parsed = parsePackUnits(payload, unitId);
    const norm = await normalizeBaseAndPacks(parsed.baseUnitId, parsed.extras);
    unitId = norm.baseUnitId || unitId;
    packExtras = norm.extras;
  } else if (unitId && unitsLocked) {
    // keep existing base
    const curU = await safeQuery(`SELECT unit_id FROM inv_item WHERE id = ? LIMIT 1`, [id]);
    if (curU[0]?.unit_id) unitId = Number(curU[0].unit_id);
    const existing = await getItemUnits(id);
    const hasPack = existing.some((u) => !Number(u.is_base));
    if (!hasPack) {
      const parsed = parsePackUnits(payload, unitId);
      const norm = await normalizeBaseAndPacks(unitId, parsed.extras);
      packExtras = norm.extras;
      if (packExtras.length) packWriteAllowed = true;
    }
  }

  let unitName = 'قطعة';
  if (unitId) {
    const u = await safeQuery(`SELECT name_ar FROM inv_unit WHERE id = ? LIMIT 1`, [unitId]);
    if (u[0]?.name_ar) unitName = String(u[0].name_ar);
  } else if (payload.unit_name) {
    unitName = String(payload.unit_name);
  }

  if (!barcode && hasBarcode) {
    barcode = await nextBarcode();
  }
  if (hasBarcode && barcode) {
    if (!/^\d{1,14}$/.test(barcode)) {
      return { ok: false, error: 'الباركود: أرقام فقط (حتى 14 رقماً).' };
    }
    const dupBc = id
      ? await safeQuery(`SELECT id FROM inv_item WHERE barcode = ? AND id <> ? LIMIT 1`, [barcode, id])
      : await safeQuery(`SELECT id FROM inv_item WHERE barcode = ? LIMIT 1`, [barcode]);
    if (dupBc[0]) return { ok: false, error: 'الباركود مستخدم مسبقاً.' };
  }

  const autoSku = id < 1 && !sku;
  if (autoSku) sku = 'tmp-' + Date.now();

  if (!autoSku) {
    const dupSku = id
      ? await safeQuery(`SELECT id FROM inv_item WHERE sku = ? AND id <> ? LIMIT 1`, [sku, id])
      : await safeQuery(`SELECT id FROM inv_item WHERE sku = ? LIMIT 1`, [sku]);
    if (dupSku[0]) return { ok: false, error: 'رقم المادة مستخدم مسبقاً.' };
  }

  // build dynamic update/insert
  if (id > 0) {
    const sets = [
      'sku=?',
      'name_ar=?',
      'unit_name=?',
      'default_cost=?',
      'default_sale=?',
      'track_inventory=1',
      'is_active=?',
    ];
    const params = [sku, name, unitName, cost, sale, isActive];

    if (hasBarcode) {
      sets.push('barcode=?');
      params.push(barcode || null);
    }
    if (hasNameEn) {
      sets.push('name_en=?');
      params.push(nameEn || null);
    }
    if (hasCategory) {
      sets.push('category_id=?');
      params.push(categoryId);
    }
    if (hasSize) {
      sets.push('size_id=?');
      params.push(sizeId);
    }
    if (hasUnitId && !unitsLocked) {
      sets.push('unit_id=?');
      params.push(unitId);
    }
    if (hasWh) {
      sets.push('default_warehouse_id=?');
      params.push(warehouseId);
    }
    if (hasWholesale) {
      sets.push('default_wholesale=?');
      params.push(wholesale);
    }
    if (hasTax) {
      sets.push('tax_rate_id=?');
      params.push(taxRateId);
    }
    if (hasExpiry) {
      sets.push('expiry_date=?', 'notify_on_expiry=?');
      params.push(expiryDate, notifyExpiry);
    }
    params.push(id);
    const beforeItem = await sysAuditLog.fetchItemSnapshot(id);
    await safeQuery(`UPDATE inv_item SET ${sets.join(', ')} WHERE id=?`, params);
    await saveItemUnits(id, unitId, packExtras, !packWriteAllowed);
    await sysAuditLog.auditSafe(sysAuditLog.logItem('update', { before: beforeItem, after: id }, userId));
    let msg = 'تم تحديث المادة.';
    if (pricesLocked) {
      msg = packWriteAllowed && packExtras.length
        ? 'تم تحديث المادة. أُضيفت وحدة التعبئة. الأسعار ما زالت مقفلة بعد الحركات.'
        : 'تم تحديث المادة (الأسعار والوحدات مقفلة بعد الحركات — عدّل الأسعار من شاشات الأسعار).';
    }
    return { ok: true, id, message: msg };
  }

  // insert
  const cols = ['sku', 'name_ar', 'unit_name', 'default_cost', 'default_sale', 'track_inventory', 'is_active'];
  const vals = [sku, name, unitName, cost, sale, 1, isActive];
  if (hasBarcode) {
    cols.push('barcode');
    vals.push(barcode || null);
  }
  if (hasNameEn) {
    cols.push('name_en');
    vals.push(nameEn || null);
  }
  if (hasCategory) {
    cols.push('category_id');
    vals.push(categoryId);
  }
  if (hasSize) {
    cols.push('size_id');
    vals.push(sizeId);
  }
  if (hasUnitId) {
    cols.push('unit_id');
    vals.push(unitId);
  }
  if (hasWh) {
    cols.push('default_warehouse_id');
    vals.push(warehouseId);
  }
  if (hasWholesale) {
    cols.push('default_wholesale');
    vals.push(wholesale);
  }
  if (hasTax) {
    cols.push('tax_rate_id');
    vals.push(taxRateId);
  }
  if (hasExpiry) {
    cols.push('expiry_date', 'notify_on_expiry');
    vals.push(expiryDate, notifyExpiry);
  }

  const placeholders = cols.map(() => '?').join(',');
  const [result] = await db.getPool().execute(
    `INSERT INTO inv_item (${cols.join(',')}) VALUES (${placeholders})`,
    vals
  );
  const newId = Number(result.insertId);

  if (autoSku && newId) {
    const finalSku = await allocateSku(newId);
    await safeQuery(`UPDATE inv_item SET sku = ? WHERE id = ?`, [finalSku, newId]);
  }

  await saveItemUnits(newId, unitId, packExtras, false);
  await sysAuditLog.auditSafe(sysAuditLog.logItem('create', newId, userId));

  const openingQty = Number(String(payload.opening_qty || '0').replace(',', '.')) || 0;
  if (openingQty > 0 && warehouseId && newId) {
    try {
      await safeQuery(
        `INSERT INTO inv_stock_move
         (move_date, warehouse_id, item_id, qty_in, qty_out, ref_type, ref_id, notes)
         VALUES (CURDATE(), ?, ?, ?, 0, 'item_opening', ?, ?)`,
        [warehouseId, newId, openingQty, newId, 'رصيد افتتاحي — ' + name]
      );
    } catch (e) {
      // alternate schema
      try {
        await safeQuery(
          `INSERT INTO inv_stock_move (move_date, warehouse_id, item_id, qty, direction, ref_type, ref_id, notes)
           VALUES (CURDATE(),?,?,?,'in','item_opening',?,?)`,
          [warehouseId, newId, openingQty, newId, 'رصيد افتتاحي — ' + name]
        );
      } catch (e2) {
        console.error('opening stock', e2.message);
      }
    }
  }

  return { ok: true, id: newId, message: 'تم إضافة المادة.' };
}

async function deleteItem(id, userId = null) {
  const itemId = Number(id);
  if (!itemId) return { ok: false, error: 'معرّف غير صالح.' };
  if (await itemHasMovements(itemId)) {
    return { ok: false, error: 'لا يمكن حذف مادة لها حركات. أوقفها من بطاقة المادة بدلاً من ذلك.' };
  }
  const itemSnap = await sysAuditLog.fetchItemSnapshot(itemId);
  try {
    await safeQuery(`DELETE FROM inv_item_unit WHERE item_id = ?`, [itemId]);
  } catch {
    /* */
  }
  await safeQuery(`DELETE FROM inv_item WHERE id = ?`, [itemId]);
  await sysAuditLog.auditSafe(sysAuditLog.logItem('delete', itemSnap || itemId, userId));
  return { ok: true, message: 'تم حذف المادة.' };
}

async function toggleItemActive(id, userId = null) {
  const itemId = Number(id);
  if (!itemId) return { ok: false, error: 'معرّف غير صالح.' };
  await safeQuery(`UPDATE inv_item SET is_active = 1 - is_active WHERE id = ?`, [itemId]);
  const rows = await safeQuery(`SELECT is_active FROM inv_item WHERE id = ? LIMIT 1`, [itemId]);
  const on = Number(rows[0]?.is_active) === 1;
  await sysAuditLog.auditSafe(
    sysAuditLog.logItem('update', itemId, userId, { الحالة: on ? 'تفعيل' : 'إيقاف' })
  );
  return { ok: true, message: on ? 'تم تفعيل المادة.' : 'تم إيقاف المادة.' };
}

/* ── Units ── */
async function listUnits({ q = '' } = {}) {
  const params = [];
  let where = '1=1';
  if (q) {
    where += ` AND (u.name_ar LIKE ? OR IFNULL(u.code,'') LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }
  return safeQuery(
    `SELECT u.id, u.code, u.name_ar, u.is_active FROM inv_unit u
     WHERE ${where} ORDER BY u.id DESC LIMIT 300`,
    params
  );
}

async function getUnit(id) {
  const rows = await safeQuery(`SELECT * FROM inv_unit WHERE id = ? LIMIT 1`, [Number(id)]);
  return rows[0] || null;
}

async function saveUnit(payload, userId = null) {
  const id = Number(payload.id || 0);
  let code = String(payload.code || '').trim();
  const name = String(payload.name_ar || '').trim();
  if (!name) return { ok: false, error: 'اسم الوحدة مطلوب.' };

  if (!code) {
    const max = await safeQuery(`SELECT IFNULL(MAX(id), 0) AS m FROM inv_unit`);
    code = 'UN-' + String(Number(max[0]?.m || 0) + 1).padStart(4, '0');
  }

  const dup = id
    ? await safeQuery(`SELECT id FROM inv_unit WHERE code = ? AND id <> ? LIMIT 1`, [code, id])
    : await safeQuery(`SELECT id FROM inv_unit WHERE code = ? LIMIT 1`, [code]);
  if (dup[0]) return { ok: false, error: 'رمز الوحدة مستخدم مسبقاً.' };

  if (id > 0) {
    await safeQuery(`UPDATE inv_unit SET code = ?, name_ar = ? WHERE id = ?`, [code, name, id]);
    try {
      await safeQuery(`UPDATE inv_item SET unit_name = ? WHERE unit_id = ?`, [name, id]);
    } catch {
      /* optional */
    }
    await sysAuditLog.auditSafe(sysAuditLog.logNamedMaster({ screenCode: 'item_units', entityType: 'inv_unit', actionCode: 'update', rowOrId: { id, code, name_ar: name }, userId, table: 'inv_unit', labelKey: 'الوحدة' }));
    return { ok: true, id, message: 'تم تحديث الوحدة.' };
  }

  const [result] = await db.getPool().execute(
    `INSERT INTO inv_unit (code, name_ar, is_active) VALUES (?,?,1)`,
    [code, name]
  );
  const unitNewId = Number(result.insertId);
  await sysAuditLog.auditSafe(sysAuditLog.logNamedMaster({ screenCode: 'item_units', entityType: 'inv_unit', actionCode: 'create', rowOrId: { id: unitNewId, code, name_ar: name }, userId, table: 'inv_unit', labelKey: 'الوحدة' }));
  return { ok: true, id: unitNewId, message: 'تم إضافة الوحدة.' };
}

async function toggleUnit(id) {
  const unitId = Number(id);
  if (!unitId) return { ok: false, error: 'معرّف غير صالح.' };
  await safeQuery(`UPDATE inv_unit SET is_active = 1 - is_active WHERE id = ?`, [unitId]);
  return { ok: true, message: 'تم تحديث حالة الوحدة.' };
}

/* ── Item categories ── */
async function nextCategoryCode() {
  const codes = await safeQuery(`SELECT code FROM inv_item_category`);
  let max = 0;
  for (const row of codes) {
    const c = String(row.code || '').trim();
    if (/^\d+$/.test(c)) max = Math.max(max, Number(c));
  }
  const m = await safeQuery(`SELECT IFNULL(MAX(id), 0) AS m FROM inv_item_category`);
  return String(Math.max(max, Number(m[0]?.m || 0)) + 1);
}

async function listCategories({ q = '' } = {}) {
  const params = [];
  // فئات هايبكس/اكسل فقط — بدون المزامَنة من Oracle
  let where = `(c.oracle_key IS NULL OR TRIM(IFNULL(c.oracle_key, '')) = '')`;
  if (q) {
    where += ` AND (c.name_ar LIKE ? OR IFNULL(c.code,'') LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }
  try {
    return await safeQuery(
      `SELECT c.id, c.code, c.name_ar, c.is_active,
              (SELECT COUNT(*) FROM inv_item i WHERE i.category_id = c.id) AS item_count
       FROM inv_item_category c
       WHERE ${where}
       ORDER BY c.name_ar LIMIT 300`,
      params
    );
  } catch (e) {
    const params2 = [];
    let where2 = '1=1';
    if (q) {
      where2 += ` AND (c.name_ar LIKE ? OR IFNULL(c.code,'') LIKE ?)`;
      params2.push(`%${q}%`, `%${q}%`);
    }
    return safeQuery(
      `SELECT c.id, c.code, c.name_ar, c.is_active,
              (SELECT COUNT(*) FROM inv_item i WHERE i.category_id = c.id) AS item_count
       FROM inv_item_category c
       WHERE ${where2}
       ORDER BY c.name_ar LIMIT 300`,
      params2
    );
  }
}

async function getCategory(id) {
  const rows = await safeQuery(`SELECT * FROM inv_item_category WHERE id = ? LIMIT 1`, [Number(id)]);
  return rows[0] || null;
}

async function saveCategory(payload, userId = null) {
  const id = Number(payload.id || 0);
  let code = String(payload.code || '').trim();
  const name = String(payload.name_ar || '').trim();
  if (!name) return { ok: false, error: 'اسم الفئة مطلوب.' };

  if (id > 0) {
    if (code) {
      const dup = await safeQuery(`SELECT id FROM inv_item_category WHERE code = ? AND id <> ? LIMIT 1`, [
        code,
        id,
      ]);
      if (dup[0]) return { ok: false, error: 'رمز الفئة مستخدم مسبقاً.' };
      await safeQuery(`UPDATE inv_item_category SET code = ?, name_ar = ? WHERE id = ?`, [code, name, id]);
    } else {
      await safeQuery(`UPDATE inv_item_category SET name_ar = ? WHERE id = ?`, [name, id]);
    }
    await sysAuditLog.auditSafe(sysAuditLog.logNamedMaster({ screenCode: 'item_categories', entityType: 'inv_item_category', actionCode: 'update', rowOrId: { id, code, name_ar: name }, userId, table: 'inv_item_category', labelKey: 'الفئة' }));
    return { ok: true, id, message: 'تم تحديث الفئة.' };
  }

  if (!code) code = await nextCategoryCode();
  const dup = await safeQuery(`SELECT id FROM inv_item_category WHERE code = ? LIMIT 1`, [code]);
  if (dup[0]) {
    code = await nextCategoryCode();
  }
  const [result] = await db.getPool().execute(
    `INSERT INTO inv_item_category (code, name_ar, is_active) VALUES (?,?,1)`,
    [code, name]
  );
  const catNewId = Number(result.insertId);
  await sysAuditLog.auditSafe(sysAuditLog.logNamedMaster({ screenCode: 'item_categories', entityType: 'inv_item_category', actionCode: 'create', rowOrId: { id: catNewId, code, name_ar: name }, userId, table: 'inv_item_category', labelKey: 'الفئة' }));
  return { ok: true, id: catNewId, message: `تم إضافة الفئة. الرمز: ${code}` };
}

async function toggleCategory(id) {
  const catId = Number(id);
  if (!catId) return { ok: false, error: 'معرّف غير صالح.' };
  await safeQuery(`UPDATE inv_item_category SET is_active = 1 - is_active WHERE id = ?`, [catId]);
  return { ok: true, message: 'تم تحديث حالة الفئة.' };
}

async function deleteCategory(id, userId = null) {
  const catId = Number(id);
  if (!catId) return { ok: false, error: 'معرّف غير صالح.' };
  const cat = await getCategory(catId);
  if (!cat) return { ok: false, error: 'الفئة غير موجودة.' };

  try {
    const moves = await safeQuery(
      `SELECT COUNT(*) AS c FROM inv_stock_move m
       INNER JOIN inv_item i ON i.id = m.item_id
       WHERE i.category_id = ?`,
      [catId]
    );
    if (Number(moves[0]?.c || 0) > 0) {
      return {
        ok: false,
        error: `لا يمكن حذف الفئة: توجد حركات مخزنية على مواد تابعة لها.`,
      };
    }
  } catch {
    /* table optional */
  }

  try {
    await safeQuery(`UPDATE inv_item SET category_id = NULL WHERE category_id = ?`, [catId]);
  } catch {
    /* */
  }
  await safeQuery(`DELETE FROM inv_item_category WHERE id = ?`, [catId]);
  await sysAuditLog.auditSafe(sysAuditLog.logNamedMaster({ screenCode: 'item_categories', entityType: 'inv_item_category', actionCode: 'delete', rowOrId: cat, userId, table: 'inv_item_category', labelKey: 'الفئة' }));
  return { ok: true, message: 'تم حذف الفئة.' };
}


/* ── Item sizes (تعريفية — ليست وحدة) ── */
async function nextSizeCode() {
  const codes = await safeQuery(`SELECT code FROM inv_item_size`);
  let max = 0;
  for (const row of codes) {
    const c = String(row.code || '').trim();
    if (/^\d+$/.test(c)) max = Math.max(max, Number(c));
  }
  const m = await safeQuery(`SELECT IFNULL(MAX(id), 0) AS m FROM inv_item_size`);
  return String(Math.max(max, Number(m[0]?.m || 0)) + 1);
}

async function listSizes({ q = '' } = {}) {
  await ensureItemSizeSchema();
  const params = [];
  let where = '1=1';
  if (q) {
    where += ` AND (s.name_ar LIKE ? OR IFNULL(s.code,'') LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }
  return safeQuery(
    `SELECT s.id, s.code, s.name_ar, s.is_active, s.sort_order,
            (SELECT COUNT(*) FROM inv_item i WHERE i.size_id = s.id) AS item_count
     FROM inv_item_size s
     WHERE ${where}
     ORDER BY s.sort_order, s.name_ar LIMIT 300`,
    params
  );
}

async function getSize(id) {
  await ensureItemSizeSchema();
  const rows = await safeQuery(`SELECT * FROM inv_item_size WHERE id = ? LIMIT 1`, [Number(id)]);
  return rows[0] || null;
}

async function saveSize(payload, userId = null) {
  await ensureItemSizeSchema();
  const id = Number(payload.id || 0);
  let code = String(payload.code || '').trim();
  const name = String(payload.name_ar || '').trim();
  const sortOrder = Number(payload.sort_order || 0) || 0;
  if (!name) return { ok: false, error: 'اسم الحجم مطلوب.' };

  if (id > 0) {
    if (code) {
      const dup = await safeQuery(`SELECT id FROM inv_item_size WHERE code = ? AND id <> ? LIMIT 1`, [code, id]);
      if (dup[0]) return { ok: false, error: 'رمز الحجم مستخدم مسبقاً.' };
      await safeQuery(
        `UPDATE inv_item_size SET code = ?, name_ar = ?, sort_order = ? WHERE id = ?`,
        [code, name, sortOrder, id]
      );
    } else {
      await safeQuery(`UPDATE inv_item_size SET name_ar = ?, sort_order = ? WHERE id = ?`, [name, sortOrder, id]);
    }
    await sysAuditLog.auditSafe(sysAuditLog.logNamedMaster({ screenCode: 'item_sizes', entityType: 'inv_item_size', actionCode: 'update', rowOrId: { id, code, name_ar: name }, userId, table: 'inv_item_size', labelKey: 'الحجم' }));
    return { ok: true, id, message: 'تم تحديث الحجم.' };
  }

  if (!code) code = await nextSizeCode();
  const dup = await safeQuery(`SELECT id FROM inv_item_size WHERE code = ? LIMIT 1`, [code]);
  if (dup[0]) code = await nextSizeCode();
  const [result] = await db.getPool().execute(
    `INSERT INTO inv_item_size (code, name_ar, is_active, sort_order) VALUES (?,?,1,?)`,
    [code, name, sortOrder]
  );
  const sizeNewId = Number(result.insertId);
  await sysAuditLog.auditSafe(sysAuditLog.logNamedMaster({ screenCode: 'item_sizes', entityType: 'inv_item_size', actionCode: 'create', rowOrId: { id: sizeNewId, code, name_ar: name }, userId, table: 'inv_item_size', labelKey: 'الحجم' }));
  return { ok: true, id: sizeNewId, message: `تم إضافة الحجم. الرمز: ${code}` };
}

async function toggleSize(id) {
  const sizeId = Number(id);
  if (!sizeId) return { ok: false, error: 'معرّف غير صالح.' };
  await safeQuery(`UPDATE inv_item_size SET is_active = 1 - is_active WHERE id = ?`, [sizeId]);
  return { ok: true, message: 'تم تحديث حالة الحجم.' };
}

async function deleteSize(id, userId = null) {
  const sizeId = Number(id);
  if (!sizeId) return { ok: false, error: 'معرّف غير صالح.' };
  const row = await getSize(sizeId);
  if (!row) return { ok: false, error: 'الحجم غير موجود.' };
  try {
    await safeQuery(`UPDATE inv_item SET size_id = NULL WHERE size_id = ?`, [sizeId]);
  } catch {
    /* */
  }
  const sizeSnap = await getSize(sizeId);
  await safeQuery(`DELETE FROM inv_item_size WHERE id = ?`, [sizeId]);
  await sysAuditLog.auditSafe(sysAuditLog.logNamedMaster({ screenCode: 'item_sizes', entityType: 'inv_item_size', actionCode: 'delete', rowOrId: sizeSnap || sizeId, userId, table: 'inv_item_size', labelKey: 'الحجم' }));
  return { ok: true, message: 'تم حذف الحجم.' };
}

/* ── Movement types ── */
function checkboxOn(v) {
  return v === true || v === 1 || v === '1' || v === 'on';
}

function slugMovementCode(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 40);
}

async function listMovementTypes({ q = '' } = {}) {
  const params = [];
  let where = '1=1';
  if (q) {
    where += ` AND (t.name_ar LIKE ? OR t.code LIKE ? OR IFNULL(t.hint_ar,'') LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  return safeQuery(
    `SELECT t.* FROM inv_movement_type t
     WHERE ${where}
     ORDER BY t.sort_order ASC, t.id ASC LIMIT 200`,
    params
  );
}

async function getMovementType(id) {
  const rows = await safeQuery(`SELECT * FROM inv_movement_type WHERE id = ? LIMIT 1`, [Number(id)]);
  return rows[0] || null;
}

async function saveMovementType(payload) {
  const id = Number(payload.id || 0);
  let code = slugMovementCode(payload.code);
  const name = String(payload.name_ar || '').trim();
  const hint = String(payload.hint_ar || '').trim() || null;
  let postAuto = checkboxOn(payload.post_auto) ? 1 : 0;
  let postManual = checkboxOn(payload.post_manual) ? 1 : 0;
  if (postAuto === 1 && postManual === 1) postManual = 0;
  if (postAuto === 0 && postManual === 0) postManual = 1;
  const isActive = checkboxOn(payload.is_active) ? 1 : 0;
  const affectsGl = checkboxOn(payload.affects_gl) ? 1 : 0;
  const sortOrder = Number(payload.sort_order || 0) || 0;

  if (!name) return { ok: false, error: 'اسم نوع الحركة مطلوب.' };
  if (!code) code = 'type_' + Date.now().toString(36);

  const dup = id
    ? await safeQuery(`SELECT id FROM inv_movement_type WHERE code = ? AND id <> ? LIMIT 1`, [code, id])
    : await safeQuery(`SELECT id FROM inv_movement_type WHERE code = ? LIMIT 1`, [code]);
  if (dup[0]) return { ok: false, error: 'رمز النوع مستخدم مسبقاً.' };

  const hasAffectsGl = await tableHasColumn('inv_movement_type', 'affects_gl');

  if (id > 0) {
    if (hasAffectsGl) {
      await safeQuery(
        `UPDATE inv_movement_type
         SET code=?, name_ar=?, hint_ar=?, post_auto=?, post_manual=?, is_active=?, affects_gl=?, sort_order=?
         WHERE id=?`,
        [code, name, hint, postAuto, postManual, isActive, affectsGl, sortOrder, id]
      );
    } else {
      await safeQuery(
        `UPDATE inv_movement_type
         SET code=?, name_ar=?, hint_ar=?, post_auto=?, post_manual=?, is_active=?, sort_order=?
         WHERE id=?`,
        [code, name, hint, postAuto, postManual, isActive, sortOrder, id]
      );
    }
    return { ok: true, id, message: 'تم تحديث نوع الحركة.' };
  }

  if (hasAffectsGl) {
    const [result] = await db.getPool().execute(
      `INSERT INTO inv_movement_type
       (code, name_ar, hint_ar, post_auto, post_manual, is_active, affects_gl, sort_order)
       VALUES (?,?,?,?,?,?,?,?)`,
      [code, name, hint, postAuto, postManual, isActive || 1, affectsGl, sortOrder]
    );
    return { ok: true, id: Number(result.insertId), message: 'تم إضافة نوع الحركة.' };
  }

  const [result] = await db.getPool().execute(
    `INSERT INTO inv_movement_type
     (code, name_ar, hint_ar, post_auto, post_manual, is_active, sort_order)
     VALUES (?,?,?,?,?,?,?)`,
    [code, name, hint, postAuto, postManual, isActive || 1, sortOrder]
  );
  return { ok: true, id: Number(result.insertId), message: 'تم إضافة نوع الحركة.' };
}

module.exports = {
  listWarehouses,
  getWarehouse,
  saveWarehouse,
  deleteWarehouse,
  listItems,
  getItem,
  getItemUnits,
  itemLookups,
  saveItem,
  deleteItem,
  toggleItemActive,
  itemHasMovements,
  itemDisplayCode,
  nextBarcode,
  listUnits,
  getUnit,
  saveUnit,
  toggleUnit,
  listCategories,
  getCategory,
  saveCategory,
  toggleCategory,
  deleteCategory,
  nextCategoryCode,
  ensureItemSizeSchema,
  listSizes,
  getSize,
  saveSize,
  toggleSize,
  deleteSize,
  nextSizeCode,
  listMovementTypes,
  getMovementType,
  saveMovementType,
};
