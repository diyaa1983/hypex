'use strict';

const express = require('express');
const auth = require('../auth');
const db = require('../db');
const ui = require('../lib/salesUi');
const accNative = require('../accounting/nativeService');
const { esc, fmtAmt, todayIso, isoToDmy, parseDateToIso, dateRange } = require('../lib/html');
let excelCats;
try {
  excelCats = require('./excelItemCategories');
} catch (eXl) {
  excelCats = null;
}

const router = express.Router();
const BASE = '/sales/reports/oracle-item-moves';
const PERM = 'report_oracle_item_moves';
/** معاينة الشاشة فقط — التقرير الكامل عبر Excel/PDF */

function can(user, code) {
  return user?.is_admin || auth.userCan(user, code);
}

function guard(code) {
  return (req, res, next) => {
    if (!can(req.session?.user, code)) {
      return res.status(403).send(
        ui.salesPage({
          user: req.session.user,
          title: 'ممنوع',
          bodyHtml: `<div class="si-stage">${ui.hero({ title: 'ممنوع', subtitle: 'لا صلاحية لهذه الشاشة' })}</div>`,
        })
      );
    }
    next();
  };
}

function asList(value) {
  const raw = Array.isArray(value) ? value : value != null && String(value) !== '' ? [value] : [];
  return [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))];
}

function fmtQty(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '0';
  if (Math.abs(x - Math.round(x)) < 0.0005) return String(Math.round(x));
  return x.toFixed(3).replace(/\.?0+$/, '');
}

function normKey(k) {
  const s = String(k || '').trim();
  if (!s) return '';
  const digits = s.replace(/\D+/g, '');
  const norm = digits.replace(/^0+/, '') || digits;
  return norm || s;
}

function itemKeysOf(row) {
  const keys = new Set();
  for (const raw of [row.item_code, row.item_barcode, row.item_sku]) {
    const k = String(raw || '').trim();
    if (!k) continue;
    keys.add(k);
    const n = normKey(k);
    if (n) keys.add(n);
  }
  return keys;
}

function barcodeOf(row) {
  const code = String(row.item_code || '').trim();
  const barcode = String(row.item_barcode || '').trim();
  if (barcode) return barcode;
  if (/^\d{8,}$/.test(code)) return code;
  return String(row.item_sku || '').trim();
}

async function loadCategories() {
  try {
    return await db.query(
      `SELECT id, name_ar FROM inv_item_category
       WHERE is_active = 1
         AND (oracle_key IS NULL OR TRIM(oracle_key) = '')
       ORDER BY name_ar`
    );
  } catch (e) {
    try {
      return await db.query(
        `SELECT id, name_ar FROM inv_item_category WHERE is_active = 1 ORDER BY name_ar`
      );
    } catch (e2) {
      try {
        return await db.query(`SELECT id, name_ar FROM inv_item_category ORDER BY name_ar`);
      } catch (e3) {
        return [];
      }
    }
  }
}

async function loadItems() {
  try {
    return await db.query(
      `SELECT id, sku, barcode, IFNULL(oracle_key, '') AS oracle_key, name_ar, category_id
       FROM inv_item
       WHERE is_active = 1
       ORDER BY name_ar
       LIMIT 12000`
    );
  } catch (e) {
    try {
      return await db.query(
        `SELECT id, sku, barcode, IFNULL(oracle_key, '') AS oracle_key, name_ar, category_id
         FROM inv_item
         ORDER BY name_ar
         LIMIT 12000`
      );
    } catch (e2) {
      return [];
    }
  }
}

function itemPickerCode(it) {
  const sku = String(it.sku || '').trim();
  const ok = String(it.oracle_key || '').trim();
  const bc = String(it.barcode || '').trim();
  return sku || ok || bc || String(it.id || '');
}

async function enrichCatFromLocal(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const codeSet = new Set();
  for (const row of rows) {
    for (const k of itemKeysOf(row)) codeSet.add(k);
  }
  const codes = [...codeSet];
  const byKey = new Map();
  if (codes.length && codes.length <= 6000) {
    const chunkSize = 400;
    for (let i = 0; i < codes.length; i += chunkSize) {
      const chunk = codes.slice(i, i + chunkSize);
      const ph = chunk.map(() => '?').join(',');
      const params = [...chunk, ...chunk, ...chunk];
      try {
        const part = await db.query(
          `SELECT i.sku, i.barcode, IFNULL(i.oracle_key, '') AS oracle_key,
                  NULLIF(TRIM(c.name_ar), '') AS cat_name
           FROM inv_item i
           LEFT JOIN inv_item_category c ON c.id = i.category_id
           WHERE i.sku IN (${ph}) OR i.barcode IN (${ph}) OR IFNULL(i.oracle_key, '') IN (${ph})`,
          params
        );
        for (const it of part || []) {
          const pack = {
            cat: String(it.cat_name || '').trim(),
            barcode: String(it.barcode || '').trim(),
            sku: String(it.sku || '').trim(),
          };
          for (const k of [it.oracle_key, it.sku, it.barcode]) {
            const key = String(k || '').trim();
            if (!key) continue;
            byKey.set(key, pack);
            const n = normKey(key);
            if (n) byKey.set(n, pack);
          }
        }
      } catch (eCh) {
        /* optional */
      }
    }
  }
  return rows.map((row) => {
    let cat = String(row.cat_name || '').trim();
    const lookup = () => {
      for (const k of itemKeysOf(row)) {
        if (byKey.has(k)) return byKey.get(k);
        const n = normKey(k);
        if (n && byKey.has(n)) return byKey.get(n);
      }
      return null;
    };
    const hit = lookup();
    const barcode = barcodeOf(row);
    // أولاً فئة محلية إن كانت فارغة
    if (hit?.cat && (!cat || cat === 'بدون فئة')) cat = hit.cat;
    // فرض فئة الإكسل بنفس شرط مجاميع الفئات (buildOraViews)
    if (excelCats) {
      const fromName = (String(row.item_name || '').match(/\d{8,}/) || [])[0] || '';
      const xl = excelCats.lookupExcelCategory(
        barcode || row.item_barcode,
        row.item_code,
        row.item_sku,
        fromName
      );
      if (xl && (!cat || cat === 'بدون فئة' || !excelCats.isExcelCategory(cat))) {
        cat = xl;
      }
    }
    return {
      ...row,
      cat_name: cat || 'بدون فئة',
      item_barcode: String(row.item_barcode || '').trim() || barcode,
    };
  });
}

function matchCategory(row, allowNames) {
  if (!allowNames || !allowNames.size) return true;
  const cn = String(row.cat_name || '').trim().toLowerCase();
  if (cn) {
    for (const n of allowNames) {
      if (cn === String(n).trim().toLowerCase()) return true;
    }
  }
  // إن وُجدت فئة إكسل للمادة وكانت ضمن المسموح
  if (excelCats) {
    const code = String(row.item_code || '').trim();
    const fromName = (String(row.item_name || '').match(/\d{8,}/) || [])[0] || '';
    let barcode = String(row.item_barcode || '').trim() || fromName;
    if (!barcode && /^\d{8,}$/.test(code)) barcode = code;
    const xl = excelCats.lookupExcelCategory(barcode, code, row.item_sku, fromName);
    if (xl) {
      const xlLower = String(xl).trim().toLowerCase();
      for (const n of allowNames) {
        if (xlLower === String(n).trim().toLowerCase()) return true;
      }
    }
  }
  return false;
}

function matchItem(row, allowCodes) {
  if (!allowCodes || !allowCodes.size) return true;
  const keys = itemKeysOf(row);
  for (const c of allowCodes) {
    if (keys.has(c) || keys.has(normKey(c))) return true;
  }
  return false;
}

function splitMovement(row) {
  const qty = Number(row.qty) || 0;
  const bonus = Number(row.bonus) || 0;
  const amount = Number(row.amount) || 0;
  const isRet = String(row.doc_kind || '').toUpperCase() === 'R' || qty < 0 || amount < 0;
  const absAmt = Math.abs(amount);
  // إضافي بصافي الإشارة (بيع − مرتجع) لمطابقة مجاميع الفئات
  return {
    sales: !isRet && qty > 0 ? qty : 0,
    returns: isRet ? Math.abs(qty) : 0,
    bonus,
    amount,
    sales_amount: !isRet ? absAmt : 0,
    returns_amount: isRet ? absAmt : 0,
    bonus_amount: 0,
    isRet,
  };
}

function normAccKey(a) {
  return String(a || '').replace(/\D+/g, '').replace(/^0+/, '') || String(a || '').trim();
}

/** توزيع VOU_DISC على سطور الفاتورة كنصيب من المبلغ — مثل مجاميع الفئات */
function allocateLineDiscounts(rows, invoiceDiscounts) {
  const discLookup = new Map();
  for (const d of invoiceDiscounts || []) {
    const kind = String(d.doc_kind || 'S').toUpperCase() === 'R' ? 'R' : 'S';
    const acc = normAccKey(d.customer_acc);
    const y = Number(d.invoice_year) || 0;
    const n = Number(d.invoice_no) || 0;
    const disc = Math.abs(Number(d.vou_disc) || 0);
    if (n < 1 || !disc) continue;
    for (const key of [`${kind}|${y}|${n}|${acc}`, `${kind}|${y}|${n}|`]) {
      if (!discLookup.has(key)) discLookup.set(key, disc);
    }
  }
  const lookupDisc = (kind, y, n, acc) => {
    const a = normAccKey(acc);
    for (const key of [`${kind}|${y}|${n}|${a}`, `${kind}|${y}|${n}|`]) {
      if (discLookup.has(key)) return Number(discLookup.get(key)) || 0;
    }
    return 0;
  };
  const invMap = new Map();
  for (const r of rows || []) {
    const kind = String(r.doc_kind || 'S').toUpperCase() === 'R' ? 'R' : 'S';
    const acc = normAccKey(r.customer_acc);
    const y = Number(r.invoice_year) || 0;
    const n = Number(r.invoice_no) || 0;
    const key = `${kind}|${y}|${n}|${acc}`;
    let inv = invMap.get(key);
    if (!inv) {
      inv = { kind, y, n, acc, lines: [], fullAbs: 0, vouDisc: 0 };
      invMap.set(key, inv);
    }
    const amt = Number(r.amount) || 0;
    inv.fullAbs += Math.abs(amt);
    const vd = Math.abs(Number(r.vou_disc) || 0);
    if (vd > Math.abs(inv.vouDisc)) inv.vouDisc = vd;
    inv.lines.push(r);
  }
  for (const inv of invMap.values()) {
    let discAbs = Math.abs(Number(inv.vouDisc) || 0);
    if (!discAbs) discAbs = lookupDisc(inv.kind, inv.y, inv.n, inv.acc);
    const signedDisc = inv.kind === 'R' ? -discAbs : discAbs;
    for (const r of inv.lines) {
      const amt = Number(r.amount) || 0;
      let share = 0;
      if (inv.fullAbs > 0 && signedDisc) {
        share = Math.round(((signedDisc * Math.abs(amt)) / inv.fullAbs) * 1000) / 1000;
      }
      r.line_disc = share;
      r.net_after_disc = Math.round((amt - share) * 1000) / 1000;
    }
  }
  return rows;
}

function qtyAmtCellHtml(qty, amt) {
  const q = Number(qty) || 0;
  const a = Number(amt) || 0;
  const qHtml = q ? esc(fmtQty(q)) : '';
  const aHtml = q || a ? esc(fmtAmt(a)) : '';
  return `<td class="si-num ora-imv-qtyamt" dir="ltr"><div class="ora-imv-qty">${qHtml}</div><div class="ora-imv-money">${aHtml}</div></td>`;
}

function buildSummaryRows(netRows) {
  const map = new Map();
  for (const row of netRows) {
    const code = String(row.item_code || '').trim();
    const bc = barcodeOf(row);
    const key = `${String(row.cat_name || '')}|${code}|${String(row.item_name || '')}|${bc}`;
    const mv = splitMovement(row);
    let g = map.get(key);
    if (!g) {
      g = {
        cat_name: row.cat_name || 'بدون فئة',
        item_code: code,
        item_name: row.item_name || '',
        barcode: bc,
        sales: 0,
        returns: 0,
        bonus: 0,
        amount: 0,
        disc: 0,
        net: 0,
        sales_amount: 0,
        returns_amount: 0,
        bonus_amount: 0,
      };
      map.set(key, g);
    }
    g.sales += mv.sales;
    g.returns += mv.returns;
    g.bonus += mv.bonus;
    g.amount += mv.amount;
    g.disc += Number(row.line_disc) || 0;
    g.net += Number(row.net_after_disc != null ? row.net_after_disc : mv.amount) || 0;
    g.sales_amount += mv.sales_amount;
    g.returns_amount += mv.returns_amount;
    g.bonus_amount += mv.bonus_amount;
  }
  const list = [...map.values()];
  list.sort((a, b) => {
    const c = String(a.item_code || '').localeCompare(String(b.item_code || ''), 'en', { numeric: true });
    if (c) return c;
    return String(a.item_name || '').localeCompare(String(b.item_name || ''), 'ar');
  });
  return list;
}

function yearOfRow(row) {
  const raw = row.sale_date || row.doc_date || '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    return y >= 2000 && y <= 2100 ? y : 0;
  }
  const s = String(raw || '').trim();
  let m = s.match(/^(\d{4})-\d{2}-\d{2}/);
  if (m) {
    const y = Number(m[1]);
    return y >= 2000 && y <= 2100 ? y : 0;
  }
  m = s.match(/^(\d{4})\/\d{1,2}\/\d{1,2}/);
  if (m) {
    const y = Number(m[1]);
    return y >= 2000 && y <= 2100 ? y : 0;
  }
  m = s.match(/(\d{4})/);
  if (m) {
    const y = Number(m[1]);
    return y >= 2000 && y <= 2100 ? y : 0;
  }
  return 0;
}

