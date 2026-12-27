'use strict';

const bcrypt = require('bcryptjs');
const db = require('../db');

let schemaReady = false;

async function q(sql, params = []) {
  return db.query(sql, params);
}

function nullIfEmpty(v) {
  const s = String(v == null ? '' : v).trim();
  return s === '' ? null : s;
}

function isIsoDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
}

function normalizeIsoDate(v) {
  const s = String(v == null ? '' : v).trim();
  if (s === '') return '';
  if (isIsoDate(s)) return s.slice(0, 10);
  const m = s.slice(0, 10).match(/^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})$/);
  if (!m) return '';
  let y;
  let mo;
  let d;
  if (m[1].length === 4) {
    y = m[1];
    mo = m[2];
    d = m[3];
  } else {
    d = m[1];
    mo = m[2];
    y = m[3];
  }
  if (String(y).length !== 4) return '';
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : '';
}

function monthBoundsIso(d = new Date()) {
  const y = d.getFullYear();
  const m = d.getMonth();
  const from = `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const last = new Date(y, m + 1, 0).getDate();
  const to = `${y}-${String(m + 1).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  return { from, to };
}

function snapTourToFullMonth(dateFrom, dateTo = '') {
  const anchor = normalizeIsoDate(dateFrom) || normalizeIsoDate(dateTo);
  if (!anchor) return monthBoundsIso();
  return monthBoundsIso(new Date(`${anchor}T12:00:00`));
}

function nextDay(iso) {
  const d = new Date(String(iso) + 'T12:00:00');
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  const out = [];
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) return out;
  let cur = from;
  let guard = 0;
  while (cur <= to && guard < 400) {
    out.push(cur);
    cur = nextDay(cur);
    guard += 1;
  }
  return out;
}

function weekdayOfIso(iso) {
  if (!isIsoDate(iso)) return null;
  return new Date(String(iso) + 'T12:00:00').getDay();
}

function hashPassword(plain) {
  return bcrypt.hashSync(String(plain), 10);
}

