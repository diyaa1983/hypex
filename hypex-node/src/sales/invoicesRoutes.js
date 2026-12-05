'use strict';

const express = require('express');
const auth = require('../auth');
const svc = require('./invoicesService');
const { renderApp, phpUrl, embedUrl } = require('../lib/layout');
const { esc, fmtAmt, isoToDmy, todayIso } = require('../lib/html');
const ui = require('../lib/salesUi');
const { PRINT_ICON_SVG, PDF_ICON_SVG, EXCEL_ICON_SVG, LIST_ICON_SVG } = require('../lib/toolbarIcons');
const config = require('../config');
const { ensurePrintBrand, renderStandalonePrintPage, sendStandalonePdf, invoiceV1LinesTableHtml } = require('../lib/printBrand');

const router = express.Router();

function canAccess(user) {
  return (
    auth.userCan(user, 'sales_invoices') ||
    auth.userCan(user, 'sales_invoices_list') ||
    user.is_admin
  );
}

function canAction(user, code) {
  return user.is_admin || auth.userCan(user, code);
}

function requireSales(req, res, next) {
  if (!canAccess(req.session.user)) {
    if (req.path.startsWith('/api/')) {
      return res.status(403).json({ ok: false, error: 'ليس لديك صلاحية فواتير المبيعات' });
    }
    return res.status(403).send(
      renderApp({
        user: req.session.user,
        title: 'ممنوع',
        bodyHtml:
          '<div class="panel"><div class="panel-head"><h2>ليس لديك صلاحية فواتير المبيعات</h2></div></div>',
      })
    );
  }
  next();
}

router.use((req, res, next) => {
  const p = req.path || '';
  const ok =
    p.startsWith('/sales/invoices') ||
    p.startsWith('/api/sales/invoices') ||
    p.startsWith('/api/sales/lookups') ||
    p === '/api/customers' ||
    p.startsWith('/api/customers?') ||
    p === '/api/items' ||
    p.startsWith('/api/items?');
  if (!ok) return next('router');
  return auth.requireAuth(req, res, (err) => {
    if (err) return next(err);
    return requireSales(req, res, next);
  });
});

function toolbarCaps(user, inv) {
  const posted = !!(inv && inv.is_posted);
  const hasId = !!(inv && inv.id);
  const allowPost = canAction(user, 'action_post_sales_invoice');
  const allowUnpost = canAction(user, 'action_unpost_sales_invoice');
  const allowDelete = canAction(user, 'action_delete_sales_invoice');
  const allowArchive = canAction(user, 'action_archive_sales_invoice');
  const allowEinvoice =
    canAction(user, 'sales_send_einvoice') || canAction(user, 'action_post_sales_invoice');
  return {
    canSave: !posted,
    canPost: !posted && hasId && allowPost,
    canUnpost: posted && allowUnpost,
    canDelete: hasId && !posted && allowDelete,
    canEinvoice: posted && allowEinvoice,
    canArchive: hasId && allowArchive,
    canPrint: hasId,
    canPdf: hasId,
    canExcel: hasId,
    canEmail: hasId,
    // صلاحيات مستقلة عن وجود id — لتفعيل الأزرار فوراً بعد الحفظ بدون إعادة تحميل
    allowPost,
    allowUnpost,
    allowDelete,
    allowArchive,
    allowEinvoice,
  };
}

function invStatusBadgeHtml(posted) {
  const ico = (d) =>
    `<svg class="co-doc-status__ico" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="currentColor" d="${d}"/></svg>`;
  if (posted) {
    return (
      `<span class="co-doc-status co-doc-status--approved" id="si-doc-status" data-status="posted" title="مرحّلة — قراءة فقط" role="status" aria-live="polite">` +
      ico('M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-1.1 14.3-3.5-3.5 1.4-1.4 2.1 2.1 4.6-4.6 1.4 1.4-6 6z') +
      `<span class="co-doc-status__txt">مرحّلة</span></span>`
    );
  }
  return (
    `<span class="co-doc-status co-doc-status--draft" id="si-doc-status" data-status="draft" title="مسودة" role="status" aria-live="polite">` +
    ico('M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm1 7V3.5L19.5 9H15zM8 13h8v2H8v-2zm0 4h5v2H8v-2z') +
    `<span class="co-doc-status__txt">مسودة</span></span>`
  );
}

