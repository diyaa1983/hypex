'use strict';

const express = require('express');
const auth = require('../auth');
const svc = require('./customerOrdersService');
const invSvc = require('./invoicesService');
const { renderApp } = require('../lib/layout');
const { esc, fmtAmt, isoToDmy, todayIso } = require('../lib/html');
const { ensurePrintBrand, renderStandalonePrintPage } = require('../lib/printBrand');
const wkhtml = require('../lib/wkhtmltopdf');
const { oracleStatementUrl, coLinesColgroup } = require('../lib/salesUi');

const router = express.Router();

function canEdit(user) {
  return (
    user.is_admin ||
    auth.userCan(user, 'sales_customer_order_entry') ||
    auth.userCan(user, 'sales_customer_orders') ||
    auth.userCan(user, 'sales_customer_orders_approve') ||
    auth.userCan(user, 'm_customer_orders')
  );
}

function canApproveScreen(user) {
  return user.is_admin || auth.userCan(user, 'sales_customer_orders_approve');
}

function canAction(user, code) {
  return user.is_admin || auth.userCan(user, code);
}

function canApprove(user) {
  // شاشة «اعتماد طلبات الشراء» كافية للاعتماد (إجراء action_ اختياري للتقييد الإضافي)
  return (
    canApproveScreen(user) ||
    canAction(user, 'action_approve_customer_order')
  );
}

function canUnapprove(user) {
  return (
    canApproveScreen(user) ||
    canAction(user, 'action_unapprove_customer_order')
  );
}

function canDeleteOrder(user) {
  return canAction(user, 'action_delete_customer_order');
}

function canPostOracle(user) {
  // صلاحية الإجراء وحدها كافية (لا يُشترط شاشة الاعتماد أيضاً)
  return canAction(user, 'action_post_customer_order_oracle');
}

function canUnpostOracle(user) {
  return canAction(user, 'action_unpost_customer_order_oracle');
}

function canView(user) {
  return (
    canEdit(user) ||
    auth.userCan(user, 'sales_customer_orders_approved') ||
    auth.userCan(user, 'sales_customer_orders')
  );
}

router.use((req, res, next) => {
  const p = req.path || '';
  const ok =
    p.startsWith('/sales/orders/entry') ||
    p.startsWith('/sales/orders/new') ||
    p === '/sales/orders/new' ||
    /^\/sales\/orders\/\d+/.test(p) ||
    p.startsWith('/api/sales/customer-orders');
  if (!ok) return next('router');
  return auth.requireAuth(req, res, (err) => {
    if (err) return next(err);
    if (!canView(req.session.user)) {
      return res.status(403).send(
        renderApp({
          user: req.session.user,
          title: 'ممنوع',
          bodyHtml:
            '<div class="panel"><div class="panel-head"><h2>ليس لديك صلاحية طلبات شراء العملاء</h2></div></div>',
        })
      );
    }
    next();
  });
});

function isoDate(v) {
  if (!v) return todayIso();
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return todayIso();
}

function toolbarCaps(user, order) {
  const locked = !!(order && order.is_approved);
  const hasId = !!(order && order.id);
  const edit = canEdit(user);
  const allowApprove = canApprove(user);
  const allowUnapprove = canUnapprove(user);
  const allowDelete = canDeleteOrder(user);
  const allowPostOracle = canPostOracle(user);
  const allowUnpostOracle = canUnpostOracle(user);
  const oracleVnum = Number(order.oracle_v_num || 0) || 0;
  return {
    canSave: edit && !locked,
    canApprove: allowApprove && hasId && !locked,
    canUnapprove: allowUnapprove && locked,
    canDelete: hasId && !locked && allowDelete,
    canPrint: hasId,
    canPdf: hasId,
    canExcel: hasId,
    // صلاحية مجردة (لإظهار الزر/النافذة) مقابل التفعيل حسب حالة الطلب
    allowPostOracle,
    allowUnpostOracle,
    canPostOracle: allowPostOracle && hasId && locked && !(oracleVnum > 0),
    canUnpostOracle: allowUnpostOracle && hasId && oracleVnum > 0,
    oracleVnum,
    oracleVyear: Number(order.oracle_vyear || 0) || 0,
  };
}


function statusBadgeHtml(caps, locked) {
  const ico = (d) =>
    `<svg class="co-doc-status__ico" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="currentColor" d="${d}"/></svg>`;
  let kind = 'draft';
  let label = 'مسودة';
  let title = 'حالة الطلب: مسودة';
  let icon = ico(
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm1 7V3.5L19.5 9H15zM8 13h8v2H8v-2zm0 4h5v2H8v-2z'
  );
  if (caps && caps.oracleVnum > 0) {
    kind = 'oracle';
    label = 'مرحّل Oracle';
    title = `مرحّل إلى Oracle #${caps.oracleVnum}` + (caps.oracleVyear ? ` / ${caps.oracleVyear}` : '');
    icon = ico(
      'M12 2a10 10 0 1 0 .001 20.001A10 10 0 0 0 12 2zm0 2.2a7.8 7.8 0 0 1 0 15.6V4.2z'
    );
  } else if (locked) {
    kind = 'approved';
    label = 'معتمد';
    title = 'حالة الطلب: معتمد — قراءة فقط';
    icon = ico(
      'M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-1.1 14.3-3.5-3.5 1.4-1.4 2.1 2.1 4.6-4.6 1.4 1.4-6 6z'
    );
  }
  return (
    `<span class="co-doc-status co-doc-status--${kind}" id="co-doc-status" data-status="${kind}" title="${title}" role="status" aria-live="polite">` +
    icon +
    `<span class="co-doc-status__txt">${label}</span>` +
    `</span>`
  );
}

