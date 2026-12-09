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
const SCREEN_PREVIEW_LIMIT = 100;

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
      if (excelCats) {
        const xl = excelCats.lookupExcelCategory(
          row.item_barcode,
          row.item_code,
          row.item_sku
        );
        if (xl) return { cat: xl, barcode: '', sku: '' };
      }
      return null;
    };
    const hit = lookup();
    const barcode = barcodeOf(row);
    if (hit?.cat && (!cat || cat === 'بدون فئة')) cat = hit.cat;
    if (!cat && excelCats) {
      const xl = excelCats.lookupExcelCategory(barcode, row.item_code, row.item_sku);
      if (xl) cat = xl;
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
  if (!cn) return false;
  for (const n of allowNames) {
    if (cn === String(n).trim().toLowerCase()) return true;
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
  return {
    sales: !isRet && qty > 0 ? qty : 0,
    returns: isRet ? Math.abs(qty) : 0,
    bonus: Math.abs(bonus),
    amount,
    sales_amount: !isRet ? absAmt : 0,
    returns_amount: isRet ? absAmt : 0,
    bonus_amount: 0,
    isRet,
  };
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
  const d = String(row.sale_date || row.doc_date || '').slice(0, 10);
  const y = Number(d.slice(0, 4));
  return y >= 2000 && y <= 2100 ? y : 0;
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
    const key = `${code}|${bc}|${name}`;
    const mv = splitMovement(row);
    let g = map.get(key);
    if (!g) {
      g = {
        item_code: code,
        barcode: bc,
        item_name: name,
        byYear: new Map(years.map((yy) => [yy, { sales: 0, returns: 0, bonus: 0, amount: 0, sales_amount: 0, returns_amount: 0, bonus_amount: 0 }])),
      };
      map.set(key, g);
    }
    const slot = g.byYear.get(y);
    if (!slot) continue;
    slot.sales += mv.sales;
    slot.returns += mv.returns;
    slot.bonus += mv.bonus;
    slot.amount += mv.amount;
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

function avgOf(sales, bonus, amount) {
  const qty = (Number(sales) || 0) + (Number(bonus) || 0);
  const amt = Number(amount) || 0;
  if (!amt || !Number.isFinite(qty / amt)) return 0;
  return qty / amt;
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
    const compareYears = [...period.years];
    const yearCompare = compareYears.length > 1;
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
    const filterOracleRep = oracleRepNos.length === 1;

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
    const foot = { sales: 0, returns: 0, bonus: 0, amount: 0, sales_amount: 0, returns_amount: 0, bonus_amount: 0 };

    if (run) {
      const data = await accNative.run('oracle_rep_item_sales', uid, {
        from: range.from,
        to: range.to,
        store,
        rep_no: filterOracleRep ? oracleRepNos[0] : null,
        cust_accs: [],
        cat_names: [],
        year_months: period.yearMonths,
        filter_oracle_rep: filterOracleRep,
      });
      if (!data || data.ok === false) {
        let rawErr = String(data?.error || data?.message || 'تعذر الاتصال بـ Oracle.');
        if (rawErr.length > 320) rawErr = `${rawErr.slice(0, 320)}…`;
        err = rawErr;
      } else {
        const sales = (Array.isArray(data.rows) ? data.rows : []).map((r) => ({
          ...r,
          doc_kind: String(r.doc_kind || 'S'),
        }));
        const returns = (Array.isArray(data.return_rows) ? data.return_rows : []).map((r) => ({
          ...r,
          doc_kind: 'R',
          qty: -(Math.abs(Number(r.qty) || 0)),
          bonus: -(Math.abs(Number(r.bonus) || 0)),
          amount: -(Math.abs(Number(r.amount) || 0)),
        }));
        let net = sales.concat(returns);
        net = await enrichCatFromLocal(net);
        net = net.filter((r) => matchCategory(r, allowCatNames.size ? allowCatNames : null));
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
        if (oracleRepNos.length > 1 || (oracleRepNos.length === 1 && !filterOracleRep)) {
          const allowReps = new Set(oracleRepNos.map(Number));
          net = net.filter((r) => allowReps.has(Number(r.rep_no) || 0));
        }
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
    let summaryFoot = '';
    const renderSummaryCompareRows = (rows) =>
      rows
        .map((r) => {
          const bonusVals = compareYears.map((y) => Number(r.byYear?.get?.(y)?.bonus) || 0);
          const salesVals = compareYears.map((y) => {
            const slot = r.byYear?.get?.(y) || {};
            return (Number(slot.sales) || 0) - (Number(slot.returns) || 0);
          });
          const amtVals = compareYears.map((y) => Number(r.byYear?.get?.(y)?.amount) || 0);
          const avgVals = compareYears.map((_, i) => avgOf(salesVals[i], bonusVals[i], amtVals[i]));
          return `<tr>
      <td class="si-num" dir="ltr">${esc(r.item_code)}</td>
      <td class="si-num" dir="ltr">${esc(r.barcode)}</td>
      <td>${esc(r.item_name)}</td>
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
          return `<tr>
      <td class="si-num" dir="ltr">${esc(r.item_code)}</td>
      <td class="si-num" dir="ltr">${esc(r.barcode)}</td>
      <td>${esc(r.item_name)}</td>
      <td class="si-num" dir="ltr">${r.bonus ? esc(fmtQty(r.bonus)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty(netQty))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(r.amount))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAvg(avgOf(netQty, r.bonus, r.amount)))}</td>
    </tr>`;
        })
        .join('') || (run && !err ? ui.emptyRow(7, 'لا توجد بيانات') : '');
    const renderDetailRows = (rows) =>
      rows
        .map((r) => {
          const mv = splitMovement(r);
          const dateLabel = String(r.sale_date || r.doc_date || '').slice(0, 10);
          const custName = String(r.customer_name || '').trim() || String(r.customer_acc || '').trim() || '—';
          const netQty = (Number(mv.sales) || 0) - (Number(mv.returns) || 0);
          const avg = avgOf(netQty, mv.bonus, mv.amount);
          return `<tr>
      <td class="si-num" dir="ltr">${esc(dateLabel)}</td>
      <td>${esc(custName)}</td>
      <td class="si-num" dir="ltr">${esc(String(r.item_code || '').trim())}</td>
      <td class="si-num" dir="ltr">${esc(barcodeOf(r))}</td>
      <td>${esc(r.item_name || '')}</td>
      <td class="si-num" dir="ltr">${mv.bonus ? esc(fmtQty(mv.bonus)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty(netQty))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(mv.amount))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAvg(avg))}</td>
    </tr>`;
        })
        .join('') || (run && !err ? ui.emptyRow(9, 'لا توجد بيانات') : '');

    if (yearCompare && mode !== 'detail') {
      summaryColCount = 3 + compareYears.length * 4;
      summaryHead = `<tr>
                <th>رقم المادة</th>
                <th>الباركود</th>
                <th>اسم المادة</th>
                ${compareYears.map((y) => `<th>إضافي ${y}</th>`).join('')}
                ${compareYears.map((y) => `<th>مبيعات ${y}</th>`).join('')}
                ${compareYears.map((y) => `<th>مبلغ ${y}</th>`).join('')}
                ${compareYears.map((y) => `<th>Average ${y}</th>`).join('')}
              </tr>`;
      const footBonus = compareYears.map((y) => {
        let s = 0;
        for (const r of summaryRows) s += Number(r.byYear?.get?.(y)?.bonus) || 0;
        return s;
      });
      const footSales = compareYears.map((y) => {
        let s = 0;
        for (const r of summaryRows) {
          const slot = r.byYear?.get?.(y) || {};
          s += (Number(slot.sales) || 0) - (Number(slot.returns) || 0);
        }
        return s;
      });
      const footAmt = compareYears.map((y) => {
        let s = 0;
        for (const r of summaryRows) s += Number(r.byYear?.get?.(y)?.amount) || 0;
        return s;
      });
      const footAvg = compareYears.map((_, idx) => avgOf(footSales[idx], footBonus[idx], footAmt[idx]));
      summaryFoot = `<tr class="si-total">
                <th colspan="3">الإجمالي</th>
                ${footBonus.map((v) => `<th class="si-num" dir="ltr">${v ? esc(fmtQty(v)) : ''}</th>`).join('')}
                ${footSales.map((v) => `<th class="si-num" dir="ltr">${esc(fmtQty(v))}</th>`).join('')}
                ${footAmt.map((v) => `<th class="si-num" dir="ltr">${esc(fmtAmt(v))}</th>`).join('')}
                ${footAvg.map((v) => `<th class="si-num" dir="ltr">${esc(fmtAvg(v))}</th>`).join('')}
              </tr>`;
      summaryHtml = renderSummaryCompareRows(summaryRows);
    } else {
      summaryColCount = 7;
      summaryHead = `<tr>
                <th>رقم المادة</th>
                <th>الباركود</th>
                <th>اسم المادة</th>
                <th>إضافي</th>
                <th>المبيعات</th>
                <th>صافي المبلغ</th>
                <th>Average</th>
              </tr>`;
      const netSalesQty = (Number(foot.sales) || 0) - (Number(foot.returns) || 0);
      const footAvg = avgOf(netSalesQty, foot.bonus, foot.amount);
      summaryFoot = `<tr class="si-total">
                <th colspan="3">الإجمالي</th>
                <th class="si-num" dir="ltr">${foot.bonus ? esc(fmtQty(foot.bonus)) : ''}</th>
                <th class="si-num" dir="ltr">${esc(fmtQty(netSalesQty))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(foot.amount))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAvg(footAvg))}</th>
              </tr>`;
      summaryHtml = renderSummaryPlainRows(summaryRows);
    }

    const detailHtml = renderDetailRows(detailRows);

    const totalDataRows = mode === 'detail' ? detailRows.length : summaryRows.length;
    const previewActive = Boolean(run && !err && totalDataRows > SCREEN_PREVIEW_LIMIT);
    let screenSummaryHtml = summaryHtml;
    let screenDetailHtml = detailHtml;
    if (previewActive) {
      if (mode === 'detail') {
        screenDetailHtml = renderDetailRows(detailRows.slice(0, SCREEN_PREVIEW_LIMIT));
      } else if (yearCompare) {
        screenSummaryHtml = renderSummaryCompareRows(summaryRows.slice(0, SCREEN_PREVIEW_LIMIT));
      } else {
        screenSummaryHtml = renderSummaryPlainRows(summaryRows.slice(0, SCREEN_PREVIEW_LIMIT));
      }
    }

    const monthNote = reportMonthsIn.length
      ? ` · أشهر: ${reportMonthsIn.map((m) => MONTH_LABELS[m] || m).join('، ')}`
      : '';
    const dayNote = reportDaysIn.length
      ? ` · أيام: ${reportDaysIn.join('، ')}`
      : '';
    const repNote = oracleRepNos.length
      ? ` · مندوب: ${oracleRepNos.map((n) => reps.find((r) => Number(r.id) === n)?.name_ar || n).join('، ')}`
      : '';
    const compareNote = yearCompare
      ? ` · مقارنة سنوات: ${compareYears.join(' و ')}${monthNote}${dayNote}`
      : compareYears.length === 1
        ? ` · سنة ${compareYears[0]}${monthNote}${dayNote}`
        : `${monthNote}${dayNote}`;

    const netSalesAll = (Number(foot.sales) || 0) - (Number(foot.returns) || 0);
    const footAvgAll = avgOf(netSalesAll, foot.bonus, foot.amount);
    const wrapImvTable = (bodyHtml, tableId) =>
      mode === 'detail'
        ? `
        <div class="si-table-wrap">
          <table class="si-table ora-imv-table" id="${tableId}">
            <thead>
              <tr class="ora-imv-cat-banner">
                <th colspan="9">${esc(catHeadLabel)}${esc(compareNote)}</th>
              </tr>
              <tr>
                <th>التاريخ</th>
                <th>العميل</th>
                <th>رقم المادة</th>
                <th>الباركود</th>
                <th>اسم المادة</th>
                <th>إضافي</th>
                <th>المبيعات</th>
                <th>المبلغ</th>
                <th>Average</th>
              </tr>
            </thead>
            <tbody>${bodyHtml}</tbody>
            <tfoot>
              <tr class="si-total">
                <th colspan="5">الإجمالي</th>
                <th class="si-num" dir="ltr">${foot.bonus ? esc(fmtQty(foot.bonus)) : ''}</th>
                <th class="si-num" dir="ltr">${esc(fmtQty(netSalesAll))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(foot.amount))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAvg(footAvgAll))}</th>
              </tr>
            </tfoot>
          </table>
        </div>`
        : `
        <div class="si-table-wrap">
          <table class="si-table ora-imv-table" id="${tableId}">
            <thead>
              <tr class="ora-imv-cat-banner">
                <th colspan="${summaryColCount}">${esc(catHeadLabel)}${esc(compareNote)}</th>
              </tr>
              ${summaryHead}
            </thead>
            <tbody>${bodyHtml}</tbody>
            <tfoot>
              ${summaryFoot}
            </tfoot>
          </table>
        </div>`;

    const previewBanner = previewActive
      ? `<div class="ora-imv-preview-banner no-print" role="status">
          يُعرض <strong>${SCREEN_PREVIEW_LIMIT}</strong> من أصل <strong>${totalDataRows}</strong> صف على الشاشة — الإجمالي أدناه كامل. للتقرير الكامل استخدم Excel أو PDF.
        </div>`
      : '';
    const screenTable = wrapImvTable(
      mode === 'detail' ? screenDetailHtml : screenSummaryHtml,
      'ora-imv-result-table'
    );
    const fullTable = wrapImvTable(mode === 'detail' ? detailHtml : summaryHtml, 'ora-imv-full-table');
    const tableHtml = previewActive
      ? `${previewBanner}<div class="no-print">${screenTable}</div><div class="print-only">${fullTable}</div>`
      : screenTable;

    const errHtml = err
      ? `<p class="si-alert si-alert--warn no-print" role="alert">${esc(err)}</p>`
      : '';

    const periodLabel = `${isoToDmy(range.from)} → ${isoToDmy(range.to)}`;
    const leadHtml = `<p class="si-lead ora-imv-lead">فترة ${esc(
      periodLabel
    )} · مستودع ${esc(store)}${
      yearCompare
        ? ` · مقارنة: ${esc(compareYears.join(' و '))}`
        : compareYears.length === 1
          ? ` · سنة ${esc(String(compareYears[0]))}`
          : ''
    }${esc(repNote)} · Oracle (قراءة فقط)</p>`;

    const filterForm = `
      <form method="post" action="${BASE}" class="ora-imv-filter" id="ora-imv-filter" autocomplete="off">
        <div class="ora-imv-f ora-imv-f--year">
          <span class="ora-imv-lab">السنة</span>
          <div class="ora-multi" id="ora-imv-year-multi" data-ora-name="report_year" data-ora-empty="كل السنوات" data-ora-labels="1">
            <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل السنوات</button>
            <div class="ora-multi-panel" data-ora-multi-panel hidden>
              <div class="ora-multi-actions">
                <button type="button" data-ora-all>تحديد الكل</button>
                <button type="button" data-ora-none>إلغاء الكل</button>
              </div>
              <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن سنة…" autocomplete="off">
              <div class="ora-multi-list" data-ora-multi-list></div>
            </div>
          </div>
        </div>
        <div class="ora-imv-f ora-imv-f--month">
          <span class="ora-imv-lab">الشهر</span>
          <div class="ora-multi" id="ora-imv-month-multi" data-ora-name="report_month" data-ora-empty="كل الأشهر" data-ora-labels="1">
            <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الأشهر</button>
            <div class="ora-multi-panel" data-ora-multi-panel hidden>
              <div class="ora-multi-actions">
                <button type="button" data-ora-all>تحديد الكل</button>
                <button type="button" data-ora-none>إلغاء الكل</button>
              </div>
              <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن شهر…" autocomplete="off">
              <div class="ora-multi-list" data-ora-multi-list></div>
            </div>
          </div>
        </div>
        <div class="ora-imv-f ora-imv-f--day">
          <span class="ora-imv-lab">اليوم</span>
          <div class="ora-multi" id="ora-imv-day-multi" data-ora-name="report_day" data-ora-empty="كل الأيام" data-ora-labels="1">
            <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الأيام</button>
            <div class="ora-multi-panel" data-ora-multi-panel hidden>
              <div class="ora-multi-actions">
                <button type="button" data-ora-all>تحديد الكل</button>
                <button type="button" data-ora-none>إلغاء الكل</button>
              </div>
              <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن يوم…" autocomplete="off">
              <div class="ora-multi-list" data-ora-multi-list></div>
            </div>
          </div>
        </div>
        <label class="ora-imv-f ora-imv-f--store">المستودع
          <input class="si-field si-field--mono" type="number" name="store" min="1" value="${esc(store)}" dir="ltr">
        </label>
        <div class="ora-imv-f ora-imv-f--rep">
          <span class="ora-imv-lab">المندوب</span>
          <div class="ora-multi" id="ora-imv-rep-multi" data-ora-name="sales_rep_id" data-ora-empty="كل المناديب">
            <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل المناديب</button>
            <div class="ora-multi-panel" data-ora-multi-panel hidden>
              <div class="ora-multi-actions">
                <button type="button" data-ora-all>تحديد الكل</button>
                <button type="button" data-ora-none>إلغاء الكل</button>
              </div>
              <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن مندوب…" autocomplete="off">
              <div class="ora-multi-list" data-ora-multi-list></div>
            </div>
          </div>
        </div>
        <div class="ora-imv-f ora-imv-f--cat">
          <span class="ora-imv-lab">الفئة</span>
          <div class="ora-multi" id="ora-imv-cat-multi" data-ora-name="category_id" data-ora-empty="كل الفئات">
            <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الفئات</button>
            <div class="ora-multi-panel" data-ora-multi-panel hidden>
              <div class="ora-multi-actions">
                <button type="button" data-ora-all>تحديد الكل</button>
                <button type="button" data-ora-none>إلغاء الكل</button>
              </div>
              <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن فئة…" autocomplete="off">
              <div class="ora-multi-list" data-ora-multi-list></div>
            </div>
          </div>
        </div>
        <div class="ora-imv-f ora-imv-f--item">
          <span class="ora-imv-lab">المادة</span>
          <div class="ora-multi" id="ora-imv-item-multi" data-ora-name="item_code" data-ora-empty="كل المواد">
            <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل المواد</button>
            <div class="ora-multi-panel" data-ora-multi-panel hidden>
              <div class="ora-multi-actions">
                <button type="button" data-ora-all>تحديد الكل</button>
                <button type="button" data-ora-none>إلغاء الكل</button>
              </div>
              <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث بالاسم أو الرمز…" autocomplete="off">
              <div class="ora-multi-list" data-ora-multi-list></div>
            </div>
          </div>
        </div>
        <label class="ora-imv-f ora-imv-f--mode">العرض
          <select class="si-field" name="mode">
            <option value="summary"${mode === 'summary' ? ' selected' : ''}>ملخص</option>
            <option value="detail"${mode === 'detail' ? ' selected' : ''}>تفصيلي</option>
          </select>
        </label>
        <div class="ora-imv-f ora-imv-f--actions">
          <button type="submit" class="si-btn si-btn--primary">عرض</button>
        </div>
      </form>`;


    const pageHtml = `
    <div class="si-stage si-report-page report-sales-page ora-imv-page" data-report-route="${PERM}" data-hx-print-landscape="1">
      <div class="ora-imv-sticky no-print">
        <header class="si-hero">
          <div class="si-brand-lockup">
            <div class="si-brand-text">
              <p class="si-kicker">Hypex Sales · Oracle</p>
              <h1>كشف حركات مادة (Oracle)</h1>
              <p class="si-sub">مبيعات ومرتجعات مادة من Oracle حسب الفترة والفلاتر</p>
            </div>
          </div>
          <div class="si-hero-actions">
            <div class="si-export-bar" role="group" aria-label="طباعة وتصدير">
              ${ui.siListLinkHtml('/sales', 'لوحة المبيعات')}
              ${ui.siPrintBtnHtml('طباعة')}
              <button type="button" class="si-btn si-btn--icon si-btn--export si-btn--excel" id="ora-imv-excel-btn" data-excel="1" aria-label="Excel" title="Excel"${run ? '' : ' disabled'}>${ui.EXCEL_ICON_SVG}</button>
              ${ui.siPdfBtnHtml('PDF')}
            </div>
          </div>
        </header>
        <section class="si-surface ora-imv-chrome">
          ${filterForm}
        </section>
        ${leadHtml}
      </div>
      ${errHtml}
      <div class="si-print-area ora-imv-result">${run ? tableHtml : ''}</div>
    </div>
    <style>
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
        position: sticky !important;
        top: var(--ora-imv-title-h, 0px) !important;
        z-index: 30 !important;
        background: #eef2f7 !important;
        background-color: #eef2f7 !important;
        box-shadow: 0 2px 8px rgba(15, 23, 42, 0.12);
        border-bottom: 1px solid #94a3b8;
        transition: box-shadow 0.18s ease;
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
      .ora-imv-chrome { margin: 0 !important; background: #fff !important; }
      .ora-imv-lead {
        margin: 0.15rem 0.75rem 0.35rem;
        font-size: 0.82rem;
      }
      .ora-imv-result {
        display: block !important;
        height: auto !important;
        max-height: none !important;
        min-height: 8rem !important;
        overflow: visible !important;
        padding: 0 0.35rem 1.25rem;
      }
      .ora-imv-result::-webkit-scrollbar { width: 12px; height: 12px; }
      .ora-imv-result::-webkit-scrollbar-thumb {
        background: #94a3b8;
        border-radius: 6px;
        border: 2px solid #e2e8f0;
      }
      .ora-imv-result::-webkit-scrollbar-track { background: #e2e8f0; }
      .ora-imv-filter {
        display: flex;
        flex-wrap: nowrap;
        gap: 0.45rem 0.55rem;
        align-items: flex-end;
        padding: 0.55rem 0.7rem 0.65rem;
        overflow-x: auto;
        overflow-y: visible;
      }
      .ora-imv-f {
        display: grid;
        gap: 0.2rem;
        min-width: 6.5rem;
        flex: 0 0 auto;
        max-width: none;
      }
      .ora-imv-f--year { width: 6.8rem; min-width: 6.8rem; }
      .ora-imv-f--month { width: 8.2rem; min-width: 8.2rem; }
      .ora-imv-f--day { width: 7.2rem; min-width: 7.2rem; }
      .ora-imv-f--store { width: 5.5rem; min-width: 5.5rem; }
      .ora-imv-f--rep { width: 9.5rem; min-width: 9.5rem; }
      .ora-imv-f--cat { width: 9rem; min-width: 9rem; }
      .ora-imv-f--item { width: 10rem; min-width: 10rem; }
      .ora-imv-f--mode { width: 7rem; min-width: 7rem; }
      .ora-imv-f--actions { flex: 0 0 auto; width: auto; align-self: flex-end; }
      .ora-imv-lab { font-size: 0.78rem; font-weight: 700; color: #5c6578; }
      .ora-multi { position: relative; min-width: 0; }
      .ora-multi-btn {
        width: 100%;
        text-align: right;
        cursor: pointer;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 700;
      }
      .ora-multi-panel {
        background: #fff;
        border: 1px solid rgba(15, 23, 42, 0.18);
        border-radius: 10px;
        box-shadow: 0 12px 28px rgba(15, 23, 42, 0.18);
        padding: 0.5rem;
        max-height: min(22rem, 70vh);
        overflow: auto;
      }
      .ora-multi-panel[hidden] { display: none !important; }
      .ora-multi-actions { display: flex; gap: 0.35rem; margin-bottom: 0.35rem; flex-wrap: wrap; }
      .ora-multi-actions button {
        font-size: 0.72rem;
        padding: 0.2rem 0.45rem;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        background: #f8fafc;
        cursor: pointer;
      }
      .ora-multi-q { width: 100%; margin-bottom: 0.35rem; }
      .ora-multi-list { overflow: auto; max-height: 14rem; }
      .ora-multi-item {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        padding: 0.35rem 0.4rem;
        cursor: pointer;
        border-radius: 6px;
      }
      .ora-multi-item:hover { background: #f1f5f9; }
      .ora-multi-name { flex: 1; text-align: right; min-width: 0; }
      .ora-multi-code { font-size: 0.75rem; color: #64748b; direction: ltr; }
      .ora-imv-result .si-table-wrap {
        overflow: visible;
        border: 1px solid #94a3b8;
        background: #fff;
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
        font-size: 0.82rem;
        border: 1px solid #94a3b8;
        border-top-width: 0;
        border-inline-start-width: 0;
        padding: 0.38rem 0.5rem;
        vertical-align: middle;
        background: #fff;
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
        font-size: 0.95rem;
        font-weight: 800;
        letter-spacing: 0.02em;
        padding: 0.55rem 0.75rem;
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
    </style>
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
        var open = panel.hidden;
        document.querySelectorAll('[data-ora-multi-panel]').forEach(function (p) { p.hidden = true; });
        panel.hidden = !open;
        if (!panel.hidden) { place(); render(); q.focus(); }
      });
      q.addEventListener('input', render);
      document.addEventListener('click', function (ev) {
        if (!root.contains(ev.target) && !panel.contains(ev.target)) panel.hidden = true;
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
    document.addEventListener('DOMContentLoaded', function () {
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
      function saveOraImvExcelBlob(blob, suggestedName) {
        function fallbackDownload() {
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = suggestedName;
          document.body.appendChild(a);
          a.click();
          setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 200);
        }
        if (typeof window.showSaveFilePicker !== 'function') {
          fallbackDownload();
          return;
        }
        window.showSaveFilePicker({
          suggestedName: suggestedName,
          types: [{
            description: 'Excel',
            accept: { 'application/vnd.ms-excel': ['.xls'] }
          }]
        }).then(function (handle) {
          return handle.createWritable().then(function (writable) {
            return writable.write(blob).then(function () { return writable.close(); });
          });
        }).catch(function (err) {
          if (err && err.name === 'AbortError') return;
          fallbackDownload();
        });
      }
      var excelBtn = document.getElementById('ora-imv-excel-btn');
      if (excelBtn) {
        excelBtn.addEventListener('click', function () {
          var table = document.getElementById('ora-imv-full-table') || document.getElementById('ora-imv-result-table');
          if (!table) return;
          var clone = table.cloneNode(true);
          var html = '<html><head><meta charset="UTF-8"></head><body dir="rtl">' + clone.outerHTML + '</body></html>';
          var blob = new Blob(['\uFEFF' + html], { type: 'application/vnd.ms-excel;charset=utf-8' });
          saveOraImvExcelBlob(blob, 'كشف-حركات-مادة.xls');
        });
      }
    });
    </script>`;

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.send(
      ui.salesPage({
        user: req.session.user,
        title: 'كشف حركات مادة (Oracle)',
        activePath: BASE,
        css: ['/assets/css/report-sales.css'],
        js: ['/assets/js/sales-print.js'],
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
