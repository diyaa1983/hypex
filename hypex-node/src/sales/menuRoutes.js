'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const auth = require('../auth');
const q = require('./domainQueries');
const ui = require('../lib/salesUi');
const { salesCatalog } = require('./catalog');
const accNative = require('../accounting/nativeService');
const basePath = require('../lib/basePath');
const config = require('../config');
const { esc, fmtAmt, isoToDmy } = require('../lib/html');
const excelCats = require('./excelItemCategories');

const router = express.Router();

/** كاش قصير لقائمة مندوبي Oracle — يقلل spawn PHP عند فتح التقرير */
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

function can(user, code) {
  return auth.userCan(user, code) || user.is_admin;
}

function oracleInvoiceQrFile(year, invoiceNo) {
  const y = Number(year) || 0;
  const n = Number(invoiceNo) || 0;
  const dir = String(config.oracleInvoiceQrDir || '').trim();
  if (y < 1900 || n < 1 || !dir) return '';
  try {
    const files = fs.readdirSync(dir, { withFileTypes: true });
    const rx = new RegExp(`^${y}_[^_]+_${n}\\.(?:jpe?g|png)$`, 'i');
    const found = files.find((entry) => entry.isFile() && rx.test(entry.name));
    return found ? path.join(dir, found.name) : '';
  } catch {
    return '';
  }
}

function requireAnySales(req, res, next) {
  const u = req.session.user;
  const any = salesCatalog.some((g) => g.items.some((it) => can(u, it.r)));
  if (!any && !u.is_admin) {
    return res.status(403).send(
      ui.salesPage({
        user: u,
        title: 'ممنوع',
        bodyHtml: `<div class="si-stage">${ui.hero({ title: 'لا صلاحية', subtitle: 'ليس لديك شاشات مبيعات' })}</div>`,
      })
    );
  }
  next();
}

function guard(code) {
  return (req, res, next) => {
    if (!can(req.session.user, code)) {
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

/* لا نطبّق auth على كل الطلبات — وإلا تُحجب /purchases وغيرها */
router.use((req, res, next) => {
  if (!req.path.startsWith('/sales')) return next('router');
  return auth.requireAuth(req, res, (err) => {
    if (err) return next(err);
    return requireAnySales(req, res, next);
  });
});

/** لوحة المبيعات */
router.get('/sales', (req, res) => {
  const user = req.session.user;
  const body = `
    <div class="si-stage">
      ${ui.hero({
        mark: 'Sl',
        title: 'المبيعات',
        subtitle: 'كل شاشات وتقارير قائمة المبيعات بنفس تصميم 2027 — Node shell.',
        actions: [
          { label: 'فاتورة جديدة', href: '/sales/invoices/new', primary: true },
          { label: 'لوحة التحكم', href: '/app', ghost: true },
        ],
      })}
      ${ui.hubTiles(can, user)}
    </div>`;
  res.send(ui.salesPage({ user, title: 'المبيعات', bodyHtml: body }));
});

function listPage(res, user, opts) {
  const {
    title,
    tableTitle,
    mark,
    subtitle,
    headers,
    rowsHtml,
    count,
    searchPath,
    qVal,
    extraActions = [],
    phpRoute,
    oraSkin = true,
  } = opts;
  const actions = [
    ...extraActions,
    { label: 'لوحة المبيعات', href: '/sales' },
  ];
  const body = `
    <div class="si-stage co-ora-skin">
      ${ui.hero({ mark, title, subtitle, actions })}
      ${searchPath ? ui.railSearch(searchPath, qVal) : ''}
      ${ui.tableSurface(tableTitle || title, `${count} صف`, headers, rowsHtml)}
    </div>`;
  res.send(
    ui.salesPage({
      user,
      title,
      bodyHtml: body,
      bodyClass: 'si-2027 co-ora-body',
    })
  );
}

function reportPage(res, user, opts) {
  const { title, mark, subtitle, headers, rowsHtml, count, path, from, to, phpRoute } = opts;
  const actions = [
    ui.printAction(),
    { label: 'لوحة المبيعات', href: '/sales' },
    
  ];
  const body = `
    <div class="si-stage si-report-page">
      ${ui.hero({ mark, title, subtitle, actions })}
      ${ui.dateFilters(path, from, to)}
      <div class="si-print-area">
        ${ui.tableSurface(title, `${count} صف`, headers, rowsHtml)}
      </div>
    </div>`;
  res.send(
    ui.salesPage({
      user,
      title,
      bodyHtml: body,
      js: ['/assets/js/sales-print.js'],
    })
  );
}

/* ── Lists ── */

router.get('/sales/documents', guard('sales_documents_list'), async (req, res) => {
  const qv = String(req.query.q || '');
  const rows = await q.listInvoices({ q: qv, filter: 'all' });
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td class="si-num" dir="ltr">${r.id}</td>
      <td dir="ltr"><a class="si-inv-no" href="/sales/invoices/${r.id}">${ui.esc(r.invoice_no)}</a></td>
      <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.invoice_date))}</td>
      <td>${ui.esc(r.customer_name)}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      <td><a class="si-btn" style="min-height:1.7rem;padding:.2rem .55rem;font-size:.75rem;border-radius:8px" href="/sales/invoices/${r.id}">فتح</a></td>
    </tr>`
      )
      .join('') || ui.emptyRow(6);
  listPage(res, req.session.user, {
    title: 'قائمة فواتير المبيعات',
    mark: 'Doc',
    subtitle: 'جميع الفواتير المؤكدة — تصميم 2027',
    headers: ['ID', 'الرقم', 'التاريخ', 'العميل', 'الإجمالي', ''],
    rowsHtml,
    count: rows.length,
    searchPath: '/sales/documents',
    qVal: qv,
    phpRoute: 'sales_documents_list',
    extraActions: [{ label: '＋ فاتورة', href: '/sales/invoices/new', primary: true }],
  });
});

router.get('/sales/unpaid', guard('sales_unpaid_invoices'), async (req, res) => {
  const qv = String(req.query.q || '');
  const rows = await q.listUnpaid({ q: qv });
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td dir="ltr"><a class="si-inv-no" href="/sales/invoices/${r.id}">${ui.esc(r.invoice_no)}</a></td>
      <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.invoice_date))}</td>
      <td>${ui.esc(r.customer_name)}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.remaining || r.total))}</td>
    </tr>`
      )
      .join('') || ui.emptyRow(4);
  listPage(res, req.session.user, {
    title: 'فواتير البيع غير المسددة',
    mark: 'AR',
    subtitle: 'فواتير ذمم مؤكدة — راجع التفاصيل في PHP إن لزم للرصيد الدقيق',
    headers: ['الرقم', 'التاريخ', 'العميل', 'المبلغ'],
    rowsHtml,
    count: rows.length,
    searchPath: '/sales/unpaid',
    qVal: qv,
    phpRoute: 'sales_unpaid_invoices',
  });
});

router.get('/sales/posting', guard('sales_invoices_list'), async (req, res) => {
  const qv = String(req.query.q || '');
  const rows = await q.listInvoices({ q: qv, filter: 'unposted' });
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td dir="ltr"><a class="si-inv-no" href="/sales/invoices/${r.id}">${ui.esc(r.invoice_no)}</a></td>
      <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.invoice_date))}</td>
      <td>${ui.esc(r.customer_name)}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      <td>${ui.statusPill('wait', 'غير مرحّلة')}</td>
      <td>
        <a class="si-btn" style="min-height:1.7rem;padding:.2rem .55rem;font-size:.75rem;border-radius:8px" href="/sales/invoices/${r.id}">فتح</a>
        <button type="button" class="si-btn js-post-one" data-id="${r.id}" style="min-height:1.7rem;padding:.2rem .55rem;font-size:.75rem;border-radius:8px">ترحيل</button>
      </td>
    </tr>`
      )
      .join('') || ui.emptyRow(6, 'لا فواتير بانتظار الترحيل');
  const extraScript = `
    <script>
    document.querySelectorAll('.js-post-one').forEach(function(btn){
      btn.addEventListener('click', function(){
        var id = btn.getAttribute('data-id');
        if(!id||!confirm('ترحيل الفاتورة؟ (قيود + مستودع ثم الفوترة)')) return;
        btn.disabled = true;
        fetch('/api/sales/invoices/'+id+'/post',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
          .then(function(r){return r.json()})
          .then(function(d){ alert(d.message||d.error||(d.ok?'تم':'فشل')); if(d.ok) location.reload(); else btn.disabled=false; })
          .catch(function(){ btn.disabled=false; alert('تعذر الاتصال'); });
      });
    });
    </script>`;
  listPage(res, req.session.user, {
    title: 'ترحيل فواتير المبيعات',
    mark: 'Post',
    subtitle: 'ترحيل أصلي: قيود محاسبية + خصم مستودع ثم الفوترة الإلكترونية',
    headers: ['الرقم', 'التاريخ', 'العميل', 'الإجمالي', 'الحالة', ''],
    rowsHtml: rowsHtml + extraScript,
    count: rows.length,
    searchPath: '/sales/posting',
    qVal: qv,
  });
});

router.get('/sales/orders', async (req, res) => {
  const u = req.session.user;
  if (!can(u, 'sales_customer_orders') && !u.is_admin) {
    return res.status(403).send(
      ui.salesPage({
        user: u,
        title: 'ممنوع',
        bodyHtml: `<div class="si-stage">${ui.hero({ title: 'ممنوع', subtitle: 'لا صلاحية لهذه الشاشة' })}</div>`,
      })
    );
  }
  const qv = String(req.query.q || '');
  const rows = await q.listOrders({ q: qv });
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td class="si-num" dir="ltr">${ui.esc(r.order_no)}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmyHm(r.created_at || r.order_date))}</td>
      <td>${ui.esc(r.customer_name || '—')}</td>
      <td>${ui.statusPill(r.status === 'approved' ? 'ok' : 'wait', r.status === 'approved' ? 'معتمد' : 'مسودة')}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      <td><a class="si-btn" style="min-height:1.7rem;padding:.2rem .55rem;font-size:.75rem;border-radius:8px" href="/sales/orders/${r.id}">فتح</a></td>
    </tr>`
      )
      .join('') || ui.emptyRow(6);
  listPage(res, req.session.user, {
    title: 'قائمة طلبات الشراء',
    tableTitle: 'سجل الطلبات',
    mark: 'PO',
    subtitle: 'قائمة الطلبات — فتح وتعديل',
    headers: ['الرقم', 'التاريخ والوقت', 'العميل', 'الحالة', 'الإجمالي', ''],
    rowsHtml,
    count: rows.length,
    searchPath: '/sales/orders',
    qVal: qv,
    phpRoute: 'sales_customer_order_entry',
    extraActions: [{ label: '＋ طلب جديد', href: '/sales/orders/new', primary: true }],
    oraSkin: true,
  });
});

router.get('/sales/orders/approve', guard('sales_customer_orders_approve'), async (req, res) => {
  const rows = await q.listOrders({ status: 'draft' });
  // also try pending
  const rows2 = await q.listOrders({ status: 'pending' });
  const all = [...rows, ...rows2];
  const rowsHtml =
    all
      .map(
        (r) => `<tr>
      <td class="si-num" dir="ltr">${ui.esc(r.order_no)}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmyHm(r.created_at || r.order_date))}</td>
      <td>${ui.esc(r.customer_name || '—')}</td>
      <td>${ui.statusPill('wait', r.status || 'draft')}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      <td><a class="si-btn" style="min-height:1.7rem;padding:.2rem .55rem;font-size:.75rem;border-radius:8px" href="/sales/orders/${r.id}">فتح / اعتماد</a></td>
    </tr>`
      )
      .join('') || ui.emptyRow(6, 'لا طلبات بانتظار الاعتماد');
  listPage(res, req.session.user, {
    title: 'اعتماد طلبات الشراء',
    mark: 'OK',
    subtitle: 'مسودات / قيد الاعتماد',
    headers: ['الرقم', 'التاريخ والوقت', 'العميل', 'الحالة', 'الإجمالي', ''],
    rowsHtml,
    count: all.length,
    phpRoute: 'sales_customer_orders_approve',
    oraSkin: true,
  });
});

router.get('/sales/orders/approved', guard('sales_customer_orders_approve'), async (req, res) => {
  const rows = await q.listOrders({ status: 'approved' });
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td class="si-num" dir="ltr">${ui.esc(r.order_no)}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmyHm(r.created_at || r.order_date))}</td>
      <td>${ui.esc(r.customer_name || '—')}</td>
      <td>${ui.statusPill('ok', 'معتمد')}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      <td><a class="si-btn" style="min-height:1.7rem;padding:.2rem .55rem;font-size:.75rem;border-radius:8px" href="/sales/orders/${r.id}">فتح</a></td>
    </tr>`
      )
      .join('') || ui.emptyRow(6);
  listPage(res, req.session.user, {
    title: 'الطلبات المعتمدة',
    mark: 'Pk',
    subtitle: 'طلبات شراء بحالة معتمدة',
    headers: ['الرقم', 'التاريخ والوقت', 'العميل', 'الحالة', 'الإجمالي', ''],
    rowsHtml,
    count: rows.length,
    phpRoute: 'sales_customer_orders_approved',
    oraSkin: true,
  });
});

router.get('/sales/delivery', guard('sales_delivery'), async (req, res) => {
  const qv = String(req.query.q || '');
  const rows = await q.listDeliveries({ q: qv });
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td class="si-num" dir="ltr">${ui.esc(r.delivery_no)}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.delivery_date))}</td>
      <td>${ui.esc(r.customer_name || '—')}</td>
      <td>${ui.statusPill(r.is_posted ? 'ok' : 'wait', r.is_posted ? 'مرحّل' : r.status || '—')}</td>
      <td><a class="si-btn" style="min-height:1.7rem;padding:.2rem .55rem;font-size:.75rem;border-radius:8px" href="/sales/delivery/${r.id}">فتح</a></td>
    </tr>`
      )
      .join('') || ui.emptyRow(5);
  listPage(res, req.session.user, {
    title: 'سندات التسليم',
    mark: 'DL',
    subtitle: 'قائمة سندات البضاعة — إدخال وحفظ داخل Node',
    headers: ['الرقم', 'التاريخ', 'العميل', 'الحالة', ''],
    rowsHtml,
    count: rows.length,
    searchPath: '/sales/delivery',
    qVal: qv,
    phpRoute: 'sales_delivery',
    extraActions: [
      { label: 'سند جديد', href: '/sales/delivery/new', primary: true },
    ],
  });
});

// مرتجعات — مسارات أصلية في returnsRoutes.js (قبل salesMenu)
// /sales/returns, /sales/returns/documents, /sales/returns/posting

/* ── Reports ── */

async function stdReport(req, res, conf) {
  const from = String(req.query.from || '');
  const to = String(req.query.to || '');
  const range = q.dateRange(from, to);
  const rows = await conf.fetch(range.from, range.to);
  const rowsHtml = conf.mapRows(rows) || ui.emptyRow(conf.colspan || 4);
  reportPage(res, req.session.user, {
    title: conf.title,
    mark: conf.mark,
    subtitle: conf.subtitle,
    headers: conf.headers,
    rowsHtml,
    count: rows.length,
    path: conf.path,
    from: range.from,
    to: range.to,
    phpRoute: conf.phpRoute,
  });
}

router.get('/sales/reports/monthly', guard('report_sales'), (req, res) =>
  stdReport(req, res, {
    title: 'تقرير المبيعات الشهري حسب العميل',
    mark: 'R1',
    subtitle: 'تجميع فواتير مؤكدة حسب العميل',
    path: '/sales/reports/monthly',
    phpRoute: 'report_sales',
    headers: ['العميل', 'الرمز', 'عدد', 'الإجمالي'],
    colspan: 4,
    fetch: q.reportSalesByCustomer,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td>${ui.esc(r.label)}</td>
        <td class="si-num" dir="ltr">${ui.esc(r.code || '')}</td>
        <td class="si-num" dir="ltr">${r.cnt}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      </tr>`
        )
        .join(''),
  })
);

router.get('/sales/reports/between-dates', guard('report_sales_between_dates'), (req, res) =>
  stdReport(req, res, {
    title: 'تقرير المبيعات بين تاريخين',
    mark: 'R2',
    subtitle: 'إجمالي يومي للفترة',
    path: '/sales/reports/between-dates',
    phpRoute: 'report_sales_between_dates',
    headers: ['التاريخ', 'عدد الفواتير', 'الإجمالي'],
    colspan: 3,
    fetch: q.reportSalesBetweenDates,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.label))}</td>
        <td class="si-num" dir="ltr">${r.cnt}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      </tr>`
        )
        .join(''),
  })
);

router.get('/sales/reports/by-item', guard('report_sales_by_item'), (req, res) =>
  stdReport(req, res, {
    title: 'تقرير المبيعات حسب المادة',
    mark: 'R3',
    subtitle: 'تجميع بنود الفواتير',
    path: '/sales/reports/by-item',
    phpRoute: 'report_sales_by_item',
    headers: ['المادة', 'الرمز', 'الكمية', 'الإجمالي'],
    colspan: 4,
    fetch: q.reportSalesByItem,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td>${ui.esc(r.label)}</td>
        <td class="si-num" dir="ltr">${ui.esc(r.code || '')}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.qty))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      </tr>`
        )
        .join(''),
  })
);

function dash(v) {
  const s = v == null || v === '' ? '' : String(v);
  return s === '' ? '—' : ui.esc(s);
}

router.get('/sales/reports/by-region', guard('report_sales_by_region'), async (req, res) => {
  const range = q.dateRange(String(req.query.from || ''), String(req.query.to || ''));
  const rows = await q.reportSalesByRegion(range.from, range.to);
  let sumCnt = 0;
  let sumTot = 0;
  for (const r of rows) {
    sumCnt += Number(r.cnt || 0);
    sumTot += Number(r.total || 0);
  }
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td>${ui.esc(r.label)}</td>
      <td class="si-num" dir="ltr">${Number(r.cnt || 0)}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.subtotal))}</td>
      <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
    </tr>`
      )
      .join('') || ui.emptyRow(4);

  const body = `
    <div class="si-stage si-report-page">
      ${ui.hero({
        mark: '🗺️',
        kicker: 'Hypex Sales · Node',
        title: 'تقرير المبيعات حسب المنطقة',
        subtitle: `من ${range.from} إلى ${range.to} · ${sumCnt} فاتورة · إجمالي ${ui.esc(ui.fmtAmt(sumTot))}`,
        actions: [
          ui.printAction(),
          { label: 'لوحة المبيعات', href: '/sales' },
        ],
      })}
      ${ui.dateFilters('/sales/reports/by-region', range.from, range.to)}
      <div class="si-print-area">
        ${ui.tableSurface(
          'حسب منطقة العميل',
          `${rows.length} منطقة`,
          ['المنطقة', 'فواتير', 'قبل الضريبة', 'الإجمالي'],
          rowsHtml
        )}
      </div>
    </div>`;
  res.send(
    ui.salesPage({
      user: req.session.user,
      title: 'تقرير المبيعات حسب المنطقة',
      bodyHtml: body,
      js: ['/assets/js/sales-print.js'],
    })
  );
});

router.get('/sales/reports/by-rep', guard('report_sales_by_rep'), async (req, res) => {
  const range = q.dateRange(String(req.query.from || ''), String(req.query.to || ''));
  const salesRepId = Number(req.query.sales_rep_id || 0) || 0;
  const run = String(req.query.run || '') === '1' || salesRepId > 0;
  const reps = await q.listRepsSimple();
  let err = '';
  let detail = [];
  let summary = [];
  let repName = '';

  if (run && salesRepId > 0) {
    const rep = reps.find((r) => Number(r.id) === salesRepId);
    if (!rep) err = 'المندوب غير موجود.';
    else {
      repName = rep.name_ar || '';
      detail = await q.reportSalesByRepDetail(salesRepId, range.from, range.to);
    }
  } else if (!salesRepId) {
    summary = await q.reportSalesByRepSummary(range.from, range.to);
  }

  const repOpts = reps
    .map(
      (r) =>
        `<option value="${r.id}" ${salesRepId === Number(r.id) ? 'selected' : ''}>${ui.esc(r.name_ar)}${
          r.code ? ' (' + ui.esc(r.code) + ')' : ''
        }</option>`
    )
    .join('');

  let tableBlock = '';
  if (err) {
    tableBlock = `<p class="si-pill si-pill--lock" style="display:inline-block">${ui.esc(err)}</p>`;
  } else if (salesRepId > 0) {
    let sumSub = 0;
    let sumTot = 0;
    for (const r of detail) {
      sumSub += Number(r.subtotal || 0);
      sumTot += Number(r.total || 0);
    }
    const rowsHtml =
      detail
        .map(
          (r) => `<tr>
        <td class="si-num" dir="ltr">${dash(r.invoice_no)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.invoice_date))}</td>
        <td>${ui.esc(r.customer_name || '')}</td>
        <td class="si-num" dir="ltr">${dash(r.customer_code)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.subtotal))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      </tr>`
        )
        .join('') || ui.emptyRow(6, 'لا فواتير في الفترة');
    tableBlock = ui.tableSurface(
      `فواتير: ${ui.esc(repName)}`,
      `${detail.length} · مجموع ${ui.esc(ui.fmtAmt(sumTot))}`,
      ['فاتورة', 'التاريخ', 'العميل', 'رمز', 'قبل الضريبة', 'الإجمالي'],
      rowsHtml +
        (detail.length
          ? `<tr><td colspan="4" style="font-weight:800">المجموع</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${ui.esc(ui.fmtAmt(sumSub))}</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${ui.esc(ui.fmtAmt(sumTot))}</td></tr>`
          : '')
    );
  } else {
    const rowsHtml =
      summary
        .map(
          (r) => `<tr>
        <td>${ui.esc(r.label)}</td>
        <td class="si-num" dir="ltr">${dash(r.code)}</td>
        <td class="si-num" dir="ltr">${Number(r.cnt || 0)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.subtotal))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
        <td>${
          Number(r.rep_id) > 0
            ? `<a class="si-btn" href="/sales/reports/by-rep?run=1&sales_rep_id=${r.rep_id}&from=${encodeURIComponent(
                range.from
              )}&to=${encodeURIComponent(range.to)}">تفصيل</a>`
            : '—'
        }</td>
      </tr>`
        )
        .join('') || ui.emptyRow(6);
    tableBlock = ui.tableSurface(
      'ملخص حسب المندوب',
      `${summary.length} مندوب`,
      ['المندوب', 'الرمز', 'فواتير', 'قبل الضريبة', 'الإجمالي', ''],
      rowsHtml
    );
  }

  const body = `
    <div class="si-stage si-report-page">
      ${ui.hero({
        mark: '📊',
        kicker: 'Hypex Sales · Node',
        title: 'تقرير المبيعات حسب المندوب',
        subtitle: `من ${range.from} إلى ${range.to}`,
        actions: [
          ui.printAction(),
          { label: 'لوحة المبيعات', href: '/sales' },
        ],
      })}
      <div class="si-rail no-print">
        <form method="get" action="/sales/reports/by-rep" class="si-search" style="display:flex;flex-wrap:wrap;gap:.5rem;align-items:flex-end">
          <input type="hidden" name="run" value="1">
          <label style="font-size:.8rem;font-weight:700;color:#5c6578">المندوب
            <select name="sales_rep_id" class="si-field" style="min-width:12rem">
              <option value="0">— ملخص الكل —</option>
              ${repOpts}
            </select>
          </label>
          <label style="font-size:.8rem;font-weight:700;color:#5c6578">من
            <input class="si-field" type="date" name="from" value="${ui.esc(range.from)}">
          </label>
          <label style="font-size:.8rem;font-weight:700;color:#5c6578">إلى
            <input class="si-field" type="date" name="to" value="${ui.esc(range.to)}">
          </label>
          <button class="si-btn si-btn--primary" type="submit">عرض</button>
        </form>
      </div>
      <div class="si-print-area">${tableBlock}</div>
    </div>`;
  res.send(
    ui.salesPage({
      user: req.session.user,
      title: 'تقرير المبيعات حسب المندوب',
      bodyHtml: body,
      js: ['/assets/js/sales-print.js'],
    })
  );
});

router.get('/sales/reports/detailed', guard('report_sales_detailed'), async (req, res) => {
  const range = q.dateRange(String(req.query.from || ''), String(req.query.to || ''));
  const tab = String(req.query.tab || 'summary') === 'detail' ? 'detail' : 'summary';
  const run = String(req.query.run || '') === '1';
  const source = String(req.query.source || 'both').toLowerCase();
  const customerId = Number(req.query.customer_id || 0) || 0;
  const salesRepId = Number(req.query.sales_rep_id || 0) || 0;
  const regionId = Number(req.query.region_id || 0) || 0;
  const categoryId = Number(req.query.category_id || 0) || 0;
  const itemId = Number(req.query.item_id || 0) || 0;
  const warehouseId = Number(req.query.warehouse_id || 0) || 0;
  const paymentType = String(req.query.payment_type || '').toLowerCase();
  const postedOnly = String(req.query.posted_only || '') === '1';
  const groupBy = String(req.query.group_by || 'customer');

  const [reps, regions, categories, warehouses, customers] = await Promise.all([
    q.listRepsSimple(),
    q.listRegionsSimple(),
    q.listCategoriesSimple(),
    q.listWarehousesSimple(),
    q.listCustomersSimple(),
  ]);

  let data = {
    summary: [],
    details: [],
    totals: {
      qty: 0,
      line_total: 0,
      line_gross: 0,
      tax_amount: 0,
      line_count: 0,
      invoice_count: 0,
      order_count: 0,
      doc_count: 0,
    },
    group_by: groupBy,
    source: source === 'orders' ? 'orders' : source === 'both' ? 'both' : 'sales',
  };
  let err = '';
  if (run) {
    try {
      data = await q.reportCombinedDetailed({
        from: range.from,
        to: range.to,
        source,
        customer_id: customerId,
        sales_rep_id: salesRepId,
        region_id: regionId,
        category_id: categoryId,
        item_id: itemId,
        warehouse_id: warehouseId,
        payment_type: paymentType,
        posted_only: postedOnly,
        group_by: groupBy,
      });
    } catch (e) {
      err = e.message || 'تعذر تحميل التقرير';
      console.error('report detailed', e);
    }
  }

  const sourceLabels = { sales: 'المبيعات', orders: 'طلبات الشراء', both: 'المبيعات + الطلبات' };
  const sourceLabel = sourceLabels[data.source] || sourceLabels.sales;

  const groupLabels = {
    customer: 'العميل',
    sales_rep: 'المندوب',
    region: 'المنطقة',
    category: 'فئة المادة',
    item: 'المادة',
    invoice_date: 'التاريخ',
    warehouse: 'المستودع',
    payment_type: data.source === 'orders' ? 'حالة الطلب' : 'نوع الدفع',
  };
  const groupLabel = groupLabels[data.group_by] || groupLabels.customer;

  function payLbl(v) {
    const pt = String(v || '');
    if (pt === 'cash') return 'نقد';
    if (pt === 'credit') return 'آجل';
    return pt || '—';
  }

  function filterQs(extraTab, extraSource) {
    const p = new URLSearchParams();
    p.set('run', '1');
    p.set('tab', extraTab || tab);
    p.set('source', extraSource || data.source || 'sales');
    p.set('from', range.from);
    p.set('to', range.to);
    p.set('customer_id', String(customerId));
    p.set('sales_rep_id', String(salesRepId));
    p.set('region_id', String(regionId));
    p.set('category_id', String(categoryId));
    p.set('item_id', String(itemId));
    p.set('warehouse_id', String(warehouseId));
    p.set('group_by', data.group_by);
    if (paymentType) p.set('payment_type', paymentType);
    if (postedOnly) p.set('posted_only', '1');
    return p.toString();
  }

  const custOpts = customers
    .map(
      (c) =>
        `<option value="${c.id}" ${customerId === Number(c.id) ? 'selected' : ''}>${ui.esc(c.name_ar || '')}${
          c.code ? ' (' + ui.esc(c.code) + ')' : ''
        }</option>`
    )
    .join('');
  const repOpts = reps
    .map(
      (r) =>
        `<option value="${r.id}" ${salesRepId === Number(r.id) ? 'selected' : ''}>${ui.esc(r.name_ar)}${
          r.code ? ' (' + ui.esc(r.code) + ')' : ''
        }</option>`
    )
    .join('');
  const regionOpts = regions
    .map(
      (rg) =>
        `<option value="${rg.id}" ${regionId === Number(rg.id) ? 'selected' : ''}>${ui.esc(rg.name_ar || '')}</option>`
    )
    .join('');
  const catOpts = categories
    .map(
      (c) =>
        `<option value="${c.id}" ${categoryId === Number(c.id) ? 'selected' : ''}>${ui.esc(c.name_ar || '')}</option>`
    )
    .join('');
  const whOpts = warehouses
    .map(
      (w) =>
        `<option value="${w.id}" ${warehouseId === Number(w.id) ? 'selected' : ''}>${ui.esc(w.name_ar || '')}</option>`
    )
    .join('');
  const groupOpts = Object.entries(groupLabels)
    .map(
      ([k, lab]) =>
        `<option value="${k}" ${data.group_by === k ? 'selected' : ''}>${ui.esc(lab)}</option>`
    )
    .join('');

  const showDocCol = data.source === 'both';
  const docCountCol =
    data.source === 'orders'
      ? 'طلبات'
      : data.source === 'both'
        ? 'مستندات'
        : 'فواتير';

  let tableBlock = '';
  if (run && tab === 'summary') {
    const rowsHtml =
      data.summary
        .map(
          (r, i) => `<tr>
        <td class="si-num" dir="ltr">${i + 1}</td>
        <td>${ui.esc(r.label || '')}</td>
        <td class="si-num" dir="ltr">${dash(r.code)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.qty))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.line_total))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.tax_amount))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.line_gross))}</td>
        <td class="si-num" dir="ltr">${Number(r.line_count || 0)}</td>
        <td class="si-num" dir="ltr">${Number(r.invoice_count || 0)}</td>
      </tr>`
        )
        .join('') ||
      ui.emptyRow(9, `لا توجد ${sourceLabel} في الفترة المحددة`);
    tableBlock = ui.tableSurface(
      `ملخص حسب ${groupLabel}`,
      `${data.summary.length} صف · ${data.totals.doc_count || data.totals.invoice_count} ${docCountCol}`,
      ['#', groupLabel, 'الرمز', 'الكمية', 'بدون ض.', 'الضريبة', 'شامل', 'بنود', docCountCol],
      rowsHtml +
        (data.summary.length
          ? `<tr><td colspan="3" style="font-weight:800">الإجمالي</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${ui.esc(ui.fmtAmt(data.totals.qty))}</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${ui.esc(ui.fmtAmt(data.totals.line_total))}</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${ui.esc(ui.fmtAmt(data.totals.tax_amount))}</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${ui.esc(ui.fmtAmt(data.totals.line_gross))}</td>
          <td colspan="2"></td></tr>`
          : '')
    );
  } else if (run) {
    const rowsHtml =
      data.details
        .map(
          (r, i) => `<tr>
        <td class="si-num" dir="ltr">${i + 1}</td>
        ${showDocCol ? `<td>${r.doc_type === 'order' ? '<span class="sd-pill-order">طلب</span>' : '<span class="sd-pill-sales">فاتورة</span>'}</td>` : ''}
        <td class="si-num" dir="ltr">${dash(r.invoice_no)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.invoice_date))}</td>
        <td>${ui.esc(r.customer_name || '—')}</td>
        <td>${ui.esc(r.sales_rep_name || '—')}</td>
        <td>${ui.esc(r.region_name || '—')}</td>
        <td class="si-num" dir="ltr">${dash(r.item_sku)}</td>
        <td>${ui.esc(r.item_name || '')}</td>
        <td>${ui.esc(r.category_name || '—')}</td>
        <td>${ui.esc(r.warehouse_name || '—')}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.qty))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.unit_price))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.line_total))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.line_gross))}</td>
        <td>${ui.esc(data.source === 'orders' ? r.payment_type : payLbl(r.payment_type))}</td>
      </tr>`
        )
        .join('') || ui.emptyRow(showDocCol ? 16 : 15, 'لا توجد بنود في الفترة المحددة');
    const headers = [
      '#',
      ...(showDocCol ? ['النوع'] : []),
      data.source === 'orders' ? 'طلب' : 'فاتورة',
      'التاريخ',
      'العميل',
      'المندوب',
      'المنطقة',
      'المادة',
      'الاسم',
      'الفئة',
      'المستودع',
      'الكمية',
      'السعر',
      'بدون ض.',
      'شامل',
      data.source === 'orders' ? 'الحالة' : 'دفع',
    ];
    tableBlock = ui.tableSurface(
      data.source === 'orders' ? 'تفصيل بنود طلبات الشراء' : data.source === 'both' ? 'تفصيل البنود (مبيعات + طلبات)' : 'تفصيل بنود الفواتير',
      `${data.details.length} سطر · ${data.totals.doc_count || 0} ${docCountCol}`,
      headers,
      rowsHtml
    );
  } else {
    tableBlock = `<p class="muted" style="padding:0.5rem 0">حدّد المصدر والفلاتر ثم اضغط «عرض التقرير».</p>`;
  }

  const kpiBlock = run
    ? `<div class="sd-kpi-row no-print">
        <div class="sd-kpi sd-kpi--accent"><span>الإجمالي شامل</span><strong dir="ltr">${ui.esc(ui.fmtAmt(data.totals.line_gross))}</strong></div>
        <div class="sd-kpi"><span>بدون ضريبة</span><strong dir="ltr">${ui.esc(ui.fmtAmt(data.totals.line_total))}</strong></div>
        <div class="sd-kpi"><span>الكمية</span><strong dir="ltr">${ui.esc(ui.fmtAmt(data.totals.qty))}</strong></div>
        <div class="sd-kpi"><span>البنود</span><strong dir="ltr">${Number(data.totals.line_count || 0)}</strong></div>
        ${
          data.source !== 'orders'
            ? `<div class="sd-kpi"><span>فواتير</span><strong dir="ltr">${Number(data.totals.invoice_count || 0)}</strong></div>`
            : ''
        }
        ${
          data.source !== 'sales'
            ? `<div class="sd-kpi"><span>طلبات</span><strong dir="ltr">${Number(data.totals.order_count || 0)}</strong></div>`
            : ''
        }
      </div>`
    : '';

  const body = `
    <div class="si-stage si-report-page si-report-detailed" data-hx-print-landscape="1">
      ${ui.hero({
        mark: '📋',
        kicker: 'Hypex Sales · Node',
        title: 'تقرير المبيعات وطلبات الشراء',
        subtitle: run
          ? `${sourceLabel} · ${ui.esc(ui.isoToDmy(range.from))} → ${ui.esc(ui.isoToDmy(range.to))} · ${data.totals.doc_count || 0} مستند`
          : 'فلاتر شاملة — مبيعات و/أو طلبات شراء العملاء — ملخص أو تفصيل',
        actions: [
          ui.printAction(),
          { label: 'لوحة المبيعات', href: '/sales' },
        ],
      })}
      <section class="si-surface sd-filters no-print">
        <div class="sd-source-bar">
          <a class="si-btn${data.source === 'sales' ? ' si-btn--primary' : ''}" href="/sales/reports/detailed?${filterQs(tab, 'sales')}">المبيعات</a>
          <a class="si-btn${data.source === 'orders' ? ' si-btn--primary' : ''}" href="/sales/reports/detailed?${filterQs(tab, 'orders')}">طلبات الشراء</a>
          <a class="si-btn${data.source === 'both' ? ' si-btn--primary' : ''}" href="/sales/reports/detailed?${filterQs(tab, 'both')}">الكل معاً</a>
        </div>
        <form method="get" action="/sales/reports/detailed">
          <input type="hidden" name="run" value="1">
          <input type="hidden" name="tab" value="${ui.esc(tab)}">
          <input type="hidden" name="source" value="${ui.esc(data.source || 'both')}">
          <div class="sd-filter-grid">
            <label>من تاريخ
              <input class="si-field" type="date" name="from" value="${ui.esc(range.from)}" required dir="ltr">
            </label>
            <label>إلى تاريخ
              <input class="si-field" type="date" name="to" value="${ui.esc(range.to)}" required dir="ltr">
            </label>
            <label>العميل
              <select name="customer_id" class="si-field">
                <option value="0">— جميع العملاء —</option>
                ${custOpts}
              </select>
            </label>
            <label>المندوب
              <select name="sales_rep_id" class="si-field">
                <option value="0">— الكل —</option>
                ${repOpts}
              </select>
            </label>
            <label>المنطقة
              <select name="region_id" class="si-field">
                <option value="0">— الكل —</option>
                ${regionOpts}
              </select>
            </label>
            <label>فئة المادة
              <select name="category_id" class="si-field">
                <option value="0">— الكل —</option>
                ${catOpts}
              </select>
            </label>
            <label>المادة #
              <input class="si-field" type="number" name="item_id" min="0" value="${itemId || ''}" placeholder="الكل" dir="ltr">
            </label>
            <label>المستودع
              <select name="warehouse_id" class="si-field">
                <option value="0">— الكل —</option>
                ${whOpts}
              </select>
            </label>
            ${
              data.source !== 'orders'
                ? `<label>الدفع
              <select name="payment_type" class="si-field">
                <option value="" ${paymentType === '' ? 'selected' : ''}>الكل</option>
                <option value="cash" ${paymentType === 'cash' ? 'selected' : ''}>نقد</option>
                <option value="credit" ${paymentType === 'credit' ? 'selected' : ''}>آجل</option>
              </select>
            </label>`
                : ''
            }
            <label>تجميع الملخص
              <select name="group_by" class="si-field">${groupOpts}</select>
            </label>
          </div>
          <div class="sd-filter-actions">
            <label class="sd-check">
              <input type="checkbox" name="posted_only" value="1" ${postedOnly ? 'checked' : ''}>
              ${data.source === 'orders' ? 'معتمد فقط' : data.source === 'both' ? 'مرحّل/معتمد فقط' : 'مرحّل فقط'}
            </label>
            <button class="si-btn si-btn--primary" type="submit">عرض التقرير</button>
            ${
              run
                ? `<div class="sd-tabs" style="margin:0">
              <a class="si-btn${tab === 'summary' ? ' si-btn--primary' : ''}" href="/sales/reports/detailed?${filterQs('summary')}">ملخص</a>
              <a class="si-btn${tab === 'detail' ? ' si-btn--primary' : ''}" href="/sales/reports/detailed?${filterQs('detail')}">تفصيل البنود</a>
            </div>`
                : ''
            }
          </div>
        </form>
      </section>
      ${err ? `<p class="si-pill si-pill--lock" style="display:inline-block">${ui.esc(err)}</p>` : ''}
      ${kpiBlock}
      <div class="si-print-area sd-table">${tableBlock}</div>
    </div>`;

  res.send(
    ui.salesPage({
      user: req.session.user,
      title: 'تقرير المبيعات وطلبات الشراء',
      bodyHtml: body,
      css: ['/assets/css/report-sales-detailed.css'],
      printTitle: 'تقرير المبيعات وطلبات الشراء',
    })
  );
});

router.get('/sales/reports/qty-extra', guard('report_sales_qty_extra'), (req, res) =>
  stdReport(req, res, {
    title: 'تقرير الكميات الإضافية',
    mark: 'R5',
    subtitle: 'بنود بكمية إضافية > 0',
    path: '/sales/reports/qty-extra',
    phpRoute: 'report_sales_qty_extra',
    headers: ['فاتورة', 'التاريخ', 'العميل', 'المادة', 'كمية إض.'],
    colspan: 5,
    fetch: q.reportQtyExtra,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td class="si-num" dir="ltr">${ui.esc(r.code)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.d))}</td>
        <td>${ui.esc(r.label)}</td>
        <td>${ui.esc(r.item)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.qty))}</td>
      </tr>`
        )
        .join(''),
  })
);

router.get('/sales/reports/discount', guard('report_sales_invoice_discount'), (req, res) =>
  stdReport(req, res, {
    title: 'الخصم على الفواتير',
    mark: 'R6',
    subtitle: 'فواتير فيها خصم مستوى فاتورة',
    path: '/sales/reports/discount',
    phpRoute: 'report_sales_invoice_discount',
    headers: ['فاتورة', 'التاريخ', 'العميل', 'خصم', 'صافي', 'إجمالي'],
    colspan: 6,
    fetch: q.reportInvoiceDiscount,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td class="si-num" dir="ltr">${ui.esc(r.code)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.d))}</td>
        <td>${ui.esc(r.label)}</td>
        <td class="si-num" dir="ltr">${ui.esc(r.disc)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.subtotal))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      </tr>`
        )
        .join(''),
  })
);

router.get('/sales/reports/customer-orders', guard('report_customer_orders'), (req, res) =>
  stdReport(req, res, {
    title: 'تقرير طلبات الشراء',
    mark: 'R7',
    subtitle: 'طلبات العملاء في الفترة',
    path: '/sales/reports/customer-orders',
    phpRoute: 'report_customer_orders',
    headers: ['الرقم', 'التاريخ', 'العميل', 'الحالة', 'الإجمالي'],
    colspan: 5,
    fetch: q.reportCustomerOrders,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td class="si-num" dir="ltr">${ui.esc(r.code)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.d))}</td>
        <td>${ui.esc(r.label)}</td>
        <td>${ui.esc(r.status)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      </tr>`
        )
        .join(''),
  })
);

router.get('/sales/reports/customer-orders-by-item', guard('report_customer_orders_by_item'), async (req, res) => {
  try {
    const itemId = Number(req.query.item_id || 0) || 0;
    const range = q.dateRange(String(req.query.from || ''), String(req.query.to || ''));
    const run = String(req.query.run || '') === '1' || itemId > 0;
    let err = '';
    let data = { item: null, rows: [], totals: { qty: 0, line_gross: 0 } };

    if (run) {
      if (itemId < 1) err = 'اختر المادة.';
      else {
        data = await q.reportCustomerOrdersByItem({ itemId, from: range.from, to: range.to });
        if (!data.item) err = 'المادة غير موجودة.';
      }
    }

    const itemLabel = data.item
      ? ((data.item.barcode || data.item.sku || '')
          ? `${data.item.barcode || data.item.sku} — `
          : '') + (data.item.name_ar || '')
      : '';

    const statusLabel = (s) => {
      const v = String(s || '');
      if (v === 'approved') return 'معتمد';
      if (v === 'draft') return 'مسودة';
      return v || '—';
    };

    const rowsHtml =
      data.rows
        .map(
          (r, i) => {
            const qty = Number(r.qty || 0) + Number(r.qty_extra || 0);
            return `<tr>
        <td class="si-num" dir="ltr">${i + 1}</td>
        <td class="si-num" dir="ltr">${ui.esc(r.order_no || '')}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.order_date))}</td>
        <td>${ui.esc(r.customer_name || '—')}</td>
        <td>${ui.esc(r.sales_rep_name || '—')}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(qty))}</td>
        <td>${ui.esc(r.unit_name || '—')}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.unit_price))}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.line_gross))}</td>
        <td>${ui.esc(statusLabel(r.status))}</td>
      </tr>`;
          }
        )
        .join('') ||
      ui.emptyRow(
        10,
        run && !err ? 'لا توجد طلبات شراء لهذه المادة في الفترة' : 'اختر المادة والتواريخ ثم اعرض التقرير'
      );

    const body = `
      <div class="si-stage si-report-page">
        ${ui.hero({
          mark: '📦',
          kicker: 'Hypex Sales · Node',
          title: 'طلبات الشراء للعميل حسب مادة معينة',
          subtitle:
            run && !err && data.item
              ? `${ui.esc(itemLabel)} · من ${ui.esc(ui.isoToDmy(range.from))} إلى ${ui.esc(
                  ui.isoToDmy(range.to)
                )} · كمية ${ui.esc(ui.fmtAmt(data.totals.qty))} · إجمالي ${ui.esc(
                  ui.fmtAmt(data.totals.line_gross)
                )}`
              : 'اختر مادة وفترة لعرض طلبات شراء العملاء التي تتضمنها',
          actions: [
            ui.printAction(),
            { label: 'تقرير طلبات الشراء', href: '/sales/reports/customer-orders' },
            { label: 'لوحة المبيعات', href: '/sales' },
          ],
        })}
        ${err ? `<p class="si-pill si-pill--lock" style="display:inline-block">${ui.esc(err)}</p>` : ''}
        <div class="si-rail no-print">
          <form method="get" action="/sales/reports/customer-orders-by-item" class="si-search"
                id="co-by-item-form" style="display:flex;flex-wrap:wrap;gap:.5rem;align-items:flex-end;max-width:100%"
                autocomplete="off">
            <input type="hidden" name="run" value="1">
            <input type="hidden" name="item_id" id="co-item-id" value="${itemId || ''}">
            <label style="font-size:.8rem;font-weight:700;color:#5c6578;flex:1 1 16rem">المادة *
              <div class="si-cust-wrap" style="position:relative">
                <input type="search" class="si-field" id="co-item-search"
                       value="${ui.esc(itemLabel)}"
                       placeholder="ابحث بالباركود أو اسم المادة…"
                       autocomplete="off" spellcheck="false"
                       aria-autocomplete="list" aria-controls="co-item-suggest">
                <div id="co-item-suggest" class="si-suggest si-suggest--name" hidden></div>
              </div>
            </label>
            <label style="font-size:.8rem;font-weight:700;color:#5c6578">من تاريخ
              <input class="si-field" type="date" name="from" value="${ui.esc(range.from)}" required>
            </label>
            <label style="font-size:.8rem;font-weight:700;color:#5c6578">إلى تاريخ
              <input class="si-field" type="date" name="to" value="${ui.esc(range.to)}" required>
            </label>
            <button class="si-btn si-btn--primary" type="submit">عرض التقرير</button>
          </form>
        </div>
        <div class="si-print-area">
          ${ui.tableSurface(
            'بنود طلبات الشراء',
            `${data.rows.length} سطر`,
            ['#', 'رقم الطلب', 'التاريخ', 'العميل', 'المندوب', 'الكمية', 'الوحدة', 'السعر', 'الإجمالي', 'الحالة'],
            rowsHtml
          )}
        </div>
      </div>
      <script>
(function(){
  var hid = document.getElementById('co-item-id');
  var inp = document.getElementById('co-item-search');
  var box = document.getElementById('co-item-suggest');
  var form = document.getElementById('co-by-item-form');
  if (!hid || !inp || !box) return;
  var t = null;
  function hide(){ box.hidden = true; box.innerHTML = ''; }
  function pick(id, label){
    hid.value = String(id || '');
    inp.value = label || '';
    hide();
  }
  function escHtml(s){
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
  }
  inp.addEventListener('input', function(){
    hid.value = '';
    var q = (inp.value || '').trim();
    clearTimeout(t);
    if (q.length < 1) { hide(); return; }
    t = setTimeout(function(){
      fetch('/api/lookup/items?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
        .then(function(r){ return r.json(); })
        .then(function(j){
          var rows = (j && j.rows) || [];
          if (!rows.length) { hide(); return; }
          box.innerHTML = rows.map(function(r){
            var code = r.barcode || r.sku || r.item_code || '';
            var lab = (code ? code + ' — ' : '') + (r.name_ar || '');
            return '<button type="button" class="si-suggest__item" data-id="' + r.id + '" data-label="' +
              escHtml(lab) + '"><strong>' + escHtml(lab) + '</strong></button>';
          }).join('');
          box.hidden = false;
        }).catch(function(){ hide(); });
    }, 220);
  });
  box.addEventListener('click', function(e){
    var btn = e.target.closest('[data-id]');
    if (!btn) return;
    pick(btn.getAttribute('data-id'), btn.getAttribute('data-label'));
  });
  document.addEventListener('click', function(e){
    if (!box.contains(e.target) && e.target !== inp) hide();
  });
  if (form) form.addEventListener('submit', function(e){
    if (!hid.value || Number(hid.value) < 1) {
      e.preventDefault();
      inp.focus();
      alert('اختر المادة من نتائج البحث.');
    }
  });
})();
      </script>`;

    res.send(
      ui.salesPage({
        user: req.session.user,
        title: 'طلبات الشراء حسب المادة',
        bodyHtml: body,
        js: ['/assets/js/sales-print.js'],
      })
    );
  } catch (e) {
    console.error(e);
    res.status(500).send(String(e.message || e));
  }
});

router.get('/sales/reports/customer-orders-detailed/options', async (req, res) => {
  const u = req.session && req.session.user;
  if (!u || (!can(u, 'report_customer_orders_detailed') && !u.is_admin)) {
    return res.status(403).json({ ok: false, rows: [] });
  }
  try {
    const kind = String(req.query.kind || '');
    if (kind === 'customers') {
      const rows = await q.listCustomersForReps(req.query.sales_rep_id);
      return res.json({ ok: true, rows });
    }
    if (kind === 'items') {
      const rows = await q.listItemsForCategory(req.query.category_id);
      return res.json({ ok: true, rows });
    }
    return res.json({ ok: false, rows: [] });
  } catch (e) {
    console.error('customer-orders-detailed options', e);
    return res.status(500).json({ ok: false, rows: [] });
  }
});

router.get('/sales/reports/customer-orders-detailed', async (req, res) => {
  const u = req.session.user;
  if (!can(u, 'report_customer_orders_detailed') && !u.is_admin) {
    return res.status(403).send(
      ui.salesPage({
        user: u,
        title: 'ممنوع',
        bodyHtml: `<div class="si-stage">${ui.hero({
          title: 'ممنوع',
          subtitle: 'لا صلاحية لهذه الشاشة',
        })}</div>`,
      })
    );
  }

  try {
    const MONTHS = [
      '',
      'يناير',
      'فبراير',
      'مارس',
      'أبريل',
      'مايو',
      'يونيو',
      'يوليو',
      'أغسطس',
      'سبتمبر',
      'أكتوبر',
      'نوفمبر',
      'ديسمبر',
    ];
    const now = new Date();
    const run = String(req.query.run || '') === '1';
    const numList = (value, min, max) => {
      const raw = Array.isArray(value) ? value : value == null || value === '' ? [] : [value];
      const out = [];
      for (const v of raw) {
        const n = Number(v) || 0;
        if (n >= min && n <= max && !out.includes(n)) out.push(n);
      }
      out.sort((a, b) => a - b);
      return out;
    };
    const onRaw = String(req.query.on_date || '').trim();
    let onDate = /^\d{4}-\d{2}-\d{2}$/.test(onRaw) ? onRaw : '';
    let years = numList(req.query.year, 1900, 2100);
    let months = numList(req.query.month, 1, 12);
    let days = numList(req.query.day, 1, 31);
    if (onDate) {
      years = [Number(onDate.slice(0, 4))];
      months = [Number(onDate.slice(5, 7))];
      days = [Number(onDate.slice(8, 10))];
    } else if (!run) {
      if (!years.length) years = [now.getFullYear()];
      if (!months.length) months = [now.getMonth() + 1];
    }
    const salesRepIds = (Array.isArray(req.query.sales_rep_id)
      ? req.query.sales_rep_id
      : req.query.sales_rep_id
        ? [req.query.sales_rep_id]
        : []
    )
      .map((v) => Number(v) || 0)
      .filter((n, i, arr) => n > 0 && arr.indexOf(n) === i);
    const pickedIds = (value) =>
      (Array.isArray(value) ? value : value ? [value] : [])
        .map((v) => Number(v) || 0)
        .filter((n, i, arr) => n > 0 && arr.indexOf(n) === i);
    const categoryIds = pickedIds(req.query.category_id);
    const customerIds = pickedIds(req.query.customer_id);
    const itemIds = pickedIds(req.query.item_id);
    const onAll = (key) => String(req.query[key] || '') === '1';
    const yearAll = onAll('year_all');
    const monthAll = onAll('month_all');
    const dayAll = onAll('day_all');
    const repAll = onAll('sales_rep_id_all');
    const catAll = onAll('category_id_all');
    const custAll = onAll('customer_id_all');
    const itemAll = onAll('item_id_all');
    const status = String(req.query.status || 'all').toLowerCase();
    let err = '';
    let data = {
      groups: [],
      details: [],
      totals: { qty: 0, line_gross: 0, line_count: 0, order_count: 0 },
      period: { years, months, days, on_date: onDate },
    };

    const [reps, categories, customers] = await Promise.all([
      q.listRepsSimple(),
      q.listCategoriesSimple(),
      q.listCustomersForReps(repAll ? [] : salesRepIds),
    ]);
    const categoryFilter = catAll
      ? []
      : categoryIds.filter((id) => categories.some((c) => Number(c.id) === id));
    const itemSourceIds = catAll ? categories.map((c) => Number(c.id)) : categoryFilter;
    const items = await q.listItemsForCategory(itemSourceIds);
    const customerFilter = custAll
      ? []
      : customerIds.filter((id) => customers.some((c) => Number(c.id) === id));
    const itemFilter = itemAll ? [] : itemIds.filter((id) => items.some((it) => Number(it.id) === id));

    if (yearAll) {
      years = [];
      for (let y = now.getFullYear() + 1; y >= now.getFullYear() - 6; y -= 1) years.push(y);
    }
    if (monthAll) months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    if (dayAll) {
      days = [];
      for (let d = 1; d <= 31; d += 1) days.push(d);
    }

    if (run) {
      try {
        data = await q.reportCustomerOrdersByRepCategory({
          years,
          months,
          days,
          on_date: onDate,
          sales_rep_ids: repAll ? [] : salesRepIds,
          category_ids: categoryFilter,
          customer_ids: customerFilter,
          item_ids: itemFilter,
          status,
        });
      } catch (e) {
        err = e.message || 'تعذر تحميل التقرير';
        console.error('customer-orders-detailed', e);
      }
    }

    const yearNow = now.getFullYear();
    const yearValues = [];
    for (let y = yearNow + 1; y >= yearNow - 6; y -= 1) yearValues.push(y);
    for (const y of years) {
      if (!yearValues.includes(y)) yearValues.push(y);
    }
    yearValues.sort((a, b) => b - a);
    const check = (name, value, label, selected) =>
      `<label><input type="checkbox" name="${name}" value="${value}" ${
        selected ? 'checked' : ''
      }> ${label}</label>`;
    const pickedText = (labels, total) => {
      if (!labels.length || (total > 0 && labels.length >= total)) return 'الكل';
      if (labels.length <= 2) return labels.join('، ');
      return labels.length + ' محدد';
    };
    const menu = (id, title, panelClass, checks, valueText) => `<div class="co-ms-wrap">
        <details class="co-ms" id="${id}">
          <summary class="co-ms__btn">
            <span class="co-ms__label">${title}</span>
            <span class="co-ms__value">${ui.esc(valueText || 'الكل')}</span>
          </summary>
          <div class="co-ms__panel${panelClass ? ' ' + panelClass : ''}">
            <label class="co-ms__all"><input type="checkbox" data-all> اختيار الكل</label>
            <div class="co-ms__list">${checks}</div>
          </div>
        </details>
      </div>`;
    const yearChecks = yearValues
      .map((y) => check('year', y, String(y), yearAll || years.includes(y)))
      .join('');
    const monthChecks = MONTHS.slice(1)
      .map((name, i) => check('month', i + 1, name, monthAll || months.includes(i + 1)))
      .join('');
    let dayChecks = '';
    for (let d = 1; d <= 31; d += 1) {
      dayChecks += check('day', d, String(d), dayAll || days.includes(d));
    }
    const repChecks = reps
      .map((r) => {
        const id = Number(r.id);
        const label =
          ui.esc(r.name_ar || '') + (r.code ? ' (' + ui.esc(r.code) + ')' : '');
        return check('sales_rep_id', id, label, repAll || salesRepIds.includes(id));
      })
      .join('');
    const catChecks = categories
      .map((c) =>
        check('category_id', c.id, ui.esc(c.name_ar || ''), catAll || categoryIds.includes(Number(c.id)))
      )
      .join('');
    const custChecks = customers
      .map((c) => {
        const label = ui.esc(c.name_ar || '') + (c.code ? ' (' + ui.esc(c.code) + ')' : '');
        return check('customer_id', c.id, label, custAll || customerFilter.includes(Number(c.id)));
      })
      .join('');
    const itemChecks = items
      .map((it) => {
        const code = it.barcode || it.sku || '';
        const lab = ui.esc((code ? code + ' — ' : '') + (it.name_ar || ''));
        return check('item_id', it.id, lab, itemAll || itemIds.includes(Number(it.id)));
      })
      .join('');
    const yearMenu = menu(
      'co-det-years',
      'السنة',
      '',
      yearChecks,
      pickedText(
        yearValues.filter((y) => years.includes(y)).map(String),
        yearValues.length
      )
    );
    const monthMenu = menu(
      'co-det-months',
      'الشهر',
      '',
      monthChecks,
      pickedText(
        MONTHS.slice(1).filter((_, i) => months.includes(i + 1)),
        12
      )
    );
    const dayMenu = menu(
      'co-det-days',
      'أيام الشهر',
      'co-ms__panel--days',
      dayChecks,
      pickedText(days.map(String), 31)
    );
    const repMenu = menu(
      'co-det-reps',
      'المندوب',
      '',
      repChecks,
      pickedText(
        reps.filter((r) => salesRepIds.includes(Number(r.id))).map((r) => r.name_ar || ''),
        reps.length
      )
    );
    const custMenu = menu(
      'co-det-customer',
      'العميل',
      '',
      custChecks,
      pickedText(
        customers.filter((c) => customerFilter.includes(Number(c.id))).map((c) => c.name_ar || ''),
        customers.length
      )
    );
    const catMenu = menu(
      'co-det-category',
      'الفئة',
      '',
      catChecks,
      pickedText(
        categories.filter((c) => categoryFilter.includes(Number(c.id))).map((c) => c.name_ar || ''),
        categories.length
      )
    );
    const itemMenu = menu(
      'co-det-item',
      'المادة',
      '',
      itemChecks,
      categoryIds.length || catAll
        ? pickedText(
            items
              .filter((it) => itemAll || itemIds.includes(Number(it.id)))
              .map((it) => it.name_ar || ''),
            items.length
          )
        : 'اختر الفئة'
    );

    const colCount = 7;
    function sumGross(rows) {
      let n = 0;
      for (const r of rows || []) n += Number(r.line_gross || 0);
      return n;
    }
    function totalRow(label, amount, cls, foldKey) {
      const fold = foldKey ? ` co-det-fold" data-fold="${foldKey}` : '';
      return `<tr class="${cls}${fold}"><td colspan="6"><strong>${ui.esc(label)}</strong></td>
        <td class="si-num" dir="ltr"><strong>${ui.esc(ui.fmtAmt(amount || 0))}</strong></td></tr>`;
    }
    function itemTotalRow(name, amount, foldKey) {
      return `<tr class="co-det-item-tot co-det-fold" data-fold="${foldKey}">
        <td></td><td></td><td></td><td></td><td></td>
        <td><strong>مجموع المادة · ${ui.esc(name || '')}</strong></td>
        <td class="si-num" dir="ltr"><strong>${ui.esc(ui.fmtAmt(amount || 0))}</strong></td>
      </tr>`;
    }
    function detailRowHtml(r, foldKey) {
      const repTitle =
        (r.sales_rep_code ? r.sales_rep_code + ' — ' : '') + (r.sales_rep_name || '—');
      return `<tr class="co-det-fold" data-fold="${foldKey}">
        <td>${ui.esc(r.customer_name || '—')}</td>
        <td>${ui.esc(repTitle)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.order_date))}</td>
        <td class="si-num" dir="ltr">${ui.esc(r.order_no || '')}</td>
        <td>${ui.esc(r.category_name || '—')}</td>
        <td>${ui.esc(r.item_name || '')}${
          r.item_sku ? ` <span class="muted" dir="ltr">(${ui.esc(r.item_sku)})</span>` : ''
        }</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.line_gross))}</td>
      </tr>`;
    }

    let rowsHtml = '';
    if (!run) {
      rowsHtml = ui.emptyRow(colCount, 'حدّد الفلاتر ثم اعرض التقرير');
    } else if (err) {
      rowsHtml = ui.emptyRow(colCount, err);
    } else if (!(data.details || []).length) {
      rowsHtml = ui.emptyRow(colCount, 'لا توجد بنود طلبات شراء في الفترة المحددة');
    } else {
      const repMap = new Map();
      const repBlocks = [];
      for (const row of data.details) {
        const rk = String(row.sales_rep_id);
        let rep = repMap.get(rk);
        if (!rep) {
          rep = {
            sales_rep_name: row.sales_rep_name,
            sales_rep_code: row.sales_rep_code,
            categories: [],
            catMap: new Map(),
            rows: [],
          };
          repMap.set(rk, rep);
          repBlocks.push(rep);
        }
        rep.rows.push(row);
        const ck = String(row.category_id);
        let cat = rep.catMap.get(ck);
        if (!cat) {
          cat = {
            category_name: row.category_name,
            items: [],
            itemMap: new Map(),
            rows: [],
          };
          rep.catMap.set(ck, cat);
          rep.categories.push(cat);
        }
        cat.rows.push(row);
        const ik = String(row.item_id);
        let item = cat.itemMap.get(ik);
        if (!item) {
          item = { item_name: row.item_name, rows: [] };
          cat.itemMap.set(ik, item);
          cat.items.push(item);
        }
        item.rows.push(row);
      }
      let foldSeq = 0;
      for (const rep of repBlocks) {
        const repTitle =
          (rep.sales_rep_code ? rep.sales_rep_code + ' — ' : '') + (rep.sales_rep_name || 'مندوب');
        rowsHtml += `<tr class="co-det-rep"><td colspan="${colCount}"><strong>${ui.esc(
          repTitle
        )}</strong></td></tr>`;
        for (const cat of rep.categories) {
          const foldKey = 'f' + ++foldSeq;
          const catName = cat.category_name || '—';
          rowsHtml += `<tr class="co-det-cat">
            <td></td>
            <td></td>
            <td></td>
            <td></td>
            <td>
              <button type="button" class="co-det-twist" data-fold="${foldKey}" aria-expanded="false">
                <span class="co-det-twist__icon" aria-hidden="true"></span>
                <span>${ui.esc(catName)}</span>
              </button>
            </td>
            <td class="co-det-cat__count">${cat.items.length} ${cat.items.length === 1 ? 'مادة' : 'مواد'}</td>
            <td class="si-num" dir="ltr"><strong>${ui.esc(ui.fmtAmt(sumGross(cat.rows)))}</strong></td>
          </tr>`;
          for (const item of cat.items) {
            for (const r of item.rows) rowsHtml += detailRowHtml(r, foldKey);
            rowsHtml += itemTotalRow(item.item_name || '', sumGross(item.rows), foldKey);
          }
        }
        rowsHtml += totalRow(
          'مجموع المندوب · ' + (rep.sales_rep_name || ''),
          sumGross(rep.rows),
          'co-det-rep-tot'
        );
      }
      rowsHtml += totalRow('الإجمالي', data.totals.line_gross, 'co-det-grand');
    }

    const body = `
      <div class="si-stage si-report-page co-det-page" data-hx-print-landscape="1">
        ${ui.hero({
          mark: '📑',
          kicker: 'Hypex Sales · Node',
          title: 'تقرير تفصيلي لطلبات الشراء',
          subtitle: '',
          actions: [
            ui.printAction(),
            { label: 'تقرير طلبات الشراء', href: '/sales/reports/customer-orders' },
            { label: 'لوحة المبيعات', href: '/sales' },
          ],
        })}
        ${err ? `<p class="si-pill si-pill--lock" style="display:inline-block">${ui.esc(err)}</p>` : ''}
        <div class="si-rail no-print">
          <form method="get" action="/sales/reports/customer-orders-detailed" id="co-det-form" class="co-det-filters">
            <input type="hidden" name="run" value="1">
            ${yearMenu}
            ${monthMenu}
            ${dayMenu}
            ${repMenu}
            ${custMenu}
            ${catMenu}
            ${itemMenu}
            <label>الحالة
              <select class="si-field" name="status">
                <option value="all" ${status === 'all' ? 'selected' : ''}>الكل</option>
                <option value="draft" ${status === 'draft' ? 'selected' : ''}>مسودة</option>
                <option value="approved" ${status === 'approved' ? 'selected' : ''}>معتمد</option>
              </select>
            </label>
            <button class="si-btn si-btn--primary co-det-run-btn" type="submit" title="التحديث يتم تلقائياً عند الاختيار">تحديث</button>
          </form>
          <p class="co-det-slicer-hint no-print">اختر من القوائم كما في Power BI — القائمة تبقى مفتوحة أثناء التحديد، والجدول يتحدّث تلقائياً.</p>
        </div>
        <div id="co-det-results">
        ${
          run && !err
            ? `<div class="sd-kpi-row no-print" style="display:flex;flex-wrap:wrap;gap:.65rem;margin:.75rem 0">
          <div class="sd-kpi"><span>البنود</span><strong dir="ltr">${Number(
            data.totals.line_count || 0
          )}</strong></div>
          <div class="sd-kpi"><span>الطلبات</span><strong dir="ltr">${Number(
            data.totals.order_count || 0
          )}</strong></div>
          <div class="sd-kpi sd-kpi--accent"><span>المبيعات</span><strong dir="ltr">${ui.esc(
            ui.fmtAmt(data.totals.line_gross || 0)
          )}</strong></div>
        </div>`
            : ''
        }
        <div class="si-print-area">
          <style>
            .co-det-rep td{background:#1e3a5f;color:#fff;font-weight:800;padding:.55rem .65rem !important}
            .co-det-cat td{background:#e8eef7;color:#1e3a5f;font-weight:700;padding:.4rem .65rem !important}
            .co-det-cat__count{font-weight:600;color:#64748b}
            .co-det-item-tot td{background:#f8fafc;font-weight:700}
            .co-det-cat-tot td{background:#eef6ff;font-weight:800;border-top:1px dashed #cbd5e1}
            .co-det-rep-tot td{background:#dbeafe;font-weight:800}
            .co-det-grand td{background:#1e3a5f;color:#fff;font-weight:800}
            .co-det-grand td strong{color:#fff}
          </style>
          ${ui.tableSurface(
            'تفصيل طلبات الشراء حسب المندوب والفئة والمادة',
            run ? `${data.details.length} سطر` : '—',
            ['العميل', 'المندوب', 'تاريخ الطلبية', 'رقم الطلبية', 'الفئة', 'المادة', 'المبيعات'],
            rowsHtml
          )}
        </div>
        </div>
      </div>
      `;

    res.send(
      ui.salesPage({
        user: req.session.user,
        title: 'تقرير تفصيلي لطلبات الشراء',
        bodyHtml: body,
        css: ['/assets/css/report-sales-detailed.css'],
        js: ['/assets/js/customer-orders-detailed-filters.js', '/assets/js/sales-print.js'],
        printTitle: 'تقرير تفصيلي لطلبات الشراء',
        activePath: '/sales/reports/customer-orders-detailed',
      })
    );
  } catch (e) {
    console.error(e);
    res.status(500).send(String(e.message || e));
  }
});

router.get('/sales/reports/delivery', guard('report_sales_delivery'), (req, res) =>
  stdReport(req, res, {
    title: 'تقرير سندات البضاعة',
    mark: 'R8',
    subtitle: 'سندات التسليم',
    path: '/sales/reports/delivery',
    phpRoute: 'report_sales_delivery',
    headers: ['الرقم', 'التاريخ', 'العميل', 'الحالة'],
    colspan: 4,
    fetch: q.reportDelivery,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td class="si-num" dir="ltr">${ui.esc(r.code)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.d))}</td>
        <td>${ui.esc(r.label)}</td>
        <td>${ui.esc(r.status)} ${r.is_posted ? '· مرحّل' : ''}</td>
      </tr>`
        )
        .join(''),
  })
);

router.get('/sales/reports/returns', guard('report_sales_returns'), (req, res) =>
  stdReport(req, res, {
    title: 'تقرير المرتجعات',
    mark: 'R9',
    subtitle: 'تفاصيل مرتجعات الفترة',
    path: '/sales/reports/returns',
    phpRoute: 'report_sales_returns',
    headers: ['الرقم', 'التاريخ', 'العميل', 'الحالة', 'الإجمالي'],
    colspan: 5,
    fetch: q.reportReturns,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td class="si-num" dir="ltr">${ui.esc(r.code)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.isoToDmy(r.d))}</td>
        <td>${ui.esc(r.label)}</td>
        <td>${ui.esc(r.status)}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      </tr>`
        )
        .join(''),
  })
);

router.get('/sales/reports/returns-totals', guard('report_sales_returns_totals'), (req, res) =>
  stdReport(req, res, {
    title: 'إجمالي المرتجعات',
    mark: 'R0',
    subtitle: 'تجميع حسب العميل',
    path: '/sales/reports/returns-totals',
    phpRoute: 'report_sales_returns_totals',
    headers: ['العميل', 'عدد', 'الإجمالي'],
    colspan: 3,
    fetch: q.reportReturnsTotals,
    mapRows: (rows) =>
      rows
        .map(
          (r) => `<tr>
        <td>${ui.esc(r.label)}</td>
        <td class="si-num" dir="ltr">${r.cnt}</td>
        <td class="si-num" dir="ltr">${ui.esc(ui.fmtAmt(r.total))}</td>
      </tr>`
        )
        .join(''),
  })
);

/* ═══════════════ صافي مبيعات المندوب Oracle ═══════════════ */
router.get('/sales/reports/oracle-rep-net-sales', guard('report_oracle_rep_net_sales'), async (req, res) => {
  const BASE = '/sales/reports/oracle-rep-net-sales';
  const range = q.dateRange(String(req.query.from || ''), String(req.query.to || ''));
  const store = Number(req.query.store || 4) || 4;
  // sales_rep_id = رقم مندوب Oracle (MAN_NUM) = رمز بطاقة هايبكس — ليس id الداخلي
  const oracleRepNo = Number(req.query.sales_rep_id || 0) || 0;
  const run = String(req.query.run || '') === '1' || oracleRepNo > 0;
  const uid = Number(req.session.user?.id || 0) || 0;

  const parseManNo = (code) => {
    const c = String(code || '').trim();
    if (/^[1-9]\d*$/.test(c)) return Number(c);
    const m = c.match(/(\d+)/);
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n < 100000) return n;
    }
    return 0;
  };

  // أسماء المناديب من Oracle EMP_INFO (كما في قائمة Forms) — ليس من هايبكس
  const oraRows = await loadOracleRepPickerRows(uid);
  const oraNameByMan = new Map();
  const seen = new Set();
  let reps = [];
  for (const r of oraRows) {
    const manNo = Number(r.id) || parseManNo(r.code);
    if (manNo < 1 || seen.has(manNo)) continue;
    seen.add(manNo);
    const nm = String(r.name_ar || '').trim() || `مندوب ${manNo}`;
    oraNameByMan.set(manNo, nm);
    reps.push({ id: manNo, code: String(manNo), name_ar: nm });
  }
  reps.sort((a, b) => String(a.name_ar).localeCompare(String(b.name_ar), 'ar'));

  let err = '';
  let rows = [];
  let totals = { inv_cnt: 0, net: 0, cost: 0, profit: 0, profit_pct: 0 };
  let repName = '';
  let oraFilters = null;

  if (run) {
    let repFrom = null;
    let repTo = null;
    if (oracleRepNo > 0) {
      repName =
        oraNameByMan.get(oracleRepNo) ||
        (reps.find((r) => Number(r.id) === oracleRepNo)?.name_ar) ||
        `مندوب ${oracleRepNo}`;
      repFrom = oracleRepNo;
      repTo = oracleRepNo;
    }

    const data = await accNative.run('oracle_rep_net_sales', uid, {
      from: range.from,
      to: range.to,
      store,
      rep_from: repFrom,
      rep_to: repTo,
    });
    if (!data || data.ok === false) {
      err = String(data?.error || data?.message || 'تعذر الاتصال بـ Oracle.');
    } else {
      // أبقِ اسم EMP_INFO من Oracle؛ أكمل من القائمة إن نقص
      rows = (Array.isArray(data.rows) ? data.rows : []).map((r) => {
        const no = Number(r.rep_no) || 0;
        const fromOra = String(r.rep_name || '').trim();
        const fromList = no > 0 ? oraNameByMan.get(no) || '' : '';
        const rep_name =
          (fromOra && !/^مندوب\s+\d+$/.test(fromOra) ? fromOra : '') ||
          fromList ||
          fromOra ||
          (no > 0 ? `مندوب ${no}` : '');
        return { ...r, rep_name };
      });
      totals = data.totals && typeof data.totals === 'object' ? data.totals : totals;
      oraFilters = data.filters && typeof data.filters === 'object' ? data.filters : null;
      if (!rows.length && data.message) err = String(data.message);
      if (oracleRepNo > 0) {
        if (rows.length === 1 && rows[0].rep_name) repName = String(rows[0].rep_name);
        else if (oraNameByMan.get(oracleRepNo)) repName = oraNameByMan.get(oracleRepNo);
      } else if (rows.length === 1 && rows[0].rep_name) {
        repName = String(rows[0].rep_name);
      }
    }
  }

  // الإجمالي المعروض = مجموع صفوف المندوبين (يتطابق مع «مجموع المندوب»)
  if (rows.length) {
    const sumNet = rows.reduce((s, r) => s + (Number(r.net) || 0), 0);
    const sumCost = rows.reduce((s, r) => s + (Number(r.cost) || 0), 0);
    const sumProfit = rows.reduce((s, r) => s + (Number(r.profit) || 0), 0);
    const sumInv = rows.reduce((s, r) => s + (Number(r.inv_cnt) || 0), 0);
    totals = {
      inv_cnt: sumInv,
      net: Math.round(sumNet * 1000) / 1000,
      cost: Math.round(sumCost * 1000) / 1000,
      profit: Math.round(sumProfit * 1000) / 1000,
      profit_pct: sumNet !== 0 ? Math.round((1000 * 100 * sumProfit) / sumNet) / 1000 : 0,
    };
  }

  const repsJson = JSON.stringify(reps).replace(/</g, '\\u003c');
  const mapWarn = `<p class="muted no-print" style="margin:0 1rem .35rem;font-size:.8rem">قائمة المندوب كما في Forms (ACCINV.REP / JOB_TYPE) — الرقم = MAN_NUM. المبالغ من Oracle.</p>`;
  const mismatchWarn = '';
  const rowsHtml =
    rows
      .map((r) => {
        const no = Number(r.rep_no) || 0;
        const nm = String(r.rep_name || '').trim() || (no > 0 ? `مندوب ${no}` : '—');
        return `<tr>
      <td class="ora-net-rep-name">${esc(nm)}${no > 0 ? ` <span class="ora-net-rep-no" dir="ltr">#${esc(no)}</span>` : ''}</td>
      <td class="si-num" dir="ltr">${esc(r.inv_cnt)}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(r.net))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(r.cost))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(r.profit))}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(r.profit_pct))}</td>
    </tr>`;
      })
      .join('') || (run && !err ? ui.emptyRow(6, 'لا توجد بيانات') : '');

  const foot =
    rows.length > 0
      ? `<tr class="ora-net-total-row">
          <td style="font-weight:800">الإجمالي</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${esc(totals.inv_cnt)}</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${esc(fmtAmt(totals.net))}</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${esc(fmtAmt(totals.cost))}</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${esc(fmtAmt(totals.profit))}</td>
          <td class="si-num" dir="ltr" style="font-weight:800">${esc(fmtAmt(totals.profit_pct))}</td>
        </tr>`
      : '';

  let tableBlock = '';
  if (err) {
    tableBlock = `<p class="si-pill si-pill--lock" style="display:inline-block">${esc(err)}</p>`;
  } else if (run) {
    const f = oraFilters || {};
    const cand = f.candidates && typeof f.candidates === 'object' ? f.candidates : {};
    const candRows = Object.keys(cand)
      .filter((k) => k !== 'base')
      .map((k) => ({ key: k, ...(cand[k] || {}) }))
      .sort((a, b) => (Number(a.d_sum) || 999) - (Number(b.d_sum) || 999));
    const candTable = ''; /* مخفي: جدول مقارنة المعادلات */
    const alt20 = f.alt_to_20 && typeof f.alt_to_20 === 'object' ? f.alt_to_20 : null;
    const altTot = alt20 && alt20.totals ? alt20.totals : null;
    const formsHint = String(f.forms_period_hint || '');
    const altBanner =
      altTot
        ? `<p class="si-pill no-print" style="display:inline-block;margin:0 0 .5rem;background:#fff8e6;border:1px solid #f0d78c">
            مقارنة Forms: لو «إلى تاريخ» = <strong>20-09-2026</strong> ← صافي
            <span dir="ltr">${esc(fmtAmt(altTot.net || 0))}</span>
            / تكلفة <span dir="ltr">${esc(fmtAmt(altTot.cost || 0))}</span>
            · Δ <span dir="ltr">${esc(fmtAmt(alt20.formula_delta || 0))}</span>
            ${formsHint
              ? ' — <strong style="color:#0a7a2f">يطابق Forms — غيّر تاريخ النهاية إلى 20-09-2026</strong>'
              : Number(alt20.formula_delta || 99) < Number(f.formula_delta || 99)
                ? ' — أقرب من الفترة حتى 30'
                : ''}
          </p>`
        : '';
    const invs = Array.isArray(f.invoices) ? f.invoices : [];
    const invTable =
      invs.length > 0
        ? `<div class="no-print" style="margin:0 0 .75rem;overflow:auto;max-width:100%">
            <p class="muted" style="margin:0 0 .25rem;font-size:.78rem">تفصيل الفواتير (${invs.length}) — لمطابقة صفوف Forms</p>
            <table class="si-table" style="font-size:.75rem;min-width:32rem">
              <thead><tr>
                <th>الرقم</th><th>التاريخ</th><th>الصافي</th><th>التكلفة</th><th>الربح</th><th>خصم فاتورة</th><th>ضريبة</th>
              </tr></thead>
              <tbody>
                ${invs
                  .map(
                    (iv) => `<tr>
                  <td class="si-num" dir="ltr">${esc(iv.v_num)}/${esc(iv.vyear)}</td>
                  <td class="si-num" dir="ltr">${esc(iv.vdate || '')}</td>
                  <td class="si-num" dir="ltr">${esc(fmtAmt(iv.net || 0))}</td>
                  <td class="si-num" dir="ltr">${esc(fmtAmt(iv.cost || 0))}</td>
                  <td class="si-num" dir="ltr">${esc(fmtAmt(iv.profit || 0))}</td>
                  <td class="si-num" dir="ltr">${esc(fmtAmt(iv.vou_disc || 0))}</td>
                  <td class="si-num" dir="ltr">${esc(fmtAmt(iv.tax_max || 0))}</td>
                </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`
        : '';
    /* إخفاء جدول/سطر المعادلة — تبقى بيانات التقرير والفواتير */
    const diag = f.formula ? `${altBanner}${invTable}` : '';
    const headTitle = repName
      ? `مندوب: ${esc(repName)}${oracleRepNo > 0 ? ` (#${oracleRepNo})` : ''}`
      : 'ملخص المندوبين — Oracle';
    tableBlock =
      diag +
      `<section class="ora-cust-block ora-net-sales-block">
        <header class="ora-cust-head">
          <div class="ora-rep">${headTitle}</div>
          <span class="si-count">${rows.length} مندوب</span>
        </header>
        <div class="si-table-wrap ora-portrait-wrap">
          <table class="si-table ora-portrait-table ora-net-sales-table report-sales-table">
            <thead><tr>
              <th class="ora-vhead">اسم المندوب</th>
              <th class="ora-vhead si-num">فواتير</th>
              <th class="ora-vhead si-num">الصافي</th>
              <th class="ora-vhead si-num">التكلفة</th>
              <th class="ora-vhead si-num">الربح</th>
              <th class="ora-vhead si-num">الربح %</th>
            </tr></thead>
            <tbody>${rowsHtml}${foot}</tbody>
          </table>
        </div>
      </section>`;
  }

  const selectedRepIds = oracleRepNo > 0 ? [oracleRepNo] : [];
  const body = `
    <div class="si-stage si-report-page report-sales-page ora-rep-items-chrome ora-net-sales-chrome" data-report-route="report_oracle_rep_net_sales">
      <div class="ora-report-sticky-chrome">
      ${ui.hero({
        mark: '📊',
        kicker: 'تقارير المبيعات',
        title: 'صافي مبيعات المندوب (Oracle)',
        subtitle: '',
        actions: [
          ui.listAction('/sales', 'لوحة المبيعات'),
          ui.printAction(),
          ui.excelAction(),
        ],
      })}
      <p class="muted no-print ora-report-sticky-note">قائمة المندوب كما في Forms (ACCINV.REP / JOB_TYPE) — الرقم = MAN_NUM. المبالغ من Oracle.</p>
      ${mismatchWarn}
      <div class="si-rail no-print ora-rep-filter-rail">
        <form id="ora-net-filter" method="get" action="${esc(BASE)}" class="si-search report-sales-filters ora-filter-row" data-app-busy-msg="جاري تحميل التقرير…">
          <input type="hidden" name="run" value="1" />
          <input type="hidden" name="store" value="${store}" />
          <div class="ora-filter-cluster ora-filter-cluster--who">
            <label>المندوب
              <div class="ora-multi" id="ora-net-rep-multi" data-ora-name="sales_rep_id" data-ora-empty="كل مندوبي Oracle" data-ora-max="1">
                <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل مندوبي Oracle</button>
                ${oracleRepNo > 0 ? `<input type="hidden" name="sales_rep_id" value="${oracleRepNo}" data-ora-hidden="1">` : ''}
                <div class="ora-multi-panel" data-ora-multi-panel data-ora-net-panel hidden>
                  <div class="ora-multi-actions">
                    <button type="button" data-ora-none>كل مندوبي Oracle</button>
                  </div>
                  <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث بالاسم أو الرقم…" autocomplete="off">
                  <div class="ora-multi-list" data-ora-multi-list></div>
                </div>
              </div>
            </label>
            <label>من تاريخ
              <input class="si-field js-date-dmy" type="text" name="from" value="${esc(isoToDmy(range.from))}"
                     placeholder="يوم-شهر-سنة" dir="ltr" autocomplete="off" inputmode="numeric" required>
            </label>
            <label>إلى تاريخ
              <input class="si-field js-date-dmy" type="text" name="to" value="${esc(isoToDmy(range.to))}"
                     placeholder="يوم-شهر-سنة" dir="ltr" autocomplete="off" inputmode="numeric" required>
            </label>
          </div>
          <div class="ora-filter-actions">
            <button type="submit" class="si-btn si-btn--primary">عرض التقرير</button>
          </div>
        </form>
      </div>
      </div>
      <style>
        /* صافي مبيعات المندوب — نفس كروم مبيعات جميع المندوبين */
        html:has(.si-report-page.ora-net-sales-chrome),
        body:has(.si-report-page.ora-net-sales-chrome),
        body.app-body:has(.si-report-page.ora-net-sales-chrome),
        body.app-body--embed:has(.si-report-page.ora-net-sales-chrome),
        body.co-ora-body:has(.si-report-page.ora-net-sales-chrome) {
          height: 100% !important;
          max-height: 100% !important;
          overflow: hidden !important;
        }
        body:has(.si-report-page.ora-net-sales-chrome) .app-shell,
        body.app-body--embed:has(.si-report-page.ora-net-sales-chrome) .app-shell {
          height: 100% !important;
          max-height: 100% !important;
          min-height: 0 !important;
          overflow: hidden !important;
          display: flex !important;
          flex-direction: column !important;
        }
        body:has(.si-report-page.ora-net-sales-chrome) .main.si-main,
        body:has(.si-report-page.ora-net-sales-chrome) main.main,
        body:has(.si-report-page.ora-net-sales-chrome) .app-embed-main,
        body.app-body--embed:has(.si-report-page.ora-net-sales-chrome) .main.si-main,
        body.app-body--embed:has(.si-report-page.ora-net-sales-chrome) main.main,
        body.app-body--embed:has(.si-report-page.ora-net-sales-chrome) .app-embed-main {
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
          min-height: 0 !important;
          height: 100% !important;
          max-height: 100% !important;
          flex: 1 1 auto !important;
        }
        body:has(.si-report-page.ora-net-sales-chrome) .hx-ora-screen,
        body:has(.si-report-page.ora-net-sales-chrome) .hx-ora-screen-body,
        body.app-body--embed:has(.si-report-page.ora-net-sales-chrome) .hx-ora-screen,
        body.app-body--embed:has(.si-report-page.ora-net-sales-chrome) .hx-ora-screen-body {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          height: 100% !important;
          max-height: 100% !important;
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
        }
        .si-report-page.ora-net-sales-chrome {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          height: 100% !important;
          max-height: 100% !important;
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
        }
        .si-report-page.ora-net-sales-chrome .ora-report-sticky-chrome {
          flex: 0 0 auto;
          position: relative !important;
          top: auto !important;
          z-index: 12;
          margin: 0;
          padding: 0 0 .35rem;
          background: transparent;
          box-shadow: none;
        }
        .si-report-page.ora-net-sales-chrome .ora-report-sticky-note {
          margin: 0 0 .35rem;
          padding: 0 .15rem;
          font-size: .8rem;
          line-height: 1.35;
          color: #5c6578;
        }
        .si-report-page.ora-net-sales-chrome .ora-report-sticky-chrome .si-hero {
          margin-bottom: .25rem;
        }
        .si-report-page.ora-net-sales-chrome .si-rail,
        .si-report-page.ora-net-sales-chrome .ora-rep-filter-rail {
          display: block;
          border-radius: 10px;
          padding: .65rem .85rem .7rem;
          background: #fff;
          border: 1px solid #cbd5e1;
          box-shadow: 0 1px 2px rgba(15, 23, 42, .04);
        }
        .si-report-page.ora-net-sales-chrome .si-print-area.report-sales-result {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          overflow: auto !important;
          overflow-x: auto !important;
          overflow-y: auto !important;
          -webkit-overflow-scrolling: touch;
          padding: 0 .15rem .75rem;
          touch-action: pan-x pan-y;
        }
        .si-report-page.ora-net-sales-chrome #ora-net-filter.ora-filter-row {
          display: flex !important;
          flex-wrap: wrap;
          align-items: end;
          gap: .5rem 1rem;
          width: 100% !important;
          max-width: none !important;
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          border-radius: 0 !important;
          background: transparent !important;
          box-shadow: none !important;
          overflow: visible;
        }
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-cluster {
          display: grid;
          gap: .2rem .45rem;
          align-items: end;
          min-width: 0;
        }
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-cluster--who {
          flex: 0 1 auto;
          width: auto;
          max-width: none;
          grid-template-columns: 11rem minmax(8rem, 11rem) minmax(8rem, 11rem);
        }
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-cluster--who > label:first-child .ora-multi,
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-cluster--who > label:first-child .ora-multi-btn {
          max-width: 11rem;
        }
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-actions {
          display: flex;
          align-items: end;
          height: 2.2rem;
          margin-inline-start: auto;
        }
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-cluster > label,
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-store {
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
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-actions .si-btn {
          min-height: 2.2rem;
          height: 2.2rem;
          padding: 0 .95rem;
          white-space: nowrap;
        }
        .si-report-page.ora-net-sales-chrome #ora-net-filter .si-field,
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-multi-btn {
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
        .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-store .si-field {
          text-align: center;
          font-weight: 800;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-sales-block {
          margin: .35rem 0 .75rem;
          background: #fff;
          border: 1px solid #cbd5e1;
          border-radius: 10px;
          overflow: hidden;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-sales-block .ora-cust-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: .75rem;
          padding: .55rem .85rem;
          background: linear-gradient(180deg, #edf2f7 0%, #dbe4f0 100%);
          border-bottom: 1px solid #94a3b8;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-sales-block .ora-rep {
          font-weight: 800;
          color: #0f172a;
          font-size: .95rem;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-sales-block .si-count {
          font-size: .8rem;
          font-weight: 700;
          color: #334155;
          background: rgba(255,255,255,.65);
          border: 1px solid #94a3b8;
          border-radius: 999px;
          padding: .15rem .55rem;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-sales-table {
          width: 100%;
          border-collapse: separate !important;
          border-spacing: 0;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-sales-table thead th {
          writing-mode: horizontal-tb;
          white-space: nowrap;
          text-align: center;
          font-size: .82rem;
          font-weight: 800;
          padding: .55rem .45rem;
          background: #c5d6ea !important;
          color: #0f172a !important;
          border-bottom: 2px solid #64748b;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-sales-table tbody td {
          padding: .45rem .55rem;
          border-bottom: 1px solid #e2e8f0;
          font-size: .88rem;
          background: #fff;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-sales-table tbody tr:nth-child(even) td {
          background: #f8fafc;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-rep-name {
          text-align: right;
          font-weight: 700;
          color: #0f172a;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-rep-no {
          margin-inline-start: .35rem;
          color: #64748b;
          font-weight: 600;
          font-size: .8rem;
        }
        .si-report-page.ora-net-sales-chrome .ora-net-total-row td {
          background: #eef2f7 !important;
          border-top: 2px solid #64748b;
        }
        /* قائمة المندوب تُنقل إلى body — لازم ستايل غير مقيّد بـ .ora-net-sales-chrome */
        .ora-multi-panel[data-ora-net-panel] {
          position: fixed !important;
          z-index: 100600 !important;
          display: flex !important;
          flex-direction: column;
          gap: .35rem;
          max-height: min(22rem, 70vh);
          min-width: 18rem;
          box-sizing: border-box;
          font-family: Arial, Helvetica, sans-serif;
          font-size: 15px;
          line-height: 1.45;
          color: #0f172a;
          background: #fff !important;
          border: 1px solid #cbd5e1;
          border-radius: 10px;
          box-shadow: 0 12px 32px rgba(15, 23, 42, .18);
          padding: .35rem;
          opacity: 1 !important;
          pointer-events: auto !important;
        }
        .ora-multi-panel[data-ora-net-panel][hidden] { display: none !important; }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-q {
          width: 100%;
          box-sizing: border-box;
          background: #fff !important;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: .45rem .6rem;
          color: #0f172a;
          font-family: Arial, Helvetica, sans-serif;
          font-size: 14px;
          font-weight: 600;
        }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-q:focus {
          outline: none;
          border-color: #1e3a5f;
          background: #fff !important;
        }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-list {
          overflow: auto;
          max-height: 16rem;
          background: #fff !important;
        }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-item {
          display: flex !important;
          align-items: center;
          gap: .6rem;
          padding: .5rem .7rem;
          cursor: pointer;
          direction: rtl;
          text-align: right;
          background: #fff !important;
          border-bottom: 1px solid #f1f5f9;
          color: #0f172a;
          font-weight: 600;
        }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-item:hover { background: #eef2ff !important; }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-item input[type="checkbox"] {
          width: 1rem; height: 1rem; margin: 0; flex: 0 0 auto;
        }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-name {
          flex: 1 1 auto; min-width: 0; text-align: right;
        }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-code {
          flex: 0 0 auto; font-size: 12px; font-weight: 700; color: #64748b;
          background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 999px; padding: .1rem .45rem;
        }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-actions {
          display: flex; gap: .35rem; flex-wrap: wrap;
        }
        .ora-multi-panel[data-ora-net-panel] .ora-multi-actions button {
          flex: 1 1 auto;
          border: 1px solid #cbd5e1;
          background: #f8fafc;
          border-radius: 6px;
          padding: .35rem .45rem;
          font-family: Arial, Helvetica, sans-serif;
          font-size: 12px;
          font-weight: 700;
          color: #1e3a5f;
          cursor: pointer;
        }
        @media (max-width: 900px) {
          .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-cluster--who {
            flex: 1 1 100%;
            grid-template-columns: 1fr;
          }
          .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-actions {
            width: 100%;
            margin-inline-start: 0;
            justify-content: stretch;
          }
          .si-report-page.ora-net-sales-chrome #ora-net-filter .ora-filter-actions .si-btn {
            width: 100%;
          }
        }
      </style>
      <div class="si-print-area report-sales-result">${tableBlock}</div>
      <script type="application/json" id="report-sales-reps-json">${repsJson}</script>
      <script type="application/json" id="ora-net-selected">${JSON.stringify({ reps: selectedRepIds }).replace(/</g, '\\u003c')}</script>
      <script>
      (function () {
        function initOraMulti(root, items, selected) {
          if (!root) return null;
          var btn = root.querySelector('[data-ora-multi-btn]');
          var panel = root.querySelector('[data-ora-multi-panel]');
          var q = root.querySelector('[data-ora-multi-q]');
          var list = root.querySelector('[data-ora-multi-list]');
          if (!btn || !panel || !q || !list) return null;
          var name = root.getAttribute('data-ora-name') || 'id';
          var emptyLabel = root.getAttribute('data-ora-empty') || 'الكل';
          var maxSelect = Number(root.getAttribute('data-ora-max') || 0) || 0;
          var allItems = Array.isArray(items) ? items.slice() : [];
          var visible = allItems.slice();
          var sel = {};
          (selected || []).forEach(function (id) {
            if (id != null && String(id) !== '') sel[String(id)] = true;
          });
          function selectedIds() {
            return Object.keys(sel).filter(function (id) { return !!sel[id]; });
          }
          function labelOf() {
            var ids = selectedIds();
            if (!ids.length) return emptyLabel;
            if (ids.length === 1) {
              var one = allItems.find(function (it) { return String(it.id) === ids[0]; });
              return one ? (one.label || one.name_ar || ids[0]) : ids[0];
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
          }
          function render() {
            var needle = String(q.value || '').trim().toLowerCase();
            list.innerHTML = '';
            visible.forEach(function (it) {
              var text = String(it.label || it.name_ar || '');
              var code = String(it.code || it.id || '');
              var hay = (text + ' ' + code).toLowerCase();
              if (needle && hay.indexOf(needle) < 0) return;
              var row = document.createElement('div');
              row.className = 'ora-multi-item';
              var cb = document.createElement('input');
              cb.type = 'checkbox';
              cb.checked = !!sel[String(it.id)];
              cb.addEventListener('change', function () {
                if (cb.checked) {
                  if (maxSelect === 1) sel = {};
                  sel[String(it.id)] = true;
                } else delete sel[String(it.id)];
                syncHidden();
                render();
              });
              var span = document.createElement('span');
              span.className = 'ora-multi-name';
              span.textContent = text || code || '';
              row.appendChild(cb);
              row.appendChild(span);
              if (code) {
                var codeEl = document.createElement('span');
                codeEl.className = 'ora-multi-code';
                codeEl.textContent = code;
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
            var left = rect.left;
            if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
            panel.style.position = 'fixed';
            panel.style.top = Math.round(rect.bottom + 4) + 'px';
            panel.style.left = Math.round(left) + 'px';
            panel.style.width = Math.round(width) + 'px';
            panel.style.zIndex = '100600';
          }
          var noneBtn = panel.querySelector('[data-ora-none]');
          if (noneBtn) {
            noneBtn.addEventListener('click', function (ev) {
              ev.preventDefault();
              sel = {};
              syncHidden();
              render();
            });
          }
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
          return { syncHidden: syncHidden };
        }
        function exportNetSalesExcel(forceSave) {
          var area = document.querySelector('.si-report-page.ora-net-sales-chrome .report-sales-result');
          if (!area) area = document.querySelector('.report-sales-result');
          var table = area ? area.querySelector('table.ora-net-sales-table, table.si-table, table') : null;
          if (!table) {
            window.alert('لا توجد بيانات للتصدير. اعرض التقرير أولاً.');
            return;
          }
          function xmlEsc(s) {
            return String(s == null ? '' : s)
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;');
          }
          function cellText(el) {
            var raw = String(el.textContent || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
            if (raw === '—' || raw === '-' || raw === '–' || raw === '−') return '';
            return raw;
          }
          function isNumCell(td, text) {
            if (!text) return false;
            if (td.classList && (td.classList.contains('si-num') || td.getAttribute('dir') === 'ltr')) return true;
            return /^[+\\-]?[\\d,.]+$/.test(text);
          }
          function rowXml(cells, isHead, isFoot) {
            var parts = ['<Row>'];
            cells.forEach(function (cell) {
              var text = cellText(cell);
              var style = isHead ? 'sHead' : (isFoot ? 'sFoot' : (isNumCell(cell, text) ? 'sNum' : 'sText'));
              var span = Number(cell.getAttribute('colspan') || 1) || 1;
              var merge = span > 1 ? ' ss:MergeAcross="' + (span - 1) + '"' : '';
              if (!text) {
                parts.push('<Cell ss:StyleID="' + style + '"' + merge + '/>');
                return;
              }
              if (!isHead && isNumCell(cell, text)) {
                var n = Number(String(text).replace(/,/g, '').replace(/^\\+/, ''));
                if (isFinite(n)) {
                  parts.push('<Cell ss:StyleID="' + style + '"' + merge + '><Data ss:Type="Number">' + n + '</Data></Cell>');
                  return;
                }
              }
              parts.push('<Cell ss:StyleID="' + style + '"' + merge + '><Data ss:Type="String">' + xmlEsc(text) + '</Data></Cell>');
            });
            parts.push('</Row>');
            return parts.join('');
          }
          var rowsXml = [];
          var maxCols = 1;
          var titleEl = area.querySelector('.ora-rep, .si-surface-head h2');
          if (titleEl) {
            rowsXml.push('<Row><Cell ss:StyleID="sRep"><Data ss:Type="String">' + xmlEsc(cellText(titleEl)) + '</Data></Cell></Row>');
            rowsXml.push('<Row/>');
          }
          table.querySelectorAll('tr').forEach(function (tr) {
            if (tr.hidden) return;
            var cells = Array.prototype.slice.call(tr.children);
            if (!cells.length) return;
            var colCount = 0;
            cells.forEach(function (c) { colCount += Number(c.getAttribute('colspan') || 1) || 1; });
            if (colCount > maxCols) maxCols = colCount;
            var isHead = !!(tr.closest('thead') || (cells[0] && cells[0].tagName === 'TH'));
            var isFoot = !!(tr.classList && tr.classList.contains('ora-net-total-row'));
            rowsXml.push(rowXml(cells, isHead, isFoot));
          });
          var colXml = [];
          for (var ci = 0; ci < maxCols; ci += 1) {
            colXml.push('<Column ss:AutoFitWidth="1" ss:Width="' + (ci === 0 ? '200' : '100') + '"/>');
          }
          var nl = '\\n';
          var border = '<Borders>' +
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
            '<DocumentProperties xmlns="urn:schemas-microsoft-com:office:office"><Language>ar-SA</Language></DocumentProperties>' + nl +
            '<Styles>' + nl +
            '<Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="11"/></Style>' + nl +
            '<Style ss:ID="sHead"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft" ss:WrapText="1"/><Font ss:FontName="Arial" ss:Size="11" ss:Bold="1"/><Interior ss:Color="#C5D6EA" ss:Pattern="Solid"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sText"><Alignment ss:Horizontal="Right" ss:Vertical="Center" ss:ReadingOrder="RightToLeft" ss:WrapText="1"/><Font ss:FontName="Arial" ss:Size="10" ss:Bold="1"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sNum"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="10"/><NumberFormat ss:Format="#,##0.000"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sFoot"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="10" ss:Bold="1"/><Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0.000"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sRep"><Alignment ss:Horizontal="Right" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="12" ss:Bold="1"/></Style>' + nl +
            '</Styles>' + nl +
            '<Worksheet ss:Name="صافي المندوب">' +
            '<Table ss:ExpandedColumnCount="' + maxCols + '" ss:FullColumns="1">' + colXml.join('') + rowsXml.join('') + '</Table>' +
            '<WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><DisplayRightToLeft/></WorksheetOptions>' +
            '</Worksheet></Workbook>';
          var blob = new Blob(['\\uFEFF' + xml], { type: 'application/vnd.ms-excel;charset=utf-8' });
          if (typeof window.hypexOpenExcelBlob === 'function') {
            window.hypexOpenExcelBlob(blob, 'صافي-مبيعات-المندوب.xls', { forceSave: !!forceSave });
          } else {
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.target = '_blank';
            a.rel = 'noopener';
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 120000);
          }
        }
        document.addEventListener('DOMContentLoaded', function () {
          var reps = [];
          var selected = { reps: [] };
          try { reps = JSON.parse(document.getElementById('report-sales-reps-json').textContent || '[]'); } catch (e1) {}
          try { selected = JSON.parse(document.getElementById('ora-net-selected').textContent || '{}'); } catch (e2) {}
          var items = (reps || []).map(function (r) {
            return { id: String(r.id), label: String(r.name_ar || r.label || ''), code: String(r.code || r.id || '') };
          });
          var api = initOraMulti(document.getElementById('ora-net-rep-multi'), items, selected.reps || []);
          var form = document.getElementById('ora-net-filter');
          if (form && api) {
            form.addEventListener('submit', function () {
              if (api && typeof api.syncHidden === 'function') api.syncHidden();
            });
          }
          document.addEventListener('click', function (ev) {
            var excelBtn = ev.target.closest && ev.target.closest('#ora-excel-btn, [data-excel="1"].si-btn--excel, button.si-btn--excel');
            if (!excelBtn) return;
            if (!document.querySelector('.si-report-page.ora-net-sales-chrome')) return;
            ev.preventDefault();
            ev.stopPropagation();
            exportNetSalesExcel(!!ev.shiftKey);
          });
        });
      })();
      </script>
    </div>`;

  return res.send(
    ui.salesPage({
      user: req.session.user,
      title: 'صافي مبيعات المندوب Oracle',
      bodyHtml: body,
      css: ['/assets/css/report-sales.css'],
      js: ['/assets/js/sales-print.js'],
    })
  );
});

/* ═══════════════ مبيعات المندوب حسب المادة والفئة Oracle ═══════════════ */
const oracleRepItemsHandler = async (req, res) => {
  const standaloneKind = req.oracleCatTotalsStandalone
    ? 'cat-totals'
    : req.oracleAllRepsStandalone
      ? 'all-reps'
      : req.oracleInvoicesStandalone
        ? 'invoices'
        : '';
  const isCatTotalsStandalone = standaloneKind === 'cat-totals';
  const isAllRepsStandalone = standaloneKind === 'all-reps';
  const isInvoicesStandalone = standaloneKind === 'invoices';
  const isStandalone = !!standaloneKind;
  const BASE = isCatTotalsStandalone
    ? '/sales/reports/oracle-cat-totals'
    : isAllRepsStandalone
      ? '/sales/reports/oracle-all-reps'
      : isInvoicesStandalone
        ? '/sales/reports/oracle-invoices'
        : '/sales/reports/oracle-rep-items';
  const SESSION_FILTER_KEY = isCatTotalsStandalone
    ? 'oraCatTotalsFilter'
    : isAllRepsStandalone
      ? 'oraAllRepsFilter'
      : isInvoicesStandalone
        ? 'oraInvoicesFilter'
        : 'oraRepItemsFilter';
  const PAGE_TITLE = isCatTotalsStandalone
    ? 'مجاميع الفئات Oracle'
    : isAllRepsStandalone
      ? 'مبيعات جميع المندوبين Oracle'
      : isInvoicesStandalone
        ? 'فواتير المبيعات Oracle'
        : 'مبيعات المندوب حسب المادة والفئة Oracle';
  const REPORT_ROUTE = isCatTotalsStandalone
    ? 'report_oracle_rep_cat_totals'
    : isAllRepsStandalone
      ? 'report_oracle_all_reps'
      : isInvoicesStandalone
        ? 'report_oracle_invoices'
        : 'report_oracle_rep_item_sales';
  try {
  const asList = (value) => {
    const raw = Array.isArray(value) ? value : value != null && String(value) !== '' ? [value] : [];
    return [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))];
  };
  const packOraRepItemsFilter = (src) => ({
    store: Number(src.store || 4) || 4,
    sales_rep_id: asList(src.sales_rep_id),
    customer_id: asList(src.customer_id),
    category_id: asList(src.category_id),
    size_id: asList(src.size_id),
    report_year: asList(src.report_year),
    report_month: asList(src.report_month),
    show_all_sales: isAllRepsStandalone && String(src.show_all_sales || '') === '1' ? '1' : '0',
    ora_mode: isAllRepsStandalone
      ? 'all_oracle'
      : String(src.ora_mode || '').trim() === 'all_oracle'
        ? 'all_oracle'
        : 'hypex',
    ora_view: isCatTotalsStandalone
      ? (['cat-totals', 'cat-amt-qty'].includes(String(src.ora_view || '').trim())
          ? String(src.ora_view).trim()
          : 'cat-totals')
      : isAllRepsStandalone
        ? 'all-reps'
        : isInvoicesStandalone
          ? (['invoice-sum', 'invoice'].includes(String(src.ora_view || '').trim())
              ? String(src.ora_view).trim()
              : 'invoice-sum')
          : String(src.ora_view || 'summary').trim() || 'summary',
    run: '1',
  });
  // Post/Redirect/Get: بعد POST نخزّن الفلاتر ونحوّل إلى GET حتى لا يظهر Confirm Form Resubmission عند الرجوع من الفاتورة
  if (req.method === 'POST') {
    const bodyParams = { ...(req.query || {}), ...(req.body || {}) };
    const packed = packOraRepItemsFilter(bodyParams);
    if (req.session) {
      req.session[SESSION_FILTER_KEY] = packed;
      await new Promise((resolve, reject) => {
        req.session.save((err) => (err ? reject(err) : resolve()));
      });
    }
    const q = new URLSearchParams();
    q.set('run', '1');
    if (packed.ora_mode === 'all_oracle') q.set('ora_mode', 'all_oracle');
    if (packed.ora_view) q.set('ora_view', packed.ora_view);
    // نسخة احتياطية في الرابط للحقول القليلة حتى لا تضيع عند سباق قراءة الجلسة بعد الحفظ
    const appendFew = (key, vals, max = 40) => {
      const list = Array.isArray(vals) ? vals : [];
      if (!list.length || list.length > max) return;
      list.forEach((v) => q.append(key, String(v)));
    };
    appendFew('customer_id', packed.customer_id);
    appendFew('sales_rep_id', packed.sales_rep_id);
    appendFew('category_id', packed.category_id);
    appendFew('size_id', packed.size_id);
    appendFew('report_year', packed.report_year);
    appendFew('report_month', packed.report_month);
    if (packed.store) q.set('store', String(packed.store));
    if (isAllRepsStandalone) q.set('show_all_sales', packed.show_all_sales === '1' ? '1' : '0');
    return res.redirect(303, `${BASE}?${q.toString()}`);
  }
  // مسح فلتر آخر عرض عند الإغلاق (فتح جديد = شاشة فارغة)
  if (req.method === 'GET' && String((req.query || {}).clear_view || '') === '1' && req.session) {
    try {
      delete req.session[SESSION_FILTER_KEY];
    } catch (eClr) {
      req.session[SESSION_FILTER_KEY] = null;
    }
    await new Promise((resolve, reject) => {
      req.session.save((err) => (err ? reject(err) : resolve()));
    });
    const q = new URLSearchParams({ ...(req.query || {}) });
    q.delete('clear_view');
    q.delete('run');
    const qs = q.toString();
    return res.redirect(302, qs ? `${BASE}?${qs}` : BASE);
  }
  // GET: عند فتح التقرير شغّل تلقائياً (لا تنتظر «عرض»)، مع استرجاع فلاتر الجلسة إن وُجدت
  let params = { ...(req.query || {}) };
  // مبيعات جميع المندوبين: فتح جديد بدون فلاتر في الرابط = لا تسترجع فلاتر قديمة من الجلسة
  if (isAllRepsStandalone) {
    const qFresh = req.query || {};
    const hasUrlFilters =
      asList(qFresh.sales_rep_id).length > 0 ||
      asList(qFresh.customer_id).length > 0 ||
      asList(qFresh.category_id).length > 0 ||
      asList(qFresh.size_id).length > 0 ||
      asList(qFresh.report_year).length > 0 ||
      asList(qFresh.report_month).length > 0 ||
      String(qFresh.run || '') === '1';
    if (!hasUrlFilters && req.session && req.session[SESSION_FILTER_KEY]) {
      try {
        delete req.session[SESSION_FILTER_KEY];
      } catch (eFreshClr) {
        req.session[SESSION_FILTER_KEY] = null;
      }
      await new Promise((resolve, reject) => {
        req.session.save((err) => (err ? reject(err) : resolve()));
      });
    }
  }
  if (String(params.run || '') !== '1') {
    params.run = '1';
  }
  if (String(params.run || '') === '1' && req.session && req.session[SESSION_FILTER_KEY]) {
    params = { ...req.session[SESSION_FILTER_KEY], ...params, run: '1' };
  }
  const store = Number(params.store || 4) || 4;
  const oracleRepNos = asList(params.sales_rep_id).map((id) => Number(id)).filter((id) => id > 0);
  const customerIds = asList(params.customer_id).map((id) => Number(id)).filter((id) => id > 0);
  const showAllSales = isAllRepsStandalone && String(params.show_all_sales || '') === '1';
  const categoryIds = asList(params.category_id);
  const sizeIds = asList(params.size_id);
  let reportYears = [...new Set(asList(params.report_year).map((y) => Number(y)).filter((y) => y >= 2000 && y <= 2100))].sort(
    (a, b) => a - b
  );
  // مقارنة السنوات: سنتان فقط لعرض واضح وتصدير أعمدة مستقلة
  if (reportYears.length > 2) reportYears = reportYears.slice(-2);
  let reportMonths = asList(params.report_month).map((m) => Number(m)).filter((m) => m >= 1 && m <= 12);
  let oraMode = String(params.ora_mode || '').trim() === 'all_oracle' ? 'all_oracle' : 'hypex';
  if (isAllRepsStandalone) oraMode = 'all_oracle';
  const oraViewRaw = String(params.ora_view || 'summary').trim().toLowerCase();
  const oraViewMapped = isInvoicesStandalone
    ? oraViewRaw
    : oraViewRaw === 'detail' || oraViewRaw === 'invoice'
      ? 'summary'
      : oraViewRaw;
  let oraView = (
    isInvoicesStandalone
      ? ['invoice-sum', 'invoice']
      : ['summary', 'cat-amt-qty', 'invoice-sum', 'cat-totals', 'all-reps']
  ).includes(oraViewMapped)
    ? oraViewMapped
    : isInvoicesStandalone
      ? 'invoice-sum'
      : 'summary';
  if (isCatTotalsStandalone && oraView !== 'cat-amt-qty') oraView = 'cat-totals';
  if (isAllRepsStandalone) oraView = 'all-reps';
  if (isInvoicesStandalone && oraView !== 'invoice' && oraView !== 'invoice-sum') {
    oraView = 'invoice-sum';
  }
  // GET مع run=1 (بعد التحويل من POST أو رابط مباشر)
  const run =
    String(params.run || '') === '1' ||
    oraMode === 'all_oracle' ||
    oracleRepNos.length > 0 ||
    customerIds.length > 0 ||
    categoryIds.length > 0 ||
    sizeIds.length > 0 ||
    reportYears.length > 0 ||
    reportMonths.length > 0;
  const uid = Number(req.session.user?.id || 0) || 0;
  const yearNow = new Date().getFullYear();
  const monthNow = new Date().getMonth() + 1;
  const todayIso = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  // بدون سنة/شهر: مع عميل/مندوب نعرض السنة الحالية كاملة؛ وإلا الشهر الحالي لتقليل حجم Oracle
  if (run && !reportYears.length && !reportMonths.length) {
    reportYears = [yearNow];
    if (!customerIds.length && !oracleRepNos.length) {
      reportMonths = [monthNow];
    }
  }
  const range = {
    from: `${yearNow}-${String(monthNow).padStart(2, '0')}-01`,
    to: todayIso(),
  };

  const parseManNo = (code) => {
    const c = String(code || '').trim();
    if (/^[1-9]\d*$/.test(c)) return Number(c);
    const m = c.match(/(\d+)/);
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n < 100000) return n;
    }
    return 0;
  };
  const addRepCodeKeys = (set, code) => {
    const raw = String(code || '').trim();
    if (!raw) return;
    set.add(raw);
    const man = parseManNo(raw);
    if (man > 0) set.add(String(man));
  };

  // قائمة المندوب دائماً من Oracle (Forms) — ليس من هايبكس
  const hypexReps = await q.listRepsSimple();
  const hypexNameByMan = new Map();
  for (const r of hypexReps || []) {
    const manNo = parseManNo(r.code);
    if (manNo < 1 || hypexNameByMan.has(manNo)) continue;
    const nm = String(r.name_ar || '').trim();
    if (nm) hypexNameByMan.set(manNo, nm);
  }
  let reps = [];
  const seen = new Set();
  const oraRows = await loadOracleRepPickerRows(uid);
  for (const r of oraRows) {
    const manNo = Number(r.id) || parseManNo(r.code);
    if (manNo < 1 || seen.has(manNo)) continue;
    seen.add(manNo);
    const nm = String(r.name_ar || '').trim() || `مندوب ${manNo}`;
    reps.push({ id: manNo, code: String(manNo), name_ar: nm });
  }
  reps.sort((a, b) => String(a.name_ar).localeCompare(String(b.name_ar), 'ar'));

  const db = require('../db');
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
  } catch (e) {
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
  } catch (e) {
    /* optional table */
  }
  for (const c of customers || []) {
    const cid = String(Number(c.id) || 0);
    if (!custRepCodes.has(cid)) custRepCodes.set(cid, new Set());
    addRepCodeKeys(custRepCodes.get(cid), c.primary_rep_code);
  }
  const linkedOracleAccs = new Set();
  if (showAllSales) {
    let linkCustomers = [];
    try {
      linkCustomers = await db.query(
        `SELECT c.id, c.code, IFNULL(c.oracle_key, '') AS oracle_key,
                IFNULL(r.code, '') AS primary_rep_code
         FROM crm_customer c
         LEFT JOIN crm_sales_rep r ON r.id = c.sales_rep_id`
      );
    } catch (eLink) {
      linkCustomers = [];
    }
    for (const c of linkCustomers || []) {
      const cid = String(Number(c.id) || 0);
      const codes = new Set(custRepCodes.get(cid) || []);
      addRepCodeKeys(codes, c.primary_rep_code);
      let linked = false;
      for (const code of codes) {
        if (parseManNo(code) > 0) {
          linked = true;
          break;
        }
      }
      if (!linked) continue;
      const keyOra = String(c.oracle_key || '').replace(/\D+/g, '').replace(/^0+/, '');
      const keyCode = String(c.code || '').replace(/\D+/g, '').replace(/^0+/, '');
      if (keyOra) linkedOracleAccs.add(keyOra);
      if (keyCode) linkedOracleAccs.add(keyCode);
    }
  }
  // فئات النظام الحالي فقط — استبعاد الفئات المزامَنة من Oracle (oracle_key)
  let categories = [];
  try {
    categories = await db.query(
      `SELECT id, name_ar FROM inv_item_category
       WHERE is_active = 1
         AND (oracle_key IS NULL OR TRIM(oracle_key) = '')
       ORDER BY name_ar`
    );
  } catch (e) {
    try {
      categories = await db.query(
        `SELECT id, name_ar FROM inv_item_category WHERE is_active = 1 ORDER BY name_ar`
      );
    } catch (e2) {
      try {
        categories = await db.query(
          `SELECT id, name_ar FROM inv_item_category ORDER BY name_ar`
        );
      } catch (e3) {
        categories = [];
      }
    }
  }
  let sizes = [];
  try {
    try {
      const mastersSvc = require('../inventory/mastersService');
      if (mastersSvc.ensureItemSizeSchema) await mastersSvc.ensureItemSizeSchema();
    } catch (eSz0) { /* optional */ }
    sizes = await db.query(
      `SELECT id, name_ar FROM inv_item_size WHERE is_active = 1 ORDER BY sort_order, name_ar`
    );
  } catch (eSz) {
    try {
      sizes = await db.query(`SELECT id, name_ar FROM inv_item_size ORDER BY name_ar`);
    } catch (eSz2) {
      sizes = [];
    }
  }
  const custAccOf = (picked) => {
    const raw = String(picked?.oracle_key || '').trim() || String(picked?.code || '').trim();
    return String(raw).replace(/\D+/g, '').replace(/^0+/, '');
  };
  let scopeCustomerIds = customerIds.slice();
  // مجاميع الفئات / مبيعات المندوب: حسب ربط العميل الحالي في هايبكس
  // (يشمل فواتير العميل القديمة حتى لو MAN_NUM كان لمندوب آخر) — دون تغيير كشف حركات مادة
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
  const customerIdFilter = customerIds.length
    ? new Set(customerIds.map((id) => Number(id)).filter((id) => id > 0))
    : null;
  // كل المندوبين أو المحددون: عملاء الربط الحالي في هايبكس
  const targetRepNos =
    oracleRepNos.length > 0
      ? oracleRepNos.slice()
      : (oraMode === 'all_oracle' || isAllRepsStandalone || !customerIds.length)
        ? (reps || []).map((r) => Number(r.id) || 0).filter((n) => n > 0)
        : [];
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
    scopeCustomerIds = (customers || [])
      .filter((c) => {
        const acc = custAccOf(c);
        return acc && accToRep.has(acc);
      })
      .map((c) => Number(c.id) || 0)
      .filter((id) => id > 0);
  } else {
    customerIds.forEach((id) => {
      const picked = (customers || []).find((c) => Number(c.id) === id);
      if (picked) pushAcc(picked, 0);
    });
    scopeCustomerIds = customerIds.slice();
  }
  let showAllSelectedAccs = [];
  if (showAllSales) {
    filterOracleRep = true;
    if (customerIds.length) {
      const ph = customerIds.map(() => '?').join(',');
      let pickedRows = [];
      try {
        pickedRows = await db.query(
          `SELECT id, code, IFNULL(oracle_key, '') AS oracle_key
           FROM crm_customer
           WHERE id IN (${ph})`,
          customerIds
        );
      } catch (ePick) {
        pickedRows = [];
      }
      const seenPick = new Set();
      for (const c of pickedRows || []) {
        const acc = custAccOf(c);
        if (!acc || seenPick.has(acc)) continue;
        seenPick.add(acc);
        showAllSelectedAccs.push(acc);
      }
    }
  }
  const catNames = [];
  categoryIds.forEach((id) => {
    if (id === 'none') {
      catNames.push('بدون فئة');
      return;
    }
    const row = (categories || []).find((c) => String(c.id) === id);
    const name = String(row?.name_ar || '').trim();
    if (name) catNames.push(name);
  });
  const sizeNames = [];
  sizeIds.forEach((id) => {
    if (id === 'none') {
      sizeNames.push('بدون حجم');
      return;
    }
    const row = (sizes || []).find((s) => String(s.id) === id);
    const name = String(row?.name_ar || '').trim();
    if (name) sizeNames.push(name);
  });

  const period = (() => {
    let years = [...new Set(reportYears)].sort((a, b) => a - b);
    let months = [...new Set(reportMonths)].sort((a, b) => a - b);
    if (!years.length && !months.length) {
      return { from: range.from, to: range.to, yearMonths: [] };
    }
    if (!years.length) {
      const y1 = Number(String(range.from).slice(0, 4)) || new Date().getFullYear();
      const y2 = Number(String(range.to).slice(0, 4)) || y1;
      for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y += 1) years.push(y);
    }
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
    return { from: from || range.from, to: to || range.to, yearMonths };
  })();
  range.from = period.from;
  range.to = period.to;

  const fmtQty = (n) => {
    const x = Number(n);
    if (!Number.isFinite(x)) return '0';
    return x.toLocaleString('en-US', { maximumFractionDigits: 3 });
  };

  let err = '';
  let rows = [];
  let returnRows = [];
  let netRows = [];
  let invoiceDiscounts = [];
  let totals = { qty: 0, bonus: 0, amount: 0, vou_disc: 0, reps: 0, items: 0 };
  let netTotals = { qty: 0, bonus: 0, amount: 0, vou_disc: 0, net_after_disc: 0, reps: 0, items: 0 };
  let oraDebug = null;
  let repName = '';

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
    // اسم المندوب من ربط هايبكس الحالي (أو Oracle إن لم يُعاد تعيينه)
    const rep_name = named || fromList || current || (no > 0 ? `مندوب ${no}` : '');
    const mapped = { ...r, rep_no: no, rep_name };
    if (showAllSales && no < 1 && !String(mapped.rep_name || '').trim()) {
      mapped.rep_name = 'بدون مندوب';
    }
    return mapped;
  };
  const markUnlinkedCustomer = (r) => {
    if (!showAllSales) return r;
    const acc = String(r.customer_acc || '').replace(/\D+/g, '').replace(/^0+/, '');
    if (acc && linkedOracleAccs.has(acc)) return r;
    return { ...r, customer_name: 'عميل غير مربوط بمندوب' };
  };

  /** تعزيز الفئة من بطاقة المادة في MySQL (باركود / SKU / oracle_key) — مرة واحدة لكل التقرير */
  let localCatByKey = null;
  const buildLocalCatMap = async (lists) => {
    if (localCatByKey) return localCatByKey;
    const codeSet = new Set();
    for (const list of lists) {
      for (const row of list || []) {
        for (const raw of [row.item_code, row.item_barcode, row.item_sku]) {
          const k = String(raw || '').trim();
          if (k) codeSet.add(k);
          const digits = k.replace(/\D+/g, '');
          const norm = digits.replace(/^0+/, '') || digits;
          if (norm) codeSet.add(norm);
        }
      }
    }
    const codes = [...codeSet];
    let items = [];
    try {
      if (codes.length && codes.length <= 6000) {
        const chunkSize = 400;
        for (let i = 0; i < codes.length; i += chunkSize) {
          const chunk = codes.slice(i, i + chunkSize);
          const ph = chunk.map(() => '?').join(',');
          const params = [...chunk, ...chunk, ...chunk];
          try {
            let part = [];
            try {
              part = await db.query(
                `SELECT i.sku, i.barcode, IFNULL(i.oracle_key, '') AS oracle_key,
                        NULLIF(TRIM(c.name_ar), '') AS cat_name,
                        NULLIF(TRIM(sz.name_ar), '') AS size_name
                 FROM inv_item i
                 LEFT JOIN inv_item_category c ON c.id = i.category_id
                 LEFT JOIN inv_item_size sz ON sz.id = i.size_id
                 WHERE i.sku IN (${ph}) OR i.barcode IN (${ph}) OR IFNULL(i.oracle_key, '') IN (${ph})`,
                params
              );
            } catch (eSzJoin) {
              part = await db.query(
                `SELECT i.sku, i.barcode, IFNULL(i.oracle_key, '') AS oracle_key,
                        NULLIF(TRIM(c.name_ar), '') AS cat_name
                 FROM inv_item i
                 LEFT JOIN inv_item_category c ON c.id = i.category_id
                 WHERE i.sku IN (${ph}) OR i.barcode IN (${ph}) OR IFNULL(i.oracle_key, '') IN (${ph})`,
                params
              );
            }
            items = items.concat(part || []);
          } catch (eChunk) {
            /* جرّب التحميل الكامل لاحقاً */
          }
        }
      }
      if (!items.length) {
        // لا تحمّل جدول المخزون كاملاً — يجمّد التقرير على البيانات الكبيرة
        localCatByKey = new Map();
        return localCatByKey;
      }
    } catch (e) {
      localCatByKey = new Map();
      return localCatByKey;
    }
    const put = (map, key, pack) => {
      const k = String(key || '').trim();
      if (!k || !pack || (!pack.cat && !pack.size)) return;
      const prev = map.get(k);
      if (!prev) map.set(k, pack);
      else {
        map.set(k, {
          cat: prev.cat || pack.cat,
          size: prev.size || pack.size,
          barcode: prev.barcode || pack.barcode,
          sku: prev.sku || pack.sku,
        });
      }
      const digits = k.replace(/\D+/g, '');
      const norm = digits.replace(/^0+/, '') || digits;
      if (norm && norm !== k) {
        const prevN = map.get(norm);
        if (!prevN) map.set(norm, pack);
        else {
          map.set(norm, {
            cat: prevN.cat || pack.cat,
            size: prevN.size || pack.size,
            barcode: prevN.barcode || pack.barcode,
            sku: prevN.sku || pack.sku,
          });
        }
      }
    };
    const byKey = new Map();
    for (const it of items || []) {
      const barcode = String(it.barcode || '').trim();
      const sku = String(it.sku || '').trim();
      let cat = String(it.cat_name || '').trim();
      const size = String(it.size_name || '').trim();
      if (!excelCats.isExcelCategory(cat)) {
        const fromXl = excelCats.lookupExcelCategory(barcode, sku, it.oracle_key);
        if (fromXl) cat = fromXl;
      }
      if (!cat) {
        cat = excelCats.lookupExcelCategory(barcode, sku, it.oracle_key) || '';
      }
      if (!cat && !size) continue;
      const pack = { cat, size, barcode, sku };
      put(byKey, it.oracle_key, pack);
      put(byKey, sku, pack);
      put(byKey, barcode, pack);
    }
    localCatByKey = byKey;
    return byKey;
  };
  const enrichRowsLocalCats = async (list, sharedMap) => {
    if (!Array.isArray(list) || !list.length) return list;
    const byKey = sharedMap || (await buildLocalCatMap([list]));
    const lookup = (row) => {
      const keys = [
        row.item_code,
        row.item_barcode,
        row.item_sku,
        String(row.item_code || '').replace(/\D+/g, ''),
        String(row.item_barcode || '').replace(/\D+/g, ''),
      ];
      for (const raw of keys) {
        const k = String(raw || '').trim();
        if (!k) continue;
        if (byKey.has(k)) return byKey.get(k);
        const norm = k.replace(/\D+/g, '').replace(/^0+/, '') || k.replace(/\D+/g, '');
        if (norm && byKey.has(norm)) return byKey.get(norm);
      }
      const xl = excelCats.lookupExcelCategory(...keys);
      if (xl) return { cat: xl, barcode: '', sku: '' };
      return null;
    };
    return list.map((row) => {
      const cur = String(row.cat_name || '').trim();
      const hit = lookup(row);
      const code = String(row.item_code || '').trim();
      if (!hit) {
        if ((!row.item_barcode || !String(row.item_barcode).trim()) && /^\d{8,}$/.test(code)) {
          return { ...row, item_barcode: code };
        }
        return row;
      }
      const needCat =
        !cur || cur === 'بدون فئة' || (excelCats.isExcelCategory(hit.cat) && !excelCats.isExcelCategory(cur));
      return {
        ...row,
        cat_name: needCat ? hit.cat || cur : cur,
        size_name: String(row.size_name || '').trim() || hit.size || '',
        item_barcode: String(row.item_barcode || '').trim() || hit.barcode || (/^\d{8,}$/.test(code) ? code : ''),
        item_sku: String(row.item_sku || '').trim() || hit.sku || '',
      };
    });
  };

  if (run) {
    if (oracleRepNos.length === 1) {
      repName =
        reps.find((r) => Number(r.id) === oracleRepNos[0])?.name_ar ||
        `مندوب ${oracleRepNos[0]}`;
    } else if (oracleRepNos.length > 1) {
      repName = `${oracleRepNos.length} مندوبين (Oracle)`;
    } else if (oraMode === 'all_oracle') {
      repName = 'جميع مندوبي Oracle';
    }
    const fetchCustAccs = showAllSales ? showAllSelectedAccs : custAccs;
    if (!showAllSales && filterOracleRep === false && targetRepNos.length && !custAccs.length) {
      err = 'لا يوجد عملاء مربوطون بالمندوب المحدد في هايبكس، أو حساباتهم غير مربوطة بـ Oracle.';
    } else if (customerIds.length && !fetchCustAccs.length) {
      err = 'العملاء المحددون غير مربوطين بحساب في Oracle.';
    } else if (fetchCustAccs.length > 4000) {
      err = 'عدد العملاء المحددين كبير جداً. اختر مندوباً أو قلّل العملاء، أو اترك «كل العملاء».';
    } else {
    const data = await accNative.run('oracle_rep_item_sales', uid, {
      from: range.from,
      to: range.to,
      store,
      // ربط هايبكس: لا نفلتر بـ MAN_NUM — نجلب مبيعات عملاء المندوب (بما فيها فواتير قديمة)
      rep_no: filterOracleRep && oracleRepNos.length === 1 ? oracleRepNos[0] : null,
      rep_nos: filterOracleRep && oracleRepNos.length > 1 ? oracleRepNos : [],
      cust_accs: fetchCustAccs,
      // لا ترسل تصفية فئة لأوراكل — نحتاج كل بنود الفاتورة لتوزيع VOU_DISC؛ التصفية للعرض فقط عبر catNames
      cat_names: [],
      year_months: period.yearMonths,
      filter_oracle_rep: filterOracleRep,
      all_movements: showAllSales && oracleRepNos.length === 0,
    });
    if (!data || data.ok === false) {
      let rawErr = String(data?.error || data?.message || 'تعذر الاتصال بـ Oracle.');
      if (/<!doctype html|<html[\s>]|cPanel|تعذر إكمال الطلب|حدث خطأ داخلي/i.test(rawErr)) {
        rawErr =
          'تعذر إكمال التقرير على الخادم. اختر مندوباً أو سنة/شهراً محدداً ثم أعد المحاولة.';
      } else if (/Allowed memory size/i.test(rawErr)) {
        rawErr = 'نفدت الذاكرة أثناء التقرير. قلّل الفلاتر (مندوب/سنة/شهر) ثم أعد المحاولة.';
      } else if (rawErr.length > 320) {
        rawErr = rawErr.slice(0, 320) + '…';
      }
      err = rawErr;
    } else {
      const mappedSales = (Array.isArray(data.rows) ? data.rows : []).map(mapOraRow).map(markUnlinkedCustomer);
      const mappedReturns = (Array.isArray(data.return_rows) ? data.return_rows : []).map(mapOraRow).map(markUnlinkedCustomer);
      const sharedCatMap = await buildLocalCatMap([mappedSales, mappedReturns]);
      rows = await enrichRowsLocalCats(mappedSales, sharedCatMap);
      returnRows = await enrichRowsLocalCats(mappedReturns, sharedCatMap);
      invoiceDiscounts = Array.isArray(data.invoice_discounts) ? data.invoice_discounts : [];
      oraDebug = data.debug && typeof data.debug === 'object' ? data.debug : null;
      netRows = rows.concat(
        returnRows.map((r) => ({
          ...r,
          doc_kind: 'R',
          qty: -(Number(r.qty) || 0),
          bonus: -(Number(r.bonus) || 0),
          amount: -(Number(r.amount) || 0),
        }))
      );
      // فرض فئات الاكسل على كل الصفوف قبل البناء
      const applyExcelCat = (r) => {
        const code = String(r.item_code || '').trim();
        const barcode =
          String(r.item_barcode || '').trim() || (/^\d{8,}$/.test(code) ? code : '');
        const cur = String(r.cat_name || '').trim();
        const xl = excelCats.lookupExcelCategory(barcode, code, r.item_sku);
        if (xl && (!cur || cur === 'بدون فئة' || !excelCats.isExcelCategory(cur))) {
          return { ...r, cat_name: xl, item_barcode: barcode || String(r.item_barcode || '') };
        }
        if (!String(r.item_barcode || '').trim() && barcode) {
          return { ...r, item_barcode: barcode };
        }
        return r;
      };
      rows = rows.map(applyExcelCat);
      returnRows = returnRows.map(applyExcelCat);
      netRows = netRows.map(applyExcelCat);
      // لا نفلتر الفئات قبل البناء: نحتاج كل بنود الفاتورة لتوزيع خصم VOU_DISC حسب الفئة
      if (sizeNames.length) {
        // فلتر الحجم من بطاقة المادة فقط (inv_item.size_id → inv_item_size.name_ar)
        const allowExactSz = new Set(sizeNames.map((n) => String(n).trim()).filter(Boolean));
        const allowLowerSz = new Set([...allowExactSz].map((n) => n.toLowerCase()));
        const keepSize = (r) => {
          const sz = String(r.size_name || '').trim() || 'بدون حجم';
          return allowExactSz.has(sz) || allowLowerSz.has(sz.toLowerCase());
        };
        rows = rows.filter(keepSize);
        returnRows = returnRows.filter(keepSize);
        netRows = netRows.filter(keepSize);
      }
      if (filterOracleRep === false && targetRepNos.length > 0) {
        const allowReps = new Set(targetRepNos.map(Number));
        const keep = (r) => allowReps.has(Number(r.rep_no) || 0);
        rows = rows.filter(keep);
        returnRows = returnRows.filter(keep);
        netRows = netRows.filter(keep);
      } else if (oracleRepNos.length > 1) {
        const allowReps = new Set(oracleRepNos.map(Number));
        const keep = (r) => allowReps.has(Number(r.rep_no) || 0);
        rows = rows.filter(keep);
        returnRows = returnRows.filter(keep);
        netRows = netRows.filter(keep);
      }
      netRows.sort((a, b) => {
        const c = (Number(a.rep_no) || 0) - (Number(b.rep_no) || 0);
        if (c) return c;
        const c2 = String(a.customer_name || '').localeCompare(String(b.customer_name || ''), 'ar');
        if (c2) return c2;
        const c3 = String(a.sale_date || '').localeCompare(String(b.sale_date || ''));
        if (c3) return c3;
        return (Number(a.invoice_no) || 0) - (Number(b.invoice_no) || 0);
      });
      totals = data.totals && typeof data.totals === 'object' ? data.totals : totals;
      const retAmtFallback = returnRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
      const netAmtFallback =
        (Number(totals.amount) || 0) - retAmtFallback;
      const vouDiscNet =
        (Number(totals.vou_disc) || 0) -
        (Number(data.return_totals?.vou_disc) || 0);
      const vouTaxNet =
        (Number(totals.vou_tax) || 0) -
        (Number(data.return_totals?.vou_tax) || 0);
      netTotals =
        data.net_totals && typeof data.net_totals === 'object'
          ? { ...data.net_totals }
          : {
              qty: (Number(totals.qty) || 0) - returnRows.reduce((s, r) => s + (Number(r.qty) || 0), 0),
              bonus: (Number(totals.bonus) || 0) - returnRows.reduce((s, r) => s + (Number(r.bonus) || 0), 0),
              amount: netAmtFallback,
              vou_disc: vouDiscNet,
              vou_tax: vouTaxNet,
              net_after_disc: netAmtFallback - vouDiscNet,
              forms_net: netAmtFallback - vouDiscNet,
              reps: totals.reps,
              items: rows.length + returnRows.length,
            };
      // مرجع Forms من استعلام الفاتورة في PHP يتقدّم على إعادة الحساب من البنود
      if (data.net_totals?.forms_net != null && Number.isFinite(Number(data.net_totals.forms_net))) {
        netTotals.forms_net = Number(data.net_totals.forms_net);
        netTotals.net_after_disc = Number(
          data.net_totals.net_after_disc != null
            ? data.net_totals.net_after_disc
            : data.net_totals.forms_net
        );
      } else if (netTotals.net_after_disc == null) {
        netTotals.net_after_disc =
          (Number(netTotals.amount) || 0) - (Number(netTotals.vou_disc) || 0);
      }
      if (netTotals.forms_net == null) {
        netTotals.forms_net = Number(netTotals.net_after_disc) || 0;
      }
      if (!rows.length && !returnRows.length && data.message) err = String(data.message);
    }
    }
  }

  const itemCodesOf = (r) => {
    const id = String(r.item_code || '').trim();
    const barcode = String(r.item_barcode || '').trim();
    const sku = String(r.item_sku || '').trim();
    const code = barcode || (sku && sku !== id ? sku : '');
    return { id, code };
  };
  const itemRow = (r, groupId) => {
    const qty = Number(r.qty) || 0;
    const bonus = Number(r.bonus) || 0;
    const amount = Number(r.amount) || 0;
    const codes = itemCodesOf(r);
    return `<tr class="ora-item" data-ora-lines="${groupId}" hidden>
      <td>${esc(r.cat_name || 'بدون فئة')}</td>
      <td class="si-num ora-code" dir="ltr">${esc(codes.id)}</td>
      <td class="si-num ora-code" dir="ltr">${esc(codes.code)}</td>
      <td class="ora-name">${esc(r.item_name || '')}</td>
      <td class="si-num" dir="ltr">${esc(fmtQty(qty))}</td>
      <td class="si-num ora-qty-extra" dir="ltr">${bonus ? esc(fmtQty(bonus)) : ''}</td>
      <td class="si-num" dir="ltr">${esc(fmtAmt(amount))}</td>
    </tr>`;
  };
  let rowsHtml = '';
  let groupSeq = 0;
  // by-item = التصميم السابق (مواد العميل والفئات القابلة للفتح). by-customer = الفئات أعمدة وأسماء العملاء صفوف.
  const oraLayout = 'by-customer';
  if (oraLayout === 'by-item' && rows.length) {
    let i = 0;
    while (i < rows.length) {
      const repStart = i;
      const no = Number(rows[i].rep_no) || 0;
      while (i < rows.length && (Number(rows[i].rep_no) || 0) === no) i += 1;
      const repRows = rows.slice(repStart, i);
      const repLabel = String(repRows[0].rep_name || '').trim() || (no > 0 ? `مندوب ${no}` : '');
      const customers = [];
      let j = 0;
      while (j < repRows.length) {
        const acc = String(repRows[j].customer_acc || '');
        const slice = [];
        while (j < repRows.length && String(repRows[j].customer_acc || '') === acc) {
          slice.push(repRows[j]);
          j += 1;
        }
        customers.push(slice);
      }
      let repQty = 0;
      let repAmt = 0;
      customers.forEach((slice) => {
        const custLabel = String(slice[0].customer_name || slice[0].customer_acc || '—');
        const cats = [];
        let c = 0;
        while (c < slice.length) {
          const cat = String(slice[c].cat_name || 'بدون فئة');
          const lines = [];
          let catQty = 0;
          let catAmt = 0;
          let catBonus = 0;
          while (c < slice.length && String(slice[c].cat_name || 'بدون فئة') === cat) {
            const qty = Number(slice[c].qty) || 0;
            const bonus = Number(slice[c].bonus) || 0;
            const amount = Number(slice[c].amount) || 0;
            catQty += qty;
            catBonus += bonus;
            catAmt += amount;
            lines.push(slice[c]);
            c += 1;
          }
          cats.push({ cat, lines, catQty, catBonus, catAmt });
        }
        const custQty = cats.reduce((s, x) => s + x.catQty, 0);
        const custBonus = cats.reduce((s, x) => s + (x.catBonus || 0), 0);
        const custAmt = cats.reduce((s, x) => s + x.catAmt, 0);
        repQty += custQty;
        repAmt += custAmt;
        let body = cats
          .map((g) => {
            groupSeq += 1;
            const id = `ora-g-${groupSeq}`;
            const head = `<tr class="ora-cat-head" data-ora-toggle="${id}" data-open="0">
              <td colspan="4"><span class="ora-arrow" aria-hidden="true"></span>${esc(g.cat)}</td>
              <td class="si-num" dir="ltr">${esc(fmtQty(g.catQty))}</td>
              <td class="si-num ora-qty-extra" dir="ltr">${g.catBonus ? esc(fmtQty(g.catBonus)) : ''}</td>
              <td class="si-num" dir="ltr">${esc(fmtAmt(g.catAmt))}</td>
            </tr>`;
            return head + g.lines.map((line) => itemRow(line, id)).join('');
          })
          .join('');
        body += `<tr class="ora-cust-final">
          <td colspan="4">المجموع النهائي لمبيعات العميل</td>
          <td class="si-num" dir="ltr">${esc(fmtQty(custQty))}</td>
          <td class="si-num ora-qty-extra" dir="ltr">${custBonus ? esc(fmtQty(custBonus)) : ''}</td>
          <td class="si-num" dir="ltr">${esc(fmtAmt(custAmt))}</td>
        </tr>`;
        rowsHtml += `<section class="ora-cust-block">
          <header class="ora-cust-head">
            <div class="ora-rep">المندوب: ${esc(repLabel)}</div>
            <div class="ora-who">العميل: ${esc(custLabel)}</div>
          </header>
          <div class="si-table-wrap ora-portrait-wrap">
            <table class="si-table ora-portrait-table">
              <thead><tr>
                <th class="ora-vhead">فئة</th>
                <th class="ora-vhead">ايدي</th>
                <th class="ora-vhead">كود</th>
                <th class="ora-vhead">اسم المادة</th>
                <th class="ora-vhead">الكمية</th>
                <th class="ora-vhead">إضافي</th>
                <th class="ora-vhead">المبلغ</th>
              </tr></thead>
              <tbody>${body}</tbody>
            </table>
          </div>
        </section>`;
      });
      rowsHtml += `<p class="ora-rep-total">إجمالي المندوب ${esc(repLabel)} — الكمية ${esc(fmtQty(repQty))} — المبلغ ${esc(fmtAmt(repAmt))}</p>`;
    }
    rowsHtml += `<p class="ora-grand">الإجمالي — الكمية ${esc(fmtQty(totals.qty))} — إضافي ${esc(fmtQty(totals.bonus || 0))} — المبلغ ${esc(fmtAmt(totals.amount))}</p>`;
  } else if (rows.length || netRows.length) {
    const invBase = basePath.ensurePrefixed('/sales/reports/oracle-sales-invoice');
    const compareYears =
      reportYears.length > 1 ? [...new Set(reportYears.map((y) => Number(y) || 0).filter((y) => y >= 2000))].sort((a, b) => a - b) : [];
    const yearCompare = compareYears.length > 1;
    const normAccKey = (a) => String(a || '').replace(/\D+/g, '').replace(/^0+/, '') || String(a || '').trim();
    // خصم رأس الفاتورة كما في أوراكل: الصافي = الإجمالي − VOU_DISC
    // مهم: لا نجمّع الخصم على العميل فقط — عند كل المندوبين يُنسب خصم فواتير مندوب آخر لنفس العميل
    const allocDisc = (parts, discTotal) => {
      const vals = (parts || []).map((n) => Number(n) || 0);
      const disc = Number(discTotal) || 0;
      if (!vals.length || !disc) return vals.slice();
      const sum = vals.reduce((s, n) => s + n, 0);
      if (!sum) return vals.slice();
      let used = 0;
      return vals.map((g, idx) => {
        if (idx === vals.length - 1) return Math.round((g - (disc - used)) * 1000) / 1000;
        const share = Math.round(((disc * g) / sum) * 1000) / 1000;
        used += share;
        return Math.round((g - share) * 1000) / 1000;
      });
    };
    const invDiscLookup = new Map();
    const invTaxLookup = new Map();
    // مفاتيح متعددة: مع/بدون مندوب ومع/بدون عميل — لأن MAX(CUST_ACC) قد لا يطابق سطر الحركة
    for (const d of invoiceDiscounts || []) {
      const acc = normAccKey(d.customer_acc);
      const y = Number(d.invoice_year) || 0;
      const n = Number(d.invoice_no) || 0;
      const rep = Number(d.rep_no) || 0;
      const kind = String(d.doc_kind || 'S').toUpperCase() === 'R' ? 'R' : 'S';
      if (n < 1) continue;
      const disc = Number(d.vou_disc) || 0;
      const tax = Number(d.vou_tax) || 0;
      const keys = [
        `${kind}|${rep}|${y}|${n}|${acc}`,
        `${kind}|${rep}|${y}|${n}|`,
        `${kind}|${y}|${n}|${acc}`,
        `${kind}|${y}|${n}|`,
      ];
      keys.forEach((key) => {
        if (!invDiscLookup.has(key) && disc) invDiscLookup.set(key, disc);
        if (!invTaxLookup.has(key) && tax) invTaxLookup.set(key, tax);
      });
    }
    const lookupInvAmt = (map, kind, repNo, year, num, acc) => {
      const a = normAccKey(acc);
      const k = String(kind || 'S').toUpperCase() === 'R' ? 'R' : 'S';
      const y = Number(year) || 0;
      const n = Number(num) || 0;
      const r = Number(repNo) || 0;
      if (n < 1) return 0;
      const tryKeys = [
        `${k}|${r}|${y}|${n}|${a}`,
        `${k}|${r}|${y}|${n}|`,
        `${k}|${y}|${n}|${a}`,
        `${k}|${y}|${n}|`,
      ];
      for (const key of tryKeys) {
        if (map.has(key)) return Number(map.get(key)) || 0;
      }
      return 0;
    };
    const lookupInvDisc = (kind, repNo, year, num, acc) =>
      lookupInvAmt(invDiscLookup, kind, repNo, year, num, acc);
    const lookupInvTax = (kind, repNo, year, num, acc) =>
      lookupInvAmt(invTaxLookup, kind, repNo, year, num, acc);
    const sumRepVouDisc = (repNo) => {
      const r = Number(repNo) || 0;
      let sum = 0;
      let found = false;
      for (const d of invoiceDiscounts || []) {
        const dRep = Number(d.rep_no) || 0;
        if (r > 0 && dRep > 0 && dRep !== r) continue;
        if (r > 0 && dRep > 0) found = true;
        else if (r > 0 && dRep < 1) continue;
        const disc = Number(d.vou_disc) || 0;
        if (!disc) continue;
        const kind = String(d.doc_kind || 'S').toUpperCase() === 'R' ? 'R' : 'S';
        sum += kind === 'R' ? -disc : disc;
      }
      return { sum, found };
    };
    const buildOraViews = (sourceRows, viewOpts = {}) => {
    const needDetail = !!viewOpts.needDetail;
    const needInvoice = !!viewOpts.needInvoice;
    let summaryHtml = '';
    let catAmtQtyHtml = '';
    let detailHtml = '';
    let invoiceHtml = '';
    let invoiceSumHtml = '';
    let catTotalsHtml = '';
    // مجاميع نهائية لكل المندوبين (نهاية التقرير)
    const emptyGrandYear = () => ({
      gross: 0,
      disc: 0,
      net: 0,
      sale: 0,
      retQty: 0,
      retAmt: 0,
      tax: 0,
      qty: 0,
      bonus: 0,
    });
    const grandAll = {
      reps: 0,
      gross: 0,
      disc: 0,
      net: 0,
      sale: 0,
      retQty: 0,
      retAmt: 0,
      tax: 0,
      qty: 0,
      bonus: 0,
      byYear: new Map(compareYears.map((y) => [y, emptyGrandYear()])),
    };
    const rowYearOf = (r) => {
      const fromDate = Number(String(r?.sale_date || '').slice(0, 4)) || 0;
      if (fromDate >= 2000) return fromDate;
      return Number(r?.invoice_year) || 0;
    };
    let i = 0;
    while (i < sourceRows.length) {
      const repStart = i;
      const no = Number(sourceRows[i].rep_no) || 0;
      while (i < sourceRows.length && (Number(sourceRows[i].rep_no) || 0) === no) i += 1;
      const repRows = sourceRows.slice(repStart, i);
      const repLabel = String(repRows[0].rep_name || '').trim() || (no > 0 ? `مندوب ${no}` : '');
      const catSeen = new Set();
      const catOrder = [];
      const custMap = new Map();
      const invMap = new Map();
      const yearHeadGroup = (title, withDiff, catDiff = false, opts = {}) => {
        const extra = opts.extraClass || '';
        const catIdx = opts.catIdx;
        const catAttrs =
          catIdx != null ? ` data-ora-cat-idx="${catIdx}" data-ora-cat-name="${esc(title)}"` : '';
        // مجموعة السنوات فقط — عمود الفرق منفصل حتى لا ينكسر الجدول عند إخفاء فرق الفئات
        const yearsSpan = Math.max(1, compareYears.length);
        let html = `<th class="ora-vhead ora-year-group ${extra}" colspan="${yearsSpan}"${catAttrs} title="${esc(
          title
        )}"><span class="ora-cat-title">${esc(title)}</span></th>`;
        if (withDiff && compareYears.length > 1) {
          const diffClass = catDiff ? ' ora-cat-diff-head' : '';
          html += `<th class="ora-vhead ora-year-group ora-ydiff-group${diffClass} ${extra}" colspan="1"${catAttrs} title="الفرق — ${esc(
            title
          )}"><span class="ora-cat-title">الفرق</span></th>`;
        }
        return html;
      };
      const yearHeadCells = (title, withDiff, catDiff = false, opts = {}) => {
        const extra = opts.extraClass || '';
        const catIdx = opts.catIdx;
        const sortBase = opts.sortBase || 'y';
        const catAttrs =
          catIdx != null ? ` data-ora-cat-idx="${catIdx}" data-ora-cat-name="${esc(title)}"` : '';
        const heads = compareYears
          .map((y) => {
            const sortKey = `${sortBase}_y${y}`;
            return `<th class="ora-vhead ora-year-col js-sort-th ${extra}" data-sort="${sortKey}" data-sort-type="number" data-ora-year="${y}"${catAttrs} title="${esc(
              title
            )} ${y}">${y}</th>`;
          })
          .join('');
        if (!withDiff || compareYears.length < 2) return heads;
        const diffClass = catDiff ? ' ora-cat-diff-head' : '';
        return (
          heads +
          `<th class="ora-vhead ora-year-col ora-ydiff-head js-sort-th${diffClass} ${extra}" data-sort="${sortBase}_diff" data-sort-type="number" data-ora-year="diff"${catAttrs} title="الفرق — ${esc(
            title
          )}">الفرق</th>`
        );
      };
      const yearValueCells = (byYear, withDiff, catDiff = false, opts = {}) => {
        const extra = opts.extraClass || '';
        const catIdx = opts.catIdx;
        const catName = opts.catName || '';
        const catAttrs =
          catIdx != null ? ` data-ora-cat-idx="${catIdx}" data-ora-cat-name="${esc(catName)}"` : '';
        const cells = compareYears
          .map((y) => {
            const a = Number(byYear?.get?.(y) || 0) || 0;
            return `<td class="si-num ora-year-col ${extra}" data-ora-year="${y}"${catAttrs} dir="ltr">${
              a ? esc(fmtAmt(a)) : ''
            }</td>`;
          })
          .join('');
        if (!withDiff || compareYears.length < 2) return cells;
        const first = Number(byYear?.get?.(compareYears[0]) || 0) || 0;
        const last = Number(byYear?.get?.(compareYears[compareYears.length - 1]) || 0) || 0;
        const diff = last - first;
        const sign = diff > 0 ? '+' : '';
        const diffClass = catDiff ? ' ora-cat-diff' : '';
        const diffText = !first && !last && !diff ? '' : esc(sign + fmtAmt(diff));
        return (
          cells +
          `<td class="si-num ora-year-col ora-ydiff-col${diffClass} ${extra}" data-ora-year="diff"${catAttrs} dir="ltr">${diffText}</td>`
        );
      };
      repRows.forEach((r) => {
        const name = String(r.item_name || r.item_code || '').trim();
        const code = String(r.item_code || '');
        const fromName = (name.match(/\d{8,}/) || [])[0] || '';
        let barcode = String(r.item_barcode || '').trim() || fromName;
        if (!barcode && /^\d{8,}$/.test(code)) barcode = code;
        // فرض فئة الاكسل هنا (آخر خط دفاع قبل الرسم)
        let cat = String(r.cat_name || '').trim() || 'بدون فئة';
        const xlCat = excelCats.lookupExcelCategory(barcode, code, r.item_sku, fromName);
        if (xlCat && (!excelCats.isExcelCategory(cat) || cat === 'بدون فئة')) {
          cat = xlCat;
        }
        if (!cat) cat = 'بدون فئة';
        const allowLowerCats = catNames.length
          ? new Set(catNames.map((n) => String(n).trim().toLowerCase()).filter(Boolean))
          : null;
        const catVisible = !allowLowerCats || allowLowerCats.has(cat.toLowerCase());
        const acc = String(r.customer_acc || '');
        const amount = Number(r.amount) || 0;
        const qty = Number(r.qty) || 0;
        const bonus = Number(r.bonus) || 0;
        const docKind = String(r.doc_kind || '').toUpperCase() === 'R' || amount < 0 || qty < 0 ? 'R' : 'S';
        const isRet = docKind === 'R';
        const saleDate = String(r.sale_date || '').trim();
        const invNo = Number(r.invoice_no) || 0;
        const invYear = Number(r.invoice_year) || 0;
        const saleYear = Number((saleDate.match(/^(\d{4})/) || [])[1]) || invYear || 0;
        const invKey = `${docKind}|${invYear}|${invNo}|${acc}`;
        if (!invMap.has(invKey)) {
          invMap.set(invKey, {
            docKind,
            invNo,
            invYear,
            saleDate,
            customer: String(r.customer_name || acc || '—'),
            customerAcc: acc,
            lines: [],
            qty: 0,
            bonus: 0,
            amount: 0,
            vouDisc: 0,
            vouTax: 0,
            allocDisc: 0,
            allocTax: 0,
          });
        }
        const inv = invMap.get(invKey);
        if (saleDate && (!inv.saleDate || saleDate < inv.saleDate)) inv.saleDate = saleDate;
        inv.qty += qty;
        inv.bonus += bonus;
        inv.amount += amount;
        const rowVou = Number(r.vou_disc);
        const rowTax = Number(r.vou_tax);
        if (Number.isFinite(rowVou) && Math.abs(rowVou) > 0) {
          inv.vouDisc = Math.max(Number(inv.vouDisc) || 0, Math.abs(rowVou));
        } else if (!(Number(inv.vouDisc) > 0)) {
          const fb = lookupInvDisc(docKind, no, invYear, invNo, acc);
          if (fb) inv.vouDisc = fb;
        }
        if (Number.isFinite(rowTax) && Math.abs(rowTax) > 0) {
          inv.vouTax = Math.max(Number(inv.vouTax) || 0, Math.abs(rowTax));
        } else if (!(Number(inv.vouTax) > 0)) {
          const fb = lookupInvTax(docKind, no, invYear, invNo, acc);
          if (fb) inv.vouTax = fb;
        }
        inv.lines.push({ cat, name, barcode, qty, bonus, amount });
        if (!catVisible) return;
        if (!catSeen.has(cat)) {
          catSeen.add(cat);
          catOrder.push(cat);
        }
        if (!custMap.has(acc)) {
          custMap.set(acc, {
            label: String(r.customer_name || acc || '—'),
            cats: new Map(),
            sale: 0,
            retAmt: 0,
            retQty: 0,
            qty: 0,
            bonus: 0,
            byYearExtra: new Map(),
          });
        }
        const slot = custMap.get(acc);
        let bag = slot.cats.get(cat);
        if (!bag) {
          bag = { amt: 0, gross: 0, qty: 0, bonus: 0, byYear: new Map(), byYearGross: new Map(), items: [] };
          slot.cats.set(cat, bag);
        }
        bag.amt += amount;
        bag.qty += qty;
        bag.bonus += bonus;
        if (!isRet) bag.gross += amount;
        slot.qty += qty;
        slot.bonus += bonus;
        if (isRet) {
          slot.retAmt += Math.abs(amount);
          slot.retQty += Math.abs(qty);
        } else {
          slot.sale += amount;
        }
        if (saleYear > 0) {
          bag.byYear.set(saleYear, (bag.byYear.get(saleYear) || 0) + amount);
          if (!isRet) {
            bag.byYearGross.set(saleYear, (bag.byYearGross.get(saleYear) || 0) + amount);
          }
          if (!slot.byYearExtra.has(saleYear)) {
            slot.byYearExtra.set(saleYear, {
              sale: 0,
              retAmt: 0,
              retQty: 0,
              qty: 0,
              bonus: 0,
            });
          }
          const ye = slot.byYearExtra.get(saleYear);
          ye.qty += qty;
          ye.bonus += bonus;
          if (isRet) {
            ye.retAmt += Math.abs(amount);
            ye.retQty += Math.abs(qty);
          } else {
            ye.sale += amount;
          }
        }
        if (needDetail) {
          if (!bag.itemIndex) bag.itemIndex = new Map();
          const itemKey = code + '\0' + name + '\0' + saleDate + '\0' + invNo + '\0' + invYear;
          let found = bag.itemIndex.get(itemKey);
          if (found) {
            found.amount += amount;
            found.qty += qty;
            found.bonus += bonus;
            if (!found.barcode && barcode) found.barcode = barcode;
          } else {
            found = { name, code, barcode, saleDate, qty, bonus, amount, invNo, invYear };
            bag.itemIndex.set(itemKey, found);
            bag.items.push(found);
          }
        }
      });
      // توزيع خصم/ضريبة الفاتورة (VOU) حسب نسبة مبلغ الفئات الظاهرة من إجمالي بنود الفاتورة
      const allowCatsForDisc = catNames.length
        ? new Set(catNames.map((n) => String(n).trim().toLowerCase()).filter(Boolean))
        : null;
      const lineCatAllowed = (cat) =>
        !allowCatsForDisc || allowCatsForDisc.has(String(cat || '').trim().toLowerCase());
      let repDiscFixed = 0;
      let repTaxFixed = 0;
      const discByCustRep = new Map();
      const discByCustCat = new Map();
      const taxByCustRep = new Map();
      invMap.forEach((inv) => {
        const acc = normAccKey(inv.customerAcc);
        if (!acc) return;
        const kind = String(inv.docKind || 'S').toUpperCase() === 'R' ? 'R' : 'S';
        let disc = Number(inv.vouDisc) || 0;
        let tax = Number(inv.vouTax) || 0;
        if (!disc) {
          disc = lookupInvDisc(kind, no, inv.invYear, inv.invNo, acc);
          if (disc) inv.vouDisc = disc;
        }
        if (!tax) {
          tax = lookupInvTax(kind, no, inv.invYear, inv.invNo, acc);
          if (tax) inv.vouTax = tax;
        }
        const fullAbs = (inv.lines || []).reduce((s, ln) => s + Math.abs(Number(ln.amount) || 0), 0);
        const visAbs = (inv.lines || []).reduce((s, ln) => {
          if (!lineCatAllowed(ln.cat)) return s;
          return s + Math.abs(Number(ln.amount) || 0);
        }, 0);
        const ratio = fullAbs > 0 ? visAbs / fullAbs : 0;
        const signedDisc = Math.round(((kind === 'R' ? -disc : disc) * ratio) * 1000) / 1000;
        const signedTax = Math.round(((kind === 'R' ? -tax : tax) * ratio) * 1000) / 1000;
        inv.allocDisc = signedDisc;
        inv.allocTax = signedTax;
        const fullSigned = kind === 'R' ? -disc : disc;
        if (fullAbs > 0 && fullSigned) {
          const byCatAbs = new Map();
          (inv.lines || []).forEach((ln) => {
            const a = Math.abs(Number(ln.amount) || 0);
            if (!a) return;
            const c = String(ln.cat || '').trim() || 'بدون فئة';
            byCatAbs.set(c, (byCatAbs.get(c) || 0) + a);
          });
          byCatAbs.forEach((catAbs, cat) => {
            const share = Math.round(((fullSigned * catAbs) / fullAbs) * 1000) / 1000;
            if (!share) return;
            if (!discByCustCat.has(acc)) discByCustCat.set(acc, new Map());
            const m = discByCustCat.get(acc);
            m.set(cat, (m.get(cat) || 0) + share);
          });
        }
        if (!visAbs) return;
        repDiscFixed += signedDisc;
        repTaxFixed += signedTax;
        const y =
          Number((String(inv.saleDate || '').match(/^(\d{4})/) || [])[1]) ||
          Number(inv.invYear) ||
          0;
        if (signedDisc) {
          if (!discByCustRep.has(acc)) discByCustRep.set(acc, { total: 0, byYear: new Map() });
          const slot = discByCustRep.get(acc);
          slot.total += signedDisc;
          if (y > 0) slot.byYear.set(y, (slot.byYear.get(y) || 0) + signedDisc);
        }
        if (signedTax) {
          if (!taxByCustRep.has(acc)) taxByCustRep.set(acc, { total: 0, byYear: new Map() });
          const tSlot = taxByCustRep.get(acc);
          tSlot.total += signedTax;
          if (y > 0) tSlot.byYear.set(y, (tSlot.byYear.get(y) || 0) + signedTax);
        }
      });
      const custDiscOf = (acc) => discByCustRep.get(normAccKey(acc)) || { total: 0, byYear: new Map() };
      const custTaxOf = (acc) => taxByCustRep.get(normAccKey(acc)) || { total: 0, byYear: new Map() };
      catOrder.sort((a, b) => {
        if (a === 'بدون فئة') return 1;
        if (b === 'بدون فئة') return -1;
        return a.localeCompare(b, 'ar');
      });
      const colTotals = catOrder.map(() => 0);
      const colDiscTotals = catOrder.map(() => 0);
      const colQtyTotals = catOrder.map(() => 0);
      const colBonusTotals = catOrder.map(() => 0);
      const colYearTotals = catOrder.map(() => new Map(compareYears.map((y) => [y, 0])));
      const repYearGrossTotals = new Map(compareYears.map((y) => [y, 0]));
      const repYearDiscTotals = new Map(compareYears.map((y) => [y, 0]));
      const repYearNetTotals = new Map(compareYears.map((y) => [y, 0]));
      let summaryBody = '';
      let catAmtQtyBody = '';
      let detailBody = '';
      let invoiceBody = '';
      let invoiceSumBody = '';
      let repGross = 0;
      let repDisc = 0;
      let repNet = 0;
      let invRepQty = 0;
      let invRepBonus = 0;
      let invRepAmt = 0;
      // مجاميع شريط المندوب (مثل ora-grand النهائي)
      let repSaleAmt = 0;
      let repRetAmt = 0;
      let repRetQty = 0;
      let repQtyNet = 0;
      let repBonusNet = 0;
      let repTaxNet = repTaxFixed;
      repRows.forEach((r) => {
        const amount = Number(r.amount) || 0;
        const qty = Number(r.qty) || 0;
        const bonus = Number(r.bonus) || 0;
        // في netRows المرتجع مسبوق بإشارة سالبة
        const isRet =
          String(r.doc_kind || '').toUpperCase() === 'R' || amount < 0 || qty < 0;
        if (isRet) {
          repRetAmt += Math.abs(amount);
          // كمية المرتجعات = مجموع QTY بالقيمة المطلقة (وليس عدد الأسطر)
          repRetQty += Math.abs(qty);
        } else {
          repSaleAmt += amount;
        }
        repQtyNet += qty;
        repBonusNet += bonus;
      });
      const cleanName = (name) => String(name || '').replace(/\d{8,}/g, ' ').replace(/\s+/g, ' ').trim();
      const fmtSaleDate = (iso) => {
        const s = String(iso || '');
        const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return m ? `${m[3]}-${m[2]}-${m[1]}` : s;
      };
      const qtyExtraCell = (qty, bonus) => {
        const b = Number(bonus) || 0;
        return `<td class="si-num" dir="ltr">${esc(fmtQty(qty))}</td><td class="si-num ora-qty-extra" dir="ltr">${
          b ? esc(fmtQty(b)) : ''
        }</td>`;
      };
      custMap.forEach((slot, acc) => {
        let rowAmt = 0;
        const catGrossParts = catOrder.map((cat) => Number(slot.cats.get(cat)?.amt || 0) || 0);
        catGrossParts.forEach((amt) => {
          rowAmt += amt;
        });
        const discInfo = custDiscOf(acc);
        const taxInfo = custTaxOf(acc);
        const rowGross = rowAmt;
        const rowDisc = Number(discInfo.total) || 0;
        const rowNet = rowAmt - rowDisc;
        const rowSale = Number(slot.sale) || 0;
        const rowRetAmt = Number(slot.retAmt) || 0;
        const rowRetQty = Number(slot.retQty) || 0;
        const rowQty = Number(slot.qty) || 0;
        const rowBonus = Number(slot.bonus) || 0;
        const rowTax = Number(taxInfo.total) || 0;
        const rowByYearGross = new Map(compareYears.map((y) => [y, 0]));
        const rowByYearDisc = new Map(compareYears.map((y) => [y, 0]));
        const rowByYearNet = new Map(compareYears.map((y) => [y, 0]));
        const rowByYearSale = new Map(compareYears.map((y) => [y, 0]));
        const rowByYearRetAmt = new Map(compareYears.map((y) => [y, 0]));
        const rowByYearRetQty = new Map(compareYears.map((y) => [y, 0]));
        const rowByYearTax = new Map(compareYears.map((y) => [y, 0]));
        const rowByYearQty = new Map(compareYears.map((y) => [y, 0]));
        const rowByYearBonus = new Map(compareYears.map((y) => [y, 0]));
        const catYearGrossMaps = catOrder.map(() => new Map(compareYears.map((y) => [y, 0])));
        if (yearCompare) {
          compareYears.forEach((y) => {
            const yearGrossParts = catOrder.map(
              (cat) => Number(slot.cats.get(cat)?.byYear?.get(y) || 0) || 0
            );
            const yearGross = yearGrossParts.reduce((s, n) => s + n, 0);
            const yearDisc = Number(discInfo.byYear.get(y) || 0) || 0;
            const ye = slot.byYearExtra.get(y) || {};
            rowByYearGross.set(y, yearGross);
            rowByYearDisc.set(y, yearDisc);
            rowByYearNet.set(y, yearGross - yearDisc);
            rowByYearSale.set(y, Number(ye.sale) || 0);
            rowByYearRetAmt.set(y, Number(ye.retAmt) || 0);
            rowByYearRetQty.set(y, Number(ye.retQty) || 0);
            rowByYearTax.set(y, Number(taxInfo.byYear.get(y) || 0) || 0);
            rowByYearQty.set(y, Number(ye.qty) || 0);
            rowByYearBonus.set(y, Number(ye.bonus) || 0);
            yearGrossParts.forEach((n, idx) => catYearGrossMaps[idx].set(y, n));
          });
        }
        const catDiscMap = discByCustCat.get(normAccKey(acc)) || new Map();
        const catDiscs = catOrder.map((cat) => Number(catDiscMap.get(cat) || 0) || 0);
        catDiscs.forEach((d, idx) => {
          colDiscTotals[idx] += d;
        });
        const catAmts = [];
        const catQtys = [];
        const catBonuses = [];
        const catYearParts = [];
        const sumCellsAmt = catOrder
          .map((cat, idx) => {
            const grossAmt = catGrossParts[idx] || 0;
            const bag = slot.cats.get(cat);
            const qPart = Number(bag?.qty || 0) || 0;
            const bPart = Number(bag?.bonus || 0) || 0;
            colTotals[idx] += grossAmt;
            colQtyTotals[idx] += qPart;
            colBonusTotals[idx] += bPart;
            catAmts.push(String(grossAmt));
            catQtys.push(String(qPart));
            catBonuses.push(String(bPart));
            const catAttrs = ` data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(cat)}"`;
            if (yearCompare) {
              const yParts = compareYears.map((y) => {
                const yg = Number(catYearGrossMaps[idx].get(y) || 0) || 0;
                colYearTotals[idx].set(y, (colYearTotals[idx].get(y) || 0) + yg);
                return String(yg);
              });
              catYearParts.push(yParts.join(','));
              return yearValueCells(catYearGrossMaps[idx], false, false, {
                catIdx: idx,
                catName: cat,
                extraClass: 'ora-cat-cell',
              });
            }
            return `<td class="si-num ora-cat-cell"${catAttrs} dir="ltr">${grossAmt ? esc(fmtAmt(grossAmt)) : ''}</td>`;
          })
          .join('');
        const sumCellsQtyAmt = catOrder
          .map((cat, idx) => {
            const grossAmt = catGrossParts[idx] || 0;
            const bag = slot.cats.get(cat);
            const qPart = Number(bag?.qty || 0) || 0;
            const bPart = Number(bag?.bonus || 0) || 0;
            const catAttrs = ` data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(cat)}"`;
            if (yearCompare) {
              return yearValueCells(catYearGrossMaps[idx], false, false, {
                catIdx: idx,
                catName: cat,
                extraClass: 'ora-cat-cell',
              });
            }
            return `<td class="si-num ora-cat-cell ora-cat-qty-cell"${catAttrs} dir="ltr">${qPart ? esc(fmtQty(qPart)) : ''}</td><td class="si-num ora-cat-cell ora-cat-bonus-cell"${catAttrs} dir="ltr">${bPart ? esc(fmtQty(bPart)) : ''}</td><td class="si-num ora-cat-cell ora-cat-amt-cell"${catAttrs} dir="ltr">${grossAmt ? esc(fmtAmt(grossAmt)) : ''}</td>`;
          })
          .join('');
        repGross += rowGross;
        repDisc += rowDisc;
        repNet += rowNet;
        if (yearCompare) {
          compareYears.forEach((y) => {
            repYearGrossTotals.set(y, (repYearGrossTotals.get(y) || 0) + (rowByYearGross.get(y) || 0));
            repYearDiscTotals.set(y, (repYearDiscTotals.get(y) || 0) + (rowByYearDisc.get(y) || 0));
            repYearNetTotals.set(y, (repYearNetTotals.get(y) || 0) + (rowByYearNet.get(y) || 0));
          });
        }
        const catSortAttrs = catOrder
          .map((cat, idx) => {
            const g = Number(catAmts[idx] || 0) || 0;
            return ` data-sort-cat${idx}="${g}"`;
          })
          .join('');
        const catSortAttrsQtyAmt = catOrder
          .map((cat, idx) => {
            const q = Number(catQtys[idx] || 0) || 0;
            const b = Number(catBonuses[idx] || 0) || 0;
            const g = Number(catAmts[idx] || 0) || 0;
            return ` data-sort-cat${idx}="${q}" data-sort-catb${idx}="${b}" data-sort-cata${idx}="${g}"`;
          })
          .join('');
        const accSafe = esc(String(acc || slot.label || ''));
        const yearAttr = yearCompare
          ? ` data-ora-years="${esc(compareYears.map((y) => rowByYearNet.get(y) || 0).join('|'))}" data-ora-years-gross="${esc(
              compareYears.map((y) => rowByYearGross.get(y) || 0).join('|')
            )}" data-ora-years-disc="${esc(
              compareYears.map((y) => rowByYearDisc.get(y) || 0).join('|')
            )}" data-ora-years-sale="${esc(
              compareYears.map((y) => rowByYearSale.get(y) || 0).join('|')
            )}" data-ora-years-ret-amt="${esc(
              compareYears.map((y) => rowByYearRetAmt.get(y) || 0).join('|')
            )}" data-ora-years-ret-qty="${esc(
              compareYears.map((y) => rowByYearRetQty.get(y) || 0).join('|')
            )}" data-ora-years-tax="${esc(
              compareYears.map((y) => rowByYearTax.get(y) || 0).join('|')
            )}" data-ora-years-qty="${esc(
              compareYears.map((y) => rowByYearQty.get(y) || 0).join('|')
            )}" data-ora-years-bonus="${esc(
              compareYears.map((y) => rowByYearBonus.get(y) || 0).join('|')
            )}" data-ora-cat-years="${esc(catYearParts.join('|'))}"`
          : '';
        const grossCell = yearCompare
          ? yearValueCells(rowByYearGross, false, false, { extraClass: 'ora-gross-cell' })
          : `<td class="si-num ora-gross-cell" dir="ltr">${esc(fmtAmt(rowGross))}</td>`;
        const discCell = yearCompare
          ? yearValueCells(rowByYearDisc, false, false, { extraClass: 'ora-disc-cell' })
          : `<td class="si-num ora-disc-cell" dir="ltr">${rowDisc ? esc(fmtAmt(rowDisc)) : ''}</td>`;
        const netCell = yearCompare
          ? yearValueCells(rowByYearNet, true, false, { extraClass: 'ora-net-cell' })
          : `<td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(rowNet))}</td>`;
        const rowDataCore = ` data-sort-row data-sort-customer="${esc(slot.label)}" data-sort-total="${rowNet}" data-sort-gross="${rowGross}" data-sort-disc="${rowDisc}" data-ora-total="${rowNet}" data-ora-gross="${rowGross}" data-ora-disc="${rowDisc}" data-ora-sale="${rowSale}" data-ora-ret-amt="${rowRetAmt}" data-ora-ret-qty="${rowRetQty}" data-ora-tax="${rowTax}" data-ora-qty="${rowQty}" data-ora-bonus="${rowBonus}" data-ora-cats="${esc(catAmts.join('|'))}" data-ora-cat-discs="${esc(catDiscs.map(String).join('|'))}" data-ora-cat-qtys="${esc(catQtys.join('|'))}" data-ora-cat-bonuses="${esc(catBonuses.join('|'))}" data-ora-acc="${accSafe}"${yearAttr}`;
        summaryBody += `<tr class="ora-sum-row"${rowDataCore}${catSortAttrs}><td class="ora-cust-name"><label class="ora-cust-pick-lab no-print" title="تحديد للتجميع"><input type="checkbox" class="ora-cust-pick" value="${accSafe}"></label><span class="ora-cust-label">${esc(slot.label)}</span></td>${sumCellsAmt}${grossCell}${discCell}${netCell}</tr>`;
        catAmtQtyBody += `<tr class="ora-sum-row"${rowDataCore}${catSortAttrsQtyAmt}><td class="ora-cust-name"><label class="ora-cust-pick-lab no-print" title="تحديد للتجميع"><input type="checkbox" class="ora-cust-pick" value="${accSafe}"></label><span class="ora-cust-label">${esc(slot.label)}</span></td>${sumCellsQtyAmt}${grossCell}${discCell}${netCell}</tr>`;
        if (!needDetail) return;
        let custQty = 0;
        let custBonus = 0;
        let lines = '';
        const detailGrossParts = [];
        const detailMeta = [];
        catOrder.forEach((cat, cIdx) => {
          const bag = slot.cats.get(cat);
          if (!bag || !bag.items.length) return;
          const items = bag.items.slice().sort((a, b) => {
            const d = String(a.saleDate || '').localeCompare(String(b.saleDate || ''));
            if (d) return d;
            return cleanName(a.name).localeCompare(cleanName(b.name), 'ar');
          });
          const start = detailMeta.length;
          items.forEach((it) => {
            detailGrossParts.push(Number(it.amount) || 0);
              detailMeta.push({ cat, cIdx, it });
            });
            detailMeta[start]._catStart = true;
            detailMeta[detailMeta.length - 1]._catEnd = true;
          });
          const detailNetParts = allocDisc(detailGrossParts, rowDisc);
          let catRunQty = 0;
          let catRunBonus = 0;
          let catRunGross = 0;
          let catRunDisc = 0;
          let catRunNet = 0;
          let catRunName = '';
          detailMeta.forEach((meta, idx) => {
            const it = meta.it;
            const cat = meta.cat;
            const grossAmt = Number(it.amount) || 0;
            const netAmt = detailNetParts[idx] || 0;
            const discAmt = Math.round((grossAmt - netAmt) * 1000) / 1000;
            if (meta._catStart) {
              catRunQty = 0;
              catRunBonus = 0;
              catRunGross = 0;
              catRunDisc = 0;
              catRunNet = 0;
              catRunName = cat;
            }
            catRunQty += it.qty;
            catRunBonus += Number(it.bonus) || 0;
            catRunGross += grossAmt;
            catRunDisc += discAmt;
            catRunNet += netAmt;
            custQty += it.qty;
            custBonus += Number(it.bonus) || 0;
            const label = cleanName(it.name) || it.name;
            lines += `<tr data-sort-row data-sort-date="${esc(it.saleDate || '')}" data-sort-cat="${esc(cat)}" data-ora-cat-name="${esc(cat)}" data-sort-item="${esc(label)}" data-sort-barcode="${esc(it.barcode || '')}" data-sort-qty="${it.qty}" data-sort-bonus="${Number(it.bonus) || 0}" data-sort-amount="${netAmt}" data-sort-gross="${grossAmt}" data-sort-disc="${discAmt}">
            <td class="si-num" dir="ltr">${esc(fmtSaleDate(it.saleDate) || '—')}</td>
            <td>${esc(cat)}</td>
            <td class="ora-name">${esc(label)}</td>
            <td class="ora-code" dir="ltr">${esc(it.barcode || '')}</td>
            ${qtyExtraCell(it.qty, it.bonus)}
            <td class="si-num" dir="ltr">${esc(fmtAmt(grossAmt))}</td>
            <td class="si-num ora-disc-cell" dir="ltr">${discAmt ? esc(fmtAmt(discAmt)) : ''}</td>
            <td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(netAmt))}</td>
          </tr>`;
            if (meta._catEnd) {
              lines += `<tr class="ora-cat-sum" data-ora-cat-name="${esc(catRunName)}"><td colspan="4">مجموع ${esc(catRunName)}</td>${qtyExtraCell(catRunQty, catRunBonus)}<td class="si-num" dir="ltr">${esc(fmtAmt(catRunGross))}</td><td class="si-num ora-disc-cell" dir="ltr">${catRunDisc ? esc(fmtAmt(catRunDisc)) : ''}</td><td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(catRunNet))}</td></tr>`;
            }
          });
        if (lines) {
          detailBody += `<tr class="ora-cust-band" data-ora-group="1"><td colspan="9">${esc(slot.label)}</td></tr>${lines}`;
          detailBody += `<tr class="ora-cust-final" data-ora-group-end="1"><td colspan="4">المجموع النهائي لمبيعات العميل</td>${qtyExtraCell(custQty, custBonus)}<td class="si-num" dir="ltr">${esc(fmtAmt(rowGross))}</td><td class="si-num ora-disc-cell" dir="ltr">${rowDisc ? esc(fmtAmt(rowDisc)) : ''}</td><td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(rowNet))}</td></tr>`;
        }
      });
      // خصم/صافي المندوب من VOU حسب MAN_NUM مباشرة — لا يختفي عند «كل المندوبين»
      repDisc = Math.round(Number(repDiscFixed) * 1000) / 1000;
      repNet = Math.round((Number(repGross) - Number(repDisc)) * 1000) / 1000;
      const invList = [...invMap.values()].sort((a, b) => {
        const d = String(a.saleDate || '').localeCompare(String(b.saleDate || ''));
        if (d) return d;
        const k = String(a.docKind || 'S').localeCompare(String(b.docKind || 'S'));
        if (k) return k;
        return (a.invNo || 0) - (b.invNo || 0);
      });
      let invRepNet = 0;
      invList.forEach((inv) => {
        const isRet = String(inv.docKind || 'S') === 'R';
        const kindLabel = isRet ? 'مرتجع' : 'بيع';
        const invLabel =
          inv.invNo > 0
            ? `${isRet ? 'مرتجع' : 'فاتورة'} ${inv.invNo}${inv.invYear > 0 ? ` / ${inv.invYear}` : ''}`
            : isRet
              ? 'مرتجع بدون رقم'
              : 'بدون رقم فاتورة';
        const invHref =
          inv.invNo > 0
            ? `${invBase}?run=1&invoice_no=${inv.invNo}&year=${inv.invYear || 0}&from=ora-rep-items`
            : '';
        const invTitle = invHref
          ? `<a class="ora-inv-link" href="${esc(invHref)}">${esc(invLabel)}</a>`
          : esc(invLabel);
        const accKey = normAccKey(inv.customerAcc);
        const visibleLines = (inv.lines || []).filter((ln) => lineCatAllowed(ln.cat));
        if (!visibleLines.length) return;
        const vouDisc = Number(inv.allocDisc) || 0;
        const invGross = visibleLines.reduce((s, ln) => s + (Number(ln.amount) || 0), 0);
        const invQty = visibleLines.reduce((s, ln) => s + (Number(ln.qty) || 0), 0);
        const invBonus = visibleLines.reduce((s, ln) => s + (Number(ln.bonus) || 0), 0);
        const invNet = invGross - vouDisc;
        // نسبة الخصم الأصلية على الفاتورة (خصم الرأس / إجمالي كل البنود)
        const fullAbsForPct = (inv.lines || []).reduce(
          (s, ln) => s + Math.abs(Number(ln.amount) || 0),
          0
        );
        const rawDiscForPct = Math.abs(Number(inv.vouDisc) || 0);
        const discPct =
          fullAbsForPct > 0
            ? Math.round((rawDiscForPct / fullAbsForPct) * 10000) / 100
            : 0;
        const discPctLabel = discPct
          ? `${discPct.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
          : '';
        if (needInvoice) {
          const sortedLines = visibleLines.slice().sort((a, b) => {
            const c = String(a.cat || '').localeCompare(String(b.cat || ''), 'ar');
            if (c) return c;
            return cleanName(a.name).localeCompare(cleanName(b.name), 'ar');
          });
          const lineNetParts = allocDisc(
            sortedLines.map((ln) => Number(ln.amount) || 0),
            vouDisc
          );
          invoiceBody += `<tr class="ora-cust-band" data-ora-group="1"><td colspan="8">${invTitle}
            <span class="ora-inv-meta"> — ${esc(kindLabel)} — ${esc(fmtSaleDate(inv.saleDate) || '—')} — ${esc(inv.customer)}</span></td></tr>`;
          sortedLines.forEach((ln, lnIdx) => {
            const lnName = cleanName(ln.name) || ln.name;
            const netAmt = lineNetParts[lnIdx] || 0;
            const discAmt = Math.round(((Number(ln.amount) || 0) - netAmt) * 1000) / 1000;
            invoiceBody += `<tr data-sort-row data-sort-cat="${esc(ln.cat)}" data-ora-cat-name="${esc(ln.cat)}" data-sort-item="${esc(lnName)}" data-sort-barcode="${esc(ln.barcode || '')}" data-sort-qty="${ln.qty}" data-sort-bonus="${Number(ln.bonus) || 0}" data-sort-amount="${netAmt}" data-sort-gross="${ln.amount}" data-sort-disc="${discAmt}">
              <td>${esc(ln.cat)}</td>
              <td class="ora-name">${esc(lnName)}</td>
              <td class="ora-code" dir="ltr">${esc(ln.barcode || '')}</td>
              ${qtyExtraCell(ln.qty, ln.bonus)}
              <td class="si-num" dir="ltr">${esc(fmtAmt(ln.amount))}</td>
              <td class="si-num ora-disc-cell" dir="ltr">${discAmt ? esc(fmtAmt(discAmt)) : ''}</td>
              <td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(netAmt))}</td>
            </tr>`;
          });
          invoiceBody += `<tr class="ora-cust-final" data-ora-group-end="1"><td colspan="3">مجموع ${esc(kindLabel)}</td>
            ${qtyExtraCell(invQty, invBonus)}
            <td class="si-num" dir="ltr">${esc(fmtAmt(invGross))}</td>
            <td class="si-num ora-disc-cell" dir="ltr">${vouDisc ? esc(fmtAmt(vouDisc)) : ''}</td>
            <td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(invNet))}</td></tr>`;
        }
        invRepQty += invQty;
        invRepBonus += invBonus;
        invRepAmt += invGross;
        invRepNet += invNet;
        invoiceSumBody += `<tr class="${isRet ? 'ora-ret-row' : ''}" data-sort-row data-sort-kind="${esc(kindLabel)}" data-sort-invoice="${esc(String(inv.invNo || 0))}" data-sort-date="${esc(inv.saleDate || '')}" data-sort-customer="${esc(inv.customer)}" data-sort-qty="${invQty}" data-sort-bonus="${invBonus}" data-sort-amount="${invNet}" data-sort-gross="${invGross}" data-sort-disc-pct="${discPct}" data-sort-disc="${vouDisc}">
          <td>${esc(kindLabel)}</td>
          <td>${invTitle}</td>
          <td class="si-num" dir="ltr">${esc(fmtSaleDate(inv.saleDate) || '—')}</td>
          <td class="ora-cust-name">${esc(inv.customer)}</td>
          ${qtyExtraCell(invQty, invBonus)}
          <td class="si-num" dir="ltr">${esc(fmtAmt(invGross))}</td>
          <td class="si-num ora-disc-pct-cell" dir="ltr">${discPctLabel ? esc(discPctLabel) : ''}</td>
          <td class="si-num ora-disc-cell" dir="ltr">${vouDisc ? esc(fmtAmt(vouDisc)) : ''}</td>
          <td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(invNet))}</td>
        </tr>`;
      });
      if (invoiceSumBody) {
        const invRepDisc = invRepAmt - invRepNet;
        const invRepAbsGross = Math.abs(Number(invRepAmt) || 0);
        const invRepDiscPct =
          invRepAbsGross > 0
            ? Math.round((Math.abs(Number(invRepDisc) || 0) / invRepAbsGross) * 10000) / 100
            : 0;
        const invRepDiscPctLabel = invRepDiscPct
          ? `${invRepDiscPct.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
          : '';
        const invoiceSumFoot = `<tr class="ora-cust-final ora-sum-all">
          <td colspan="4">مجموع المندوب</td>
          ${qtyExtraCell(invRepQty, invRepBonus)}
          <td class="si-num ora-gross-cell" dir="ltr">${esc(fmtAmt(invRepAmt))}</td>
          <td class="si-num ora-disc-pct-cell" dir="ltr">${invRepDiscPctLabel ? esc(invRepDiscPctLabel) : ''}</td>
          <td class="si-num ora-disc-cell" dir="ltr">${esc(fmtAmt(invRepDisc))}</td>
          <td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(invRepNet))}</td>
        </tr>`;
        invoiceSumBody = isInvoicesStandalone
          ? `${invoiceSumFoot}${invoiceSumBody}`
          : `${invoiceSumBody}${invoiceSumFoot}`;
      }
      const footSummary = yearCompare
        ? colYearTotals
            .map((ym, idx) =>
              yearValueCells(ym, false, false, {
                catIdx: idx,
                catName: catOrder[idx] || '',
                extraClass: 'ora-cat-cell',
              })
            )
            .join('')
        : colTotals
            .map((a, idx) => {
              const cat = catOrder[idx] || '';
              const catAttrs = ` data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(cat)}"`;
              return `<td class="si-num ora-cat-cell"${catAttrs} dir="ltr">${a ? esc(fmtAmt(a)) : ''}</td>`;
            })
            .join('');
      const footCatQtyAmt = yearCompare
        ? colYearTotals
            .map((ym, idx) =>
              yearValueCells(ym, false, false, {
                catIdx: idx,
                catName: catOrder[idx] || '',
                extraClass: 'ora-cat-cell',
              })
            )
            .join('')
        : colQtyTotals
            .map((q, idx) => {
              const b = Number(colBonusTotals[idx] || 0) || 0;
              const a = Number(colTotals[idx] || 0) || 0;
              const cat = catOrder[idx] || '';
              const catAttrs = ` data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(cat)}"`;
              return `<td class="si-num ora-cat-cell ora-cat-qty-cell"${catAttrs} dir="ltr">${q ? esc(fmtQty(q)) : ''}</td><td class="si-num ora-cat-cell ora-cat-bonus-cell"${catAttrs} dir="ltr">${b ? esc(fmtQty(b)) : ''}</td><td class="si-num ora-cat-cell ora-cat-amt-cell"${catAttrs} dir="ltr">${a ? esc(fmtAmt(a)) : ''}</td>`;
            })
            .join('');
      const footGross = yearCompare
        ? yearValueCells(repYearGrossTotals, false, false, { extraClass: 'ora-gross-cell' })
        : `<td class="si-num ora-gross-cell" dir="ltr">${esc(fmtAmt(repGross))}</td>`;
      const footDisc = yearCompare
        ? yearValueCells(repYearDiscTotals, false, false, { extraClass: 'ora-disc-cell' })
        : `<td class="si-num ora-disc-cell" dir="ltr">${esc(fmtAmt(repDisc))}</td>`;
      const footNet = yearCompare
        ? yearValueCells(repYearNetTotals, true, false, { extraClass: 'ora-net-cell' })
        : `<td class="si-num ora-net-cell" dir="ltr">${esc(fmtAmt(repNet))}</td>`;
      const footRowSummary = `<tr class="ora-cust-final ora-sum-all"><td>المجموع</td>${footSummary}${footGross}${footDisc}${footNet}</tr>`;
      const footRowCatQtyAmt = `<tr class="ora-cust-final ora-sum-all"><td>المجموع</td>${footCatQtyAmt}${footGross}${footDisc}${footNet}</tr>`;
      const pickCatsSummary = yearCompare
        ? catOrder
            .map((cat, idx) => {
              return compareYears
                .map(
                  (y) =>
                    `<td class="si-num ora-pick-cat ora-year-col ora-cat-cell" data-cat-idx="${idx}" data-ora-cat-idx="${idx}" data-ora-year="${y}" data-ora-cat-name="${esc(
                      cat
                    )}" dir="ltr"></td>`
                )
                .join('');
            })
            .join('')
        : catOrder
            .map(
              (cat, idx) =>
                `<td class="si-num ora-pick-cat ora-cat-cell" data-cat-idx="${idx}" data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(
                  cat
                )}" dir="ltr"></td>`
            )
            .join('');
      const pickCatsCatQtyAmt = yearCompare
        ? pickCatsSummary
        : catOrder
            .map(
              (cat, idx) =>
                `<td class="si-num ora-pick-cat ora-pick-cat-qty ora-cat-cell" data-cat-idx="${idx}" data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(
                  cat
                )}" dir="ltr"></td><td class="si-num ora-pick-cat ora-pick-cat-bonus ora-cat-cell" data-cat-idx="${idx}" data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(
                  cat
                )}" dir="ltr"></td><td class="si-num ora-pick-cat ora-cat-cell" data-cat-idx="${idx}" data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(
                  cat
                )}" dir="ltr"></td>`
            )
            .join('');
      const pickGrossCells = yearCompare
        ? compareYears
            .map((y) => `<td class="si-num ora-pick-gross ora-year-col" data-ora-year="${y}" dir="ltr"></td>`)
            .join('')
        : `<td class="si-num ora-pick-gross" dir="ltr"></td>`;
      const pickDiscCells = yearCompare
        ? compareYears
            .map((y) => `<td class="si-num ora-pick-disc ora-year-col" data-ora-year="${y}" dir="ltr"></td>`)
            .join('')
        : `<td class="si-num ora-pick-disc" dir="ltr"></td>`;
      const pickNetCells = yearCompare
        ? compareYears
            .map((y) => `<td class="si-num ora-pick-total ora-year-col" data-ora-year="${y}" dir="ltr"></td>`)
            .join('') +
          `<td class="si-num ora-pick-total ora-year-col" data-ora-year="diff" dir="ltr"></td>`
        : `<td class="si-num ora-pick-total" dir="ltr"></td>`;
      const pickRowSummary = `<tr class="ora-pick-sum is-empty"><td>مجموع المحددين (<span class="ora-pick-n">0</span>)</td>${pickCatsSummary}${pickGrossCells}${pickDiscCells}${pickNetCells}</tr>`;
      const pickRowCatQtyAmt = `<tr class="ora-pick-sum is-empty"><td>مجموع المحددين (<span class="ora-pick-n">0</span>)</td>${pickCatsCatQtyAmt}${pickGrossCells}${pickDiscCells}${pickNetCells}</tr>`;
      const headsGroupSummary = yearCompare
        ? catOrder
            .map((cat, idx) =>
              yearHeadGroup(cat, false, false, { catIdx: idx, extraClass: 'ora-cat-col' })
            )
            .join('') +
          yearHeadGroup('الإجمالي (مبلغ)', false, false, { extraClass: 'ora-col-gross' }) +
          yearHeadGroup('الخصم', false, false, { extraClass: 'ora-col-disc' }) +
          yearHeadGroup('الصافي', true, false, { extraClass: 'ora-col-net' })
        : '';
      const headsSummary = catOrder
        .map((cat, idx) => {
          if (yearCompare) {
            return yearHeadCells(cat, false, false, {
              catIdx: idx,
              sortBase: `cat${idx}`,
              extraClass: 'ora-cat-col',
            });
          }
          return `<th class="ora-vhead ora-cat-col js-sort-th" data-sort="cat${idx}" data-sort-type="number" data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(
            cat
          )}" title="${esc(cat)}"><span class="ora-cat-title">${esc(cat)}</span></th>`;
        })
        .join('');
      const headsCatQtyAmt = catOrder
        .map((cat, idx) => {
          if (yearCompare) {
            return yearHeadCells(cat, false, false, {
              catIdx: idx,
              sortBase: `cat${idx}`,
              extraClass: 'ora-cat-col',
            });
          }
          return `<th class="ora-vhead ora-cat-col ora-cat-qty-col js-sort-th" data-sort="cat${idx}" data-sort-type="number" data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(
            cat
          )}" title="${esc(cat)} — كراتين"><span class="ora-cat-title">${esc(cat)}</span><span class="ora-cat-sub">كراتين</span></th><th class="ora-vhead ora-cat-col ora-cat-bonus-col js-sort-th" data-sort="catb${idx}" data-sort-type="number" data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(
            cat
          )}" title="إضافي (قطع) — ${esc(cat)}"><span class="ora-cat-title">إضافي</span><span class="ora-cat-sub">قطع</span></th><th class="ora-vhead ora-cat-col ora-cat-amt-col js-sort-th" data-sort="cata${idx}" data-sort-type="number" data-ora-cat-idx="${idx}" data-ora-cat-name="${esc(
            cat
          )}" title="مبلغ — ${esc(cat)}"><span class="ora-cat-title">مبلغ</span></th>`;
        })
        .join('');
      const repQtyAll = colQtyTotals.reduce((s, n) => s + (Number(n) || 0), 0);
      const repBonusAll = colBonusTotals.reduce((s, n) => s + (Number(n) || 0), 0);
      const catQtyActiveIdx = catOrder
        .map((cat, idx) => {
          const q = Number(colQtyTotals[idx] || 0) || 0;
          const b = Number(colBonusTotals[idx] || 0) || 0;
          const a = Number(colTotals[idx] || 0) || 0;
          return q || b || a ? idx : -1;
        })
        .filter((idx) => idx >= 0);
      const catQtyHeadCells = catQtyActiveIdx
        .map(
          (idx) =>
            `<th class="ora-cat-qty-h" data-ora-qty-cat="${esc(catOrder[idx])}" title="حسب صف البيان: كراتين أو قطع أو مبلغ"><span class="ora-cat-qty-h-name">${esc(catOrder[idx])}</span><span class="ora-cat-qty-h-unit">كراتين / قطع / مبلغ</span></th>`
        )
        .join('');
      const catQtyCartonCells = catQtyActiveIdx
        .map((idx) => {
          const q = Number(colQtyTotals[idx] || 0) || 0;
          return `<td class="si-num ora-qty-cartons" data-ora-qty-cat="${esc(catOrder[idx])}" dir="ltr">${esc(
            fmtQty(q)
          )}</td>`;
        })
        .join('');
      const catQtyBonusCells = catQtyActiveIdx
        .map((idx) => {
          const b = Number(colBonusTotals[idx] || 0) || 0;
          return `<td class="si-num ora-qty-bonus" data-ora-qty-cat="${esc(catOrder[idx])}" dir="ltr">${
            b ? esc(fmtQty(b)) : ''
          }</td>`;
        })
        .join('');
      const catQtyAmtCells = catQtyActiveIdx
        .map((idx) => {
          const a = Number(colTotals[idx] || 0) || 0;
          return `<td class="si-num ora-qty-amt" data-ora-qty-cat="${esc(catOrder[idx])}" dir="ltr">${esc(
            fmtAmt(a)
          )}</td>`;
        })
        .join('');
      const catQtyColspan = Math.max(4, catQtyActiveIdx.length + 4);
      const repKey = `${no}|${repLabel}`;
      const catTotalsBar = `<div class="ora-cat-qty-box" data-ora-cat-qty data-ora-rep-key="${esc(repKey)}"
        data-ora-all-cats="${esc(catOrder.join('|'))}"
        data-ora-all-qtys="${esc(colQtyTotals.map((n) => String(Number(n) || 0)).join('|'))}"
        data-ora-all-bonuses="${esc(colBonusTotals.map((n) => String(Number(n) || 0)).join('|'))}"
        data-ora-all-amts="${esc(colTotals.map((n) => String(Number(n) || 0)).join('|'))}"
        data-ora-all-cat-discs="${esc(colDiscTotals.map((n) => String(Number(n) || 0)).join('|'))}"
        data-ora-all-gross="${esc(String(Number(repGross) || 0))}"
        data-ora-all-disc="${esc(String(Number(repDisc) || 0))}"
        data-ora-all-net="${esc(String(Number(repNet) || 0))}">
        <div class="ora-cat-qty-head">
          <strong>مجاميع كميات الفئات</strong>
          <span class="ora-cat-qty-scope muted">كل عملاء المندوب</span>
          <span class="muted no-print ora-legend-note">صف كراتين / إضافي (قطع) / المبلغ · عمود الإجمالي = نفس وحدة الصف · الخصم والصافي = مبلغ فقط</span>
        </div>
        <div class="si-table-wrap ora-cat-qty-wrap">
          <table class="si-table ora-cat-qty-table ora-cat-qty-table--wide">
            <thead>
              <tr>
                <th class="ora-cat-qty-metric">البيان</th>
                ${
                  catQtyHeadCells
                    ? `${catQtyHeadCells}<th class="ora-cat-qty-h ora-cat-qty-total-h ora-col-gross" title="حسب صف البيان: كراتين أو قطع أو مبلغ"><span class="ora-cat-qty-h-name">الإجمالي</span><span class="ora-cat-qty-h-unit">كراتين / قطع / مبلغ</span></th><th class="ora-cat-qty-h ora-cat-qty-total-h ora-col-disc">الخصم (مبلغ)</th><th class="ora-cat-qty-h ora-cat-qty-total-h ora-col-net">الصافي (مبلغ)</th>`
                    : `<th colspan="${catQtyColspan - 1}">—</th>`
                }
              </tr>
            </thead>
            <tbody class="ora-cat-qty-body">
              ${
                catQtyHeadCells
                  ? `<tr class="ora-cat-qty-row" data-ora-qty-metric="cartons">
                <th scope="row">كراتين</th>
                ${catQtyCartonCells}
                <td class="si-num ora-qty-cartons ora-cat-qty-total-c ora-gross-cell" dir="ltr">${esc(fmtQty(repQtyAll))}</td>
                <td class="si-num ora-cat-qty-total-c" dir="ltr"></td>
                <td class="si-num ora-cat-qty-total-c" dir="ltr"></td>
              </tr>
              <tr class="ora-cat-qty-row" data-ora-qty-metric="bonus">
                <th scope="row">إضافي (قطع)</th>
                ${catQtyBonusCells}
                <td class="si-num ora-qty-bonus ora-cat-qty-total-c ora-gross-cell" dir="ltr">${
                  repBonusAll ? esc(fmtQty(repBonusAll)) : ''
                }</td>
                <td class="si-num ora-cat-qty-total-c" dir="ltr"></td>
                <td class="si-num ora-cat-qty-total-c" dir="ltr"></td>
              </tr>
              <tr class="ora-cat-qty-row ora-cust-final" data-ora-qty-metric="amt">
                <th scope="row">المبلغ</th>
                ${catQtyAmtCells}
                <td class="si-num ora-qty-amt ora-cat-qty-total-c ora-gross-cell" dir="ltr">${esc(fmtAmt(repGross))}</td>
                <td class="si-num ora-qty-amt ora-cat-qty-total-c ora-disc-cell" dir="ltr">${esc(fmtAmt(repDisc))}</td>
                <td class="si-num ora-qty-amt ora-cat-qty-total-c ora-net-cell" dir="ltr">${esc(fmtAmt(repNet))}</td>
              </tr>`
                  : `<tr><td colspan="${catQtyColspan}" class="empty">لا كميات</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>`;
      const yearNoteSummary = yearCompare
        ? `<div class="ora-year-note muted no-print">مقارنة سنتين فقط: ${esc(compareYears.join(' و '))} — كل فئة ثم الإجمالي/الخصم/الصافي بعمودين (سنة). مرّر أفقياً إن لزم أو استخدم أزرار العرض. التصدير إلى Excel يبقي كل سنة في حقل مستقل.</div>`
        : `<div class="ora-year-note muted no-print">الفئات تعرض المبالغ (إجمالي الفئة قبل خصم الفاتورة)، والإجمالي/الخصم/الصافي في الأعمدة الأخيرة. الخصم = نصيب الفئات الظاهرة من خصم الفاتورة (VOU_DISC) · الصافي = الإجمالي − الخصم. للمقارنة اختر سنتين فقط.</div>`;
      const yearNoteCatQtyAmt = yearCompare
        ? yearNoteSummary
        : `<div class="ora-year-note muted no-print">تفصيلي حسب العميل: لكل فئة كراتين (كمية البيع) · إضافي (بونص) · المبلغ — ثم الإجمالي/الخصم/الصافي. الخصم = نصيب الفئات الظاهرة من خصم الفاتورة (VOU_DISC).</div>`;
      const catDiffToggle = yearCompare
        ? `<div class="ora-year-tools no-print">
            <div class="ora-year-zoom" title="تصغير الجدول لعرض كل الأعمدة">
              <span>عرض الجدول:</span>
              <button type="button" class="ora-zoom-btn is-active" data-ora-zoom="1">100%</button>
              <button type="button" class="ora-zoom-btn" data-ora-zoom="0.85">85%</button>
              <button type="button" class="ora-zoom-btn" data-ora-zoom="0.72">72%</button>
              <button type="button" class="ora-zoom-btn" data-ora-zoom="0.6">60%</button>
              <button type="button" class="ora-zoom-btn ora-zoom-auto" data-ora-zoom="auto">ملاءمة</button>
            </div>
            <span class="muted" style="font-size:.72rem">100٪ يثبّت الترويسة كاملة عند النزول · ملاءمة للعرض فقط وقد تضعف التثبيت</span>
          </div>`
        : '';
      const sectionOf = (body, sec = {}) => { const headsUse = sec.heads || headsSummary; const pickRowUse = sec.pickRow || pickRowSummary; const footRowUse = sec.footRow || footRowSummary; const yearNoteUse = sec.yearNote || yearNoteSummary; const blockExtra = sec.blockClass || ''; return `<section class="ora-cust-block ora-summary-block${blockExtra}" data-ora-rep-key="${esc(repKey)}">
        <header class="ora-cust-head">
          <div class="ora-rep-line">
            <button type="button" class="ora-rep-toggle no-print" aria-expanded="true" title="فتح أو إغلاق عملاء المندوب">
              <span class="ora-rep-arrow" aria-hidden="true"></span>
            </button>
            <label class="ora-rep-pick-lab no-print" title="تحديد كل عملاء هذا المندوب">
              <input type="checkbox" class="ora-rep-pick">
            </label>
            <div class="ora-rep">المندوب: ${esc(repLabel)}</div>
            <span class="ora-rep-cust-hint muted no-print">عملاء مطويون — اضغط السهم للفتح</span>
          </div>
          ${yearNoteUse}
          ${catDiffToggle}
          <div class="ora-pick-bar no-print is-empty">
            <div class="ora-pick-bar-main">
              <span>مجموع العملاء المحددين (<span class="ora-pick-count">0</span>):</span>
              <span class="ora-pick-pair">إجمالي <strong class="ora-pick-gross-amt" dir="ltr">0</strong></span>
              <span class="ora-pick-pair">خصم <strong class="ora-pick-disc-amt" dir="ltr">0</strong></span>
              <span class="ora-pick-pair">صافي <strong class="ora-pick-amt" dir="ltr">0</strong></span>
              <button type="button" class="si-btn ora-pick-clear">مسح التحديد</button>
            </div>
            <div class="ora-pick-bar-cats" aria-label="مجاميع الفئات للمحددين"></div>
          </div>
        </header>
        <div class="ora-rep-body">
          <div class="si-table-wrap ora-portrait-wrap${yearCompare ? ' ora-year-zoom-wrap' : ''}">
            <table class="si-table ora-portrait-table report-sales-table js-sortable-report ora-summary-pick${
              yearCompare ? ' ora-year-compare' : ''
            }" data-no-default-sort="1" data-ora-cat-count="${catOrder.length}" data-ora-compare-years="${esc(
              compareYears.join(',')
            )}">
              <thead>${
                yearCompare
                  ? `<tr class="ora-ygroup-row">
                <th class="ora-vhead js-sort-th ora-cust-h-group" data-sort="customer" data-sort-type="text">العميل</th>
                ${sec.headsGroup || headsGroupSummary}
              </tr><tr class="ora-ysub-row">
                <th class="ora-vhead ora-cust-h-sub" data-sort="customer" aria-hidden="true"></th>
                ${headsUse}
                ${yearHeadCells('الإجمالي (مبلغ)', false, false, { sortBase: 'gross', extraClass: 'ora-col-gross' })}
                ${yearHeadCells('الخصم', false, false, { sortBase: 'disc', extraClass: 'ora-col-disc' })}
                ${yearHeadCells('الصافي', true, false, { sortBase: 'total', extraClass: 'ora-col-net' })}
              </tr>`
                  : `<tr>
                <th class="ora-vhead js-sort-th" data-sort="customer" data-sort-type="text">العميل</th>
                ${headsUse}
                <th class="ora-vhead js-sort-th ora-col-gross" data-sort="gross" data-sort-type="number" title="إجمالي المبيعات بعد خصم المرتجعات (قبل خصم الفاتورة) — مبلغ"><span class="ora-cat-title">الإجمالي (مبلغ)</span></th>
                <th class="ora-vhead js-sort-th ora-col-disc" data-sort="disc" data-sort-type="number" title="خصم الفاتورة VOU_DISC موزّع حسب نسبة مبالغ الفئات الظاهرة"><span class="ora-cat-title">الخصم (مبلغ)</span></th>
                <th class="ora-vhead js-sort-th ora-col-net" data-sort="total" data-sort-type="number" title="الصافي = الإجمالي − الخصم — مبلغ"><span class="ora-cat-title">الصافي (مبلغ)</span></th>
              </tr>`
              }</thead>
              <tbody>${
                isAllRepsStandalone ? `${pickRowUse}${footRowUse}${body}` : `${pickRowUse}${body}${footRowUse}`
              }</tbody>
            </table>
          </div>
          <div class="ora-pick-foot no-print is-empty">
            <div class="ora-pick-bar-main">
              <span>مجموع التحديد أسفل الجدول (<span class="ora-pick-count">0</span>):</span>
              <span class="ora-pick-pair">إجمالي <strong class="ora-pick-gross-amt" dir="ltr">0</strong></span>
              <span class="ora-pick-pair">خصم <strong class="ora-pick-disc-amt" dir="ltr">0</strong></span>
              <span class="ora-pick-pair">صافي <strong class="ora-pick-amt" dir="ltr">0</strong></span>
            </div>
            <div class="ora-pick-foot-cats"></div>
          </div>
        </div>
      </section>`; };
      summaryHtml += sectionOf(summaryBody);
      catAmtQtyHtml += sectionOf(catAmtQtyBody, {
        heads: headsCatQtyAmt,
        headsGroup: headsGroupSummary,
        pickRow: pickRowCatQtyAmt,
        footRow: footRowCatQtyAmt,
        yearNote: yearNoteCatQtyAmt,
        blockClass: ' ora-cat-amt-qty-block',
      });
      // عرض «مجاميع الفئات» فقط: جدول الفئات مع الإجمالي/الخصم/الصافي بجانب الفئات
      catTotalsHtml += `<section class="ora-cust-block ora-cat-totals-only" data-ora-rep-key="${esc(repKey)}">
        <header class="ora-cust-head">
          <div class="ora-rep">المندوب: ${esc(repLabel)}</div>
        </header>
        ${catTotalsBar}
      </section>`;
      grandAll.reps += 1;
      grandAll.gross += Number(repGross) || 0;
      grandAll.disc += Number(repDisc) || 0;
      grandAll.net += Number(repNet) || 0;
      grandAll.sale += Number(repSaleAmt) || 0;
      grandAll.retQty += Number(repRetQty) || 0;
      grandAll.retAmt += Number(repRetAmt) || 0;
      grandAll.tax += Number(repTaxNet) || 0;
      grandAll.qty += Number(repQtyNet) || 0;
      grandAll.bonus += Number(repBonusNet) || 0;
      if (yearCompare) {
        compareYears.forEach((y) => {
          const slot = grandAll.byYear.get(y) || emptyGrandYear();
          slot.gross += Number(repYearGrossTotals.get(y) || 0) || 0;
          slot.disc += Number(repYearDiscTotals.get(y) || 0) || 0;
          slot.net += Number(repYearNetTotals.get(y) || 0) || 0;
          grandAll.byYear.set(y, slot);
        });
        const seenInvTaxY = new Set();
        repRows.forEach((r) => {
          const y = rowYearOf(r);
          if (!y || !grandAll.byYear.has(y)) return;
          const slot = grandAll.byYear.get(y);
          const amount = Number(r.amount) || 0;
          const qty = Number(r.qty) || 0;
          const bonus = Number(r.bonus) || 0;
          const isRet =
            String(r.doc_kind || '').toUpperCase() === 'R' || amount < 0 || qty < 0;
          if (isRet) {
            slot.retAmt += Math.abs(amount);
            slot.retQty += Math.abs(qty);
          } else {
            slot.sale += amount;
          }
          slot.qty += qty;
          slot.bonus += bonus;
          const kind = isRet ? 'R' : 'S';
          const invUniq = `${kind}|${Number(r.invoice_year) || 0}|${Number(r.invoice_no) || 0}`;
          if (!seenInvTaxY.has(invUniq)) {
            seenInvTaxY.add(invUniq);
            let tax = Math.abs(Number(r.vou_tax) || 0);
            if (!tax) {
              tax = lookupInvTax(kind, no, r.invoice_year, r.invoice_no, r.customer_acc);
            }
            slot.tax += isRet ? -tax : tax;
          }
        });
      }
      if (detailBody) {
        detailHtml += `<section class="ora-cust-block ora-summary-block ora-lines-block is-collapsed" data-ora-rep-key="${esc(repKey)}">
        <header class="ora-cust-head">
          <div class="ora-rep-line">
            <button type="button" class="ora-rep-toggle no-print" aria-expanded="false" title="فتح أو إغلاق تفصيلي المندوب">
              <span class="ora-rep-arrow" aria-hidden="true"></span>
            </button>
            <div class="ora-rep">المندوب: ${esc(repLabel)}</div>
            <span class="ora-rep-cust-hint muted no-print">تفصيلي مطوي — اضغط السهم للفتح</span>
          </div>
        </header>
        <div class="ora-rep-body">
          <div class="si-table-wrap ora-portrait-wrap">
            <table class="si-table ora-portrait-table ora-detail-table report-sales-table js-sortable-report" data-no-default-sort="1">
              <thead><tr>
                <th class="ora-vhead js-sort-th" data-sort="date" data-sort-type="date">التاريخ</th>
                <th class="ora-vhead js-sort-th" data-sort="cat" data-sort-type="text">الفئة</th>
                <th class="ora-vhead js-sort-th" data-sort="item" data-sort-type="text">المادة</th>
                <th class="ora-vhead js-sort-th" data-sort="barcode" data-sort-type="text">الباركود</th>
                <th class="ora-vhead js-sort-th" data-sort="qty" data-sort-type="number">الكمية (كراتين)</th>
                <th class="ora-vhead js-sort-th" data-sort="bonus" data-sort-type="number">إضافي (قطع)</th>
                <th class="ora-vhead js-sort-th" data-sort="gross" data-sort-type="number">الإجمالي (مبلغ)</th>
                <th class="ora-vhead js-sort-th ora-col-disc" data-sort="disc" data-sort-type="number">الخصم (مبلغ)</th>
                <th class="ora-vhead js-sort-th ora-col-net" data-sort="amount" data-sort-type="number">الصافي (مبلغ)</th>
              </tr></thead>
              <tbody>${detailBody}</tbody>
            </table>
          </div>
        </div>
      </section>`;
      }
      if (invoiceBody) {
        invoiceHtml += `<section class="ora-cust-block ora-summary-block ora-lines-block is-collapsed" data-ora-rep-key="${esc(repKey)}">
        <header class="ora-cust-head">
          <div class="ora-rep-line">
            <button type="button" class="ora-rep-toggle no-print" aria-expanded="false" title="فتح أو إغلاق فواتير المندوب">
              <span class="ora-rep-arrow" aria-hidden="true"></span>
            </button>
            <div class="ora-rep">المندوب: ${esc(repLabel)}</div>
            <span class="ora-rep-cust-hint muted no-print">فواتير مطوية — اضغط السهم للفتح</span>
          </div>
        </header>
        <div class="ora-rep-body">
          <div class="si-table-wrap ora-portrait-wrap">
            <table class="si-table ora-portrait-table ora-detail-table report-sales-table js-sortable-report" data-no-default-sort="1">
              <thead><tr>
                <th class="ora-vhead js-sort-th" data-sort="cat" data-sort-type="text">الفئة</th>
                <th class="ora-vhead js-sort-th" data-sort="item" data-sort-type="text">المادة</th>
                <th class="ora-vhead js-sort-th" data-sort="barcode" data-sort-type="text">الباركود</th>
                <th class="ora-vhead js-sort-th" data-sort="qty" data-sort-type="number">الكمية (كراتين)</th>
                <th class="ora-vhead js-sort-th" data-sort="bonus" data-sort-type="number">إضافي (قطع)</th>
                <th class="ora-vhead js-sort-th" data-sort="gross" data-sort-type="number">الإجمالي (مبلغ)</th>
                <th class="ora-vhead js-sort-th ora-col-disc" data-sort="disc" data-sort-type="number">الخصم (مبلغ)</th>
                <th class="ora-vhead js-sort-th ora-col-net" data-sort="amount" data-sort-type="number">الصافي (مبلغ)</th>
              </tr></thead>
              <tbody>${invoiceBody}</tbody>
            </table>
          </div>
        </div>
      </section>`;
      }
      if (invoiceSumBody) {
        invoiceSumHtml += `<section class="ora-cust-block ora-summary-block is-collapsed" data-ora-rep-key="${esc(repKey)}">
        <header class="ora-cust-head">
          <div class="ora-rep-line">
            <button type="button" class="ora-rep-toggle no-print" aria-expanded="false" title="فتح أو إغلاق فواتير المندوب">
              <span class="ora-rep-arrow" aria-hidden="true"></span>
            </button>
            <div class="ora-rep">المندوب: ${esc(repLabel)}</div>
            <span class="ora-rep-cust-hint muted no-print">فواتير مطوية — اضغط السهم للفتح</span>
          </div>
        </header>
        <div class="ora-rep-body">
          <div class="si-table-wrap ora-portrait-wrap">
            <table class="si-table ora-portrait-table ora-detail-table report-sales-table js-sortable-report" data-no-default-sort="1">
              <thead><tr>
                <th class="ora-vhead js-sort-th" data-sort="kind" data-sort-type="text">النوع</th>
                <th class="ora-vhead js-sort-th" data-sort="invoice" data-sort-type="number">الفاتورة</th>
                <th class="ora-vhead js-sort-th" data-sort="date" data-sort-type="date">التاريخ</th>
                <th class="ora-vhead js-sort-th" data-sort="customer" data-sort-type="text">العميل</th>
                <th class="ora-vhead js-sort-th" data-sort="qty" data-sort-type="number">الكمية (كراتين)</th>
                <th class="ora-vhead js-sort-th" data-sort="bonus" data-sort-type="number">إضافي (قطع)</th>
                <th class="ora-vhead js-sort-th" data-sort="gross" data-sort-type="number">الإجمالي (مبلغ)</th>
                <th class="ora-vhead js-sort-th ora-col-disc-pct" data-sort="disc-pct" data-sort-type="number" title="نسبة خصم الفاتورة الأصلية">نسبة الخصم</th>
                <th class="ora-vhead js-sort-th ora-col-disc" data-sort="disc" data-sort-type="number">الخصم (مبلغ)</th>
                <th class="ora-vhead js-sort-th ora-col-net" data-sort="amount" data-sort-type="number">الصافي (مبلغ)</th>
              </tr></thead>
              <tbody>${invoiceSumBody}</tbody>
            </table>
          </div>
        </div>
      </section>`;
      }
    }
    if (
      grandAll.reps > 1 ||
      ((isCatTotalsStandalone || isAllRepsStandalone || isInvoicesStandalone) && grandAll.reps >= 1)
    ) {
      const fmtSignedAmt = (n) => {
        const v = Number(n) || 0;
        const sign = v > 0 ? '+' : '';
        return sign + fmtAmt(v);
      };
      const fmtSignedQty = (n) => {
        const v = Number(n) || 0;
        const sign = v > 0 ? '+' : '';
        return sign + fmtQty(v);
      };
      const grandMetricRow = (label, m, opts = {}) => {
        const isDiff = !!opts.diff;
        const rowClass = isDiff
          ? 'ora-cust-final ora-rep-totals-row ora-grand-final-row ora-grand-year-diff'
          : 'ora-cust-final ora-rep-totals-row ora-grand-final-row ora-grand-year-row';
        const a = isDiff ? fmtSignedAmt : fmtAmt;
        const q = isDiff ? fmtSignedQty : fmtQty;
        return `<tr class="${rowClass}">
          <th scope="row">${esc(label)}</th>
          <td class="si-num ora-gross-cell" dir="ltr">${esc(a(m.gross))}</td>
          <td class="si-num ora-disc-cell" dir="ltr">${esc(a(m.disc))}</td>
          <td class="si-num ora-net-cell" dir="ltr">${esc(a(m.net))}</td>
          <td class="si-num" dir="ltr">${esc(a(m.sale))}</td>
          <td class="si-num" dir="ltr">${esc(q(m.retQty))}</td>
          <td class="si-num" dir="ltr">${esc(a(m.retAmt))}</td>
          <td class="si-num" dir="ltr">${esc(a(m.tax))}</td>
          <td class="si-num" dir="ltr">${esc(q(m.qty))}</td>
          <td class="si-num" dir="ltr">${esc(q(m.bonus))}</td>
        </tr>`;
      };
      const grandNetMetricRow = (label, m, opts = {}) => {
        const isDiff = !!opts.diff;
        const rowClass = isDiff
          ? 'ora-cust-final ora-rep-totals-row ora-grand-final-row ora-grand-year-diff'
          : 'ora-cust-final ora-rep-totals-row ora-grand-final-row ora-grand-year-row';
        const a = isDiff ? fmtSignedAmt : fmtAmt;
        return `<tr class="${rowClass}">
          <th scope="row">${esc(label)}</th>
          <td class="si-num ora-gross-cell" dir="ltr">${esc(a(m.gross))}</td>
          <td class="si-num ora-disc-cell" dir="ltr">${esc(a(m.disc))}</td>
          <td class="si-num ora-net-cell" dir="ltr">${esc(a(m.net))}</td>
        </tr>`;
      };
      let grandBodyRows = '';
      let grandNetBodyRows = '';
      let grandHeadNote = `المجاميع النهائية — كل المندوبين (${grandAll.reps})`;
      if (yearCompare) {
        grandHeadNote = `المجاميع النهائية حسب السنة — كل المندوبين (${grandAll.reps}) · ${compareYears.join(' و ')}`;
        compareYears.forEach((y) => {
          const m = grandAll.byYear.get(y) || emptyGrandYear();
          grandBodyRows += grandMetricRow(`سنة ${y}`, m);
          grandNetBodyRows += grandNetMetricRow(`سنة ${y}`, m);
        });
        const first = grandAll.byYear.get(compareYears[0]) || emptyGrandYear();
        const last = grandAll.byYear.get(compareYears[compareYears.length - 1]) || emptyGrandYear();
        const diff = {
          gross: (Number(last.gross) || 0) - (Number(first.gross) || 0),
          disc: (Number(last.disc) || 0) - (Number(first.disc) || 0),
          net: (Number(last.net) || 0) - (Number(first.net) || 0),
          sale: (Number(last.sale) || 0) - (Number(first.sale) || 0),
          retQty: (Number(last.retQty) || 0) - (Number(first.retQty) || 0),
          retAmt: (Number(last.retAmt) || 0) - (Number(first.retAmt) || 0),
          tax: (Number(last.tax) || 0) - (Number(first.tax) || 0),
          qty: (Number(last.qty) || 0) - (Number(first.qty) || 0),
          bonus: (Number(last.bonus) || 0) - (Number(first.bonus) || 0),
        };
        const diffLabel =
          compareYears.length === 2
            ? `الفرق (${compareYears[1]} − ${compareYears[0]})`
            : `الفرق (آخر سنة − أول سنة)`;
        grandBodyRows += grandMetricRow(diffLabel, diff, { diff: true });
        grandNetBodyRows += grandNetMetricRow(diffLabel, diff, { diff: true });
      } else {
        grandBodyRows = grandMetricRow('المجاميع النهائية', grandAll);
        grandNetBodyRows = grandNetMetricRow('المجاميع النهائية', grandAll);
      }
      const grandYearsAttr = yearCompare ? esc(compareYears.join(',')) : '';
      const grandBaseJson = esc(
        JSON.stringify({
          reps: grandAll.reps,
          gross: grandAll.gross,
          disc: grandAll.disc,
          net: grandAll.net,
          sale: grandAll.sale,
          retQty: grandAll.retQty,
          retAmt: grandAll.retAmt,
          tax: grandAll.tax,
          qty: grandAll.qty,
          bonus: grandAll.bonus,
          years: compareYears,
          byYear: compareYears.map((y) => {
            const m = grandAll.byYear.get(y) || emptyGrandYear();
            return {
              y,
              gross: m.gross,
              disc: m.disc,
              net: m.net,
              sale: m.sale,
              retQty: m.retQty,
              retAmt: m.retAmt,
              tax: m.tax,
              qty: m.qty,
              bonus: m.bonus,
            };
          }),
          headAll: grandHeadNote,
        })
      );
      const grandFinalHtml = `<section class="ora-cust-block ora-grand-final-block" data-ora-grand-final="1" data-ora-grand-years="${grandYearsAttr}" data-ora-grand-base="${grandBaseJson}">
        <header class="ora-cust-head">
          <div class="ora-rep" data-ora-grand-head>${esc(grandHeadNote)}</div>
        </header>
        <div class="si-table-wrap ora-rep-totals-wrap ora-grand-final-wrap">
          <table class="si-table ora-rep-totals-table ora-grand-final-table" data-ora-grand-full="1">
            <thead>
              <tr>
                <th>البيان</th>
                <th class="si-num" title="مبلغ">الإجمالي (مبلغ)</th>
                <th class="si-num">الخصم</th>
                <th class="si-num">الصافي</th>
                <th class="si-num">مبيعات</th>
                <th class="si-num" title="مجموع كمية المرتجعات (كراتين)">كمية المرتجعات</th>
                <th class="si-num">مبلغ المرتجعات</th>
                <th class="si-num">ضريبة للإيضاح</th>
                <th class="si-num">الكمية</th>
                <th class="si-num">إضافي</th>
              </tr>
            </thead>
            <tbody data-ora-grand-body>
              ${grandBodyRows}
            </tbody>
          </table>
        </div>
      </section>`;
      summaryHtml += grandFinalHtml;
      const grandCatNetHtml = `<section class="ora-cust-block ora-grand-final-block" data-ora-grand-final="1" data-ora-grand-net-only="1" data-ora-grand-years="${grandYearsAttr}" data-ora-grand-base="${grandBaseJson}">
        <header class="ora-cust-head">
          <div class="ora-rep" data-ora-grand-head>${esc(grandHeadNote)}</div>
        </header>
        <div class="si-table-wrap ora-rep-totals-wrap ora-grand-final-wrap ora-cat-net-wrap">
          <table class="si-table ora-rep-totals-table ora-grand-final-table ora-cat-net-table" data-ora-grand-net="1">
            <thead>
              <tr>
                <th>البيان</th>
                <th class="si-num" title="مبلغ">الإجمالي (مبلغ)</th>
                <th class="si-num">الخصم</th>
                <th class="si-num">الصافي</th>
              </tr>
            </thead>
            <tbody data-ora-grand-body>
              ${grandNetBodyRows}
            </tbody>
          </table>
        </div>
      </section>`;
      const grandLeadNote = `ملخص المجاميع النهائية — كل المندوبين (${grandAll.reps})`;
      const grandCatLeadHtml = `<section class="ora-cust-block ora-grand-final-block ora-grand-final-lead" data-ora-grand-final="1" data-ora-grand-lead="1" data-ora-grand-net-only="1" data-ora-grand-years="${grandYearsAttr}" data-ora-grand-base="${grandBaseJson}">
        <header class="ora-cust-head">
          <div class="ora-rep" data-ora-grand-head>${esc(grandLeadNote)}</div>
        </header>
        <div class="si-table-wrap ora-rep-totals-wrap ora-grand-final-wrap ora-cat-net-wrap">
          <table class="si-table ora-rep-totals-table ora-grand-final-table ora-cat-net-table" data-ora-grand-net="1">
            <thead>
              <tr>
                <th>البيان</th>
                <th class="si-num" title="مبلغ">الإجمالي (مبلغ)</th>
                <th class="si-num">الخصم</th>
                <th class="si-num">الصافي</th>
              </tr>
            </thead>
            <tbody data-ora-grand-body>
              ${grandNetBodyRows}
            </tbody>
          </table>
        </div>
      </section>`;
      catTotalsHtml = grandCatLeadHtml + catTotalsHtml + grandCatNetHtml;
      const grandFullLeadHtml = `<section class="ora-cust-block ora-grand-final-block ora-grand-final-lead" data-ora-grand-final="1" data-ora-grand-lead="1" data-ora-grand-years="${grandYearsAttr}" data-ora-grand-base="${grandBaseJson}">
        <header class="ora-cust-head">
          <div class="ora-rep" data-ora-grand-head>${esc(grandLeadNote)}</div>
        </header>
        <div class="si-table-wrap ora-rep-totals-wrap ora-grand-final-wrap">
          <table class="si-table ora-rep-totals-table ora-grand-final-table" data-ora-grand-full="1">
            <thead>
              <tr>
                <th>البيان</th>
                <th class="si-num" title="مبلغ">الإجمالي (مبلغ)</th>
                <th class="si-num">الخصم</th>
                <th class="si-num">الصافي</th>
                <th class="si-num">مبيعات</th>
                <th class="si-num" title="مجموع كمية المرتجعات (كراتين)">كمية المرتجعات</th>
                <th class="si-num">مبلغ المرتجعات</th>
                <th class="si-num">ضريبة للإيضاح</th>
                <th class="si-num">الكمية</th>
                <th class="si-num">إضافي</th>
              </tr>
            </thead>
            <tbody data-ora-grand-body>
              ${grandBodyRows}
            </tbody>
          </table>
        </div>
      </section>`;
      catAmtQtyHtml = grandFullLeadHtml + catAmtQtyHtml + grandFinalHtml;
      if (isAllRepsStandalone) {
        summaryHtml = grandFullLeadHtml + summaryHtml;
      }
      if (isInvoicesStandalone) {
        // إجمالي: مجاميع مختصرة؛ تفصيلي: مجاميع كاملة — في بداية ونهاية العرض
        invoiceSumHtml = grandCatLeadHtml + invoiceSumHtml + grandCatNetHtml;
        invoiceHtml = grandFullLeadHtml + invoiceHtml + grandFinalHtml;
      }
    }
    return { summaryHtml, catAmtQtyHtml, detailHtml, invoiceHtml, invoiceSumHtml, catTotalsHtml };
    };
    const needDetail = false;
    const needInvoice = isInvoicesStandalone || oraView === 'invoice';
    const netV = netRows.length
      ? buildOraViews(netRows, { needDetail, needInvoice })
      : { summaryHtml: '', catAmtQtyHtml: '', detailHtml: '', invoiceHtml: '', invoiceSumHtml: '', catTotalsHtml: '' };
    const emptyNet = '<p class="muted">لا توجد حركة في الفترة المحددة.</p>';
    const lazyHint = (label) =>
      `<p class="muted no-print ora-view-lazy">العرض «${label}» يُحمَّل عند الطلب لتسريع التقرير — اضغط الزر مرة أخرى.</p>`;
    const defaultView = isCatTotalsStandalone
      ? (oraView === 'cat-amt-qty' ? 'cat-amt-qty' : 'cat-totals')
      : isAllRepsStandalone || oraMode === 'all_oracle'
        ? 'all-reps'
        : isInvoicesStandalone
          ? (oraView === 'invoice' ? 'invoice' : 'invoice-sum')
          : ['cat-amt-qty', 'invoice-sum', 'cat-totals', 'all-reps', 'summary'].includes(oraView)
            ? oraView
            : 'summary';
    const viewBtn = (id, label) =>
      `<button type="button" class="si-btn${defaultView === id ? ' si-btn--primary' : ''}" data-ora-view="${id}">${label}</button>`;
    const toolsHtml = isInvoicesStandalone
      ? `<div class="ora-tools no-print">
        ${viewBtn('invoice-sum', 'إجمالي')}
        ${viewBtn('invoice', 'تفصيلي')}
        <label class="ora-cust-quick no-print" title="فلتر إضافي على اسم العميل في العرض الحالي">
          <input type="search" id="ora-cust-quick-q" class="si-field" placeholder="بحث عميل…" autocomplete="off">
        </label>
      </div>`
      : isCatTotalsStandalone
      ? `<div class="ora-tools no-print">
        ${viewBtn('cat-totals', 'إجمالي')}
        ${viewBtn('cat-amt-qty', 'تفصيلي')}
        <label class="ora-cust-quick no-print" title="فلتر إضافي على اسم العميل في العرض الحالي">
          <input type="search" id="ora-cust-quick-q" class="si-field" placeholder="بحث عميل…" autocomplete="off">
        </label>
      </div>`
      : isStandalone
      ? `<div class="ora-tools no-print" hidden></div>`
      : `<div class="ora-tools no-print">
        ${viewBtn('summary', 'ملخص')}
        ${viewBtn('cat-amt-qty', 'تفاصيل المبالغ والكراتين للفئات')}
        ${viewBtn('invoice-sum', 'فواتير إجمالي')}
        ${viewBtn('all-reps', 'مبيعات جميع المندوبين')}
        ${viewBtn('cat-totals', 'مجاميع الفئات')}
        <label class="ora-cust-quick no-print" title="فلتر إضافي على اسم العميل في العرض الحالي">
          <input type="search" id="ora-cust-quick-q" class="si-field" placeholder="بحث عميل…" autocomplete="off">
        </label>
      </div>`;
    const panel = (id, html, lazy) =>
      `<div class="ora-view" id="ora-view-net-${id}" data-ora-mode-panel="net" data-ora-view-panel="${id}"${
        lazy ? ' data-ora-lazy="1"' : ''
      }${defaultView === id ? '' : ' hidden'}>${html || emptyNet}</div>`;
    const sumHtml = netV.summaryHtml || '';
    const allRepsPanelHtml = `<div class="ora-all-reps-note muted no-print">${
      showAllSales
        ? 'إظهار المجاميع المطابقة: المبالغ حسب مندوب الفاتورة في Oracle. العميل غير المربوط يظهر باسم عميل غير مربوط بمندوب.'
        : oraMode === 'all_oracle' || isAllRepsStandalone
        ? 'عرض مجاميع مبيعات كل المندوبين حسب رقم المندوب في Oracle (MAN_NUM).'
        : 'اضغط «مبيعات جميع المندوبين» لتحميل مجاميع كل مندوبي Oracle لهذه الفترة.'
    }</div>${defaultView === 'all-reps' || isAllRepsStandalone ? sumHtml : ''}`;
    rowsHtml = isCatTotalsStandalone
      ? `${toolsHtml}
      ${panel('cat-totals', netV.catTotalsHtml)}
      ${panel('cat-amt-qty', netV.catAmtQtyHtml || '')}`
      : isAllRepsStandalone
        ? `${toolsHtml}
      ${panel('all-reps', allRepsPanelHtml)}`
      : isInvoicesStandalone
        ? `${toolsHtml}
      ${panel('invoice-sum', netV.invoiceSumHtml)}
      ${panel('invoice', netV.invoiceHtml || emptyNet)}`
      : `${toolsHtml}
      ${panel('summary', sumHtml)}
      ${panel('cat-amt-qty', netV.catAmtQtyHtml || '')}
      ${panel('invoice-sum', netV.invoiceSumHtml)}
      ${panel('all-reps', allRepsPanelHtml)}
      ${panel('cat-totals', netV.catTotalsHtml)}`;
  } else if (run && !err) {
    rowsHtml = '<p class="muted">لا توجد مبيعات في الفترة المحددة.</p>';
  }

  const defaultViewOpen = isCatTotalsStandalone
    ? (oraView === 'cat-amt-qty' ? 'cat-amt-qty' : 'cat-totals')
    : isAllRepsStandalone || oraMode === 'all_oracle'
      ? 'all-reps'
      : isInvoicesStandalone
        ? (oraView === 'invoice' ? 'invoice' : 'invoice-sum')
        : ['cat-amt-qty', 'invoice-sum', 'cat-totals', 'all-reps', 'summary'].includes(oraView)
          ? oraView
          : 'summary';
  const oraViewBtn = (id, label) =>
    `<button type="button" class="si-btn${defaultViewOpen === id ? ' si-btn--primary' : ''}" data-ora-view="${id}">${label}</button>`;
  const fullOraToolsHtml = `<div class="ora-tools no-print">
        ${oraViewBtn('summary', 'ملخص')}
        ${oraViewBtn('cat-amt-qty', 'تفاصيل المبالغ والكراتين للفئات')}
        ${oraViewBtn('invoice-sum', 'فواتير إجمالي')}
        ${oraViewBtn('all-reps', 'مبيعات جميع المندوبين')}
        ${oraViewBtn('cat-totals', 'مجاميع الفئات')}
        <label class="ora-cust-quick no-print" title="فلتر إضافي على اسم العميل في العرض الحالي">
          <input type="search" id="ora-cust-quick-q" class="si-field" placeholder="بحث عميل…" autocomplete="off">
        </label>
      </div>`;

  let tableBlock = '';
  let stickyToolsHtml = '';
  if (err) {
    tableBlock = `<p class="si-pill si-pill--lock" style="display:inline-block">${esc(err)}</p>`;
  } else if (run) {
    // افصل أزرار العرض عن البيانات حتى تبقى مع ترويسة التقرير عند التمرير
    const toolsMatch = String(rowsHtml || '').match(/^(\s*<div class="ora-tools[\s\S]*?<\/div>)/);
    if (toolsMatch) {
      stickyToolsHtml = toolsMatch[1];
      tableBlock = String(rowsHtml).slice(toolsMatch[0].length);
    } else {
      tableBlock = rowsHtml;
    }
  } else {
    tableBlock = `<p class="muted" style="padding:.5rem 0">حدّد الفلاتر ثم اضغط «عرض».</p>`;
  }
  // دائماً كبسات العرض ظاهرة عند فتح التقرير (قبل وبعد التشغيل)
  stickyToolsHtml = isInvoicesStandalone
    ? `<div class="ora-tools no-print">
        ${oraViewBtn('invoice-sum', 'إجمالي')}
        ${oraViewBtn('invoice', 'تفصيلي')}
        <label class="ora-cust-quick no-print" title="فلتر إضافي على اسم العميل في العرض الحالي">
          <input type="search" id="ora-cust-quick-q" class="si-field" placeholder="بحث عميل…" autocomplete="off">
        </label>
      </div>`
    : isCatTotalsStandalone
    ? `<div class="ora-tools no-print">
        ${oraViewBtn('cat-totals', 'إجمالي')}
        ${oraViewBtn('cat-amt-qty', 'تفصيلي')}
        <label class="ora-cust-quick no-print" title="فلتر إضافي على اسم العميل في العرض الحالي">
          <input type="search" id="ora-cust-quick-q" class="si-field" placeholder="بحث عميل…" autocomplete="off">
        </label>
      </div>`
    : isStandalone
    ? `<div class="ora-tools no-print" hidden></div>`
    : fullOraToolsHtml;

  const repsJson = JSON.stringify(reps).replace(/</g, '\\u003c');
  const customersJson = JSON.stringify(
    (customers || []).map((c) => {
      const cid = String(Number(c.id) || 0);
      return {
        id: cid,
        label: String(c.name_ar || ''),
        code: String(c.code || ''),
        rep_codes: [...(custRepCodes.get(cid) || [])],
      };
    })
  ).replace(/</g, '\\u003c');
  const categoriesJson = JSON.stringify(
    [{ id: 'none', label: 'بدون فئة', code: '' }].concat(
      (categories || []).map((c) => ({
        id: String(Number(c.id) || 0),
        label: String(c.name_ar || ''),
        code: '',
      }))
    )
  ).replace(/</g, '\\u003c');
  const sizesJson = JSON.stringify(
    [{ id: 'none', label: 'بدون حجم', code: '' }].concat(
      (sizes || []).map((s) => ({
        id: String(Number(s.id) || 0),
        label: String(s.name_ar || ''),
        code: '',
      }))
    )
  ).replace(/</g, '\\u003c');
  const monthLabels = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const yearsJson = JSON.stringify(
    Array.from({ length: 9 }, (_, i) => {
      const y = String(yearNow - i);
      return { id: y, label: y, code: '' };
    })
  ).replace(/</g, '\\u003c');
  const monthsJson = JSON.stringify(
    monthLabels.map((label, i) => ({ id: String(i + 1), label, code: '' }))
  ).replace(/</g, '\\u003c');
  const oraHiddenInputs = (name, ids) =>
    (Array.isArray(ids) ? ids : [])
      .map((id) => {
        const v = String(id ?? '').trim();
        if (!v) return '';
        return `<input type="hidden" name="${esc(name)}" value="${esc(v)}" data-ora-hidden="1">`;
      })
      .join('');
  const selectedJson = JSON.stringify({
    reps: oracleRepNos.map(String),
    customers: customerIds.map(String),
    categories: categoryIds,
    sizes: sizeIds,
    years: reportYears.map(String),
    months: reportMonths.map(String),
  }).replace(/</g, '\\u003c');
  const repsPickerJson = JSON.stringify(
    (reps || []).map((r) => ({
      id: String(Number(r.id) || 0),
      label: String(r.name_ar || ''),
      code: String(r.code || ''),
    }))
  ).replace(/</g, '\\u003c');
  const body = `
    <div class="si-stage si-report-page report-sales-page ora-rep-items-chrome${
      isCatTotalsStandalone || isAllRepsStandalone || isInvoicesStandalone ? ' ora-cat-page-scroll' : ''
    }" data-report-route="${REPORT_ROUTE}" data-hx-print-landscape="1"${standaloneKind ? ` data-ora-standalone="${standaloneKind}"` : ''}>
      <div class="ora-report-sticky-chrome">
      ${ui.hero({
        mark: isCatTotalsStandalone ? '∑' : isAllRepsStandalone ? '👥' : isInvoicesStandalone ? '🧾' : '📦',
        kicker: 'تقارير المبيعات',
        title: isCatTotalsStandalone
          ? 'مجاميع الفئات (Oracle)'
          : isAllRepsStandalone
            ? 'مبيعات جميع المندوبين (Oracle)'
            : isInvoicesStandalone
              ? 'فواتير المبيعات (Oracle)'
              : 'مبيعات المندوب حسب المادة والفئة (Oracle)',
        subtitle: '',
        actions: [
          ui.listAction('/sales', 'لوحة المبيعات'),
          ui.printAction(),
          ui.excelAction(),
        ],
      })}
      <p class="muted no-print ora-report-sticky-note">${
        isCatTotalsStandalone
          ? 'إجمالي = مجاميع كراتين/إضافي/مبلغ لكل مندوب · تفصيلي = نفس الكميات لكل عميل (كراتين البيع والإضافي).'
          : isAllRepsStandalone
            ? 'قائمة المندوب كما في Forms (ACCINV.REP / JOB_TYPE) — الرقم = MAN_NUM. المبالغ من Oracle.'
            : isInvoicesStandalone
              ? 'إجمالي = صف لكل فاتورة · تفصيلي = بنود كل فاتورة (فئة/مادة/كمية/خصم/صافي).'
              : 'قائمة المندوب كما في Forms (ACCINV.REP / JOB_TYPE) — الرقم = MAN_NUM. المبالغ من Oracle.'
      }</p>
      <div class="si-rail no-print ora-rep-filter-rail">
        <form id="ora-rep-filter" method="post" action="${esc(BASE)}" class="si-search report-sales-filters ora-filter-row" data-app-busy-msg="جاري تحميل التقرير…">
          <input type="hidden" name="run" value="1" />
          <input type="hidden" name="ora_mode" id="ora-mode" value="${esc(oraMode)}" />
          <input type="hidden" name="ora_view" id="ora-view" value="${esc(defaultViewOpen)}" />
          <div class="ora-filter-cluster ora-filter-cluster--who">
            <label>المندوب
              <div class="ora-multi" id="ora-rep-multi" data-ora-name="sales_rep_id" data-ora-empty="كل مندوبي Oracle">
                <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل مندوبي Oracle</button>
                ${oraHiddenInputs('sales_rep_id', oracleRepNos)}
                <div class="ora-multi-panel" data-ora-multi-panel hidden>
                  <div class="ora-multi-actions">
                    <button type="button" data-ora-all>تحديد الكل</button>
                    <button type="button" data-ora-none>كل مندوبي Oracle</button>
                  </div>
                  <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث بالاسم أو الرقم…" autocomplete="off">
                  <div class="ora-multi-list" data-ora-multi-list></div>
                </div>
              </div>
            </label>
            <label>العميل
              <div class="ora-multi" id="ora-cust-multi" data-ora-name="customer_id" data-ora-empty="كل العملاء" data-ora-collapse-all="1">
                <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل العملاء</button>
                ${oraHiddenInputs('customer_id', customerIds)}
                <div class="ora-multi-panel" data-ora-multi-panel hidden>
                  <div class="ora-multi-actions">
                    <button type="button" data-ora-all>تحديد الكل</button>
                    <button type="button" data-ora-none>كل العملاء</button>
                  </div>
                  <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث بالاسم أو الرمز…" autocomplete="off">
                  <div class="ora-multi-list" data-ora-multi-list></div>
                </div>
              </div>
            </label>
            <label>الفئة
              <div class="ora-multi" id="ora-cat-multi" data-ora-name="category_id" data-ora-empty="كل الفئات">
                <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الفئات</button>
                ${oraHiddenInputs('category_id', categoryIds)}
                <div class="ora-multi-panel" data-ora-multi-panel hidden>
                  <div class="ora-multi-actions">
                    <button type="button" data-ora-all>تحديد الكل</button>
                    <button type="button" data-ora-none>كل الفئات</button>
                  </div>
                  <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن فئة…" autocomplete="off">
                  <div class="ora-multi-list" data-ora-multi-list></div>
                </div>
              </div>
            </label>
            <label>الحجم
              <div class="ora-multi" id="ora-size-multi" data-ora-name="size_id" data-ora-empty="كل الأحجام">
                <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الأحجام</button>
                ${oraHiddenInputs('size_id', sizeIds)}
                <div class="ora-multi-panel" data-ora-multi-panel hidden>
                  <div class="ora-multi-actions">
                    <button type="button" data-ora-all>تحديد الكل</button>
                    <button type="button" data-ora-none>كل الأحجام</button>
                  </div>
                  <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن حجم…" autocomplete="off">
                  <div class="ora-multi-list" data-ora-multi-list></div>
                </div>
              </div>
            </label>
          </div>
          <div class="ora-filter-cluster ora-filter-cluster--when">
            <label>السنة <span class="muted" style="font-weight:600;font-size:.75rem">(للمقارنة: سنتان فقط)</span>
              <div class="ora-multi" id="ora-year-multi" data-ora-name="report_year" data-ora-empty="كل السنوات" data-ora-max="2">
                <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل السنوات</button>
                ${oraHiddenInputs('report_year', reportYears)}
                <div class="ora-multi-panel" data-ora-multi-panel hidden>
                  <div class="ora-multi-actions">
                    <button type="button" data-ora-none>مسح التحديد</button>
                  </div>
                  <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="اختر حتى سنتين…" autocomplete="off">
                  <div class="ora-multi-list" data-ora-multi-list></div>
                </div>
              </div>
            </label>
            <label>الشهر
              <div class="ora-multi" id="ora-month-multi" data-ora-name="report_month" data-ora-empty="كل الأشهر">
                <button type="button" class="si-field ora-multi-btn" data-ora-multi-btn>كل الأشهر</button>
                ${oraHiddenInputs('report_month', reportMonths)}
                <div class="ora-multi-panel" data-ora-multi-panel hidden>
                  <div class="ora-multi-actions">
                    <button type="button" data-ora-all>تحديد الكل</button>
                    <button type="button" data-ora-none>كل الأشهر</button>
                  </div>
                  <input type="text" class="si-field ora-multi-q" data-ora-multi-q placeholder="بحث عن شهر…" autocomplete="off">
                  <div class="ora-multi-list" data-ora-multi-list></div>
                </div>
              </div>
            </label>
            <input type="hidden" name="store" value="${store}" />
            <div class="ora-filter-actions">
              <button type="submit" class="si-btn si-btn--primary">عرض التقرير</button>
            </div>
          </div>
          ${
            isAllRepsStandalone
              ? `<label class="ora-all-reps-show-all"><input type="checkbox" name="show_all_sales" value="1"${
                  showAllSales ? ' checked' : ''
                } /><span>إظهار المجاميع المطابقة لـ Oracle</span></label>`
              : ''
          }
        </form>
      </div>
      ${stickyToolsHtml}
      </div>
      <style>
        /* سلسلة ارتفاع كاملة — أقوى من hx-scroll-fix — التمرير فقط في .report-sales-result */
        html:has(.si-report-page.ora-rep-items-chrome),
        body:has(.si-report-page.ora-rep-items-chrome),
        body.app-body:has(.si-report-page.ora-rep-items-chrome),
        body.app-body--embed:has(.si-report-page.ora-rep-items-chrome),
        body.co-ora-body:has(.si-report-page.ora-rep-items-chrome) {
          height: 100% !important;
          max-height: 100% !important;
          overflow: hidden !important;
        }
        body:has(.si-report-page.ora-rep-items-chrome) .app-shell,
        body.app-body--embed:has(.si-report-page.ora-rep-items-chrome) .app-shell {
          height: 100% !important;
          max-height: 100% !important;
          min-height: 0 !important;
          overflow: hidden !important;
          display: flex !important;
          flex-direction: column !important;
        }
        body:has(.si-report-page.ora-rep-items-chrome) .main.si-main,
        body:has(.si-report-page.ora-rep-items-chrome) main.main,
        body:has(.si-report-page.ora-rep-items-chrome) .app-embed-main,
        body.app-body--embed:has(.si-report-page.ora-rep-items-chrome) .main.si-main,
        body.app-body--embed:has(.si-report-page.ora-rep-items-chrome) main.main,
        body.app-body--embed:has(.si-report-page.ora-rep-items-chrome) .app-embed-main {
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
          min-height: 0 !important;
          height: 100% !important;
          max-height: 100% !important;
          flex: 1 1 auto !important;
        }
        body:has(.si-report-page.ora-rep-items-chrome) .hx-ora-screen,
        body:has(.si-report-page.ora-rep-items-chrome) .hx-ora-screen-body,
        body.app-body--embed:has(.si-report-page.ora-rep-items-chrome) .hx-ora-screen,
        body.app-body--embed:has(.si-report-page.ora-rep-items-chrome) .hx-ora-screen-body {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          height: 100% !important;
          max-height: 100% !important;
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
        }
        body:has(.si-report-page.ora-rep-items-chrome) .hx-ora-screen-title {
          flex: 0 0 auto !important;
          position: relative !important;
          top: auto !important;
        }
        .si-report-page.ora-rep-items-chrome {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          height: 100% !important;
          max-height: 100% !important;
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
        }
        .si-report-page.ora-rep-items-chrome .ora-report-sticky-chrome {
          flex: 0 0 auto;
          position: relative !important;
          top: auto !important;
          z-index: 12;
          margin: 0;
          padding: 0 0 .35rem;
          background: transparent;
          box-shadow: none;
        }
        .si-report-page.ora-rep-items-chrome .si-print-area.report-sales-result {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          height: auto !important;
          max-height: none !important;
          overflow: auto !important;
          overflow-x: auto !important;
          overflow-y: auto !important;
          -webkit-overflow-scrolling: touch;
          overscroll-behavior: auto;
          padding: 0 .15rem .75rem;
          touch-action: pan-x pan-y;
        }
        /* مجاميع الفئات: تمرير الصفحة كاملة مثل كشف حركات مادة — الفلاتر لا تبقى ثابتة */
        html:has(.si-report-page.ora-cat-page-scroll),
        body:has(.si-report-page.ora-cat-page-scroll),
        body.app-body:has(.si-report-page.ora-cat-page-scroll),
        body.app-body--embed:has(.si-report-page.ora-cat-page-scroll),
        body.co-ora-body:has(.si-report-page.ora-cat-page-scroll) {
          height: auto !important;
          max-height: none !important;
          overflow-x: hidden !important;
          overflow-y: auto !important;
        }
        body:has(.si-report-page.ora-cat-page-scroll) .app-shell,
        body.app-body--embed:has(.si-report-page.ora-cat-page-scroll) .app-shell,
        body:has(.si-report-page.ora-cat-page-scroll) .hx-ora-screen,
        body:has(.si-report-page.ora-cat-page-scroll) .hx-ora-screen-body,
        body:has(.si-report-page.ora-cat-page-scroll) .hx-print-content[data-hx-print-shell],
        body.app-body--embed:has(.si-report-page.ora-cat-page-scroll) .hx-ora-screen,
        body.app-body--embed:has(.si-report-page.ora-cat-page-scroll) .hx-ora-screen-body {
          height: auto !important;
          max-height: none !important;
          min-height: 0 !important;
          overflow: visible !important;
          display: block !important;
        }
        body:has(.si-report-page.ora-cat-page-scroll) .main.si-main,
        body:has(.si-report-page.ora-cat-page-scroll) main.main,
        body:has(.si-report-page.ora-cat-page-scroll) .app-embed-main,
        body.app-body--embed:has(.si-report-page.ora-cat-page-scroll) .main.si-main,
        body.app-body--embed:has(.si-report-page.ora-cat-page-scroll) main.main,
        body.app-body--embed:has(.si-report-page.ora-cat-page-scroll) .app-embed-main,
        body.co-ora-body:has(.si-report-page.ora-cat-page-scroll) .main.si-main {
          height: auto !important;
          max-height: none !important;
          min-height: 0 !important;
          overflow-x: clip !important;
          overflow-y: auto !important;
          display: block !important;
          flex: none !important;
        }
        body:has(.si-report-page.ora-cat-page-scroll) .hx-ora-screen-title {
          position: sticky !important;
          top: 0 !important;
          z-index: 35 !important;
        }
        .si-report-page.ora-cat-page-scroll.ora-rep-items-chrome,
        .si-report-page.ora-rep-items-chrome.ora-cat-page-scroll {
          height: auto !important;
          max-height: none !important;
          min-height: 0 !important;
          overflow: visible !important;
          display: block !important;
          flex: none !important;
        }
        .si-report-page.ora-cat-page-scroll .ora-report-sticky-chrome {
          position: relative !important;
          top: auto !important;
          left: auto !important;
          right: auto !important;
          width: auto !important;
          flex: none !important;
          z-index: 12 !important;
          background: transparent !important;
          box-shadow: none !important;
        }
        .si-report-page.ora-cat-page-scroll .si-print-area.report-sales-result {
          flex: none !important;
          min-height: 0 !important;
          height: auto !important;
          max-height: none !important;
          /* visible فقط — أي overflow-x غير visible يحوّل المحور الرأسي لـ auto ويوقف عجلة الفأرة */
          overflow: visible !important;
        }
        .si-report-page.ora-cat-page-scroll .si-table-wrap,
        .si-report-page.ora-cat-page-scroll .ora-cat-qty-wrap,
        .si-report-page.ora-cat-page-scroll .ora-portrait-wrap {
          max-height: none !important;
          height: auto !important;
          overflow-x: auto !important;
          overflow-y: visible !important;
        }
        .si-report-page.ora-cat-page-scroll .ora-report-chrome-spacer {
          display: none !important;
          height: 0 !important;
        }
        .si-report-page.ora-rep-items-chrome .ora-report-sticky-note {
          margin: 0 0 .35rem;
          padding: 0 .15rem;
          font-size: .8rem;
          line-height: 1.35;
          color: #5c6578;
        }
        .si-report-page.ora-rep-items-chrome .ora-report-sticky-chrome .si-hero {
          margin-bottom: .25rem;
        }
        .si-report-page.ora-rep-items-chrome .ora-report-sticky-chrome .ora-tools {
          display: flex;
          flex-wrap: wrap;
          gap: .3rem;
          margin: .2rem 0 0;
          align-items: center;
        }
        .si-report-page.ora-rep-items-chrome .ora-report-sticky-chrome .ora-tools .si-btn {
          min-height: 2rem;
          padding: .25rem .7rem;
          font-size: .82rem;
        }
        .si-report-page.ora-rep-items-chrome .ora-cust-quick {
          display: inline-flex;
          align-items: center;
          margin: 0;
          min-width: 11rem;
          flex: 0 1 14rem;
        }
        .si-report-page.ora-rep-items-chrome .ora-cust-quick .si-field {
          min-height: 2rem;
          height: 2rem;
          padding: .2rem .55rem;
          font-size: .82rem;
          width: 100%;
        }
        .si-report-page.ora-rep-items-chrome .si-rail,
        .si-report-page.ora-rep-items-chrome .ora-rep-filter-rail {
          display: block;
          border-radius: 10px;
          padding: .65rem .85rem .7rem;
          background: #fff;
          border: 1px solid #cbd5e1;
          box-shadow: 0 1px 2px rgba(15, 23, 42, .04);
        }
        #ora-rep-filter.ora-filter-row {
          display: flex !important;
          flex-wrap: wrap;
          align-items: end;
          gap: .5rem 1rem;
          width: 100% !important;
          max-width: none !important;
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          border-radius: 0 !important;
          background: transparent !important;
          box-shadow: none !important;
          overflow: visible;
        }
        #ora-rep-filter.ora-filter-row > .ora-filter-cluster > label,
        #ora-rep-filter .ora-filter-store {
          font-size: .8rem !important;
          font-weight: 700 !important;
          color: #5c6578 !important;
        }
        #ora-rep-filter .ora-filter-cluster {
          display: grid;
          gap: .2rem .45rem;
          align-items: end;
          min-width: 0;
        }
        #ora-rep-filter .ora-filter-cluster--who {
          flex: 0 1 auto;
          grid-template-columns: repeat(4, minmax(7.5rem, 10.5rem));
        }
        #ora-rep-filter .ora-filter-cluster--when {
          flex: 0 0 auto;
          margin-inline-start: auto;
          grid-template-columns: minmax(6.5rem, 9rem) minmax(6.5rem, 9rem) auto;
        }
        #ora-rep-filter .ora-filter-actions {
          display: flex;
          align-items: end;
          height: 2.2rem;
        }
        #ora-rep-filter .ora-filter-actions .si-btn {
          min-height: 2.2rem;
          height: 2.2rem;
          padding: 0 .95rem;
          white-space: nowrap;
        }
        #ora-rep-filter .ora-all-reps-show-all {
          display: inline-flex;
          flex: 1 1 100%;
          align-items: center;
          gap: .4rem;
          margin: 0;
          font-size: .86rem;
          font-weight: 800;
          color: #1e3a5f;
          cursor: pointer;
        }
        #ora-rep-filter .ora-all-reps-show-all input {
          width: 1rem;
          height: 1rem;
          margin: 0;
          accent-color: #1a4480;
        }
        .ora-multi-actions {
          display: flex;
          gap: .35rem;
          flex-wrap: wrap;
        }
        .ora-multi-actions button {
          flex: 1 1 auto;
          border: 1px solid #cbd5e1;
          background: #f8fafc;
          border-radius: 6px;
          padding: .35rem .45rem;
          font-family: Arial, Helvetica, sans-serif;
          font-size: 12px;
          font-weight: 700;
          color: #1e3a5f;
          cursor: pointer;
        }
        #ora-rep-filter .ora-filter-cluster > label {
          display: flex;
          flex-direction: column;
          justify-content: flex-end;
          gap: .12rem;
          min-width: 0;
          height: auto;
          font-family: Arial, Helvetica, sans-serif;
          font-size: 12px;
          font-weight: 700;
          color: #475569;
          white-space: nowrap;
          line-height: 1.2;
        }
        #ora-rep-filter .si-field,
        #ora-rep-filter .ora-multi-btn,
        #ora-rep-filter .report-cust-pick-inp,
        #ora-rep-filter .date-dmy-field {
          width: 100% !important;
          min-width: 0 !important;
          max-width: none !important;
          height: 2.2rem;
          min-height: 2.2rem;
          box-sizing: border-box;
        }
        #ora-rep-filter .ora-filter-store .si-field {
          text-align: center;
          font-weight: 800;
        }
        #ora-rep-filter .ora-multi-btn,
        #ora-rep-filter .report-cust-pick-inp,
        #ora-rep-filter .si-field {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          border: 1px solid #cbd5e1 !important;
          background: #fff !important;
          border-radius: 7px !important;
          padding: 0 .55rem !important;
          font-size: 13px !important;
        }
        @media (max-width: 900px) {
          #ora-rep-filter .ora-filter-cluster--who,
          #ora-rep-filter .ora-filter-cluster--when {
            flex: 1 1 100%;
            margin-inline-start: 0;
          }
          #ora-rep-filter .ora-filter-cluster--who {
            grid-template-columns: 1fr 1fr;
          }
          #ora-rep-filter .ora-filter-cluster--when {
            grid-template-columns: 1fr 1fr;
          }
          #ora-rep-filter .ora-filter-actions {
            grid-column: 1 / -1;
            justify-content: stretch;
          }
          #ora-rep-filter .ora-filter-actions .si-btn {
            width: 100%;
          }
        }
        /*
         * مهم: أي overflow-x غير visible على غلاف الجدول يحوّل overflow-y إلى auto
         * فيصير الغلاف scrollport وتختفي رؤوس الأعمدة عند تمرير منطقة النتائج.
         */
        .si-report-page.ora-rep-items-chrome .si-table-wrap.ora-portrait-wrap,
        .si-report-page.ora-rep-items-chrome .ora-portrait-wrap,
        .si-report-page.ora-rep-items-chrome .ora-rep-body,
        .si-report-page.ora-rep-items-chrome .ora-cust-block,
        .si-report-page.ora-rep-items-chrome .ora-summary-block {
          max-width: none;
          max-height: none !important;
          height: auto !important;
          overflow: visible !important;
        }
        .ora-portrait-table {
          width: 100%;
          table-layout: auto;
          border-collapse: separate !important;
          border-spacing: 0;
        }
        body.co-ora-body .si-report-page.ora-rep-items-chrome .ora-portrait-table.si-table,
        body.co-ora-body .si-report-page.ora-rep-items-chrome table.ora-portrait-table,
        .si-report-page.ora-rep-items-chrome .ora-portrait-table {
          border-collapse: separate !important;
          border-spacing: 0 !important;
        }
        .si-report-page.ora-rep-items-chrome .ora-portrait-table thead th,
        .si-report-page.ora-rep-items-chrome .ora-portrait-table th.ora-vhead,
        body.co-ora-body .si-report-page.ora-rep-items-chrome .ora-portrait-table thead th {
          writing-mode: horizontal-tb;
          white-space: nowrap;
          height: auto;
          vertical-align: middle;
          text-align: center;
          font-size: .82rem;
          padding: .55rem .45rem;
          position: sticky !important;
          top: 0 !important;
          background: #1e3a5f !important;
          color: #fff !important;
          box-shadow: 0 2px 0 #64748b;
          z-index: 40 !important;
        }
        .ora-portrait-table th.ora-vhead.js-sort-th {
          cursor: pointer;
          user-select: none;
        }
        .ora-portrait-table th.ora-vhead.js-sort-th:hover,
        table.ora-year-compare thead th.js-sort-th:hover {
          background: #254a73 !important;
          color: #fff !important;
        }
        .ora-portrait-table th.ora-vhead.js-sort-th.is-sort-asc::after {
          content: ' ▲';
          font-size: .7em;
          opacity: .75;
        }
        .ora-portrait-table th.ora-vhead.js-sort-th.is-sort-desc::after {
          content: ' ▼';
          font-size: .7em;
          opacity: .75;
        }
        .ora-portrait-table td { vertical-align: middle; padding: .4rem .45rem; }
        .ora-portrait-table td.si-num,
        .ora-portrait-table td.ora-code {
          white-space: nowrap;
          word-break: keep-all;
          font-variant-numeric: tabular-nums;
        }
        .ora-portrait-table td.ora-name { min-width: 14rem; white-space: normal; }
        .ora-portrait-table th.ora-cat-col { white-space: normal; min-width: 6.5rem; text-align: center; }
        .ora-portrait-table td.ora-cust-name { font-weight: 700; min-width: 12rem; white-space: normal; }
        /* مقارنة سنتين: لا تُصفّر min-width — الأعمدة الفارغة (مثل 2026) كانت تنهار وتختل محاذاة الرؤوس */
        .ora-tools { display: flex; gap: .5rem; margin: 0 1rem .75rem; }
        .ora-multi-btn,
        .si-report-page .report-cust-pick-inp {
          width: 100%;
          height: 2.4rem;
          text-align: right;
          cursor: pointer;
          background: #fff !important;
          color: #0f172a;
          font-family: Arial, Helvetica, sans-serif;
          font-size: 15px;
          font-weight: 700;
          line-height: 1.4;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          padding: 0 .7rem;
          box-sizing: border-box;
        }
        .si-report-page .report-sales-filters > label {
          font-family: Arial, Helvetica, sans-serif;
          font-size: 13px;
          font-weight: 700;
          color: #334155;
        }
        .ora-multi-panel,
        .report-cust-pick-list.is-floating {
          font-family: Arial, Helvetica, sans-serif;
          font-size: 15px;
          line-height: 1.45;
          color: #0f172a;
          background: #fff;
          border: 1px solid #cbd5e1;
          border-radius: 10px;
          box-shadow: 0 12px 32px rgba(15, 23, 42, .16);
          padding: .35rem;
        }
        .ora-multi-panel {
          position: fixed; z-index: 100600; display: flex; flex-direction: column; gap: .35rem;
          max-height: min(22rem, 70vh); min-width: 18rem; box-sizing: border-box;
        }
        .ora-multi-panel[hidden] { display: none !important; }
        .ora-multi-q {
          width: 100%; box-sizing: border-box; background: #fff; border: 1px solid #cbd5e1;
          border-radius: 6px; padding: .45rem .6rem; color: #0f172a;
          font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: 600;
        }
        .ora-multi-q:focus { outline: none; border-color: #1e3a5f; background: #fff; }
        .ora-multi-list { overflow: auto; max-height: 16rem; background: #fff; }
        .ora-multi-item,
        .report-cust-pick-list.is-floating .report-cust-pick-item,
        .report-cust-pick-list.is-floating .report-cust-pick-empty {
          display: flex !important;
          flex-direction: row;
          justify-content: flex-start !important;
          align-items: center;
          gap: .6rem;
          width: 100%;
          margin: 0;
          padding: .5rem .7rem;
          direction: rtl;
          text-align: right;
          cursor: pointer;
          box-sizing: border-box;
          font-family: Arial, Helvetica, sans-serif;
          font-size: 15px;
          font-weight: 600;
          line-height: 1.45;
          color: #0f172a;
          background: #fff;
          border: 0;
          border-bottom: 1px solid #f1f5f9;
          border-radius: 0;
        }
        .ora-multi-item:hover,
        .report-cust-pick-list.is-floating .report-cust-pick-item:hover {
          background: #eef2ff;
        }
        .ora-multi-item input[type="checkbox"] { width: 1rem; height: 1rem; margin: 0; flex: 0 0 auto; }
        .ora-multi-name { flex: 1 1 auto; min-width: 0; text-align: right; }
        .ora-multi-code {
          flex: 0 0 auto; font-size: 12px; font-weight: 700; color: #64748b; direction: ltr;
        }
        .report-cust-pick-list.is-floating .report-cust-pick-empty {
          cursor: default; color: #64748b; font-weight: 600;
        }
        .ora-view[hidden] { display: none !important; }
        .ora-detail-table td.ora-name { min-width: 18rem; white-space: normal; }
        .ora-cust-band td { background: #f4f7fb; font-weight: 800; font-size: 1rem; }
        .ora-cat-sum td { background: #e8eef8; font-weight: 800; }
        .ora-cust-block { margin: 0 1rem 1.35rem; }
        .ora-cust-head {
          background: linear-gradient(90deg, #dbe7f5 0%, #f8fafc 70%);
          border: 1px solid #94a3b8;
          border-right: 4px solid #1a4480;
          border-bottom: 0;
          border-radius: 4px 4px 0 0;
          padding: .55rem .75rem;
        }
        .ora-rep-line {
          display: flex;
          align-items: center;
          gap: .55rem;
          flex-wrap: wrap;
        }
        .ora-rep-toggle {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 1.7rem;
          height: 1.7rem;
          padding: 0;
          border: 1px solid #c5d6ea;
          border-radius: 6px;
          background: #fff;
          color: #1e3a5f;
          cursor: pointer;
          flex: 0 0 auto;
        }
        .ora-rep-toggle:hover { background: #e8eef8; }
        .ora-rep-arrow::before { content: "▸"; font-size: 1rem; line-height: 1; }
        .ora-summary-block:not(.is-collapsed) .ora-rep-arrow::before { content: "▾"; }
        .ora-rep-pick-lab {
          display: inline-flex;
          align-items: center;
          margin: 0;
          cursor: pointer;
          flex: 0 0 auto;
        }
        .ora-rep-pick {
          width: 1.15rem;
          height: 1.15rem;
          accent-color: #1e3a5f;
          cursor: pointer;
        }
        .ora-rep-cust-hint { font-size: .82rem; }
        .ora-summary-block:not(.is-collapsed) .ora-rep-cust-hint { display: none; }
        .ora-summary-block.is-collapsed .ora-rep-body { display: none; }
        .ora-summary-block.is-collapsed .ora-cust-head { border-bottom: 1px solid #94a3b8; border-radius: 0 0 4px 4px; }
        .ora-cust-head .ora-rep { font-weight: 800; color: #0f172a; }
        .ora-cust-head .ora-who { font-weight: 800; font-size: 1.02rem; margin-top: .25rem; }
        .ora-cat-head { cursor: pointer; }
        .ora-cat-head td { background: #e8eef8; font-weight: 800; }
        .ora-arrow { display: inline-block; width: 1.1rem; }
        .ora-arrow::before { content: "◂"; }
        .ora-cat-head[data-open="1"] .ora-arrow::before { content: "▾"; }
        .ora-cust-final td { background: #eef2f7; font-weight: 800; }
        .ora-cust-name {
          display: flex;
          align-items: center;
          gap: .45rem;
          white-space: nowrap;
        }
        .ora-cust-pick-lab {
          display: inline-flex;
          align-items: center;
          margin: 0;
          cursor: pointer;
          flex: 0 0 auto;
        }
        .ora-cust-pick {
          width: 1.05rem;
          height: 1.05rem;
          accent-color: #1e3a5f;
          cursor: pointer;
        }
        .ora-cust-label { min-width: 0; }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd) td {
          background: #fff;
          color: #000;
          border-color: #94a3b8;
        }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(even) td {
          background: #f8fafc;
          color: #000;
        }
        table.ora-summary-pick tbody tr.ora-sum-row .ora-cust-label,
        table.ora-summary-pick tbody tr.ora-sum-row .ora-yval,
        table.ora-summary-pick tbody tr.ora-sum-row td {
          color: #000 !important;
        }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd) .ora-yline {
          background: #eef4fb;
          border-color: #b8c9df;
        }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd) .ora-yline.ora-ydiff {
          background: #e0edff;
          border-color: #93c5fd;
        }
        table.ora-summary-pick tbody tr.ora-sum-row.is-picked td {
          outline: 2px solid #38bdf8;
          outline-offset: -2px;
        }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd).is-picked td,
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(even).is-picked td {
          background: #dbeafe;
          color: #000;
        }
        tr.ora-pick-sum td {
          background: #bfdbfe !important;
          font-weight: 900;
          color: #0f172a !important;
          border-top: 2px solid #2563eb;
          border-bottom: 2px solid #2563eb;
          white-space: nowrap;
        }
        tr.ora-pick-sum td:first-child {
          position: sticky;
          right: 0;
          z-index: 3;
          background: #93c5fd !important;
        }
        .ora-pick-bar-main,
        .ora-pick-foot .ora-pick-bar-main {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: .45rem .7rem;
        }
        .ora-pick-bar-cats,
        .ora-pick-foot-cats {
          display: flex;
          flex-wrap: wrap;
          gap: .35rem;
          margin-top: .4rem;
          width: 100%;
        }
        .ora-pick-cat-pill {
          display: inline-flex;
          align-items: center;
          gap: .35rem;
          padding: .22rem .5rem;
          border-radius: 999px;
          background: #fff;
          border: 1px solid #93c5fd;
          font-size: .75rem;
          font-weight: 800;
          color: #0f172a;
          line-height: 1.2;
        }
        .ora-pick-cat-pill b {
          color: #1d4ed8;
          font-weight: 900;
        }
        .ora-pick-pair {
          display: inline-flex;
          align-items: center;
          gap: .3rem;
          white-space: nowrap;
        }
        .ora-gross-cell,
        .ora-disc-cell,
        .ora-net-cell {
          font-weight: 800;
          white-space: nowrap;
          min-width: 6.5rem;
        }
        th.ora-col-gross,
        th.ora-col-disc,
        th.ora-col-net {
          min-width: 6.5rem;
          background: #d8e0ea !important;
          color: #0f172a !important;
        }
        th.ora-col-disc {
          background: #c5d6ea !important;
        }
        th.ora-col-net {
          background: #1e3a5f !important;
          color: #fff !important;
        }
        td.ora-disc-cell {
          background: #e8eef5;
        }
        td.ora-net-cell {
          background: #dbe7f5;
          font-weight: 800;
        }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd) td.ora-disc-cell {
          background: #e8eef5;
        }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(even) td.ora-disc-cell {
          background: #eef2f7;
        }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd) td.ora-net-cell {
          background: #dbe7f5;
        }
        table.ora-summary-pick tbody tr.ora-sum-row:nth-child(even) td.ora-net-cell {
          background: #d8e0ea;
        }
        table.ora-summary-pick tbody tr.ora-cust-final td.ora-gross-cell,
        table.ora-summary-pick tbody tr.ora-cust-final td.ora-disc-cell {
          background: #eef2f7 !important;
          color: #0f172a !important;
        }
        table.ora-summary-pick tbody tr.ora-cust-final td.ora-disc-cell {
          background: #dbe7f5 !important;
        }
        table.ora-summary-pick tbody tr.ora-cust-final td.ora-net-cell,
        table.ora-summary-pick tbody tr.ora-sum-all td.ora-net-cell {
          background: #c5d6ea !important;
          color: #0f172a !important;
          font-weight: 900 !important;
        }
        .si-report-page.ora-rep-items-chrome table.ora-summary-pick tbody tr.ora-sum-all td.ora-net-cell,
        .si-report-page.ora-rep-items-chrome table.ora-summary-pick tbody tr.ora-cust-final td.ora-net-cell {
          background: #c5d6ea !important;
          color: #0f172a !important;
          font-weight: 900 !important;
        }
        .ora-cat-qty-box {
          margin: .55rem 0 .45rem;
          padding: .45rem .55rem;
          border: 1px solid #64748b;
          border-radius: 4px;
          background: #fff;
        }
        .ora-cat-qty-head {
          display: flex;
          flex-wrap: wrap;
          align-items: baseline;
          gap: .45rem .75rem;
          margin-bottom: .4rem;
          font-size: .84rem;
          color: #1e3a5f;
        }
        .ora-cat-qty-scope {
          font-weight: 800;
          color: #475569;
        }
        .ora-cat-qty-scope.is-picked-scope,
        .ora-cat-qty-box.is-picked-filter .ora-cat-qty-scope {
          color: #0f172a;
          background: #dbe7f5;
          border-radius: 4px;
          padding: .12rem .55rem;
        }
        .ora-cat-qty-box.is-picked-filter {
          border-color: #1a4480;
          box-shadow: none;
        }
        .ora-cat-qty-wrap {
          overflow: auto;
          border-radius: 8px;
          background: #fff;
        }
        .ora-cat-qty-table {
          margin: 0;
          width: max-content;
          min-width: 100%;
        }
        .ora-cat-qty-table th,
        .ora-cat-qty-table td {
          font-size: .8rem;
          padding: .35rem .55rem;
          white-space: nowrap;
        }
        .ora-cat-qty-table thead th.ora-cat-qty-h {
          vertical-align: bottom;
          line-height: 1.25;
        }
        .ora-cat-qty-table .ora-cat-qty-h-name {
          display: block;
          font-weight: 700;
        }
        .ora-cat-qty-table .ora-cat-qty-h-unit {
          display: block;
          margin-top: .2rem;
          font-size: .72em;
          font-weight: 600;
          opacity: .85;
          white-space: nowrap;
        }
        body.co-ora-body .ora-rep-items-chrome .ora-cat-qty-table thead th,
        .ora-rep-items-chrome .ora-cat-qty-table thead th,
        .ora-cat-qty-table thead th {
          background: #1e3a5f !important;
          background-color: #1e3a5f !important;
          background-image: none !important;
          color: #fff !important;
          font-weight: 800;
          position: sticky;
          top: 0;
          z-index: 1;
        }
        .ora-cat-qty-table th.ora-cat-qty-metric,
        .ora-cat-qty-table tbody th {
          position: sticky;
          right: 0;
          z-index: 2;
          background: #e8eef5 !important;
          color: #0f172a !important;
          text-align: right;
          font-weight: 800;
          min-width: 7.5rem;
        }
        .ora-cat-qty-table thead th.ora-cat-qty-metric {
          z-index: 3;
          background: #1e3a5f !important;
          color: #fff !important;
        }
        .ora-cat-qty-table th.ora-cat-qty-total-h,
        .ora-cat-qty-table td.ora-cat-qty-total-c {
          background: #eef2f7 !important;
          color: #0f172a !important;
          font-weight: 900;
        }
        .ora-cat-qty-table thead th.ora-cat-qty-total-h {
          background: #1e3a5f !important;
          color: #fff !important;
        }
        .ora-cat-qty-table th.ora-col-gross,
        .ora-cat-qty-table td.ora-gross-cell {
          background: #e8eef5 !important;
          color: #0f172a !important;
        }
        .ora-cat-qty-table thead th.ora-col-gross {
          background: #1e3a5f !important;
          color: #fff !important;
        }
        .ora-cat-qty-table th.ora-col-disc,
        .ora-cat-qty-table td.ora-disc-cell {
          background: #dbe7f5 !important;
          color: #0f172a !important;
        }
        .ora-cat-qty-table thead th.ora-col-disc {
          background: #1e3a5f !important;
          color: #fff !important;
        }
        .ora-cat-qty-table th.ora-col-net,
        .ora-cat-qty-table td.ora-net-cell {
          background: #d8e0ea !important;
          color: #0f172a !important;
        }
        .ora-cat-qty-table thead th.ora-col-net {
          background: #1e3a5f !important;
          color: #fff !important;
        }
        .ora-cat-qty-table tr.ora-cust-final th,
        .ora-cat-qty-table tr.ora-cust-final td {
          font-weight: 900;
          background: #eef2f7 !important;
          color: #0f172a !important;
        }
        .ora-cat-qty-table tbody tr:nth-child(even) td:not(.ora-disc-cell):not(.ora-net-cell):not(.ora-gross-cell):not(.ora-cat-qty-total-c) {
          background: #f8fafc;
        }
        .ora-cat-qty-table th,
        .ora-cat-qty-table td {
          border-color: #94a3b8 !important;
        }
        .ora-cat-diff-toggle {
          display: inline-flex;
          align-items: center;
          gap: .4rem;
          margin-top: .45rem;
          font-size: .82rem;
          font-weight: 800;
          color: #1e3a5f;
          cursor: pointer;
          user-select: none;
        }
        .ora-cat-diff-toggle input {
          width: 1.05rem;
          height: 1.05rem;
          accent-color: #1e3a5f;
          cursor: pointer;
        }
        table.ora-year-compare:not(.is-show-cat-diff) .ora-cat-diff,
        table.ora-year-compare:not(.is-show-cat-diff) .ora-cat-diff-head {
          display: none !important;
        }
        tr.ora-pick-sum.is-empty { display: none; }
        .ora-pick-bar,
        .ora-pick-foot {
          margin-top: .55rem;
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: .45rem .7rem;
          padding: .45rem .65rem;
          background: #dbeafe;
          border: 1px solid #93c5fd;
          border-radius: .35rem;
          font-weight: 700;
          color: #1e3a5f;
        }
        .ora-pick-bar.is-empty,
        .ora-pick-foot.is-empty { display: none !important; }
        .ora-pick-foot {
          margin: 0 1rem .85rem;
          border-radius: 0 0 .35rem .35rem;
          border-top: 0;
        }
        .ora-pick-bar .ora-pick-amt,
        .ora-pick-foot .ora-pick-amt { font-size: 1.05rem; letter-spacing: .01em; }
        .ora-pick-bar .ora-pick-clear { min-height: 2rem; padding: .2rem .65rem; }
        .ora-ystack {
          display: inline-flex;
          flex-wrap: nowrap;
          align-items: center;
          gap: .18rem;
          min-width: 0;
          max-width: 100%;
        }
        .ora-cat-title {
          display: block;
          font-weight: 800;
          line-height: 1.2;
        }
        .ora-cat-sub{display:block;font-size:10px;font-weight:600;opacity:.75}
        .ora-cat-bonus-col .ora-cat-title{font-size:12px}
        td.ora-cat-bonus-cell{opacity:.95}
        th.ora-cat-amt-col,td.ora-cat-amt-cell{min-width:5.5rem}
        th.ora-cat-amt-col{background:#eef2ff!important}
        .ora-yhint {
          display: block;
          margin-top: .1rem;
          font-size: .62rem;
          font-weight: 800;
          color: #1d4ed8;
          line-height: 1.15;
        }
        .ora-yhead {
          display: flex;
          flex-wrap: nowrap;
          align-items: center;
          justify-content: center;
          gap: .18rem;
          margin-top: .2rem;
        }
        .ora-yhead-y {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 3.4rem;
          padding: .1rem .2rem;
          border-radius: .2rem;
          background: #e8eef8;
          color: #1e3a5f;
          font-size: .68rem;
          font-weight: 800;
          line-height: 1.1;
          white-space: nowrap;
        }
        .ora-yhead-y.ora-yhead-diff {
          background: #dbeafe;
          color: #1d4ed8;
          min-width: 2.8rem;
        }
        .ora-yline {
          display: inline-flex;
          flex-direction: row;
          align-items: center;
          justify-content: center;
          min-width: 3.4rem;
          padding: .12rem .22rem;
          border: 1px solid #dbe3ee;
          border-radius: .22rem;
          background: #f8fafc;
          font-size: .78rem;
          line-height: 1.15;
          white-space: nowrap;
        }
        .ora-yval {
          font-weight: 800;
          color: #0f172a;
          font-size: .8rem;
          font-variant-numeric: tabular-nums;
        }
        .ora-yline.ora-ydiff {
          min-width: 2.8rem;
          padding: .1rem .18rem;
          border-color: #93c5fd;
          background: #eff6ff;
        }
        .ora-yline.ora-ydiff .ora-yval {
          color: #1e3a5f;
          font-weight: 800;
          font-size: .74rem;
        }
        .ora-year-note {
          margin-top: .35rem;
          font-size: .72rem;
          font-weight: 600;
        }
        /* مقارنة سنتين: مقروء + تكبير اختياري بدون قصّ الأرقام */
        .ora-year-tools {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: .55rem .85rem;
          margin-top: .35rem;
        }
        .ora-year-zoom {
          display: inline-flex;
          align-items: center;
          gap: .28rem;
          font-size: .75rem;
          font-weight: 700;
          color: #334155;
        }
        .ora-zoom-btn {
          border: 1px solid #94a3b8;
          background: #fff;
          color: #1e3a5f;
          border-radius: .3rem;
          padding: .12rem .4rem;
          font-size: .72rem;
          font-weight: 800;
          cursor: pointer;
        }
        .ora-zoom-btn.is-active {
          background: #1e3a5f;
          border-color: #1e3a5f;
          color: #fff;
        }
        /* تمرير رأسي+أفقي من منطقة النتائج فقط — لا scrollport داخلي يسرق عجلة الماوس */
        .si-report-page.ora-rep-items-chrome .si-print-area.report-sales-result {
          overflow: auto !important;
          overscroll-behavior: contain;
        }
        .si-report-page.ora-rep-items-chrome .ora-rep-body:has(table.ora-year-compare),
        .si-report-page.ora-rep-items-chrome .ora-portrait-wrap.ora-year-zoom-wrap,
        .si-report-page.ora-rep-items-chrome .si-table-wrap.ora-portrait-wrap.ora-year-zoom-wrap,
        .ora-portrait-wrap.ora-year-zoom-wrap {
          overflow: visible !important;
          max-width: none;
          border: 1px solid #94a3b8;
          border-radius: .35rem;
          background: #fff;
          transform-origin: top right;
        }
        table.ora-year-compare thead th[data-sort="customer"],
        table.ora-year-compare td.ora-cust-name {
          position: sticky;
          right: 0;
          z-index: 5;
          box-shadow: -2px 0 0 #94a3b8;
        }
        table.ora-year-compare td.ora-cust-name {
          background: #eef2f7;
        }
        table.ora-year-compare thead th[data-sort="customer"] {
          z-index: 50 !important;
          top: 0 !important;
          background: #1e3a5f !important;
          color: #fff !important;
        }
        table.ora-year-compare tbody tr:nth-child(even) td.ora-cust-name {
          background: #f8fafc;
        }
        table.ora-year-compare tbody tr.ora-cust-final td.ora-cust-name {
          background: #dbeafe;
        }
        table.ora-year-compare {
          width: max-content;
          min-width: 100%;
          table-layout: auto;
          font-size: .72rem;
          /* separate ضروري لتثبيت الترويسة عند التمرير */
          border-collapse: separate !important;
          border-spacing: 0;
        }
        table.ora-year-compare th.ora-vhead {
          font-size: .7rem;
          padding: .22rem .18rem !important;
          line-height: 1.2;
          white-space: nowrap;
        }
        table.ora-year-compare thead th,
        table.ora-year-compare tr.ora-ygroup-row th,
        table.ora-year-compare tr.ora-ysub-row th,
        table.ora-year-compare tr.ora-ygroup-row th.ora-year-group,
        table.ora-year-compare tr.ora-ysub-row th.ora-year-col,
        table.ora-year-compare tr.ora-ysub-row th.ora-year-col[data-ora-year="diff"],
        table.ora-year-compare tr.ora-ysub-row th.ora-ydiff-head,
        table.ora-year-compare thead th.ora-col-gross,
        table.ora-year-compare thead th.ora-col-disc,
        table.ora-year-compare thead th.ora-col-net,
        table.ora-year-compare thead th[data-sort="customer"] {
          background: #1e3a5f !important;
          background-color: #1e3a5f !important;
          color: #fff !important;
          border-color: #334155 !important;
        }
        table.ora-year-compare tr.ora-ygroup-row th.ora-year-group {
          text-align: center;
          border-bottom: 1px solid #475569;
          border-inline-start: 2px solid #64748b;
          white-space: nowrap;
        }
        table.ora-year-compare tr.ora-ygroup-row th.ora-year-group .ora-cat-title {
          font-size: .72rem;
          font-weight: 800;
          color: #fff !important;
        }
        table.ora-year-compare tr.ora-ysub-row th.ora-year-col {
          font-size: .68rem;
          font-weight: 800;
          min-width: 3.6rem !important;
          width: 3.8rem;
          box-sizing: border-box;
          border-inline-start: 1px solid #475569;
        }
        table.ora-year-compare tr.ora-ysub-row th.ora-year-col[data-ora-year="diff"],
        table.ora-year-compare tr.ora-ysub-row th.ora-ydiff-head {
          min-width: 3.2rem !important;
          width: 3.4rem;
        }
        /* ترويسة sticky أصلية — محاذاة أعمدة مضمونة (بدون استنساخ جدول) */
        table.ora-year-compare thead tr.ora-ygroup-row th {
          position: sticky !important;
          top: 0 !important;
          z-index: 42 !important;
          background: #1e3a5f !important;
          color: #fff !important;
        }
        table.ora-year-compare thead tr.ora-ysub-row th {
          position: sticky !important;
          top: var(--ora-ygroup-h, 1.55rem) !important;
          z-index: 41 !important;
          background: #1e3a5f !important;
          color: #fff !important;
        }
        .ora-float-thead {
          display: none !important;
          position: absolute;
          top: 0;
          left: 0;
          z-index: 300;
          overflow: hidden;
          background: #1e3a5f;
          box-shadow: 0 3px 10px rgba(15, 23, 42, 0.35);
          pointer-events: none;
        }
        .ora-float-thead-inner {
          width: max-content;
          min-width: 100%;
          will-change: transform;
        }
        /* نفس نموذج الحدود/العرض كجدول المصدر حتى لا تنزاح خطوط الأعمدة */
        body.co-ora-body .ora-float-thead-table.si-table,
        .ora-float-thead-table.si-table,
        .ora-float-thead-table {
          border-collapse: separate !important;
          border-spacing: 0 !important;
          table-layout: fixed !important;
          background: #1e3a5f !important;
          color: #fff !important;
          margin: 0;
        }
        body.co-ora-body .ora-float-thead-table.si-table thead th,
        .ora-float-thead-table thead th {
          background: #1e3a5f !important;
          background-color: #1e3a5f !important;
          color: #fff !important;
          position: static !important;
          top: auto !important;
          left: auto !important;
          right: auto !important;
          box-shadow: none !important;
          box-sizing: border-box !important;
          overflow: hidden;
        }
        /* صفّا الترويسة — التثبيت sticky أعلاه؛ لا تخفض z-index هنا */
        table.ora-year-compare thead tr.ora-ysub-row th {
          box-shadow: none;
        }
        table.ora-year-compare thead tr.ora-ygroup-row th[data-sort="customer"],
        table.ora-year-compare thead th.ora-cust-h-group {
          z-index: 52 !important;
          top: 0 !important;
        }
        table.ora-year-compare thead th.ora-cust-h-sub {
          z-index: 51 !important;
          top: var(--ora-ygroup-h, 1.55rem) !important;
          padding: 0 !important;
          height: auto;
          min-height: 0;
          line-height: 0;
          font-size: 0 !important;
          border-bottom: none !important;
        }
        table.ora-year-compare td.ora-year-col {
          min-width: 3.6rem !important;
          width: 3.8rem;
          box-sizing: border-box;
          text-align: center;
          border-inline-start: 1px solid #e2e8f0;
        }
        table.ora-year-compare td.ora-year-col[data-ora-year="diff"],
        table.ora-year-compare td.ora-ydiff-col {
          min-width: 3.2rem !important;
          width: 3.4rem;
          background: #eff6ff;
        }
        /* عند التصغير: أوقف تثبيت الصافي أفقياً فقط — أبقِ الترويسة ثابتة رأسياً */
        .ora-portrait-wrap[data-ora-zoom-applied]:not([data-ora-zoom-applied="1"]) table.ora-year-compare tbody td.ora-net-cell {
          position: static !important;
          left: auto !important;
          box-shadow: none !important;
        }
        .ora-portrait-wrap[data-ora-zoom-applied]:not([data-ora-zoom-applied="1"]) table.ora-year-compare thead th.ora-col-net,
        .ora-portrait-wrap[data-ora-zoom-applied]:not([data-ora-zoom-applied="1"]) table.ora-year-compare tr.ora-ygroup-row th.ora-col-net {
          left: auto !important;
        }
        table.ora-year-compare thead th.ora-col-net,
        table.ora-year-compare tbody td.ora-net-cell {
          position: sticky;
          z-index: 4;
          box-shadow: 2px 0 0 #64748b;
        }
        table.ora-year-compare tbody td.ora-net-cell {
          background: #dbeafe !important;
        }
        table.ora-year-compare thead th.ora-col-net {
          z-index: 46 !important;
          background: #1e3a5f !important;
          color: #fff !important;
        }
        table.ora-year-compare tr.ora-ysub-row th.ora-col-net:nth-last-child(1),
        table.ora-year-compare tbody td.ora-net-cell:nth-last-child(1) {
          left: 0;
        }
        table.ora-year-compare tr.ora-ysub-row th.ora-col-net:nth-last-child(2),
        table.ora-year-compare tbody td.ora-net-cell:nth-last-child(2) {
          left: 3.4rem;
        }
        table.ora-year-compare tr.ora-ysub-row th.ora-col-net:nth-last-child(3),
        table.ora-year-compare tbody td.ora-net-cell:nth-last-child(3) {
          left: 6.8rem;
        }
        table.ora-year-compare tr.ora-ygroup-row th.ora-col-net.ora-ydiff-group {
          position: sticky;
          left: 0;
          top: 0 !important;
          z-index: 48 !important;
          background: #1e3a5f !important;
          color: #fff !important;
        }
        table.ora-year-compare tr.ora-ygroup-row th.ora-col-net.ora-year-group:not(.ora-ydiff-group) {
          position: sticky;
          left: 3.4rem;
          top: 0 !important;
          z-index: 48 !important;
          background: #1e3a5f !important;
          color: #fff !important;
        }
        table.ora-year-compare td {
          padding: .18rem .14rem !important;
          line-height: 1.2;
        }
        table.ora-year-compare th.ora-cat-col {
          white-space: nowrap;
        }
        /* td بـ display:flex يكسر محاذاة الأعمدة والـ sticky — أبقِها table-cell */
        table.ora-year-compare td.ora-cust-name {
          display: table-cell !important;
          vertical-align: middle;
          min-width: 11rem;
          max-width: 14rem;
          width: 12.5rem;
          font-size: .62rem !important;
          font-weight: 700;
          line-height: 1.25;
          overflow: visible;
          text-overflow: clip;
          white-space: normal !important;
          padding: .2rem .28rem !important;
        }
        table.ora-year-compare td.ora-cust-name .ora-cust-pick-lab {
          display: inline-flex;
          vertical-align: middle;
          margin-inline-end: .35rem;
        }
        table.ora-year-compare td.ora-cust-name .ora-cust-label {
          display: inline;
          font-size: .62rem;
          font-weight: 700;
          line-height: 1.25;
          white-space: normal;
          overflow: visible;
          word-break: break-word;
          vertical-align: middle;
        }
        table.ora-year-compare thead th[data-sort="customer"] {
          min-width: 11rem;
          width: 12.5rem;
        }
        table.ora-year-compare td.si-num,
        table.ora-year-compare.ora-summary-pick td.si-num {
          font-size: .72rem !important;
          font-weight: 700;
          font-variant-numeric: tabular-nums;
          letter-spacing: 0;
          overflow: visible;
          text-overflow: clip;
          white-space: nowrap;
        }
        table.ora-year-compare td.ora-cat-years .ora-ystack,
        table.ora-year-compare td.ora-total-years .ora-ystack {
          justify-content: flex-start;
        }
        .ora-inv-link { color: #1e3a5f; font-weight: 800; text-decoration: underline; }
        .ora-inv-meta { font-weight: 600; color: #475569; }
        .ora-mode-group { display: inline-flex; gap: .25rem; margin: 0 .35rem; }
        tr.ora-ret-row td { color: #9f1239; background: #fff1f2; }
        .ora-rep-total, .ora-grand {
          margin: .35rem 1rem 1rem;
          font-weight: 800;
          padding: .45rem .7rem;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
        }
        .ora-grand { background: #eef2f7; }
        .ora-rep-totals-wrap {
          margin: .45rem 0 .85rem;
          overflow: auto;
          border-radius: 10px;
          border: 1px solid #c5d6ea;
          background: #eef2f7;
        }
        .ora-rep-totals-table {
          width: 100%;
          margin: 0;
          border-collapse: collapse;
          font-size: .86rem;
        }
        .ora-rep-totals-table th,
        .ora-rep-totals-table td {
          padding: .4rem .55rem;
          border: 1px solid #dbe3ee;
          white-space: nowrap;
        }
        .ora-rep-totals-table thead th {
          background: #dbeafe;
          color: #1e3a5f;
          font-weight: 800;
          text-align: center;
        }
        .ora-rep-totals-table tbody th {
          background: #e2e8f0;
          font-weight: 800;
          text-align: right;
        }
        .ora-rep-totals-table td.ora-net-cell {
          background: #dbeafe !important;
          font-weight: 900;
        }
        .ora-rep-totals-table td.ora-disc-cell {
          background: #fde68a !important;
        }
        .ora-rep-totals-table td.ora-gross-cell {
          background: #ecfdf5 !important;
        }
        .ora-grand-final-block {
          margin-top: 1rem;
          border: 2px solid #1e3a5f;
          border-radius: 12px;
          overflow: hidden;
          background: #f8fafc;
        }
        .ora-grand-final-block .ora-cust-head {
          background: #1e3a5f;
          color: #fff;
          padding: .55rem .75rem;
        }
        .ora-grand-final-block.is-pick-grand .ora-cust-head {
          background: #0f5c4c;
        }
        .ora-grand-final-block .ora-rep { color: #fff; font-weight: 900; }
        .ora-grand-final-wrap {
          margin: 0;
          border: none;
          border-radius: 0;
          background: #eef2f7;
        }
        .ora-grand-final-row th,
        .ora-grand-final-row td {
          font-weight: 900 !important;
          font-size: .92rem;
        }
        .ora-grand-year-row th {
          background: #dbeafe !important;
        }
        .ora-grand-year-diff th,
        .ora-grand-year-diff td {
          background: #fef3c7 !important;
          color: #92400e;
        }
        .ora-cat-net-wrap {
          margin: .35rem 0 .85rem;
        }
        .ora-cat-net-table {
          max-width: 28rem;
        }
        @media print {
          @page { size: A4 landscape; margin: 6mm 5mm 8mm 5mm; }
          body:has(.si-report-page.ora-rep-items-chrome) .main.si-main,
          body:has(.si-report-page.ora-rep-items-chrome) .hx-ora-screen,
          body:has(.si-report-page.ora-rep-items-chrome) .hx-ora-screen-body,
          .si-report-page.ora-rep-items-chrome,
          .si-report-page.ora-rep-items-chrome .si-print-area.report-sales-result {
            display: block !important;
            position: static !important;
            top: auto !important;
            left: auto !important;
            right: auto !important;
            bottom: auto !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
          }
          .ora-report-chrome-spacer { display: none !important; height: 0 !important; }
          .ora-report-sticky-chrome {
            position: static !important;
            top: auto !important;
            left: auto !important;
            right: auto !important;
            width: auto !important;
            box-shadow: none !important;
            background: transparent !important;
          }
          .ora-cust-block,
          .ora-summary-block,
          .ora-cat-totals-only,
          .si-table-wrap,
          .ora-portrait-wrap {
            page-break-inside: auto !important;
            break-inside: auto !important;
          }
          .ora-portrait-table thead th,
          .ora-portrait-table th.ora-vhead {
            position: static !important;
            box-shadow: none !important;
            background: #c5d6ea !important;
            color: #000 !important;
          }
          .ora-portrait-table,
          table.ora-year-compare,
          table.ora-summary-pick {
            width: 100% !important;
            font-size: 7.5pt !important;
            table-layout: auto !important;
          }
          table.ora-summary-pick th,
          table.ora-summary-pick td {
            padding: 2px 3px !important;
            color: #000 !important;
            vertical-align: middle !important;
          }
          .ora-ystack {
            display: inline-flex !important;
            flex-wrap: nowrap !important;
            gap: 2px !important;
            white-space: nowrap !important;
          }
          .ora-yline {
            display: inline-flex !important;
            min-width: 0 !important;
            padding: 1px 3px !important;
          }
          .ora-yval { font-size: 7.5pt !important; color: #000 !important; }
          .ora-yhead {
            display: flex !important;
            flex-wrap: nowrap !important;
            gap: 2px !important;
            justify-content: center !important;
          }
          .ora-yhead-y {
            font-size: 6.5pt !important;
            min-width: 0 !important;
            padding: 1px 3px !important;
            color: #000 !important;
          }
          .ora-cat-title { display: block; margin-bottom: 1px; font-size: 7pt; color: #000; }
          td.ora-cust-name {
            max-width: 32mm;
            white-space: normal !important;
            font-size: 7pt !important;
            color: #000 !important;
          }
          td.ora-cat-years,
          td.ora-total-years { white-space: nowrap !important; }
          tr.ora-sum-row:nth-child(odd) td { background: #d9e4f2 !important; color: #000 !important; }
          tr.ora-sum-row:nth-child(even) td { background: #f8fafc !important; color: #000 !important; }
          tr.ora-cust-final td { background: #e7f4ea !important; color: #000 !important; }
          table.ora-year-compare:not(.is-show-cat-diff) .ora-cat-diff,
          table.ora-year-compare:not(.is-show-cat-diff) .ora-cat-diff-head {
            display: none !important;
          }
          tr.ora-item[hidden] { display: table-row !important; }
          .ora-arrow { display: none; }
          .ora-cust-pick-lab,
          .ora-rep-pick-lab,
          .ora-rep-toggle,
          .ora-rep-cust-hint,
          .ora-pick-bar,
          .ora-pick-foot,
          tr.ora-pick-sum,
          .ora-cat-diff-toggle,
          .ora-tools,
          .ora-year-note,
          .ora-report-sticky-note { display: none !important; }
          .ora-summary-block.is-collapsed .ora-rep-body { display: block !important; }
          tr.ora-sum-row.is-picked td { outline: none !important; }
        }
        /* ألوان مجاميع الفئات مثل كشف حركات مادة (ora-imv) */
        [data-ora-standalone="cat-totals"] .ora-cust-head,
        [data-ora-standalone="cat-totals"] .ora-cat-totals-only .ora-cust-head {
          background: linear-gradient(90deg, #dbe7f5 0%, #f8fafc 70%) !important;
          border: 1px solid #94a3b8 !important;
          border-right: 4px solid #1a4480 !important;
          border-radius: 4px !important;
          color: #0f172a !important;
        }
        [data-ora-standalone="cat-totals"] .ora-summary-block.is-collapsed .ora-cust-head {
          border-bottom: 1px solid #94a3b8 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cust-head .ora-rep,
        [data-ora-standalone="cat-totals"] .ora-cust-head .ora-who {
          color: #0f172a !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-box {
          border: 1px solid #64748b !important;
          border-radius: 4px !important;
          background: #fff !important;
          box-shadow: none !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-box.is-picked-filter {
          border-color: #1a4480 !important;
          box-shadow: inset 0 0 0 1px #94a3b8 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-head,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-scope {
          color: #1e3a5f !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-scope.is-picked-scope,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-box.is-picked-filter .ora-cat-qty-scope {
          color: #0f172a !important;
          background: #dbe7f5 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-wrap {
          background: #fff !important;
          border: 1px solid #94a3b8 !important;
          border-radius: 4px !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table th,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table td {
          border-color: #94a3b8 !important;
        }
        .ora-rep-items-chrome .ora-cat-qty-table thead th,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table thead th {
          background: #1e3a5f !important;
          color: #fff !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table th.ora-cat-qty-metric,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table tbody th {
          background: #e8eef5 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table thead th.ora-cat-qty-metric {
          background: #d8e0ea !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table th.ora-cat-qty-total-h,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table td.ora-cat-qty-total-c {
          background: #eef2f7 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table th.ora-col-gross,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table td.ora-gross-cell,
        [data-ora-standalone="cat-totals"] th.ora-col-gross {
          background: #e8eef5 !important;
          color: #0f172a !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table th.ora-col-disc,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table td.ora-disc-cell,
        [data-ora-standalone="cat-totals"] th.ora-col-disc,
        [data-ora-standalone="cat-totals"] td.ora-disc-cell {
          background: #dbe7f5 !important;
          color: #0f172a !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table th.ora-col-net,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table td.ora-net-cell,
        [data-ora-standalone="cat-totals"] th.ora-col-net,
        [data-ora-standalone="cat-totals"] td.ora-net-cell {
          background: #d8e0ea !important;
          color: #0f172a !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table tr.ora-cust-final th,
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table tr.ora-cust-final td,
        [data-ora-standalone="cat-totals"] .ora-cust-final td {
          background: #eef2f7 !important;
          color: #0f172a !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table tbody tr:nth-child(even) td:not(.ora-disc-cell):not(.ora-net-cell):not(.ora-gross-cell):not(.ora-cat-qty-total-c),
        [data-ora-standalone="cat-totals"] .ora-cat-qty-table tbody tr:nth-child(even) th:not(.ora-cat-qty-metric) {
          background: #f8fafc !important;
        }
        [data-ora-standalone="cat-totals"] .si-report-page .ora-portrait-table thead th,
        [data-ora-standalone="cat-totals"] .ora-portrait-table thead th,
        [data-ora-standalone="cat-totals"] .ora-portrait-table th.ora-vhead {
          background: #e8eef5 !important;
          color: #0f172a !important;
          box-shadow: 0 2px 0 #64748b !important;
        }
        [data-ora-standalone="cat-totals"] .ora-portrait-table th.ora-vhead.js-sort-th:hover {
          background: #d5deed !important;
        }
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd) td {
          background: #fff !important;
          border-color: #94a3b8 !important;
        }
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-sum-row:nth-child(even) td {
          background: #f8fafc !important;
        }
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd) td.ora-disc-cell,
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-sum-row:nth-child(even) td.ora-disc-cell {
          background: #dbe7f5 !important;
        }
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-sum-row:nth-child(odd) td.ora-net-cell,
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-sum-row:nth-child(even) td.ora-net-cell {
          background: #d8e0ea !important;
        }
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-cust-final td.ora-gross-cell,
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-cust-final td.ora-disc-cell,
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-cust-final td.ora-net-cell {
          background: #eef2f7 !important;
          color: #0f172a !important;
        }
        /* كان اللون يبقى أبيض من قاعدة الصافي الداكنة → رقم المجموع يختفي على الخلفية الفاتحة */
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-sum-all td.ora-net-cell,
        [data-ora-standalone="cat-totals"] table.ora-summary-pick tbody tr.ora-cust-final td.ora-net-cell {
          background: #c5d6ea !important;
          color: #0f172a !important;
          font-weight: 900 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-cust-band td,
        [data-ora-standalone="cat-totals"] .ora-cat-sum td,
        [data-ora-standalone="cat-totals"] .ora-cat-head td {
          background: #dbe7f5 !important;
          color: #0f172a !important;
        }
        [data-ora-standalone="cat-totals"] .ora-rep-totals-wrap {
          border: 1px solid #94a3b8 !important;
          background: #fff !important;
          border-radius: 4px !important;
          overflow: hidden;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block {
          border: 1px solid #64748b !important;
          border-radius: 4px !important;
          background: #fff !important;
          overflow: hidden;
          box-shadow: none !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-cust-head {
          background: linear-gradient(90deg, #dbe7f5 0%, #f8fafc 70%) !important;
          border: none !important;
          border-bottom: 1px solid #94a3b8 !important;
          border-right: 4px solid #1a4480 !important;
          color: #0f172a !important;
          padding: 0.45rem 0.7rem !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-cust-head .ora-rep,
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-cust-head .ora-who {
          color: #0f172a !important;
          font-weight: 800 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-lead {
          margin: 0 0 1rem !important;
        }
        /* رأس أعمدة المجاميع مثل جداول المندوب (#1e3a5f أبيض) */
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-rep-totals-table thead th,
        [data-ora-standalone="cat-totals"] .ora-grand-final-table thead th {
          background: #1e3a5f !important;
          color: #fff !important;
          border-color: #334155 !important;
          font-weight: 800 !important;
          text-align: center !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-rep-totals-table tbody th,
        [data-ora-standalone="cat-totals"] .ora-grand-final-table tbody th {
          background: #e8eef5 !important;
          color: #0f172a !important;
          border-color: #94a3b8 !important;
          font-weight: 800 !important;
          text-align: right !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-rep-totals-table td,
        [data-ora-standalone="cat-totals"] .ora-grand-final-table td {
          border-color: #94a3b8 !important;
          background: #fff !important;
          color: #0f172a !important;
          font-weight: 700 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-rep-totals-table td.ora-gross-cell,
        [data-ora-standalone="cat-totals"] .ora-grand-final-table td.ora-gross-cell {
          background: #e8eef5 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-rep-totals-table td.ora-disc-cell,
        [data-ora-standalone="cat-totals"] .ora-grand-final-table td.ora-disc-cell {
          background: #dbe7f5 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block .ora-rep-totals-table td.ora-net-cell,
        [data-ora-standalone="cat-totals"] .ora-grand-final-table td.ora-net-cell {
          background: #c5d6ea !important;
          color: #0f172a !important;
          font-weight: 900 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block tr.ora-grand-final-row th,
        [data-ora-standalone="cat-totals"] .ora-grand-final-block tr.ora-grand-final-row td {
          background: #eef2f7 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block tr.ora-grand-final-row td.ora-gross-cell {
          background: #e8eef5 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block tr.ora-grand-final-row td.ora-disc-cell {
          background: #dbe7f5 !important;
        }
        [data-ora-standalone="cat-totals"] .ora-grand-final-block tr.ora-grand-final-row td.ora-net-cell {
          background: #c5d6ea !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block {
          border: 1px solid #64748b !important;
          border-radius: 4px !important;
          background: #fff !important;
          overflow: hidden;
          box-shadow: none !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-cust-head {
          background: linear-gradient(90deg, #dbe7f5 0%, #f8fafc 70%) !important;
          border: none !important;
          border-bottom: 1px solid #94a3b8 !important;
          border-right: 4px solid #1a4480 !important;
          color: #0f172a !important;
          padding: 0.45rem 0.7rem !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-cust-head .ora-rep,
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-cust-head .ora-who {
          color: #0f172a !important;
          font-weight: 800 !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-lead {
          margin: 0 0 1rem !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-rep-totals-table thead th,
        [data-ora-standalone="all-reps"] .ora-grand-final-table thead th {
          background: #1e3a5f !important;
          color: #fff !important;
          border-color: #334155 !important;
          font-weight: 800 !important;
          text-align: center !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-rep-totals-table tbody th,
        [data-ora-standalone="all-reps"] .ora-grand-final-table tbody th {
          background: #e8eef5 !important;
          color: #0f172a !important;
          border-color: #94a3b8 !important;
          font-weight: 800 !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-rep-totals-table td,
        [data-ora-standalone="all-reps"] .ora-grand-final-table td {
          border-color: #94a3b8 !important;
          background: #fff !important;
          color: #0f172a !important;
          font-weight: 700 !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-rep-totals-table td.ora-gross-cell,
        [data-ora-standalone="all-reps"] .ora-grand-final-table td.ora-gross-cell {
          background: #e8eef5 !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-rep-totals-table td.ora-disc-cell,
        [data-ora-standalone="all-reps"] .ora-grand-final-table td.ora-disc-cell {
          background: #dbe7f5 !important;
        }
        [data-ora-standalone="all-reps"] .ora-grand-final-block .ora-rep-totals-table td.ora-net-cell,
        [data-ora-standalone="all-reps"] .ora-grand-final-table td.ora-net-cell {
          background: #c5d6ea !important;
          color: #0f172a !important;
          font-weight: 900 !important;
        }
        /* صف المجموع داخل جدول المندوب — نفس لون رأس الجدول */
        [data-ora-standalone="all-reps"] table.ora-summary-pick tbody tr.ora-sum-all td,
        [data-ora-standalone="all-reps"] table.ora-summary-pick tbody tr.ora-sum-all td.ora-gross-cell,
        [data-ora-standalone="all-reps"] table.ora-summary-pick tbody tr.ora-sum-all td.ora-disc-cell,
        [data-ora-standalone="all-reps"] table.ora-summary-pick tbody tr.ora-sum-all td.ora-net-cell,
        [data-ora-standalone="all-reps"] table.ora-summary-pick tbody tr.ora-sum-all td.ora-cat-cell {
          background: #1e3a5f !important;
          background-color: #1e3a5f !important;
          color: #fff !important;
          font-weight: 800 !important;
          border-color: #334155 !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block {
          border: 1px solid #64748b !important;
          border-radius: 4px !important;
          background: #fff !important;
          overflow: hidden;
          box-shadow: none !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-cust-head {
          background: linear-gradient(90deg, #dbe7f5 0%, #f8fafc 70%) !important;
          border: none !important;
          border-bottom: 1px solid #94a3b8 !important;
          border-right: 4px solid #1a4480 !important;
          color: #0f172a !important;
          padding: 0.45rem 0.7rem !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-cust-head .ora-rep,
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-cust-head .ora-who {
          color: #0f172a !important;
          font-weight: 800 !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-lead {
          margin: 0 0 1rem !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-rep-totals-table thead th,
        [data-ora-standalone="invoices"] .ora-grand-final-table thead th {
          background: #1e3a5f !important;
          color: #fff !important;
          border-color: #334155 !important;
          font-weight: 800 !important;
          text-align: center !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-rep-totals-table tbody th,
        [data-ora-standalone="invoices"] .ora-grand-final-table tbody th {
          background: #e8eef5 !important;
          color: #0f172a !important;
          border-color: #94a3b8 !important;
          font-weight: 800 !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-rep-totals-table td,
        [data-ora-standalone="invoices"] .ora-grand-final-table td {
          border-color: #94a3b8 !important;
          background: #fff !important;
          color: #0f172a !important;
          font-weight: 700 !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-rep-totals-table td.ora-gross-cell,
        [data-ora-standalone="invoices"] .ora-grand-final-table td.ora-gross-cell {
          background: #e8eef5 !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-rep-totals-table td.ora-disc-cell,
        [data-ora-standalone="invoices"] .ora-grand-final-table td.ora-disc-cell {
          background: #dbe7f5 !important;
        }
        [data-ora-standalone="invoices"] .ora-grand-final-block .ora-rep-totals-table td.ora-net-cell,
        [data-ora-standalone="invoices"] .ora-grand-final-table td.ora-net-cell {
          background: #c5d6ea !important;
          color: #0f172a !important;
          font-weight: 900 !important;
        }
        [data-ora-standalone="invoices"] table.ora-detail-table tbody tr.ora-sum-all td,
        [data-ora-standalone="invoices"] table.ora-detail-table tbody tr.ora-sum-all td.ora-gross-cell,
        [data-ora-standalone="invoices"] table.ora-detail-table tbody tr.ora-sum-all td.ora-disc-cell,
        [data-ora-standalone="invoices"] table.ora-detail-table tbody tr.ora-sum-all td.ora-net-cell,
        [data-ora-standalone="invoices"] table.ora-detail-table tbody tr.ora-sum-all td.ora-disc-pct-cell {
          background: #1e3a5f !important;
          background-color: #1e3a5f !important;
          color: #fff !important;
          font-weight: 800 !important;
          border-color: #334155 !important;
        }
        [data-ora-standalone="cat-totals"].has-scroll-fab .si-print-area.report-sales-result,
        [data-ora-standalone="all-reps"].has-scroll-fab .si-print-area.report-sales-result,
        [data-ora-standalone="invoices"].has-scroll-fab .si-print-area.report-sales-result {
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
        .hx-scroll-fab-btn--top { top: calc(var(--ora-imv-fab-top, 10px)); }
        .hx-scroll-fab-btn--bottom { bottom: 16px; }
        .hx-scroll-fab-btn:hover { background: #16386b; }
        .hx-scroll-fab-btn:disabled {
          opacity: 0.28;
          cursor: default;
          background: #64748b;
        }
        @media print {
          .hx-scroll-fab-btn { display: none !important; }
          [data-ora-standalone="cat-totals"].has-scroll-fab .si-print-area.report-sales-result,
          [data-ora-standalone="all-reps"].has-scroll-fab .si-print-area.report-sales-result,
          [data-ora-standalone="invoices"].has-scroll-fab .si-print-area.report-sales-result {
            padding-left: 0 !important;
          }
        }
        /* عنوان شريط المجاميع بنفس أسلوب عنوان المندوب */
        [data-ora-standalone="cat-totals"] .ora-pick-bar,
        [data-ora-standalone="cat-totals"] .ora-pick-foot {
          background: #dbe7f5 !important;
          border-color: #94a3b8 !important;
          color: #0f172a !important;
        }
        @media print {
          [data-ora-standalone="cat-totals"] .ora-cat-qty-table thead th,
          [data-ora-standalone="cat-totals"] .ora-portrait-table thead th {
            background: #e8eef5 !important;
            color: #000 !important;
          }
          [data-ora-standalone="cat-totals"] tr.ora-sum-row:nth-child(odd) td { background: #fff !important; }
          [data-ora-standalone="cat-totals"] tr.ora-sum-row:nth-child(even) td { background: #f8fafc !important; }
          [data-ora-standalone="cat-totals"] tr.ora-cust-final td,
          [data-ora-standalone="cat-totals"] .ora-cat-qty-table tr.ora-cust-final td,
          [data-ora-standalone="cat-totals"] .ora-cat-qty-table tr.ora-cust-final th {
            background: #eef2f7 !important;
          }
          [data-ora-standalone="cat-totals"] .ora-cust-head {
            background: #dbe7f5 !important;
            color: #000 !important;
          }
        }
      </style>
      <div class="si-print-area report-sales-result">${tableBlock}</div>
      <script>
      (function unlockOraCatPageScroll() {
        var page = document.querySelector('.si-report-page.ora-cat-page-scroll');
        if (!page) return;
        document.documentElement.style.removeProperty('overflow');
        document.body.style.removeProperty('overflow');
        var main = document.querySelector('main.si-main, main.app-embed-main, main.main');
        if (main) {
          main.style.removeProperty('overflow');
          main.style.removeProperty('overflow-x');
          main.style.removeProperty('overflow-y');
          main.style.setProperty('overflow-y', 'auto', 'important');
          main.style.setProperty('overflow-x', 'clip', 'important');
          main.style.setProperty('height', 'auto', 'important');
          main.style.setProperty('max-height', 'none', 'important');
        }
        var result = page.querySelector('.si-print-area.report-sales-result');
        if (result) {
          result.style.removeProperty('height');
          result.style.removeProperty('max-height');
          result.style.removeProperty('overflow');
          result.style.removeProperty('overflow-x');
          result.style.removeProperty('overflow-y');
          result.style.setProperty('height', 'auto', 'important');
          result.style.setProperty('max-height', 'none', 'important');
          result.style.setProperty('overflow', 'visible', 'important');
        }
      })();
      (function pinOraReportChrome() {
        var page = document.querySelector('.si-report-page.ora-rep-items-chrome');
        if (!page) return;
        // مجاميع الفئات: تمرير الصفحة كاملة مثل كشف حركات مادة — لا تثبّت الفلاتر
        if (page.classList.contains('ora-cat-page-scroll') || page.getAttribute('data-ora-standalone') === 'cat-totals') return;
        var chrome = page.querySelector('.ora-report-sticky-chrome');
        var result = page.querySelector('.si-print-area.report-sales-result');
        if (!chrome || !result) return;
        var title = document.querySelector('.hx-ora-screen-title');
        var main = document.querySelector('main.si-main, main.app-embed-main, main.main');
        var spacer = document.createElement('div');
        spacer.className = 'ora-report-chrome-spacer no-print';
        spacer.setAttribute('aria-hidden', 'true');
        if (!chrome.nextElementSibling || !chrome.nextElementSibling.classList.contains('ora-report-chrome-spacer')) {
          chrome.parentNode.insertBefore(spacer, chrome.nextSibling);
        } else {
          spacer = chrome.nextElementSibling;
        }
        function pin() {
          if (window.matchMedia && window.matchMedia('print').matches) return;
          spacer.style.height = '0';
          spacer.style.display = 'none';
          chrome.style.position = '';
          chrome.style.top = '';
          chrome.style.left = '';
          chrome.style.right = '';
          chrome.style.width = '';
          chrome.style.zIndex = '';
          chrome.style.margin = '0';
          // امنع تمرير الصفحة/main — الجدول العريض كان يسرق العجلة أفقياً ويمنع النزول
          document.documentElement.style.setProperty('overflow', 'hidden', 'important');
          document.body.style.setProperty('overflow', 'hidden', 'important');
          if (main) {
            main.style.setProperty('overflow', 'hidden', 'important');
            main.style.setProperty('overflow-y', 'hidden', 'important');
            main.style.setProperty('overflow-x', 'hidden', 'important');
          }
          // ثبّت ارتفاع منطقة النتائج لتكون هي scrollport الرأسي+الأفقي
          result.style.position = 'relative';
          result.style.flex = '1 1 auto';
          result.style.minHeight = '0';
          var top = Math.ceil(result.getBoundingClientRect().top);
          var avail = Math.max(160, window.innerHeight - top - 4);
          result.style.setProperty('height', avail + 'px', 'important');
          result.style.setProperty('max-height', avail + 'px', 'important');
          result.style.setProperty('overflow', 'auto', 'important');
          result.style.setProperty('overflow-x', 'auto', 'important');
          result.style.setProperty('overflow-y', 'auto', 'important');
          result.style.zIndex = '1';
          result.style.background = '#fff';
          result.style.webkitOverflowScrolling = 'touch';
          page.style.setProperty('--ora-report-sticky-h', '0px');
        }
        function unpinForPrint() {
          chrome.style.position = '';
          chrome.style.top = '';
          chrome.style.left = '';
          chrome.style.right = '';
          chrome.style.width = '';
          chrome.style.zIndex = '';
          result.style.position = '';
          result.style.top = '';
          result.style.left = '';
          result.style.right = '';
          result.style.bottom = '';
          result.style.height = '';
          result.style.maxHeight = '';
          result.style.overflow = '';
          spacer.style.height = '0';
          document.documentElement.style.removeProperty('overflow');
          document.body.style.removeProperty('overflow');
          if (main) {
            main.style.removeProperty('overflow');
            main.style.removeProperty('overflow-y');
            main.style.removeProperty('overflow-x');
          }
        }
        pin();
        requestAnimationFrame(pin);
        setTimeout(pin, 50);
        setTimeout(pin, 300);
        window.addEventListener('resize', pin);
        window.addEventListener('orientationchange', pin);
        if (typeof ResizeObserver !== 'undefined') {
          var ro = new ResizeObserver(pin);
          ro.observe(chrome);
          if (title) ro.observe(title);
          if (main) ro.observe(main);
        }
        window.addEventListener('beforeprint', unpinForPrint);
        window.addEventListener('afterprint', pin);
      })();
      (function bindOraCatPageWheel() {
        var page = document.querySelector('.si-report-page.ora-cat-page-scroll');
        if (!page) return;
        function pageScrollRoot() {
          var nodes = [
            document.querySelector('.app-embed-main'),
            document.querySelector('main.si-main'),
            document.querySelector('main.main'),
            document.scrollingElement || document.documentElement
          ];
          var best = null;
          var bestOverflow = 0;
          for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            if (!el) continue;
            var overflow = (el.scrollHeight || 0) - (el.clientHeight || 0);
            if (overflow > bestOverflow) {
              bestOverflow = overflow;
              best = el;
            }
          }
          return best || document.scrollingElement || document.documentElement || document.body;
        }
        function onWheel(ev) {
          if (ev.ctrlKey) return;
          var t = ev.target;
          if (!t || !t.closest) return;
          if (!t.closest('.si-report-page.ora-cat-page-scroll')) return;
          if (t.closest('.ora-multi-panel, .ora-multi-list')) return;
          var dy = Number(ev.deltaY) || 0;
          var dx = Number(ev.deltaX) || 0;
          if (ev.shiftKey && dy && !dx) { dx = dy; dy = 0; }
          if (ev.deltaMode === 1) { dy *= 16; dx *= 16; }
          if (ev.deltaMode === 2) {
            var root0 = pageScrollRoot();
            dy *= (root0 && root0.clientHeight) || window.innerHeight || 400;
            dx *= (root0 && root0.clientWidth) || window.innerWidth || 400;
          }
          if (!dy && !dx) return;
          var moved = false;
          if (dx) {
            var hx = t.closest('.si-table-wrap, .ora-cat-qty-wrap, .ora-portrait-wrap');
            if (hx) {
              var prevLeft = hx.scrollLeft;
              hx.scrollLeft = prevLeft + dx;
              if (hx.scrollLeft !== prevLeft) moved = true;
            }
          }
          if (dy) {
            var root = pageScrollRoot();
            var prevTop = root.scrollTop || 0;
            root.scrollTop = prevTop + dy;
            if ((root.scrollTop || 0) !== prevTop) {
              moved = true;
            } else {
              var before = window.pageYOffset || document.documentElement.scrollTop || 0;
              window.scrollBy(0, dy);
              var after = window.pageYOffset || document.documentElement.scrollTop || 0;
              if (after !== before) moved = true;
            }
          }
          if (moved) {
            ev.preventDefault();
            ev.stopPropagation();
          }
        }
        window.addEventListener('wheel', onWheel, { passive: false, capture: true });
      })();
      (function bindOraResultWheel() {
        var page = document.querySelector('.si-report-page.ora-rep-items-chrome');
        if (page && (page.classList.contains('ora-cat-page-scroll') || page.getAttribute('data-ora-standalone') === 'cat-totals')) return;
        var result = document.querySelector('.si-print-area.report-sales-result');
        if (!result) return;
        function onWheel(ev) {
          if (ev.ctrlKey) return;
          var t = ev.target;
          if (!t || !t.closest) return;
          // أي مكان في صفحة التقرير ما عدا القوائم المنسدلة
          if (!t.closest('.si-report-page.ora-rep-items-chrome')) return;
          if (t.closest('.ora-multi-panel, .ora-multi-list')) return;
          var dy = Number(ev.deltaY) || 0;
          var dx = Number(ev.deltaX) || 0;
          if (ev.shiftKey && dy && !dx) { dx = dy; dy = 0; }
          // بعض الفأرات ترسل deltaMode بأسطر
          if (ev.deltaMode === 1) { dy *= 16; dx *= 16; }
          if (ev.deltaMode === 2) { dy *= result.clientHeight; dx *= result.clientWidth; }
          if (!dy && !dx) return;
          var prevTop = result.scrollTop;
          var prevLeft = result.scrollLeft;
          result.scrollTop = prevTop + dy;
          result.scrollLeft = prevLeft + dx;
          if (result.scrollTop !== prevTop || result.scrollLeft !== prevLeft) {
            ev.preventDefault();
            ev.stopPropagation();
          }
        }
        // على النافذة بالالتقاط حتى يعمل فوق الجدول العريض/zoom
        window.addEventListener('wheel', onWheel, { passive: false, capture: true });
        result.addEventListener('wheel', onWheel, { passive: false, capture: true });
      })();
      (function bindOraFloatThead() {
        /* أُوقف: الاستنساخ يزيح خطوط الأعمدة؛ التثبيت عبر sticky على th الأصلية */
        return;
        var page = document.querySelector('.si-report-page.ora-rep-items-chrome');
        if (page && page.getAttribute('data-ora-standalone') === 'cat-totals') return;
        var result = document.querySelector('.si-print-area.report-sales-result');
        if (!result) return;
        var bar = document.createElement('div');
        bar.className = 'ora-float-thead no-print';
        bar.setAttribute('aria-hidden', 'true');
        bar.innerHTML = '<div class="ora-float-thead-inner"><table class="ora-float-thead-table si-table"></table></div>';
        result.insertBefore(bar, result.firstChild);
        var inner = bar.querySelector('.ora-float-thead-inner');
        var ftable = bar.querySelector('.ora-float-thead-table');
        var activeSrc = null;
        var raf = 0;

        function paintCloneTh(th) {
          th.style.position = 'static';
          th.style.top = '';
          th.style.left = '';
          th.style.right = '';
          th.style.zIndex = '';
          th.style.background = '#1e3a5f';
          th.style.backgroundColor = '#1e3a5f';
          th.style.color = '#fff';
          th.style.borderColor = '#334155';
        }

        function findMeasureRow(table) {
          var body = table.tBodies && table.tBodies[0];
          var fallback = null;
          if (body) {
            for (var r = 0; r < body.rows.length; r += 1) {
              var tr = body.rows[r];
              if (!tr || !tr.cells || !tr.cells.length) continue;
              if (tr.classList.contains('ora-pick-sum')) continue;
              if (tr.classList.contains('ora-sum-row')) return tr;
              if (!fallback) fallback = tr;
            }
          }
          if (fallback) return fallback;
          var head = table.tHead;
          if (head && head.rows.length) return head.rows[head.rows.length - 1];
          return null;
        }

        /** عرض عمود فعلي (left→left) حتى لا يتضاعف حدّ border-collapse */
        function measureLeafWidths(table) {
          var row = findMeasureRow(table);
          if (!row || !row.cells.length) return [];
          var cells = row.cells;
          var tableRight = table.getBoundingClientRect().right;
          var out = [];
          var j;
          for (j = 0; j < cells.length; j += 1) {
            var left = cells[j].getBoundingClientRect().left;
            var right = j + 1 < cells.length
              ? cells[j + 1].getBoundingClientRect().left
              : tableRight;
            var w = right - left;
            if (!(w > 0)) w = cells[j].getBoundingClientRect().width || cells[j].offsetWidth || 40;
            out.push(w);
          }
          return out;
        }

        function syncWidths(src) {
          var srcHead = src.querySelector('thead');
          var destHead = ftable.querySelector('thead');
          if (!srcHead || !destHead) return;
          var leaf = measureLeafWidths(src);
          if (!leaf.length) return;
          var srcRows = srcHead.rows;
          var destRows = destHead.rows;
          var i;
          var j;
          var k;
          for (i = 0; i < srcRows.length && i < destRows.length; i += 1) {
            var sCells = srcRows[i].cells;
            var dCells = destRows[i].cells;
            var col = 0;
            for (j = 0; j < sCells.length && j < dCells.length; j += 1) {
              var span = Math.max(1, sCells[j].colSpan || 1);
              var w = 0;
              for (k = 0; k < span && col + k < leaf.length; k += 1) w += leaf[col + k];
              col += span;
              if (!(w > 0)) {
                w = sCells[j].getBoundingClientRect().width || sCells[j].offsetWidth || 40;
              }
              dCells[j].style.boxSizing = 'border-box';
              dCells[j].style.width = w + 'px';
              dCells[j].style.minWidth = w + 'px';
              dCells[j].style.maxWidth = w + 'px';
              try {
                var cs = window.getComputedStyle(sCells[j]);
                dCells[j].style.paddingTop = cs.paddingTop;
                dCells[j].style.paddingRight = cs.paddingRight;
                dCells[j].style.paddingBottom = cs.paddingBottom;
                dCells[j].style.paddingLeft = cs.paddingLeft;
                dCells[j].style.fontSize = cs.fontSize;
                dCells[j].style.borderLeftWidth = cs.borderLeftWidth;
                dCells[j].style.borderRightWidth = cs.borderRightWidth;
                dCells[j].style.borderTopWidth = cs.borderTopWidth;
                dCells[j].style.borderBottomWidth = cs.borderBottomWidth;
                dCells[j].style.borderStyle = cs.borderStyle || 'solid';
              } catch (ePad) {}
              paintCloneTh(dCells[j]);
            }
          }
          var sum = 0;
          for (i = 0; i < leaf.length; i += 1) sum += leaf[i];
          ftable.style.tableLayout = 'fixed';
          ftable.style.borderCollapse = 'separate';
          ftable.style.borderSpacing = '0';
          ftable.style.width = sum + 'px';
          ftable.style.minWidth = sum + 'px';
          ftable.style.maxWidth = sum + 'px';
        }

        function rebuild(src) {
          var thead = src.querySelector('thead');
          if (!thead) return;
          ftable.className = (src.className || '') + ' ora-float-thead-table si-table';
          ftable.innerHTML = '';
          var clone = thead.cloneNode(true);
          clone.querySelectorAll('th').forEach(paintCloneTh);
          ftable.appendChild(clone);
          activeSrc = src;
          syncWidths(src);
        }

        function tablesInResult() {
          return Array.prototype.slice.call(
            result.querySelectorAll(
              'table.ora-year-compare, table.ora-summary-pick, table.ora-portrait-table'
            )
          ).filter(function (t) {
            return t.querySelector('thead') && !t.classList.contains('ora-float-thead-table');
          });
        }

        function update() {
          raf = 0;
          if (window.matchMedia && window.matchMedia('print').matches) {
            bar.style.display = 'none';
            return;
          }
          var resultRect = result.getBoundingClientRect();
          var tables = tablesInResult();
          var chosen = null;
          var best = -1;
          tables.forEach(function (tbl) {
            var host = tbl.closest('.ora-summary-block, .ora-cust-block, .ora-lines-block');
            if (host && host.classList.contains('is-collapsed')) return;
            if (host && host.hidden) return;
            var thead = tbl.querySelector('thead');
            if (!thead) return;
            var tRect = tbl.getBoundingClientRect();
            var hRect = thead.getBoundingClientRect();
            if (tRect.bottom <= resultRect.top + 12) return;
            if (tRect.top >= resultRect.bottom - 8) return;
            // الترويسة الأصلية خرجت للأعلى وما زال جسم الجدول ظاهراً
            if (hRect.bottom > resultRect.top + 4) return;
            var score = tRect.bottom - resultRect.top;
            if (score > best) {
              best = score;
              chosen = tbl;
            }
          });
          if (!chosen) {
            bar.style.display = 'none';
            activeSrc = null;
            return;
          }
          if (chosen !== activeSrc) rebuild(chosen);
          else syncWidths(chosen);

          var srcRect = chosen.getBoundingClientRect();
          var headH = Math.ceil(
            (ftable.querySelector('thead') && ftable.querySelector('thead').getBoundingClientRect().height) ||
              (chosen.querySelector('thead') && chosen.querySelector('thead').getBoundingClientRect().height) ||
              40
          );
          bar.style.display = 'block';
          bar.style.top = result.scrollTop + 'px';
          bar.style.left = '0px';
          bar.style.width = result.clientWidth + 'px';
          bar.style.height = headH + 'px';
          // محاذاة أفقية مع الجدول (RTL/LTR)
          inner.style.transform = 'translateX(' + Math.round(srcRect.left - resultRect.left) + 'px)';
        }

        function schedule() {
          if (raf) return;
          raf = window.requestAnimationFrame(update);
        }

        result.addEventListener('scroll', schedule, { passive: true });
        window.addEventListener('resize', schedule);
        window.addEventListener('orientationchange', schedule);
        document.addEventListener('click', function (ev) {
          if (ev.target && ev.target.closest && ev.target.closest('.ora-rep-toggle, .ora-zoom-btn')) {
            setTimeout(schedule, 30);
            setTimeout(schedule, 200);
          }
        });
        setTimeout(update, 80);
        setTimeout(update, 350);
        setTimeout(update, 900);
        window.__oraFloatTheadUpdate = schedule;
      })();
      </script>
      <script type="application/json" id="report-sales-reps-json">${repsPickerJson}</script>
      <script type="application/json" id="report-sales-customers-json">${customersJson}</script>
      <script type="application/json" id="report-sales-categories-json">${categoriesJson}</script>
      <script type="application/json" id="report-sales-sizes-json">${sizesJson}</script>
      <script type="application/json" id="report-sales-years-json">${yearsJson}</script>
      <script type="application/json" id="report-sales-months-json">${monthsJson}</script>
      <script type="application/json" id="ora-filter-selected">${selectedJson}</script>
      <script>
      function initOraMulti(root, items, selected) {
        if (!root) return null;
        var btn = root.querySelector('[data-ora-multi-btn]');
        var panel = root.querySelector('[data-ora-multi-panel]');
        var q = root.querySelector('[data-ora-multi-q]');
        var list = root.querySelector('[data-ora-multi-list]');
        var name = root.getAttribute('data-ora-name');
        var emptyLabel = root.getAttribute('data-ora-empty') || 'الكل';
        var collapseAll = root.getAttribute('data-ora-collapse-all') === '1';
        var maxSelect = parseInt(root.getAttribute('data-ora-max') || '0', 10) || 0;
        var allItems = Array.isArray(items) ? items.slice() : [];
        var visible = allItems.slice();
        var sel = {};
        (selected || []).forEach(function (id) { sel[String(id)] = true; });
        if (maxSelect > 0) {
          var initIds = Object.keys(sel);
          if (initIds.length > maxSelect) {
            sel = {};
            initIds.slice(-maxSelect).forEach(function (id) { sel[id] = true; });
          }
        }
        function selectedIds() { return Object.keys(sel).filter(function (k) { return sel[k]; }); }
        function allVisibleSelected() {
          if (!visible.length) return false;
          for (var i = 0; i < visible.length; i += 1) {
            if (!sel[String(visible[i].id)]) return false;
          }
          return true;
        }
        function allItemsSelected() {
          if (!allItems.length) return false;
          for (var i = 0; i < allItems.length; i += 1) {
            if (!sel[String(allItems[i].id)]) return false;
          }
          return true;
        }
        function emitIds() {
          var ids = selectedIds();
          // «الكل» فقط عند تحديد كل العناصر الأصلية — وليس مجرد الظاهر بعد تصفية المندوب
          if (collapseAll && allItemsSelected()) return [];
          return ids;
        }
        function labelOf() {
          var ids = selectedIds();
          if (!ids.length || (collapseAll && allItemsSelected())) return emptyLabel;
          if (ids.length === 1) {
            var one = allItems.find(function (it) { return String(it.id) === ids[0]; })
              || visible.find(function (it) { return String(it.id) === ids[0]; });
            return one ? one.label : ids[0];
          }
          if (maxSelect === 2 && ids.length === 2) {
            return ids.slice().sort().join(' و ');
          }
          return ids.length + ' محدد';
        }
        function syncHidden() {
          root.querySelectorAll('input[data-ora-hidden]').forEach(function (n) { n.remove(); });
          emitIds().forEach(function (id) {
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
          } catch (eSync) {}
        }
        function render() {
          var needle = String(q.value || '').trim().toLowerCase();
          list.innerHTML = '';
          visible.forEach(function (it) {
            var text = String(it.label || '');
            var code = String(it.code || '');
            var hay = (text + ' ' + code).toLowerCase();
            if (needle && hay.indexOf(needle) < 0) return;
            var row = document.createElement('div');
            row.className = 'ora-multi-item';
            var cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = !!sel[String(it.id)];
            cb.addEventListener('change', function () {
              if (cb.checked) {
                sel[String(it.id)] = true;
                if (maxSelect > 0) {
                  var ids = selectedIds();
                  if (ids.length > maxSelect) {
                    ids.slice(0, ids.length - maxSelect).forEach(function (id) { delete sel[id]; });
                    render();
                    syncHidden();
                    return;
                  }
                }
              } else delete sel[String(it.id)];
              syncHidden();
            });
            var span = document.createElement('span');
            span.className = 'ora-multi-name';
            span.textContent = text;
            row.appendChild(cb);
            row.appendChild(span);
            if (code) {
              var codeEl = document.createElement('span');
              codeEl.className = 'ora-multi-code';
              codeEl.textContent = code;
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
          var left = rect.left;
          if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
          var top = rect.bottom + 4;
          panel.style.position = 'fixed';
          panel.style.top = Math.round(top) + 'px';
          panel.style.left = Math.round(left) + 'px';
          panel.style.width = Math.round(width) + 'px';
          panel.style.right = 'auto';
          panel.style.zIndex = '100600';
        }
        function setVisible(next) {
          visible = Array.isArray(next) ? next.slice() : [];
          var allowed = {};
          visible.forEach(function (it) { allowed[String(it.id)] = true; });
          // لا تُسقط تحديد العميل عند تصفية قائمة العملاء حسب المندوب
          Object.keys(sel).forEach(function (id) {
            if (allowed[id]) return;
            var keep = null;
            for (var i = 0; i < allItems.length; i += 1) {
              if (String(allItems[i].id) === id) { keep = allItems[i]; break; }
            }
            if (keep) {
              visible.push(keep);
              allowed[id] = true;
            } else {
              delete sel[id];
            }
          });
          syncHidden();
          if (!panel.hidden) render();
        }
        function selectedNow() { return selectedIds(); }
        var allBtn = panel.querySelector('[data-ora-all]');
        var noneBtn = panel.querySelector('[data-ora-none]');
        if (allBtn) {
          if (maxSelect > 0) {
            allBtn.hidden = true;
          } else {
            allBtn.addEventListener('click', function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              sel = {};
              visible.forEach(function (it) { sel[String(it.id)] = true; });
              syncHidden();
              render();
            });
          }
        }
        if (noneBtn) {
          noneBtn.addEventListener('click', function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            sel = {};
            syncHidden();
            render();
          });
        }
        btn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          var open = panel.hidden;
          document.querySelectorAll('[data-ora-multi-panel]').forEach(function (p) { p.hidden = true; });
          panel.hidden = !open;
          if (!panel.hidden) { place(); render(); q.focus(); }
        });
        q.addEventListener('input', render);
        q.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') ev.preventDefault(); });
        document.addEventListener('click', function (ev) {
          if (!root.contains(ev.target) && !panel.contains(ev.target)) panel.hidden = true;
        });
        window.addEventListener('resize', function () { if (!panel.hidden) place(); });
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
          selectedIds: selectedNow,
          setSelectedIds: setSelectedIds,
          syncHidden: syncHidden,
          allItems: function () { return allItems; },
          visibleItems: function () { return visible.slice(); }
        };
        try { root.__oraApi = api; } catch (eApi) {}
        return api;
      }
      document.addEventListener('DOMContentLoaded', function () {
        var selected = { reps: [], customers: [], categories: [], sizes: [], years: [], months: [] };
        var selEl = document.getElementById('ora-filter-selected');
        try { selected = JSON.parse(selEl && selEl.textContent || '{}'); } catch (e3) {}
        var repItems = [];
        var custItems = [];
        var catItems = [];
        var sizeItems = [];
        var yearItems = [];
        var monthItems = [];
        try { repItems = JSON.parse(document.getElementById('report-sales-reps-json').textContent || '[]'); } catch (eR) {}
        try { custItems = JSON.parse(document.getElementById('report-sales-customers-json').textContent || '[]'); } catch (e4) {}
        try { catItems = JSON.parse(document.getElementById('report-sales-categories-json').textContent || '[]'); } catch (e5) {}
        try { sizeItems = JSON.parse(document.getElementById('report-sales-sizes-json').textContent || '[]'); } catch (eSz) {}
        try { yearItems = JSON.parse(document.getElementById('report-sales-years-json').textContent || '[]'); } catch (e6) {}
        try { monthItems = JSON.parse(document.getElementById('report-sales-months-json').textContent || '[]'); } catch (e7) {}
        var repMulti = initOraMulti(document.getElementById('ora-rep-multi'), repItems, selected.reps || []);
        var custMulti = initOraMulti(document.getElementById('ora-cust-multi'), custItems, selected.customers || []);
        var catMulti = initOraMulti(document.getElementById('ora-cat-multi'), catItems, selected.categories || []);
        var sizeMulti = initOraMulti(document.getElementById('ora-size-multi'), sizeItems, selected.sizes || []);
        var yearMulti = initOraMulti(document.getElementById('ora-year-multi'), yearItems, selected.years || []);
        var monthMulti = initOraMulti(document.getElementById('ora-month-multi'), monthItems, selected.months || []);
        window.__oraRepMultis = [repMulti, custMulti, catMulti, sizeMulti, yearMulti, monthMulti].filter(Boolean);
        var catRoot = document.getElementById('ora-cat-multi');
        if (catRoot) {
          catRoot.addEventListener('ora-multi-change', function () {
            applyOraCatScreenFilter();
          });
        }
        setTimeout(applyOraCatScreenFilter, 0);
        document.querySelectorAll('table.ora-year-compare').forEach(function (tbl) {
          var wrap = tbl.closest('.ora-portrait-wrap');
          if (!wrap) return;
          wrap.classList.add('ora-year-zoom-wrap');
          if (!wrap.style.zoom) {
            wrap.style.zoom = '1';
            wrap.style.setProperty('--ora-zoom', '1');
          }
        });
        function parseManNoJs(code) {
          var c = String(code || '').trim();
          if (/^[1-9]\\d*$/.test(c)) return Number(c);
          var m = c.match(/(\\d+)/);
          if (m) {
            var n = Number(m[1]);
            if (n > 0 && n < 100000) return n;
          }
          return 0;
        }
        function filterCustomersByReps() {
          if (!custMulti) return;
          var codes = repMulti && repMulti.selectedIds ? repMulti.selectedIds() : [];
          var want = {};
          codes.forEach(function (c) {
            want[String(c)] = true;
            var man = parseManNoJs(c);
            if (man > 0) want[String(man)] = true;
          });
          var next = !codes.length
            ? custItems
            : custItems.filter(function (it) {
                var rc = Array.isArray(it.rep_codes) ? it.rep_codes : [];
                return rc.some(function (x) {
                  if (want[String(x)]) return true;
                  var man = parseManNoJs(x);
                  return man > 0 && want[String(man)];
                });
              });
          custMulti.setVisible(next);
        }
        var repRoot = document.getElementById('ora-rep-multi');
        if (repRoot) {
          repRoot.addEventListener('change', filterCustomersByReps);
          repRoot.addEventListener('click', function () { setTimeout(filterCustomersByReps, 0); });
        }
        filterCustomersByReps();
      });
      function fmtOraPickAmt(n) {
        var x = Number(n);
        if (!isFinite(x)) x = 0;
        return x.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
      }
      function fmtOraPickQty(n) {
        var x = Number(n);
        if (!isFinite(x)) x = 0;
        if (Math.abs(x - Math.round(x)) < 0.0005) {
          return Math.round(x).toLocaleString('en-US');
        }
        return x.toLocaleString('en-US', { maximumFractionDigits: 3 });
      }
      function getOraSelectedCatAllow() {
        var root = document.getElementById('ora-cat-multi');
        if (!root) return null;
        var ids = [];
        root.querySelectorAll('input[data-ora-hidden][name="category_id"]').forEach(function (inp) {
          var v = String(inp.value || '').trim();
          if (v) ids.push(v);
        });
        if (!ids.length) return null;
        var allow = {};
        var items = [];
        try {
          items = JSON.parse(document.getElementById('report-sales-categories-json').textContent || '[]');
        } catch (eCat) {
          items = [];
        }
        items.forEach(function (it) {
          if (ids.indexOf(String(it.id)) < 0) return;
          var lab = String(it.label || '').trim();
          if (lab) allow[lab.toLowerCase()] = true;
        });
        return allow;
      }
      function fillOneOraCatQtyBox(box, count, catAmts, catQtys, catBonuses, pickGross, pickDisc, pickNet) {
        if (!box) return;
        var cats = String(box.getAttribute('data-ora-all-cats') || '').split('|');
        var usePick = count > 0;
        var qtys = usePick
          ? catQtys
          : String(box.getAttribute('data-ora-all-qtys') || '').split('|');
        var bonuses = usePick
          ? catBonuses
          : String(box.getAttribute('data-ora-all-bonuses') || '').split('|');
        var amts = usePick
          ? catAmts
          : String(box.getAttribute('data-ora-all-amts') || '').split('|');
        var allGross = Number(box.getAttribute('data-ora-all-gross') || 0) || 0;
        var allDisc = Number(box.getAttribute('data-ora-all-disc') || 0) || 0;
        var allNet = Number(box.getAttribute('data-ora-all-net') || 0) || 0;
        var showGross = usePick ? Number(pickGross) || 0 : allGross;
        var showDisc = usePick ? Number(pickDisc) || 0 : allDisc;
        var showNet = usePick ? Number(pickNet) || 0 : allNet;
        var allowCats = getOraSelectedCatAllow();
        var table = box.querySelector('table.ora-cat-qty-table');
        var thead = table && table.querySelector('thead');
        var body = box.querySelector('.ora-cat-qty-body');
        if (!thead || !body) return;
        var active = [];
        var totQ = 0;
        var totB = 0;
        var totA = 0;
        var i;
        for (i = 0; i < cats.length; i += 1) {
          var cat = String(cats[i] || '').trim();
          if (!cat) continue;
          if (allowCats && !allowCats[cat.toLowerCase()]) continue;
          var q = Number(qtys[i] || 0) || 0;
          var b = Number(bonuses[i] || 0) || 0;
          var a = Number(amts[i] || 0) || 0;
          if (!q && !b && !a) continue;
          active.push({ cat: cat, q: q, b: b, a: a });
          totQ += q;
          totB += b;
          totA += a;
        }
        if (allowCats && !usePick) {
          showGross = totA;
          var allCatDiscsRaw = String(box.getAttribute('data-ora-all-cat-discs') || '');
          if (allCatDiscsRaw) {
            var allCatDiscs = allCatDiscsRaw.split('|');
            showDisc = 0;
            for (i = 0; i < cats.length; i += 1) {
              var catLab = String(cats[i] || '').trim();
              if (!catLab) continue;
              if (!allowCats[catLab.toLowerCase()]) continue;
              showDisc += Number(allCatDiscs[i] || 0) || 0;
            }
            showDisc = Math.round(showDisc * 1000) / 1000;
          } else {
            showDisc =
              allGross > 0 ? Math.round(((allDisc * totA) / allGross) * 1000) / 1000 : 0;
          }
          showNet = Math.round((showGross - showDisc) * 1000) / 1000;
        }
        function escTxt(s) {
          return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/"/g, '&quot;');
        }
        var moneyHeads =
          '<th class="ora-cat-qty-h ora-cat-qty-total-h ora-col-gross" title="حسب صف البيان: كراتين أو قطع أو مبلغ"><span class="ora-cat-qty-h-name">الإجمالي</span><span class="ora-cat-qty-h-unit">كراتين / قطع / مبلغ</span></th>' +
          '<th class="ora-cat-qty-h ora-cat-qty-total-h ora-col-disc">الخصم (مبلغ)</th>' +
          '<th class="ora-cat-qty-h ora-cat-qty-total-h ora-col-net">الصافي (مبلغ)</th>';
        var qtyTail =
          '<td class="si-num ora-qty-cartons ora-cat-qty-total-c ora-gross-cell" dir="ltr">' +
          fmtOraPickQty(totQ) +
          '</td><td class="si-num ora-cat-qty-total-c" dir="ltr"></td>' +
          '<td class="si-num ora-cat-qty-total-c" dir="ltr"></td>';
        var bonusTail =
          '<td class="si-num ora-qty-bonus ora-cat-qty-total-c ora-gross-cell" dir="ltr">' +
          (totB ? fmtOraPickQty(totB) : '') +
          '</td><td class="si-num ora-cat-qty-total-c" dir="ltr"></td>' +
          '<td class="si-num ora-cat-qty-total-c" dir="ltr"></td>';
        var amtTail =
          '<td class="si-num ora-qty-amt ora-cat-qty-total-c ora-gross-cell" dir="ltr">' +
          fmtOraPickAmt(showGross) +
          '</td><td class="si-num ora-qty-amt ora-cat-qty-total-c ora-disc-cell" dir="ltr">' +
          fmtOraPickAmt(showDisc) +
          '</td><td class="si-num ora-qty-amt ora-cat-qty-total-c ora-net-cell" dir="ltr">' +
          fmtOraPickAmt(showNet) +
          '</td>';
        if (!active.length) {
          thead.innerHTML = '<tr><th class="ora-cat-qty-metric">البيان</th>' + moneyHeads + '</tr>';
          body.innerHTML =
            '<tr><td colspan="4" class="empty">لا كميات</td></tr>';
        } else {
          thead.innerHTML =
            '<tr><th class="ora-cat-qty-metric">البيان</th>' +
            active
              .map(function (it) {
                return '<th class="ora-cat-qty-h" data-ora-qty-cat="' + escTxt(it.cat) + '" title="حسب صف البيان: كراتين أو قطع أو مبلغ"><span class="ora-cat-qty-h-name">' + escTxt(it.cat) + '</span><span class="ora-cat-qty-h-unit">كراتين / قطع / مبلغ</span></th>';
              })
              .join('') +
            moneyHeads +
            '</tr>';
          body.innerHTML =
            '<tr class="ora-cat-qty-row" data-ora-qty-metric="cartons"><th scope="row">كراتين</th>' +
            active
              .map(function (it) {
                return (
                  '<td class="si-num ora-qty-cartons" data-ora-qty-cat="' +
                  escTxt(it.cat) +
                  '" dir="ltr">' +
                  fmtOraPickQty(it.q) +
                  '</td>'
                );
              })
              .join('') +
            qtyTail +
            '</tr>' +
            '<tr class="ora-cat-qty-row" data-ora-qty-metric="bonus"><th scope="row">إضافي (قطع)</th>' +
            active
              .map(function (it) {
                return (
                  '<td class="si-num ora-qty-bonus" data-ora-qty-cat="' +
                  escTxt(it.cat) +
                  '" dir="ltr">' +
                  (it.b ? fmtOraPickQty(it.b) : '') +
                  '</td>'
                );
              })
              .join('') +
            bonusTail +
            '</tr>' +
            '<tr class="ora-cat-qty-row ora-cust-final" data-ora-qty-metric="amt"><th scope="row">المبلغ</th>' +
            active
              .map(function (it) {
                return (
                  '<td class="si-num ora-qty-amt" data-ora-qty-cat="' +
                  escTxt(it.cat) +
                  '" dir="ltr">' +
                  fmtOraPickAmt(it.a) +
                  '</td>'
                );
              })
              .join('') +
            amtTail +
            '</tr>';
        }
        var scope = box.querySelector('.ora-cat-qty-scope');
        if (scope) {
          scope.textContent = usePick
            ? (count === 1 ? 'العميل المحدد فقط' : 'العملاء المحددون (' + count + ')')
            : 'كل العملاء';
          scope.classList.toggle('is-picked-scope', usePick);
        }
        box.classList.toggle('is-picked-filter', usePick);
        var sec = box.closest('.ora-cat-totals-only, .ora-cust-block');
        if (sec && sec.classList.contains('ora-cat-totals-only')) {
          sec.hidden = !!(allowCats && !active.length);
        }
      }
      function oraCompareYearsOf(tr) {
        var tbl = tr && tr.closest('table');
        var raw = tbl ? String(tbl.getAttribute('data-ora-compare-years') || '') : '';
        var years = raw.split(',').map(function (y) { return String(y || '').trim(); }).filter(Boolean);
        if (years.length > 1) return years;
        var fromAttr = String((tr && tr.getAttribute('data-ora-years-gross')) || '').split('|');
        if (fromAttr.length > 1) {
          return fromAttr.map(function (_v, idx) { return 'y' + idx; });
        }
        return [];
      }
      function setOraYearMetricCells(tr, cellClass, values, years) {
        var cells = tr.querySelectorAll('td.' + cellClass);
        if (!cells.length) return;
        if (!(years && years.length > 1 && cells.length > 1)) {
          var only = cells[0];
          if (only && !only.classList.contains('ora-total-years')) {
            var v0 = Number(values[0] || 0) || 0;
            if (cellClass === 'ora-net-cell') only.textContent = values[0] || values[0] === 0 ? fmtOraPickAmt(v0) : '';
            else only.textContent = v0 ? fmtOraPickAmt(v0) : '';
          }
          return;
        }
        years.forEach(function (y, idx) {
          var cell = tr.querySelector('td.' + cellClass + '[data-ora-year="' + y + '"]');
          if (!cell) cell = cells[idx];
          if (!cell || cell.classList.contains('ora-total-years')) return;
          var a = Number(values[idx] || 0) || 0;
          cell.textContent = a ? fmtOraPickAmt(a) : '';
        });
        var diffCell = tr.querySelector('td.' + cellClass + '[data-ora-year="diff"]');
        if (diffCell) {
          var first = Number(values[0] || 0) || 0;
          var last = Number(values[values.length - 1] || 0) || 0;
          var diff = Math.round((last - first) * 1000) / 1000;
          var sign = diff > 0 ? '+' : '';
          diffCell.textContent = !first && !last && !diff ? '' : sign + fmtOraPickAmt(diff);
        }
      }
      function applyOraCatScreenFilter() {
        var allow = getOraSelectedCatAllow();
        document.querySelectorAll('[data-ora-cat-name]').forEach(function (el) {
          var name = String(el.getAttribute('data-ora-cat-name') || '').trim().toLowerCase();
          var hide = !!(allow && !allow[name]);
          el.hidden = hide;
          el.style.display = hide ? 'none' : '';
        });
        document.querySelectorAll('tr.ora-sum-row').forEach(function (tr) {
          if (!tr.hasAttribute('data-ora-disc-base')) {
            tr.setAttribute('data-ora-disc-base', String(tr.getAttribute('data-ora-disc') || 0));
            tr.setAttribute('data-ora-gross-base', String(tr.getAttribute('data-ora-gross') || 0));
            tr.setAttribute('data-ora-total-base', String(tr.getAttribute('data-ora-total') || 0));
            if (tr.getAttribute('data-ora-years-gross') != null) {
              tr.setAttribute('data-ora-years-gross-base', String(tr.getAttribute('data-ora-years-gross') || ''));
              tr.setAttribute('data-ora-years-disc-base', String(tr.getAttribute('data-ora-years-disc') || ''));
              tr.setAttribute('data-ora-years-base', String(tr.getAttribute('data-ora-years') || ''));
            }
          }
          var years = oraCompareYearsOf(tr);
          var yearMode = years.length > 1 && !!(tr.getAttribute('data-ora-years-gross-base') || tr.getAttribute('data-ora-years-gross'));
          var cats = String(tr.getAttribute('data-ora-cats') || '').split('|');
          var catDiscsRaw = String(tr.getAttribute('data-ora-cat-discs') || '');
          var catDiscs = catDiscsRaw ? catDiscsRaw.split('|') : null;
          var baseGross = Number(tr.getAttribute('data-ora-gross-base') || 0) || 0;
          var baseDisc = Number(tr.getAttribute('data-ora-disc-base') || 0) || 0;
          var visGross = 0;
          var visDisc = 0;
          var has = false;
          var yearGrossVis = years.map(function () { return 0; });
          var yearGrossBase = String(tr.getAttribute('data-ora-years-gross-base') || tr.getAttribute('data-ora-years-gross') || '').split('|');
          var yearDiscBase = String(tr.getAttribute('data-ora-years-disc-base') || tr.getAttribute('data-ora-years-disc') || '').split('|');
          var yearNetBase = String(tr.getAttribute('data-ora-years-base') || tr.getAttribute('data-ora-years') || '').split('|');
          var catYears = String(tr.getAttribute('data-ora-cat-years') || '').split('|');
          var i;
          for (i = 0; i < cats.length; i += 1) {
            var amt = Number(cats[i] || 0) || 0;
            var td = tr.querySelector('.ora-cat-cell[data-ora-cat-idx="' + i + '"]');
            var name = td
              ? String(td.getAttribute('data-ora-cat-name') || '')
                  .trim()
                  .toLowerCase()
              : '';
            var catOk = !allow || (name && allow[name]);
            var dPart = catDiscs ? Number(catDiscs[i] || 0) || 0 : 0;
            if (catOk && amt) {
              visGross += amt;
              has = true;
            }
            if (catOk && catDiscs) {
              visDisc += dPart;
              if (dPart) has = true;
            }
            if (yearMode && catOk) {
              var yParts = String(catYears[i] || '').split(',');
              years.forEach(function (_y, yi) {
                yearGrossVis[yi] += Number(yParts[yi] || 0) || 0;
              });
            }
          }
          if (!allow) {
            tr.hidden = false;
            visGross = baseGross;
            if (yearMode) {
              yearGrossVis = years.map(function (_y, yi) {
                return Number(yearGrossBase[yi] || 0) || 0;
              });
            }
          } else {
            tr.hidden = !has;
          }
          var showGross = allow ? visGross : baseGross;
          var showDisc;
          if (!allow) {
            showDisc = baseDisc;
          } else if (catDiscs) {
            showDisc = Math.round(visDisc * 1000) / 1000;
          } else if (baseGross <= 0) {
            showDisc = baseDisc;
          } else {
            showDisc = Math.round(((baseDisc * visGross) / baseGross) * 1000) / 1000;
          }
          var showNet = Math.round((showGross - showDisc) * 1000) / 1000;
          tr.setAttribute('data-ora-gross', String(showGross));
          tr.setAttribute('data-ora-disc', String(showDisc));
          tr.setAttribute('data-ora-total', String(showNet));
          tr.setAttribute('data-sort-gross', String(showGross));
          tr.setAttribute('data-sort-disc', String(showDisc));
          tr.setAttribute('data-sort-total', String(showNet));
          if (yearMode) {
            var yearDiscVis = years.map(function (_y, yi) {
              var bg = Number(yearGrossBase[yi] || 0) || 0;
              var bd = Number(yearDiscBase[yi] || 0) || 0;
              var vg = Number(yearGrossVis[yi] || 0) || 0;
              if (!allow) return bd;
              if (bg <= 0) return bd;
              return Math.round(((bd * vg) / bg) * 1000) / 1000;
            });
            var yearNetVis = years.map(function (_y, yi) {
              if (!allow) return Number(yearNetBase[yi] || 0) || 0;
              return Math.round((Number(yearGrossVis[yi] || 0) - Number(yearDiscVis[yi] || 0)) * 1000) / 1000;
            });
            setOraYearMetricCells(tr, 'ora-gross-cell', yearGrossVis, years);
            setOraYearMetricCells(tr, 'ora-disc-cell', yearDiscVis, years);
            setOraYearMetricCells(tr, 'ora-net-cell', yearNetVis, years);
            tr.setAttribute('data-ora-years-gross', yearGrossVis.join('|'));
            tr.setAttribute('data-ora-years-disc', yearDiscVis.join('|'));
            tr.setAttribute('data-ora-years', yearNetVis.join('|'));
          } else {
            var gCell = tr.querySelector('.ora-gross-cell');
            var dCell = tr.querySelector('.ora-disc-cell');
            var nCell = tr.querySelector('.ora-net-cell');
            if (gCell && !gCell.classList.contains('ora-total-years')) {
              gCell.textContent = showGross ? fmtOraPickAmt(showGross) : '';
            }
            if (dCell && !dCell.classList.contains('ora-total-years')) {
              dCell.textContent = showDisc ? fmtOraPickAmt(showDisc) : '';
            }
            if (nCell && !nCell.classList.contains('ora-total-years')) {
              nCell.textContent = showNet || showNet === 0 ? fmtOraPickAmt(showNet) : '';
            }
          }
        });
        document.querySelectorAll('.ora-summary-block, .ora-lines-block').forEach(function (sec) {
          if (!allow) {
            sec.hidden = false;
          } else {
            var visible = sec.querySelectorAll('tr.ora-sum-row:not([hidden])');
            var anyRow = sec.querySelectorAll('tr.ora-sum-row');
            if (anyRow.length) sec.hidden = visible.length < 1;
            else sec.hidden = false;
          }
          var foot = sec.querySelector('tr.ora-sum-all');
          if (!foot) return;
          var sample = sec.querySelector('tr.ora-sum-row');
          var yearsF = sample ? oraCompareYearsOf(sample) : [];
          var yearModeF = yearsF.length > 1;
          if (yearModeF) {
            var sumGY = yearsF.map(function () { return 0; });
            var sumDY = yearsF.map(function () { return 0; });
            var sumNY = yearsF.map(function () { return 0; });
            sec.querySelectorAll('tr.ora-sum-row:not([hidden])').forEach(function (tr) {
              var gParts = String(tr.getAttribute('data-ora-years-gross') || '').split('|');
              var dParts = String(tr.getAttribute('data-ora-years-disc') || '').split('|');
              var nParts = String(tr.getAttribute('data-ora-years') || '').split('|');
              yearsF.forEach(function (_y, yi) {
                sumGY[yi] += Number(gParts[yi] || 0) || 0;
                sumDY[yi] += Number(dParts[yi] || 0) || 0;
                sumNY[yi] += Number(nParts[yi] || 0) || 0;
              });
            });
            setOraYearMetricCells(foot, 'ora-gross-cell', sumGY, yearsF);
            setOraYearMetricCells(foot, 'ora-disc-cell', sumDY, yearsF);
            setOraYearMetricCells(foot, 'ora-net-cell', sumNY, yearsF);
          } else {
            var sumG = 0;
            var sumD = 0;
            var sumN = 0;
            sec.querySelectorAll('tr.ora-sum-row:not([hidden])').forEach(function (tr) {
              sumG += Number(tr.getAttribute('data-ora-gross') || 0) || 0;
              sumD += Number(tr.getAttribute('data-ora-disc') || 0) || 0;
              sumN += Number(tr.getAttribute('data-ora-total') || 0) || 0;
            });
            var fg = foot.querySelector('.ora-gross-cell');
            var fd = foot.querySelector('.ora-disc-cell');
            var fn = foot.querySelector('.ora-net-cell');
            if (fg && !fg.classList.contains('ora-total-years')) fg.textContent = sumG ? fmtOraPickAmt(sumG) : '';
            if (fd && !fd.classList.contains('ora-total-years')) fd.textContent = sumD ? fmtOraPickAmt(sumD) : '';
            if (fn && !fn.classList.contains('ora-total-years')) fn.textContent = fmtOraPickAmt(sumN);
          }
        });
        document.querySelectorAll('[data-ora-cat-qty]').forEach(function (box) {
          fillOneOraCatQtyBox(box, 0, null, null, null, 0, 0, 0);
        });
        document.querySelectorAll('.ora-cust-block').forEach(function (block) {
          if (typeof refreshOraCustPick === 'function') refreshOraCustPick(block);
        });
      }
      function refreshOraCatQtyBox(block, count, catAmts, catQtys, catBonuses, pickGross, pickDisc, pickNet) {
        if (!block) return;
        var key = String(block.getAttribute('data-ora-rep-key') || '');
        var boxes = key
          ? document.querySelectorAll('[data-ora-cat-qty][data-ora-rep-key="' + key.replace(/"/g, '') + '"]')
          : block.querySelectorAll('[data-ora-cat-qty]');
        boxes.forEach(function (box) {
          fillOneOraCatQtyBox(box, count, catAmts, catQtys, catBonuses, pickGross, pickDisc, pickNet);
        });
      }
      function oraYearStackHtml(years, values, withDiff, catDiff) {
        var lines = (years || []).map(function (y, idx) {
          var a = Number(values[idx] || 0) || 0;
          return '<div class="ora-yline" title="' + y + '"><span class="ora-yval" dir="ltr">' +
            (a ? fmtOraPickAmt(a) : '') + '</span></div>';
        }).join('');
        var diffHtml = '';
        if (withDiff && years && years.length > 1) {
          var first = Number(values[0] || 0) || 0;
          var last = Number(values[years.length - 1] || 0) || 0;
          var diff = last - first;
          var sign = diff > 0 ? '+' : '';
          diffHtml = '<div class="ora-yline ora-ydiff' + (catDiff ? ' ora-cat-diff' : '') +
            '" title="الفرق"><span class="ora-yval" dir="ltr">' +
            sign + fmtOraPickAmt(diff) + '</span></div>';
        }
        return '<div class="ora-ystack">' + lines + diffHtml + '</div>';
      }
      function emptyOraGrandMetrics() {
        return { gross: 0, disc: 0, net: 0, sale: 0, retQty: 0, retAmt: 0, tax: 0, qty: 0, bonus: 0 };
      }
      function addOraGrandMetrics(dst, src) {
        dst.gross += Number(src.gross) || 0;
        dst.disc += Number(src.disc) || 0;
        dst.net += Number(src.net) || 0;
        dst.sale += Number(src.sale) || 0;
        dst.retQty += Number(src.retQty) || 0;
        dst.retAmt += Number(src.retAmt) || 0;
        dst.tax += Number(src.tax) || 0;
        dst.qty += Number(src.qty) || 0;
        dst.bonus += Number(src.bonus) || 0;
        return dst;
      }
      function fmtOraGrandSignedAmt(n) {
        var v = Number(n) || 0;
        return (v > 0 ? '+' : '') + fmtOraPickAmt(v);
      }
      function fmtOraGrandSignedQty(n) {
        var v = Number(n) || 0;
        return (v > 0 ? '+' : '') + fmtOraPickQty(v);
      }
      function oraGrandMetricRowHtml(label, m, opts) {
        opts = opts || {};
        var isDiff = !!opts.diff;
        var netOnly = !!opts.netOnly;
        var rowClass = isDiff
          ? 'ora-cust-final ora-rep-totals-row ora-grand-final-row ora-grand-year-diff'
          : 'ora-cust-final ora-rep-totals-row ora-grand-final-row ora-grand-year-row';
        var a = isDiff ? fmtOraGrandSignedAmt : fmtOraPickAmt;
        var q = isDiff ? fmtOraGrandSignedQty : fmtOraPickQty;
        var html =
          '<tr class="' +
          rowClass +
          '"><th scope="row">' +
          String(label || '') +
          '</th>' +
          '<td class="si-num ora-gross-cell" dir="ltr">' +
          a(m.gross) +
          '</td>' +
          '<td class="si-num ora-disc-cell" dir="ltr">' +
          a(m.disc) +
          '</td>' +
          '<td class="si-num ora-net-cell" dir="ltr">' +
          a(m.net) +
          '</td>';
        if (!netOnly) {
          html +=
            '<td class="si-num" dir="ltr">' +
            a(m.sale) +
            '</td>' +
            '<td class="si-num" dir="ltr">' +
            q(m.retQty) +
            '</td>' +
            '<td class="si-num" dir="ltr">' +
            a(m.retAmt) +
            '</td>' +
            '<td class="si-num" dir="ltr">' +
            a(m.tax) +
            '</td>' +
            '<td class="si-num" dir="ltr">' +
            q(m.qty) +
            '</td>' +
            '<td class="si-num" dir="ltr">' +
            q(m.bonus) +
            '</td>';
        }
        return html + '</tr>';
      }
      function collectOraGrandSelection() {
        var tot = emptyOraGrandMetrics();
        tot.cust = 0;
        tot.reps = 0;
        var years = [];
        var byYear = null;
        document.querySelectorAll('.ora-summary-block').forEach(function (block) {
          var table = block.querySelector('table.ora-summary-pick');
          if (!table) return;
          if (!years.length) {
            years = String(table.getAttribute('data-ora-compare-years') || '')
              .split(',')
              .map(function (y) {
                return String(y || '').trim();
              })
              .filter(Boolean);
            if (years.length > 1) {
              byYear = years.map(function () {
                return emptyOraGrandMetrics();
              });
            }
          }
          var blockHas = false;
          table.querySelectorAll('tr.ora-sum-row').forEach(function (tr) {
            var cb = tr.querySelector('.ora-cust-pick');
            if (!cb || !cb.checked) return;
            blockHas = true;
            tot.cust += 1;
            addOraGrandMetrics(tot, {
              gross: tr.getAttribute('data-ora-gross'),
              disc: tr.getAttribute('data-ora-disc'),
              net: tr.getAttribute('data-ora-total'),
              sale: tr.getAttribute('data-ora-sale'),
              retQty: tr.getAttribute('data-ora-ret-qty'),
              retAmt: tr.getAttribute('data-ora-ret-amt'),
              tax: tr.getAttribute('data-ora-tax'),
              qty: tr.getAttribute('data-ora-qty'),
              bonus: tr.getAttribute('data-ora-bonus'),
            });
            if (byYear) {
              var maps = {
                gross: String(tr.getAttribute('data-ora-years-gross') || '').split('|'),
                disc: String(tr.getAttribute('data-ora-years-disc') || '').split('|'),
                net: String(tr.getAttribute('data-ora-years') || '').split('|'),
                sale: String(tr.getAttribute('data-ora-years-sale') || '').split('|'),
                retAmt: String(tr.getAttribute('data-ora-years-ret-amt') || '').split('|'),
                retQty: String(tr.getAttribute('data-ora-years-ret-qty') || '').split('|'),
                tax: String(tr.getAttribute('data-ora-years-tax') || '').split('|'),
                qty: String(tr.getAttribute('data-ora-years-qty') || '').split('|'),
                bonus: String(tr.getAttribute('data-ora-years-bonus') || '').split('|'),
              };
              years.forEach(function (_y, idx) {
                addOraGrandMetrics(byYear[idx], {
                  gross: maps.gross[idx],
                  disc: maps.disc[idx],
                  net: maps.net[idx],
                  sale: maps.sale[idx],
                  retAmt: maps.retAmt[idx],
                  retQty: maps.retQty[idx],
                  tax: maps.tax[idx],
                  qty: maps.qty[idx],
                  bonus: maps.bonus[idx],
                });
              });
            }
          });
          if (blockHas) tot.reps += 1;
        });
        return { tot: tot, years: years, byYear: byYear };
      }
      function refreshOraGrandFinal() {
        var sections = document.querySelectorAll('[data-ora-grand-final="1"]');
        if (!sections.length) return;
        var sel = collectOraGrandSelection();
        var usePick = sel.tot.cust > 0;
        sections.forEach(function (section) {
          var base = {};
          try {
            base = JSON.parse(section.getAttribute('data-ora-grand-base') || '{}') || {};
          } catch (eBase) {
            base = {};
          }
          var netOnly = section.getAttribute('data-ora-grand-net-only') === '1';
          var head = section.querySelector('[data-ora-grand-head]');
          var body = section.querySelector('[data-ora-grand-body]');
          if (!body) return;
          var years =
            (Array.isArray(base.years) && base.years.length ? base.years.map(String) : null) ||
            sel.years ||
            [];
          var yearMode = years.length > 1;
          var headText;
          if (usePick) {
            headText =
              (yearMode ? 'المجاميع النهائية حسب السنة — المحدّدون' : 'المجاميع النهائية — المحدّدون') +
              ' (' +
              sel.tot.cust +
              ' عميل · ' +
              sel.tot.reps +
              ' مندوب)' +
              (yearMode ? ' · ' + years.join(' و ') : '');
          } else {
            headText = base.headAll || 'المجاميع النهائية';
          }
          if (head) head.textContent = headText;
          section.classList.toggle('is-pick-grand', usePick);
          var html = '';
          if (yearMode) {
            var yearRows = usePick
              ? sel.byYear
              : (base.byYear || []).map(function (row) {
                  return {
                    gross: row.gross,
                    disc: row.disc,
                    net: row.net,
                    sale: row.sale,
                    retQty: row.retQty,
                    retAmt: row.retAmt,
                    tax: row.tax,
                    qty: row.qty,
                    bonus: row.bonus,
                  };
                });
            years.forEach(function (y, idx) {
              var m = yearRows[idx] || emptyOraGrandMetrics();
              html += oraGrandMetricRowHtml('سنة ' + y, m, { netOnly: netOnly });
            });
            var first = yearRows[0] || emptyOraGrandMetrics();
            var last = yearRows[yearRows.length - 1] || emptyOraGrandMetrics();
            var diff = {
              gross: (Number(last.gross) || 0) - (Number(first.gross) || 0),
              disc: (Number(last.disc) || 0) - (Number(first.disc) || 0),
              net: (Number(last.net) || 0) - (Number(first.net) || 0),
              sale: (Number(last.sale) || 0) - (Number(first.sale) || 0),
              retQty: (Number(last.retQty) || 0) - (Number(first.retQty) || 0),
              retAmt: (Number(last.retAmt) || 0) - (Number(first.retAmt) || 0),
              tax: (Number(last.tax) || 0) - (Number(first.tax) || 0),
              qty: (Number(last.qty) || 0) - (Number(first.qty) || 0),
              bonus: (Number(last.bonus) || 0) - (Number(first.bonus) || 0),
            };
            var diffLabel =
              years.length === 2
                ? 'الفرق (' + years[1] + ' − ' + years[0] + ')'
                : 'الفرق (آخر سنة − أول سنة)';
            html += oraGrandMetricRowHtml(diffLabel, diff, { diff: true, netOnly: netOnly });
          } else {
            var m = usePick
              ? sel.tot
              : {
                  gross: base.gross,
                  disc: base.disc,
                  net: base.net,
                  sale: base.sale,
                  retQty: base.retQty,
                  retAmt: base.retAmt,
                  tax: base.tax,
                  qty: base.qty,
                  bonus: base.bonus,
                };
            html = oraGrandMetricRowHtml('المجاميع النهائية', m, { netOnly: netOnly });
          }
          body.innerHTML = html;
        });
      }
      function refreshOraCustPick(block) {
        if (!block) {
          refreshOraGrandFinal();
          return;
        }
        var table = block.querySelector('table.ora-summary-pick');
        var bar = block.querySelector('.ora-pick-bar');
        var foot = block.querySelector('.ora-pick-foot');
        var pickRow = table && table.querySelector('tr.ora-pick-sum');
        if (!table || !pickRow) {
          refreshOraGrandFinal();
          return;
        }
        var catCount = Number(table.getAttribute('data-ora-cat-count') || 0) || 0;
        var years = String(table.getAttribute('data-ora-compare-years') || '')
          .split(',')
          .map(function (y) { return String(y || '').trim(); })
          .filter(Boolean);
        var yearMode = years.length > 1;
        var heads = table.querySelectorAll('thead th.ora-cat-col');
        var sums = [];
        var catYearSums = [];
        var yearSums = years.map(function () { return 0; });
        var yearGrossSums = years.map(function () { return 0; });
        var yearDiscSums = years.map(function () { return 0; });
        var i;
        var j;
        var qtySums = [];
        var bonusSums = [];
        for (i = 0; i < catCount; i += 1) {
          sums[i] = 0;
          qtySums[i] = 0;
          bonusSums[i] = 0;
          catYearSums[i] = years.map(function () { return 0; });
        }
        var total = 0;
        var gross = 0;
        var disc = 0;
        var count = 0;
        table.querySelectorAll('tr.ora-sum-row').forEach(function (tr) {
          var cb = tr.querySelector('.ora-cust-pick');
          var on = !!(cb && cb.checked);
          tr.classList.toggle('is-picked', on);
          if (!on) return;
          count += 1;
          total += Number(tr.getAttribute('data-ora-total') || 0) || 0;
          gross += Number(tr.getAttribute('data-ora-gross') || 0) || 0;
          disc += Number(tr.getAttribute('data-ora-disc') || 0) || 0;
          var parts = String(tr.getAttribute('data-ora-cats') || '').split('|');
          var qParts = String(tr.getAttribute('data-ora-cat-qtys') || '').split('|');
          var bParts = String(tr.getAttribute('data-ora-cat-bonuses') || '').split('|');
          for (i = 0; i < catCount; i += 1) {
            sums[i] += Number(parts[i] || 0) || 0;
            qtySums[i] += Number(qParts[i] || 0) || 0;
            bonusSums[i] += Number(bParts[i] || 0) || 0;
          }
          if (yearMode) {
            var yParts = String(tr.getAttribute('data-ora-years') || '').split('|');
            var ygParts = String(tr.getAttribute('data-ora-years-gross') || '').split('|');
            var ydParts = String(tr.getAttribute('data-ora-years-disc') || '').split('|');
            for (j = 0; j < years.length; j += 1) {
              yearSums[j] += Number(yParts[j] || 0) || 0;
              yearGrossSums[j] += Number(ygParts[j] || 0) || 0;
              yearDiscSums[j] += Number(ydParts[j] || 0) || 0;
            }
            var cy = String(tr.getAttribute('data-ora-cat-years') || '').split('|');
            for (i = 0; i < catCount; i += 1) {
              var yp = String(cy[i] || '').split(',');
              for (j = 0; j < years.length; j += 1) {
                catYearSums[i][j] += Number(yp[j] || 0) || 0;
              }
            }
          }
        });
        pickRow.querySelectorAll('.ora-pick-cat').forEach(function (td) {
          var idx = Number(td.getAttribute('data-cat-idx') || 0) || 0;
          if (yearMode) {
            var yKey = String(td.getAttribute('data-ora-year') || '');
            if (yKey === 'diff') {
              var firstC = Number((catYearSums[idx] || [])[0] || 0) || 0;
              var lastC = Number((catYearSums[idx] || [])[years.length - 1] || 0) || 0;
              var dC = lastC - firstC;
              td.textContent = count ? ((dC > 0 ? '+' : '') + fmtOraPickAmt(dC)) : '';
            } else {
              var yiC = years.indexOf(yKey);
              var vC = yiC >= 0 ? Number((catYearSums[idx] || [])[yiC] || 0) || 0 : 0;
              td.textContent = count && vC ? fmtOraPickAmt(vC) : '';
            }
          } else if (td.classList.contains('ora-pick-cat-bonus')) {
            td.textContent =
              count && bonusSums[idx] ? fmtOraPickQty(bonusSums[idx] || 0) : '';
          } else if (td.classList.contains('ora-pick-cat-qty')) {
            td.textContent =
              count && qtySums[idx] ? fmtOraPickQty(qtySums[idx] || 0) : '';
          } else {
            td.textContent = count ? fmtOraPickAmt(sums[idx] || 0) : '';
          }
        });
        if (yearMode) {
          pickRow.querySelectorAll('.ora-pick-gross').forEach(function (td) {
            var yKey = String(td.getAttribute('data-ora-year') || '');
            var yi = years.indexOf(yKey);
            var v = yi >= 0 ? Number(yearGrossSums[yi] || 0) || 0 : 0;
            td.textContent = count && v ? fmtOraPickAmt(v) : '';
          });
          pickRow.querySelectorAll('.ora-pick-disc').forEach(function (td) {
            var yKey = String(td.getAttribute('data-ora-year') || '');
            var yi = years.indexOf(yKey);
            var v = yi >= 0 ? Number(yearDiscSums[yi] || 0) || 0 : 0;
            td.textContent = count && v ? fmtOraPickAmt(v) : '';
          });
          pickRow.querySelectorAll('.ora-pick-total').forEach(function (td) {
            var yKey = String(td.getAttribute('data-ora-year') || '');
            if (yKey === 'diff') {
              var first = Number(yearSums[0] || 0) || 0;
              var last = Number(yearSums[yearSums.length - 1] || 0) || 0;
              var d = last - first;
              td.textContent = count ? ((d > 0 ? '+' : '') + fmtOraPickAmt(d)) : '';
            } else {
              var yi = years.indexOf(yKey);
              var v = yi >= 0 ? Number(yearSums[yi] || 0) || 0 : 0;
              td.textContent = count && v ? fmtOraPickAmt(v) : '';
            }
          });
        } else {
          var grossCell = pickRow.querySelector('.ora-pick-gross');
          if (grossCell) grossCell.textContent = count ? fmtOraPickAmt(gross) : '';
          var discCell = pickRow.querySelector('.ora-pick-disc');
          if (discCell) discCell.textContent = count ? fmtOraPickAmt(disc) : '';
          var totalCell = pickRow.querySelector('.ora-pick-total');
          if (totalCell) totalCell.textContent = count ? fmtOraPickAmt(total) : '';
        }
        var nEl = pickRow.querySelector('.ora-pick-n');
        if (nEl) nEl.textContent = String(count);
        pickRow.classList.toggle('is-empty', count < 1);
        function catPillsHtml() {
          if (!count) return '';
          var bits = [];
          for (i = 0; i < catCount; i += 1) {
            var headRef =
              table.querySelector('th.ora-cat-col[data-ora-cat-idx="' + i + '"]')
              || table.querySelector('th.ora-year-col[data-ora-cat-idx="' + i + '"]')
              || table.querySelector('th.ora-cat-qty-col[data-ora-cat-idx="' + i + '"]')
              || table.querySelector('th.ora-cat-amt-col[data-ora-cat-idx="' + i + '"]')
              || heads[i];
            var rawLabel = headRef
              ? String(
                  (headRef.querySelector('.ora-cat-title') && headRef.querySelector('.ora-cat-title').textContent) ||
                    headRef.textContent ||
                    ''
                ).trim()
              : '';
            var label = rawLabel.split(/\s+/)[0] || ('فئة ' + (i + 1));
            if (!label) continue;
            var amtHtml;
            if (yearMode) {
              var partsY = (years || []).map(function (y, yi) {
                return y + ': <b dir="ltr">' + fmtOraPickAmt((catYearSums[i] || [])[yi] || 0) + '</b>';
              });
              amtHtml = partsY.join(' · ');
            } else {
              amtHtml = '<b dir="ltr">' + fmtOraPickAmt(sums[i] || 0) + '</b>';
            }
            bits.push('<span class="ora-pick-cat-pill"><span>' + label + '</span>' + amtHtml + '</span>');
          }
          return bits.join('');
        }
        function fillPickUi(el) {
          if (!el) return;
          var cEl = el.querySelector('.ora-pick-count');
          var aEl = el.querySelector('.ora-pick-amt');
          var gEl = el.querySelector('.ora-pick-gross-amt');
          var dEl = el.querySelector('.ora-pick-disc-amt');
          if (cEl) cEl.textContent = String(count);
          if (aEl) {
            if (yearMode && count) {
              aEl.innerHTML = (years || []).map(function (y, yi) {
                return y + ': <b dir="ltr">' + fmtOraPickAmt(yearSums[yi] || 0) + '</b>';
              }).join(' · ');
            } else aEl.textContent = fmtOraPickAmt(total);
          }
          if (gEl) {
            if (yearMode && count) {
              gEl.innerHTML = (years || []).map(function (y, yi) {
                return y + ': <b dir="ltr">' + fmtOraPickAmt(yearGrossSums[yi] || 0) + '</b>';
              }).join(' · ');
            } else gEl.textContent = fmtOraPickAmt(gross);
          }
          if (dEl) {
            if (yearMode && count) {
              dEl.innerHTML = (years || []).map(function (y, yi) {
                return y + ': <b dir="ltr">' + fmtOraPickAmt(yearDiscSums[yi] || 0) + '</b>';
              }).join(' · ');
            } else dEl.textContent = fmtOraPickAmt(disc);
          }
          el.classList.toggle('is-empty', count < 1);
        }
        fillPickUi(bar);
        fillPickUi(foot);
        var pills = catPillsHtml();
        if (bar) {
          var barCats = bar.querySelector('.ora-pick-bar-cats');
          if (barCats) barCats.innerHTML = pills;
        }
        if (foot) {
          var catsEl = foot.querySelector('.ora-pick-foot-cats');
          if (catsEl) catsEl.innerHTML = pills;
        }
        refreshOraCatQtyBox(block, count, sums, qtySums, bonusSums, gross, disc, total);
        var repPick = block.querySelector('.ora-rep-pick');
        if (repPick) {
          var allCbs = block.querySelectorAll('.ora-cust-pick');
          var checkedN = 0;
          allCbs.forEach(function (cb) { if (cb.checked) checkedN += 1; });
          var allN = allCbs.length;
          repPick.indeterminate = checkedN > 0 && checkedN < allN;
          repPick.checked = allN > 0 && checkedN === allN;
        }
        refreshOraGrandFinal();
      }
      document.addEventListener('change', function (ev) {
        var t = ev.target;
        if (!t || !t.classList) return;
        if (t.classList.contains('ora-show-cat-diff')) {
          var blockDiff = t.closest('.ora-summary-block');
          var tableDiff = blockDiff && blockDiff.querySelector('table.ora-summary-pick');
          if (tableDiff) tableDiff.classList.toggle('is-show-cat-diff', !!t.checked);
          refreshOraCustPick(blockDiff);
          return;
        }
        if (t.classList.contains('ora-rep-pick')) {
          var blockRep = t.closest('.ora-summary-block');
          if (!blockRep) return;
          var on = !!t.checked;
          blockRep.querySelectorAll('.ora-cust-pick').forEach(function (cb) { cb.checked = on; });
          t.indeterminate = false;
          // عند التحديد الجماعي افتح قائمة العملاء إن كانت مطوية
          if (on) {
            blockRep.classList.remove('is-collapsed');
            var tog = blockRep.querySelector('.ora-rep-toggle');
            if (tog) tog.setAttribute('aria-expanded', 'true');
          }
          refreshOraCustPick(blockRep);
          return;
        }
        if (!t.classList.contains('ora-cust-pick')) return;
        var block = t.closest('.ora-summary-block');
        refreshOraCustPick(block);
      });

      var ORA_STANDALONE_EL = document.querySelector('.si-report-page[data-ora-standalone]');
      var ORA_STANDALONE_KIND = ORA_STANDALONE_EL
        ? String(ORA_STANDALONE_EL.getAttribute('data-ora-standalone') || '')
        : '';
      var ORA_STANDALONE = !!ORA_STANDALONE_KIND;
      var ORA_STANDALONE_VIEWS = ORA_STANDALONE_KIND === 'invoices'
        ? ['invoice-sum', 'invoice']
        : ORA_STANDALONE_KIND === 'cat-totals'
          ? ['cat-totals', 'cat-amt-qty']
          : ORA_STANDALONE_KIND
            ? [ORA_STANDALONE_KIND]
            : null;
      var ORA_UI_STATE_KEY = ORA_STANDALONE_KIND === 'cat-totals'
        ? 'hypex:ora-cat-totals-ui'
        : ORA_STANDALONE_KIND === 'all-reps'
          ? 'hypex:ora-all-reps-ui'
          : ORA_STANDALONE_KIND === 'invoices'
            ? 'hypex:ora-invoices-ui'
            : 'hypex:ora-rep-items-ui';
      function oraDefaultView() {
        if (ORA_STANDALONE_KIND === 'invoices') return 'invoice-sum';
        if (ORA_STANDALONE_KIND === 'cat-totals') return 'cat-totals';
        return ORA_STANDALONE_KIND || 'summary';
      }
      function oraScrollEl() {
        return document.querySelector('.si-print-area.report-sales-result');
      }
      function saveOraUiState() {
        try {
          var btn = document.querySelector('[data-ora-view].si-btn--primary');
          var qEl = document.getElementById('ora-cust-quick-q');
          var sc = oraScrollEl();
          var payload = {
            view: (ORA_STANDALONE_KIND === 'invoices' || ORA_STANDALONE_KIND === 'cat-totals')
              ? (btn && ORA_STANDALONE_VIEWS.indexOf(btn.getAttribute('data-ora-view') || '') >= 0
                  ? btn.getAttribute('data-ora-view')
                  : oraDefaultView())
              : ORA_STANDALONE
                ? oraDefaultView()
                : (btn ? (btn.getAttribute('data-ora-view') || 'summary') : 'summary'),
            q: qEl ? String(qEl.value || '') : '',
            scroll: sc ? sc.scrollTop : 0,
            ts: Date.now()
          };
          sessionStorage.setItem(ORA_UI_STATE_KEY, JSON.stringify(payload));
        } catch (eSave) {}
      }
      function readOraUiState() {
        try {
          var raw = sessionStorage.getItem(ORA_UI_STATE_KEY);
          if (!raw) return null;
          return JSON.parse(raw);
        } catch (eRead) {
          return null;
        }
      }
      function applyOraCustQuickFilter() {
        var qEl = document.getElementById('ora-cust-quick-q');
        var needle = String(qEl && qEl.value || '').trim().toLowerCase();
        var view = document.querySelector('.ora-view:not([hidden])');
        if (!view) return;
        view.querySelectorAll('tr.ora-sum-row').forEach(function (tr) {
          var lab = tr.querySelector('.ora-cust-label');
          var text = String((lab && lab.textContent) || tr.getAttribute('data-sort-customer') || '').toLowerCase();
          var show = !needle || text.indexOf(needle) >= 0;
          tr.style.display = show ? '' : 'none';
        });
        view.querySelectorAll('.ora-summary-block').forEach(function (block) {
          if (block.classList.contains('ora-lines-block')) return;
          if (block.classList.contains('ora-cat-totals-only')) return;
          if (block.getAttribute('data-ora-grand-final')) return;
          var rows = block.querySelectorAll('tr.ora-sum-row');
          if (!rows.length) return;
          var any = false;
          rows.forEach(function (tr) {
            if (tr.style.display !== 'none') any = true;
          });
          block.style.display = (!needle || any) ? '' : 'none';
        });
        view.querySelectorAll('tr.ora-cust-band[data-ora-group="1"]').forEach(function (band) {
          var text = String(band.textContent || '').toLowerCase();
          var show = !needle || text.indexOf(needle) >= 0;
          band.style.display = show ? '' : 'none';
          var el = band.nextElementSibling;
          while (el) {
            if (el.getAttribute && el.getAttribute('data-ora-group') === '1') break;
            el.style.display = show ? '' : 'none';
            if (el.getAttribute && el.getAttribute('data-ora-group-end') === '1') break;
            el = el.nextElementSibling;
          }
        });
        // صفوف فواتير إجمالي التي تحمل اسم عميل
        view.querySelectorAll('tbody tr').forEach(function (tr) {
          if (tr.classList.contains('ora-sum-row') || tr.classList.contains('ora-cust-band') || tr.classList.contains('ora-cust-final')) return;
          if (tr.getAttribute('data-ora-group') || tr.getAttribute('data-ora-group-end')) return;
          var custCell = tr.querySelector('td.ora-cust-name');
          if (!custCell) return;
          var text = String(custCell.textContent || '').toLowerCase();
          var show = !needle || text.indexOf(needle) >= 0;
          tr.style.display = show ? '' : 'none';
        });
      }
      function switchOraView(which) {
        if (ORA_STANDALONE_VIEWS) {
          if (!which || ORA_STANDALONE_VIEWS.indexOf(which) < 0) which = oraDefaultView();
        }
        if (!which) which = oraDefaultView();
        // في التقرير الكامل التفصيلي/الفاتورة كانت تُعاد للملخص؛ تقرير الفواتير المنفصل يحتاج invoice
        if (which === 'detail') which = 'summary';
        if (which === 'invoice' && ORA_STANDALONE_KIND !== 'invoices') which = 'summary';
        if (which === 'invoice-net') which = 'invoice-sum';
        var target = document.querySelector('.ora-view[data-ora-view-panel="' + which + '"]');
        if (!target) {
          var first = document.querySelector('.ora-view[data-ora-view-panel]');
          if (first) which = first.getAttribute('data-ora-view-panel') || oraDefaultView();
          else which = oraDefaultView();
        }
        document.querySelectorAll('[data-ora-view]').forEach(function (btn) {
          if (btn.getAttribute('data-ora-view') === which) btn.classList.add('si-btn--primary');
          else btn.classList.remove('si-btn--primary');
        });
        document.querySelectorAll('.ora-view[data-ora-view-panel]').forEach(function (el) {
          var ok = el.getAttribute('data-ora-view-panel') === which;
          if (ok) el.removeAttribute('hidden');
          else el.setAttribute('hidden', '');
        });
        if (typeof applyOraCatScreenFilter === 'function') applyOraCatScreenFilter();
        applyOraCustQuickFilter();
        saveOraUiState();
      }
      function restoreOraUiState() {
        if (ORA_STANDALONE && ORA_STANDALONE_KIND !== 'invoices' && ORA_STANDALONE_KIND !== 'cat-totals') {
          switchOraView(oraDefaultView());
          return;
        }
        if (ORA_STANDALONE_KIND === 'invoices' || ORA_STANDALONE_KIND === 'cat-totals') {
          var stInv = readOraUiState();
          var wantInv = stInv && stInv.view ? String(stInv.view) : oraDefaultView();
          if (ORA_STANDALONE_VIEWS.indexOf(wantInv) < 0) wantInv = oraDefaultView();
          switchOraView(wantInv);
          return;
        }
        var st = readOraUiState();
        if (!st) {
          applyOraCustQuickFilter();
          return;
        }
        var qEl = document.getElementById('ora-cust-quick-q');
        if (qEl && st.q != null) qEl.value = String(st.q || '');
        var wantView = st.view ? String(st.view) : '';
        if (wantView) {
          var panel = document.querySelector('.ora-view[data-ora-view-panel="' + wantView + '"]');
          var hasBody = panel && panel.querySelector('.ora-summary-block, .ora-cust-block, table, .ora-cat-qty-box');
          if (!hasBody && wantView !== 'summary') wantView = 'summary';
          if (!document.querySelector('.ora-view[data-ora-view-panel="' + wantView + '"]')) {
            wantView = oraDefaultView();
          }
          switchOraView(wantView);
        } else {
          applyOraCustQuickFilter();
        }
        // إن أخفى بحث العميل كل الصفوف — امسحه حتى لا تبدو الشاشة فارغة بعد اختيار عميل من الفلتر
        var view = document.querySelector('.ora-view:not([hidden])');
        if (view && qEl && String(qEl.value || '').trim()) {
          var rows = view.querySelectorAll('tr.ora-sum-row, tr.ora-cust-band');
          var anyShown = false;
          rows.forEach(function (tr) {
            if (tr.style.display !== 'none' && !tr.hidden) anyShown = true;
          });
          if (rows.length && !anyShown) {
            qEl.value = '';
            applyOraCustQuickFilter();
            saveOraUiState();
          }
        }
        var sc = oraScrollEl();
        var top = Number(st.scroll) || 0;
        if (sc && top > 0) {
          requestAnimationFrame(function () {
            sc.scrollTop = top;
            setTimeout(function () { sc.scrollTop = top; }, 50);
            setTimeout(function () { sc.scrollTop = top; }, 250);
          });
        }
      }
      (function bindOraCustQuickAndState() {
        var qEl = document.getElementById('ora-cust-quick-q');
        if (qEl) {
          qEl.addEventListener('input', function () {
            applyOraCustQuickFilter();
            saveOraUiState();
          });
          qEl.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') ev.preventDefault();
          });
        }
        var sc = oraScrollEl();
        if (sc) {
          var tmr = null;
          sc.addEventListener('scroll', function () {
            if (tmr) clearTimeout(tmr);
            tmr = setTimeout(saveOraUiState, 120);
          }, { passive: true });
        }
        var form = document.getElementById('ora-rep-filter');
        if (form) {
          form.addEventListener('submit', function () {
            // تأكيد مزامنة الحقول المخفية قبل الإرسال (بعد اختيار عميل مباشرة)
            try {
              (window.__oraRepMultis || []).forEach(function (m) {
                if (m && typeof m.syncHidden === 'function') m.syncHidden();
              });
            } catch (eSyncAll) {}
            saveOraUiState();
          });
        }
        window.addEventListener('beforeunload', saveOraUiState);
        setTimeout(restoreOraUiState, 0);
        setTimeout(restoreOraUiState, 200);
      })();
            (function bindOraModeSubmit() {
        var form = document.getElementById('ora-rep-filter');
        var modeEl = document.getElementById('ora-mode');
        if (!form || !modeEl) return;
        form.addEventListener('submit', function () {
          // إرسال من كبسة «مبيعات جميع المندوبين» يضبط الوضع مسبقاً؛ أي «عرض» عادي يعيد وضع هايبكس
          if (modeEl.getAttribute('data-submit-all-oracle') === '1') {
            modeEl.value = 'all_oracle';
            modeEl.removeAttribute('data-submit-all-oracle');
            return;
          }
          modeEl.value = 'hypex';
        });
      })();
      function applyOraYearZoom(wrap, zoomVal) {
        if (!wrap) return;
        var z = Number(zoomVal) || 1;
        if (z < 0.4) z = 0.4;
        if (z > 1) z = 1;
        wrap.classList.add('ora-year-zoom-wrap');
        wrap.setAttribute('data-ora-zoom-applied', String(z));
        wrap.style.zoom = String(z);
        wrap.style.setProperty('--ora-zoom', String(z));
        // Firefox وغيره بدون zoom: scale مع أصل يمين (RTL)
        if (wrap.style.zoom === '' || wrap.style.zoom === undefined) {
          wrap.style.transform = 'scale(' + z + ')';
          wrap.style.transformOrigin = 'top right';
          wrap.style.width = (100 / z) + '%';
        } else {
          wrap.style.transform = '';
          wrap.style.width = '';
        }
      }
      function clearOraYearNetSticky(table) {
        if (!table) return;
        table.querySelectorAll('td.ora-net-cell').forEach(function (cell) {
          cell.style.left = 'auto';
          cell.style.position = 'static';
        });
        table.querySelectorAll('th.ora-col-net').forEach(function (cell) {
          cell.style.left = 'auto';
        });
      }
      function pinOraYearTheadRows(table) {
        if (!table) return;
        var head = table.querySelector('thead');
        if (head) {
          head.querySelectorAll('th').forEach(function (th) {
            th.style.backgroundColor = '#1e3a5f';
            th.style.color = '#fff';
          });
        }
        var group = table.querySelector('thead tr.ora-ygroup-row');
        if (group) {
          var gh = Math.ceil(group.getBoundingClientRect().height || group.offsetHeight || 0);
          if (gh > 0) table.style.setProperty('--ora-ygroup-h', gh + 'px');
        }
      }
      function pinOraYearNetSticky(table, zoomVal) {
        if (!table || !table.classList.contains('ora-year-compare')) return;
        var z = Number(zoomVal);
        if (!isFinite(z) || z <= 0) {
          var wrap = table.closest('.ora-portrait-wrap');
          z = Number(wrap && wrap.getAttribute('data-ora-zoom-applied')) || 1;
        }
        // zoom يكسر sticky فيترأ الرقم تحت عنوان سنة أخرى (غالباً 2025)
        if (z < 0.999) {
          clearOraYearNetSticky(table);
          return;
        }
        var netHeads = Array.prototype.slice.call(
          table.querySelectorAll('thead tr.ora-ysub-row th.ora-col-net')
        );
        if (!netHeads.length) {
          netHeads = Array.prototype.slice.call(
            table.querySelectorAll('thead th.ora-col-net')
          );
        }
        if (!netHeads.length) return;
        // من اليسار البصري: آخر عمود صافي في DOM هو الأقرب لليسار في RTL
        var left = 0;
        for (var i = netHeads.length - 1; i >= 0; i -= 1) {
          var head = netHeads[i];
          var w = Math.max(head.getBoundingClientRect().width, 48);
          var year = head.getAttribute('data-ora-year') || '';
          var sel =
            year === 'diff'
              ? 'th.ora-col-net[data-ora-year="diff"], td.ora-net-cell[data-ora-year="diff"]'
              : 'th.ora-col-net[data-ora-year="' +
                year +
                '"], td.ora-net-cell[data-ora-year="' +
                year +
                '"]';
          table.querySelectorAll(sel).forEach(function (cell) {
            cell.style.left = left + 'px';
            cell.style.position = 'sticky';
          });
          left += w;
        }
      }
      function fitOraYearCompareBlock(block) {
        if (!block) return 1;
        var wrap = block.querySelector('.ora-portrait-wrap.ora-year-zoom-wrap, .ora-portrait-wrap');
        var table = block.querySelector('table.ora-year-compare');
        if (!wrap || !table) return 1;
        applyOraYearZoom(wrap, 1);
        pinOraYearNetSticky(table, 1);
        var area =
          document.querySelector('.si-report-page.ora-rep-items-chrome .si-print-area.report-sales-result') ||
          document.querySelector('.si-print-area.report-sales-result') ||
          wrap.parentElement;
        var avail = (area && area.clientWidth) || window.innerWidth || 1200;
        avail = Math.max(320, avail - 16);
        var need = table.scrollWidth || table.offsetWidth || avail;
        var z = 1;
        if (need > avail) z = Math.max(0.55, Math.min(1, avail / need));
        // قرّب لأقرب زر معروف إن كان قريباً
        var presets = [1, 0.85, 0.72, 0.6];
        var best = z;
        for (var i = 0; i < presets.length; i += 1) {
          if (presets[i] <= z + 0.02) {
            best = presets[i];
            break;
          }
        }
        if (need * best > avail + 8) best = z;
        applyOraYearZoom(wrap, best);
        pinOraYearNetSticky(table, best);
        pinOraYearTheadRows(table);
        return best;
      }
      function syncOraYearZoomButtons(tools, mode, zoomVal) {
        if (!tools) return;
        tools.querySelectorAll('.ora-zoom-btn').forEach(function (b) {
          var attr = String(b.getAttribute('data-ora-zoom') || '');
          var on =
            mode === 'auto'
              ? attr === 'auto'
              : attr !== 'auto' && Math.abs(Number(attr) - Number(zoomVal)) < 0.001;
          b.classList.toggle('is-active', on);
        });
      }
      function autoFitAllOraYearCompare() {
        document.querySelectorAll('.ora-summary-block').forEach(function (block) {
          if (!block.querySelector('table.ora-year-compare')) return;
          var tools = block.querySelector('.ora-year-tools');
          var autoBtn = tools && tools.querySelector('.ora-zoom-btn.ora-zoom-auto, .ora-zoom-btn[data-ora-zoom="auto"]');
          var manual = tools && tools.querySelector('.ora-zoom-btn.is-active:not([data-ora-zoom="auto"])');
          var table = block.querySelector('table.ora-year-compare');
          var wrapM = block.querySelector('.ora-portrait-wrap');
          // الافتراضي 100٪ حتى تبقى الترويسة ثابتة بالكامل
          if (autoBtn && autoBtn.classList.contains('is-active')) {
            var best = fitOraYearCompareBlock(block);
            syncOraYearZoomButtons(tools, 'auto', best);
            pinOraYearTheadRows(table);
            return;
          }
          var zv = manual ? Number(manual.getAttribute('data-ora-zoom') || 1) || 1 : 1;
          applyOraYearZoom(wrapM, zv);
          pinOraYearNetSticky(table, zv);
          pinOraYearTheadRows(table);
          if (!manual) syncOraYearZoomButtons(tools, 'manual', 1);
        });
      }
      (function bootOraYearFit() {
        function pinAllThead() {
          document.querySelectorAll('table.ora-year-compare').forEach(pinOraYearTheadRows);
          document.querySelectorAll('.ora-portrait-table').forEach(function (tbl) {
            if (tbl.classList.contains('ora-year-compare')) return;
            /* ترويسة صف واحد — top:0 من CSS */
          });
        }
        setTimeout(autoFitAllOraYearCompare, 40);
        setTimeout(pinAllThead, 60);
        setTimeout(autoFitAllOraYearCompare, 220);
        setTimeout(pinAllThead, 260);
        setTimeout(autoFitAllOraYearCompare, 650);
        setTimeout(pinAllThead, 700);
        var fitTimer = null;
        window.addEventListener('resize', function () {
          if (fitTimer) clearTimeout(fitTimer);
          fitTimer = setTimeout(autoFitAllOraYearCompare, 120);
        });
      })();
      document.addEventListener('click', function (ev) {
        var zoomBtn = ev.target.closest && ev.target.closest('.ora-zoom-btn');
        if (zoomBtn) {
          ev.preventDefault();
          var raw = String(zoomBtn.getAttribute('data-ora-zoom') || '1');
          var tools = zoomBtn.closest('.ora-year-tools');
          var blockZ = zoomBtn.closest('.ora-summary-block');
          var wrapZ = blockZ && blockZ.querySelector('.ora-portrait-wrap');
          if (tools) {
            tools.querySelectorAll('.ora-zoom-btn').forEach(function (b) {
              b.classList.toggle('is-active', b === zoomBtn);
            });
          }
          if (raw === 'auto') {
            fitOraYearCompareBlock(blockZ);
          } else {
            var zvClick = Number(raw) || 1;
            applyOraYearZoom(wrapZ, zvClick);
            if (blockZ) {
              var tblZ = blockZ.querySelector('table.ora-year-compare');
              pinOraYearNetSticky(tblZ, zvClick);
              pinOraYearTheadRows(tblZ);
            }
          }
          if (blockZ) pinOraYearTheadRows(blockZ.querySelector('table.ora-year-compare'));
          return;
        }
        var togBtn = ev.target.closest && ev.target.closest('.ora-rep-toggle');
        if (togBtn) {
          var blockTog = togBtn.closest('.ora-summary-block');
          if (blockTog) {
            var open = blockTog.classList.contains('is-collapsed');
            blockTog.classList.toggle('is-collapsed', !open);
            togBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
            var hint = blockTog.querySelector('.ora-rep-cust-hint');
            if (hint) {
              if (blockTog.classList.contains('ora-lines-block')) {
                hint.textContent = open
                  ? 'تفصيلي ظاهر — اضغط السهم للإغلاق'
                  : (hint.textContent.indexOf('فواتير') >= 0
                      ? 'فواتير مطوية — اضغط السهم للفتح'
                      : 'تفصيلي مطوي — اضغط السهم للفتح');
              } else {
                hint.textContent = open
                  ? 'عملاء ظاهرون — اضغط السهم للإغلاق'
                  : 'عملاء مطويون — اضغط السهم للفتح';
              }
            }
          }
          return;
        }
        var clearBtn = ev.target.closest && ev.target.closest('.ora-pick-clear');
        if (clearBtn) {
          var block = clearBtn.closest('.ora-summary-block');
          if (block) {
            block.querySelectorAll('.ora-cust-pick').forEach(function (cb) { cb.checked = false; });
            var rp = block.querySelector('.ora-rep-pick');
            if (rp) { rp.checked = false; rp.indeterminate = false; }
            refreshOraCustPick(block);
          }
          return;
        }
        var excelBtn = ev.target.closest && ev.target.closest('#ora-excel-btn');
        if (excelBtn) {
          var view = document.querySelector('.ora-view:not([hidden])');
          if (!view) return;
          var page = document.querySelector('.si-report-page.ora-rep-items-chrome');
          var standalone = page ? String(page.getAttribute('data-ora-standalone') || '') : '';
          var reportTitle = '';
          var heroTitle = document.querySelector('.si-report-page.ora-rep-items-chrome .si-hero h1, .ora-report-sticky-chrome h1, .hx-ora-screen-title');
          if (heroTitle) reportTitle = String(heroTitle.textContent || '').replace(/\\s+/g, ' ').trim();
          if (!reportTitle) {
            if (standalone === 'cat-totals') reportTitle = 'مجاميع الفئات (Oracle)';
            else if (standalone === 'all-reps') reportTitle = 'مبيعات جميع المندوبين (Oracle)';
            else if (standalone === 'invoices') reportTitle = 'فواتير المبيعات (Oracle)';
            else reportTitle = 'مبيعات المندوب حسب المادة والفئة (Oracle)';
          }
          var fileBase =
            standalone === 'cat-totals'
              ? 'مجاميع-الفئات'
              : standalone === 'all-reps'
                ? 'مبيعات-جميع-المندوبين'
                : standalone === 'invoices'
                  ? 'فواتير-المبيعات'
                  : 'تقرير-مبيعات';
          var sheetName =
            standalone === 'cat-totals'
              ? 'مجاميع الفئات'
              : 'تقرير';
          if (sheetName.length > 31) sheetName = sheetName.slice(0, 31);
          var clone = view.cloneNode(true);
          clone.querySelectorAll('.ora-cust-pick-lab, .ora-rep-pick-lab, .ora-rep-toggle, .ora-rep-cust-hint, .ora-pick-bar, .ora-pick-foot, tr.ora-pick-sum, .ora-year-note, .ora-cat-diff-toggle, .ora-year-tools, .ora-year-zoom, .ora-legend-note').forEach(function (el) {
            el.remove();
          });
          clone.querySelectorAll('.ora-summary-block.is-collapsed').forEach(function (el) {
            el.classList.remove('is-collapsed');
          });
          // رأس صف واحد مطابق للتقرير: فئة + سنة (بدون حذف عمود العميل)
          clone.querySelectorAll('table.ora-year-compare').forEach(function (tbl) {
            var group = tbl.querySelector('tr.ora-ygroup-row');
            var sub = tbl.querySelector('tr.ora-ysub-row');
            if (!sub) return;
            var heads = [];
            heads.push('العميل');
            var gCells = group ? Array.prototype.slice.call(group.children) : [];
            // تخطّي th العميل rowspan في صف المجموعة
            gCells.forEach(function (gh) {
              if (gh.getAttribute('data-sort') === 'customer') return;
              var title = '';
              var tEl = gh.querySelector('.ora-cat-title');
              if (tEl) title = String(tEl.textContent || '').trim();
              if (!title) title = String(gh.getAttribute('data-ora-cat-name') || gh.getAttribute('title') || gh.textContent || '').trim();
              title = title.replace(/\\s*الفرق\\s*$/, '').trim();
              var span = Number(gh.getAttribute('colspan') || 1) || 1;
              var years = [];
              // املأ السنوات من الصف الفرعي بنفس الترتيب لاحقاً
              for (var s = 0; s < span; s += 1) years.push(title);
              years.forEach(function (catName) { heads.push({ cat: catName }); });
            });
            var subCells = Array.prototype.slice.call(sub.children);
            var out = document.createElement('tr');
            // العميل
            var th0 = document.createElement('th');
            th0.textContent = 'العميل';
            out.appendChild(th0);
            // باقي الأعمدة من الصف الفرعي مع اسم الفئة من المجموعة
            var gi = 0;
            var gMeta = [];
            gCells.forEach(function (gh) {
              if (gh.getAttribute('data-sort') === 'customer') return;
              var title = '';
              var tEl = gh.querySelector('.ora-cat-title');
              if (tEl) title = String(tEl.textContent || '').trim();
              if (!title) title = String(gh.getAttribute('data-ora-cat-name') || '').trim();
              if (!title) {
                var tip = String(gh.getAttribute('title') || '').trim();
                title = tip.replace(/\\s*—\\s*الفرق.*$/, '').trim();
              }
              if (title === 'الفرق') title = '';
              var span = Number(gh.getAttribute('colspan') || 1) || 1;
              for (var k = 0; k < span; k += 1) gMeta.push(title);
            });
            subCells.forEach(function (sc, idx) {
              var y = String(sc.getAttribute('data-ora-year') || sc.textContent || '').trim();
              var cat = String(sc.getAttribute('data-ora-cat-name') || '').trim();
              if (!cat && gMeta[idx]) cat = gMeta[idx];
              if (!cat) {
                var tip2 = String(sc.getAttribute('title') || '').trim();
                cat = tip2.replace(/\\s*\\d{4}\\s*$/, '').replace(/\\s*—\\s*الفرق.*$/, '').replace(/\\s*الفرق\\s*$/, '').trim();
              }
              var label = '';
              if (y === 'diff') label = cat ? ('فرق ' + cat) : 'الفرق';
              else if (cat && y) label = cat + ' ' + y;
              else label = cat || y || String(sc.textContent || '').trim();
              var th = document.createElement('th');
              th.textContent = label;
              if (cat) th.setAttribute('data-ora-cat-name', cat);
              if (y) th.setAttribute('data-ora-year', y);
              out.appendChild(th);
            });
            var thead = tbl.querySelector('thead') || tbl;
            if (group) group.remove();
            if (sub.parentNode) sub.parentNode.replaceChild(out, sub);
            else thead.appendChild(out);
          });
          function oraXmlEsc(s) {
            return String(s == null ? '' : s)
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;');
          }
          function oraStripPhone(s) {
            return String(s || '')
              .replace(/(?:\\+?[0-9][0-9\\s\\-().]{6,}[0-9])/g, ' ')
              .replace(/\\s{2,}/g, ' ')
              .trim();
          }
          function oraCellText(el) {
            var raw = String(el.textContent || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
            if (raw === '—' || raw === '-' || raw === '–' || raw === '−') return '';
            return raw;
          }
          function oraHeadCellText(cell) {
            if (!cell) return '';
            var nameEl = cell.querySelector && cell.querySelector('.ora-cat-qty-h-name, .ora-cat-title');
            if (nameEl) {
              var nm = oraCellText(nameEl);
              var unitEl = cell.querySelector('.ora-cat-qty-h-unit, .ora-cat-sub');
              var unit = unitEl ? oraCellText(unitEl) : '';
              if (nm && unit) return nm + ' — ' + unit;
              if (nm) return nm;
            }
            return oraCellText(cell);
          }
          function oraIsNumCell(td, text) {
            if (!text) return false;
            if (td.classList && (td.classList.contains('si-num') || td.getAttribute('dir') === 'ltr')) return true;
            return /^[+\\-]?[\\d,.]+$/.test(text);
          }
          function oraRowCellsXml(cells, isHead, isFoot, isMetric) {
            var parts = ['<Row>'];
            cells.forEach(function (cell, idx) {
              var text = isHead ? oraHeadCellText(cell) : oraCellText(cell);
              if (cell.classList && cell.classList.contains('ora-cust-name')) {
                var lab = cell.querySelector('.ora-cust-label');
                if (lab) text = oraCellText(lab);
              }
              var style = isHead
                ? 'sBanner'
                : (isFoot ? 'sFoot' : (idx === 0 && isMetric ? 'sMetric' : (oraIsNumCell(cell, text) ? 'sNum' : 'sText')));
              var span = Number(cell.getAttribute('colspan') || 1) || 1;
              if (!text) {
                parts.push('<Cell ss:StyleID="' + style + '"' + (span > 1 ? ' ss:MergeAcross="' + (span - 1) + '"' : '') + '/>');
                return;
              }
              if (!isHead && oraIsNumCell(cell, text)) {
                var n = Number(String(text).replace(/,/g, '').replace(/^\\+/, ''));
                if (isFinite(n)) {
                  parts.push('<Cell ss:StyleID="' + style + '"' + (span > 1 ? ' ss:MergeAcross="' + (span - 1) + '"' : '') + '><Data ss:Type="Number">' + n + '</Data></Cell>');
                  return;
                }
              }
              parts.push('<Cell ss:StyleID="' + style + '"' + (span > 1 ? ' ss:MergeAcross="' + (span - 1) + '"' : '') + '><Data ss:Type="String">' + oraXmlEsc(text) + '</Data></Cell>');
            });
            parts.push('</Row>');
            return parts.join('');
          }
          var rowsXml = [];
          var maxCols = 1;
          var seenTables = [];
          rowsXml.push(
            '<Row><Cell ss:StyleID="sTitle" ss:MergeAcross="4"><Data ss:Type="String">' +
              oraXmlEsc(reportTitle) +
              '</Data></Cell></Row>'
          );
          rowsXml.push('<Row/>');
          clone.querySelectorAll('.ora-summary-block, .ora-cust-block').forEach(function (block) {
            if (block.closest && block.closest('[hidden]')) return;
            var rep = block.querySelector('.ora-rep');
            if (rep) {
              var repText = oraStripPhone(oraCellText(rep));
              rowsXml.push(
                '<Row><Cell ss:StyleID="sRep" ss:MergeAcross="4"><Data ss:Type="String">' +
                  oraXmlEsc(repText) +
                  '</Data></Cell></Row>'
              );
            }
            block.querySelectorAll('table').forEach(function (table) {
              if (seenTables.indexOf(table) >= 0) return;
              seenTables.push(table);
              var isCatQty = !!(table.classList && table.classList.contains('ora-cat-qty-table'));
              table.querySelectorAll('tr').forEach(function (tr) {
                if (tr.hidden || tr.classList.contains('ora-pick-sum')) return;
                var cells = Array.prototype.slice.call(tr.children);
                if (!cells.length) return;
                var colCount = 0;
                cells.forEach(function (c) { colCount += Number(c.getAttribute('colspan') || 1) || 1; });
                if (colCount > maxCols) maxCols = colCount;
                var isHead = !!(tr.closest && tr.closest('thead'));
                var isFoot = !!(tr.classList && tr.classList.contains('ora-cust-final'));
                var isMetric = isCatQty && !isHead;
                rowsXml.push(oraRowCellsXml(cells, isHead, isFoot, isMetric));
              });
              rowsXml.push('<Row/>');
            });
          });
          clone.querySelectorAll('table').forEach(function (table) {
            if (seenTables.indexOf(table) >= 0) return;
            seenTables.push(table);
            var isCatQty2 = !!(table.classList && table.classList.contains('ora-cat-qty-table'));
            table.querySelectorAll('tr').forEach(function (tr) {
              if (tr.hidden || tr.classList.contains('ora-pick-sum')) return;
              var cells = Array.prototype.slice.call(tr.children);
              if (!cells.length) return;
              var colCount = 0;
              cells.forEach(function (c) { colCount += Number(c.getAttribute('colspan') || 1) || 1; });
              if (colCount > maxCols) maxCols = colCount;
              var isHead = !!(tr.closest && tr.closest('thead'));
              var isFoot = !!(tr.classList && tr.classList.contains('ora-cust-final'));
              rowsXml.push(oraRowCellsXml(cells, isHead, isFoot, isCatQty2 && !isHead));
            });
            rowsXml.push('<Row/>');
          });
          if (maxCols < 5) maxCols = 5;
          var colXml = [];
          for (var ci = 0; ci < maxCols; ci += 1) {
            colXml.push('<Column ss:AutoFitWidth="1" ss:Width="' + (ci === 0 ? '140' : '95') + '"/>');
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
            '<DocumentProperties xmlns="urn:schemas-microsoft-com:office:office"><Title>' +
            oraXmlEsc(reportTitle) +
            '</Title><Language>ar-SA</Language></DocumentProperties>' + nl +
            '<Styles>' + nl +
            '<Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="10"/></Style>' + nl +
            '<Style ss:ID="sTitle"><Alignment ss:Horizontal="Right" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="14" ss:Bold="1" ss:Color="#1E3A5F"/></Style>' + nl +
            '<Style ss:ID="sBanner"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft" ss:WrapText="1"/><Font ss:FontName="Arial" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E3A5F" ss:Pattern="Solid"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sHead"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft" ss:WrapText="1"/><Font ss:FontName="Arial" ss:Size="10" ss:Bold="1"/><Interior ss:Color="#E8EEF5" ss:Pattern="Solid"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sText"><Alignment ss:Horizontal="Right" ss:Vertical="Center" ss:ReadingOrder="RightToLeft" ss:WrapText="1"/><Font ss:FontName="Arial" ss:Size="10"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sMetric"><Alignment ss:Horizontal="Right" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="10" ss:Bold="1"/><Interior ss:Color="#E8EEF5" ss:Pattern="Solid"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sNum"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="10"/><NumberFormat ss:Format="#,##0.000"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sFoot"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="10" ss:Bold="1"/><Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0.000"/>' + border + '</Style>' + nl +
            '<Style ss:ID="sRep"><Alignment ss:Horizontal="Right" ss:Vertical="Center" ss:ReadingOrder="RightToLeft"/><Font ss:FontName="Arial" ss:Size="12" ss:Bold="1"/><Interior ss:Color="#DBE7F5" ss:Pattern="Solid"/>' + border + '</Style>' + nl +
            '</Styles>' + nl +
            '<Worksheet ss:Name="' + oraXmlEsc(sheetName) + '">' +
            '<Table ss:ExpandedColumnCount="' + maxCols + '" ss:FullColumns="1">' + colXml.join('') + rowsXml.join('') + '</Table>' +
            '<WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel">' +
            '<DisplayRightToLeft/>' +
            '</WorksheetOptions>' +
            '</Worksheet></Workbook>';
          var blob = new Blob(['\\uFEFF' + xml], { type: 'application/vnd.ms-excel;charset=utf-8' });
          if (typeof window.hypexOpenExcelBlob === 'function') {
            window.hypexOpenExcelBlob(blob, fileBase + '.xls', {
              forceSave: !!(ev && ev.shiftKey),
              skipServerOpen: true
            });
          } else {
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = fileBase + '.xls';
            a.target = '_blank';
            a.rel = 'noopener';
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 120000);
          }
          return;
        }

        var viewBtn = ev.target.closest && ev.target.closest('[data-ora-view]');
        if (viewBtn) {
          var which = viewBtn.getAttribute('data-ora-view') || 'summary';
          if (which === 'invoice-net') which = 'invoice-sum';
          var modeEl = document.getElementById('ora-mode');
          var form = document.getElementById('ora-rep-filter');
          var curMode = modeEl ? String(modeEl.value || '') : '';
          var viewEl = document.getElementById('ora-view');
          if (viewEl) viewEl.value = which;
          if (which === 'all-reps' && curMode !== 'all_oracle' && form) {
            if (modeEl) {
              modeEl.value = 'all_oracle';
              modeEl.setAttribute('data-submit-all-oracle', '1');
            }
            // كل مندوبي Oracle — بدون حصر على تحديد المندوبين الحالي
            form.querySelectorAll('input[name="sales_rep_id"][data-ora-hidden]').forEach(function (n) {
              n.remove();
            });
            try {
              var qElSave = document.getElementById('ora-cust-quick-q');
              sessionStorage.setItem(ORA_UI_STATE_KEY, JSON.stringify({
                view: 'all-reps',
                q: qElSave ? String(qElSave.value || '') : '',
                scroll: (oraScrollEl() && oraScrollEl().scrollTop) || 0,
                ts: Date.now()
              }));
            } catch (eAll) {}
            if (typeof form.requestSubmit === 'function') form.requestSubmit();
            else form.submit();
            return;
          }
          // تفصيلي / فواتير بنود: تحميل عند الطلب فقط
          if ((which === 'detail' || which === 'invoice') && form) {
            var lazyPanel = document.querySelector('.ora-view[data-ora-view-panel="' + which + '"]');
            if (lazyPanel && lazyPanel.getAttribute('data-ora-lazy') === '1') {
              try {
                var qEl2 = document.getElementById('ora-cust-quick-q');
                sessionStorage.setItem(ORA_UI_STATE_KEY, JSON.stringify({
                  view: which,
                  q: qEl2 ? String(qEl2.value || '') : '',
                  scroll: (oraScrollEl() && oraScrollEl().scrollTop) || 0,
                  ts: Date.now()
                }));
              } catch (eLazy) {}
              if (typeof form.requestSubmit === 'function') form.requestSubmit();
              else form.submit();
              return;
            }
          }
          if (which === 'all-reps') {
            var sumPanel = document.querySelector('.ora-view[data-ora-view-panel="summary"]');
            var allPanel = document.querySelector('.ora-view[data-ora-view-panel="all-reps"]');
            if (sumPanel && allPanel && !allPanel.querySelector('.ora-summary-block, .ora-cust-block')) {
              var note = allPanel.querySelector('.ora-all-reps-note');
              allPanel.innerHTML = (note ? note.outerHTML : '') + sumPanel.innerHTML;
            }
          }
          switchOraView(which);
          return;
        }
        var head = ev.target.closest && ev.target.closest('[data-ora-toggle]');
        if (!head) return;
        var id = head.getAttribute('data-ora-toggle');
        var open = head.getAttribute('data-open') === '1';
        head.setAttribute('data-open', open ? '0' : '1');
        document.querySelectorAll('[data-ora-lines="' + id + '"]').forEach(function (tr) {
          tr.hidden = open;
        });
      });
      </script>
    </div>
    ${
      isCatTotalsStandalone || isAllRepsStandalone || isInvoicesStandalone
        ? `<button type="button" class="hx-scroll-fab-btn hx-scroll-fab-btn--top no-print" id="ora-cat-scroll-top" title="إلى أعلى الصفحة" aria-label="إلى أعلى الصفحة" hidden>▲</button>
    <button type="button" class="hx-scroll-fab-btn hx-scroll-fab-btn--bottom no-print" id="ora-cat-scroll-bottom" title="إلى أسفل الصفحة" aria-label="إلى أسفل الصفحة" hidden>▼</button>
    <script>
    (function bindCatScrollFab() {
      var page = document.querySelector('[data-ora-standalone="cat-totals"], [data-ora-standalone="all-reps"], [data-ora-standalone="invoices"]');
      if (!page) return;
      var btnTop = document.getElementById('ora-cat-scroll-top');
      var btnBottom = document.getElementById('ora-cat-scroll-bottom');
      if (!btnTop || !btnBottom || btnTop.dataset.bound === '1') return;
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
        var title = document.querySelector('.hx-ora-screen-title');
        var fabTop = 10;
        if (title) {
          var tr = title.getBoundingClientRect();
          fabTop = Math.max(8, Math.ceil(tr.bottom) + 8);
        }
        document.documentElement.style.setProperty('--ora-imv-fab-top', fabTop + 'px');
        page.style.setProperty('--ora-imv-fab-top', fabTop + 'px');
        var m = metrics();
        var long = m.max > 160;
        var nearTop = m.top <= 12;
        var nearBottom = m.top >= m.max - 12;
        page.classList.toggle('has-scroll-fab', long);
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
    </script>`
        : ''
    }`;

  return res.send(
    ui.salesPage({
      user: req.session.user,
      title: PAGE_TITLE,
      printTitle: PAGE_TITLE,
      bodyHtml: body,
      css: ['/assets/css/report-sales.css'],
      js: ['/assets/js/sales-print.js', '/assets/js/report-sales-table-sort.js'],
    })
  );
  } catch (e) {
    console.error('oracle-rep-items', e);
    return res.status(500).send(
      ui.salesPage({
        user: req.session && req.session.user,
        title: PAGE_TITLE,
        bodyHtml: `<div class="si-stage"><div class="alert alert-error">${esc(
          String((e && e.message) || e || 'خطأ داخلي')
        )}</div><p class="muted"><a href="${esc(BASE)}">العودة للتقرير</a></p></div>`,
        css: ['/assets/css/report-sales.css'],
      })
    );
  }
};
router.get('/sales/reports/oracle-rep-items', guard('report_oracle_rep_item_sales'), oracleRepItemsHandler);
router.post('/sales/reports/oracle-rep-items', guard('report_oracle_rep_item_sales'), oracleRepItemsHandler);

const oracleCatTotalsHandler = (req, res) => {
  req.oracleCatTotalsStandalone = true;
  return oracleRepItemsHandler(req, res);
};
router.get('/sales/reports/oracle-cat-totals', guard('report_oracle_rep_cat_totals'), oracleCatTotalsHandler);
router.post('/sales/reports/oracle-cat-totals', guard('report_oracle_rep_cat_totals'), oracleCatTotalsHandler);

const oracleAllRepsHandler = (req, res) => {
  req.oracleAllRepsStandalone = true;
  return oracleRepItemsHandler(req, res);
};
router.get('/sales/reports/oracle-all-reps', guard('report_oracle_all_reps'), oracleAllRepsHandler);
router.post('/sales/reports/oracle-all-reps', guard('report_oracle_all_reps'), oracleAllRepsHandler);

const oracleInvoicesHandler = (req, res) => {
  req.oracleInvoicesStandalone = true;
  return oracleRepItemsHandler(req, res);
};
router.get('/sales/reports/oracle-invoices', guard('report_oracle_invoices'), oracleInvoicesHandler);
router.post('/sales/reports/oracle-invoices', guard('report_oracle_invoices'), oracleInvoicesHandler);

/* صورة QR المحفوظة من Oracle Forms — لا نكشف مسار القرص للمتصفح */
router.get(
  '/sales/reports/oracle-sales-invoice/qr',
  guard('report_oracle_sales_invoice'),
  (req, res) => {
    const file = oracleInvoiceQrFile(req.query.year, req.query.invoice_no);
    if (!file) return res.status(404).send('QR not found');
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.sendFile(file);
  }
);

/* ═══════════════ فاتورة بيع Oracle — شاشة تقليب بالرقم ═══════════════ */
router.get('/sales/reports/oracle-sales-invoice', guard('report_oracle_sales_invoice'), async (req, res) => {
  const BASE = '/sales/reports/oracle-sales-invoice';
  let invoiceNo = Number(req.query.invoice_no || req.query.v_num || 0) || 0;
  let year = Number(req.query.year || req.query.vyear || 0) || 0;
  const fromRepItems = String(req.query.from || '').trim() === 'ora-rep-items';
  const navAct = String(req.query.nav || '').toLowerCase().trim();
  const hasNav = ['first', 'last', 'prev', 'next'].includes(navAct);
  const uid = Number(req.session.user?.id || 0) || 0;

  let err = '';
  let data = { ok: true, message: '', matches: [], header: null, lines: [], nav: null };
  const payload = { invoice_no: invoiceNo, year };
  if (hasNav) payload.nav = navAct;

  data = await accNative.run('oracle_sales_invoice', uid, payload);
  if (!data || data.ok === false) {
    err = String(data?.error || data?.message || 'تعذر الاتصال بـ Oracle.');
    data = { ok: false, matches: [], header: null, lines: [], nav: null };
  }

  const matches = Array.isArray(data.matches) ? data.matches : [];
  const header = data.header && typeof data.header === 'object' ? data.header : null;
  const lines = Array.isArray(data.lines) ? data.lines : [];
  const nav = data.nav && typeof data.nav === 'object' ? data.nav : {};

  if (header) {
    invoiceNo = Number(header.v_num || invoiceNo) || 0;
    year = Number(header.vyear || year) || 0;
  }
  const qrFile = header ? oracleInvoiceQrFile(year, invoiceNo) : '';
  const qrUrl = `${basePath.ensurePrefixed(BASE)}/qr?year=${year || 0}&invoice_no=${
    invoiceNo || 0
  }`;

  const fromQs = fromRepItems ? '&from=ora-rep-items' : '';
  const hrefKey = (k) =>
    k && k.v_num
      ? `${BASE}?run=1&invoice_no=${Number(k.v_num)}&year=${Number(k.vyear || 0)}${fromQs}`
      : '';
  const hrefNav = (act) =>
    `${BASE}?run=1&nav=${act}&invoice_no=${invoiceNo || 0}&year=${year || 0}${fromQs}`;
  const btn = (href, label, title, disabled) =>
    disabled || !href
      ? `<span class="si-btn si-docno-btn" style="opacity:.35;pointer-events:none" title="${esc(
          title
        )}">${label}</span>`
      : `<a class="si-btn si-docno-btn" href="${esc(href)}" title="${esc(title)}">${label}</a>`;

  let result = '';
  if (err) {
    result = `<p class="si-pill si-pill--lock" style="display:inline-block">${esc(err)}</p>`;
  } else if (matches.length && !header) {
    const rows =
      matches
        .map((m) => {
          const href = hrefKey({ v_num: m.v_num, vyear: m.vyear });
          return `<tr>
            <td class="si-num" dir="ltr">${esc(m.v_num)}</td>
            <td class="si-num" dir="ltr">${esc(m.vyear)}</td>
            <td class="si-num" dir="ltr">${esc(isoToDmy(m.vdate))}</td>
            <td class="si-num" dir="ltr">${esc(m.cust_acc || '—')}</td>
            <td class="si-num" dir="ltr">${esc(m.store)}</td>
            <td class="si-num" dir="ltr">${esc(fmtAmt(m.gross))}</td>
            <td class="no-print"><a class="si-btn" href="${esc(href)}">فتح</a></td>
          </tr>`;
        })
        .join('') || ui.emptyRow(7);
    result = `
      <p class="muted" style="margin-bottom:.6rem">${esc(
        data.message || 'وُجدت عدة فواتير — اختر السنة'
      )}</p>
      ${ui.tableSurface(
        'فواتير بنفس الرقم',
        `${matches.length} فاتورة`,
        ['الرقم', 'السنة', 'التاريخ', 'العميل', 'المستودع', 'الإجمالي', ''],
        rows
      )}`;
  } else if (header) {
    const lineRows =
      lines
        .map(
          (ln, i) => `<tr>
        <td class="si-num" dir="ltr">${i + 1}</td>
        <td class="si-num" dir="ltr">${esc(ln.item || '')}</td>
        <td>${esc(ln.item_name || '—')}</td>
        <td class="si-num" dir="ltr">${esc(ln.cat || '—')}</td>
        <td class="si-num" dir="ltr">${esc(ln.unit_label || (ln.tr_unit ? '1*' + ln.tr_unit : '—'))}</td>
        <td class="si-num" dir="ltr">${esc(fmtAmt(ln.qty))}</td>
        <td class="si-num" dir="ltr">${esc(fmtAmt(ln.bonus))}</td>
        <td class="si-num" dir="ltr">${esc(fmtAmt(ln.sell))}</td>
        <td class="si-num" dir="ltr">${esc(Number(ln.tax_pct || 0))}%</td>
        <td class="si-num" dir="ltr">${esc(fmtAmt(ln.line_gross))}</td>
        <td class="si-num" dir="ltr">${esc(fmtAmt(ln.vou_tax))}</td>
        <td class="si-num no-print" dir="ltr">${esc(ln.batch || '—')}</td>
      </tr>`
        )
        .join('') || ui.emptyRow(12, 'لا بنود');

    const qtySum = lines.reduce((s, ln) => s + Number(ln.qty || 0), 0);
    const bonusSum = lines.reduce((s, ln) => s + Number(ln.bonus || 0), 0);
    const discPct = Number(header.per_disc || 0);
    const discLabel = discPct > 0 ? `الخصم (${(discPct * 100).toFixed(2).replace(/\.?0+$/, '')}%)` : 'الخصم';

    const salesmanTxt =
      header.salesman_no || header.salesman_name
        ? `${esc(header.salesman_no || '')}${
            header.salesman_name ? ' — ' + esc(header.salesman_name) : ''
          }`
        : '—';

    result = `
      <section class="si-surface">
        <div class="si-surface-head">
          <h2>بيانات المستند</h2>
          <span class="si-count">${qrFile ? 'مرسلة للفوترة · QR متوفر' : 'Oracle · MAS.DAILY'}</span>
        </div>
        <div class="ora-doc-head" style="display:flex;gap:1rem;align-items:flex-start;padding:.9rem 1rem">
          <div class="si-meta si-meta--invoice ora-doc-meta" style="flex:1 1 auto;min-width:0;padding:0">
          <label class="si-f si-f--docno">
            <span class="si-f-head">رقم الفاتورة</span>
            <input class="si-field si-field--mono" dir="ltr" readonly
                   value="${esc(header.v_num)} / ${esc(header.vyear)}">
          </label>
          <label class="si-f si-f--date">
            <span class="si-f-head">التاريخ</span>
            <input class="si-field si-field--mono" dir="ltr" readonly
                   value="${esc(isoToDmy(header.vdate))}">
          </label>
          <label class="si-f">
            <span class="si-f-head">المستودع</span>
            <input class="si-field si-field--mono" dir="ltr" readonly value="${esc(header.store)}">
          </label>
          <label class="si-f">
            <span class="si-f-head">رقم العميل</span>
            <input class="si-field si-field--mono" dir="ltr" readonly
                   value="${esc(header.cust_acc || '')}">
          </label>
          <label class="si-f si-f--cust">
            <span class="si-f-head">اسم العميل</span>
            <input class="si-field" readonly value="${esc(header.customer_name || '—')}">
          </label>
          <label class="si-f si-f--cust">
            <span class="si-f-head">البائع</span>
            <input class="si-field" readonly value="${salesmanTxt}">
          </label>
          </div>
          ${
            qrFile
              ? `<figure class="ora-doc-qr" style="flex:0 0 auto;width:126px;margin:0;padding:6px;
                    border:1px solid #dfe4ec;border-radius:10px;background:#fff;text-align:center;
                    box-sizing:border-box">
                  <img src="${esc(qrUrl)}" alt="QR الفاتورة ${esc(invoiceNo)}"
                       width="112" height="112"
                       style="display:block;width:112px;height:112px;margin:0 auto;object-fit:contain">
                  <figcaption style="margin-top:4px;font-size:9px;font-weight:700;color:#64748b;
                      line-height:1.3">رمز الفوترة الإلكتروني</figcaption>
                </figure>`
              : ''
          }
        </div>
      </section>

      <section class="si-surface">
        <div class="si-surface-head">
          <h2>بنود الفاتورة</h2>
          <span class="si-count">${lines.length} بند</span>
        </div>
        <div class="si-table-wrap">
          <table class="si-table ora-doc-lines">
            <thead>
              <tr>
                <th>#</th><th>المادة</th><th>البيان</th><th>الفئة</th><th>الوحدة</th>
                <th>الكمية</th><th>بونص</th><th>السعر</th><th>ض%</th><th>الإجمالي</th><th>الضريبة</th>
                <th class="no-print">التشغيلة</th>
              </tr>
            </thead>
            <tbody>${lineRows}</tbody>
            ${
              lines.length
                ? `<tfoot>
                    <tr class="ora-doc-lines__sum">
                      <td colspan="5">مجموع البنود</td>
                      <td class="si-num" dir="ltr">${esc(fmtAmt(qtySum))}</td>
                      <td class="si-num" dir="ltr">${esc(fmtAmt(bonusSum))}</td>
                      <td></td><td></td>
                      <td class="si-num" dir="ltr">${esc(fmtAmt(header.gross))}</td>
                      <td class="si-num" dir="ltr">${esc(fmtAmt(header.tax_sum))}</td>
                      <td class="no-print"></td>
                    </tr>
                  </tfoot>`
                : ''
            }
          </table>
        </div>
        <div class="ora-doc-foot">
          <div class="ora-doc-note no-print">
            <span class="ora-doc-note__head">بيانات النظام القديم</span>
            <p>فاتورة بيع من Oracle Forms 6i · جدول MAS.DAILY · النوع 9 · للعرض والطباعة فقط.</p>
          </div>
          <table class="ora-doc-totals">
            <tr><th>مجموع الفاتورة</th><td dir="ltr">${esc(fmtAmt(header.gross))}</td></tr>
            <tr><th>${esc(discLabel)}</th><td dir="ltr">${esc(fmtAmt(header.vou_disc))}</td></tr>
            <tr><th>الصافي قبل الضريبة</th><td dir="ltr">${esc(fmtAmt(header.net))}</td></tr>
            <tr><th>قيمة الضريبة</th><td dir="ltr">${esc(fmtAmt(header.tax_sum))}</td></tr>
            <tr class="ora-doc-totals__grand"><th>الإجمالي النهائي</th><td dir="ltr">${esc(
              fmtAmt(header.total)
            )}</td></tr>
          </table>
        </div>
      </section>`;
  } else {
    result = `<p class="si-pill si-pill--lock" style="display:inline-block">${esc(
      data.message || 'لا توجد فواتير بيع في Oracle'
    )}</p>`;
  }

  const toolbar = `
    <form class="ora-nav no-print" method="get" action="${BASE}" id="ora-inv-nav-form">
      <input type="hidden" name="run" value="1">
      <div class="ora-nav__group ora-nav__group--no">
        <span class="ora-nav__lab">رقم الفاتورة</span>
        <div class="ora-nav__row" dir="ltr">
          ${btn(hrefNav('first'), '«', 'أول فاتورة', false)}
          ${btn(nav.prev ? hrefKey(nav.prev) : hrefNav('prev'), '‹', 'السابق', !nav.prev && !!header)}
          <input class="ora-nav__no" type="text" name="invoice_no"
                 id="ora_inv_no" value="${invoiceNo || ''}"
                 inputmode="numeric" dir="ltr" placeholder="رقم" autocomplete="off"
                 title="اكتب الرقم ثم Enter · الأسهم للتقليب">
          ${btn(nav.next ? hrefKey(nav.next) : hrefNav('next'), '›', 'التالي', !nav.next && !!header)}
          ${btn(hrefNav('last'), '»', 'آخر فاتورة', false)}
        </div>
      </div>
      <div class="ora-nav__group">
        <span class="ora-nav__lab">السنة</span>
        <input class="ora-nav__year" type="text" name="year" id="ora_inv_year"
               value="${year || ''}"
               inputmode="numeric" dir="ltr" placeholder="كل السنوات" autocomplete="off">
      </div>
      <div class="ora-nav__group">
        <span class="ora-nav__lab" aria-hidden="true">&nbsp;</span>
        <button class="ora-nav__go" type="submit">عرض الفاتورة</button>
      </div>
      <p class="ora-nav__hint">
        <kbd>Enter</kbd> عرض · <kbd>←</kbd> سابق · <kbd>→</kbd> تالي · <kbd>Home</kbd> أول · <kbd>End</kbd> آخر
      </p>
    </form>
    <style>
      .ora-nav{display:flex;flex-wrap:wrap;gap:.7rem 1.1rem;align-items:flex-end;
        margin-bottom:1rem;padding:.85rem 1rem;border:1px solid #e2e8f0;border-radius:14px;
        background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.05)}
      .ora-nav__group{display:flex;flex-direction:column;gap:.32rem}
      .ora-nav__lab{font-size:.7rem;font-weight:800;letter-spacing:.05em;color:#64748b;
        text-transform:uppercase}
      .ora-nav__row{display:flex;align-items:center;gap:.3rem;padding:.2rem;border-radius:11px;
        background:#f1f5f9;border:1px solid #e2e8f0}
      .ora-nav .si-docno-btn{display:inline-flex;align-items:center;justify-content:center;
        min-width:2.1rem;height:2.1rem;padding:0;font-weight:800;font-size:1rem;line-height:1;
        border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#0369a1;
        text-decoration:none;transition:.15s}
      .ora-nav .si-docno-btn:hover{background:#0369a1;color:#fff;border-color:#0369a1}
      .ora-nav__no,.ora-nav__year{height:2.1rem;border:1px solid #cbd5e1;border-radius:8px;
        padding:.2rem .5rem;font-family:var(--si-mono,ui-monospace,Consolas,monospace);
        background:#fff;box-sizing:border-box}
      .ora-nav__no{width:8rem;text-align:center;font-weight:800;font-size:1.05rem;color:#0f172a}
      .ora-nav__no:focus,.ora-nav__year:focus{outline:none;border-color:#0369a1;
        box-shadow:0 0 0 3px rgba(3,105,161,.15)}
      .ora-nav__year{width:7.5rem;text-align:center;font-weight:700}
      .ora-nav__go{height:2.1rem;padding:0 1.3rem;border:0;border-radius:9px;cursor:pointer;
        font-weight:800;font-size:.9rem;color:#fff;
        background:linear-gradient(180deg,#0ea5e9,#0369a1);box-shadow:0 1px 3px rgba(3,105,161,.35)}
      .ora-nav__go:hover{filter:brightness(1.06)}
      .ora-nav__hint{flex:1 1 100%;margin:0;font-size:.76rem;color:#94a3b8;
        display:flex;flex-wrap:wrap;gap:.35rem;align-items:center}
      .ora-nav__hint kbd{font-family:inherit;font-size:.72rem;font-weight:700;color:#475569;
        background:#f1f5f9;border:1px solid #e2e8f0;border-radius:5px;padding:.05rem .35rem}
      .ora-doc-meta .si-field[readonly]{background:rgba(15,23,42,.03);cursor:default}
      .ora-doc-lines tfoot .ora-doc-lines__sum td{background:rgba(15,23,42,.05);font-weight:800}
      .ora-doc-foot{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;
        gap:1rem;padding:1rem 1.1rem 1.15rem}
      .ora-doc-note{flex:1 1 16rem;min-width:14rem}
      .ora-doc-note__head{font-size:.72rem;font-weight:800;letter-spacing:.04em;color:#5c6578;
        text-transform:uppercase}
      .ora-doc-note p{margin:.35rem 0 0;font-size:.82rem;color:#7b8494;line-height:1.5}
      .ora-doc-totals{border-collapse:collapse;font-size:.9rem;min-width:19rem;
        border:1px solid #cfd7e3 !important}
      .ora-doc-totals th,.ora-doc-totals td{border:1px solid #dfe4ec !important;padding:.34rem .8rem}
      .ora-doc-totals th{background:#eef1f6 !important;text-align:right;font-weight:600;
        color:#43506b;white-space:nowrap}
      .ora-doc-totals td{text-align:left;font-weight:700;min-width:8rem;
        font-variant-numeric:tabular-nums}
      .ora-doc-totals__grand th,.ora-doc-totals__grand td{background:#e3e9fb !important;
        font-weight:800;font-size:.98rem;color:#1f2a44}
      @media print{
        .ora-doc-lines tfoot{display:table-footer-group}
        .ora-doc-head,.ora-doc-qr,.ora-doc-foot,.ora-doc-totals{page-break-inside:avoid}
      }
      @media(max-width:720px){
        .ora-doc-head{flex-wrap:wrap}
      }
    </style>
    <script>
    (function(){
      var form=document.getElementById('ora-inv-nav-form');
      var noEl=document.getElementById('ora_inv_no');
      var yearEl=document.getElementById('ora_inv_year');
      if(!form||!noEl) return;
      var base=${JSON.stringify(
        basePath.ensurePrefixed(BASE) + '?run=1' + (fromRepItems ? '&from=ora-rep-items' : '')
      )};
      var curNo=${invoiceNo || 0};
      var curYear=${year || 0};
      var yearTouched=false;
      if(yearEl){ yearEl.addEventListener('input',function(){ yearTouched=true; }); }
      function digits(v){ return String(v||'').replace(/[^0-9]/g,''); }
      function goNav(act){
        location.href=base+'&nav='+act+'&invoice_no='+encodeURIComponent(curNo||0)
          +'&year='+encodeURIComponent(curYear||0);
      }
      function show(){
        var n=digits(noEl.value);
        if(!n){ goNav('last'); return; }
        var y=digits(yearEl?yearEl.value:'');
        if(Number(n)!==curNo && !yearTouched){ y=''; }
        location.href=base+'&invoice_no='+encodeURIComponent(n)+(y?'&year='+encodeURIComponent(y):'');
      }
      form.addEventListener('submit',function(e){ e.preventDefault(); show(); });
      noEl.addEventListener('keydown',function(e){
        if(e.key==='Enter'){ e.preventDefault(); show(); }
        else if(e.key==='ArrowLeft'||e.key==='ArrowUp'){ e.preventDefault(); goNav('prev'); }
        else if(e.key==='ArrowRight'||e.key==='ArrowDown'){ e.preventDefault(); goNav('next'); }
        else if(e.key==='Home'){ e.preventDefault(); goNav('first'); }
        else if(e.key==='End'){ e.preventDefault(); goNav('last'); }
      });
      if(yearEl){
        yearEl.addEventListener('keydown',function(e){
          if(e.key==='Enter'){ e.preventDefault(); show(); }
        });
      }
      try{ noEl.focus(); noEl.select(); }catch(err){}
    })();
    </script>`;

  const titleLine = header ? `فاتورة ${invoiceNo} / ${year}` : 'فاتورة بيع Oracle';

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.send(
    ui.salesPage({
      user: req.session.user,
      title: header ? `فاتورة Oracle ${invoiceNo}` : 'فاتورة بيع Oracle',
      activePath: BASE,
      css: ['/assets/css/customer-order-doc.css'],
      bodyHtml: `
        <div class="si-stage">
          <header class="si-hero">
            <div class="si-brand-lockup">
              <div class="si-brand-text">
                <p class="si-kicker">Hypex Sales · Oracle</p>
                <h1>${esc(titleLine)}</h1>
                <div class="si-hero-badge">
                  <span class="si-pill si-pill--lock">النظام القديم — قراءة فقط</span>
                </div>
              </div>
            </div>
            <div class="si-hero-actions">
              ${ui.siPrintBtnHtml('طباعة')}
              ${
                fromRepItems
                  ? '<a class="si-btn si-btn--primary no-print" href="/sales/reports/oracle-rep-items?run=1">رجوع للتقرير</a>'
                  : ''
              }
              <a class="si-btn no-print" href="/sales/invoices/new">فاتورة مبيعات</a>
              <a class="si-btn no-print" href="/sales">لوحة المبيعات</a>
            </div>
          </header>

          ${toolbar}
          <div class="si-print-area">${result}</div>
        </div>`,
    })
  );
});

router.use(require('./oracleItemMovesRoutes'));

module.exports = router;