function toolbarHtml(caps, order) {
  const id = order && order.id ? Number(order.id) : 0;
  const locked = !!(order && order.is_approved);
  const svgIco = (paths, view = '0 0 24 24') =>
    `<svg class="si-tb-act-ico" viewBox="${view}" width="16" height="16" aria-hidden="true" focusable="false">${paths}</svg>`;
  const b = (idAttr, label, cls, disabled, extra = '', ico = '') => {
    return `<button type="button" class="si-tb si-tb--text ${cls || ''}" id="${idAttr}" ${
      disabled ? 'disabled' : ''
    }${extra}>${ico}<span class="si-tb-lbl">${esc(label)}</span></button>`;
  };
  const iconBtn = (idAttr, title, cls, disabled, svg) => {
    return `<button type="button" class="si-tb si-tb--icon ${cls || ''}" id="${idAttr}" ${
      disabled ? 'disabled' : ''
    } title="${esc(title)}" aria-label="${esc(title)}">${svg}</button>`;
  };
  const icoPrint =
    '<svg class="si-tb-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M6 9V3h12v6h2a2 2 0 0 1 2 2v6h-4v4H6v-4H2v-6a2 2 0 0 1 2-2h2zm2 0h8V5H8v4zm-2 4H4v2h2v-2zm12 0v2h2v-2h-2zM8 15v4h8v-4H8z"/></svg>';
  const icoExcel =
    '<svg class="si-tb-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm1 7V3.5L19.5 9H15zM8.2 18l2.1-3.2L8.3 11.5h1.7l1.2 2.1 1.3-2.1h1.6L12.4 14.8 14.6 18h-1.7l-1.4-2.2L10 18H8.2z"/></svg>';
  const icoPdf =
    '<svg class="si-tb-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm1 7V3.5L19.5 9H15zM8 12h2.2c1.1 0 1.8.6 1.8 1.5S11.3 15 10.2 15H9.2V17H8v-5zm1.2 1v1.2h.9c.4 0 .7-.2.7-.6s-.3-.6-.7-.6h-.9zm4.1-1H16c1.1 0 1.8.7 1.8 1.7V15c0 1-.7 1.7-1.8 1.7h-1.7V12zm1.2 1v2.4h.5c.45 0 .8-.3.8-1.2v-.1c0-.9-.35-1.1-.8-1.1h-.5z"/></svg>';
  const icoList =
    '<svg class="si-tb-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M4 6h2v2H4V6zm0 5h2v2H4v-2zm0 5h2v2H4v-2zm4-10h12v2H8V6zm0 5h12v2H8v-2zm0 5h12v2H8v-2z"/></svg>';

  const icoNew = svgIco(
    '<path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/>'
  );
  const icoSave = svgIco(
    '<path fill="currentColor" d="M17 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7l-4-4zm-5 16a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm3-10H5V5h10v4z"/>'
  );
  const icoApprove = svgIco(
    '<path fill="currentColor" d="M9.2 16.6 4.8 12.2l1.4-1.4 3 3 8.6-8.6 1.4 1.4-10 10z"/>'
  );
  const icoOracle = svgIco(
    '<path fill="currentColor" d="M12 2a10 10 0 1 0 .001 20.001A10 10 0 0 0 12 2zm0 2.2a7.8 7.8 0 0 1 0 15.6V4.2z"/>'
  );
  const icoUnpost = svgIco(
    '<path fill="currentColor" d="M12 5v2.2a4.8 4.8 0 1 1-3.4 1.4L6.5 6.5A7.5 7.5 0 1 0 12 4.5V2l4 3.5L12 9V5z"/>'
  );
  const icoUnapprove = svgIco(
    '<path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.3 13.9-1.4 1.4L12 13.4l-2.9 2.9-1.4-1.4 2.9-2.9-2.9-2.9 1.4-1.4L12 10.6l2.9-2.9 1.4 1.4-2.9 2.9 2.9 2.9z"/>'
  );
  const icoDelete = svgIco(
    '<path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/>'
  );

  const oracleLabel = caps.oracleVnum > 0 ? 'Oracle #' + caps.oracleVnum : 'ترحيل Oracle';
  const oracleTitle = caps.oracleVnum > 0
    ? `فاتورة Oracle ${caps.oracleVnum} / ${caps.oracleVyear}`
    : locked
      ? 'ترحيل إلى Oracle — تحويل الطلب المعتمد إلى فاتورة بيع'
      : 'ترحيل إلى Oracle — فعّال بعد اعتماد الطلب';
  const unpostTitle = caps.oracleVnum > 0
    ? `إلغاء ترحيل Oracle — حذف مسودة #${caps.oracleVnum} لإعادة الترحيل`
    : 'لا يوجد ترحيل Oracle لإلغائه';

  return `
    <div class="si-cmd si-doc-toolbar co-unified-bar" id="co-doc-bar" role="toolbar" aria-label="إجراءات الطلب"
         data-order-id="${id}" data-approved="${locked ? '1' : '0'}">
      <div class="si-tb-group si-tb-group--actions" role="group" aria-label="إجراءات الطلب">
        ${b('co-new', 'طلب جديد', 'si-tb--new', false, ' title="طلب جديد"', icoNew)}
        ${b('co-save', 'حفظ', 'si-tb--save', !caps.canSave, ' data-hx-save="1" title="حفظ — F10"', icoSave)}
        ${b('co-approve', 'اعتماد', 'si-tb--approve', !caps.canApprove, ' title="اعتماد الطلب"', icoApprove)}
        ${
          caps.allowPostOracle || caps.oracleVnum > 0
            ? b(
                'co-oracle',
                oracleLabel,
                'si-tb--oracle',
                !caps.canPostOracle && !(caps.oracleVnum > 0),
                ` title="${esc(oracleTitle)}"`,
                icoOracle
              )
            : ''
        }
        ${
          caps.allowUnpostOracle || caps.oracleVnum > 0
            ? b(
                'co-oracle-unpost',
                'إلغاء الترحيل',
                'si-tb--unpost',
                !caps.canUnpostOracle,
                ` title="${esc(unpostTitle)}"`,
                icoUnpost
              )
            : ''
        }
        ${b('co-unapprove', 'فك الاعتماد', 'si-tb--unapprove', !caps.canUnapprove, ' title="فك الاعتماد"', icoUnapprove)}
        ${b('co-delete', 'حذف', 'si-tb--danger', !caps.canDelete, ' data-hx-delete="1" title="حذف الطلب"', icoDelete)}
      </div>
      <div class="si-tb-group si-tb-group--status">
        ${statusBadgeHtml(caps, locked)}
        <span class="si-msg" id="co-msg"></span>
      </div>
      <div class="si-tb-group si-tb-group--export" role="group" aria-label="طباعة وتصدير">
        ${iconBtn('co-search', 'قائمة الطلبات', 'si-tb--list', false, icoList)}
        ${iconBtn('co-print', 'طباعة', 'si-tb--print', !caps.canPrint, icoPrint)}
        ${iconBtn('co-excel', 'تصدير إلى Excel', 'si-tb--excel', !caps.canExcel, icoExcel)}
        ${iconBtn('co-pdf', 'PDF', 'si-tb--pdf', !caps.canPdf, icoPdf)}
      </div>
    </div>`;
}



