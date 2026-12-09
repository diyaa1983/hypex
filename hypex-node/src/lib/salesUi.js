'use strict';

const { esc, fmtAmt, fmtUnitPrice, isoToDmy, isoToDmyHm, todayIso } = require('../lib/html');
const { renderApp, phpUrl, embedUrl, getRequestPath } = require('../lib/layout');
const { resolvePath } = require('../lib/screenMap');
const { salesCatalog } = require('../sales/catalog');

const SALES_CSS = [
  '/assets/css/sales-2027.css',
  '/assets/css/customer-order-ora.css',
  '/assets/css/hypex-ora-global.css',
];

const {
  BACK_ICON_SVG,
  PRINT_ICON_SVG,
  PDF_ICON_SVG,
  EXCEL_ICON_SVG,
  LIST_ICON_SVG,
  backAction,
  printAction,
  pdfAction,
  excelAction,
  listAction,
  backLinkHtml,
  printBtnHtml,
  siPrintBtnHtml,
  siPdfBtnHtml,
  siExcelBtnHtml,
  siListLinkHtml,
  siBackLinkHtml,
  siExportBarHtml,
  heroActionHtml,
} = require('./toolbarIcons');

/** إزالة ذكر Node/Node.js من العناوين الفرعية والنصوص التسويقية */
function stripNodeMarketing(text) {
  if (!text || typeof text !== 'string') return '';
  const hadNode = /\bNode(\.js)?\b/i.test(text);
  let s = text.replace(/\s*·\s*Node(\.js)?\.?\s*$/gi, '').trim();
  const parts = s.split(/\s*[—–]\s*/).filter(Boolean);
  const kept = parts
    .filter((p) => !/\bNode(\.js)?\b/i.test(p))
    .map((p) => p.replace(/\s*(?:داخل|على|من|في|واجهة)\s+Node(\.js)?/gi, '').trim())
    .filter(Boolean);
  s = kept.join(' — ').replace(/\s{2,}/g, ' ').trim();
  if (hadNode && /^(?:قائمة|جميع)\s+\S+$/u.test(s)) return '';
  return s;
}

function ensureOraBodyClass(bodyClass) {
  let bc = String(bodyClass || 'si-2027 co-ora-body').trim();
  if (!/\bsi-2027\b/.test(bc)) bc = `si-2027 ${bc}`.trim();
  if (!/\bco-ora-body\b/.test(bc)) bc = `${bc} co-ora-body`.trim();
  return bc;
}

function mergeOraCss(css) {
  const list = Array.isArray(css) ? [...css] : [];
  const out = [...SALES_CSS];
  for (const c of list) {
    if (!c) continue;
    if (out.includes(c)) continue;
    out.push(c);
  }
  return out;
}

function salesPage({
  user,
  title,
  bodyHtml,
  js = [],
  css = [],
  activePath = '',
  screenCode = '',
  printTitle = '',
  bodyClass = 'si-2027 co-ora-body',
}) {
  let printJs = js.includes('/assets/js/sales-print.js') ? js : [...js, '/assets/js/sales-print.js'];
  if (!printJs.some((j) => String(j).indexOf('report-filter-float.js') !== -1)) {
    printJs = [...printJs, '/assets/js/report-filter-float.js'];
  }
  if (!printJs.some((j) => String(j).indexOf('report-entity-modal.js') !== -1)) {
    printJs = [...printJs, '/assets/js/report-entity-modal.js'];
  }
  const path = String(activePath || getRequestPath() || '').trim();
  let code = String(screenCode || '').trim();
  if (!code && path) {
    try {
      const sc = resolvePath(path);
      if (sc && sc.r) code = String(sc.r);
    } catch (_) {}
  }
  return renderApp({
    user,
    title,
    bodyHtml,
    bodyClass: ensureOraBodyClass(bodyClass),
    mainClass: 'main si-main',
    css: mergeOraCss(css),
    js: printJs,
    activePath: path,
    screenCode: code,
    printChrome: true,
    printTitle: printTitle || title,
  });
}


/** اي شاشة فيها طباعة تحصل تلقائيا على زر PDF — ترتيب الشريط: قائمة · طباعة · Excel · PDF */
function withAutoPdfActions(actions) {
  const list = Array.isArray(actions) ? actions.filter(Boolean) : [];
  const isExport = (a) =>
    a &&
    (a.icon === 'list' ||
      a.icon === 'print' ||
      a.icon === 'excel' ||
      a.icon === 'pdf' ||
      a.print ||
      a.pdf ||
      a.excel);
  const exports = list.filter(isExport);
  const others = list.filter((a) => !isExport(a));
  const pick = (pred) => exports.find(pred);
  const ordered = [];
  const listAct = pick((a) => a.icon === 'list');
  const printAct = pick((a) => a.icon === 'print' || a.print);
  const excelAct = pick((a) => a.icon === 'excel' || a.excel);
  let pdfAct = pick((a) => a.icon === 'pdf' || a.pdf);
  if (printAct && !pdfAct) pdfAct = pdfAction();
  if (listAct) ordered.push(listAct);
  if (printAct) ordered.push(printAct);
  if (excelAct) ordered.push(excelAct);
  if (pdfAct) ordered.push(pdfAct);
  // أي أيقونات تصدير أخرى غير المصنّفة
  exports.forEach((a) => {
    if (!ordered.includes(a) && a !== pdfAct) ordered.push(a);
  });
  return [...others, ...ordered];
}