async function ensureSchema() {
  if (schemaReady) return true;
  await q(`
    CREATE TABLE IF NOT EXISTS crm_coordinator (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      code VARCHAR(40) NOT NULL,
      name_ar VARCHAR(180) NOT NULL,
      phone VARCHAR(40) NULL DEFAULT NULL,
      address_ar VARCHAR(255) NULL DEFAULT NULL,
      notes VARCHAR(500) NULL DEFAULT NULL,
      user_id INT UNSIGNED NULL DEFAULT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_crm_coordinator_code (code),
      KEY idx_crm_coordinator_user (user_id),
      KEY idx_crm_coordinator_active (is_active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS crm_customer_coordinator (
      customer_id INT UNSIGNED NOT NULL,
      coordinator_id INT UNSIGNED NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (customer_id, coordinator_id),
      KEY idx_ccc_coord (coordinator_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS sal_coord_tour (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      coordinator_id INT UNSIGNED NOT NULL,
      date_from DATE NOT NULL,
      date_to DATE NOT NULL,
      notes VARCHAR(500) NULL DEFAULT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'draft',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      posted_at DATETIME NULL DEFAULT NULL,
      posted_by INT UNSIGNED NULL DEFAULT NULL,
      created_by INT UNSIGNED NULL DEFAULT NULL,
      updated_by INT UNSIGNED NULL DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_sal_coord_tour_coord (coordinator_id),
      KEY idx_sal_coord_tour_dates (date_from, date_to)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS sal_coord_tour_line (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      tour_id INT UNSIGNED NOT NULL,
      customer_id INT UNSIGNED NOT NULL,
      date_from DATE NOT NULL,
      date_to DATE NOT NULL,
      weekday TINYINT NOT NULL DEFAULT 0,
      region_id INT UNSIGNED NULL DEFAULT NULL,
      region_address_id INT UNSIGNED NULL DEFAULT NULL,
      sort_order INT UNSIGNED NOT NULL DEFAULT 0,
      PRIMARY KEY (id),
      UNIQUE KEY uq_sal_coord_tour_line (tour_id, customer_id, weekday),
      KEY idx_sal_coord_tour_line_cust (customer_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS sal_coord_route (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      coordinator_id INT UNSIGNED NOT NULL,
      tour_id INT UNSIGNED NULL DEFAULT NULL,
      route_date DATE NOT NULL,
      notes VARCHAR(255) NULL DEFAULT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_sal_coord_route_day (coordinator_id, route_date),
      KEY idx_sal_coord_route_tour (tour_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS sal_coord_route_line (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      route_id INT UNSIGNED NOT NULL,
      customer_id INT UNSIGNED NOT NULL,
      sort_order INT UNSIGNED NOT NULL DEFAULT 0,
      visit_checkin_at DATETIME NULL DEFAULT NULL,
      visit_checkout_at DATETIME NULL DEFAULT NULL,
      checkin_lat DECIMAL(10,7) NULL DEFAULT NULL,
      checkin_lng DECIMAL(10,7) NULL DEFAULT NULL,
      checkout_lat DECIMAL(10,7) NULL DEFAULT NULL,
      checkout_lng DECIMAL(10,7) NULL DEFAULT NULL,
      checkin_method VARCHAR(20) NULL DEFAULT NULL,
      visit_notes VARCHAR(500) NULL DEFAULT NULL,
      PRIMARY KEY (id),
      KEY idx_sal_coord_route_line_route (route_id, customer_id),
      KEY idx_sal_coord_route_line_visit (visit_checkin_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  try {
    await q(`ALTER TABLE sal_coord_route_line ADD COLUMN checkout_method VARCHAR(20) NULL DEFAULT NULL AFTER checkin_method`);
  } catch (_) { /* exists */ }
  try {
    await q(`ALTER TABLE sys_user ADD COLUMN coordinator_id INT UNSIGNED NULL DEFAULT NULL AFTER sales_rep_id`);
  } catch (_) { /* exists */ }
  try {
    await q(`ALTER TABLE sys_user ADD KEY idx_sys_user_coordinator (coordinator_id)`);
  } catch (_) { /* exists */ }
  await ensureCoordinatorGroup();
  schemaReady = true;
  return true;
}

async function ensureCoordinatorGroup() {
  const rows = await q(`SELECT id FROM sys_group WHERE code = 'COORDINATORS' LIMIT 1`);
  if (rows[0]) return Number(rows[0].id);
  await q(
    `INSERT INTO sys_group (code, name_ar, description) VALUES ('COORDINATORS', 'المنسقين', 'حسابات هاتف المنسقين — زيارات بدون بيع')`
  );
  const created = await q(`SELECT id FROM sys_group WHERE code = 'COORDINATORS' LIMIT 1`);
  return Number(created[0]?.id || 0);
}

async function nextCode() {
  const rows = await q(`SELECT IFNULL(MAX(id), 0) AS m FROM crm_coordinator`);
  return 'CRD-' + String(Number(rows[0]?.m || 0) + 1).padStart(4, '0');
}
async function listCoordinators({ q: search = '', activeOnly = true } = {}) {
  await ensureSchema();
  const where = ['1=1'];
  const params = [];
  if (activeOnly) where.push('c.is_active = 1');
  if (search) {
    const like = `%${search}%`;
    where.push(`(c.name_ar LIKE ? OR IFNULL(c.code,'') LIKE ? OR IFNULL(c.phone,'') LIKE ? OR IFNULL(u.username,'') LIKE ?)`);
    params.push(like, like, like, like);
  }
  return q(
    `SELECT c.id, c.code, c.name_ar, c.phone, c.address_ar, c.is_active, c.user_id,
            IFNULL(u.username, '') AS username,
            (SELECT COUNT(*) FROM crm_customer_coordinator cc WHERE cc.coordinator_id = c.id) AS customer_count
     FROM crm_coordinator c
     LEFT JOIN sys_user u ON u.id = c.user_id
     WHERE ${where.join(' AND ')}
     ORDER BY c.name_ar ASC, c.id ASC
     LIMIT 400`,
    params
  );
}

async function listSimple() {
  await ensureSchema();
  return q(`SELECT id, code, name_ar FROM crm_coordinator WHERE is_active = 1 ORDER BY name_ar LIMIT 300`);
}

async function getCoordinator(id) {
  await ensureSchema();
  const rows = await q(
    `SELECT c.*, IFNULL(u.username, '') AS username, IFNULL(u.email, '') AS user_email, IFNULL(u.is_active, 0) AS user_active
     FROM crm_coordinator c
     LEFT JOIN sys_user u ON u.id = c.user_id
     WHERE c.id = ? LIMIT 1`,
    [Number(id)]
  );
  if (!rows[0]) return null;
  const customers = await q(
    `SELECT cu.id, cu.code, cu.name_ar, cu.phone
     FROM crm_customer_coordinator cc
     INNER JOIN crm_customer cu ON cu.id = cc.customer_id
     WHERE cc.coordinator_id = ?
     ORDER BY cu.name_ar`,
    [Number(id)]
  );
  return { ...rows[0], customers };
}

async function searchCustomers(search, limit = 60) {
  const qv = String(search || '').trim();
  const lim = Math.min(80, Math.max(1, Number(limit) || 60));
  if (qv.length < 1) return [];
  const like = `%${qv}%`;
  try {
    return await q(
      `SELECT id, code, name_ar, phone, IFNULL(oracle_key, '') AS oracle_key
       FROM crm_customer
       WHERE is_active = 1 AND (
         name_ar LIKE ? OR IFNULL(code,'') LIKE ? OR IFNULL(phone,'') LIKE ? OR IFNULL(oracle_key,'') LIKE ?
       )
       ORDER BY name_ar LIMIT ${lim}`,
      [like, like, like, like]
    );
  } catch (_) {
    return q(
      `SELECT id, code, name_ar, phone FROM crm_customer
       WHERE is_active = 1 AND (name_ar LIKE ? OR IFNULL(code,'') LIKE ? OR IFNULL(phone,'') LIKE ?)
       ORDER BY name_ar LIMIT ${lim}`,
      [like, like, like]
    );
  }
}

async function listLinkedCustomers(coordinatorId, { search = '', limit = 400 } = {}) {
  await ensureSchema();
  const id = Number(coordinatorId) || 0;
  if (id < 1) return [];
  const lim = Math.min(800, Math.max(1, Number(limit) || 400));
  const params = [id];
  let extra = '';
  if (search) {
    extra = ` AND (cu.name_ar LIKE ? OR IFNULL(cu.code,'') LIKE ?)`;
    const like = `%${search}%`;
    params.push(like, like);
  }
  return q(
    `SELECT cu.id, cu.code, cu.name_ar, cu.phone,
            COALESCE(rg.name_ar, '') AS region_name,
            COALESCE(ra.name_ar, '') AS address_name,
            cu.region_id, cu.region_address_id
     FROM crm_customer_coordinator cc
     INNER JOIN crm_customer cu ON cu.id = cc.customer_id
     LEFT JOIN crm_region rg ON rg.id = cu.region_id
     LEFT JOIN crm_region_address ra ON ra.id = cu.region_address_id
     WHERE cc.coordinator_id = ? AND cu.is_active = 1${extra}
     ORDER BY cu.name_ar
     LIMIT ${lim}`,
    params
  );
}

function parseCustomerIds(payload) {
  const raw = payload.customer_ids;
  let ids = [];
  if (Array.isArray(raw)) ids = raw.map(Number);
  else if (raw != null && raw !== '') ids = String(raw).split(',').map(Number);
  return [...new Set(ids.filter((n) => n > 0))];
}

async function validateCoordinatorAccount(payload, userId) {
  const makeLogin = String(payload.make_login || '') === '1' || String(payload.make_login || '') === 'on';
  if (!makeLogin) return { ok: true, makeLogin: false, userId };
  const username = String(payload.username || '').trim();
  const password = String(payload.password || '');
  const passwordConfirm = String(payload.password_confirm || '');
  if (username.length < 2) return { ok: false, error: 'اسم مستخدم المنسق مطلوب (حرفان على الأقل).' };
  if (/\s/.test(username)) return { ok: false, error: 'اسم المستخدم لا يجب أن يحتوي على مسافات.' };
  if (!userId && !password) return { ok: false, error: 'كلمة المرور مطلوبة لحساب الهاتف الجديد.' };
  if (password || passwordConfirm) {
    if (password !== passwordConfirm) return { ok: false, error: 'تأكيد كلمة المرور غير متطابق.' };
    if (password.length < 6) return { ok: false, error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' };
  }
  const dup = await q(`SELECT id FROM sys_user WHERE username = ? AND id <> ? LIMIT 1`, [username, userId || 0]);
  if (dup[0]) return { ok: false, error: 'اسم المستخدم مستخدم مسبقاً.' };
  const emailRaw = String(payload.email || '').trim();
  const email = emailRaw || `${username}@coord.hypex.local`;
  const dupEmail = await q(
    `SELECT id FROM sys_user WHERE LOWER(TRIM(email)) = LOWER(?) AND id <> ? LIMIT 1`,
    [email, userId || 0]
  );
  if (dupEmail[0]) return { ok: false, error: 'البريد الإلكتروني مستخدم لحساب آخر.' };
  return { ok: true, makeLogin: true, userId, username, password, email };
}

async function saveCoordinatorAccount(coordinatorId, payload, coordinatorName) {
  const makeLogin = String(payload.make_login || '') === '1' || String(payload.make_login || '') === 'on';
  const existing = await q(`SELECT id, user_id FROM crm_coordinator WHERE id = ? LIMIT 1`, [coordinatorId]);
  const userId = Number(existing[0]?.user_id || 0);
  if (!makeLogin) {
    if (userId > 0) {
      await q(`UPDATE sys_user SET is_active = 0 WHERE id = ? AND coordinator_id = ?`, [userId, coordinatorId]);
    }
    return { ok: true };
  }
  const username = String(payload.username || '').trim();
  const password = String(payload.password || '');
  const passwordConfirm = String(payload.password_confirm || '');
  if (username.length < 2) return { ok: false, error: 'اسم مستخدم المنسق مطلوب (حرفان على الأقل).' };
  if (/\s/.test(username)) return { ok: false, error: 'اسم المستخدم لا يجب أن يحتوي على مسافات.' };
  if (!userId && !password) return { ok: false, error: 'كلمة المرور مطلوبة لحساب الهاتف الجديد.' };
  if (password || passwordConfirm) {
    if (password !== passwordConfirm) return { ok: false, error: 'تأكيد كلمة المرور غير متطابق.' };
    if (password.length < 6) return { ok: false, error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' };
  }
  const dup = await q(`SELECT id FROM sys_user WHERE username = ? AND id <> ? LIMIT 1`, [username, userId || 0]);
  if (dup[0]) return { ok: false, error: 'اسم المستخدم مستخدم مسبقاً.' };

  const emailRaw = String(payload.email || '').trim();
  const email = emailRaw || `${username}@coord.hypex.local`;
  const dupEmail = await q(
    `SELECT id FROM sys_user WHERE LOWER(TRIM(email)) = LOWER(?) AND id <> ? LIMIT 1`,
    [email, userId || 0]
  );
  if (dupEmail[0]) return { ok: false, error: 'البريد الإلكتروني مستخدم لحساب آخر.' };

  const groupId = await ensureCoordinatorGroup();
  let savedUserId = userId;
  if (userId < 1) {
    const [ins] = await db.getPool().execute(
      `INSERT INTO sys_user (username, password_hash, full_name_ar, email, sales_rep_id, coordinator_id, is_active)
       VALUES (?,?,?,?,NULL,?,1)`,
      [username, hashPassword(password), coordinatorName, email, coordinatorId]
    );
    savedUserId = Number(ins.insertId);
  } else {
    await q(
      `UPDATE sys_user SET username=?, full_name_ar=?, email=?, sales_rep_id=NULL, coordinator_id=?, is_active=1 WHERE id=?`,
      [username, coordinatorName, email, coordinatorId, userId]
    );
    if (password) {
      await q(`UPDATE sys_user SET password_hash = ? WHERE id = ?`, [hashPassword(password), userId]);
    }
  }
  if (groupId > 0) {
    await q(`INSERT IGNORE INTO sys_user_group (user_id, group_id) VALUES (?,?)`, [savedUserId, groupId]);
  }
  const mobileGroup = await q(`SELECT id FROM sys_group WHERE code = 'MOBILE' LIMIT 1`);
  if (mobileGroup[0]) {
    await q(`INSERT IGNORE INTO sys_user_group (user_id, group_id) VALUES (?,?)`, [savedUserId, Number(mobileGroup[0].id)]);
  }
  await q(`UPDATE crm_coordinator SET user_id = ? WHERE id = ?`, [savedUserId, coordinatorId]);
  try {
    const { bumpPermissionsVersion } = require('../lib/permissionsVersion');
    await bumpPermissionsVersion();
  } catch (_) { /* */ }
  return { ok: true, user_id: savedUserId };
}

async function saveCoordinator(payload) {
  await ensureSchema();
  const id = Number(payload.id || 0);
  let code = String(payload.code || '').trim();
  const name = String(payload.name_ar || '').trim();
  const phone = nullIfEmpty(payload.phone);
  const address = nullIfEmpty(payload.address_ar);
  const notes = nullIfEmpty(payload.notes);
  if (!name) return { ok: false, error: 'اسم المنسق مطلوب.' };
  if (!code) code = await nextCode();
  const dup = id
    ? await q(`SELECT id FROM crm_coordinator WHERE code = ? AND id <> ? LIMIT 1`, [code, id])
    : await q(`SELECT id FROM crm_coordinator WHERE code = ? LIMIT 1`, [code]);
  if (dup[0]) return { ok: false, error: 'رمز المنسق مستخدم مسبقاً.' };

  let existingUserId = 0;
  if (id > 0) {
    const curUser = await q(`SELECT user_id FROM crm_coordinator WHERE id = ? LIMIT 1`, [id]);
    if (!curUser[0]) return { ok: false, error: 'المنسق غير موجود.' };
    existingUserId = Number(curUser[0].user_id || 0);
  }
  const accCheck = await validateCoordinatorAccount(payload, existingUserId);
  if (!accCheck.ok) return accCheck;

  let coordinatorId = id;
  if (id > 0) {
    const cur = await q(`SELECT id FROM crm_coordinator WHERE id = ? LIMIT 1`, [id]);
    if (!cur[0]) return { ok: false, error: 'المنسق غير موجود.' };
    await q(
      `UPDATE crm_coordinator SET code=?, name_ar=?, phone=?, address_ar=?, notes=? WHERE id=?`,
      [code, name, phone, address, notes, id]
    );
  } else {
    const [result] = await db.getPool().execute(
      `INSERT INTO crm_coordinator (code, name_ar, phone, address_ar, notes, is_active) VALUES (?,?,?,?,?,1)`,
      [code, name, phone, address, notes]
    );
    coordinatorId = Number(result.insertId);
  }

  const customerIds = parseCustomerIds(payload);
  await q(`DELETE FROM crm_customer_coordinator WHERE coordinator_id = ?`, [coordinatorId]);
  for (const cid of customerIds) {
    await q(
      `INSERT IGNORE INTO crm_customer_coordinator (customer_id, coordinator_id) VALUES (?,?)`,
      [cid, coordinatorId]
    );
  }

  const acc = await saveCoordinatorAccount(coordinatorId, payload, name);
  if (!acc.ok) return acc;
  return {
    ok: true,
    id: coordinatorId,
    message: id > 0 ? 'تم تحديث بيانات المنسق.' : 'تم إضافة المنسق.',
  };
}

async function setCoordinatorActive(id, active) {
  await ensureSchema();
  const cid = Number(id) || 0;
  if (cid < 1) return { ok: false, error: 'معرّف غير صالح.' };
  const flag = active ? 1 : 0;
  await q(`UPDATE crm_coordinator SET is_active = ? WHERE id = ?`, [flag, cid]);
  const rows = await q(`SELECT user_id FROM crm_coordinator WHERE id = ? LIMIT 1`, [cid]);
  const userId = Number(rows[0]?.user_id || 0);
  if (userId > 0) await q(`UPDATE sys_user SET is_active = ? WHERE id = ?`, [flag, userId]);
  return { ok: true, message: flag ? 'تم تفعيل المنسق.' : 'تم إيقاف المنسق.' };
}
function parseTourLines(payload, tourFrom, tourTo) {
  let raw = payload.lines_json || payload.lines || [];
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = []; }
  }
  if (!Array.isArray(raw)) raw = [];
  const lines = [];
  const seen = new Set();
  for (const ln of raw) {
    const customerId = Number(ln.customer_id || ln.id || 0);
    let wd = Number(ln.weekday);
    if (customerId < 1 || !Number.isFinite(wd) || wd < 0 || wd > 6) continue;
    wd = Math.floor(wd);
    const key = `${customerId}:${wd}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push({
      customer_id: customerId,
      weekday: wd,
      date_from: tourFrom,
      date_to: tourTo,
      region_id: Number(ln.region_id || 0) || null,
      region_address_id: Number(ln.region_address_id || 0) || null,
    });
  }
  return lines;
}