function mdPart(iso) {
  const s = String(iso || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.slice(5);
  return '01-01';
}

function inYearMdWindow(row, year, mdFrom, mdTo) {
  const d = String(row.sale_date || row.doc_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  if (Number(d.slice(0, 4)) !== year) return false;
  const md = d.slice(5);
  if (mdFrom <= mdTo) return md >= mdFrom && md <= mdTo;
  return md >= mdFrom || md <= mdTo;
}

function buildYearCompareRows(netRows, years) {
  const map = new Map();
  for (const row of netRows) {
    const y = yearOfRow(row);
    if (!years.includes(y)) continue;
    const code = String(row.item_code || '').trim();
    const bc = barcodeOf(row);
    const name = String(row.item_name || '').trim();
    const cat = String(row.cat_name || '').trim() || 'بدون فئة';
    const key = `${cat}|${code}|${bc}|${name}`;
    const mv = splitMovement(row);
    let g = map.get(key);
    if (!g) {
      g = {
        cat_name: cat,
        item_code: code,
        barcode: bc,
        item_name: name,
        byYear: new Map(years.map((yy) => [yy, { sales: 0, returns: 0, bonus: 0, amount: 0, disc: 0, net: 0, sales_amount: 0, returns_amount: 0, bonus_amount: 0 }])),
      };
      map.set(key, g);
    }
    const slot = g.byYear.get(y);
    if (!slot) continue;
    slot.sales += mv.sales;
    slot.returns += mv.returns;
    slot.bonus += mv.bonus;
    slot.amount += mv.amount;
    slot.disc += Number(row.line_disc) || 0;
    slot.net += Number(row.net_after_disc != null ? row.net_after_disc : mv.amount) || 0;
    slot.sales_amount += mv.sales_amount;
    slot.returns_amount += mv.returns_amount;
    slot.bonus_amount += mv.bonus_amount;
  }
  const list = [...map.values()];
  list.sort((a, b) => {
    const c = String(a.item_code || '').localeCompare(String(b.item_code || ''), 'en', { numeric: true });
    if (c) return c;
    return String(a.item_name || '').localeCompare(String(b.item_name || ''), 'ar');
  });
  return list;
}

const MONTH_LABELS = {
  1: 'يناير', 2: 'فبراير', 3: 'مارس', 4: 'أبريل', 5: 'مايو', 6: 'يونيو',
  7: 'يوليو', 8: 'أغسطس', 9: 'سبتمبر', 10: 'أكتوبر', 11: 'نوفمبر', 12: 'ديسمبر',
};

function avgOf(sales, bonus, netAmt) {
  // معدل سعر الكرتونة = الصافي / (مجموع الكراتين + الإضافي)
  const qty = (Number(sales) || 0) + (Number(bonus) || 0);
  const amt = Number(netAmt) || 0;
  if (!qty || !Number.isFinite(amt / qty)) return 0;
  return amt / qty;
}

function fmtAvg(n) {
  const x = Number(n);
  if (!Number.isFinite(x) || Math.abs(x) < 1e-12) return '';
  if (Math.abs(x - Math.round(x)) < 1e-9) return String(Math.round(x));
  return x.toFixed(4).replace(/\.?0+$/, '');
}

function dayOfRow(row) {
  const d = String(row.sale_date || row.doc_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return 0;
  return Number(d.slice(8, 10)) || 0;
}

function monthOfRow(row) {
  const d = String(row.sale_date || row.doc_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return 0;
  return Number(d.slice(5, 7)) || 0;
}

function buildPeriodFromParts(yearsIn, monthsIn, daysIn) {
  let years = [...new Set((yearsIn || []).map(Number).filter((y) => y >= 2000 && y <= 2100))].sort((a, b) => a - b);
  let months = [...new Set((monthsIn || []).map(Number).filter((m) => m >= 1 && m <= 12))].sort((a, b) => a - b);
  const days = [...new Set((daysIn || []).map(Number).filter((d) => d >= 1 && d <= 31))].sort((a, b) => a - b);
  const now = new Date();
  const yearNow = now.getFullYear();
  const monthNow = now.getMonth() + 1;
  if (!years.length && !months.length) {
    years = [yearNow];
    months = [monthNow];
  }
  if (!years.length) years = [yearNow];
  if (!months.length) months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const yearMonths = [];
  let from = '';
  let to = '';
  years.forEach((y) => {
    months.forEach((m) => {
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      yearMonths.push(ym);
      const start = `${ym}-01`;
      const endDate = new Date(y, m, 0);
      const end = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, '0')}-${String(endDate.getDate()).padStart(2, '0')}`;
      if (!from || start < from) from = start;
      if (!to || end > to) to = end;
    });
  });
  return {
    years,
    months,
    days,
    yearMonths,
    from: from || `${yearNow}-${String(monthNow).padStart(2, '0')}-01`,
    to: to || `${yearNow}-${String(monthNow).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
  };
}

let oraRepsCache = { at: 0, rows: null };
const ORA_REPS_CACHE_MS = 5 * 60 * 1000;

async function loadOracleRepPickerRows(uid) {
  const now = Date.now();
  if (oraRepsCache.rows && now - oraRepsCache.at < ORA_REPS_CACHE_MS) {
    return oraRepsCache.rows;
  }
  const repsPayload = await accNative.run('oracle_list_rep_net_sales_reps', uid, {});
  const rows = Array.isArray(repsPayload?.rows) ? repsPayload.rows : [];
  oraRepsCache = { at: now, rows };
  return rows;
}

function parseManNo(code) {
  const c = String(code || '').trim();
  if (/^[1-9]\d*$/.test(c)) return Number(c);
  const m = c.match(/(\d+)/);
  if (m) {
    const n = Number(m[1]);
    if (n > 0 && n < 100000) return n;
  }
  return 0;
}


const handler = async (req, res) => {
  try {
    const packFilter = (src) => ({
      store: Number(src.store || 4) || 4,
      category_id: asList(src.category_id),
      item_code: asList(src.item_code),
      sales_rep_id: asList(src.sales_rep_id),
      report_year: asList(src.report_year),
      report_month: asList(src.report_month),
      report_day: asList(src.report_day),
      mode: String(src.mode || 'summary').trim() === 'detail' ? 'detail' : 'summary',
      show_all_sales: String(src.show_all_sales || '') === '1' ? '1' : '0',
      run: '1',
    });

    if (req.method === 'POST') {
      const bodyParams = { ...(req.query || {}), ...(req.body || {}) };
      const packed = packFilter(bodyParams);
      if (req.session) {
        req.session.oracleItemMovesFilter = packed;
        await new Promise((resolve, reject) => {
          req.session.save((err) => (err ? reject(err) : resolve()));
        });
      }
      const q = new URLSearchParams();
      q.set('run', '1');
      if (packed.store) q.set('store', String(packed.store));
      if (packed.mode) q.set('mode', packed.mode);
      q.set('show_all_sales', packed.show_all_sales === '1' ? '1' : '0');
      (packed.report_year || []).slice(0, 12).forEach((y) => q.append('report_year', String(y)));
      (packed.report_month || []).slice(0, 12).forEach((m) => q.append('report_month', String(m)));
      (packed.report_day || []).slice(0, 31).forEach((d) => q.append('report_day', String(d)));
      (packed.sales_rep_id || []).slice(0, 40).forEach((id) => q.append('sales_rep_id', String(id)));
      (packed.category_id || []).slice(0, 40).forEach((id) => q.append('category_id', String(id)));
      (packed.item_code || []).slice(0, 40).forEach((id) => q.append('item_code', String(id)));
      return res.redirect(303, `${BASE}?${q.toString()}`);
    }

    let params = { ...(req.query || {}) };
    if (String(params.run || '') === '1' && req.session?.oracleItemMovesFilter) {
      params = { ...req.session.oracleItemMovesFilter, ...params };
    }

    const store = Number(params.store || 4) || 4;
    const categoryIds = asList(params.category_id);
    const itemCodes = asList(params.item_code);
    const oracleRepNos = asList(params.sales_rep_id)
      .map((id) => Number(id))
      .filter((id) => id > 0);
    const reportYearsIn = asList(params.report_year).map((y) => Number(y)).filter((y) => y >= 2000 && y <= 2100);
    const reportMonthsIn = asList(params.report_month).map((m) => Number(m)).filter((m) => m >= 1 && m <= 12);
    const reportDaysIn = asList(params.report_day).map((d) => Number(d)).filter((d) => d >= 1 && d <= 31);
    const mode = String(params.mode || 'summary').trim() === 'detail' ? 'detail' : 'summary';
    const showAllSales = String(params.show_all_sales || '') === '1';
    const run = String(params.run || '') === '1';
    const period = buildPeriodFromParts(
      run || reportYearsIn.length || reportMonthsIn.length || reportDaysIn.length
        ? reportYearsIn
        : [],
      run || reportYearsIn.length || reportMonthsIn.length || reportDaysIn.length
        ? reportMonthsIn
        : [],
      reportDaysIn
    );
    const range = { from: period.from, to: period.to };
    const compareYears = [...new Set([...(reportYearsIn || []), ...period.years].map(Number).filter((y) => y >= 2000 && y <= 2100))].sort((a, b) => a - b);
    // سنتان فأكثر → جدول مستقل لكل سنة (بدل أعمدة المقارنة جنبًا إلى جنب)
    const splitByYear = compareYears.length > 1;
    const yearCompare = false; // لا تستخدم أعمدة المقارنة إطلاقًا
    const reportMonths = [...period.months];
    const reportDays = [...period.days];
    const mdFrom = reportMonths.length
      ? `${String(Math.min(...reportMonths)).padStart(2, '0')}-01`
      : '01-01';
    const lastM = reportMonths.length ? Math.max(...reportMonths) : 12;
    const lastDay = new Date(2000, lastM, 0).getDate();
    const mdTo = reportMonths.length
      ? `${String(lastM).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
      : '12-31';

    const uid = Number(req.session.user?.id || 0) || 0;
    const categories = await loadCategories();
    const invItems = await loadItems();

    const oraRepRows = await loadOracleRepPickerRows(uid);
    const seenRep = new Set();
    const reps = [];
    for (const r of oraRepRows) {
      const manNo = Number(r.id) || parseManNo(r.code);
      if (manNo < 1 || seenRep.has(manNo)) continue;
      seenRep.add(manNo);
      const nm = String(r.name_ar || '').trim() || `مندوب ${manNo}`;
      reps.push({ id: manNo, code: String(manNo), name_ar: nm });
    }
    reps.sort((a, b) => String(a.name_ar).localeCompare(String(b.name_ar), 'ar'));

    // نفس قاعدة مجاميع الفئات: ربط العميل الحالي في هايبكس
    // (يشمل فواتير العميل القديمة حتى لو MAN_NUM كان لمندوب آخر)
    const addRepCodeKeys = (set, code) => {
      const raw = String(code || '').trim();
      if (!raw) return;
      set.add(raw);
      const man = parseManNo(raw);
      if (man > 0) set.add(String(man));
    };
    let customers = [];
    try {
      customers = await db.query(
        `SELECT c.id, c.name_ar, c.code, IFNULL(c.oracle_key, '') AS oracle_key,
                IFNULL(r.code, '') AS primary_rep_code
         FROM crm_customer c
         LEFT JOIN crm_sales_rep r ON r.id = c.sales_rep_id
         WHERE c.is_active = 1
         ORDER BY c.name_ar
         LIMIT 4000`
      );
    } catch (eCust) {
      customers = [];
    }
    const custRepCodes = new Map();
    try {
      const linkRows = await db.query(
        `SELECT csr.customer_id, r.code
         FROM crm_customer_sales_rep csr
         INNER JOIN crm_sales_rep r ON r.id = csr.sales_rep_id`
      );
      for (const row of linkRows || []) {
        const cid = String(Number(row.customer_id) || 0);
        const code = String(row.code || '').trim();
        if (!cid || cid === '0' || !code) continue;
        if (!custRepCodes.has(cid)) custRepCodes.set(cid, new Set());
        addRepCodeKeys(custRepCodes.get(cid), code);
      }
    } catch (eLink) {
      /* optional table */
    }
    for (const c of customers || []) {
      const cid = String(Number(c.id) || 0);
      if (!custRepCodes.has(cid)) custRepCodes.set(cid, new Set());
      addRepCodeKeys(custRepCodes.get(cid), c.primary_rep_code);
    }
    const custAccOf = (picked) => {
      const raw = String(picked?.oracle_key || '').trim() || String(picked?.code || '').trim();
      return String(raw).replace(/\D+/g, '').replace(/^0+/, '');
    };
    let filterOracleRep = true;
    const accToRep = new Map();
    const custAccs = [];
    const seenAcc = new Set();
    const pushAcc = (picked, linkedRepNo = 0) => {
      const acc = custAccOf(picked);
      if (!acc) return;
      if (linkedRepNo > 0) {
        const prev = Number(accToRep.get(acc) || 0) || 0;
        if (!prev) accToRep.set(acc, linkedRepNo);
      }
      if (seenAcc.has(acc)) return;
      seenAcc.add(acc);
      custAccs.push(acc);
    };
    const customerIds = asList(params.customer_id).map((id) => Number(id)).filter((id) => id > 0);
    const customerIdFilter = customerIds.length
      ? new Set(customerIds)
      : null;
    const targetRepNos =
      oracleRepNos.length > 0
        ? oracleRepNos.slice()
        : reps.map((r) => Number(r.id) || 0).filter((n) => n > 0);
    if (targetRepNos.length > 0) {
      filterOracleRep = false;
      const wantReps = new Set(targetRepNos.map((n) => String(n)));
      for (const c of customers || []) {
        const cid = Number(c.id) || 0;
        if (!cid) continue;
        if (customerIdFilter && !customerIdFilter.has(cid)) continue;
        const codes = custRepCodes.get(String(cid)) || new Set();
        let linkedMan = 0;
        for (const code of codes) {
          const man = parseManNo(code);
          if (man > 0 && wantReps.has(String(man))) {
            linkedMan = man;
            break;
          }
        }
        if (!linkedMan) continue;
        pushAcc(c, linkedMan);
      }
    }
    if (!custAccs.length) {
      filterOracleRep = true;
    }
    // الخانة تعرض كميات Oracle حسب مندوب الفاتورة، مثل كشف مسحوبات المندوب
    if (showAllSales) {
      filterOracleRep = true;
    }

    const mapOraRow = (r) => {
      const accKey = String(r.customer_acc || '').replace(/\D+/g, '').replace(/^0+/, '');
      let no = Number(r.rep_no) || 0;
      if (filterOracleRep === false) {
        const mapped = accToRep.get(accKey) || accToRep.get(String(r.customer_acc || '').trim()) || 0;
        if (mapped > 0) no = mapped;
      }
      const current = String(r.rep_name || '').trim();
      const fromList = no > 0 ? String(reps.find((x) => Number(x.id) === no)?.name_ar || '').trim() : '';
      const named = current && !/^مندوب\s+\d+$/.test(current) ? current : '';
      const rep_name = named || fromList || current || (no > 0 ? `مندوب ${no}` : '');
      return { ...r, rep_no: no, rep_name };
    };
    const catById = new Map(categories.map((c) => [String(c.id), String(c.name_ar || '').trim()]));
    const allowCatNames = new Set();
    if (categoryIds.length) {
      for (const id of categoryIds) {
        const sid = String(id);
        if (sid.startsWith('xl:')) {
          const nm = sid.slice(3).trim();
          if (nm) allowCatNames.add(nm);
          continue;
        }
        const nm = catById.get(sid);
        if (nm) allowCatNames.add(nm);
      }
    }

    const allowItemCodes = new Set();
    const itemCodeExtra = new Set();
    for (const code of itemCodes) {
      allowItemCodes.add(code);
      allowItemCodes.add(normKey(code));
      const hit = invItems.find((it) => itemPickerCode(it) === code);
      if (hit) {
        for (const k of [hit.sku, hit.barcode, hit.oracle_key]) {
          const t = String(k || '').trim();
          if (t) itemCodeExtra.add(t);
        }
      }
    }
    for (const x of itemCodeExtra) {
      allowItemCodes.add(x);
      const n = normKey(x);
      if (n) allowItemCodes.add(n);
    }

    const pickerItems = invItems
      .map((it) => {
        const code = itemPickerCode(it);
        if (!code) return null;
        const fromDb = catById.get(String(it.category_id)) || '';
        let catName = fromDb;
        if (excelCats) {
          const xl = excelCats.lookupExcelCategory(it.barcode, it.sku, it.oracle_key);
          if (xl) catName = xl;
        }
        return {
          id: code,
          label: String(it.name_ar || code),
          code: String(it.barcode || it.sku || '').trim(),
          category_id: Number(it.category_id) || 0,
          category_name: String(catName || '').trim(),
        };
      })
      .filter(Boolean);

    const pickerCats = categories.map((c) => ({
      id: String(c.id),
      label: String(c.name_ar || ''),
      code: '',
    }));
    // أضف فئات الاكسل إن لم تكن في قائمة الفئات — حتى تظهر موادها عند الاختيار
    if (excelCats && Array.isArray(excelCats.ROWS)) {
      const have = new Set(
        pickerCats.map((c) => String(c.label || '').trim().toLowerCase()).filter(Boolean)
      );
      const excelNames = [];
      for (const row of excelCats.ROWS) {
        const nm = String(row[2] || '').trim();
        if (!nm) continue;
        const key = nm.toLowerCase();
        if (have.has(key)) continue;
        have.add(key);
        excelNames.push(nm);
      }
      excelNames.sort((a, b) => a.localeCompare(b, 'en'));
      for (const nm of excelNames) {
        pickerCats.push({ id: `xl:${nm}`, label: nm, code: 'excel' });
      }
    }

    let err = '';
    let summaryRows = [];
    let detailRows = [];
    const foot = { sales: 0, returns: 0, bonus: 0, amount: 0, disc: 0, net: 0, sales_amount: 0, returns_amount: 0, bonus_amount: 0 };

    if (run) {
      if (!showAllSales && filterOracleRep === false && targetRepNos.length && !custAccs.length) {
        err = 'لا يوجد عملاء مربوطون بالمندوب المحدد في هايبكس، أو حساباتهم غير مربوطة بـ Oracle.';
      } else if (customerIds.length && !custAccs.length) {
        err = 'العملاء المحددون غير مربوطين بحساب في Oracle.';
      }
      const ACC_CHUNK = 800;
      const fetchItemSalesChunks = async () => {
        const base = {
          from: range.from,
          to: range.to,
          store,
          cat_names: [],
          year_months: period.yearMonths,
        };
        if (filterOracleRep || !custAccs.length) {
          return accNative.run('oracle_rep_item_sales', uid, {
            ...base,
            rep_no: filterOracleRep && oracleRepNos.length === 1 ? oracleRepNos[0] : null,
            rep_nos: filterOracleRep && oracleRepNos.length > 1 ? oracleRepNos : [],
            cust_accs: [],
            filter_oracle_rep: true,
            all_movements: showAllSales && oracleRepNos.length === 0,
          });
        }
        const chunks = [];
        for (let i = 0; i < custAccs.length; i += ACC_CHUNK) {
          chunks.push(custAccs.slice(i, i + ACC_CHUNK));
        }
        const merged = {
          ok: true,
          rows: [],
          return_rows: [],
          invoice_discounts: [],
        };
        for (const chunk of chunks) {
          const part = await accNative.run('oracle_rep_item_sales', uid, {
            ...base,
            rep_no: null,
            cust_accs: chunk,
            filter_oracle_rep: false,
          });
          if (!part || part.ok === false) return part;
          merged.rows.push(...(Array.isArray(part.rows) ? part.rows : []));
          merged.return_rows.push(...(Array.isArray(part.return_rows) ? part.return_rows : []));
          merged.invoice_discounts.push(
            ...(Array.isArray(part.invoice_discounts) ? part.invoice_discounts : [])
          );
        }
        return merged;
      };
      const data = err ? null : await fetchItemSalesChunks();
      if (!err && (!data || data.ok === false)) {
        let rawErr = String(data?.error || data?.message || 'تعذر الاتصال بـ Oracle.');
        if (rawErr.length > 320) rawErr = `${rawErr.slice(0, 320)}…`;
        err = rawErr;
      } else if (!err) {
        const sales = (Array.isArray(data.rows) ? data.rows : []).map((r) => ({
          ...mapOraRow(r),
          doc_kind: String(r.doc_kind || 'S'),
        }));
        const returns = (Array.isArray(data.return_rows) ? data.return_rows : []).map((r) => ({
          ...mapOraRow(r),
          doc_kind: 'R',
          qty: -(Math.abs(Number(r.qty) || 0)),
          bonus: -(Math.abs(Number(r.bonus) || 0)),
          amount: -(Math.abs(Number(r.amount) || 0)),
        }));
        let net = sales.concat(returns);
        const invoiceDiscounts = Array.isArray(data.invoice_discounts) ? data.invoice_discounts : [];
        net = await enrichCatFromLocal(net);
        // خصم الفاتورة على كل بنود الفاتورة قبل تصفية الفئة (مثل مجاميع الفئات)
        allocateLineDiscounts(net, invoiceDiscounts);
        // بعد إعادة النسبة لربط هايبكس — إبقاء المندوبين المستهدفين فقط
        if (!showAllSales && filterOracleRep === false && targetRepNos.length > 0) {
          const allowReps = new Set(targetRepNos.map(Number));
          net = net.filter((r) => allowReps.has(Number(r.rep_no) || 0));
        }
        net = net.filter((r) => matchItem(r, allowItemCodes.size ? allowItemCodes : null));
        if (compareYears.length) {
          net = net.filter((r) =>
            compareYears.some((y) => inYearMdWindow(r, y, mdFrom, mdTo))
          );
        }
        if (reportMonths.length && reportMonths.length < 12) {
          const allowM = new Set(reportMonths);
          net = net.filter((r) => allowM.has(monthOfRow(r)));
        }
        if (reportDays.length) {
          const allowD = new Set(reportDays);
          net = net.filter((r) => allowD.has(dayOfRow(r)));
        }
        // تصفية الفئة للعرض بعد توزيع الخصم
        net = net.filter((r) => matchCategory(r, allowCatNames.size ? allowCatNames : null));
        net.sort((a, b) => {
          const d = String(a.sale_date || '').localeCompare(String(b.sale_date || ''));
          if (d) return d;
          return String(a.item_code || '').localeCompare(String(b.item_code || ''));
        });
        detailRows = net;
        summaryRows = yearCompare
          ? buildYearCompareRows(net, compareYears)
          : buildSummaryRows(net);
        if (mode === 'detail') {
          for (const r of net) {
            const mv = splitMovement(r);
            foot.sales += mv.sales;
            foot.returns += mv.returns;
            foot.bonus += mv.bonus;
            foot.amount += mv.amount;
            foot.disc += Number(r.line_disc) || 0;
            foot.net += Number(r.net_after_disc != null ? r.net_after_disc : mv.amount) || 0;
            foot.sales_amount += mv.sales_amount;
            foot.returns_amount += mv.returns_amount;
            foot.bonus_amount += mv.bonus_amount;
          }
        } else if (yearCompare) {
          for (const r of summaryRows) {
            const byYear = r.byYear instanceof Map ? r.byYear : null;
            if (!byYear) continue;
            for (const y of compareYears) {
              const s = byYear.get(y) || {};
              foot.sales += Number(s.sales) || 0;
              foot.returns += Number(s.returns) || 0;
              foot.bonus += Number(s.bonus) || 0;
              foot.amount += Number(s.amount) || 0;
              foot.disc += Number(s.disc) || 0;
              foot.net += Number(s.net) || 0;
              foot.sales_amount += Number(s.sales_amount) || 0;
              foot.returns_amount += Number(s.returns_amount) || 0;
              foot.bonus_amount += Number(s.bonus_amount) || 0;
            }
          }
        } else {
          for (const r of summaryRows) {
            foot.sales += Number(r.sales) || 0;
            foot.returns += Number(r.returns) || 0;
            foot.bonus += Number(r.bonus) || 0;
            foot.amount += Number(r.amount) || 0;
            foot.disc += Number(r.disc) || 0;
            foot.net += Number(r.net) || 0;
            foot.sales_amount += Number(r.sales_amount) || 0;
            foot.returns_amount += Number(r.returns_amount) || 0;
            foot.bonus_amount += Number(r.bonus_amount) || 0;
          }
        }
        if (!net.length && data.message) err = String(data.message);
      }
    }

    const selectedCatLabels = categoryIds
      .map((id) => {
        const sid = String(id);
        if (sid.startsWith('xl:')) return sid.slice(3).trim();
        return catById.get(sid) || '';
      })
      .filter(Boolean);
    const catHeadLabel = selectedCatLabels.length
      ? selectedCatLabels.join(' · ')
      : 'كل الفئات';
    const selected = {
      categories: categoryIds,
      items: itemCodes,
      years: (reportYearsIn.length ? reportYearsIn : period.years).map(String),
      months: (reportMonthsIn.length ? reportMonthsIn : period.months).map(String),
      days: reportDaysIn.map(String),
      reps: oracleRepNos.map(String),
      category_labels: selectedCatLabels,
    };
    const yearNow = new Date().getFullYear();
    const pickerYears = Array.from({ length: 8 }, (_, i) => {
      const y = String(yearNow - i);
      return { id: y, label: y, code: '' };
    });
    const pickerMonths = Array.from({ length: 12 }, (_, i) => {
      const m = i + 1;
      return { id: String(m), label: MONTH_LABELS[m] || String(m), code: String(m).padStart(2, '0') };
    });
    const pickerDays = Array.from({ length: 31 }, (_, i) => {
      const d = i + 1;
      return { id: String(d), label: String(d), code: '' };
    });
    const pickerReps = reps.map((r) => ({
      id: String(r.id),
      label: String(r.name_ar || r.id),
      code: String(r.code || r.id),
    }));
    const categoriesJson = JSON.stringify(pickerCats).replace(/</g, '\\u003c');
    const itemsJson = JSON.stringify(pickerItems).replace(/</g, '\\u003c');
    const yearsJson = JSON.stringify(pickerYears).replace(/</g, '\\u003c');
    const monthsJson = JSON.stringify(pickerMonths).replace(/</g, '\\u003c');
    const daysJson = JSON.stringify(pickerDays).replace(/</g, '\\u003c');
    const repsJson = JSON.stringify(pickerReps).replace(/</g, '\\u003c');
    const selectedJson = JSON.stringify(selected).replace(/</g, '\\u003c');

    let summaryHtml = '';
    let summaryColCount = 7;
    let summaryHead = '';
    const renderSummaryCompareRows = (rows) =>
      rows
        .map((r) => {
          const bonusVals = compareYears.map((y) => Number(r.byYear?.get?.(y)?.bonus) || 0);
          const salesVals = compareYears.map((y) => {
            const slot = r.byYear?.get?.(y) || {};
            return (Number(slot.sales) || 0) - (Number(slot.returns) || 0);
          });
          const amtVals = compareYears.map((y) => Number(r.byYear?.get?.(y)?.amount) || 0);
          const netVals = compareYears.map((y) => {
            const slot = r.byYear?.get?.(y) || {};
            return Number(slot.net != null ? slot.net : Number(slot.amount) - (Number(slot.disc) || 0)) || 0;
          });
          const avgVals = compareYears.map((_, i) => avgOf(salesVals[i], bonusVals[i], netVals[i]));
          const sortAttrs =
            ` data-sort-row data-sort-code="${esc(String(r.item_code || ''))}" data-sort-barcode="${esc(
              String(r.barcode || '')
            )}" data-sort-name="${esc(String(r.item_name || ''))}"` +
            compareYears
              .map(
                (y, i) =>
                  ` data-sort-bonus_y${y}="${bonusVals[i]}" data-sort-sales_y${y}="${salesVals[i]}" data-sort-amount_y${y}="${amtVals[i]}" data-sort-avg_y${y}="${avgVals[i]}"`
              )
              .join('');
          return `<tr${sortAttrs}>
      <td class="si-num" dir="ltr">${esc(r.item_code)}</td>
      <td class="si-num ora-imv-bc" dir="ltr">${esc(r.barcode)}</td>
      <td class="ora-imv-name">${esc(r.item_name)}</td>
      ${bonusVals.map((v) => `<td class="si-num" dir="ltr">${v ? esc(fmtQty(v)) : ''}</td>`).join('')}
      ${salesVals.map((v) => `<td class="si-num" dir="ltr">${esc(fmtQty(v))}</td>`).join('')}
      ${amtVals.map((v) => `<td class="si-num" dir="ltr">${esc(fmtAmt(v))}</td>`).join('')}
      ${avgVals.map((v) => `<td class="si-num" dir="ltr">${esc(fmtAvg(v))}</td>`).join('')}
    </tr>`;
        })
        .join('') || (run && !err ? ui.emptyRow(summaryColCount, 'لا توجد بيانات') : '');
    const renderSummaryPlainRows = (rows) =>
      rows
        .map((r) => {
          const netQty = (Number(r.sales) || 0) - (Number(r.returns) || 0);
          const disc = Number(r.disc) || 0;
          const netAmt = Number(r.net != null ? r.net : Number(r.amount) - disc) || 0;
          const avg = avgOf(netQty, r.bonus, netAmt);
          return `<tr data-sort-row data-sort-code="${esc(String(r.item_code || ''))}" data-sort-barcode="${esc(
            String(r.barcode || '')
          )}" data-sort-name="${esc(String(r.item_name || ''))}" data-sort-bonus="${Number(r.bonus) || 0}" data-sort-sales="${netQty}" data-sort-qty_bonus="${(Number(netQty) || 0) + (Number(r.bonus) || 0)}" data-sort-amount="${Number(r.amount) || 0}" data-sort-disc="${disc}" data-sort-net="${netAmt}" data-sort-avg="${avg}">
      <td class="si-num" dir="ltr">${esc(r.item_code)}</td>
      <td class="si-num ora-imv-bc" dir="ltr">${esc(r.barcode)}</td>
      <td class="ora-imv-name">${esc(r.item_name)}</td>
      <td class="si-num" dir="ltr">${r.bonus ? esc(fmtQty(r.bonus)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty(netQty))}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty((Number(netQty) || 0) + (Number(r.bonus) || 0)))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(r.amount))}</td>
      <td class="si-num" dir="ltr">${disc ? esc(fmtAmt(disc)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(netAmt))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAvg(avg))}</td>
    </tr>`;
        })
        .join('') || (run && !err ? ui.emptyRow(10, 'لا توجد بيانات') : '');
    const renderDetailRows = (rows) =>
      rows
        .map((r) => {
          const mv = splitMovement(r);
          const dateLabel = String(r.sale_date || r.doc_date || '').slice(0, 10);
          const custName = String(r.customer_name || '').trim() || String(r.customer_acc || '').trim() || '—';
          const code = String(r.item_code || '').trim();
          const bc = barcodeOf(r);
          const netQty = (Number(mv.sales) || 0) - (Number(mv.returns) || 0);
          const disc = Number(r.line_disc) || 0;
          const netAmt = Number(r.net_after_disc != null ? r.net_after_disc : mv.amount - disc) || 0;
          const avg = avgOf(netQty, mv.bonus, netAmt);
          return `<tr data-sort-row data-sort-date="${esc(dateLabel)}" data-sort-customer="${esc(custName)}" data-sort-code="${esc(
            code
          )}" data-sort-barcode="${esc(bc)}" data-sort-name="${esc(String(r.item_name || ''))}" data-sort-bonus="${
            Number(mv.bonus) || 0
          }" data-sort-sales="${netQty}" data-sort-qty_bonus="${(Number(netQty) || 0) + (Number(mv.bonus) || 0)}" data-sort-amount="${Number(mv.amount) || 0}" data-sort-disc="${disc}" data-sort-net="${netAmt}" data-sort-avg="${avg}">
      <td class="si-num" dir="ltr">${esc(dateLabel)}</td>
      <td>${esc(custName)}</td>
      <td class="si-num" dir="ltr">${esc(code)}</td>
      <td class="si-num ora-imv-bc" dir="ltr">${esc(bc)}</td>
      <td class="ora-imv-name">${esc(r.item_name || '')}</td>
      <td class="si-num" dir="ltr">${mv.bonus ? esc(fmtQty(mv.bonus)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty(netQty))}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty((Number(netQty) || 0) + (Number(mv.bonus) || 0)))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(mv.amount))}</td>
      <td class="si-num" dir="ltr">${disc ? esc(fmtAmt(disc)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(netAmt))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAvg(avg))}</td>
    </tr>`;
        })
        .join('') || (run && !err ? ui.emptyRow(12, 'لا توجد بيانات') : '');

    if (yearCompare && mode !== 'detail') {
      summaryColCount = 3 + compareYears.length * 4;
      summaryHead = `<tr>
                <th class="js-sort-th" data-sort="code" data-sort-type="text">رقم المادة</th>
                <th class="js-sort-th" data-sort="barcode" data-sort-type="text">الباركود</th>
                <th class="js-sort-th" data-sort="name" data-sort-type="text">اسم المادة</th>
                ${compareYears.map((y) => `<th class="js-sort-th" data-sort="bonus_y${y}" data-sort-type="number">إضافي (قطع) ${y}</th>`).join('')}
                ${compareYears.map((y) => `<th class="js-sort-th" data-sort="sales_y${y}" data-sort-type="number">مبيعات (كراتين) ${y}</th>`).join('')}
                ${compareYears.map((y) => `<th class="js-sort-th" data-sort="amount_y${y}" data-sort-type="number">مبلغ ${y}</th>`).join('')}
                ${compareYears.map((y) => `<th class="js-sort-th" data-sort="avg_y${y}" data-sort-type="number">معدل سعر الكرتونة ${y}</th>`).join('')}
              </tr>`;
    } else if (mode !== 'detail') {
      summaryColCount = 10;
      summaryHead = `<tr>
                <th class="js-sort-th" data-sort="code" data-sort-type="text">رقم المادة</th>
                <th class="js-sort-th" data-sort="barcode" data-sort-type="text">الباركود</th>
                <th class="js-sort-th" data-sort="name" data-sort-type="text">اسم المادة</th>
                <th class="js-sort-th" data-sort="bonus" data-sort-type="number">إضافي (قطع)</th>
                <th class="js-sort-th" data-sort="sales" data-sort-type="number">المبيعات (كراتين)</th>
                <th class="js-sort-th" data-sort="qty_bonus" data-sort-type="number">مجموع الكراتين والإضافي</th>
                <th class="js-sort-th" data-sort="amount" data-sort-type="number">المبلغ</th>
                <th class="js-sort-th" data-sort="disc" data-sort-type="number">الخصم (مبلغ)</th>
                <th class="js-sort-th" data-sort="net" data-sort-type="number">الصافي (مبلغ)</th>
                <th class="js-sort-th" data-sort="avg" data-sort-type="number">معدل سعر الكرتونة</th>
              </tr>`;
    }

    const monthNote = reportMonthsIn.length
      ? ` · أشهر: ${reportMonthsIn.map((m) => MONTH_LABELS[m] || m).join('، ')}`
      : '';
    const dayNote = reportDaysIn.length
      ? ` · أيام: ${reportDaysIn.join('، ')}`
      : '';
    const repNote = oracleRepNos.length
      ? ` · مندوب: ${oracleRepNos
          .map((n) => reps.find((r) => Number(r.id) === n)?.name_ar || n)
          .join('، ')} · ربط هايبكس (${custAccs.length} عميل)`
      : custAccs.length
        ? ` · كل المناديب · ربط هايبكس (${custAccs.length} عميل)`
        : '';
    const compareNote = yearCompare
      ? ` · مقارنة سنوات: ${compareYears.join(' و ')}${monthNote}${dayNote}`
      : compareYears.length === 1
        ? ` · سنة ${compareYears[0]}${monthNote}${dayNote}`
        : `${monthNote}${dayNote}`;

    const emptyFoot = () => ({
      sales: 0,
      returns: 0,
      bonus: 0,
      amount: 0,
      disc: 0,
      net: 0,
    });
    const addSummaryFoot = (f, r) => {
      f.sales += Number(r.sales) || 0;
      f.returns += Number(r.returns) || 0;
      f.bonus += Number(r.bonus) || 0;
      f.amount += Number(r.amount) || 0;
      f.disc += Number(r.disc) || 0;
      f.net += Number(r.net) || 0;
      return f;
    };
    const addDetailFoot = (f, r) => {
      const mv = splitMovement(r);
      f.sales += mv.sales;
      f.returns += mv.returns;
      f.bonus += mv.bonus;
      f.amount += mv.amount;
      f.disc += Number(r.line_disc) || 0;
      f.net += Number(r.net_after_disc != null ? r.net_after_disc : mv.amount) || 0;
      return f;
    };
    const plainSummaryFootHtml = (f) => {
      const netSalesQty = (Number(f.sales) || 0) - (Number(f.returns) || 0);
      const footNet = Number(f.net != null ? f.net : Number(f.amount) - (Number(f.disc) || 0)) || 0;
      const footAvg = avgOf(netSalesQty, f.bonus, footNet);
      return `<tr class="si-total">
                <th colspan="3">الإجمالي</th>
                <th class="si-num" dir="ltr">${f.bonus ? esc(fmtQty(f.bonus)) : ''}</th>
                <th class="si-num" dir="ltr">${esc(fmtQty(netSalesQty))}</th>
                <th class="si-num" dir="ltr">${esc(fmtQty((Number(netSalesQty) || 0) + (Number(f.bonus) || 0)))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(f.amount))}</th>
                <th class="si-num" dir="ltr">${f.disc ? esc(fmtAmt(f.disc)) : ''}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(f.net || f.amount - (f.disc || 0)))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAvg(footAvg))}</th>
              </tr>`;
    };
    const compareSummaryFootHtml = (rows) => {
      const footBonus = compareYears.map((y) => {
        let s = 0;
        for (const r of rows) s += Number(r.byYear?.get?.(y)?.bonus) || 0;
        return s;
      });
      const footSales = compareYears.map((y) => {
        let s = 0;
        for (const r of rows) {
          const slot = r.byYear?.get?.(y) || {};
          s += (Number(slot.sales) || 0) - (Number(slot.returns) || 0);
        }
        return s;
      });
      const footAmt = compareYears.map((y) => {
        let s = 0;
        for (const r of rows) s += Number(r.byYear?.get?.(y)?.amount) || 0;
        return s;
      });
      const footNet = compareYears.map((y) => {
        let s = 0;
        for (const r of rows) {
          const slot = r.byYear?.get?.(y) || {};
          s += Number(slot.net != null ? slot.net : Number(slot.amount) - (Number(slot.disc) || 0)) || 0;
        }
        return s;
      });
      const footAvg = compareYears.map((_, idx) => avgOf(footSales[idx], footBonus[idx], footNet[idx]));
      return `<tr class="si-total">
                <th colspan="3">الإجمالي</th>
                ${footBonus.map((v) => `<th class="si-num" dir="ltr">${v ? esc(fmtQty(v)) : ''}</th>`).join('')}
                ${footSales.map((v) => `<th class="si-num" dir="ltr">${esc(fmtQty(v))}</th>`).join('')}
                ${footAmt.map((v) => `<th class="si-num" dir="ltr">${esc(fmtAmt(v))}</th>`).join('')}
                ${footAvg.map((v) => `<th class="si-num" dir="ltr">${esc(fmtAvg(v))}</th>`).join('')}
              </tr>`;
    };
    const detailFootHtml = (f) => {
      const netSalesAll = (Number(f.sales) || 0) - (Number(f.returns) || 0);
      const footNetAll = Number(f.net != null ? f.net : Number(f.amount) - (Number(f.disc) || 0)) || 0;
      const footAvgAll = avgOf(netSalesAll, f.bonus, footNetAll);
      return `<tr class="si-total">
                <th colspan="5">الإجمالي</th>
                <th class="si-num" dir="ltr">${f.bonus ? esc(fmtQty(f.bonus)) : ''}</th>
                <th class="si-num" dir="ltr">${esc(fmtQty(netSalesAll))}</th>
                <th class="si-num" dir="ltr">${esc(fmtQty((Number(netSalesAll) || 0) + (Number(f.bonus) || 0)))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(f.amount))}</th>
                <th class="si-num" dir="ltr">${f.disc ? esc(fmtAmt(f.disc)) : ''}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(f.net || f.amount - (f.disc || 0)))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAvg(footAvgAll))}</th>
              </tr>`;
    };

    // فئة واحدة محددة → جدول واحد؛ كل الفئات أو فئتان+ → جدول لكل فئة
    const splitByCategory = allowCatNames.size !== 1;
    // كل المناديب أو مندوبان فأكثر → جدول لكل مندوب؛ مندوب واحد فقط → بدون تقسيم
    const splitByRep = oracleRepNos.length !== 1;
    const repOrderIndex = new Map(
      (oracleRepNos.length
        ? oracleRepNos.map((n, i) => [Number(n), i])
        : reps.map((r, i) => [Number(r.id), i])
      ).filter((x) => Number(x[0]) > 0)
    );
    const yearOrderIndex = new Map(compareYears.map((y, i) => [Number(y), i]));
    const stripRepPhone = (name) =>
      String(name || '')
        .replace(/(?:\+?[0-9][0-9\s\-().]{6,}[0-9])/g, ' ')
        .replace(/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const repLabelOf = (r) => {
      const no = Number(r.rep_no) || 0;
      const nm = stripRepPhone(r.rep_name || '');
      if (nm) return nm;
      const fromList = no > 0 ? stripRepPhone(reps.find((x) => Number(x.id) === no)?.name_ar || '') : '';
      return fromList || (no > 0 ? `مندوب ${no}` : 'بدون مندوب');
    };
    // اسم المندوب المختار يظهر فوق الجداول وفي Excel حتى لو مندوب واحد
    const singleSelectedRepLabel =
      oracleRepNos.length === 1
        ? stripRepPhone(reps.find((r) => Number(r.id) === oracleRepNos[0])?.name_ar || '') ||
          `مندوب ${oracleRepNos[0]}`
        : '';
    const showRepHead = splitByRep || Boolean(singleSelectedRepLabel);
    const catLabelOf = (r) => String(r.cat_name || '').trim() || 'بدون فئة';
    const noteForGroup = (year) => {
      const y =
        year && Number(year) >= 2000
          ? Number(year)
          : compareYears.length === 1
            ? compareYears[0]
            : 0;
      const yNote = y ? ` · سنة ${y}` : '';
      return `${yNote}${monthNote}${dayNote}`;
    };
    const bannerForGroup = (g) => {
      const parts = [];
      if (splitByCategory) parts.push(g.cat || 'بدون فئة');
      else if (!splitByRep && !splitByYear) parts.push(catHeadLabel);
      else if (!splitByCategory && catHeadLabel && catHeadLabel !== 'كل الفئات') parts.push(catHeadLabel);
      if (splitByYear && g.year) parts.push(String(g.year));
      if (!parts.length) parts.push(splitByCategory ? 'بدون فئة' : 'المواد');
      return parts.join(' - ');
    };
    const buildReportGroups = () => {
      const lines = detailRows || [];
      if (!splitByCategory && !splitByRep && !splitByYear) {
        return [
          {
            banner: catHeadLabel,
            lines,
            repNo: Number(lines[0]?.rep_no) || 0,
            rep: splitByRep ? repLabelOf(lines[0] || {}) : '',
            cat: catLabelOf(lines[0] || {}),
            year: compareYears.length === 1 ? compareYears[0] : 0,
          },
        ];
      }
      const map = new Map();
      for (const r of lines) {
        const repNo = Number(r.rep_no) || 0;
        const rep = splitByRep ? repLabelOf(r) : '';
        const cat = splitByCategory ? catLabelOf(r) : '';
        let year = splitByYear ? yearOfRow(r) : 0;
        if (splitByYear && year && !yearOrderIndex.has(year)) {
          // خارج السنوات المختارة — تجاهل
          continue;
        }
        if (splitByYear && !year) {
          // تاريخ غير معروف: ضع في أول سنة مختارة حتى لا تُفقد الصفوف
          year = compareYears[0] || 0;
        }
        const key = [splitByRep ? `${repNo}|${rep}` : '', splitByCategory ? cat : '', splitByYear ? String(year) : '']
          .join('\t');
        if (!map.has(key)) {
          map.set(key, {
            banner: '',
            lines: [],
            repNo,
            rep,
            cat: cat || (splitByCategory ? 'بدون فئة' : ''),
            year: year || 0,
          });
        }
        map.get(key).lines.push(r);
      }
      const list = [...map.values()];
      for (const g of list) g.banner = bannerForGroup(g);
      list.sort((a, b) => {
        if (splitByRep) {
          if (!a.repNo && b.repNo) return 1;
          if (a.repNo && !b.repNo) return -1;
          const ia = repOrderIndex.has(a.repNo) ? repOrderIndex.get(a.repNo) : 9999;
          const ib = repOrderIndex.has(b.repNo) ? repOrderIndex.get(b.repNo) : 9999;
          if (ia !== ib) return ia - ib;
          const rn = String(a.rep || '').localeCompare(String(b.rep || ''), 'ar');
          if (rn) return rn;
        }
        if (splitByYear) {
          const ia = yearOrderIndex.has(a.year) ? yearOrderIndex.get(a.year) : 9999;
          const ib = yearOrderIndex.has(b.year) ? yearOrderIndex.get(b.year) : 9999;
          if (ia !== ib) return ia - ib;
        }
        if (splitByCategory) {
          if (a.cat === 'بدون فئة') return 1;
          if (b.cat === 'بدون فئة') return -1;
          return String(a.cat || '').localeCompare(String(b.cat || ''), 'ar');
        }
        return 0;
      });
      return list;
    };
    const wrapImvTable = (bodyHtml, tableId, bannerLabel, footHtml, colCount, tableNote) => {
      const note = tableNote != null ? tableNote : compareNote;
      return mode === 'detail'
        ? `
        <div class="si-table-wrap ora-imv-cat-block">
          <table class="si-table ora-imv-table js-sortable-report" ${tableId ? `id="${tableId}"` : ''} data-no-default-sort="1">
            <thead>
              <tr class="ora-imv-cat-banner">
                <th colspan="12">${esc(bannerLabel)}${esc(note)}</th>
              </tr>
              <tr>
                <th class="js-sort-th" data-sort="date" data-sort-type="date">التاريخ</th>
                <th class="js-sort-th" data-sort="customer" data-sort-type="text">العميل</th>
                <th class="js-sort-th" data-sort="code" data-sort-type="text">رقم المادة</th>
                <th class="js-sort-th" data-sort="barcode" data-sort-type="text">الباركود</th>
                <th class="js-sort-th" data-sort="name" data-sort-type="text">اسم المادة</th>
                <th class="js-sort-th" data-sort="bonus" data-sort-type="number">إضافي (قطع)</th>
                <th class="js-sort-th" data-sort="sales" data-sort-type="number">المبيعات (كراتين)</th>
                <th class="js-sort-th" data-sort="qty_bonus" data-sort-type="number">مجموع الكراتين والإضافي</th>
                <th class="js-sort-th" data-sort="amount" data-sort-type="number">المبلغ</th>
                <th class="js-sort-th" data-sort="disc" data-sort-type="number">الخصم (مبلغ)</th>
                <th class="js-sort-th" data-sort="net" data-sort-type="number">الصافي (مبلغ)</th>
                <th class="js-sort-th" data-sort="avg" data-sort-type="number">معدل سعر الكرتونة</th>
              </tr>
            </thead>
            <tbody>${bodyHtml}</tbody>
            <tfoot>${footHtml}</tfoot>
          </table>
        </div>`
        : `
        <div class="si-table-wrap ora-imv-cat-block">
          <table class="si-table ora-imv-table js-sortable-report" ${tableId ? `id="${tableId}"` : ''} data-no-default-sort="1">
            <thead>
              <tr class="ora-imv-cat-banner">
                <th colspan="${colCount || summaryColCount}">${esc(bannerLabel)}${esc(note)}</th>
              </tr>
              ${summaryHead}
            </thead>
            <tbody>${bodyHtml}</tbody>
            <tfoot>${footHtml}</tfoot>
          </table>
        </div>`;
    };

    const buildReportGrandTotalHtml = (opts = {}) => {
      const hasRows = mode === 'detail' ? (detailRows || []).length > 0 : (summaryRows || []).length > 0;
      if (!hasRows) return '';
      const lead = !!opts.lead;
      const netQty = (Number(foot.sales) || 0) - (Number(foot.returns) || 0);
      const netAmt = Number(foot.net != null ? foot.net : Number(foot.amount) - (Number(foot.disc) || 0)) || 0;
      const avg = avgOf(netQty, foot.bonus, netAmt);
      const period = `${isoToDmy(range.from)} → ${isoToDmy(range.to)}`;
      const banner = lead ? 'ملخص المجاميع النهائية' : 'المجاميع النهائية للكشف';
      const leadMeta = lead
        ? `<div class="ora-imv-grand-lead-meta">
            <span>الفترة: <strong dir="ltr">${esc(period)}</strong></span>
            <span>العرض: <strong>${mode === 'detail' ? 'تفصيلي' : 'ملخص'}</strong></span>
          </div>`
        : '';
      return `
        <div class="si-table-wrap ora-imv-cat-block ora-imv-rep-cats-total ora-imv-grand-total${lead ? ' ora-imv-grand-total--lead' : ''}">
          ${leadMeta}
          <table class="si-table ora-imv-table ora-imv-grand-total-table">
            <thead>
              <tr class="ora-imv-cat-banner">
                <th colspan="8">${banner}</th>
              </tr>
              <tr>
                <th>البيان</th>
                <th>إضافي (قطع)</th>
                <th>المبيعات (كراتين)</th>
                <th>مجموع الكراتين والإضافي</th>
                <th>المبلغ</th>
                <th>الخصم (مبلغ)</th>
                <th>الصافي (مبلغ)</th>
                <th>معدل سعر الكرتونة</th>
              </tr>
            </thead>
            <tbody>
              <tr class="si-total">
                <td class="ora-imv-name"><strong>الإجمالي النهائي لكل المحدد</strong></td>
                <td class="si-num" dir="ltr">${foot.bonus ? esc(fmtQty(foot.bonus)) : ''}</td>
                <td class="si-num" dir="ltr">${esc(fmtQty(netQty))}</td>
                <td class="si-num" dir="ltr">${esc(fmtQty((Number(netQty) || 0) + (Number(foot.bonus) || 0)))}</td>
                <td class="si-num" dir="ltr">${esc(fmtAmt(foot.amount))}</td>
                <td class="si-num" dir="ltr">${foot.disc ? esc(fmtAmt(foot.disc)) : ''}</td>
                <td class="si-num" dir="ltr">${esc(fmtAmt(netAmt))}</td>
                <td class="si-num" dir="ltr">${esc(fmtAvg(avg))}</td>
              </tr>
            </tbody>
          </table>
        </div>`;
    };

    const buildRepCatsTotalHtml = (catFeet) => {
      if (!catFeet || catFeet.length < 1) return '';
      // يظهر عند أكثر من فئة (أو فئة×سنة) لنفس المندوب
      if (catFeet.length < 2 && !splitByCategory) return '';
      if (catFeet.length < 2) return '';
      const grand = emptyFoot();
      const bodyRows = catFeet
        .map((item) => {
          const f = item.foot || emptyFoot();
          grand.sales += Number(f.sales) || 0;
          grand.returns += Number(f.returns) || 0;
          grand.bonus += Number(f.bonus) || 0;
          grand.amount += Number(f.amount) || 0;
          grand.disc += Number(f.disc) || 0;
          grand.net += Number(f.net) || 0;
          const netQty = (Number(f.sales) || 0) - (Number(f.returns) || 0);
          const netAmt = Number(f.net != null ? f.net : Number(f.amount) - (Number(f.disc) || 0)) || 0;
          const avg = avgOf(netQty, f.bonus, netAmt);
          return `<tr>
            <td class="ora-imv-name">${esc(item.label || 'فئة')}</td>
            <td class="si-num" dir="ltr">${f.bonus ? esc(fmtQty(f.bonus)) : ''}</td>
            <td class="si-num" dir="ltr">${esc(fmtQty(netQty))}</td>
            <td class="si-num" dir="ltr">${esc(fmtQty((Number(netQty) || 0) + (Number(f.bonus) || 0)))}</td>
            <td class="si-num" dir="ltr">${esc(fmtAmt(f.amount))}</td>
            <td class="si-num" dir="ltr">${f.disc ? esc(fmtAmt(f.disc)) : ''}</td>
            <td class="si-num" dir="ltr">${esc(fmtAmt(netAmt))}</td>
            <td class="si-num" dir="ltr">${esc(fmtAvg(avg))}</td>
          </tr>`;
        })
        .join('');
      const gNetQty = (Number(grand.sales) || 0) - (Number(grand.returns) || 0);
      const gNetAmt =
        Number(grand.net != null ? grand.net : Number(grand.amount) - (Number(grand.disc) || 0)) || 0;
      const gAvg = avgOf(gNetQty, grand.bonus, gNetAmt);
      const foot = `<tr class="si-total">
            <th>الإجمالي النهائي لكل الفئات</th>
            <th class="si-num" dir="ltr">${grand.bonus ? esc(fmtQty(grand.bonus)) : ''}</th>
            <th class="si-num" dir="ltr">${esc(fmtQty(gNetQty))}</th>
            <th class="si-num" dir="ltr">${esc(fmtQty((Number(gNetQty) || 0) + (Number(grand.bonus) || 0)))}</th>
            <th class="si-num" dir="ltr">${esc(fmtAmt(grand.amount))}</th>
            <th class="si-num" dir="ltr">${grand.disc ? esc(fmtAmt(grand.disc)) : ''}</th>
            <th class="si-num" dir="ltr">${esc(fmtAmt(gNetAmt))}</th>
            <th class="si-num" dir="ltr">${esc(fmtAvg(gAvg))}</th>
          </tr>`;
      return `
        <div class="si-table-wrap ora-imv-cat-block ora-imv-rep-cats-total">
          <table class="si-table ora-imv-table ora-imv-rep-cats-total-table">
            <thead>
              <tr class="ora-imv-cat-banner">
                <th colspan="8">مجاميع كل الفئات المحددة</th>
              </tr>
              <tr>
                <th>الفئة</th>
                <th>إضافي (قطع)</th>
                <th>المبيعات (كراتين)</th>
                <th>مجموع الكراتين والإضافي</th>
                <th>المبلغ</th>
                <th>الخصم (مبلغ)</th>
                <th>الصافي (مبلغ)</th>
                <th>معدل سعر الكرتونة</th>
              </tr>
            </thead>
            <tbody>${bodyRows}</tbody>
            <tfoot>${foot}</tfoot>
          </table>
        </div>`;
    };

    const buildGroupedHtml = (limitRows) => {
      const reportGroups = buildReportGroups();
      let remaining = limitRows != null ? limitRows : null;
      const parts = [];
      let gi = 0;
      let lastRepKey = null;
      let repCatFeet = [];
      const flushRepCatsTotal = () => {
        if (!repCatFeet.length) return;
        const html = buildRepCatsTotalHtml(repCatFeet);
        if (html) parts.push(html);
        repCatFeet = [];
      };
      for (const g of reportGroups) {
        const lines = g.lines || [];
        if (!lines.length && reportGroups.length > 1) continue;
        const banner = g.banner || catHeadLabel;
        const tableNote = noteForGroup(g.year);
        const headLabel = splitByRep
          ? (g.rep || 'مندوب')
          : singleSelectedRepLabel;
        const repKey = showRepHead
          ? splitByRep
            ? `${g.repNo}|${g.rep || ''}`
            : `single|${singleSelectedRepLabel}`
          : 'all';
        if (showRepHead) {
          if (repKey !== lastRepKey) {
            flushRepCatsTotal();
            parts.push(`<div class="ora-imv-rep-head">${esc(headLabel || 'مندوب')}</div>`);
            lastRepKey = repKey;
          }
        } else if (lastRepKey == null) {
          lastRepKey = repKey;
        }
        const catLabel =
          String(g.banner || g.cat || catHeadLabel || 'فئة').trim() || 'فئة';
        if (mode === 'detail') {
          let useRows = lines;
          if (remaining != null) {
            if (remaining <= 0) break;
            useRows = lines.slice(0, remaining);
            remaining -= useRows.length;
          }
          const f = emptyFoot();
          for (const r of lines) addDetailFoot(f, r);
          const body = renderDetailRows(useRows);
          const id = gi === 0 ? (limitRows != null ? 'ora-imv-result-table' : 'ora-imv-full-table') : '';
          parts.push(wrapImvTable(body, id, banner, detailFootHtml(f), 11, tableNote));
          repCatFeet.push({ label: catLabel, foot: { ...f } });
          gi += 1;
          continue;
        }
        const groupSummary = buildSummaryRows(lines);
        let useRows = groupSummary;
        if (remaining != null) {
          if (remaining <= 0) break;
          useRows = groupSummary.slice(0, remaining);
          remaining -= useRows.length;
        }
        const f = groupSummary.reduce((acc, r) => addSummaryFoot(acc, r), emptyFoot());
        const body = renderSummaryPlainRows(useRows);
        const footHtml = plainSummaryFootHtml(f);
        const id = gi === 0 ? (limitRows != null ? 'ora-imv-result-table' : 'ora-imv-full-table') : '';
        parts.push(wrapImvTable(body, id, banner, footHtml, summaryColCount, tableNote));
        repCatFeet.push({ label: catLabel, foot: { ...f } });
        gi += 1;
      }
      flushRepCatsTotal();
      const grandHtml = buildReportGrandTotalHtml();
      if (grandHtml) parts.push(grandHtml);
      if (!parts.length) {
        const emptyNote = noteForGroup(compareYears.length === 1 ? compareYears[0] : 0);
        if (mode === 'detail') {
          parts.push(
            wrapImvTable(
              renderDetailRows([]),
              limitRows != null ? 'ora-imv-result-table' : 'ora-imv-full-table',
              catHeadLabel,
              detailFootHtml(emptyFoot()),
              11,
              emptyNote
            )
          );
        } else {
          parts.push(
            wrapImvTable(
              renderSummaryPlainRows([]),
              limitRows != null ? 'ora-imv-result-table' : 'ora-imv-full-table',
              catHeadLabel,
              plainSummaryFootHtml(emptyFoot()),
              summaryColCount,
              emptyNote
            )
          );
        }
      }
      return parts.join('');
    };

    // عرض كل الصفوف على الشاشة (بدون حد معاينة)
    const fullTable = `<div class="ora-imv-tables" id="ora-imv-result-tables">${buildGroupedHtml(null)}</div>`;
    const showAllNote = showAllSales
      ? '<p class="ora-imv-show-all-note">إظهار جميع الكميات والمبيعات: الكمية والمبيعات حسب مندوب الفاتورة في Oracle.</p>'
      : '';
    const grandLeadHtml = run ? buildReportGrandTotalHtml({ lead: true }) : '';
    const tableHtml = `${showAllNote}${grandLeadHtml}${fullTable}`;

    const errHtml = err
      ? `<p class="si-alert si-alert--warn no-print" role="alert">${esc(err)}</p>`
      : '';

    const periodLabel = `${isoToDmy(range.from)} → ${isoToDmy(range.to)}`;
    // إخفاء ملخص الفترة/المناديب/التلميح من العرض (كان يطول الصفحة)
    const leadHtml = '';

    const filterForm = `
      <form method="post" action="${BASE}" class="si-search report-sales-filters ora-filter-row ora-imv-filter" id="ora-imv-filter" autocomplete="off" data-app-busy-msg="جاري تحميل التقرير…">
        <div class="ora-filter-cluster ora-filter-cluster--who">
          <label>المندوب
            <div class="ora-multi" id="ora-imv-rep-multi" data-ora-name="sales_rep_id" data-ora-empty="كل المناديب">
              <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل المناديب</button>
              <div class="ora-multi-panel" data-ora-multi-panel data-ora-imv-panel hidden>
                <div class="ora-multi-actions">
                  <button type="button" data-ora-all>تحديد الكل</button>
                  <button type="button" data-ora-none>كل المناديب</button>
                </div>
                <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن مندوب…" autocomplete="off">
                <div class="ora-multi-list" data-ora-multi-list></div>
              </div>
            </div>
          </label>
          <label>الفئة
            <div class="ora-multi" id="ora-imv-cat-multi" data-ora-name="category_id" data-ora-empty="كل الفئات">
              <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الفئات</button>
              <div class="ora-multi-panel" data-ora-multi-panel data-ora-imv-panel hidden>
                <div class="ora-multi-actions">
                  <button type="button" data-ora-all>تحديد الكل</button>
                  <button type="button" data-ora-none>كل الفئات</button>
                </div>
                <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن فئة…" autocomplete="off">
                <div class="ora-multi-list" data-ora-multi-list></div>
              </div>
            </div>
          </label>
          <label>المادة
            <div class="ora-multi" id="ora-imv-item-multi" data-ora-name="item_code" data-ora-empty="كل المواد">
              <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل المواد</button>
              <div class="ora-multi-panel" data-ora-multi-panel data-ora-imv-panel hidden>
                <div class="ora-multi-actions">
                  <button type="button" data-ora-all>تحديد الكل</button>
                  <button type="button" data-ora-none>كل المواد</button>
                </div>
                <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث بالاسم أو الرمز…" autocomplete="off">
                <div class="ora-multi-list" data-ora-multi-list></div>
              </div>
            </div>
          </label>
        </div>
        <div class="ora-filter-cluster ora-filter-cluster--when">
          <label>السنة
            <div class="ora-multi" id="ora-imv-year-multi" data-ora-name="report_year" data-ora-empty="كل السنوات" data-ora-labels="1">
              <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل السنوات</button>
              <div class="ora-multi-panel" data-ora-multi-panel data-ora-imv-panel hidden>
                <div class="ora-multi-actions">
                  <button type="button" data-ora-all>تحديد الكل</button>
                  <button type="button" data-ora-none>مسح التحديد</button>
                </div>
                <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن سنة…" autocomplete="off">
                <div class="ora-multi-list" data-ora-multi-list></div>
              </div>
            </div>
          </label>
          <label>الشهر
            <div class="ora-multi" id="ora-imv-month-multi" data-ora-name="report_month" data-ora-empty="كل الأشهر" data-ora-labels="1">
              <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الأشهر</button>
              <div class="ora-multi-panel" data-ora-multi-panel data-ora-imv-panel hidden>
                <div class="ora-multi-actions">
                  <button type="button" data-ora-all>تحديد الكل</button>
                  <button type="button" data-ora-none>كل الأشهر</button>
                </div>
                <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن شهر…" autocomplete="off">
                <div class="ora-multi-list" data-ora-multi-list></div>
              </div>
            </div>
          </label>
          <label>اليوم
            <div class="ora-multi" id="ora-imv-day-multi" data-ora-name="report_day" data-ora-empty="كل الأيام" data-ora-labels="1">
              <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الأيام</button>
              <div class="ora-multi-panel" data-ora-multi-panel data-ora-imv-panel hidden>
                <div class="ora-multi-actions">
                  <button type="button" data-ora-all>تحديد الكل</button>
                  <button type="button" data-ora-none>كل الأيام</button>
                </div>
                <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن يوم…" autocomplete="off">
                <div class="ora-multi-list" data-ora-multi-list></div>
              </div>
            </div>
          </label>
          <input type="hidden" name="store" value="${esc(store)}" />
          <label>العرض
            <select class="si-field" name="mode">
              <option value="summary"${mode === 'summary' ? ' selected' : ''}>ملخص</option>
              <option value="detail"${mode === 'detail' ? ' selected' : ''}>تفصيلي</option>
            </select>
          </label>
          <div class="ora-filter-actions">
            <button type="submit" class="si-btn si-btn--primary">عرض التقرير</button>
          </div>
        </div>
        <label class="ora-imv-show-all">
          <input type="checkbox" name="show_all_sales" value="1"${showAllSales ? ' checked' : ''} />
          <span>إظهار جميع الكميات والمبيعات</span>
        </label>
      </form>`;


    const pageHtml = `
    <div class="si-stage si-report-page report-sales-page ora-rep-items-chrome ora-imv-page" data-report-route="${PERM}" data-hx-print-landscape="1">
      <div class="ora-report-sticky-chrome ora-imv-sticky no-print">
      ${ui.hero({
        mark: '📋',
        kicker: 'تقارير المبيعات',
        title: 'كشف حركات مادة (Oracle)',
        subtitle: '',
        actions: [
          ui.listAction('/sales', 'لوحة المبيعات'),
          ui.printAction(),
          { icon: 'excel', label: 'Excel', excel: true, id: 'ora-imv-excel-btn' },
        ],
      })}
      <p class="muted no-print ora-report-sticky-note">مبيعات ومرتجعات مادة من Oracle حسب الفترة والفلاتر — قراءة فقط.</p>
      <div class="si-rail no-print ora-rep-filter-rail ora-imv-chrome">
        ${filterForm}
      </div>
      ${leadHtml}
      </div>
      ${errHtml}
      <div class="si-print-area report-sales-result ora-imv-result ora-imv-mode-${mode}">${run ? tableHtml : ''}</div>
    </div>
    <style>
      .ora-imv-tables {
        display: grid;
        grid-template-columns: 1fr;
        column-gap: 0;
        row-gap: 1.25rem;
        align-items: stretch;
        width: 100%;
        padding: 0.35rem 0;
      }
      .ora-imv-rep-cats-total {
        grid-column: 1 / -1;
        margin-top: 0.35rem;
        border: 2px solid #1e3a5f !important;
      }
      .ora-imv-rep-cats-total .ora-imv-cat-banner th {
        background: #1e3a5f !important;
        color: #fff !important;
      }
      .ora-imv-grand-total {
        margin-top: 0.75rem;
        border-color: #0f172a !important;
      }
      .ora-imv-grand-total .ora-imv-cat-banner th {
        background: #0f172a !important;
      }
      .ora-imv-grand-total td {
        background: #eef2f7 !important;
        font-weight: 800;
      }
      .ora-imv-grand-total--lead {
        margin: 0 0 1rem;
        border: 2px solid #1a4480 !important;
        border-radius: 8px;
        overflow: hidden;
        box-shadow: 0 2px 10px rgba(15, 23, 42, 0.08);
        background: #fff;
      }
      .ora-imv-grand-total--lead .ora-imv-grand-lead-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 0.55rem 1.1rem;
        align-items: center;
        justify-content: space-between;
        padding: 0.45rem 0.75rem;
        background: linear-gradient(90deg, #e8eef8 0%, #f8fafc 100%);
        border-bottom: 1px solid #cbd5e1;
        color: #334155;
        font-size: 0.86rem;
        font-weight: 600;
      }
      .ora-imv-grand-total--lead .ora-imv-cat-banner th {
        background: #1a4480 !important;
        font-size: 1rem;
        letter-spacing: 0.01em;
      }
      .ora-imv-grand-total--lead td,
      .ora-imv-grand-total--lead th {
        font-size: 0.92rem;
      }
      .ora-imv-grand-total--lead tr.si-total td {
        background: #e8eef8 !important;
        color: #0f172a;
      }
      .ora-imv-rep-head {
        grid-column: 1 / -1;
        margin: 0.55rem 0 0.15rem;
        padding: 0.35rem 0.55rem;
        font-size: 1.05rem;
        font-weight: 800;
        color: #0f172a;
        background: linear-gradient(90deg, #dbe7f5 0%, #f8fafc 70%);
        border: 1px solid #94a3b8;
        border-right: 4px solid #1a4480;
        border-radius: 4px;
      }
      .ora-imv-rep-head:first-child {
        margin-top: 0;
      }
      .ora-imv-cat-block {
        margin: 0;
        min-width: 0 !important;
        max-width: 100% !important;
        width: 100%;
        box-sizing: border-box;
        border-radius: 4px;
        position: relative;
        z-index: 0;
        overflow-x: auto !important;
        overflow-y: visible !important;
      }
      /* فئة أخيرة وحدها بين جداول الفئات فقط (يتجاهل عنوان المندوب) */
      .ora-imv-tables > .ora-imv-cat-block:nth-last-child(1 of .ora-imv-cat-block):nth-child(odd of .ora-imv-cat-block) {
        grid-column: 1 / -1;
      }
      /* التفصيلي: جدول بعرض كامل لتفادي التراكب (أعمدة كثيرة) */
      .ora-imv-mode-detail .ora-imv-tables {
        grid-template-columns: 1fr;
        column-gap: 0;
        row-gap: 1.25rem;
      }
      .ora-imv-mode-detail .ora-imv-tables > .ora-imv-cat-block {
        grid-column: 1 / -1 !important;
        max-width: 100% !important;
      }
      @media (max-width: 900px) {
        .ora-imv-tables {
          grid-template-columns: 1fr;
          column-gap: 0;
        }
        .ora-imv-tables > .ora-imv-cat-block:nth-last-child(1 of .ora-imv-cat-block):nth-child(odd of .ora-imv-cat-block) {
          grid-column: auto;
        }
      }
      @media print {
        .ora-imv-tables {
          display: block !important;
        }
        .ora-imv-cat-block {
          break-inside: auto;
          page-break-inside: auto;
          margin: 0 0 10px !important;
          overflow: visible !important;
          max-width: 100% !important;
          width: 100% !important;
        }
        .ora-imv-tables > .ora-imv-cat-block {
          grid-column: auto !important;
        }
        .ora-imv-result .ora-imv-cat-block .ora-imv-table {
          width: 100% !important;
          max-width: 100% !important;
          table-layout: auto !important;
        }
      }
      .ora-imv-preview-banner {
        margin: 0.65rem 0 0.85rem;
        padding: 0.65rem 0.9rem;
        border: 1px solid #c5d4e8;
        border-right: 4px solid #1a4480;
        background: #f3f7fc;
        color: #1f2a44;
        font-size: 0.92rem;
        line-height: 1.45;
        border-radius: 6px;
      }
      .ora-imv-preview-banner strong { font-variant-numeric: tabular-nums; }
      /* لا نستخدم height:0 بعد الآن — كان يطوي النتائج عندما تصبح الحاويات height:auto */
      html:has(.si-report-page.ora-imv-page),
      body:has(.si-report-page.ora-imv-page) {
        height: auto !important;
        max-height: none !important;
        overflow-x: hidden !important;
        overflow-y: auto !important;
      }
      body:has(.si-report-page.ora-imv-page) .app-shell,
      body:has(.si-report-page.ora-imv-page) .hx-ora-screen,
      body:has(.si-report-page.ora-imv-page) .hx-ora-screen-body,
      body:has(.si-report-page.ora-imv-page) .hx-print-content[data-hx-print-shell] {
        height: auto !important;
        max-height: none !important;
        overflow: visible !important;
        display: block !important;
      }
      body.app-body:has(.si-report-page.ora-imv-page) .main.si-main,
      body.co-ora-body:has(.si-report-page.ora-imv-page) .main.si-main,
      body:has(.si-report-page.ora-imv-page) main.main,
      body.app-body--embed:has(.si-report-page.ora-imv-page) .main.si-main,
      body.app-body--embed:has(.si-report-page.ora-imv-page) .app-embed-main {
        height: auto !important;
        max-height: none !important;
        min-height: 0 !important;
        overflow-x: clip !important;
        overflow-y: auto !important;
        display: block !important;
      }
      .si-report-page.ora-imv-page {
        height: auto !important;
        max-height: none !important;
        min-height: 0 !important;
        overflow: visible !important;
        display: block !important;
      }
      .ora-imv-page .si-hero {
        margin: 0 0 0.35rem !important;
        padding: 0.45rem 0.75rem !important;
      }
      .ora-imv-page .si-hero h1 { font-size: 1.15rem !important; margin: 0 !important; }
      .ora-imv-page .si-sub, .ora-imv-page .si-kicker { display: none !important; }
      /* تحت شريط عنوان الشاشة إن وُجد */
      body:has(.ora-imv-page) .hx-ora-screen-title {
        position: sticky !important;
        top: 0 !important;
        z-index: 35 !important;
      }
      .ora-imv-sticky {
        position: relative !important;
        top: auto !important;
        z-index: 12 !important;
        background: transparent !important;
        box-shadow: none !important;
        border-bottom: 0 !important;
      }
      .ora-imv-sticky--compact {
        box-shadow: 0 1px 5px rgba(15, 23, 42, 0.14);
      }
      .ora-imv-sticky--compact .si-hero {
        margin: 0 !important;
        padding: 0.18rem 0.55rem !important;
        min-height: 0 !important;
      }
      .ora-imv-sticky--compact .si-hero h1 {
        font-size: 0.92rem !important;
        line-height: 1.2 !important;
      }
      .ora-imv-sticky--compact .ora-imv-lead {
        display: none !important;
      }
      .ora-imv-sticky--compact .ora-imv-chrome {
        margin: 0 !important;
        border-radius: 0 !important;
        box-shadow: none !important;
      }
      .ora-imv-sticky--compact .ora-imv-filter {
        padding: 0.22rem 0.5rem 0.28rem !important;
        gap: 0.25rem 0.38rem !important;
        align-items: center !important;
      }
      .ora-imv-sticky--compact .ora-imv-lab {
        display: none !important;
      }
      .ora-imv-sticky--compact .ora-imv-f {
        gap: 0 !important;
      }
      .ora-imv-sticky--compact .ora-imv-f--mode {
        font-size: 0 !important;
        line-height: 0 !important;
      }
      .ora-imv-sticky--compact .ora-imv-f--mode > * {
        font-size: 0.8rem !important;
        line-height: 1.25 !important;
      }
      .ora-imv-sticky--compact .ora-imv-filter .si-field,
      .ora-imv-sticky--compact .ora-imv-filter .ora-multi-btn,
      .ora-imv-sticky--compact .ora-imv-filter select.si-field {
        min-height: 1.85rem !important;
        padding-top: 0.12rem !important;
        padding-bottom: 0.12rem !important;
        font-size: 0.8rem !important;
      }
      .ora-imv-sticky--compact .ora-imv-f--actions .si-btn {
        min-height: 1.85rem !important;
        padding: 0.18rem 0.7rem !important;
        font-size: 0.82rem !important;
      }
      .ora-imv-page .ora-report-sticky-chrome {
        flex: 0 0 auto;
        background: transparent;
        box-shadow: none;
        padding: 0 0 .35rem;
        border-bottom: 0;
      }
      .ora-imv-page .ora-report-sticky-note {
        margin: 0 0 .35rem;
        padding: 0 .15rem;
        font-size: .8rem;
        line-height: 1.35;
        color: #5c6578;
      }
      .ora-imv-page .ora-rep-filter-rail,
      .ora-imv-chrome {
        display: block;
        margin: 0 !important;
        border-radius: 10px;
        padding: .65rem .85rem .7rem;
        background: #fff !important;
        border: 1px solid #cbd5e1;
        box-shadow: 0 1px 2px rgba(15, 23, 42, .04);
      }
      .ora-imv-lead {
        margin: .35rem 0 0;
        padding: 0 .15rem;
        font-size: 0.82rem;
        color: #5c6578;
      }
      .ora-imv-result {
        display: block !important;
        height: auto !important;
        max-height: none !important;
        min-height: 8rem !important;
        overflow: visible !important;
        padding: 0 0.15rem 1.25rem;
      }
      #ora-imv-filter.ora-filter-row {
        display: flex !important;
        flex-wrap: wrap;
        align-items: end;
        gap: .5rem 1rem;
        width: 100% !important;
        max-width: none !important;
        margin: 0 !important;
        padding: 0 !important;
        border: 0 !important;
        background: transparent !important;
        box-shadow: none !important;
        overflow: visible;
      }
      #ora-imv-filter .ora-filter-cluster {
        display: grid;
        gap: .2rem .45rem;
        align-items: end;
        min-width: 0;
      }
      #ora-imv-filter .ora-filter-cluster--who {
        flex: 0 1 auto;
        grid-template-columns: repeat(3, minmax(7.5rem, 10.5rem));
      }
      #ora-imv-filter .ora-filter-cluster--when {
        flex: 0 0 auto;
        margin-inline-start: auto;
        grid-template-columns: minmax(6rem, 8.5rem) minmax(6rem, 8.5rem) minmax(5.5rem, 7.5rem) 6.5rem auto;
      }
      #ora-imv-filter .ora-filter-cluster > label,
      #ora-imv-filter .ora-filter-store {
        display: flex;
        flex-direction: column;
        justify-content: flex-end;
        gap: .12rem;
        min-width: 0;
        font-family: Arial, Helvetica, sans-serif;
        font-size: .8rem !important;
        font-weight: 700 !important;
        color: #5c6578 !important;
        white-space: nowrap;
        line-height: 1.2;
      }
      #ora-imv-filter .ora-filter-actions {
        display: flex;
        align-items: end;
        height: 2.2rem;
      }
      #ora-imv-filter .ora-filter-actions .si-btn {
        min-height: 2.2rem;
        height: 2.2rem;
        padding: 0 .95rem;
        white-space: nowrap;
      }
      #ora-imv-filter .ora-imv-show-all {
        display: inline-flex;
        flex-direction: row;
        align-items: center;
        gap: .4rem;
        margin: .15rem 0 0;
        font-family: Arial, Helvetica, sans-serif;
        font-size: .86rem;
        font-weight: 800;
        color: #1e3a5f;
        white-space: nowrap;
        cursor: pointer;
      }
      #ora-imv-filter .ora-imv-show-all input {
        width: 1rem;
        height: 1rem;
        margin: 0;
        accent-color: #1a4480;
      }
      .ora-imv-show-all-note {
        margin: .35rem 0 .55rem;
        font-weight: 700;
        color: #1e3a5f;
      }
      #ora-imv-filter .si-field,
      #ora-imv-filter .ora-multi-btn {
        width: 100% !important;
        min-width: 0 !important;
        height: 2.2rem;
        min-height: 2.2rem;
        box-sizing: border-box;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        border: 1px solid #cbd5e1 !important;
        background: #fff !important;
        border-radius: 7px !important;
        padding: 0 .55rem !important;
        font-size: 13px !important;
      }
      #ora-imv-filter .ora-filter-store .si-field {
        text-align: center;
        font-weight: 800;
      }
      .ora-multi { position: relative; min-width: 0; }
      .ora-multi-panel[data-ora-imv-panel] {
        position: fixed !important;
        z-index: 100600 !important;
        display: flex !important;
        flex-direction: column;
        gap: .35rem;
        background: #fff !important;
        border: 1px solid #cbd5e1;
        border-radius: 10px;
        box-shadow: 0 12px 32px rgba(15, 23, 42, .18);
        padding: .35rem;
        max-height: min(22rem, 70vh);
        min-width: 18rem;
        opacity: 1 !important;
      }
      .ora-multi-panel[data-ora-imv-panel][hidden] { display: none !important; }
      .ora-multi-panel[data-ora-imv-panel] .ora-multi-actions {
        display: flex; gap: .35rem; flex-wrap: wrap;
      }
      .ora-multi-panel[data-ora-imv-panel] .ora-multi-actions button {
        flex: 1 1 auto;
        border: 1px solid #cbd5e1;
        background: #f8fafc;
        border-radius: 6px;
        padding: .35rem .45rem;
        font-size: 12px;
        font-weight: 700;
        color: #1e3a5f;
        cursor: pointer;
      }
      .ora-multi-panel[data-ora-imv-panel] .ora-multi-q {
        width: 100%;
        box-sizing: border-box;
        background: #fff !important;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: .45rem .6rem;
        font-size: 14px;
        font-weight: 600;
      }
      .ora-multi-panel[data-ora-imv-panel] .ora-multi-list {
        overflow: auto; max-height: 14rem; background: #fff;
      }
      .ora-multi-panel[data-ora-imv-panel] .ora-multi-item {
        display: flex; align-items: center; gap: .6rem;
        padding: .5rem .7rem; cursor: pointer; direction: rtl;
        background: #fff; border-bottom: 1px solid #f1f5f9;
      }
      .ora-multi-panel[data-ora-imv-panel] .ora-multi-item:hover { background: #eef2ff; }
      .ora-multi-panel[data-ora-imv-panel] .ora-multi-name { flex: 1; text-align: right; min-width: 0; }
      .ora-multi-panel[data-ora-imv-panel] .ora-multi-code {
        font-size: 12px; font-weight: 700; color: #64748b;
        background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 999px; padding: .1rem .45rem;
      }
      @media (max-width: 1100px) {
        #ora-imv-filter .ora-filter-cluster--who,
        #ora-imv-filter .ora-filter-cluster--when {
          flex: 1 1 100%;
          margin-inline-start: 0;
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        #ora-imv-filter .ora-filter-actions {
          grid-column: 1 / -1;
        }
        #ora-imv-filter .ora-filter-actions .si-btn { width: 100%; }
      }
      .ora-imv-result .si-table-wrap {
        overflow: auto !important;
        border: 1px solid #94a3b8;
        background: #fff;
      }
      .ora-imv-result .ora-imv-cat-block.si-table-wrap {
        border: 1px solid #64748b;
        background: #fff;
        overflow-x: auto !important;
        overflow-y: visible !important;
        max-width: 100% !important;
        min-width: 0 !important;
      }
      .ora-imv-result .ora-imv-cat-block .ora-imv-table {
        width: 100% !important;
        max-width: 100% !important;
        min-width: 100% !important;
        table-layout: auto !important;
        font-size: 0.72rem !important;
      }
      .ora-imv-mode-detail .ora-imv-result .ora-imv-cat-block .ora-imv-table,
      .ora-imv-mode-detail .ora-imv-cat-block .ora-imv-table {
        width: max-content !important;
        min-width: 100% !important;
      }
      .ora-imv-result .ora-imv-cat-block .ora-imv-table th,
      .ora-imv-result .ora-imv-cat-block .ora-imv-table td {
        font-size: 0.62rem !important;
        padding: 0.18rem 0.22rem !important;
        white-space: nowrap !important;
        overflow-wrap: normal !important;
        word-break: keep-all !important;
        line-height: 1.25 !important;
      }
      .ora-imv-result .ora-imv-cat-block .ora-imv-table td.ora-imv-name,
      .ora-imv-result .ora-imv-cat-block .ora-imv-table th[data-sort="name"] {
        white-space: normal !important;
        min-width: 5.5rem;
        max-width: 9rem;
        font-size: 0.62rem !important;
      }
      .ora-imv-result .ora-imv-cat-block .ora-imv-table td.ora-imv-bc,
      .ora-imv-result .ora-imv-cat-block .ora-imv-table th[data-sort="barcode"] {
        white-space: nowrap !important;
        font-variant-numeric: tabular-nums;
        font-size: 0.58rem !important;
        letter-spacing: -0.02em;
      }
      .ora-imv-result .ora-imv-cat-block .ora-imv-table thead tr.ora-imv-cat-banner th {
        font-size: 0.72rem !important;
        padding: 0.28rem 0.35rem !important;
      }
      .ora-imv-result .ora-imv-cat-block .ora-imv-table thead tr:not(.ora-imv-cat-banner) th {
        font-size: 0.58rem !important;
        padding: 0.16rem 0.18rem !important;
        line-height: 1.2 !important;
      }
      /* منع التصاق/تراكب العناوين اللاصقة بين جدولين متجاورين */
      .ora-imv-page .ora-imv-tables .ora-imv-table thead th {
        position: static !important;
        top: auto !important;
        transform: none !important;
        box-shadow: none !important;
      }
      .ora-imv-table {
        width: 100%;
        /* separate ضروري حتى لا تتسرّب صفوف tbody خلف sticky thead */
        border-collapse: separate;
        border-spacing: 0;
        table-layout: auto;
        background: #fff;
      }
      .ora-imv-table th,
      .ora-imv-table td {
        font-size: 0.68rem;
        border: 1px solid #94a3b8;
        border-top-width: 0;
        border-inline-start-width: 0;
        padding: 0.22rem 0.28rem;
        vertical-align: middle;
        background: #fff;
      }
      .ora-imv-table td.ora-imv-bc,
      .ora-imv-table th[data-sort="barcode"] {
        white-space: nowrap !important;
        word-break: keep-all !important;
        overflow-wrap: normal !important;
        font-variant-numeric: tabular-nums;
      }
      .ora-imv-table td.ora-imv-name {
        white-space: normal;
      }
      .ora-imv-table tr > *:first-child { border-inline-start-width: 1px; }
      .ora-imv-table thead tr:first-child > * { border-top-width: 1px; }
      .ora-imv-table thead tr:not(.ora-imv-cat-banner) th {
        background: #e8eef5 !important;
        color: #0f172a;
        font-weight: 800;
        text-align: center;
        white-space: nowrap;
      }
      .ora-imv-table thead th.js-sort-th {
        cursor: pointer;
        user-select: none;
      }
      .ora-imv-table thead th.js-sort-th:hover {
        background: #d5deed !important;
      }
      .ora-imv-table thead th.js-sort-th.is-sort-asc::after {
        content: ' ▲';
        font-size: .7em;
        opacity: .8;
      }
      .ora-imv-table thead th.js-sort-th.is-sort-desc::after {
        content: ' ▼';
        font-size: .7em;
        opacity: .8;
      }
      .ora-imv-table tbody td {
        text-align: right;
      }
      .ora-imv-table tbody td.si-num,
      .ora-imv-table tfoot th.si-num {
        text-align: left;
        font-variant-numeric: tabular-nums;
        direction: ltr;
      }
      .ora-imv-table tbody tr:nth-child(even) td {
        background: #f8fafc;
      }
      .ora-imv-table tfoot tr.si-total th {
        background: #eef2f7;
        font-weight: 800;
        border: 1px solid #64748b;
      }
      .ora-imv-table thead tr.ora-imv-cat-banner th {
        background: #1e3a5f;
        color: #fff;
        text-align: center;
        font-size: 0.78rem;
        font-weight: 800;
        letter-spacing: 0.01em;
        padding: 0.35rem 0.45rem;
        border: 1px solid #1e3a5f;
      }
      /* يغطي قواعد sales-2027 (rgba + backdrop-filter) وora-global (gradient + top موحّد) */
      body.co-ora-body .ora-imv-page .ora-imv-table thead,
      .ora-imv-page .ora-imv-table thead {
        position: relative;
        z-index: 20;
      }
      body.co-ora-body .ora-imv-page .ora-imv-table tbody,
      .ora-imv-page .ora-imv-table tbody {
        position: relative;
        z-index: 1;
      }
      body.co-ora-body .si-report-page.ora-imv-page .ora-imv-table thead th,
      body.co-ora-body .report-sales-page.ora-imv-page .ora-imv-table thead th,
      .ora-imv-page .ora-imv-table thead th {
        position: sticky !important;
        opacity: 1 !important;
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
        background-image: none !important;
        background-clip: border-box !important;
        -webkit-background-clip: border-box !important;
        transform: translateZ(0);
        isolation: isolate;
      }
      body.co-ora-body .ora-imv-page .ora-imv-table thead tr.ora-imv-cat-banner th,
      .ora-imv-page .ora-imv-table thead tr.ora-imv-cat-banner th {
        top: calc(var(--ora-imv-title-h, 0px) + var(--ora-imv-chrome-h, 7.5rem)) !important;
        z-index: 22 !important;
        color: #fff !important;
        background: #1e3a5f !important;
        background-color: #1e3a5f !important;
        background-image: none !important;
        box-shadow: 0 1px 0 #1e3a5f !important;
      }
      body.co-ora-body .ora-imv-page .ora-imv-table thead tr:not(.ora-imv-cat-banner) th,
      .ora-imv-page .ora-imv-table thead tr:not(.ora-imv-cat-banner) th {
        top: calc(var(--ora-imv-title-h, 0px) + var(--ora-imv-chrome-h, 7.5rem) + var(--ora-imv-banner-h, 2.55rem)) !important;
        z-index: 21 !important;
        color: #0f172a !important;
        background: #d8e0ea !important;
        background-color: #d8e0ea !important;
        background-image: none !important;
        box-shadow: inset 0 0 0 999px #d8e0ea, 0 1px 0 #94a3b8 !important;
      }
      @media print {
        body:has(.si-report-page.ora-imv-page) .main.si-main,
        body:has(.si-report-page.ora-imv-page) main.main,
        .si-report-page.ora-imv-page,
        .ora-imv-result {
          overflow: visible !important;
          height: auto !important;
          max-height: none !important;
          min-height: 0 !important;
        }
        .ora-imv-result .ora-imv-table thead th { position: static !important; }
        @page { size: A4 landscape; margin: 5mm 5mm 7mm 5mm; }
        .ora-imv-table { font-size: 0.72rem !important; width: 100% !important; page-break-after: avoid; }
        .ora-imv-table th, .ora-imv-table td { padding: 0.22rem 0.28rem !important; }
        .ora-imv-table tfoot tr.si-total { page-break-after: avoid !important; break-after: avoid-page !important; }
        .si-print-area .si-table-wrap { border-color: #000; overflow: visible; page-break-after: avoid !important; }
        .ora-imv-table th,
        .ora-imv-table td {
          border: 1px solid #000 !important;
          background: #fff !important;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .ora-imv-table thead tr:not(.ora-imv-cat-banner) th,
        .ora-imv-table tfoot tr.si-total th {
          background: #e8eef5 !important;
        }
        .ora-imv-table thead tr.ora-imv-cat-banner th {
          background: #1e3a5f !important;
          color: #fff !important;
        }
      }
      /* أزرار القفز في هامش يسار الشاشة — لا تغطي أعمدة الجدول */
      .ora-imv-page.has-scroll-fab .ora-imv-result,
      .ora-imv-page.has-scroll-fab .si-print-area.ora-imv-result {
        padding-left: 52px !important;
        box-sizing: border-box;
      }
      .hx-scroll-fab-btn {
        position: fixed;
        z-index: 1200;
        left: 8px;
        width: 34px;
        height: 34px;
        border: 1px solid #cbd5e1;
        border-radius: 999px;
        background: #1a4480;
        color: #fff;
        box-shadow: 0 2px 8px rgba(15, 23, 42, 0.16);
        cursor: pointer;
        font-size: 0.9rem;
        line-height: 1;
        display: none;
        align-items: center;
        justify-content: center;
      }
      .hx-scroll-fab-btn.is-visible { display: inline-flex; }
      /* أعلى الشاشة الظاهرة دائماً (تحت شريط العنوان فقط إن وُجد) */
      .hx-scroll-fab-btn--top {
        top: calc(var(--ora-imv-fab-top, 10px));
      }
      .hx-scroll-fab-btn--bottom { bottom: 16px; }
      .hx-scroll-fab-btn:hover { background: #16386b; }
      .hx-scroll-fab-btn:disabled {
        opacity: 0.28;
        cursor: default;
        background: #64748b;
      }
      @media (max-width: 900px) {
        .ora-imv-page.has-scroll-fab .ora-imv-result,
        .ora-imv-page.has-scroll-fab .si-print-area.ora-imv-result {
          padding-left: 46px !important;
        }
        .hx-scroll-fab-btn { left: 6px; width: 32px; height: 32px; }
      }
      @media print {
        .hx-scroll-fab-btn { display: none !important; }
        .ora-imv-page.has-scroll-fab .ora-imv-result,
        .ora-imv-page.has-scroll-fab .si-print-area.ora-imv-result {
          padding-left: 0 !important;
        }
      }
    </style>
    <button type="button" class="hx-scroll-fab-btn hx-scroll-fab-btn--top no-print" id="ora-imv-scroll-top" title="إلى أعلى الصفحة" aria-label="إلى أعلى الصفحة" hidden>▲</button>
    <button type="button" class="hx-scroll-fab-btn hx-scroll-fab-btn--bottom no-print" id="ora-imv-scroll-bottom" title="إلى أسفل الصفحة" aria-label="إلى أسفل الصفحة" hidden>▼</button>
    <script>
    (function () {
      var stickyEl = null;
      var compactOn = false;
      var COMPACT_AT = 40;
      var EXPAND_AT = 10;
      function syncBannerH() {
        var page = document.querySelector('.ora-imv-page');
        var chrome = stickyEl || document.querySelector('.ora-imv-sticky');
        var banner = document.querySelector('.ora-imv-result .ora-imv-table thead tr.ora-imv-cat-banner th');
        var root = document.querySelector('.ora-imv-result');
        var title = document.querySelector('.hx-ora-screen-title');
        var scope = document.querySelector('.hx-ora-screen-body') || document.body;
        if (page) page.style.setProperty('--ora-report-sticky-h', '0px');
        var titleH = 0;
        if (title) {
          titleH = Math.ceil(title.getBoundingClientRect().height);
          scope.style.setProperty('--ora-imv-title-h', titleH + 'px');
          if (page) page.style.setProperty('--ora-imv-title-h', titleH + 'px');
          if (root) root.style.setProperty('--ora-imv-title-h', titleH + 'px');
        }
        if (chrome) {
          var ch = Math.ceil(chrome.getBoundingClientRect().height);
          if (ch > 0) {
            if (page) page.style.setProperty('--ora-imv-chrome-h', ch + 'px');
            if (root) root.style.setProperty('--ora-imv-chrome-h', ch + 'px');
            scope.style.setProperty('--ora-imv-chrome-h', ch + 'px');
          }
        }
        if (banner && root) {
          var h = Math.ceil(banner.getBoundingClientRect().height);
          if (h > 0) root.style.setProperty('--ora-imv-banner-h', h + 'px');
        }
      }
      function scrollY() {
        var y = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
        var nodes = document.querySelectorAll('.hx-ora-screen-body, .main.si-main, .app-embed-main, .hx-ora-screen');
        for (var i = 0; i < nodes.length; i++) {
          var st = nodes[i].scrollTop || 0;
          if (st > y) y = st;
        }
        return y;
      }
      function applyCompact() {
        if (!stickyEl) stickyEl = document.querySelector('.ora-imv-sticky');
        if (!stickyEl) return;
        var y = scrollY();
        var next = compactOn ? y > EXPAND_AT : y > COMPACT_AT;
        if (next === compactOn) {
          syncBannerH();
          return;
        }
        compactOn = next;
        stickyEl.classList.toggle('ora-imv-sticky--compact', compactOn);
        requestAnimationFrame(function () {
          syncBannerH();
          setTimeout(syncBannerH, 180);
        });
      }
      syncBannerH();
      window.addEventListener('resize', function () { syncBannerH(); applyCompact(); });
      window.addEventListener('scroll', applyCompact, { passive: true });
      ['.hx-ora-screen-body', '.main.si-main', '.app-embed-main', '.hx-ora-screen'].forEach(function (sel) {
        var el = document.querySelector(sel);
        if (el) el.addEventListener('scroll', applyCompact, { passive: true });
      });
      try {
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { syncBannerH(); applyCompact(); });
      } catch (e) {}
      setTimeout(function () { syncBannerH(); applyCompact(); }, 50);
      setTimeout(function () { syncBannerH(); applyCompact(); }, 300);
    })();
    </script>
    <script type="application/json" id="ora-imv-categories-json">${categoriesJson}</script>
    <script type="application/json" id="ora-imv-items-json">${itemsJson}</script>
    <script type="application/json" id="ora-imv-years-json">${yearsJson}</script>
    <script type="application/json" id="ora-imv-months-json">${monthsJson}</script>
    <script type="application/json" id="ora-imv-days-json">${daysJson}</script>
    <script type="application/json" id="ora-imv-reps-json">${repsJson}</script>
    <script type="application/json" id="ora-imv-filter-selected">${selectedJson}</script>
    <script>
    function initOraMulti(root, items, selected) {
      if (!root) return null;
      var btn = root.querySelector('[data-ora-multi-btn]');
      var panel = root.querySelector('[data-ora-multi-panel]');
      var q = root.querySelector('[data-ora-multi-q]');
      var list = root.querySelector('[data-ora-multi-list]');
      var name = root.getAttribute('data-ora-name');
      var emptyLabel = root.getAttribute('data-ora-empty') || 'الكل';
      var allItems = Array.isArray(items) ? items.slice() : [];
      var visible = allItems.slice();
      var sel = {};
      (selected || []).forEach(function (id) { sel[String(id)] = true; });
      function selectedIds() { return Object.keys(sel).filter(function (k) { return sel[k]; }); }
      function labelOf() {
        var ids = selectedIds();
        if (!ids.length) return emptyLabel;
        var showLabels = root.getAttribute('data-ora-labels') === '1';
        var maxLabels = showLabels ? 6 : 1;
        if (ids.length <= maxLabels) {
          return ids.map(function (id) {
            var one = allItems.find(function (it) { return String(it.id) === String(id); });
            return one ? one.label : id;
          }).join('، ');
        }
        return ids.length + ' محدد';
      }
      function syncHidden() {
        root.querySelectorAll('input[data-ora-hidden]').forEach(function (n) { n.remove(); });
        selectedIds().forEach(function (id) {
          var input = document.createElement('input');
          input.type = 'hidden';
          input.name = name;
          input.value = id;
          input.setAttribute('data-ora-hidden', '1');
          root.appendChild(input);
        });
        btn.textContent = labelOf();
        try {
          root.dispatchEvent(new CustomEvent('ora-multi-change', { bubbles: true }));
        } catch (eS) {}
      }
      function render() {
        var needle = String(q.value || '').trim().toLowerCase();
        list.innerHTML = '';
        visible.forEach(function (it) {
          var hay = (String(it.label || '') + ' ' + String(it.code || '')).toLowerCase();
          if (needle && hay.indexOf(needle) < 0) return;
          var row = document.createElement('div');
          row.className = 'ora-multi-item';
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = !!sel[String(it.id)];
          cb.addEventListener('change', function () {
            if (cb.checked) sel[String(it.id)] = true;
            else delete sel[String(it.id)];
            syncHidden();
          });
          var span = document.createElement('span');
          span.className = 'ora-multi-name';
          span.textContent = it.label || it.id;
          row.appendChild(cb);
          row.appendChild(span);
          if (it.code) {
            var codeEl = document.createElement('span');
            codeEl.className = 'ora-multi-code';
            codeEl.textContent = it.code;
            row.appendChild(codeEl);
          }
          row.addEventListener('click', function (ev) {
            if (ev.target === cb) return;
            cb.checked = !cb.checked;
            cb.dispatchEvent(new Event('change'));
          });
          list.appendChild(row);
        });
      }
      function place() {
        var rect = btn.getBoundingClientRect();
        if (panel.parentElement !== document.body) document.body.appendChild(panel);
        var width = Math.max(rect.width, 300);
        var maxW = Math.min(360, Math.max(240, window.innerWidth - 16));
        if (width > maxW) width = maxW;
        var left = rect.right - width;
        if (left < 8) left = 8;
        if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - width);
        var top = rect.bottom + 4;
        var maxH = Math.min(360, Math.max(180, window.innerHeight - top - 12));
        if (top + 160 > window.innerHeight && rect.top > 180) {
          top = Math.max(8, rect.top - maxH - 4);
        }
        panel.style.position = 'fixed';
        panel.style.top = Math.round(top) + 'px';
        panel.style.left = Math.round(left) + 'px';
        panel.style.width = Math.round(width) + 'px';
        panel.style.maxHeight = Math.round(maxH) + 'px';
        panel.style.zIndex = '100600';
      }
      function setVisible(next) {
        visible = Array.isArray(next) ? next.slice() : [];
        var allowed = {};
        visible.forEach(function (it) { allowed[String(it.id)] = true; });
        Object.keys(sel).forEach(function (id) {
          if (allowed[id]) return;
          // أسقط التحديد فقط إذا لم يعد ضمن القائمة المسموحة للفئة
          delete sel[id];
        });
        syncHidden();
        if (!panel.hidden) render();
      }
      root.querySelectorAll('[data-ora-all]').forEach(function (b) {
        b.addEventListener('click', function (ev) {
          ev.preventDefault();
          sel = {};
          visible.forEach(function (it) { sel[String(it.id)] = true; });
          syncHidden();
          render();
        });
      });
      root.querySelectorAll('[data-ora-none]').forEach(function (b) {
        b.addEventListener('click', function (ev) {
          ev.preventDefault();
          sel = {};
          syncHidden();
          render();
        });
      });
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        var open = panel.hidden;
        document.querySelectorAll('[data-ora-multi-panel]').forEach(function (p) { p.hidden = true; });
        panel.hidden = !open;
        if (!panel.hidden) {
          place();
          render();
          try { q.focus(); } catch (eF) {}
        }
      });
      q.addEventListener('input', render);
      panel.addEventListener('click', function (ev) { ev.stopPropagation(); });
      panel.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
      document.addEventListener('mousedown', function (ev) {
        if (panel.hidden) return;
        var t = ev.target;
        if (btn.contains(t) || panel.contains(t) || root.contains(t)) return;
        panel.hidden = true;
      });
      syncHidden();
      function setSelectedIds(ids) {
        sel = {};
        (ids || []).forEach(function (id) {
          if (id != null && String(id) !== '') sel[String(id)] = true;
        });
        syncHidden();
        if (!panel.hidden) render();
      }
      var api = {
        setVisible: setVisible,
        selectedIds: function () { return selectedIds(); },
        setSelectedIds: setSelectedIds,
        allItems: function () { return allItems; },
        visibleItems: function () { return visible.slice(); }
      };
      try { root.__oraApi = api; } catch (eApi) {}
      return api;
    }
    function oraImvBoot() {
      var selected = { categories: [], items: [], years: [], months: [], days: [], reps: [] };
      try {
        selected = JSON.parse(document.getElementById('ora-imv-filter-selected').textContent || '{}');
      } catch (e0) {}
      var catItems = [];
      var itemItems = [];
      var yearItems = [];
      var monthItems = [];
      var dayItems = [];
      var repItems = [];
      try { catItems = JSON.parse(document.getElementById('ora-imv-categories-json').textContent || '[]'); } catch (e1) {}
      try { itemItems = JSON.parse(document.getElementById('ora-imv-items-json').textContent || '[]'); } catch (e2) {}
      try { yearItems = JSON.parse(document.getElementById('ora-imv-years-json').textContent || '[]'); } catch (eY) {}
      try { monthItems = JSON.parse(document.getElementById('ora-imv-months-json').textContent || '[]'); } catch (eM) {}
      try { dayItems = JSON.parse(document.getElementById('ora-imv-days-json').textContent || '[]'); } catch (eD) {}
      try { repItems = JSON.parse(document.getElementById('ora-imv-reps-json').textContent || '[]'); } catch (eR) {}
      var itemMulti = initOraMulti(
        document.getElementById('ora-imv-item-multi'),
        itemItems,
        selected.items || []
      );
      var catMulti = initOraMulti(document.getElementById('ora-imv-cat-multi'), catItems, selected.categories || []);
      initOraMulti(document.getElementById('ora-imv-year-multi'), yearItems, selected.years || []);
      initOraMulti(document.getElementById('ora-imv-month-multi'), monthItems, selected.months || []);
      initOraMulti(document.getElementById('ora-imv-day-multi'), dayItems, selected.days || []);
      initOraMulti(document.getElementById('ora-imv-rep-multi'), repItems, selected.reps || []);
      function applyCatFilter() {
        if (!itemMulti) return;
        var root = document.getElementById('ora-imv-cat-multi');
        var ids = [];
        if (root) {
          root.querySelectorAll('input[data-ora-hidden][name="category_id"]').forEach(function (inp) {
            var v = String(inp.value || '').trim();
            if (v) ids.push(v);
          });
        }
        if (!ids.length) {
          itemMulti.setVisible(itemItems);
          return;
        }
        var allowId = {};
        var allowName = {};
        ids.forEach(function (id) {
          var sid = String(id);
          allowId[sid] = true;
          allowId[String(Number(id) || id)] = true;
          if (sid.indexOf('xl:') === 0) {
            var xn = sid.slice(3).trim().toLowerCase();
            if (xn) allowName[xn] = true;
          }
        });
        catItems.forEach(function (c) {
          if (!allowId[String(c.id)] && !allowId[String(Number(c.id) || c.id)]) return;
          var nm = String(c.label || '').trim().toLowerCase();
          if (nm) allowName[nm] = true;
        });
        var next = itemItems.filter(function (it) {
          if (allowId[String(it.category_id)] || allowId[String(Number(it.category_id) || 0)]) return true;
          var nm = String(it.category_name || '').trim().toLowerCase();
          return !!(nm && allowName[nm]);
        });
        itemMulti.setVisible(next);
      }
      var catRoot = document.getElementById('ora-imv-cat-multi');
      if (catRoot) catRoot.addEventListener('ora-multi-change', applyCatFilter);
      applyCatFilter();
      // إن كانت لوحة المادة مفتوحة بعد تغيير الفئة أعد الرسم فوراً
      if (catMulti && itemMulti) {
        /* catMulti kept for future hooks */
      }
      function openOraImvExcelBlob(blob, suggestedName, opts) {
        opts = opts || {};
        if (typeof opts === 'boolean') opts = { forceSave: opts };
        if (typeof window.hypexOpenExcelBlob === 'function') {
          window.hypexOpenExcelBlob(blob, suggestedName, {
            forceSave: !!opts.forceSave,
            skipServerOpen: opts.skipServerOpen !== false
          });
          return;
        }
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = suggestedName || 'كشف-حركات-مادة.xls';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
      }



      function exportOraImvExcel(ev) {
        if (window.__oraImvExcelBusy) return;
        var wrapRoot =
          document.getElementById('ora-imv-full-tables') ||
          document.getElementById('ora-imv-result-tables') ||
          document.getElementById('ora-imv-screen-tables') ||
          document.querySelector('.ora-imv-result .ora-imv-tables') ||
          document.querySelector('.ora-imv-result');
        if (!wrapRoot) {
          window.alert('لا توجد بيانات للتصدير. اعرض التقرير أولاً.');
          return;
        }
        var sections = [];
        Array.prototype.forEach.call(wrapRoot.children || [], function (el) {
          if (!el || !el.classList) return;
          if (el.classList.contains('ora-imv-rep-head')) {
            var rt = String(el.textContent || '').replace(/\\s+/g, ' ').trim();
            if (rt) sections.push({ type: 'rep', text: rt });
            return;
          }
          if (el.classList.contains('ora-imv-cat-block') || el.classList.contains('si-table-wrap')) {
            var tb = el.querySelector ? el.querySelector('table.ora-imv-table, table') : null;
            if (tb) sections.push({ type: 'table', el: tb, rep: '' });
            return;
          }
        });
        if (!sections.length) {
          Array.prototype.forEach.call(wrapRoot.querySelectorAll('.ora-imv-rep-head, table.ora-imv-table'), function (el) {
            if (!el) return;
            if (el.classList && el.classList.contains('ora-imv-rep-head')) {
              var r2 = String(el.textContent || '').replace(/\\s+/g, ' ').trim();
              if (r2) sections.push({ type: 'rep', text: r2 });
              return;
            }
            if (el.tagName === 'TABLE') sections.push({ type: 'table', el: el, rep: '' });
          });
        }
        if (!sections.length) {
          window.alert('لا توجد بيانات للتصدير. اعرض التقرير أولاً.');
          return;
        }
        var curRep = '';
        sections.forEach(function (s) {
          if (s.type === 'rep') curRep = s.text;
          else if (s.type === 'table') s.rep = curRep;
        });
        var anyRep = sections.some(function (s) { return s.type === 'table' && s.rep; });
        if (!anyRep) {
          var fallbackRep = '';
          var headEl = document.querySelector('.ora-imv-rep-head');
          if (headEl) fallbackRep = String(headEl.textContent || '').replace(/\\s+/g, ' ').trim();
          if (!fallbackRep) {
            var lead = document.querySelector('.ora-imv-lead');
            var lm = lead ? String(lead.textContent || '').match(/مندوب:\\s*([^·]+)/) : null;
            if (lm && lm[1]) fallbackRep = String(lm[1]).replace(/\\s+/g, ' ').trim();
          }
          if (!fallbackRep) {
            var btn = document.querySelector('#ora-imv-rep-multi [data-ora-multi-btn]');
            var bt = btn ? String(btn.textContent || '').replace(/\\s+/g, ' ').trim() : '';
            if (bt && bt !== 'كل المناديب') fallbackRep = bt;
          }
          if (fallbackRep) {
            sections.forEach(function (s) {
              if (s.type === 'table') s.rep = fallbackRep;
            });
          }
        }
        var tableCount = 0;
        sections.forEach(function (s) { if (s.type === 'table') tableCount += 1; });
        var estSec = Math.max(3, Math.min(90, Math.ceil(tableCount * 0.35) + 2));

        function ensureBusyUi() {
          var ov = document.getElementById('ora-imv-excel-busy');
          if (ov) return ov;
          ov = document.createElement('div');
          ov.id = 'ora-imv-excel-busy';
          ov.setAttribute('role', 'status');
          ov.innerHTML =
            '<div class="ora-imv-excel-busy-card">' +
            '<div class="ora-imv-excel-busy-title">جاري التحويل إلى Excel</div>' +
            '<div class="ora-imv-excel-busy-count" id="ora-imv-excel-count">—</div>' +
            '<div class="ora-imv-excel-busy-bar"><span id="ora-imv-excel-bar"></span></div>' +
            '<div class="ora-imv-excel-busy-sub" id="ora-imv-excel-sub">تحضير…</div>' +
            '</div>';
          document.body.appendChild(ov);
          if (!document.getElementById('ora-imv-excel-busy-css')) {
            var st = document.createElement('style');
            st.id = 'ora-imv-excel-busy-css';
            st.textContent =
              '#ora-imv-excel-busy{position:fixed;inset:0;z-index:200000;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;}' +
              '.ora-imv-excel-busy-card{background:#fff;border:1px solid #94a3b8;border-radius:10px;padding:1.1rem 1.35rem;min-width:16rem;max-width:22rem;box-shadow:0 12px 40px rgba(15,23,42,.25);text-align:center;font-family:Arial,Helvetica,sans-serif;}' +
              '.ora-imv-excel-busy-title{font-weight:800;color:#0f172a;font-size:1rem;margin-bottom:.35rem;}' +
              '.ora-imv-excel-busy-count{font-size:2rem;font-weight:800;color:#1a4480;font-variant-numeric:tabular-nums;line-height:1.2;margin:.2rem 0 .55rem;}' +
              '.ora-imv-excel-busy-bar{height:8px;background:#e2e8f0;border-radius:999px;overflow:hidden;}' +
              '.ora-imv-excel-busy-bar>span{display:block;height:100%;width:0%;background:#1a4480;transition:width .2s linear;}' +
              '.ora-imv-excel-busy-sub{margin-top:.55rem;font-size:.82rem;color:#475569;}';
            document.head.appendChild(st);
          }
          return ov;
        }
        function setBusy(progress01, leftSec, sub) {
          var ov = ensureBusyUi();
          ov.style.display = 'flex';
          var c = document.getElementById('ora-imv-excel-count');
          var b = document.getElementById('ora-imv-excel-bar');
          var s = document.getElementById('ora-imv-excel-sub');
          if (c) c.textContent = String(Math.max(0, leftSec));
          if (b) b.style.width = Math.max(0, Math.min(100, Math.round(progress01 * 100))) + '%';
          if (s) s.textContent = sub || '';
        }
        function hideBusy() {
          window.__oraImvExcelBusy = 0;
          var ov = document.getElementById('ora-imv-excel-busy');
          if (ov) ov.style.display = 'none';
          if (window.__oraImvExcelTick) {
            clearInterval(window.__oraImvExcelTick);
            window.__oraImvExcelTick = 0;
          }
        }

        window.__oraImvExcelBusy = 1;
        var left = estSec;
        setBusy(0.02, left, 'جداول: 0 / ' + tableCount);
        window.__oraImvExcelTick = setInterval(function () {
          if (left > 0) left -= 1;
          var c = document.getElementById('ora-imv-excel-count');
          if (c) c.textContent = String(left);
        }, 1000);

        var forceSave = !!(ev && ev.shiftKey);
        setTimeout(function () {
          try {
            function xmlEsc(s) {
              return String(s == null ? '' : s)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
            }
            function normText(raw) {
              var t = String(raw == null ? '' : raw).replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
              if (t === '—' || t === '-' || t === '–' || t === '−') return '';
              return t;
            }
            function isNumText(text, preferNum) {
              if (!text) return false;
              if (preferNum) return /^[+\\-]?[\\d,.]+$/.test(text);
              return /^[+\\-]?[\\d,.]+$/.test(text);
            }
            function tableMatrixLite(table) {
              var rows = [];
              var trs = table.rows || [];
              var ti;
              for (ti = 0; ti < trs.length; ti += 1) {
                var tr = trs[ti];
                if (tr.hidden) continue;
                var cells = tr.cells || [];
                if (!cells.length) continue;
                var outCells = [];
                var colCount = 0;
                var cj;
                for (cj = 0; cj < cells.length; cj += 1) {
                  var c = cells[cj];
                  var span = Number(c.colSpan || 1) || 1;
                  colCount += span;
                  var text = normText(c.textContent);
                  var preferNum = !!(c.classList && (c.classList.contains('si-num') || c.getAttribute('dir') === 'ltr'));
                  outCells.push({
                    text: text,
                    span: span,
                    isNum: isNumText(text, preferNum),
                    isTh: c.tagName === 'TH'
                  });
                }
                var inThead = !!(tr.parentElement && tr.parentElement.tagName === 'THEAD');
                var inTfoot = !!(tr.parentElement && tr.parentElement.tagName === 'TFOOT');
                rows.push({
                  cells: outCells,
                  colCount: colCount,
                  isBanner: !!(tr.classList && tr.classList.contains('ora-imv-cat-banner')),
                  isHead: inThead || (outCells[0] && outCells[0].isTh),
                  isFoot: inTfoot || !!(tr.classList && tr.classList.contains('si-total'))
                });
              }
              return rows;
            }
            function emitCell(cell, style, colPos) {
              var merge = cell.span > 1 ? ' ss:MergeAcross="' + (cell.span - 1) + '"' : '';
              var idx = ' ss:Index="' + colPos + '"';
              if (!cell.text) return '<Cell ss:StyleID="' + style + '"' + idx + merge + '/>';
              if (style !== 'sHead' && style !== 'sBanner' && style !== 'sRep' && cell.isNum) {
                var cleaned = String(cell.text).replace(/,/g, '');
                if (cleaned.charAt(0) === '+') cleaned = cleaned.slice(1);
                var n = Number(cleaned);
                if (isFinite(n)) {
                  return '<Cell ss:StyleID="' + style + '"' + idx + merge + '><Data ss:Type="Number">' + n + '</Data></Cell>';
                }
              }
              return '<Cell ss:StyleID="' + style + '"' + idx + merge + '><Data ss:Type="String">' + xmlEsc(cell.text) + '</Data></Cell>';
            }
            function emitRepRow(text, spanCols) {
              var merge = spanCols > 1 ? ' ss:MergeAcross="' + (spanCols - 1) + '"' : '';
              return '<Row><Cell ss:StyleID="sRep" ss:Index="1"' + merge + '><Data ss:Type="String">' + xmlEsc(text) + '</Data></Cell></Row>';
            }
            function emitMatrixPair(leftMat, leftW, rightMat, gapCols) {
              var out = [];
              var maxRows = Math.max(leftMat ? leftMat.length : 0, rightMat ? rightMat.length : 0);
              var ri;
              for (ri = 0; ri < maxRows; ri += 1) {
                var parts = ['<Row>'];
                var colPos = 1;
                function pushRow(row) {
                  if (!row) return;
                  var k;
                  for (k = 0; k < row.cells.length; k += 1) {
                    var cell = row.cells[k];
                    var style = row.isBanner
                      ? 'sBanner'
                      : (row.isHead ? 'sHead' : (row.isFoot ? 'sFoot' : (cell.isNum ? 'sNum' : 'sText')));
                    parts.push(emitCell(cell, style, colPos));
                    colPos += cell.span;
                  }
                }
                pushRow(leftMat && leftMat[ri]);
                if (rightMat) {
                  colPos = 1 + leftW + gapCols;
                  pushRow(rightMat[ri]);
                }
                parts.push('</Row>');
                out.push(parts.join(''));
              }
              return out;
            }

            var SIDE_BY_SIDE = 1;
            var GAP_COLS = 3;
            var rowsXml = [];
            var maxCols = 9;
            var i = 0;
            var lastRepEmitted = '';
            var doneTables = 0;
            var pairInRep = 0;

            function nextTables(n) {
              var out = [];
              while (i < sections.length && out.length < n) {
                if (sections[i].type === 'rep') {
                  if (out.length) break;
                  i += 1;
                  continue;
                }
                if (sections[i].type === 'table') {
                  if (out.length && sections[i].rep && out[0].rep && sections[i].rep !== out[0].rep) break;
                  out.push(sections[i]);
                }
                i += 1;
              }
              return out;
            }

            function processMore() {
              var pair = nextTables(SIDE_BY_SIDE);
              if (!pair.length) {
                finish();
                return;
              }
              var batchRep = pair[0].rep || '';
              var mats = pair.map(function (s) { return tableMatrixLite(s.el); });
              var widths = mats.map(function (m) {
                var w = 1;
                var r;
                for (r = 0; r < m.length; r += 1) if (m[r].colCount > w) w = m[r].colCount;
                return w;
              });
              var leftW = widths[0] || 1;
              var rightW = mats[1] ? (widths[1] || 1) : 0;
              var pairCols = rightW ? leftW + GAP_COLS + rightW : leftW;
              if (pairCols > maxCols) maxCols = pairCols;
              if (batchRep && batchRep !== lastRepEmitted) {
                rowsXml.push(emitRepRow(batchRep, Math.max(pairCols, 9)));
                lastRepEmitted = batchRep;
                pairInRep = 0;
              } else if (rowsXml.length && pairInRep > 0) {
                rowsXml.push('<Row/>');
              } else if (rowsXml.length && !batchRep) {
                rowsXml.push('<Row/>');
              }
              Array.prototype.push.apply(
                rowsXml,
                emitMatrixPair(mats[0], leftW, mats[1] || null, GAP_COLS)
              );
              pairInRep += 1;
              doneTables += pair.length;
              setBusy(
                Math.min(0.95, doneTables / Math.max(1, tableCount)),
                left,
                'جداول: ' + doneTables + ' / ' + tableCount
              );
              if (i < sections.length) {
                setTimeout(processMore, 0);
                return;
              }
              finish();
            }

            function finish() {
              try {
                var colXml = [];
                var ci;
                for (ci = 0; ci < maxCols; ci += 1) {
                  colXml.push('<Column ss:AutoFitWidth="1" ss:Width="70"/>');
                }
                var nl = '\\n';
                var border =
                  '<Borders>' +
                  '<Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#64748B"/>' +
                  '<Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#64748B"/>' +
                  '<Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#64748B"/>' +
                  '<Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#64748B"/>' +
                  '</Borders>';
                var xml =
                  '<?xml version="1.0"?>' + nl +
                  '<?mso-application progid="Excel.Sheet"?>' + nl +
                  '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"' + nl +
                  ' xmlns:o="urn:schemas-microsoft-com:office:office"' + nl +
                  ' xmlns:x="urn:schemas-microsoft-com:office:excel"' + nl +
                  ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"' + nl +
                  ' xmlns:html="http://www.w3.org/TR/REC-html40">' + nl +
                  '<Styles>' + nl +
                  '<Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="10"/></Style>' + nl +
                  '<Style ss:ID="sHead"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft" ss:WrapText="1"/><Font ss:FontName="Arial" ss:Size="10" ss:Bold="1"/><Interior ss:Color="#C5D6EA" ss:Pattern="Solid"/>' + border + '</Style>' + nl +
                  '<Style ss:ID="sText"><Alignment ss:Horizontal="Right" ss:Vertical="Center" ss:ReadingOrder="RightToLeft" ss:WrapText="1"/><Font ss:FontName="Arial" ss:Size="9"/>' + border + '</Style>' + nl +
                  '<Style ss:ID="sNum"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="9"/><NumberFormat ss:Format="#,##0.000"/>' + border + '</Style>' + nl +
                  '<Style ss:ID="sFoot"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="9" ss:Bold="1"/><Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0.000"/>' + border + '</Style>' + nl +
                  '<Style ss:ID="sBanner"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft" ss:WrapText="1"/><Font ss:FontName="Arial" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1A4480" ss:Pattern="Solid"/>' + border + '</Style>' + nl +
                  '<Style ss:ID="sRep"><Alignment ss:Horizontal="Right" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="12" ss:Bold="1"/><Interior ss:Color="#DBE7F5" ss:Pattern="Solid"/>' + border + '</Style>' + nl +
                  '</Styles>' + nl +
                  '<Worksheet ss:Name="item-moves">' +
                  '<Table ss:ExpandedColumnCount="' + maxCols + '" ss:FullColumns="1">' +
                  colXml.join('') +
                  rowsXml.join('') +
                  '</Table>' +
                  '<WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><DisplayRightToLeft/></WorksheetOptions>' +
                  '</Worksheet></Workbook>';
                setBusy(1, 0, 'تنزيل الملف…');
                var blob = new Blob([String.fromCharCode(0xFEFF) + xml], {
                  type: 'application/vnd.ms-excel;charset=utf-8'
                });
                openOraImvExcelBlob(blob, 'كشف-حركات-مادة.xls', {
                  forceSave: forceSave,
                  skipServerOpen: true
                });
                setTimeout(hideBusy, 400);
              } catch (e2) {
                hideBusy();
                console.error('ora-imv excel finish', e2);
                window.alert('تعذر إنشاء ملف Excel. أعد عرض التقرير ثم حاول مرة أخرى.');
              }
            }

            processMore();
          } catch (err) {
            hideBusy();
            console.error('ora-imv excel', err);
            window.alert('تعذر إنشاء ملف Excel. أعد عرض التقرير ثم حاول مرة أخرى.');
          }
        }, 30);
      }

      var excelBtn = document.getElementById('ora-imv-excel-btn');
      if (excelBtn) {
        excelBtn.setAttribute('title', 'تنزيل Excel');
        excelBtn.setAttribute('data-excel', '1');
      }
      var excelBtnBind = document.getElementById('ora-imv-excel-btn');
      if (excelBtnBind && excelBtnBind.dataset.oraImvExcelClick !== '1') {
        excelBtnBind.dataset.oraImvExcelClick = '1';
        excelBtnBind.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          exportOraImvExcel(ev);
        });
      }
      if (!window.__oraImvExcelBound) {
        window.__oraImvExcelBound = 1;
        document.addEventListener('click', function (ev) {
          var btn = ev.target && ev.target.closest && ev.target.closest('#ora-imv-excel-btn');
          if (!btn) return;
          if (!document.querySelector('.ora-imv-page')) return;
          ev.preventDefault();
          ev.stopPropagation();
          exportOraImvExcel(ev);
        }, true);
      }

      (function bindScrollFab() {
        if (!document.querySelector('.ora-imv-page')) return;
        var btnTop = document.getElementById('ora-imv-scroll-top');
        var btnBottom = document.getElementById('ora-imv-scroll-bottom');
        if (!btnTop || !btnBottom) return;
        if (btnTop.dataset.bound === '1') return;
        btnTop.dataset.bound = '1';

        function scrollRoot() {
          var candidates = [
            document.querySelector('.main.si-main'),
            document.querySelector('main.main'),
            document.querySelector('.app-embed-main'),
            document.scrollingElement,
            document.documentElement,
          ];
          var best = document.scrollingElement || document.documentElement;
          var bestExtra = 0;
          candidates.forEach(function (el) {
            if (!el) return;
            var extra = (el.scrollHeight || 0) - (el.clientHeight || 0);
            if (extra > bestExtra + 8) {
              bestExtra = extra;
              best = el;
            }
          });
          return best;
        }

        function metrics() {
          var el = scrollRoot();
          var top = el === document.documentElement || el === document.body || el === document.scrollingElement
            ? (window.pageYOffset || document.documentElement.scrollTop || 0)
            : (el.scrollTop || 0);
          var max = Math.max(0, (el.scrollHeight || 0) - (el.clientHeight || 0));
          return { el: el, top: top, max: max };
        }

        function sync() {
          var page = document.querySelector('.ora-imv-page');
          var title = document.querySelector('.hx-ora-screen-title');
          var fabTop = 10;
          if (title) {
            var tr = title.getBoundingClientRect();
            fabTop = Math.max(8, Math.ceil(tr.bottom) + 8);
          }
          document.documentElement.style.setProperty('--ora-imv-fab-top', fabTop + 'px');
          if (page) page.style.setProperty('--ora-imv-fab-top', fabTop + 'px');
          var m = metrics();
          var long = m.max > 160;
          var nearTop = m.top <= 12;
          var nearBottom = m.top >= m.max - 12;
          if (page) page.classList.toggle('has-scroll-fab', long);
          btnTop.hidden = !long || nearTop;
          btnTop.classList.toggle('is-visible', long && !nearTop);
          btnTop.disabled = !long || nearTop;
          btnBottom.hidden = !long || nearBottom;
          btnBottom.classList.toggle('is-visible', long && !nearBottom);
          btnBottom.disabled = !long || nearBottom;
        }

        function go(toTop) {
          var m = metrics();
          var target = toTop ? 0 : m.max;
          try {
            if (m.el === document.documentElement || m.el === document.body || m.el === document.scrollingElement) {
              window.scrollTo({ top: target, behavior: 'smooth' });
            } else if (typeof m.el.scrollTo === 'function') {
              m.el.scrollTo({ top: target, behavior: 'smooth' });
            } else {
              m.el.scrollTop = target;
            }
          } catch (e) {
            m.el.scrollTop = target;
          }
          setTimeout(sync, 350);
        }

        btnTop.addEventListener('click', function () { go(true); });
        btnBottom.addEventListener('click', function () { go(false); });
        window.addEventListener('scroll', sync, { passive: true });
        document.addEventListener('scroll', sync, { passive: true, capture: true });
        window.addEventListener('resize', sync);
        sync();
        setTimeout(sync, 400);
      })();
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', oraImvBoot);
    } else {
      oraImvBoot();
    }
    </script>`;

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.send(
      ui.salesPage({
        user: req.session.user,
        title: 'كشف حركات مادة (Oracle)',
        activePath: BASE,
        css: ['/assets/css/report-sales.css'],
        js: ['/assets/js/sales-print.js', '/assets/js/report-sales-table-sort.js'],
        bodyHtml: pageHtml,
      })
    );
  } catch (e) {
    console.error('oracle-item-moves', e);
    res.status(500).send(
      ui.salesPage({
        user: req.session.user,
        title: 'خطأ',
        bodyHtml: `<div class="si-stage"><p class="si-alert si-alert--warn">${esc(
          e.message || 'تعذر عرض التقرير'
        )}</p></div>`,
      })
    );
  }
};

router.get(BASE, guard(PERM), handler);
router.post(BASE, guard(PERM), handler);

module.exports = router;