function hero(opts) {
  const {
    mark = '',
    kicker = '',
    title,
    subtitle = '',
    actions = [],
  } = opts;
  const cleanKickerRaw = stripNodeMarketing(kicker);
  const cleanKicker =
    /\bNode(\.js)?\b/i.test(kicker) && /^Hypex\b/i.test(cleanKickerRaw) ? '' : cleanKickerRaw;
  const cleanSubtitle = stripNodeMarketing(subtitle);
  const acts = withAutoPdfActions(actions)
    .map((a) => {
      if (a.icon === 'back' || a.icon === 'print' || a.icon === 'pdf' || a.icon === 'excel' || a.icon === 'list') {
        const cls = a.primary ? 'si-btn si-btn--primary' : a.ghost ? 'si-btn si-btn--ghost' : 'si-btn';
        const iconHtml = heroActionHtml(a, cls);
        if (iconHtml) return iconHtml;
      }
      const cls = a.primary ? 'si-btn si-btn--primary' : a.ghost ? 'si-btn si-btn--ghost' : 'si-btn';
      if (a.onclick || a.print || a.pdf || a.excel) {
        if (a.pdf) {
          return heroActionHtml({ icon: 'pdf', label: a.label || 'PDF' }, cls);
        }
        if (a.excel) {
          return heroActionHtml({ icon: 'excel', label: a.label || 'Excel', id: a.id }, cls);
        }
        if (a.print) {
          return heroActionHtml({ icon: 'print', label: a.label || 'طباعة' }, cls);
        }
        return `<button type="button" class="${cls} no-print" data-print="1">${esc(a.label)}</button>`;
      }
      // زر إرسال لنموذج في الصفحة (form="…") — يسمح بوضع أزرار الحفظ في الترويسة
      if (a.submit) {
        const formAttr = a.form ? ` form="${esc(a.form)}"` : '';
        const nameAttr = a.name ? ` name="${esc(a.name)}" value="${esc(a.value ?? '')}"` : '';
        const titleAttr = a.title ? ` title="${esc(a.title)}"` : '';
        const confirmAttr = a.confirm
          ? ` onclick="return confirm(${JSON.stringify(String(a.confirm))})"`
          : '';
        const dangerCls = a.danger ? ' si-btn--danger' : '';
        return `<button type="submit" class="${cls}${dangerCls} no-print"${formAttr}${nameAttr}${titleAttr}${confirmAttr}${
          a.hxSave ? ' data-hx-save="1"' : ''
        }>${esc(a.label)}</button>`;
      }
      const target = a.external ? ' target="_blank" rel="noopener"' : '';
      const extraCls = a.className ? ` ${a.className}` : '';
      return `<a class="${cls}${extraCls}${a.external || a.ghost ? ' no-print' : ' no-print'}" href="${esc(a.href || '#')}"${target}>${esc(a.label)}</a>`;
    })
    .join('');
  const markHtml = mark
    ? `<div class="si-brand-mark" aria-hidden="true">${esc(mark)}</div>`
    : '';
  const kickerHtml = cleanKicker ? `<p class="si-kicker">${esc(cleanKicker)}</p>` : '';
  // العناوين فقط — بدون نصوص تسويقية/إرشادية افتراضية
  // اجمع أيقونات التصدير في شريط واحد بنفس شكل شاشات الطباعة
  const exportRe = /class="[^"]*si-btn--export[^"]*"/;
  const actParts = acts ? acts.split(/(?=<button|<a )/).filter(Boolean) : [];
  const exportParts = [];
  const otherParts = [];
  actParts.forEach((chunk) => {
    if (exportRe.test(chunk)) exportParts.push(chunk);
    else otherParts.push(chunk);
  });
  const exportBar = exportParts.length
    ? `<div class="si-export-bar no-print" role="group" aria-label="طباعة وتصدير">${exportParts.join('')}</div>`
    : '';
  const actsHtml = `${otherParts.join('')}${exportBar}`;
  return `
    <header class="si-hero">
      <div class="si-brand-lockup">
        ${markHtml}
        <div class="si-brand-text">
          ${kickerHtml}
          <h1>${esc(title)}</h1>
          ${cleanSubtitle ? `<p class="si-hero-sub">${esc(cleanSubtitle)}</p>` : ''}
        </div>
      </div>
      <div class="si-hero-actions">${actsHtml}</div>
    </header>`;
}

