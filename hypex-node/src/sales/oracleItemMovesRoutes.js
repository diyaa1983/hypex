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


const handler = async (req, res) => {
  try {
    const packFilter = (src) => ({
      from: parseDateToIso(String(src.from || '').trim(), '') || '',
      to: parseDateToIso(String(src.to || '').trim(), '') || '',
      store: Number(src.store || 4) || 4,
      category_id: asList(src.category_id),
      item_code: asList(src.item_code),
      report_year: asList(src.report_year),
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
      if (packed.from) q.set('from', packed.from);
      if (packed.to) q.set('to', packed.to);
      if (packed.store) q.set('store', String(packed.store));
      if (packed.mode) q.set('mode', packed.mode);
      (packed.report_year || []).slice(0, 12).forEach((y) => q.append('report_year', String(y)));
      (packed.category_id || []).slice(0, 40).forEach((id) => q.append('category_id', String(id)));
      (packed.item_code || []).slice(0, 40).forEach((id) => q.append('item_code', String(id)));
      return res.redirect(303, `${BASE}?${q.toString()}`);
    }

    let params = { ...(req.query || {}) };
    if (String(params.run || '') === '1' && req.session?.oracleItemMovesFilter) {
      params = { ...req.session.oracleItemMovesFilter, ...params };
    }

    const formRange = dateRange(params.from, params.to);
    let range = { ...formRange };
    const store = Number(params.store || 4) || 4;
    const categoryIds = asList(params.category_id);
    const itemCodes = asList(params.item_code);
    const reportYears = asList(params.report_year)
      .map((y) => Number(y))
      .filter((y) => y >= 2000 && y <= 2100)
      .sort((a, b) => a - b);
    const compareYears = [...new Set(reportYears)];
    const yearCompare = compareYears.length > 1;
    const mode = String(params.mode || 'summary').trim() === 'detail' ? 'detail' : 'summary';
    const run = String(params.run || '') === '1';
    const mdFrom = mdPart(formRange.from);
    const mdTo = mdPart(formRange.to);
    // توسيع جلب Oracle عند اختيار سنوات — النموذج يحتفظ بمن/إلى كما عدّلها المستخدم
    if (compareYears.length) {
      const yMin = compareYears[0];
      const yMax = compareYears[compareYears.length - 1];
      range = {
        from: `${yMin}-${mdFrom}`,
        to: `${yMax}-${mdTo}`,
      };
    }

    const uid = Number(req.session.user?.id || 0) || 0;
    const categories = await loadCategories();
    const invItems = await loadItems();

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
        rep_no: null,
        cust_accs: [],
        cat_names: [],
        year_months: [],
        filter_oracle_rep: false,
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
      years: compareYears.map(String),
      category_labels: selectedCatLabels,
    };
    const yearNow = new Date().getFullYear();
    const pickerYears = Array.from({ length: 8 }, (_, i) => {
      const y = String(yearNow - i);
      return { id: y, label: y, code: '' };
    });
    const categoriesJson = JSON.stringify(pickerCats).replace(/</g, '\\u003c');
    const itemsJson = JSON.stringify(pickerItems).replace(/</g, '\\u003c');
    const yearsJson = JSON.stringify(pickerYears).replace(/</g, '\\u003c');
    const selectedJson = JSON.stringify(selected).replace(/</g, '\\u003c');

    let summaryHtml = '';
    let summaryColCount = 7;
    let summaryHead = '';
    let summaryFoot = '';
    if (yearCompare && mode !== 'detail') {
      const y0 = compareYears[0];
      const y1 = compareYears[compareYears.length - 1];
      summaryColCount = 3 + compareYears.length * 2 + 2;
      summaryHead = `<tr>
                <th>رقم المادة</th>
                <th>الباركود</th>
                <th>اسم المادة</th>
                ${compareYears.map((y) => `<th>مبيعات ${y}</th>`).join('')}
                <th>فرق المبيعات<br><span class="ora-imv-diff-hint">${y1} − ${y0}</span></th>
                ${compareYears.map((y) => `<th>مبلغ ${y}</th>`).join('')}
                <th>فرق المبلغ<br><span class="ora-imv-diff-hint">${y1} − ${y0}</span></th>
              </tr>`;
      const footSales = compareYears.map((y) => {
        let s = 0;
        for (const r of summaryRows) s += Number(r.byYear?.get?.(y)?.sales) || 0;
        return s;
      });
      const footAmt = compareYears.map((y) => {
        let s = 0;
        for (const r of summaryRows) s += Number(r.byYear?.get?.(y)?.amount) || 0;
        return s;
      });
      const diffSales = (footSales[footSales.length - 1] || 0) - (footSales[0] || 0);
      const diffAmt = (footAmt[footAmt.length - 1] || 0) - (footAmt[0] || 0);
      summaryFoot = `<tr class="si-total">
                <th colspan="3">الإجمالي</th>
                ${footSales.map((v) => `<th class="si-num" dir="ltr">${esc(fmtQty(v))}</th>`).join('')}
                <th class="si-num" dir="ltr">${esc(fmtQty(diffSales))}</th>
                ${footAmt.map((v) => `<th class="si-num" dir="ltr">${esc(fmtAmt(v))}</th>`).join('')}
                <th class="si-num" dir="ltr">${esc(fmtAmt(diffAmt))}</th>
              </tr>`;
      summaryHtml =
        summaryRows
          .map((r) => {
            const salesVals = compareYears.map((y) => Number(r.byYear?.get?.(y)?.sales) || 0);
            const amtVals = compareYears.map((y) => Number(r.byYear?.get?.(y)?.amount) || 0);
            const dSales = salesVals[salesVals.length - 1] - salesVals[0];
            const dAmt = amtVals[amtVals.length - 1] - amtVals[0];
            return `<tr>
      <td class="si-num" dir="ltr">${esc(r.item_code)}</td>
      <td class="si-num" dir="ltr">${esc(r.barcode)}</td>
      <td>${esc(r.item_name)}</td>
      ${salesVals.map((v) => `<td class="si-num" dir="ltr">${esc(fmtQty(v))}</td>`).join('')}
      <td class="si-num ora-imv-diff" dir="ltr">${esc(fmtQty(dSales))}</td>
      ${amtVals.map((v) => `<td class="si-num" dir="ltr">${esc(fmtAmt(v))}</td>`).join('')}
      <td class="si-num ora-imv-diff" dir="ltr">${esc(fmtAmt(dAmt))}</td>
    </tr>`;
          })
          .join('') || (run && !err ? ui.emptyRow(summaryColCount, 'لا توجد بيانات') : '');
    } else {
      summaryHead = `<tr>
                <th>رقم المادة</th>
                <th>الباركود</th>
                <th>اسم المادة</th>
                <th>المبيعات</th>
                <th>المرتجعات</th>
                <th>إضافي</th>
                <th>صافي المبلغ</th>
              </tr>`;
      // الصفوف: كميات فقط — المبالغ تظهر في صف الإجمالي أسفل الجدول
      summaryFoot = `<tr class="si-total">
                <th colspan="3">الإجمالي (مبالغ)</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(foot.sales_amount))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(foot.returns_amount))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(foot.bonus_amount))}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(foot.amount))}</th>
              </tr>`;
      summaryHtml =
        summaryRows
          .map(
            (r) => `<tr>
      <td class="si-num" dir="ltr">${esc(r.item_code)}</td>
      <td class="si-num" dir="ltr">${esc(r.barcode)}</td>
      <td>${esc(r.item_name)}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty(r.sales))}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty(r.returns))}</td>
      <td class="si-num" dir="ltr">${r.bonus ? esc(fmtQty(r.bonus)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(r.amount))}</td>
    </tr>`
          )
          .join('') || (run && !err ? ui.emptyRow(7, 'لا توجد بيانات') : '');
    }

    const detailHtml =
      detailRows
        .map((r) => {
          const mv = splitMovement(r);
          const typeLabel = mv.isRet ? 'مرتجع' : 'مبيعات';
          const dateLabel = String(r.sale_date || r.doc_date || '').slice(0, 10);
          const custName = String(r.customer_name || '').trim() || String(r.customer_acc || '').trim() || '—';
          return `<tr>
      <td class="si-num" dir="ltr">${esc(dateLabel)}</td>
      <td>${esc(typeLabel)}</td>
      <td>${esc(custName)}</td>
      <td class="si-num" dir="ltr">${esc(String(r.item_code || '').trim())}</td>
      <td class="si-num" dir="ltr">${esc(barcodeOf(r))}</td>
      <td>${esc(r.item_name || '')}</td>
      <td class="si-num" dir="ltr">${mv.sales ? esc(fmtQty(mv.sales)) : ''}</td>
      <td class="si-num" dir="ltr">${mv.returns ? esc(fmtQty(mv.returns)) : ''}</td>
      <td class="si-num" dir="ltr">${mv.bonus ? esc(fmtQty(mv.bonus)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(mv.amount))}</td>
    </tr>`;
        })
        .join('') || (run && !err ? ui.emptyRow(10, 'لا توجد بيانات') : '');

    const compareNote = yearCompare
      ? ` · مقارنة سنوات: ${compareYears.join(' و ')} (نفس الفترة ${mdFrom} → ${mdTo} من كل سنة)`
      : compareYears.length === 1
        ? ` · سنة ${compareYears[0]}`
        : '';

    const tableHtml =
      mode === 'detail'
        ? `
        <div class="si-table-wrap">
          <table class="si-table ora-imv-table" id="ora-imv-result-table">
            <thead>
              <tr class="ora-imv-cat-banner">
                <th colspan="10">${esc(catHeadLabel)}${esc(compareNote)}</th>
              </tr>
              <tr>
                <th>التاريخ</th>
                <th>النوع</th>
                <th>العميل</th>
                <th>رقم المادة</th>
                <th>الباركود</th>
                <th>اسم المادة</th>
                <th>المبيعات</th>
                <th>المرتجعات</th>
                <th>إضافي</th>
                <th>المبلغ</th>
              </tr>
            </thead>
            <tbody>${detailHtml}</tbody>
            <tfoot>
              <tr class="si-total">
                <th colspan="6">الإجمالي</th>
                <th class="si-num" dir="ltr">${esc(fmtQty(foot.sales))}</th>
                <th class="si-num" dir="ltr">${esc(fmtQty(foot.returns))}</th>
                <th class="si-num" dir="ltr">${foot.bonus ? esc(fmtQty(foot.bonus)) : ''}</th>
                <th class="si-num" dir="ltr">${esc(fmtAmt(foot.amount))}</th>
              </tr>
            </tfoot>
          </table>
        </div>`
        : `
        <div class="si-table-wrap">
          <table class="si-table ora-imv-table" id="ora-imv-result-table">
            <thead>
              <tr class="ora-imv-cat-banner">
                <th colspan="${summaryColCount}">${esc(catHeadLabel)}${esc(compareNote)}</th>
              </tr>
              ${summaryHead}
            </thead>
            <tbody>${summaryHtml}</tbody>
            <tfoot>
              ${summaryFoot}
            </tfoot>
          </table>
        </div>`;

    const errHtml = err
      ? `<p class="si-alert si-alert--warn no-print" role="alert">${esc(err)}</p>`
      : '';

    const bodyHtml = `
    <p class="si-lead" style="margin:.25rem 1rem .5rem;font-size:.88rem">فترة ${esc(
      isoToDmy(formRange.from)
    )} → ${esc(isoToDmy(formRange.to))} · مستودع ${esc(store)}${
      yearCompare
        ? ` · مقارنة: ${esc(compareYears.join(' و '))}`
        : compareYears.length === 1
          ? ` · سنة ${esc(String(compareYears[0]))}`
          : ''
    } · Oracle (قراءة فقط)</p>
    ${errHtml}
    <div class="si-print-area">${run ? tableHtml : ''}</div>`;

    const filterForm = `
      <form method="post" action="${BASE}" class="ora-imv-filter" id="ora-imv-filter" autocomplete="off">
        <label class="ora-imv-f">من
          <input class="si-field" type="date" name="from" value="${esc(formRange.from)}">
        </label>
        <label class="ora-imv-f">إلى
          <input class="si-field" type="date" name="to" value="${esc(formRange.to)}">
        </label>
        <label class="ora-imv-f">المستودع
          <input class="si-field si-field--mono" type="number" name="store" min="1" value="${esc(store)}" dir="ltr">
        </label>
        <div class="ora-imv-f">
          <span class="ora-imv-lab">السنوات (مقارنة)</span>
          <div class="ora-multi" id="ora-imv-year-multi" data-ora-name="report_year" data-ora-empty="حسب من/إلى">
            <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>حسب من/إلى</button>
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
        <div class="ora-imv-f">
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
        <div class="ora-imv-f">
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
        <label class="ora-imv-f">العرض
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
    <div class="si-stage si-report-page report-sales-page" data-report-route="${PERM}" data-hx-print-landscape="1">
      <header class="si-hero no-print">
        <div class="si-brand-lockup">
          <div class="si-brand-text">
            <p class="si-kicker">Hypex Sales · Oracle</p>
            <h1>كشف حركات مادة (Oracle)</h1>
            <p class="si-sub">مبيعات ومرتجعات مادة من Oracle حسب الفترة والفلاتر</p>
          </div>
        </div>
        <div class="si-hero-actions no-print">
          <div class="si-export-bar no-print" role="group" aria-label="طباعة وتصدير">
            ${ui.siListLinkHtml('/sales', 'لوحة المبيعات')}
            ${ui.siPrintBtnHtml('طباعة')}
            <button type="button" class="si-btn si-btn--icon si-btn--export si-btn--excel no-print" id="ora-imv-excel-btn" data-excel="1" aria-label="Excel" title="Excel"${run ? '' : ' disabled'}>${ui.EXCEL_ICON_SVG}</button>
            ${ui.siPdfBtnHtml('PDF')}
          </div>
        </div>
      </header>
      <section class="si-surface no-print ora-imv-chrome">
        ${filterForm}
      </section>
      ${bodyHtml}
    </div>
    <style>
      .ora-imv-filter {
        display: flex;
        flex-wrap: wrap;
        gap: 0.65rem 0.75rem;
        align-items: flex-end;
        padding: 0.85rem 1rem 1rem;
      }
      .ora-imv-f {
        display: grid;
        gap: 0.28rem;
        min-width: 8.5rem;
        flex: 1 1 9rem;
        max-width: 14rem;
      }
      .ora-imv-f--actions { flex: 0 0 auto; max-width: none; align-self: flex-end; }
      .ora-imv-lab { font-size: 0.78rem; font-weight: 700; color: #5c6578; }
      .ora-multi { position: relative; min-width: 0; }
      .ora-multi-btn { width: 100%; text-align: right; cursor: pointer; }
      .ora-multi-panel {
        background: #fff;
        border: 1px solid rgba(15, 23, 42, 0.12);
        border-radius: 10px;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
        padding: 0.45rem;
        max-height: 18rem;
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
      .si-print-area .si-table-wrap {
        overflow: auto;
        border: 1px solid #94a3b8;
        background: #fff;
      }
      .ora-imv-table {
        width: 100%;
        border-collapse: collapse;
        table-layout: auto;
        background: #fff;
      }
      .ora-imv-table th,
      .ora-imv-table td {
        font-size: 0.82rem;
        border: 1px solid #94a3b8;
        padding: 0.38rem 0.5rem;
        vertical-align: middle;
        background: #fff;
      }
      .ora-imv-table thead tr:not(.ora-imv-cat-banner) th {
        background: #e8eef5;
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
      @media print {
        @page { size: A4 landscape; margin: 6mm 5mm 8mm 5mm; }
        .ora-imv-table { font-size: 0.72rem !important; width: 100% !important; }
        .ora-imv-table th, .ora-imv-table td { padding: 0.22rem 0.28rem !important; }
        .si-print-area .si-table-wrap { border-color: #000; overflow: visible; }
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
    <script type="application/json" id="ora-imv-categories-json">${categoriesJson}</script>
    <script type="application/json" id="ora-imv-items-json">${itemsJson}</script>
    <script type="application/json" id="ora-imv-years-json">${yearsJson}</script>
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
        if (ids.length === 1) {
          var one = allItems.find(function (it) { return String(it.id) === ids[0]; });
          return one ? one.label : ids[0];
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
        var width = Math.max(rect.width, 280);
        panel.style.position = 'fixed';
        panel.style.top = Math.round(rect.bottom + 4) + 'px';
        panel.style.left = Math.round(Math.max(8, rect.left)) + 'px';
        panel.style.width = Math.round(width) + 'px';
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
      return { setVisible: setVisible, selectedIds: function () { return selectedIds(); } };
    }
    document.addEventListener('DOMContentLoaded', function () {
      var selected = { categories: [], items: [], years: [] };
      try {
        selected = JSON.parse(document.getElementById('ora-imv-filter-selected').textContent || '{}');
      } catch (e0) {}
      var catItems = [];
      var itemItems = [];
      var yearItems = [];
      try { catItems = JSON.parse(document.getElementById('ora-imv-categories-json').textContent || '[]'); } catch (e1) {}
      try { itemItems = JSON.parse(document.getElementById('ora-imv-items-json').textContent || '[]'); } catch (e2) {}
      try { yearItems = JSON.parse(document.getElementById('ora-imv-years-json').textContent || '[]'); } catch (eY) {}
      var itemMulti = initOraMulti(
        document.getElementById('ora-imv-item-multi'),
        itemItems,
        selected.items || []
      );
      var catMulti = initOraMulti(document.getElementById('ora-imv-cat-multi'), catItems, selected.categories || []);
      initOraMulti(document.getElementById('ora-imv-year-multi'), yearItems, selected.years || []);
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
          var table = document.getElementById('ora-imv-result-table');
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
