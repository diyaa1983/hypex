'use strict';

const db = require('../db');

async function q(sql, params = []) {
  try {
    return await db.query(sql, params);
  } catch (e) {
    console.error('gps', e.message);
    return [];
  }
}

function mapUrl(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || (a === 0 && b === 0)) return '';
  return `https://www.google.com/maps?q=${a},${b}`;
}

function coordsValid(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  return (
    Number.isFinite(a) &&
    Number.isFinite(b) &&
    a >= -90 &&
    a <= 90 &&
    b >= -180 &&
    b <= 180 &&
    !(Math.abs(a) < 1e-6 && Math.abs(b) < 1e-6)
  );
}

function ageLabel(ageSec) {
  const s = Math.max(0, Number(ageSec) || 0);
  if (s < 15) return 'الآن';
  if (s < 60) return 'قبل ' + s + ' ث';
  if (s < 3600) {
    const m = Math.floor(s / 60);
    return m === 1 ? 'قبل دقيقة' : 'قبل ' + m + ' دقيقة';
  }
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    return h === 1 ? 'قبل ساعة' : 'قبل ' + h + ' ساعة';
  }
  const d = Math.floor(s / 86400);
  return d === 1 ? 'قبل يوم' : 'قبل ' + d + ' يوم';
}

function sourceLabel(src) {
  const s = String(src || '').toLowerCase();
  if (s === 'mobile') return 'هاتف';
  if (s === 'desktop' || s === 'windows') return 'سطح المكتب';
  return s || '—';
}

function userLabel(full, user) {
  const f = String(full || '').trim();
  return f || String(user || '').trim() || '—';
}

function placeLabel(row) {
  const place = String(row.gps_place || '').trim();
  const mark = String(row.gps_landmark || '').trim();
  if (place && mark) return place + ' · ' + mark;
  return place || mark || '—';
}

function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toR = (d) => (d * Math.PI) / 180;
  const dLat = toR(lat2 - lat1);
  const dLng = toR(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}


function pointToSegmentM(lat, lng, lat1, lng1, lat2, lng2) {
  const toR = (d) => (d * Math.PI) / 180;
  const x = toR(lng);
  const y = toR(lat);
  const x1 = toR(lng1);
  const y1 = toR(lat1);
  const x2 = toR(lng2);
  const y2 = toR(lat2);
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) {
    return haversineM(lat, lng, lat1, lng1);
  }
  let t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
  t = Math.max(0, Math.min(1, t));
  const projLat = ((y1 + t * dy) * 180) / Math.PI;
  const projLng = ((x1 + t * dx) * 180) / Math.PI;
  return haversineM(lat, lng, projLat, projLng);
}

/** طيّ تذبذب GPS أثناء التوقف — لا تُرسم خطوط عشوائية في نفس الموقع */
function collapseStationary(points, radiusMeters = 65) {
  const n = points.length;
  if (n < 3) return points;
  const out = [];
  let anchor = points[0];
  out.push(anchor);
  let lastInCluster = null;
  for (let i = 1; i < n; i++) {
    const cur = points[i];
    const d = haversineM(anchor.latitude, anchor.longitude, cur.latitude, cur.longitude);
    if (d <= radiusMeters) {
      lastInCluster = cur;
      continue;
    }
    if (lastInCluster) {
      const leaveTs = Number(lastInCluster.ts || 0);
      const anchorTs = Number(anchor.ts || 0);
      if (leaveTs > anchorTs) out.push(lastInCluster);
    }
    out.push(cur);
    anchor = cur;
    lastInCluster = null;
  }
  if (lastInCluster) {
    const leaveTs = Number(lastInCluster.ts || 0);
    const anchorTs = Number(anchor.ts || 0);
    const lastOut = out[out.length - 1];
    const lastOutTs = Number(lastOut.ts || 0);
    if (leaveTs > anchorTs && leaveTs > lastOutTs) out.push(lastInCluster);
  }
  return out.length >= 2 ? out : points;
}