async function listTours({ coordinatorId = 0, limit = 120 } = {}) {
  await ensureSchema();
  const params = [];
  let where = 't.is_active = 1';
  if (coordinatorId > 0) {
    where += ' AND t.coordinator_id = ?';
    params.push(Number(coordinatorId));
  }
  return q(
    `SELECT t.id, t.coordinator_id, t.date_from, t.date_to, t.notes, t.status, t.posted_at,
            COALESCE(c.name_ar, '') AS coordinator_name,
            COALESCE(lc.cnt, 0) AS customer_count
     FROM sal_coord_tour t
     INNER JOIN crm_coordinator c ON c.id = t.coordinator_id
     LEFT JOIN (SELECT tour_id, COUNT(*) AS cnt FROM sal_coord_tour_line GROUP BY tour_id) lc ON lc.tour_id = t.id
     WHERE ${where}
     ORDER BY t.date_from DESC, t.id DESC
     LIMIT ${Math.min(200, Number(limit) || 120)}`,
    params
  );
}

async function getTour(id) {
  await ensureSchema();
  const tourId = Number(id) || 0;
  if (!tourId) return null;
  const rows = await q(
    `SELECT t.*, COALESCE(c.name_ar, '') AS coordinator_name, COALESCE(c.code, '') AS coordinator_code
     FROM sal_coord_tour t
     INNER JOIN crm_coordinator c ON c.id = t.coordinator_id
     WHERE t.id = ? LIMIT 1`,
    [tourId]
  );
  if (!rows[0]) return null;
  const lines = await q(
    `SELECT l.id, l.customer_id, l.weekday, l.region_id, l.region_address_id,
            cu.code AS customer_code, cu.name_ar AS customer_name,
            cu.latitude, cu.longitude,
            COALESCE(rg.name_ar, '') AS region_name,
            COALESCE(ra.name_ar, '') AS address_name
     FROM sal_coord_tour_line l
     INNER JOIN crm_customer cu ON cu.id = l.customer_id
     LEFT JOIN crm_region rg ON rg.id = COALESCE(l.region_id, cu.region_id)
     LEFT JOIN crm_region_address ra ON ra.id = COALESCE(l.region_address_id, cu.region_address_id)
     WHERE l.tour_id = ?
     ORDER BY l.weekday, l.sort_order, l.id`,
    [tourId]
  );
  return { ...rows[0], lines };
}