function railSearch(action, q, hidden = {}) {
  const hiddens = Object.entries(hidden)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('');
  return `
    <div class="si-rail">
      <form class="si-search" method="get" action="${esc(action)}" style="max-width:100%;margin:0;flex:1">
        ${hiddens}
        <input type="search" name="q" value="${esc(q || '')}" placeholder="بحث…" autocomplete="off">
        <button class="si-btn si-btn--primary" type="submit">بحث</button>
      </form>
    </div>`;
}

function dateFilters(action, from, to, extra = '') {
  const f = from || monthStart();
  const t = to || todayIso();
  return `
    <div class="si-rail no-print">
      <form class="si-search" method="get" action="${esc(action)}" style="max-width:100%;margin:0;display:flex;flex-wrap:wrap;gap:.4rem;align-items:center">
        <label style="display:flex;align-items:center;gap:.35rem;font-size:.8rem;font-weight:700;color:#5c6578">من
          <input class="si-field si-field--mono" type="date" name="from" value="${esc(f)}" style="min-height:2.1rem;width:auto" title="يوم-شهر-سنة">
        </label>
        <label style="display:flex;align-items:center;gap:.35rem;font-size:.8rem;font-weight:700;color:#5c6578">إلى
          <input class="si-field si-field--mono" type="date" name="to" value="${esc(t)}" style="min-height:2.1rem;width:auto" title="يوم-شهر-سنة">
        </label>
        ${extra}
        <button class="si-btn si-btn--primary" type="submit">عرض</button>
        <div class="si-export-bar no-print" role="group" aria-label="طباعة وتصدير">
          ${siPrintBtnHtml('طباعة')}
          ${siPdfBtnHtml('PDF')}
        </div>
      </form>
    </div>
    <div class="si-print-meta print-only">
      <strong>الفترة:</strong> <span dir="ltr">${esc(isoToDmy(f))}</span> — <span dir="ltr">${esc(isoToDmy(t))}</span>
      · طُبع: <span class="si-print-when" dir="ltr"></span>
    </div>`;
}

function monthStart() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

function tableSurface(title, countLabel, headers, rowsHtml, tableClass = 'si-table', wrapClass = '') {
  const th = headers
    .map((h) => {
      if (h && typeof h === 'object') {
        const cls = h.className ? ` class="${esc(String(h.className))}"` : '';
        let extra = '';
        if (h.dataSort) extra += ` data-sort="${esc(String(h.dataSort))}"`;
        if (h.dataSortType) extra += ` data-sort-type="${esc(String(h.dataSortType))}"`;
        if (h.title) extra += ` title="${esc(String(h.title))}"`;
        if (h.attrs) extra += ` ${String(h.attrs)}`;
        return `<th${cls}${extra}>${esc(h.label == null ? '' : h.label)}</th>`;
      }
      return `<th>${esc(h)}</th>`;
    })
    .join('');
  const cls = String(tableClass || 'si-table').trim() || 'si-table';
  return `
    <section class="si-surface">
      <div class="si-surface-head">
        <h2>${esc(title)}</h2>
        <span class="si-count">${esc(countLabel)}</span>
      </div>
      <div class="si-table-wrap${wrapClass ? ` ${esc(wrapClass)}` : ''}">
        <table class="${esc(cls)}">
          <thead><tr>${th}</tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </section>`;
}

function emptyRow(cols, msg = 'لا توجد بيانات') {
  return `<tr><td colspan="${cols}" class="empty">${esc(msg)}</td></tr>`;
}

function statusPill(kind, text) {
  const cls =
    kind === 'ok' ? 'si-pill si-pill--live' : kind === 'lock' ? 'si-pill si-pill--lock' : 'si-pill si-pill--wait';
  return `<span class="${cls}">${esc(text)}</span>`;
}

function hubTiles(userCan, user, catalog = salesCatalog) {
  const { permCodeFromNavItem } = require('./routePermissions');
  return catalog
    .map((g) => {
      const tiles = g.items
        .filter((it) => {
          if (user.is_admin) return true;
          if (!it.r && !it.code) return true;
          const code = permCodeFromNavItem(it);
          return code !== '' && userCan(user, code);
        })
        .map(
          (it) => `
          <a class="si-tile" href="${esc(it.path)}">
            <span class="si-tile-ico">${esc(it.icon)}</span>
            <span class="si-tile-label">${esc(it.label)}</span>
            <span class="si-tile-kind">${esc(it.kind)}</span>
          </a>`
        )
        .join('');
      if (!tiles) return '';
      return `
        <section class="si-surface" style="margin-top:.85rem">
          <div class="si-surface-head"><h2>${esc(g.title)}</h2></div>
          <div class="si-tiles">${tiles}</div>
        </section>`;
    })
    .join('');
}