function printQtyText(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) < 0.000001) return '';
  const rounded = Math.round(v * 1000) / 1000;
  return String(rounded);
}

function isPackUnit(ln) {
  const fac = Number(ln.unit_factor) || 1;
  const name = String(ln.unit_name || '');
  return fac > 1.001 || name.indexOf('كرتون') >= 0;
}

function groupOrderPrintLines(lines) {
  const out = [];
  for (const ln of lines || []) {
    const id = Number(ln.item_id) || 0;
    let g =
      out.length && id > 0 && out[out.length - 1].item_id === id ? out[out.length - 1] : null;
    if (!g) {
      g = {
        item_id: id,
        name: ln.name_ar || ln.item_name || ln.line_desc || '',
        code: String(ln.item_sku || ln.sku || '').trim(),
        barcode: String(ln.item_barcode || ln.barcode || '').trim(),
        cartonQty: 0,
        pieceQty: 0,
        cartonExtra: 0,
        pieceExtra: 0,
        cartonPrice: 0,
        piecePrice: 0,
        packFactor: 0,
        unit_price: ln.unit_price,
        discount_pct: ln.discount_pct,
        discount_amount: 0,
        tax_rate_percent: ln.tax_rate_percent,
        tax_amount: 0,
        line_total: 0,
        line_gross: 0,
      };
      out.push(g);
    }
    const q = Number(ln.qty) || 0;
    const e = Number(ln.qty_extra) || 0;
    const fac = Number(ln.unit_factor) || 0;
    if (isPackUnit(ln)) {
      g.cartonQty += q;
      g.cartonExtra += e;
      if ((Number(ln.unit_price) || 0) > 0) g.cartonPrice = Number(ln.unit_price) || 0;
      if (fac > 1.001) g.packFactor = fac;
    } else {
      g.pieceQty += q;
      g.pieceExtra += e;
      if ((Number(ln.unit_price) || 0) > 0) {
        g.piecePrice = Number(ln.unit_price) || 0;
        g.unit_price = ln.unit_price;
      }
      if (fac > 0 && fac <= 1.001 && !g.packFactor) {
        /* معامل القطعة لا يكفي لاشتقاق التعبئة */
      }
    }
    g.discount_amount += Number(ln.discount_amount) || 0;
    g.tax_amount += Number(ln.tax_amount) || 0;
    g.line_total += Number(ln.line_total) || 0;
    g.line_gross += Number(ln.line_gross) || 0;
  }
  // اشتقاق سعر القطعة/الكرتونة الناقص من معامل التعبئة حتى يظهر بالطباعة
  for (const g of out) {
    const fac = Number(g.packFactor) || 0;
    if (g.piecePrice <= 0.0000001 && g.cartonPrice > 0.0000001 && fac > 1.001) {
      g.piecePrice = g.cartonPrice / fac;
    }
    if (g.cartonPrice <= 0.0000001 && g.piecePrice > 0.0000001 && fac > 1.001) {
      g.cartonPrice = g.piecePrice * fac;
    }
  }
  return out;
}

function printAmtCell(amount) {
  const n = Number(amount) || 0;
  const shown = Math.abs(n) < 0.0000001 ? '—' : esc(fmtAmt(n));
  return `<td class="c-num" dir="ltr"><b>${shown}</b></td>`;
}

function printQtyCell(qty) {
  return `<td class="c-num" dir="ltr"><b>${esc(printQtyText(qty))}</b></td>`;
}

function printInc(ex, taxPct) {
  const rate = Number(taxPct) || 0;
  return (Number(ex) || 0) * (1 + rate / 100);
}