async function saveTour(payload, userId) {
  await ensureSchema();
  const id = Number(payload.id || 0);
  const coordinatorId = Number(payload.coordinator_id || 0);
  const dateFromIn = normalizeIsoDate(payload.date_from);
  const dateToIn = normalizeIsoDate(payload.date_to);
  const notes = nullIfEmpty(payload.notes);
  if (coordinatorId < 1) return { ok: false, error: 'اختر المنسق.' };
  const snap = snapTourToFullMonth(dateFromIn || dateToIn, dateToIn);
  const dateFrom = snap.from;
  const dateTo = snap.to;
  const lines = parseTourLines(payload, dateFrom, dateTo);
  if (!lines.length) return { ok: false, error: 'اختر يوماً ثم أضف عميلاً واحداً على الأقل.' };
  const coord = await q(`SELECT id FROM crm_coordinator WHERE id = ? AND is_active = 1 LIMIT 1`, [coordinatorId]);
  if (!coord[0]) return { ok: false, error: 'المنسق غير موجود أو غير نشط.' };

  const custIds = [...new Set(lines.map((ln) => ln.customer_id))];
  const ph = custIds.map(() => '?').join(',');
  const linked = await q(
    `SELECT customer_id FROM crm_customer_coordinator WHERE coordinator_id = ? AND customer_id IN (${ph})`,
    [coordinatorId, ...custIds]
  );
  const linkedSet = new Set(linked.map((r) => Number(r.customer_id)));
  const bad = custIds.filter((cid) => !linkedSet.has(cid));
  if (bad.length) {
    return { ok: false, error: `لا يمكن إضافة عملاء غير مربوطين بالمنسق (عدد: ${bad.length}). اربط العملاء من بطاقة المنسق أولاً.` };
  }

  const overlap = await q(
    `SELECT id FROM sal_coord_tour
     WHERE coordinator_id = ? AND is_active = 1 AND id <> ? AND date_from <= ? AND date_to >= ?
     LIMIT 1`,
    [coordinatorId, id || 0, dateTo, dateFrom]
  );
  if (overlap[0]) {
    return { ok: false, error: `تتداخل الفترة مع جولة أخرى لنفس المنسق (#${overlap[0].id}).` };
  }

  const conn = await db.getPool().getConnection();
  try {
    await conn.beginTransaction();
    let tourId = id;
    if (tourId > 0) {
      const [cur] = await conn.execute(`SELECT id, status FROM sal_coord_tour WHERE id = ? LIMIT 1`, [tourId]);
      if (!cur[0]) {
        await conn.rollback();
        return { ok: false, error: 'الجولة غير موجودة.' };
      }
      if (String(cur[0].status) === 'posted') {
        await conn.rollback();
        return { ok: false, error: 'الجولة مرحّلة — فك الترحيل أولاً للتعديل.' };
      }
      await conn.execute(
        `UPDATE sal_coord_tour SET coordinator_id=?, date_from=?, date_to=?, notes=?, updated_by=?, status='draft' WHERE id=?`,
        [coordinatorId, dateFrom, dateTo, notes, userId || null, tourId]
      );
      await conn.execute(`DELETE FROM sal_coord_tour_line WHERE tour_id = ?`, [tourId]);
    } else {
      const [ins] = await conn.execute(
        `INSERT INTO sal_coord_tour (coordinator_id, date_from, date_to, notes, status, is_active, created_by, updated_by)
         VALUES (?,?,?,?, 'draft', 1, ?, ?)`,
        [coordinatorId, dateFrom, dateTo, notes, userId || null, userId || null]
      );
      tourId = Number(ins.insertId);
    }
    let sort = 0;
    for (const ln of lines) {
      await conn.execute(
        `INSERT INTO sal_coord_tour_line
           (tour_id, customer_id, date_from, date_to, weekday, region_id, region_address_id, sort_order)
         VALUES (?,?,?,?,?,?,?,?)`,
        [tourId, ln.customer_id, ln.date_from, ln.date_to, ln.weekday, ln.region_id, ln.region_address_id, sort++]
      );
    }
    await conn.commit();
    return { ok: true, id: tourId, message: `تم حفظ الجولة (مسودة) · ${lines.length} تعيين` };
  } catch (e) {
    await conn.rollback();
    console.error('saveCoordTour', e.message);
    return { ok: false, error: 'تعذر حفظ الجولة.' };
  } finally {
    conn.release();
  }
}