function bridgeCard(title, phpRoute, desc, backHref = '/sales', backLabel = 'عودة') {
  return `
    <section class="si-surface">
      <div class="si-surface-head">
        <h2>${esc(title)}</h2>
        <a class="si-btn si-btn--icon no-print" href="${esc(backHref)}" aria-label="${esc(backLabel)}" title="${esc(backLabel)}">${BACK_ICON_SVG}</a>
      </div>
      <div style="padding:1rem 1.1rem 1.25rem">
        <p style="margin:0 0 .75rem;color:#5c6578;font-size:.9rem;line-height:1.5">${esc(stripNodeMarketing(desc))}</p>
        <a class="si-btn si-btn--primary" href="/embed/${encodeURIComponent(phpRoute)}">فتح الشاشة</a>
      </div>
    </section>`;
}

/** لم يعد يضمّن PHP — يوجّه إلى /embed */
function phpEmbedBlock(phpRoute, title = '') {
  return `<div class="si-surface" style="padding:1rem"><a class="si-btn si-btn--primary" href="/embed/${encodeURIComponent(
    phpRoute
  )}">${esc(title || phpRoute)}</a></div>`;
}

/** أعمدة جدول بنود فاتورة البيع / طلب شراء العميل — العروض في sales-2027.css */
function linesColgroup() {
  return `<colgroup>
    <col class="co-c-idx"><col class="co-c-sku"><col class="co-c-code"><col class="co-c-name"><col class="co-c-unit">
    <col class="co-c-qty"><col class="co-c-extra"><col class="co-c-price"><col class="co-c-disc">
    <col class="co-c-tax"><col class="co-c-net"><col class="co-c-total"><col class="co-c-del">
  </colgroup>`;
}

/** أعمدة جدول بنود طلب شراء العميل (ك/ق منفصلة في الرأس) */
function coLinesColgroup() {
  return `<colgroup>
    <col class="co-c-idx"><col class="co-c-sku"><col class="co-c-code"><col class="co-c-name"><col class="co-c-unit">
    <col class="co-c-qty-k"><col class="co-c-qty-q"><col class="co-c-extra-k"><col class="co-c-extra-q">
    <col class="co-c-price-k"><col class="co-c-price-q"><col class="co-c-disc">
    <col class="co-c-tax"><col class="co-c-net"><col class="co-c-total"><col class="co-c-del">
  </colgroup>`;
}

/**
 * رابط كشف حساب Oracle التفصيلي داخل Node — بدل رابط PHP الذي يطلب تسجيل دخول منفصل.
 * يرجع '' إن كان العميل غير محدد أو المستخدم بلا صلاحية التقرير (فيُخفى الزر).
 */
function oracleStatementUrl(user, customerId, data = {}) {
  const auth = require('../auth');
  const basePath = require('./basePath');
  const cid = Number(customerId) || 0;
  if (cid < 1 || !user) return '';
  if (!user.is_admin && !auth.userCan(user, 'report_oracle_customer_statement')) return '';
  const qs = new URLSearchParams({ customer_id: String(cid), run: '1' });
  if (data.from) qs.set('from', String(data.from));
  if (data.to) qs.set('to', String(data.to));
  if (data.account) qs.set('account_no', String(data.account));
  return basePath.ensurePrefixed('/accounting/reports/oracle-statement?' + qs.toString());
}

module.exports = {
  salesPage,
  ensureOraBodyClass,
  mergeOraCss,
  oracleStatementUrl,
  linesColgroup,
  coLinesColgroup,
  hero,
  railSearch,
  dateFilters,
  tableSurface,
  emptyRow,
  statusPill,
  hubTiles,
  bridgeCard,
  phpEmbedBlock,
  fmtAmt,
  fmtUnitPrice,
  isoToDmy,
  isoToDmyHm,
  esc,
  phpUrl,
  embedUrl,
  todayIso,
  monthStart,
  SALES_CSS,
  BACK_ICON_SVG,
  PRINT_ICON_SVG,
  PDF_ICON_SVG,
  EXCEL_ICON_SVG,
  LIST_ICON_SVG,
  backAction,
  printAction,
  pdfAction,
  excelAction,
  listAction,
  backLinkHtml,
  printBtnHtml,
  siPrintBtnHtml,
  siPdfBtnHtml,
  siExcelBtnHtml,
  siListLinkHtml,
  siBackLinkHtml,
  siExportBarHtml,
};
