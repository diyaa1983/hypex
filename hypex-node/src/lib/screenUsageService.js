'use strict';

const db = require('../db');
const auth = require('../auth');
const { resolveScreen } = require('./screenMap');
const { permCodeForRoute } = require('./routePermissions');

const BLOCKED = new Set(['dashboard', 'menu_hub', 'favorites_empty', 'login', 'logout']);

async function ensureSchema() {
  await db.query(
    `CREATE TABLE IF NOT EXISTS sys_user_screen_hit (
      user_id INT UNSIGNED NOT NULL,
      screen_code VARCHAR(64) NOT NULL,
      hit_count INT UNSIGNED NOT NULL DEFAULT 1,
      last_hit_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, screen_code),
      KEY ix_user_hits (user_id, hit_count, last_hit_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );
}

function isBlocked(code) {
  return BLOCKED.has(String(code || '').trim());
}

function canOpen(user, screenCode) {
  const code = String(screenCode || '').trim();
  if (!code || isBlocked(code)) return false;
  const sc = resolveScreen(code);
  if (!sc) return false;
  if (user && user.is_admin) return true;
  const perm = permCodeForRoute(sc.r) || sc.r;
  return perm !== '' && auth.userCan(user, perm);
}

async function recordHit(userId, screenCode) {
  const uid = Number(userId || 0);
  const code = String(screenCode || '').trim();
  if (uid < 1 || !code || isBlocked(code)) return;
  if (!resolveScreen(code)) return;
  try {
    await ensureSchema();
    await db.query(
      `INSERT INTO sys_user_screen_hit (user_id, screen_code, hit_count, last_hit_at)
       VALUES (?, ?, 1, NOW())
       ON DUPLICATE KEY UPDATE hit_count = hit_count + 1, last_hit_at = NOW()`,
      [uid, code]
    );
  } catch (e) {
    console.error('screenUsage.recordHit', e.message || e);
  }
}

/** أعلى الشاشات/التقارير استخداماً؛ احتياطي من المفضلة إن لم يوجد سجل */
async function topLinksForUser(user, limit = 8, favoriteCodes = []) {
  const uid = Number(user && user.id);
  const max = Math.max(1, Math.min(12, Number(limit) || 8));
  if (uid < 1) return [];

  const out = [];
  const seen = new Set();

  const pushCode = (code) => {
    const c = String(code || '').trim();
    if (!c || seen.has(c) || !canOpen(user, c)) return;
    const sc = resolveScreen(c);
    if (!sc || !sc.path) return;
    seen.add(c);
    out.push({
      code: c,
      label: String(sc.label || c),
      href: String(sc.path),
      icon: String(sc.icon || '·'),
      kind: String(sc.kind || 'screen'),
      domain: String(sc.domainTitle || sc.domain || ''),
    });
  };

  try {
    await ensureSchema();
    const take = Math.max(1, max * 3);
    const rows = await db.query(
      'SELECT screen_code FROM sys_user_screen_hit\n'
      + '       WHERE user_id = ?\n'
      + '       ORDER BY hit_count DESC, last_hit_at DESC\n'
      + '       LIMIT ' + take,
      [uid]
    );
    for (const r of rows || []) {
      pushCode(r.screen_code);
      if (out.length >= max) return out;
    }
  } catch (e) {
    console.error('screenUsage.topLinks', e.message || e);
  }

  for (const code of favoriteCodes || []) {
    pushCode(code);
    if (out.length >= max) break;
  }
  return out;
}

module.exports = {
  ensureSchema,
  isBlocked,
  canOpen,
  recordHit,
  topLinksForUser,
};