function removeGpsSpikes(points) {
  const n = points.length;
  if (n < 3) return points;
  const clean = [points[0]];
  for (let i = 1; i < n - 1; i++) {
    const prev = clean[clean.length - 1];
    const cur = points[i];
    const next = points[i + 1];
    const dPrev = haversineM(prev.latitude, prev.longitude, cur.latitude, cur.longitude);
    const dNext = haversineM(cur.latitude, cur.longitude, next.latitude, next.longitude);
    const dDirect = haversineM(prev.latitude, prev.longitude, next.latitude, next.longitude);
    const gap = Math.max(1, Number(cur.ts || 0) - Number(prev.ts || 0));
    if (dPrev > 30 && dNext > 30 && dDirect < dPrev * 0.5 && gap <= 90) continue;
    if (dDirect > 5 && dPrev + dNext > dDirect * 2.1 && dDirect < 100) continue;
    clean.push(cur);
  }
  clean.push(points[n - 1]);
  return clean;
}

function cleanTrackPoints(points) {
  if (!points || points.length < 3) return points || [];
  let filtered = [];
  for (const pt of points) {
    const acc = pt.gps_accuracy;
    if (acc != null && Number(acc) > 120) continue;
    filtered.push(pt);
  }
  if (filtered.length < 2) filtered = points.slice();
  filtered = collapseStationary(filtered, 65);
  return removeGpsSpikes(filtered);
}

function dedupePath(path, minMeters = 18) {
  if (!path || path.length < 2) return path || [];
  const out = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const prev = out[out.length - 1];
    const cur = path[i];
    const lat1 = Number(prev.latitude != null ? prev.latitude : prev.lat);
    const lng1 = Number(prev.longitude != null ? prev.longitude : prev.lng);
    const lat2 = Number(cur.latitude != null ? cur.latitude : cur.lat);
    const lng2 = Number(cur.longitude != null ? cur.longitude : cur.lng);
    if (haversineM(lat1, lng1, lat2, lng2) < minMeters) continue;
    out.push(cur);
  }
  const last = path[path.length - 1];
  const lastOut = out[out.length - 1];
  if (last !== lastOut) out.push(last);
  return out;
}