async function rebuildDailyRoutes(coordinatorId, tourId, from, to) {
  const lines = await q(
    `SELECT customer_id, weekday, sort_order FROM sal_coord_tour_line WHERE tour_id = ? ORDER BY weekday, sort_order, id`,
    [tourId]
  );
  for (const day of daysBetween(from, to)) {
    const wd = weekdayOfIso(day);
    const dayLines = lines.filter((ln) => Number(ln.weekday) === Number(wd));
    const existing = await q(
      `SELECT id FROM sal_coord_route WHERE coordinator_id = ? AND route_date = ? LIMIT 1`,
      [coordinatorId, day]
    );
    let routeId = Number(existing[0]?.id || 0);
    if (!routeId) {
      const [ins] = await db.getPool().execute(
        `INSERT INTO sal_coord_route (coordinator_id, tour_id, route_date, notes, is_active) VALUES (?,?,?,?,1)`,
        [coordinatorId, tourId, day, 'جولة منسق']
      );
      routeId = Number(ins.insertId);
    } else {
      await q(`UPDATE sal_coord_route SET tour_id = ?, is_active = 1 WHERE id = ?`, [tourId, routeId]);
    }
    const planned = new Set(dayLines.map((ln) => Number(ln.customer_id)));
    const current = await q(`SELECT id, customer_id, visit_checkin_at FROM sal_coord_route_line WHERE route_id = ?`, [routeId]);
    for (const row of current) {
      if (!planned.has(Number(row.customer_id)) && !row.visit_checkin_at) {
        await q(`DELETE FROM sal_coord_route_line WHERE id = ?`, [row.id]);
      }
    }
    const have = new Set(current.map((r) => Number(r.customer_id)));
    let sort = 0;
    for (const ln of dayLines) {
      sort += 1;
      if (have.has(Number(ln.customer_id))) continue;
      await q(
        `INSERT INTO sal_coord_route_line (route_id, customer_id, sort_order) VALUES (?,?,?)`,
        [routeId, ln.customer_id, sort]
      );
    }
  }
}