function orderLinesPrintTableHtml(lines) {
  const grouped = groupOrderPrintLines(lines);
  const rows = grouped
    .map((ln) => {
      const discPct = Number(ln.discount_pct) || 0;
      const discAmt = Number(ln.discount_amount) || 0;
      const discCell = discPct > 0.000001 ? `${fmtAmt(discPct)}%` : fmtAmt(discAmt);
      const taxPct = Number(ln.tax_rate_percent);
      const taxCell =
        Number.isFinite(taxPct) && taxPct > 0.000001 ? `${fmtAmt(taxPct)}%` : fmtAmt(ln.tax_amount);
      const code = String(ln.code || '').trim();
      const barcode = String(ln.barcode || '').trim();
      return `<tr>
        <td class="c-code" dir="ltr">${esc(code || '—')}</td>
        <td class="c-barcode" dir="ltr">${esc(barcode || '—')}</td>
        <td class="c-name">${esc(ln.name)}</td>
        ${printQtyCell(ln.cartonQty)}
        ${printQtyCell(ln.pieceQty)}
        ${printQtyCell(ln.cartonExtra)}
        ${printQtyCell(ln.pieceExtra)}
        ${printAmtCell(ln.cartonPrice)}
        ${printAmtCell(printInc(ln.cartonPrice, ln.tax_rate_percent))}
        ${printAmtCell(ln.piecePrice)}
        ${printAmtCell(printInc(ln.piecePrice, ln.tax_rate_percent))}
        <td class="c-num c-disc" dir="ltr">${esc(discCell)}</td>
        <td class="c-num c-tax" dir="ltr">${esc(taxCell)}</td>
        <td class="c-num c-gross" dir="ltr">${esc(fmtAmt(ln.line_gross))}</td>
      </tr>`;
    })
    .join('');
  const body = rows || '<tr><td colspan="14" class="empty">لا بنود</td></tr>';
  return `<table class="inv-v1-table inv-v1-table--lines inv-v1-table--order">
    <colgroup>
      <col class="c-col-code">
      <col class="c-col-barcode">
      <col class="c-col-name">
      <col class="c-col-qty-k">
      <col class="c-col-qty-p">
      <col class="c-col-extra-k">
      <col class="c-col-extra-p">
      <col class="c-col-price-ck">
      <col class="c-col-price-ci">
      <col class="c-col-price-pk">
      <col class="c-col-price-pi">
      <col class="c-col-disc">
      <col class="c-col-tax">
      <col class="c-col-total">
    </colgroup>
    <thead>
      <tr>
        <th class="c-h" rowspan="2">رقم المادة</th>
        <th class="c-h" rowspan="2">الباركود</th>
        <th class="c-name-h" rowspan="2">اسم المادة</th>
        <th class="c-h c-group" colspan="2">الكمية</th>
        <th class="c-h c-group" colspan="2">مجاني</th>
        <th class="c-h c-group" colspan="2">سعر الكرتونة</th>
        <th class="c-h c-group" colspan="2">سعر القطعة</th>
        <th class="c-h" rowspan="2">الخصم</th>
        <th class="c-h" rowspan="2">نسبة الضريبة</th>
        <th class="c-h" rowspan="2">الإجمالي</th>
      </tr>
      <tr class="co-print-subhead">
        <th class="c-h c-sub">كرتونة</th>
        <th class="c-h c-sub">قطعة</th>
        <th class="c-h c-sub">كرتونة</th>
        <th class="c-h c-sub">قطعة</th>
        <th class="c-h c-sub">غ.ش</th>
        <th class="c-h c-sub">شامل</th>
        <th class="c-h c-sub">غ.ش</th>
        <th class="c-h c-sub">شامل</th>
      </tr>
    </thead>
    <tbody>${body}</tbody>
  </table>`;
}

/** بناء HTML طباعة الطلب (للمعاينة أو PDF) */
async function buildOrderPrintHtml(req, orderId) {
  await ensurePrintBrand();
  const order = await svc.getOrder(orderId);
  if (!order) return null;

  const custLabel = String(order.customer_name || '').trim() || '—';
  const lines = Array.isArray(order.lines) ? order.lines : [];
  const discLinesTotal = lines.reduce((a, ln) => a + (Number(ln.discount_amount) || 0), 0);
  const hasLineDisc = lines.some(
    (ln) =>
      (Number(ln.discount_pct) || 0) > 0.000001 || (Number(ln.discount_amount) || 0) > 0.000001
  );
  const invDiscRaw = String(order.invoice_discount_input || '').trim();
  let hasInvDisc = false;
  if (invDiscRaw) {
    const stripped = invDiscRaw.replace(/%/g, '').replace(/,/g, '').trim();
    const n = Number(stripped);
    hasInvDisc = Number.isFinite(n) ? Math.abs(n) > 0.000001 : invDiscRaw !== '0' && invDiscRaw !== '0.000';
  }
  const showDisc = hasLineDisc || hasInvDisc || discLinesTotal > 0.000001;
  const invDiscLabel = invDiscRaw || fmtAmt(0);
  const statusLabel = order.is_approved ? 'معتمد' : 'مسودة';
  const linesTableHtml = orderLinesPrintTableHtml(lines);

  const discSumRows = showDisc
    ? `<tr>
                <td class="lbl">خصم الطلب</td>
                <td class="val" dir="ltr">${esc(invDiscLabel)}</td>
              </tr>
              <tr>
                <td class="lbl">مجموع الخصم</td>
                <td class="val" dir="ltr">${esc(fmtAmt(discLinesTotal))}</td>
              </tr>`
    : '';

  const sumsBlock = `<div class="inv-v1-sumwrap">
            <table class="inv-v1-sum">
              ${discSumRows}
              <tr>
                <td class="lbl">المجموع بدون ضريبة</td>
                <td class="val" dir="ltr">${esc(fmtAmt(order.subtotal))}</td>
              </tr>
              <tr>
                <td class="lbl">مجموع الضريبة</td>
                <td class="val" dir="ltr">${esc(fmtAmt(order.tax_amount))}</td>
              </tr>
              <tr class="grand">
                <td class="lbl">الإجمالي</td>
                <td class="val" dir="ltr">${esc(fmtAmt(order.total))}</td>
              </tr>
            </table>
            ${
              order.notes
                ? `<div class="inv-v1-notes"><span>ملاحظات:</span> ${esc(order.notes)}</div>`
                : ''
            }
          </div>`;

  const contentHtml = `
      <div class="inv-v1 inv-v1--draft inv-v1--order" dir="rtl">
        <div class="inv-v1-top">
          <div class="inv-v1-meta">
            <div><span>رقم الطلب:</span> <strong dir="ltr">${esc(order.order_no || '—')}</strong></div>
            <div><span>التاريخ:</span> <strong dir="ltr">${esc(isoToDmy(order.order_date))}</strong></div>
            <div><span>العميل:</span> <strong>${esc(custLabel)}</strong></div>
            <div><span>الحالة:</span> <strong>${esc(statusLabel)}</strong></div>
            <div><span>النوع:</span> <strong>${esc(order.payment_type === 'cash' ? 'نقدي' : 'ذمم')}</strong></div>
            <div><span>المندوب:</span> <strong>${esc(order.sales_rep_name || '—')}</strong></div>
            <div><span>المستودع:</span> <strong>${esc(order.warehouse_name || '—')}</strong></div>
            ${
              order.delivery_date
                ? `<div><span>تاريخ التسليم:</span> <strong dir="ltr">${esc(isoToDmy(order.delivery_date))}</strong></div>`
                : ''
            }
          </div>
          <div class="inv-v1-title-block">
            <h1 class="inv-v1-title">طلب شراء عميل</h1>
          </div>
        </div>

        ${linesTableHtml}

        <div class="inv-v1-foot">
          ${sumsBlock}
          <div class="inv-v1-sign">
            <div class="inv-v1-sign-label">توقيع مدير المبيعات</div>
            <div class="inv-v1-sign-line"></div>
          </div>
        </div>
      </div>`;

  const html = await renderStandalonePrintPage({
    user: req.session.user,
    documentTitle: 'طلب شراء عميل',
    backHref: `/sales/orders/${order.id}`,
    contentHtml,
    autoPrint: false,
    printMode: 'sheet',
    theme: 'invoice-v1',
    pageSize: 'landscape',
  });
  return { order, html, landscape: true };
}