function simplifyPath(path, toleranceMeters = 14) {
  const n = path.length;
  if (n < 3) return path;
  const keep = new Array(n).fill(false);
  keep[0] = true;
  keep[n - 1] = true;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [start, end] = stack.pop();
    if (end <= start + 1) continue;
    let maxDist = -1;
    let index = start;
    const a = path[start];
    const b = path[end];
    const aLat = Number(a.latitude != null ? a.latitude : a.lat);
    const aLng = Number(a.longitude != null ? a.longitude : a.lng);
    const bLat = Number(b.latitude != null ? b.latitude : b.lat);
    const bLng = Number(b.longitude != null ? b.longitude : b.lng);
    for (let i = start + 1; i < end; i++) {
      const p = path[i];
      const lat = Number(p.latitude != null ? p.latitude : p.lat);
      const lng = Number(p.longitude != null ? p.longitude : p.lng);
      const d = pointToSegmentM(lat, lng, aLat, aLng, bLat, bLng);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (maxDist > toleranceMeters) {
      keep[index] = true;
      stack.push([start, index], [index, end]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(path[i]);
  return out;
}

function prepareTrackLine(path) {
  const deduped = dedupePath(path, 20);
  if (deduped.length < 2) return [];
  const simplified = simplifyPath(deduped, 16);
  if (simplified.length < 2) return deduped;
  return dedupePath(simplified, 10);
}


function mapMarkerRow(r, onlineSeconds) {
  const lat = Number(r.latitude);
  const lng = Number(r.longitude);
  if (!coordsValid(lat, lng)) return null;
  const ageSec = Math.max(0, Number(r.age_sec) || 0);
  const isOnline = ageSec <= onlineSeconds;
  const rawSrc = String(r.gps_source || '').trim();
  const isRep = Number(r.sales_rep_id || 0) > 0 || Number(r.is_sales_rep || 0) === 1;
  return {
    user_id: Number(r.user_id),
    user_label: userLabel(r.full_name_ar, r.username),
    username: String(r.username || ''),
    latitude: lat,
    longitude: lng,
    gps_accuracy:
      r.gps_accuracy != null && r.gps_accuracy !== '' ? Number(r.gps_accuracy) : null,
    accuracy_label:
      r.gps_accuracy != null && r.gps_accuracy !== ''
        ? Math.round(Number(r.gps_accuracy)) + ' م'
        : '',
    gps_source: rawSrc || null,
    source_label: sourceLabel(rawSrc),
    place_label: placeLabel(r),
    captured_at: r.captured_at,
    age_sec: ageSec,
    age_label: ageLabel(ageSec),
    is_online: isOnline,
    is_sales_rep: isRep,
    status: isOnline ? 'online' : 'offline',
    status_label: isOnline ? 'متصل' : isRep ? 'مندوب — آخر موقع' : 'غير متصل',
    map_url: mapUrl(lat, lng),
  };
}

/** Live markers — شكل متوافق مع PHP api/user_gps_tracker_live.php */
async function ensureGpsTrackGroupTable() {
  await q(
    `CREATE TABLE IF NOT EXISTS sys_gps_track_group (
       group_id INT UNSIGNED NOT NULL,
       PRIMARY KEY (group_id)
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );
}

/** @returns {Promise<number[]>} */
async function listGpsTrackGroupIds() {
  await ensureGpsTrackGroupTable();
  const rows = await q('SELECT group_id FROM sys_gps_track_group ORDER BY group_id');
  return (rows || []).map((r) => Number(r.group_id)).filter((id) => id > 0);
}

/**
 * مندوبون فقط ضمن مجموعات تتبّع مفعّلة من شاشة الصلاحيات.
 * إن لم تُحدد أي مجموعة → لا أحد.
 * @returns {Promise<{sql:string, params:number[]}>}
 */
async function gpsTrackUserFilterSql(userAlias = 'u') {
  const ids = await listGpsTrackGroupIds();
  if (!ids.length) {
    return { sql: ' AND 1=0 ', params: [] };
  }
  const ph = ids.map(() => '?').join(',');
  return {
    sql:
      ` AND ${userAlias}.sales_rep_id IS NOT NULL AND ${userAlias}.sales_rep_id > 0` +
      ` AND EXISTS (` +
      `   SELECT 1 FROM sys_user_group ug` +
      `   WHERE ug.user_id = ${userAlias}.id AND ug.group_id IN (${ph})` +
      ` )`,
    params: ids,
  };
}

async function saveGpsTrackGroups(groupIds) {
  await ensureGpsTrackGroupTable();
  const ids = [
    ...new Set(
      (Array.isArray(groupIds) ? groupIds : [])
        .map((x) => Number(x))
        .filter((id) => id > 0)
    ),
  ];
  await q('DELETE FROM sys_gps_track_group');
  for (const id of ids) {
    const ok = await q('SELECT id FROM sys_group WHERE id = ? LIMIT 1', [id]);
    if (ok && ok.length) {
      await q('INSERT INTO sys_gps_track_group (group_id) VALUES (?)', [id]);
    }
  }
  return { ok: true, message: 'تم حفظ مجموعات تتبع مواقع المندوبين.' };
}

async function liveTrackerPayload({
  onlineSec = 60,
  includeStale = false,
  includeDayReps = true,
  q: search = '',
} = {}) {
  const onlineSeconds = Math.max(15, Math.min(12 * 3600, Number(onlineSec) || 60));
  const windowSec = includeStale ? Math.max(onlineSeconds, 24 * 3600) : onlineSeconds;
  const track = await gpsTrackUserFilterSql('u');

  const where = [
    'u.is_active = 1',
    `ul.captured_at >= DATE_SUB(NOW(), INTERVAL ${Number(windowSec)} SECOND)`,
  ];
  const params = [...track.params];
  where.push(track.sql.replace(/^\s*AND\s+/i, ''));
  if (search) {
    const like = `%${search}%`;
    where.push(`(u.username LIKE ? OR IFNULL(u.full_name_ar,'') LIKE ?)`);
    params.push(like, like);
  }

  const raw = await q(
    `SELECT ul.user_id, ul.latitude, ul.longitude, ul.gps_accuracy, ul.gps_source,
            ul.gps_place, ul.gps_landmark, ul.captured_at,
            u.username, u.full_name_ar, u.sales_rep_id,
            TIMESTAMPDIFF(SECOND, ul.captured_at, NOW()) AS age_sec
     FROM sys_user_location ul
     INNER JOIN sys_user u ON u.id = ul.user_id
     WHERE ${where.join(' AND ')}
     ORDER BY ul.captured_at DESC
     LIMIT 500`,
    params
  );

  const byUser = new Map();
  for (const r of raw) {
    const uid = Number(r.user_id);
    if (byUser.has(uid)) continue; // أحدث نبضة أولاً بسبب ORDER BY DESC
    const m = mapMarkerRow(r, onlineSeconds);
    if (!m) continue;
    if (!includeStale && !m.is_online) continue;
    byUser.set(uid, m);
  }

  // مندوبو اليوم: آخر موقع معروف لليوم حتى لو أقدم من نافذة «متصل»
  // (نفس فلتر مجموعات التتبع)
  if (includeDayReps && !includeStale) {
    const repParams = [...track.params];
    let repSearch = '';
    if (search) {
      const like = `%${search}%`;
      repSearch = ` AND (u.username LIKE ? OR IFNULL(u.full_name_ar,'') LIKE ?)`;
      repParams.push(like, like);
    }
    const dayReps = await q(
      `SELECT ul.user_id, ul.latitude, ul.longitude, ul.gps_accuracy, ul.gps_source,
              ul.gps_place, ul.gps_landmark, ul.captured_at,
              u.username, u.full_name_ar, u.sales_rep_id,
              TIMESTAMPDIFF(SECOND, ul.captured_at, NOW()) AS age_sec,
              1 AS is_sales_rep
       FROM sys_user_location ul
       INNER JOIN sys_user u ON u.id = ul.user_id AND u.is_active = 1
       WHERE DATE(ul.captured_at) = CURDATE()
         ${track.sql}
         ${repSearch}
       ORDER BY ul.captured_at DESC
       LIMIT 500`,
      repParams
    );
    for (const r of dayReps) {
      const uid = Number(r.user_id);
      if (byUser.has(uid)) continue;
      const m = mapMarkerRow(r, onlineSeconds);
      if (m) byUser.set(uid, m);
    }
  }

  const markers = [...byUser.values()].sort((a, b) => {
    if (a.is_online !== b.is_online) return a.is_online ? -1 : 1;
    return (a.age_sec || 0) - (b.age_sec || 0);
  });

  const lastPings = await recentSnapshots(8);
  const trackIds = await listGpsTrackGroupIds();
  let hint = '';
  if (!trackIds.length) {
    hint =
      'لم تُحدد مجموعات للتتبع. من شاشة الصلاحيات ضع علامة ✓ بجانب المجموعة ثم احفظ مجموعات التتبع.';
  } else if (!markers.length && lastPings.length) {
    const top = lastPings[0];
    hint =
      'لا يوجد مندوب متصل من المجموعات المحددة. آخر موقع محفوظ: ' +
      (top.user_label || '') +
      ' — ' +
      (top.age_label || '') +
      '.';
    if (!top.coords_valid) hint += ' الإحداثيات غير صالحة للعرض على الخريطة.';
    else if ((top.age_sec || 0) > onlineSeconds) {
      hint += ' النبضة أقدم من نافذة الاتصال (' + onlineSeconds + ' ثانية).';
    }
  } else if (!markers.length) {
    hint =
      'لا يوجد مندوب متصل من المجموعات المحددة. تأكد أن تطبيق المندوب يرسل الموقع وأن المستخدم ضمن مجموعة مفعّلة للتتبع.';
  }

  const online = markers.filter((m) => m.is_online).length;
  return {
    ok: true,
    server_time: new Date().toISOString(),
    online_seconds: onlineSeconds,
    stale_seconds: windowSec,
    include_stale: includeStale,
    online_minutes: Math.max(1, Math.ceil(onlineSeconds / 60)),
    stale_minutes: Math.max(1, Math.ceil(windowSec / 60)),
    counts: {
      total: markers.length,
      online,
      away: markers.length - online,
      offline: markers.length - online,
    },
    hint,
    last_pings: lastPings,
    map: {
      tile_url:
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      attribution: '© Esri — OpenStreetMap contributors',
      map_provider: 'esri',
      default_lat: 31.9539,
      default_lng: 35.9106,
      default_zoom: 8,
    },
    markers,
    // توافق مبسّط إن اعتمدت الواجهة القديمة
    points: markers.map((m) => ({
      user_id: m.user_id,
      label: m.user_label,
      lat: m.latitude,
      lng: m.longitude,
      ...m,
    })),
    online,
    total: markers.length,
  };
}

async function recentSnapshots(limit = 8) {
  const lim = Math.max(1, Math.min(30, limit));
  const rows = await q(
    `SELECT ul.user_id, ul.captured_at, ul.gps_source, ul.latitude, ul.longitude,
            u.username, u.full_name_ar,
            TIMESTAMPDIFF(SECOND, ul.captured_at, NOW()) AS age_sec
     FROM sys_user_location ul
     INNER JOIN sys_user u ON u.id = ul.user_id AND u.is_active = 1
     ORDER BY ul.captured_at DESC
     LIMIT ${lim}`
  );
  return rows.map((row) => {
    const age = Number(row.age_sec) || 0;
    const lat = Number(row.latitude) || 0;
    const lng = Number(row.longitude) || 0;
    return {
      user_id: Number(row.user_id),
      user_label: userLabel(row.full_name_ar, row.username),
      captured_at: String(row.captured_at || ''),
      age_sec: age,
      age_label: ageLabel(age),
      gps_source: String(row.gps_source || ''),
      latitude: lat,
      longitude: lng,
      coords_valid: coordsValid(lat, lng),
    };
  });
}

async function listUserLocations({ q: search = '', from = '', to = '' } = {}) {
  const where = ['u.is_active = 1'];
  const params = [];
  if (from && to) {
    where.push('DATE(ul.captured_at) BETWEEN ? AND ?');
    params.push(from, to);
  }
  if (search) {
    const like = `%${search}%`;
    where.push(
      `(u.username LIKE ? OR IFNULL(u.full_name_ar,'') LIKE ? OR IFNULL(ul.gps_place,'') LIKE ? OR IFNULL(ul.gps_landmark,'') LIKE ?)`
    );
    params.push(like, like, like, like);
  }
  const rows = await q(
    `SELECT ul.user_id, ul.latitude, ul.longitude, ul.gps_accuracy, ul.gps_source,
            ul.gps_place, ul.gps_landmark, ul.captured_at,
            u.username, u.full_name_ar
     FROM sys_user_location ul
     INNER JOIN sys_user u ON u.id = ul.user_id
     WHERE ${where.join(' AND ')}
     ORDER BY ul.captured_at DESC
     LIMIT 500`,
    params
  );
  return rows.map((r) => ({
    ...r,
    place_label: placeLabel(r),
    source_label: sourceLabel(r.gps_source),
    map_url: mapUrl(r.latitude, r.longitude),
    accuracy_label:
      r.gps_accuracy != null && r.gps_accuracy !== ''
        ? Math.round(Number(r.gps_accuracy)) + ' م'
        : '—',
  }));
}

async function trackUsers() {
  const track = await gpsTrackUserFilterSql('u');
  return q(
    `SELECT u.id AS user_id, u.username, u.full_name_ar
     FROM sys_user u
     WHERE u.is_active = 1
       ${track.sql}
       AND (
         EXISTS (SELECT 1 FROM sys_user_location ul WHERE ul.user_id = u.id)
         OR EXISTS (SELECT 1 FROM sys_user_location_track t WHERE t.user_id = u.id)
       )
     ORDER BY u.full_name_ar, u.username
     LIMIT 300`,
    track.params
  ).then((rows) =>
    rows.map((r) => ({
      user_id: Number(r.user_id),
      username: String(r.username || ''),
      user_label: userLabel(r.full_name_ar, r.username),
    }))
  );
}

/** خط السير اليومي — مبسّط ومتوافق مع user-gps-route.js */
function normalizeTrackDate(raw) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (m) {
    const dd = String(m[1]).padStart(2, '0');
    const mm = String(m[2]).padStart(2, '0');
    return `${m[3]}-${mm}-${dd}`;
  }
  const dig = s.replace(/\D/g, '');
  if (dig.length === 8) {
    return `${dig.slice(4, 8)}-${dig.slice(2, 4)}-${dig.slice(0, 2)}`;
  }
  return '';
}

async function trackDayPayload({ userId = 0, date = '' } = {}) {
  const users = await trackUsers();
  let d = normalizeTrackDate(date);
  if (!d) {
    // تاريخ محلي للسيرفر وليس UTC حتى لا ينزاح اليوم في الأردن
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    d = `${y}-${m}-${day}`;
  }
  const [yy, mm, dd] = d.split('-');
  const dateDmy = `${dd}-${mm}-${yy}`;

  const empty = {
    ok: true,
    server_time: new Date().toISOString(),
    date: d,
    date_dmy: dateDmy,
    user_id: userId,
    users,
    map: {
      tile_url:
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      attribution: '© Esri — OpenStreetMap contributors',
      map_provider: 'esri',
      default_lat: 31.9539,
      default_lng: 35.9106,
      default_zoom: 8,
    },
    points: [],
    segments: [],
    stops: [],
    road_path: [],
    road_paths: [],
    track_lines: [],
    road_matched: false,
    presence: [],
    summary: null,
    user_label: '',
  };

  if (userId < 1) return empty;

  const rows = await q(
    `SELECT latitude, longitude, gps_accuracy, gps_source, captured_at,
            DATE_FORMAT(captured_at, '%H:%i') AS time,
            DATE_FORMAT(captured_at, '%H:%i:%s') AS time_full
     FROM sys_user_location_track
     WHERE user_id = ? AND DATE(captured_at) = ?
     ORDER BY captured_at ASC, id ASC
     LIMIT 5000`,
    [userId, d]
  );

  const points = [];
  for (const row of rows) {
    const lat = Number(row.latitude);
    const lng = Number(row.longitude);
    if (!coordsValid(lat, lng)) continue;
    const capturedAt = String(row.captured_at || '');
    const ts = capturedAt ? Date.parse(capturedAt.replace(' ', 'T')) / 1000 : 0;
    if (!ts) continue;
    points.push({
      latitude: lat,
      longitude: lng,
      gps_accuracy:
        row.gps_accuracy != null && row.gps_accuracy !== '' ? Number(row.gps_accuracy) : null,
      accuracy_label:
        row.gps_accuracy != null && row.gps_accuracy !== ''
          ? Math.round(Number(row.gps_accuracy)) + ' م'
          : '',
      gps_source: row.gps_source || null,
      source_label: sourceLabel(row.gps_source),
      captured_at: capturedAt,
      ts: Math.floor(ts),
      time: String(row.time || ''),
      time_full: String(row.time_full || ''),
    });
  }

  // تنظيف المسار: طيّ التوقف + إزالة نتوءات GPS قبل الرسم
  const rawPoints = points;
  const cleaned = cleanTrackPoints(rawPoints);
  const drawPoints = cleaned.length >= 2 ? cleaned : rawPoints;

  let totalM = 0;
  const segments = [];
  let current = [];
  const gapBreakSec = 30 * 60;
  for (let i = 0; i < drawPoints.length; i++) {
    if (i === 0) {
      current = [0];
      continue;
    }
    const prev = drawPoints[i - 1];
    const cur = drawPoints[i];
    const gap = Math.max(0, cur.ts - prev.ts);
    const dist = haversineM(prev.latitude, prev.longitude, cur.latitude, cur.longitude);
    // قفزة كبيرة بسرعة غير منطقية أو فجوة زمنية طويلة = مقطع جديد
    const impossible = gap > 0 && dist / gap > 33 && dist > 250; // > ~120 كم/س
    if ((gap > gapBreakSec && dist > 180) || impossible) {
      if (current.length >= 2) segments.push(current.slice());
      current = [i];
    } else {
      current.push(i);
      totalM += dist;
    }
  }
  if (current.length >= 2) segments.push(current);

  const track_lines = segments
    .map((idxs) => {
      const path = idxs.map((i) => ({
        lat: drawPoints[i].latitude,
        lng: drawPoints[i].longitude,
        latitude: drawPoints[i].latitude,
        longitude: drawPoints[i].longitude,
      }));
      return prepareTrackLine(path).map((p) => ({
        lat: Number(p.lat != null ? p.lat : p.latitude),
        lng: Number(p.lng != null ? p.lng : p.longitude),
      }));
    })
    .filter((line) => line.length >= 2);

  // توقفات مبسطة من النقاط الخام: سلسلة ضمن 70م لأكثر من 5 دقائق
  const stops = [];
  let si = 0;
  while (si < rawPoints.length) {
    let ei = si;
    let cx = rawPoints[si].latitude;
    let cy = rawPoints[si].longitude;
    while (ei + 1 < rawPoints.length) {
      const d = haversineM(cx, cy, rawPoints[ei + 1].latitude, rawPoints[ei + 1].longitude);
      if (d > 70) break;
      ei++;
      cx = (cx + rawPoints[ei].latitude) / 2;
      cy = (cy + rawPoints[ei].longitude) / 2;
    }
    const dwell = rawPoints[ei].ts - rawPoints[si].ts;
    if (dwell >= 5 * 60 && ei > si) {
      stops.push({
        latitude: cx,
        longitude: cy,
        start_time: rawPoints[si].time,
        end_time: rawPoints[ei].time,
        duration_sec: dwell,
        duration_label: ageLabel(dwell).replace('قبل ', ''),
        index: stops.length + 1,
      });
    }
    si = ei + 1;
  }

  const km = totalM / 1000;
  const label = (users.find((u) => Number(u.user_id) === Number(userId)) || {}).user_label || '';

  empty.points = drawPoints;
  empty.segments = segments;
  empty.stops = stops;
  empty.track_lines = track_lines;
  empty.user_id = userId;
  empty.user_label = label;
  empty.summary = {
    points_count: drawPoints.length,
    distance_km: Math.round(km * 100) / 100,
    distance_label: (Math.round(km * 10) / 10) + ' كم',
    first_time: drawPoints[0] ? drawPoints[0].time : '',
    last_time: drawPoints.length ? drawPoints[drawPoints.length - 1].time : '',
    active_label:
      drawPoints.length > 1
        ? ageLabel(drawPoints[drawPoints.length - 1].ts - drawPoints[0].ts).replace('قبل ', '')
        : '',
    stops_count: stops.length,
    road_matched: false,
    travel_segments: segments.length,
    presence_count: 0,
    avg_speed_kmh: null,
    max_speed_kmh: null,
    avg_speed_label: '',
    max_speed_label: '',
    coverage_note: drawPoints.length ? '' : 'لا نقاط لهذا اليوم.',
  };

  return empty;
}

async function listGpsTracks({ q: search = '', from = '', to = '', userId = 0 } = {}) {
  const where = ['1=1'];
  const params = [];
  if (from && to) {
    where.push('DATE(t.captured_at) BETWEEN ? AND ?');
    params.push(from, to);
  }
  if (userId > 0) {
    where.push('t.user_id = ?');
    params.push(userId);
  }
  if (search) {
    const like = `%${search}%`;
    where.push(`(u.username LIKE ? OR IFNULL(u.full_name_ar,'') LIKE ?)`);
    params.push(like, like);
  }
  return q(
    `SELECT t.id, t.user_id, t.latitude, t.longitude, t.gps_accuracy, t.gps_source, t.captured_at,
            u.username, u.full_name_ar
     FROM sys_user_location_track t
     LEFT JOIN sys_user u ON u.id = t.user_id
     WHERE ${where.join(' AND ')}
     ORDER BY t.captured_at DESC
     LIMIT 800`,
    params
  );
}

async function getGpsSettings() {
  try {
    let rows;
    try {
      rows = await db.query(
        `SELECT gps_mobile_auto_enable, gps_mobile_interval_sec, gps_mobile_min_distance_m,
                gps_mobile_user_can_disable, gps_google_maps_api_key, gps_map_provider,
                gps_map_engine, sales_rep_visit_geofence, sales_rep_visit_radius_m
         FROM sys_company_settings WHERE id = 1 LIMIT 1`
      );
    } catch {
      rows = await db.query(
        `SELECT gps_mobile_auto_enable, gps_mobile_interval_sec, gps_mobile_min_distance_m,
                gps_mobile_user_can_disable, gps_google_maps_api_key, gps_map_provider,
                gps_map_engine, sales_rep_visit_geofence
         FROM sys_company_settings WHERE id = 1 LIMIT 1`
      );
    }
    const r = rows[0] || {};
    let radius = Number(r.sales_rep_visit_radius_m);
    if (!Number.isFinite(radius) || radius < 10) radius = 200;
    if (radius > 5000) radius = 5000;
    return {
      auto_enable: Number(r.gps_mobile_auto_enable) === 1,
      interval_sec: Number(r.gps_mobile_interval_sec) || 10,
      min_distance_m: Number(r.gps_mobile_min_distance_m) || 0,
      user_can_disable: Number(r.gps_mobile_user_can_disable) === 1,
      google_maps_api_key: String(r.gps_google_maps_api_key || ''),
      map_provider: (() => {
        const p = String(r.gps_map_provider || 'esri').toLowerCase();
        return p === 'carto' ? 'osm' : p;
      })(),
      map_engine: String(r.gps_map_engine || 'leaflet'),
      rep_visit_geofence: Number(r.sales_rep_visit_geofence) === 1,
      visit_radius_m: radius,
    };
  } catch (e) {
    return {
      auto_enable: true,
      interval_sec: 10,
      min_distance_m: 0,
      user_can_disable: false,
      google_maps_api_key: '',
      map_provider: 'esri',
      map_engine: 'leaflet',
      rep_visit_geofence: false,
      visit_radius_m: 200,
    };
  }
}

async function saveGpsSettings(payload) {
  const auto = payload.gps_mobile_auto_enable === '1' || payload.gps_mobile_auto_enable === 'on' ? 1 : 0;
  let interval = Number(payload.gps_mobile_interval_sec || 10);
  if (![10, 15, 30, 60, 120, 300].includes(interval)) interval = 10;
  let dist = Number(payload.gps_mobile_min_distance_m || 0);
  if (![0, 15, 30, 50, 100].includes(dist)) dist = 0;
  const canDisable =
    payload.gps_mobile_user_can_disable === '1' || payload.gps_mobile_user_can_disable === 'on' ? 1 : 0;
  const geofence =
    payload.sales_rep_visit_geofence === '1' || payload.sales_rep_visit_geofence === 'on' ? 1 : 0;
  let radius = Number(payload.sales_rep_visit_radius_m || 200);
  if (!Number.isFinite(radius) || radius < 10) radius = 200;
  if (radius > 5000) radius = 5000;
  radius = Math.round(radius);
  let provider = String(payload.gps_map_provider || 'esri').toLowerCase();
  if (provider === 'carto') provider = 'osm';
  if (!['esri', 'osm', 'google', 'natgeo'].includes(provider)) provider = 'esri';
  let engine = String(payload.gps_map_engine || 'leaflet').toLowerCase();
  if (!['leaflet', 'google'].includes(engine)) engine = 'leaflet';
  const gkey = String(payload.gps_google_maps_api_key || '').trim();
  try {
    // تأكد من وجود العمود
    try {
      await db.query(
        `ALTER TABLE sys_company_settings
         ADD COLUMN sales_rep_visit_radius_m INT UNSIGNED NOT NULL DEFAULT 200`
      );
    } catch {
      /* already exists */
    }
    await db.query(
      `UPDATE sys_company_settings SET
         gps_mobile_auto_enable = ?, gps_mobile_interval_sec = ?, gps_mobile_min_distance_m = ?,
         gps_mobile_user_can_disable = ?, sales_rep_visit_geofence = ?, sales_rep_visit_radius_m = ?,
         gps_google_maps_api_key = ?, gps_map_provider = ?, gps_map_engine = ?, updated_at = NOW()
       WHERE id = 1`,
      [auto, interval, dist, canDisable, geofence, radius, gkey || null, provider, engine]
    );
    return { ok: true, message: 'تم حفظ إعدادات تتبّع موقع تطبيق الهاتف.' };
  } catch (e) {
    try {
      await db.query(
        `UPDATE sys_company_settings SET
           gps_mobile_auto_enable = ?, gps_mobile_interval_sec = ?, gps_mobile_min_distance_m = ?,
           gps_mobile_user_can_disable = ?, sales_rep_visit_geofence = ?,
           gps_google_maps_api_key = ?, gps_map_provider = ?, gps_map_engine = ?, updated_at = NOW()
         WHERE id = 1`,
        [auto, interval, dist, canDisable, geofence, gkey || null, provider, engine]
      );
      return {
        ok: true,
        message: 'تم الحفظ (فعّل ترحيل 263 لحفظ حدود منطقة العميل رقمياً).',
      };
    } catch (e2) {
      return { ok: false, error: 'تعذر حفظ الإعدادات: ' + e2.message };
    }
  }
}

async function listInvoiceGps({ from, to, q: search = '' } = {}) {
  const where = [
    'i.post_latitude IS NOT NULL',
    'i.post_longitude IS NOT NULL',
    'i.invoice_date BETWEEN ? AND ?',
  ];
  const params = [from, to];
  if (search) {
    const like = `%${search}%`;
    where.push(
      `(i.invoice_no LIKE ? OR IFNULL(c.name_ar,'') LIKE ? OR IFNULL(i.post_gps_place,'') LIKE ?)`
    );
    params.push(like, like, like);
  }
  const rows = await q(
    `SELECT i.id, i.invoice_no, i.invoice_date, i.post_latitude, i.post_longitude,
            i.post_gps_accuracy, i.post_gps_at, i.post_gps_place, c.name_ar AS customer_name
     FROM sal_invoice i
     LEFT JOIN crm_customer c ON c.id = i.customer_id
     WHERE ${where.join(' AND ')}
     ORDER BY i.id DESC
     LIMIT 400`,
    params
  );
  return rows.map((r) => ({ ...r, map_url: mapUrl(r.post_latitude, r.post_longitude) }));
}

module.exports = {
  liveTrackerPayload,
  listUserLocations,
  listGpsTracks,
  trackUsers,
  trackDayPayload,
  getGpsSettings,
  saveGpsSettings,
  listInvoiceGps,
  mapUrl,
  sourceLabel,
  listGpsTrackGroupIds,
  saveGpsTrackGroups,
};