function toolbarHtml(caps, inv) {
  const id = inv && inv.id ? Number(inv.id) : 0;
  const posted = !!(inv && inv.is_posted);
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
  const d = (on) => (on ? '1' : '0');
  const icoNew = svgIco('<path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/>');
  const icoSave = svgIco(
    '<path fill="currentColor" d="M17 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7l-4-4zm-5 16a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm3-10H5V5h10v4z"/>'
  );
  const icoPost = svgIco(
    '<path fill="currentColor" d="M9.2 16.6 4.8 12.2l1.4-1.4 3 3 8.6-8.6 1.4 1.4-10 10z"/>'
  );
  const icoUnpost = svgIco(
    '<path fill="currentColor" d="M12 5v2.2a4.8 4.8 0 1 1-3.4 1.4L6.5 6.5A7.5 7.5 0 1 0 12 4.5V2l4 3.5L12 9V5z"/>'
  );
  const icoDelete = svgIco(
    '<path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/>'
  );
  const icoArchive = svgIco(
    '<path fill="currentColor" d="M20 6h-8l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm0 12H4V8h16v10z"/>'
  );
  const icoEmail = svgIco(
    '<path fill="currentColor" d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 4-8 5L4 8V6l8 5 8-5v2z"/>'
  );
  const icoEinv = svgIco(
    '<path fill="currentColor" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm1 7V3.5L19.5 9H15zM8 13h8v2H8v-2zm0 4h6v2H8v-2z"/>'
  );

  return `
    <div class="si-cmd si-doc-toolbar co-unified-bar" id="si-doc-bar" role="toolbar" aria-label="إجراءات الفاتورة"
         data-invoice-id="${id}" data-posted="${posted ? '1' : '0'}"
         data-allow-post="${d(caps.allowPost)}" data-allow-unpost="${d(caps.allowUnpost)}"
         data-allow-delete="${d(caps.allowDelete)}" data-allow-archive="${d(caps.allowArchive)}"
         data-allow-einvoice="${d(caps.allowEinvoice)}">
      <div class="si-tb-group si-tb-group--actions" role="group" aria-label="إجراءات الفاتورة">
        ${b('si-new', 'جديد', 'si-tb--new', false, ' title="فاتورة جديدة"', icoNew)}
        ${b('si-save', 'حفظ', 'si-tb--save', !caps.canSave, ' data-hx-save="1" title="حفظ — F10"', icoSave)}
        ${b('si-post', 'ترحيل', 'si-tb--post', !caps.canPost && !(caps.canSave && !id), ' title="ترحيل"', icoPost)}
        ${b('si-unpost', 'فك الترحيل', 'si-tb--unpost', !caps.canUnpost, ' title="فك الترحيل"', icoUnpost)}
        ${b('si-archive', 'أرشيف', 'si-tb--ghost', !caps.canArchive, ' title="أرشيف"', icoArchive)}
        ${b('si-email', 'Email', 'si-tb--ghost', !caps.canEmail, ' title="إرسال بريد"', icoEmail)}
        ${b('si-einvoice', 'الفوترة', 'si-tb--oracle', !caps.canEinvoice, ' title="الفوترة الإلكترونية"', icoEinv)}
        ${b('si-delete', 'حذف', 'si-tb--danger', !caps.canDelete, ' data-hx-delete="1" title="حذف الفاتورة"', icoDelete)}
      </div>
      <div class="si-tb-group si-tb-group--status">
        ${invStatusBadgeHtml(posted)}
        <span class="si-doc-screen-badge" id="si-screen-badge" hidden></span>
        <span class="si-msg" id="si-msg"></span>
      </div>
      <div class="si-tb-group si-tb-group--export" role="group" aria-label="طباعة وتصدير">
        ${iconBtn('si-search', 'قائمة الفواتير', 'si-tb--list', false, LIST_ICON_SVG)}
        ${iconBtn('si-print', 'طباعة', 'si-tb--print', !caps.canPrint, PRINT_ICON_SVG)}
        ${iconBtn('si-excel', 'تصدير إلى Excel', 'si-tb--excel', !caps.canExcel, EXCEL_ICON_SVG)}
        ${iconBtn('si-pdf', 'PDF', 'si-tb--pdf', !caps.canPdf, PDF_ICON_SVG)}
      </div>
    </div>`;
}

/** شاشة فاتورة المبيعات — القائمة منفصلة في /sales/documents */
router.get('/sales/invoices', (req, res) => {
  res.redirect(302, '/sales/invoices/new');
});