async function postTour(id, userId) {
  await ensureSchema();
  const tour = await getTour(id);
  if (!tour) return { ok: false, error: 'الجولة غير موجودة.' };
  if (String(tour.status) === 'posted') return { ok: false, error: 'الجولة مرحّلة مسبقاً.' };
  if (!(tour.lines || []).length) return { ok: false, error: 'لا يمكن ترحيل جولة بلا عملاء.' };
  await q(
    `UPDATE sal_coord_tour SET status='posted', posted_at=NOW(), posted_by=?, updated_by=? WHERE id=?`,
    [userId || null, userId || null, Number(id)]
  );
  await rebuildDailyRoutes(
    Number(tour.coordinator_id),
    Number(tour.id),
    String(tour.date_from).slice(0, 10),
    String(tour.date_to).slice(0, 10)
  );
  return { ok: true, message: 'تم ترحيل الجولة. خط السير اليومي جاهز لتطبيق المنسق لاحقاً.' };
}

async function unpostTour(id, userId) {
  await ensureSchema();
  const tour = await getTour(id);
  if (!tour) return { ok: false, error: 'الجولة غير موجودة.' };
  if (String(tour.status) !== 'posted') return { ok: false, error: 'الجولة ليست مرحّلة.' };
  await q(
    `UPDATE sal_coord_tour SET status='draft', posted_at=NULL, posted_by=NULL, updated_by=? WHERE id=?`,
    [userId || null, Number(id)]
  );
  return { ok: true, message: 'تم فك ترحيل الجولة.' };
}