/** طباعة طلب شراء عميل — نفس شكل فاتورة المبيعات مع محتوى الطلب */
async function renderOrderPrint(req, res, orderId) {
  const built = await buildOrderPrintHtml(req, orderId);
  if (!built) return res.status(404).send('الطلب غير موجود');
  res.send(built.html);
}

/** PDF عبر wkhtmltopdf */
async function renderOrderPdf(req, res, orderId) {
  const built = await buildOrderPrintHtml(req, orderId);
  if (!built) return res.status(404).send('الطلب غير موجود');
  try {
    const buf = await wkhtml.htmlToPdf(built.html, { landscape: !!built.landscape });
    const no = String((built.order && built.order.order_no) || orderId).replace(/[^\w.-]+/g, '_');
    wkhtml.sendPdf(res, buf, `order-${no}.pdf`);
  } catch (e) {
    console.error('order pdf', e);
    const msg = e && e.code === 'WKHTML_MISSING'
      ? 'wkhtmltopdf غير مثبت على السيرفر'
      : (e.message || 'تعذر إنشاء PDF');
    res.status(500).send(msg);
  }
}

async function renderForm(req, res, orderId) {
  const user = req.session.user;
  if (!canEdit(user) && (!orderId || !canView(user))) {
    return res.status(403).send('ممنوع');
  }

  const lookups = await svc.lookups();
  const order = orderId ? await svc.getOrder(orderId) : null;
  if (orderId && !order) {
    return res.status(404).send(
      renderApp({
        user,
        title: 'غير موجود',
        bodyHtml: `<div class="si-stage">${esc('الطلب غير موجود')}</div>`,
        bodyClass: 'si-2027',
        mainClass: 'main si-main',
        css: ['/assets/css/sales-2027.css'],
      })
    );
  }

  const isNew = !order;
  const locked = !!(order && order.is_approved);
  const caps = toolbarCaps(user, order || { id: 0, is_approved: false });
  const nav = await svc.browseNeighbors(order ? order.id : 0);

  const initial = {
    id: order ? order.id : 0,
    order_no: order ? order.order_no : '',
    order_date: isoDate(order ? order.order_date : todayIso()),
    customer_id: order ? order.customer_id : 0,
    customer_label: order
      ? String(order.customer_name || '').trim() || String(order.customer_code || '').trim()
      : '',
    use_wholesale_price: order ? (Number(order.use_wholesale_price) === 1 ? 1 : 0) : 1,
    sales_rep_id: order ? order.sales_rep_id : null,
    warehouse_id: order ? order.warehouse_id : lookups.warehouses[0]?.id || '',
    payment_type: order && order.payment_type === 'cash' ? 'cash' : 'credit',
    notes: order ? order.notes : '',
    delivery_date: order && order.delivery_date ? String(order.delivery_date).slice(0, 10) : '',
    invoice_discount: order ? order.invoice_discount_input : '',
    is_approved: locked,
    status_label: order ? order.status_label : 'مسودة',
    oracle_v_num: order ? Number(order.oracle_v_num || 0) : 0,
    oracle_vyear: order ? Number(order.oracle_vyear || 0) : 0,
    prev_id: nav.prev_id || 0,
    next_id: nav.next_id || 0,
    first_id: nav.first_id || 0,
    last_id: nav.last_id || 0,
    lines:
      order && order.lines.length
        ? order.lines
        : [
            {
              item_id: 0,
              item_code: '',
              item_sku: '',
              item_barcode: '',
              name_ar: '',
              qty: '',
              qty_extra: '',
              unit_price: 0,
              discount_pct: '',
              tax_rate_percent: lookups.default_tax,
            },
          ],
    defaults: {
      tax: lookups.default_tax,
      tax_rates: lookups.tax_rates || [],
      warehouses: lookups.warehouses,
      sales_reps: lookups.sales_reps,
    },
    caps,
    can_approve: canApprove(user),
    can_delete: caps.canDelete,
    can_post_oracle: !!caps.allowPostOracle,
    can_unpost_oracle: !!caps.allowUnpostOracle,
  };

  const whOpts =
    `<option value="">— اختر المستودع —</option>` +
    (lookups.warehouses || [])
      .map((w) => {
        // رقم/رمز المستودع + الاسم فقط (من شاشة المستودعات)
        const code = String(w.code || '').trim();
        const name = String(w.name_ar || '').trim();
        const full = code && name ? `${code} — ${name}` : name || code || String(w.id || '');
        const short = name || code || full;
        const selected = Number(initial.warehouse_id) === Number(w.id);
        const shown = selected ? short : full;
        return `<option value="${w.id}" data-label-full="${esc(full)}" data-label-short="${esc(short)}"${
          selected ? ' selected' : ''
        }>${esc(shown)}</option>`;
      })
      .join('');

  const repOpts =
    `<option value="">— اختر المندوب —</option>` +
    (lookups.sales_reps || [])
      .map((r) => {
        const code = String(r.code || '').trim();
        const name = String(r.name_ar || '').trim();
        const full = code ? `${code} — ${name}` : name;
        const short = name || full;
        const selected = Number(initial.sales_rep_id) === Number(r.id);
        // عند الاختيار نعرض الاسم فقط؛ عند فتح القائمة الرقم + الاسم
        const shown = selected ? short : full;
        return `<option value="${r.id}" data-label-full="${esc(full)}" data-label-short="${esc(short)}"${
          selected ? ' selected' : ''
        }>${esc(shown)}</option>`;
      })
      .join('');

  const docCls = locked ? 'is-approved' : initial.order_no || (order && order.id) ? 'is-saved' : '';
  const titleKeys =
    '<span class="co-title-keys" role="group" aria-label="اختصارات لوحة المفاتيح">' +
    '<span class="si-key-hint" title="سطر بند جديد"><kbd class="si-field-key">F2</kbd><span class="si-key-desc">سطر</span></span>' +
    '<span class="si-key-hint" title="قائمة المواد"><kbd class="si-field-key">F3</kbd><span class="si-key-desc">مواد</span></span>' +
    '<span class="si-key-hint" title="حذف بند المادة"><kbd class="si-field-key">F4</kbd><span class="si-key-desc">حذف</span></span>' +
    '<span class="si-key-hint" title="حفظ"><kbd class="si-field-key">F10</kbd><span class="si-key-desc">حفظ</span></span>' +
    '<span class="si-key-hint" title="بحث عميل"><kbd class="si-field-key">F7</kbd><span class="si-key-desc">عميل</span></span>' +
    '</span>';
  const titleMetaHtml = titleKeys;

  const bodyHtml = `
    <div class="si-stage si-stage--toolbar-first co-ora-skin co-inv-layout" id="co-ora-root">
      <div class="co-sticky-chrome" id="co-sticky-chrome">
      ${toolbarHtml(caps, initial)}

      <div class="oracle-rec-canvas co-ora-canvas co-ora-canvas--head">
      <section class="si-surface oracle-rec-block co-meta-sticky-block">
        <div class="si-surface-head oracle-rec-block-caption">
          <h2>بيانات الطلب</h2>
        </div>
        <div class="si-meta si-meta--invoice si-meta--order oracle-rec-fields">
          <label class="si-f si-f--docno si-f--docno-meta">
            <span class="si-f-head">رقم السند</span>
            <div class="si-docno-row co-docno-highlight" dir="ltr">
              <button type="button" class="si-btn si-docno-btn" id="co_prev" title="السابق — ↑ / ←">‹</button>
              <input class="si-field si-field--mono si-docno-input ${docCls}" id="co_no" type="text" value="${esc(
    initial.order_no || ''
  )}" readonly placeholder="" dir="ltr"
                     title="↑/← السابق · ↓/→ التالي · اكتب الرقم ثم Enter للبحث">
              <button type="button" class="si-btn si-docno-btn" id="co_next" title="التالي — ↓ / →">›</button>
            </div>
          </label>
          <label class="si-f si-f--date">
            <span class="si-f-head">التاريخ</span>
            <input class="si-field si-field--mono" id="co_date" type="date" value="${esc(initial.order_date)}" ${locked ? 'readonly' : ''} data-nav="1">
          </label>
          <label class="si-f si-f--rep">
            <span class="si-f-head">المندوب *</span>
            <select class="si-field" id="co_rep" ${locked ? 'disabled' : ''} required data-nav="1">${repOpts}</select>
          </label>
          <label class="si-f si-f--cust">
            <span class="si-f-head">
              العميل
              <span class="si-key-hint" title="اختيار عميل"><kbd class="si-field-key">F7</kbd><span class="si-key-desc">بحث عميل</span></span>
            </span>
            <div class="si-cust-wrap">
              <input type="hidden" id="co_customer_id" value="${initial.customer_id || ''}">
              <input class="si-field" id="co_customer" type="search" placeholder="ابحث بالاسم أو الرمز…"
                     value="${esc(initial.customer_label)}" autocomplete="off" ${locked ? 'readonly' : ''} data-nav="1"
                     data-hx-require-rep="1" title="يظهر فقط العملاء المربوطون بالمندوب المختار">
              <div class="si-suggest" id="cust_suggest" hidden></div>
            </div>
          </label>
          <label class="si-f si-f--wh">
            <span class="si-f-head">المستودع</span>
            <select class="si-field" id="co_wh" ${locked ? 'disabled' : ''} data-nav="1">
              ${whOpts}
            </select>
          </label>
          <label class="si-f si-f--pay">
            <span class="si-f-head">النوع</span>
            <select class="si-field" id="co_pay" ${locked ? 'disabled' : ''} data-nav="1">
              <option value="credit" data-label-full="1 — ذمم" data-label-short="ذمم"${initial.payment_type === 'credit' ? ' selected' : ''}>${initial.payment_type === 'credit' ? 'ذمم' : '1 — ذمم'}</option>
              <option value="cash" data-label-full="2 — نقدي" data-label-short="نقدي"${initial.payment_type === 'cash' ? ' selected' : ''}>${initial.payment_type === 'cash' ? 'نقدي' : '2 — نقدي'}</option>
            </select>
          </label>
        </div>
      </section>
      </div><!-- /.co-ora-canvas--head -->
      </div><!-- /#co-sticky-chrome -->

      <div class="oracle-rec-canvas co-ora-canvas co-ora-canvas--body">
      <section class="si-surface oracle-rec-block">
        <div class="si-lines-wrap oracle-rec-grid-wrap">
          <table class="si-lines si-lines--co oracle-rec-grid" id="co-lines">
            ${coLinesColgroup()}
            <thead>
              <tr class="co-lines-head co-lines-head--group">
                <th rowspan="2">#</th>
                <th rowspan="2">رقم المادة</th>
                <th rowspan="2">الباركود</th>
                <th rowspan="2">اسم المادة</th>
                <th rowspan="2" class="co-unit-head">التعبئة</th>
                <th colspan="2" class="co-group-head">الكمية</th>
                <th colspan="2" class="co-group-head">مجاني</th>
                <th colspan="2" class="co-group-head">السعر</th>
                <th rowspan="2">خصم %</th>
                <th rowspan="2">ضريبة %</th>
                <th rowspan="2">الصافي</th>
                <th rowspan="2">الإجمالي</th>
                <th rowspan="2" class="si-col-del" title="حذف">حذف</th>
              </tr>
              <tr class="co-lines-head co-lines-head--units">
                <th class="co-unit-sub" title="كرتونة">كرتونة</th>
                <th class="co-unit-sub" title="قطعة">قطعة</th>
                <th class="co-unit-sub" title="كرتونة">كرتونة</th>
                <th class="co-unit-sub" title="قطعة">قطعة</th>
                <th class="co-unit-sub" title="كرتونة">كرتونة</th>
                <th class="co-unit-sub" title="قطعة">قطعة</th>
              </tr>
            </thead>
            <tbody id="co-lines-body"></tbody>
          </table>
        </div>
        <div class="si-doc-foot oracle-rec-fields oracle-rec-fields-second">
          <div class="si-totals">
            <label>خصم الطلب
              <input class="si-field" id="co_discount" type="text" value="${esc(initial.invoice_discount)}"
                     placeholder="10 أو 10%" ${locked ? 'readonly' : ''}>
            </label>
            <div class="si-tot-row"><span>المجموع بدون ضريبة</span><strong id="sum_sub" dir="ltr">0.000</strong></div>
            <div class="si-tot-row"><span>مجموع الضريبة</span><strong id="sum_tax" dir="ltr">0.000</strong></div>
            <div class="si-tot-row si-tot-grand"><span>الإجمالي</span><strong id="sum_grand" dir="ltr">0.000</strong></div>
          </div>
          <div class="si-notes" style="display:flex;flex-direction:column;gap:.55rem">
            <label>تاريخ التسليم
              <input class="si-field si-field--mono" id="co_delivery_date" type="date"
                     value="${esc(initial.delivery_date || '')}" dir="ltr" ${locked ? 'readonly' : ''}>
            </label>
            <label>ملاحظات
              <textarea id="co_notes" rows="2" ${locked ? 'readonly' : ''} placeholder="اختياري…">${esc(initial.notes)}</textarea>
            </label>
          </div>
        </div>
      </section>
      </div><!-- /.co-ora-canvas--body -->

      ${
        caps.allowPostOracle
          ? `
      <div id="co-batch-modal" class="co-batch-modal" hidden aria-hidden="true">
        <div class="co-batch-panel" role="dialog" aria-labelledby="co-batch-title">
          <div class="co-batch-head">
            <h3 id="co-batch-title">ترحيل الكميات</h3>
            <p id="co-batch-sub" class="muted" hidden></p>
          </div>
          <div class="co-batch-body-wrap">
            <table class="co-batch-table co-batch-table--alloc">
              <thead>
                <tr>
                  <th>#</th>
                  <th>المادة</th>
                  <th>الفئة</th>
                  <th>الكمية</th>
                  <th>مجاني</th>
                  <th>من التشغيلة</th>
                  <th>التشغيلة</th>
                  <th>الرصيد</th>
                </tr>
              </thead>
              <tbody id="co-batch-rows"></tbody>
            </table>
          </div>
          <div class="co-batch-foot">
            <span id="co-batch-status" class="co-batch-status" aria-live="polite"></span>
            <button type="button" id="co-batch-cancel" class="si-btn">إلغاء</button>
            <button type="button" id="co-batch-confirm" class="si-btn si-tb--post">ترحيل الكميات</button>
          </div>
        </div>
      </div>`
          : ''
      }
    </div>
    <script type="application/json" id="co-initial">${JSON.stringify(initial).replace(/</g, '\\u003c')}</script>
  `;


  res.send(
    renderApp({
      user,
      title: isNew ? 'طلب شراء عميل' : `طلب شراء عميل ${initial.order_no || ''}`.trim(),
      bodyHtml,
      bodyClass: 'si-2027 co-ora-body',
      mainClass: 'main si-main',
      activePath: isNew ? '/sales/orders/new' : '/sales/orders/' + Number(initial.id || 0),
      screenCode: 'sales_customer_orders',
      titleMeta: titleMetaHtml,
      /* للرجوع: احذف customer-order-ora.css واسترجع customerOrdersRoutes.js.bak */
      css: [
        '/assets/css/sales-2027.css',
        '/assets/css/customer-order-doc.css',
        '/assets/css/customer-order-ora.css',
      ],
      js: ['/assets/js/doc-nav.js', '/assets/js/hx-offers-client.js', '/assets/js/customer-order.js'],
    })
  );
}