/** صورة QR من حقل الفوترة (نص / رابط / base64) — null إن غير مرسلة */
function einvQrImageSrc(einvQr) {
  const qr = String(einvQr || '').trim();
  if (!qr) return null;
  if (qr.startsWith('data:') || qr.startsWith('http://') || qr.startsWith('https://')) return qr;
  if (qr.startsWith('iVBORw0KGgo')) return 'data:image/png;base64,' + qr;
  if (qr.startsWith('/9j/')) return 'data:image/jpeg;base64,' + qr;
  return (
    'https://api.qrserver.com/v1/create-qr-code/?size=140x140&format=png&margin=4&ecc=H&data=' +
    encodeURIComponent(qr)
  );
}

/** طباعة فاتورة البيع — شكل فوترة مبيعات كلاسيكي */
router.get('/sales/invoices/:id/print', async (req, res) => {
  try {
    await ensurePrintBrand();
    const inv = await svc.getInvoice(req.params.id);
    if (!inv) return res.status(404).send('الفاتورة غير موجودة');

    const payLabel = inv.payment_type === 'cash' ? 'نقدي' : 'ذمم';
    // اسم العميل فقط دون الرمز
    const custLabel = String(inv.customer_name || '').trim() || '—';

    const einvSent = !!inv.einv_sent;
    const qrSrc = einvSent ? einvQrImageSrc(inv.einv_qr) : null;

    const lines = Array.isArray(inv.lines) ? inv.lines : [];
    const discLinesTotal = lines.reduce((a, ln) => a + (Number(ln.discount_amount) || 0), 0);
    const hasLineDisc = lines.some(
      (ln) =>
        (Number(ln.discount_pct) || 0) > 0.000001 || (Number(ln.discount_amount) || 0) > 0.000001
    );
    const invDiscRaw = String(inv.invoice_discount_input || '').trim();
    // أي خصم فاتورة غير فارغ/غير صفري يظهر
    let hasInvDisc = false;
    if (invDiscRaw) {
      const stripped = invDiscRaw.replace(/%/g, '').replace(/,/g, '').trim();
      const n = Number(stripped);
      hasInvDisc = Number.isFinite(n) ? Math.abs(n) > 0.000001 : invDiscRaw !== '0' && invDiscRaw !== '0.000';
    }
    const showDisc = hasLineDisc || hasInvDisc || discLinesTotal > 0.000001;
    const invDiscLabel = invDiscRaw || fmtAmt(0);
    const linesTableHtml = invoiceV1LinesTableHtml(lines, fmtAmt, esc);

    const qrBlock =
      qrSrc
        ? `<div class="inv-v1-qr"><img src="${esc(qrSrc)}" width="120" height="120" alt="QR الفوترة"></div>`
        : '';

    const discSumRows = showDisc
      ? `<tr>
                <td class="lbl">خصم الفاتورة</td>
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
                <td class="val" dir="ltr">${esc(fmtAmt(inv.subtotal))}</td>
              </tr>
              <tr>
                <td class="lbl">مجموع الضريبة</td>
                <td class="val" dir="ltr">${esc(fmtAmt(inv.tax_amount))}</td>
              </tr>
              <tr class="grand">
                <td class="lbl">الإجمالي</td>
                <td class="val" dir="ltr">${esc(fmtAmt(inv.total))}</td>
              </tr>
            </table>
            ${
              inv.notes
                ? `<div class="inv-v1-notes"><span>ملاحظات:</span> ${esc(inv.notes)}</div>`
                : ''
            }
          </div>`;

    const contentHtml = `
      <div class="inv-v1${einvSent ? ' inv-v1--einv' : ' inv-v1--draft'}" dir="rtl">
        <div class="inv-v1-top">
          <div class="inv-v1-meta">
            <div><span>رقم الفاتورة:</span> <strong dir="ltr">${esc(inv.invoice_no || '—')}</strong></div>
            <div><span>التاريخ:</span> <strong dir="ltr">${esc(isoToDmy(inv.invoice_date))}</strong></div>
            <div><span>العميل:</span> <strong>${esc(custLabel)}</strong></div>
            <div><span>النوع:</span> <strong>${esc(payLabel)}</strong></div>
            <div><span>المندوب:</span> <strong>${esc(inv.sales_rep_name || '—')}</strong></div>
            <div><span>المستودع:</span> <strong>${esc(inv.warehouse_name || '—')}</strong></div>
          </div>
          <div class="inv-v1-title-block">
            <h1 class="inv-v1-title">فاتورة مبيعات</h1>
          </div>
          ${qrBlock}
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

    const autoPrint = false;

    const printOpts = {
      user: req.session.user,
      documentTitle: 'فاتورة مبيعات',
      backHref: `/sales/invoices/${inv.id}`,
      contentHtml,
      autoPrint,
      printMode: 'sheet',
      theme: 'invoice-v1',
      pageSize: 'landscape',
    };
    const wantPdf =
      String(req.query.pdf || '') === '1' ||
      String(req.query.format || '').toLowerCase() === 'pdf';
    if (wantPdf) {
      const no = String(inv.invoice_no || inv.id || 'invoice').replace(/[^\w.-]+/g, '_');
      await sendStandalonePdf(res, printOpts, `invoice-${no}.pdf`);
      return;
    }
    res.send(await renderStandalonePrintPage(printOpts));
  } catch (e) {
    console.error(e);
    res.status(500).send(e.message || 'خطأ');
  }
});

router.get('/sales/invoices/:id/pdf', (req, res) => {
  res.redirect(302, `/sales/invoices/${encodeURIComponent(req.params.id)}/print?pdf=1`);
});

/** نموذج جديد / تعديل */
router.get(['/sales/invoices/new', '/sales/invoices/:id'], async (req, res) => {
  try {
    const isNew = !req.params.id || req.params.id === 'new';
    let inv = null;
    if (!isNew) {
      inv = await svc.getInvoice(req.params.id);
      if (!inv) {
        return res.status(404).send('الفاتورة غير موجودة');
      }
    }

    const lookups = await svc.lookups();
    const caps = toolbarCaps(req.session.user, inv || { id: 0, is_posted: false });
    const nav = inv
      ? await svc.browseNeighbors(inv.id)
      : await svc.browseNeighbors(0);
    const initial = {
      id: inv ? inv.id : 0,
      invoice_no: inv ? inv.invoice_no : '',
      invoice_date: inv ? inv.invoice_date : todayIso(),
      customer_id: inv ? inv.customer_id : 0,
      customer_label: inv
        ? String(inv.customer_name || '').trim() || String(inv.customer_code || '').trim()
        : '',
      customer_email: inv ? inv.customer_email || '' : '',
      use_wholesale_price: inv ? Number(inv.use_wholesale_price) === 1 ? 1 : 0 : 1,
      sales_rep_id: inv ? inv.sales_rep_id : null,
      warehouse_id: inv ? inv.warehouse_id : lookups.warehouses[0]?.id || null,
      payment_type: inv ? inv.payment_type : 'credit',
      notes: inv ? inv.notes : '',
      invoice_discount: inv ? inv.invoice_discount_input : '',
      is_posted: inv ? inv.is_posted : false,
      prev_id: nav.prev_id || 0,
      next_id: nav.next_id || 0,
      first_id: nav.first_id || 0,
      last_id: nav.last_id || 0,
      caps,
      lines:
        inv && inv.lines.length
          ? inv.lines
          : [
              {
                item_id: 0,
                item_code: '',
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
        warehouses: lookups.warehouses,
        tax_rates: lookups.tax_rates,
        phpPostUrl: inv ? phpUrl('sales_invoices', '&id=' + inv.id) : phpUrl('sales_invoices'),
        phpBase: config.phpBaseUrl,
        archiveUrl: inv ? '/sales/invoices/' + inv.id + '/print' : '',
      },
    };

    const whOpts = lookups.warehouses
      .map(
        (w) =>
          `<option value="${w.id}"${
            Number(initial.warehouse_id) === Number(w.id) ? ' selected' : ''
          }>${esc(w.name_ar)}</option>`
      )
      .join('');

    const titleLine = initial.invoice_no
      ? `فاتورة ${esc(initial.invoice_no)}`
      : 'فاتورة مبيعات جديدة';
    const locked = !!initial.is_posted;

    const bodyHtml = `
      <div class="si-stage si-stage--toolbar-first co-ora-skin co-inv-layout" id="si-ora-root">
        <div class="co-sticky-chrome" id="si-sticky-chrome">
        ${toolbarHtml(caps, initial)}

        <div class="oracle-rec-canvas co-ora-canvas co-ora-canvas--head">
        <section class="si-surface oracle-rec-block co-meta-sticky-block">
          <div class="si-surface-head oracle-rec-block-caption">
            <h2>بيانات المستند</h2>
            <h1 class="si-doc-screen-title" id="si-screen-title" hidden>${titleLine}</h1>
          </div>
          <div class="si-meta si-meta--invoice si-meta--order oracle-rec-fields">
            <label class="si-f si-f--docno si-f--docno-meta">
              <span class="si-f-head">رقم الفاتورة</span>
              <div class="si-docno-row co-docno-highlight" dir="ltr">
                <button type="button" class="si-btn si-docno-btn" id="inv_first" title="أول فاتورة">«</button>
                <button type="button" class="si-btn si-docno-btn" id="inv_prev" title="السابق">‹</button>
                <input class="si-field si-field--mono si-docno-input" id="inv_no" type="text" value="${esc(
                  initial.invoice_no
                )}" readonly placeholder="" dir="ltr"
                       title="← سابق · → تالٍ · Home أول · End آخر · اكتب الرقم ثم Enter للبحث">
                <button type="button" class="si-btn si-docno-btn" id="inv_next" title="التالي">›</button>
                <button type="button" class="si-btn si-docno-btn si-docno-btn--last" id="inv_last" title="آخر فاتورة (أكبر رقم)">»</button>
              </div>
            </label>
            <label class="si-f si-f--date">
              <span class="si-f-head">التاريخ</span>
              <input class="si-field si-field--mono" id="inv_date" type="date" value="${esc(
                String(initial.invoice_date).slice(0, 10)
              )}" ${locked ? 'readonly' : ''} data-nav="1">
            </label>
            <label class="si-f si-f--cust">
              <span class="si-f-head">
                العميل
                <span class="si-key-hint" title="اختيار عميل"><kbd class="si-field-key">F7</kbd><span class="si-key-desc">بحث عميل</span></span>
                <span id="inv_price_mode_hint" class="si-price-mode" hidden></span>
              </span>
              <div class="si-cust-wrap">
                <input type="hidden" id="inv_customer_id" value="${initial.customer_id || ''}">
                <input class="si-field" id="inv_customer" type="search" placeholder="ابحث بالاسم أو الرمز…"
                       value="${esc(initial.customer_label)}" autocomplete="off" ${
                         locked ? 'readonly' : ''
                       } data-nav="1">
                <div class="si-suggest" id="cust_suggest" hidden></div>
              </div>
            </label>
            <label class="si-f si-f--wh">
              <span class="si-f-head">المستودع</span>
              <select class="si-field" id="inv_wh" ${locked ? 'disabled' : ''} data-nav="1">
                <option value="">—</option>
                ${whOpts}
              </select>
            </label>
            <label class="si-f si-f--pay">
              <span class="si-f-head">النوع</span>
              <select class="si-field" id="inv_pay" ${locked ? 'disabled' : ''} data-nav="1">
                <option value="credit"${
                  initial.payment_type === 'credit' ? ' selected' : ''
                }>ذمم</option>
                <option value="cash"${
                  initial.payment_type === 'cash' ? ' selected' : ''
                }>نقدي</option>
              </select>
            </label>
          </div>
        </section>
        </div><!-- /.co-ora-canvas--head -->
        </div><!-- /#si-sticky-chrome -->

        <div class="oracle-rec-canvas co-ora-canvas co-ora-canvas--body">
        <section class="si-surface oracle-rec-block">
          <div class="si-lines-wrap oracle-rec-grid-wrap">
            <table class="si-lines si-lines--co oracle-rec-grid" id="si-lines">
              ${ui.coLinesColgroup()}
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
                  <th class="co-unit-sub co-unit-sub--price" title="كرتونة — س.غ غير شامل / س.ش شامل">كرتونة<span class="co-price-hint">س.غ / س.ش</span></th>
                  <th class="co-unit-sub co-unit-sub--price" title="قطعة — س.غ غير شامل / س.ش شامل">قطعة<span class="co-price-hint">س.غ / س.ش</span></th>
                </tr>
              </thead>
              <tbody id="si-lines-body"></tbody>
            </table>
          </div>
          <div class="si-doc-foot oracle-rec-fields oracle-rec-fields-second">
            <div class="si-totals">
              <label>خصم الفاتورة
                <input class="si-field" id="inv_discount" type="text" value="${esc(
                  initial.invoice_discount
                )}"
                       placeholder="10 أو 10%" ${locked ? 'readonly' : ''}>
              </label>
              <div class="si-tot-row"><span>المجموع بدون ضريبة</span><strong id="sum_sub" dir="ltr">0.000</strong></div>
              <div class="si-tot-row"><span>مجموع الضريبة</span><strong id="sum_tax" dir="ltr">0.000</strong></div>
              <div class="si-tot-row si-tot-grand"><span>الإجمالي</span><strong id="sum_grand" dir="ltr">0.000</strong></div>
            </div>
            <div class="si-notes" style="display:flex;flex-direction:column;gap:.55rem">
              <label>ملاحظات
                <textarea id="inv_notes" rows="2" ${
                  locked ? 'readonly' : ''
                } placeholder="اختياري…">${esc(initial.notes)}</textarea>
              </label>
            </div>
          </div>
        </section>
      </div><!-- /.co-ora-canvas--body -->

      <section class="si-surface oracle-rec-block co-ora-ar-panel" id="inv-ora-ar-panel" ${
        initial.customer_id ? '' : 'hidden'
      }>
        <div class="si-surface-head oracle-rec-block-caption">
          <h2>رصيد العميل والشيكات</h2>
          <span class="si-count" id="inv-ora-ar-name">—</span>
        </div>
        <p class="co-ora-ar-status muted" id="inv-ora-ar-status">
          اختر عميلاً لعرض الرصيد (مدين / دائن) والشيكات قيد التحصيل.
        </p>
        <div class="co-ora-ar-summary" id="inv-ora-ar-summary" hidden>
          <div class="co-ora-ar-kpis">
            <div class="co-ora-ar-kpi co-ora-ar-kpi--debit">
              <span>مجموع المدين</span>
              <strong id="inv-ora-ar-debit" dir="ltr">0</strong>
            </div>
            <div class="co-ora-ar-kpi co-ora-ar-kpi--credit">
              <span>مجموع الدائن</span>
              <strong id="inv-ora-ar-credit" dir="ltr">0</strong>
            </div>
            <div class="co-ora-ar-kpi co-ora-ar-kpi--due">
              <span>الرصيد المستحق</span>
              <strong id="inv-ora-ar-balance" dir="ltr">0</strong>
            </div>
          </div>
          <p class="co-ora-ar-meta muted" id="inv-ora-ar-meta"></p>
          <div class="co-ora-ar-chq-wrap">
            <h3 class="co-ora-ar-chq-title">الشيكات قيد التحصيل</h3>
            <div class="co-ora-ar-table-wrap">
              <table class="co-ora-ar-table">
                <thead>
                  <tr>
                    <th>الشيك</th>
                    <th>التاريخ</th>
                    <th>قيمة الشيك</th>
                    <th>تاريخ القبض</th>
                  </tr>
                </thead>
                <tbody id="inv-ora-ar-chq-body">
                  <tr><td colspan="4" class="muted">—</td></tr>
                </tbody>
              </table>
            </div>
            <div class="co-ora-ar-chq-total">
              <span>مجموع الشيكات قيد التحصيل</span>
              <strong id="inv-ora-ar-chq-total" dir="ltr">0</strong>
            </div>
          </div>
          <p class="co-ora-ar-actions">
            <a class="si-btn" id="inv-ora-ar-full-link" href="#" target="_blank" rel="noopener" hidden>فتح الكشف التفصيلي</a>
            <button type="button" class="si-btn" id="inv-ora-ar-refresh">تحديث</button>
          </p>
        </div>
      </section>
      </div><!-- /#si-ora-root -->
      <script type="application/json" id="si-initial">${JSON.stringify(initial).replace(
        /</g,
        '\\u003c'
      )}</script>
    `;

    res.send(
      renderApp({
        user: req.session.user,
        title: isNew ? 'فاتورة مبيعات جديدة' : `فاتورة ${initial.invoice_no}`,
        bodyHtml,
        bodyClass: 'si-2027 co-ora-body',
        mainClass: 'main si-main',
        css: [
          '/assets/css/sales-2027.css',
          '/assets/css/customer-order-doc.css',
          '/assets/css/customer-order-ora.css',
        ],
        js: ['/assets/js/doc-nav.js', '/assets/js/hx-offers-client.js', '/assets/js/sales-invoice.js'],
      })
    );
  } catch (e) {
    console.error(e);
    res.status(500).send('Error: ' + e.message);
  }
});

/* ── APIs ── */
router.get('/api/sales/invoices', async (req, res) => {
  try {
    const data = await svc.listInvoices({
      q: String(req.query.q || ''),
      filter: String(req.query.filter || 'all'),
      page: Number(req.query.page || 1),
    });
    res.json({ ok: true, ...data });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/sales/invoices/by-no', async (req, res) => {
  try {
    const id = await svc.findInvoiceIdByNo(req.query.no);
    if (!id) return res.status(404).json({ ok: false, error: 'لم يُعثر على فاتورة بهذا الرقم' });
    res.json({ ok: true, id });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** رصيد المدين/الدائن + الشيكات قيد التحصيل عند اختيار العميل */
router.get('/api/sales/invoices/customer-ar', async (req, res) => {
  try {
    const ordersSvc = require('./customerOrdersService');
    const customerId = Number(req.query.customer_id || req.query.id || 0);
    const data = await ordersSvc.getCustomerArSummary(customerId);
    data.statement_url = ui.oracleStatementUrl(req.session.user, customerId, data);
    res.json(data);
  } catch (e) {
    res.status(500).json({ ok: false, message: e.message || 'خطأ' });
  }
});

router.get('/api/sales/invoices/:id', async (req, res) => {
  try {
    const inv = await svc.getInvoice(req.params.id);
    if (!inv) return res.status(404).json({ ok: false, error: 'not_found' });
    const nav = await svc.browseNeighbors(inv.id);
    res.json({
      ok: true,
      invoice: inv,
      nav: {
        prev_id: nav.prev_id || 0,
        next_id: nav.next_id || 0,
        first_id: nav.first_id || 0,
        last_id: nav.last_id || 0,
      },
      caps: toolbarCaps(req.session.user, inv),
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/invoices', async (req, res) => {
  try {
    const result = await svc.saveInvoice(req.body || {}, req.session.user.id);
    if (!result.ok) return res.status(400).json(result);
    res.json({ ...result, message: result.message || 'تم حفظ الفاتورة بدون قيود محاسبية.' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/invoices/:id/post', async (req, res) => {
  try {
    if (!canAction(req.session.user, 'action_post_sales_invoice')) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية ترحيل.' });
    }
    const id = Number(req.params.id);
    const body = req.body || {};
    // اختياري: حفظ تعديلات قبل الترحيل
    if (body.save_first && body.payload) {
      const saved = await svc.saveInvoice({ ...body.payload, id }, req.session.user.id);
      if (!saved.ok) return res.status(400).json(saved);
    }
    const autoEinvoice = body.auto_einvoice !== false && body.auto_einvoice !== 0;
    const result = await svc.postInvoice(id, req.session.user.id, { autoEinvoice });
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/invoices/:id/unpost', async (req, res) => {
  try {
    if (!canAction(req.session.user, 'action_unpost_sales_invoice')) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية فك الترحيل.' });
    }
    const result = await svc.unpostInvoice(req.params.id, req.session.user.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/invoices/:id/delete', async (req, res) => {
  try {
    if (!canAction(req.session.user, 'action_delete_sales_invoice')) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية حذف.' });
    }
    const result = await svc.deleteInvoice(req.params.id, req.session.user.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/invoices/:id/einvoice', async (req, res) => {
  try {
    const u = req.session.user;
    if (
      !canAction(u, 'sales_send_einvoice') &&
      !canAction(u, 'action_post_sales_invoice')
    ) {
      return res.status(403).json({ ok: false, error: 'لا صلاحية إرسال الفوترة.' });
    }
    const result = await svc.sendEinvoice(req.params.id, u.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/api/sales/invoices/:id/email', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (id < 1) return res.status(400).json({ ok: false, error: 'فاتورة غير صالحة.' });
    const body = req.body || {};
    const to = String(body.to_email || body.email || '').trim();
    const result = await svc.sendInvoiceEmail(id, to, req.session.user.id);
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/customers', async (req, res) => {
  try {
    const rows = await svc.searchCustomers(String(req.query.q || ''));
    res.json({ ok: true, rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/items', async (req, res) => {
  try {
    const rows = await svc.searchItems(String(req.query.q || ''));
    res.json({ ok: true, rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/api/sales/lookups', async (req, res) => {
  try {
    const data = await svc.lookups();
    res.json({ ok: true, ...data });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;