async function deleteTour(id) {
  await ensureSchema();
  const tour = await getTour(id);
  if (!tour) return { ok: false, error: 'الجولة غير موجودة.' };
  if (String(tour.status) === 'posted') return { ok: false, error: 'لا يمكن حذف جولة مرحّلة. فك الترحيل أولاً.' };
  await q(`UPDATE sal_coord_tour SET is_active = 0 WHERE id = ?`, [Number(id)]);
  return { ok: true, message: 'تم حذف الجولة.' };
}
function parseMapCoords(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) < 0.0001 && Math.abs(b) < 0.0001) return null;
  if (a < -90 || a > 90 || b < -180 || b > 180) return null;
  return { lat: a, lng: b };
}

async function getTourMapData(tourId, mapDate = '') {
  const tour = await getTour(tourId);
  if (!tour) return null;
  const date = normalizeIsoDate(mapDate);
  const byCust = new Map();
  for (const ln of tour.lines || []) {
    if (date) {
      const wd = weekdayOfIso(date);
      if (Number(ln.weekday) !== Number(wd)) continue;
    }
    const cid = Number(ln.customer_id);
    if (byCust.has(cid)) continue;
    const coords = parseMapCoords(ln.latitude, ln.longitude);
    byCust.set(cid, {
      customer_id: cid,
      code: ln.customer_code || '',
      name: ln.customer_name || '',
      region_name: ln.region_name || '',
      lat: coords ? coords.lat : null,
      lng: coords ? coords.lng : null,
      has_gps: !!coords,
      visited: false,
      visit_checkin_at: null,
    });
  }
  const params = [Number(tour.coordinator_id), String(tour.date_from).slice(0, 10), String(tour.date_to).slice(0, 10)];
  let dateSql = '';
  if (date) {
    dateSql = ' AND r.route_date = ?';
    params.push(date);
  }
  const visits = await q(
    `SELECT l.customer_id, l.visit_checkin_at, l.checkin_lat, l.checkin_lng
     FROM sal_coord_route_line l
     INNER JOIN sal_coord_route r ON r.id = l.route_id
     WHERE r.coordinator_id = ? AND r.route_date BETWEEN ? AND ? AND l.visit_checkin_at IS NOT NULL${dateSql}`,
    params
  );
  for (const v of visits) {
    const point = byCust.get(Number(v.customer_id));
    if (!point) continue;
    point.visited = true;
    point.visit_checkin_at = v.visit_checkin_at;
    if (!point.has_gps) {
      const c = parseMapCoords(v.checkin_lat, v.checkin_lng);
      if (c) {
        point.lat = c.lat;
        point.lng = c.lng;
        point.has_gps = true;
      }
    }
  }
  const points = [...byCust.values()];
  return {
    tour,
    points,
    totals: {
      customers: points.length,
      with_gps: points.filter((p) => p.has_gps).length,
      visited: points.filter((p) => p.visited).length,
    },
  };
}

async function reportVisits({ from, to, coordinatorIds = [], customerIds = [], limit = 1500 } = {}) {
  await ensureSchema();
  const where = ['r.route_date BETWEEN ? AND ?', 'l.visit_checkin_at IS NOT NULL'];
  const params = [from, to];
  if (coordinatorIds.length) {
    where.push(`r.coordinator_id IN (${coordinatorIds.map(() => '?').join(',')})`);
    params.push(...coordinatorIds);
  }
  if (customerIds.length) {
    where.push(`l.customer_id IN (${customerIds.map(() => '?').join(',')})`);
    params.push(...customerIds);
  }
  return q(
    `SELECT l.id, r.route_date, r.coordinator_id, c.name_ar AS coordinator_name,
            l.customer_id, cu.code AS customer_code, cu.name_ar AS customer_name,
            l.visit_checkin_at, l.visit_checkout_at, l.checkin_method, l.visit_notes,
            l.checkin_lat, l.checkin_lng
     FROM sal_coord_route_line l
     INNER JOIN sal_coord_route r ON r.id = l.route_id
     INNER JOIN crm_coordinator c ON c.id = r.coordinator_id
     INNER JOIN crm_customer cu ON cu.id = l.customer_id
     WHERE ${where.join(' AND ')}
     ORDER BY r.route_date DESC, l.visit_checkin_at DESC
     LIMIT ${Math.min(3000, Number(limit) || 1500)}`,
    params
  );
}

async function reportTours({ from, to, coordinatorId = 0 } = {}) {
  await ensureSchema();
  const params = [to, from];
  let extra = '';
  if (coordinatorId > 0) {
    extra = ' AND t.coordinator_id = ?';
    params.push(coordinatorId);
  }
  return q(
    `SELECT t.id, t.coordinator_id, c.name_ar AS coordinator_name, t.date_from, t.date_to, t.status,
            (SELECT COUNT(*) FROM sal_coord_tour_line l WHERE l.tour_id = t.id) AS plan_count,
            (SELECT COUNT(*) FROM sal_coord_route r
              INNER JOIN sal_coord_route_line rl ON rl.route_id = r.id
              WHERE r.tour_id = t.id AND rl.visit_checkin_at IS NOT NULL) AS visit_count
     FROM sal_coord_tour t
     INNER JOIN crm_coordinator c ON c.id = t.coordinator_id
     WHERE t.is_active = 1 AND t.date_from <= ? AND t.date_to >= ?${extra}
     ORDER BY t.date_from DESC, t.id DESC
     LIMIT 300`,
    params
  );
}