router.get('/sales/orders/entry', (req, res) => {
  const id = Number(req.query.id || 0);
  if (id > 0) return res.redirect('/sales/orders/' + id);
  return res.redirect('/sales/orders/new');
});

router.get('/sales/orders/new', async (req, res) => {
  try {
    if (!canEdit(req.session.user)) {
      return res.status(403).send('ممنوع');
    }
    await renderForm(req, res, 0);
  } catch (e) {
    console.error(e);
    res.status(500).send('Error: ' + e.message);
  }
});

router.get('/sales/orders/:id/print', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id) return res.status(404).send('الطلب غير موجود');
    await renderOrderPrint(req, res, id);
  } catch (e) {
    console.error(e);
    res.status(500).send(e.message || 'خطأ');
  }
});

router.get('/sales/orders/:id/pdf', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id) return res.status(404).send('الطلب غير موجود');
    await renderOrderPdf(req, res, id);
  } catch (e) {
    console.error(e);
    res.status(500).send(e.message || 'خطأ');
  }
});

router.get('/sales/orders/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id) return res.redirect('/sales/orders');
    await renderForm(req, res, id);
  } catch (e) {
    console.error(e);
    res.status(500).send('Error: ' + e.message);
  }
});

/* ── APIs ── */
router.get('/api/sales/customer-orders/by-no', async (req, res) => {
  try {
    const id = await svc.findOrderIdByNo(req.query.no);
    if (!id) return res.status(404).json({ ok: false, error: 'لم يُعثر على طلب بهذا الرقم' });
    res.json({ ok: true, id });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/sales/customer-orders/customers', async (req, res) => {
  try {
    const salesRepId = Number(req.query.sales_rep_id || 0) || 0;
    if (salesRepId < 1) {
      return res.json({ ok: true, rows: [], need_rep: true });
    }
    const rows = await invSvc.searchCustomers(String(req.query.q || ''), 80, {
      salesRepId,
      requireRep: true,
    });
    res.json({ ok: true, rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/sales/customer-orders/items', async (req, res) => {
  try {
    const asked = Number(req.query.limit || 0);
    const rows = await invSvc.searchItems(String(req.query.q || ''), asked > 0 ? asked : 500, {
      cat: String(req.query.cat || req.query.category || ''),
    });
    res.json({ ok: true, rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/sales/customer-orders/item-categories', async (req, res) => {
  try {
    const rows = await invSvc.listItemCategoriesOracle();
    res.json({ ok: true, rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/sales/customer-orders/lookups', async (req, res) => {
  try {
    const data = await svc.lookups();
    res.json({ ok: true, ...data });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** رصيد المدين/الدائن + الشيكات قيد التحصيل (Oracle) عند اختيار العميل */
router.get('/api/sales/customer-orders/customer-ar', async (req, res) => {
  try {
    const customerId = Number(req.query.customer_id || req.query.id || 0);
    const data = await svc.getCustomerArSummary(customerId);
    data.statement_url = oracleStatementUrl(req.session.user, customerId, data);
    res.json(data);
  } catch (e) {
    res.status(500).json({ ok: false, message: e.message || 'خطأ' });
  }
});

router.get('/api/sales/customer-orders/:id', async (req, res) => {
  try {
    const order = await svc.getOrder(req.params.id);
    if (!order) return res.status(404).json({ ok: false, error: 'not_found' });
    res.json({ ok: true, order });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/customer-orders', async (req, res) => {
  try {
    if (!canEdit(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية حفظ.' });
    }
    const result = await svc.saveOrder(req.body || {}, req.session.user.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/customer-orders/:id/approve', async (req, res) => {
  try {
    if (!canApprove(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية اعتماد.' });
    }
    const result = await svc.setApproved(req.params.id, true, req.session.user.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/customer-orders/:id/unapprove', async (req, res) => {
  try {
    if (!canUnapprove(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية فك الاعتماد.' });
    }
    const result = await svc.setApproved(req.params.id, false, req.session.user.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/customer-orders/:id/oracle-batches', async (req, res) => {
  try {
    if (!canPostOracle(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية ترحيل إلى Oracle.' });
    }
    const catPicks = Array.isArray(req.body?.cat_picks) ? req.body.cat_picks : [];
    const needOverrides = Array.isArray(req.body?.qty_overrides)
      ? req.body.qty_overrides
      : Array.isArray(req.body?.need_overrides)
        ? req.body.need_overrides
        : [];
    const result = await svc.fetchOracleBatches(req.params.id, {
      cat_picks: catPicks,
      need_overrides: needOverrides,
      qty_overrides: needOverrides,
    });
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/customer-orders/:id/unpost-oracle', async (req, res) => {
  try {
    if (!canUnpostOracle(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية إلغاء ترحيل Oracle.' });
    }
    const result = await svc.unpostOrderFromOracle(req.params.id, req.session.user.id);
    if (!result.ok) {
      return res.status(400).json({
        ...result,
        error: result.error || result.message || 'فشل إلغاء ترحيل Oracle.',
      });
    }
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/sales/customer-orders/:id/oracle-status', async (req, res) => {
  try {
    if (!canView(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية.' });
    }
    const result = await svc.checkOracleInvoiceStatus(req.params.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/customer-orders/:id/oracle-orphan-cleanup', async (req, res) => {
  try {
    if (!canUnpostOracle(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية إلغاء ربط Oracle.' });
    }
    const doDelete = !!(req.body && (req.body.delete_order === true || req.body.delete_order === 1 || req.body.delete_order === '1'));
    if (doDelete) {
      if (!canUnapprove(req.session.user)) {
        return res.status(403).json({ ok: false, error: 'لا صلاحية فك الاعتماد قبل حذف الطلب.' });
      }
      if (!canDeleteOrder(req.session.user)) {
        return res.status(403).json({ ok: false, error: 'لا صلاحية حذف الطلب.' });
      }
    }
    const result = await svc.cleanupOrphanOracleLink(req.params.id, req.session.user.id, {
      deleteOrder: doDelete,
    });
    if (!result.ok) {
      return res.status(400).json({
        ...result,
        error: result.error || result.message || 'فشل الإجراء.',
      });
    }
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/customer-orders/:id/post-oracle', async (req, res) => {
  try {
    if (!canPostOracle(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية ترحيل إلى Oracle.' });
    }
    const dry = String(req.query.dry || req.body?.dry || '') === '1';
    const batchPicks = Array.isArray(req.body?.batch_picks) ? req.body.batch_picks : [];
    const needOverrides = Array.isArray(req.body?.qty_overrides)
      ? req.body.qty_overrides
      : Array.isArray(req.body?.need_overrides)
        ? req.body.need_overrides
        : [];
    const result = await svc.postOrderToOracle(
      req.params.id,
      req.session.user.id,
      dry,
      batchPicks,
      needOverrides
    );
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/customer-orders/:id/delete', async (req, res) => {
  try {
    if (!canDeleteOrder(req.session.user)) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية حذف.' });
    }
    const result = await svc.deleteOrder(req.params.id, req.session.user && req.session.user.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;