function userLabel(full, username) {
  const n = String(full || '').trim();
  const u = String(username || '').trim();
  return n || u || 'منسق';
}

async function coordinatorGpsLive({ onlineSec = 60, includeDay = true, search = '' } = {}) {
  await ensureSchema();
  const onlineSeconds = Math.max(15, Math.min(12 * 3600, Number(onlineSec) || 60));
  const where = [
    'u.is_active = 1',
    'u.coordinator_id IS NOT NULL',
    'u.coordinator_id > 0',
  ];
  const params = [];
  if (search) {
    where.push('(u.username LIKE ? OR IFNULL(u.full_name_ar,\'\') LIKE ? OR IFNULL(c.name_ar,\'\') LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like);
  }
  const windowSec = includeDay ? Math.max(onlineSeconds, 24 * 3600) : onlineSeconds;
  where.push(`ul.captured_at >= DATE_SUB(NOW(), INTERVAL ${Number(windowSec)} SECOND)`);
  let raw = [];
  try {
    raw = await q(
      `SELECT ul.user_id, ul.latitude, ul.longitude, ul.gps_accuracy, ul.gps_source,
              ul.gps_place, ul.gps_landmark, ul.captured_at,
              u.username, u.full_name_ar, u.coordinator_id,
              TIMESTAMPDIFF(SECOND, ul.captured_at, NOW()) AS age_sec
       FROM sys_user_location ul
       INNER JOIN sys_user u ON u.id = ul.user_id
       LEFT JOIN crm_coordinator c ON c.id = u.coordinator_id
       WHERE ${where.join(' AND ')}
       ORDER BY ul.captured_at DESC
       LIMIT 500`,
      params
    );
  } catch (e) {
    console.error('coordinatorGpsLive', e.message);
    raw = [];
  }
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const byUser = new Map();
  for (const r of raw) {
    const uid = Number(r.user_id);
    if (byUser.has(uid)) continue;
    const lat = Number(r.latitude);
    const lng = Number(r.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const ageSec = Math.max(0, Number(r.age_sec) || 0);
    const isOnline = ageSec <= onlineSeconds;
    if (!includeDay && !isOnline) continue;
    if (includeDay && !isOnline) {
      const captured = String(r.captured_at || '').slice(0, 10);
      if (captured !== todayIso) continue;
    }
    byUser.set(uid, {
      user_id: uid,
      user_label: userLabel(r.full_name_ar, r.username),
      username: String(r.username || ''),
      latitude: lat,
      longitude: lng,
      gps_accuracy: r.gps_accuracy != null ? Number(r.gps_accuracy) : null,
      gps_source: r.gps_source || null,
      captured_at: r.captured_at,
      age_sec: ageSec,
      is_online: isOnline,
      is_sales_rep: true,
      status: isOnline ? 'online' : 'offline',
      status_label: isOnline ? 'متصل' : 'منسق — آخر موقع',
    });
  }
  const markers = [...byUser.values()];
  const online = markers.filter((m) => m.is_online).length;
  const hint = markers.length
    ? ''
    : 'لا يوجد منسق متصل. التتبع يظهر بعد تشغيل تطبيق المنسق وإرسال الموقع.';
  return {
    ok: true,
    server_time: new Date().toISOString(),
    online_seconds: onlineSeconds,
    counts: { total: markers.length, online, away: markers.length - online, offline: markers.length - online },
    hint,
    last_pings: [],
    markers,
    points: markers,
    online,
    total: markers.length,
    map: {
      tile_url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      attribution: '© Esri — OpenStreetMap contributors',
      default_lat: 31.9539,
      default_lng: 35.9106,
      default_zoom: 8,
    },
  };
}

async function coordinatorTrackUsers() {
  await ensureSchema();
  try {
    const rows = await q(
      `SELECT u.id AS user_id, u.username, u.full_name_ar
       FROM sys_user u
       WHERE u.is_active = 1 AND u.coordinator_id IS NOT NULL AND u.coordinator_id > 0
         AND (
           EXISTS (SELECT 1 FROM sys_user_location ul WHERE ul.user_id = u.id)
           OR EXISTS (SELECT 1 FROM sys_user_location_track t WHERE t.user_id = u.id)
         )
       ORDER BY u.full_name_ar, u.username
       LIMIT 300`
    );
    return rows.map((r) => ({
      user_id: Number(r.user_id),
      username: String(r.username || ''),
      user_label: userLabel(r.full_name_ar, r.username),
    }));
  } catch {
    return [];
  }
}

async function isCoordinatorUser(userId) {
  await ensureSchema();
  const rows = await q(
    `SELECT id FROM sys_user WHERE id = ? AND coordinator_id IS NOT NULL AND coordinator_id > 0 LIMIT 1`,
    [Number(userId) || 0]
  );
  return !!rows[0];
}

module.exports = {
  ensureSchema,
  normalizeIsoDate,
  monthBoundsIso,
  listCoordinators,
  listSimple,
  getCoordinator,
  searchCustomers,
  listLinkedCustomers,
  saveCoordinator,
  setCoordinatorActive,
  listTours,
  getTour,
  saveTour,
  postTour,
  unpostTour,
  deleteTour,
  getTourMapData,
  reportVisits,
  reportTours,
  coordinatorGpsLive,
  coordinatorTrackUsers,
  isCoordinatorUser,
};