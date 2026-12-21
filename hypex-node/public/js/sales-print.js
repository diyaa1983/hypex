/**
 * طباعة Node 2027
 * - sheet: طباعة الصفحة كما هي (فواتير — ترتيب DOM محفوظ)
 * - iframe: ترويسة + محتوى منفصل (التقارير)
 * - شعار أكبر في الترويسة + علامة مائية على كل الطباعات
 */
(function () {
  'use strict';

  var LOGO_MAX = 120;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function baseUrl(path) {
    var b =
      typeof window.__HYPEX_BASE__ === 'string' && window.__HYPEX_BASE__
        ? window.__HYPEX_BASE__
        : '';
    if (b === '/') b = '';
    if (b && b.charAt(b.length - 1) === '/') b = b.slice(0, -1);
    if (!path || path.charAt(0) !== '/') path = '/' + (path || '');
    // لا تضاعف /hypex إذا كان rewriteJs أو المتصفح سبق وأضافه
    if (b && (path === b || path.indexOf(b + '/') === 0)) return path;
    return (b || '') + path;
  }

  function brandFromDom() {
    var b = document.body || {};
    var wm = b.getAttribute('data-hx-watermark');
    return {
      company: b.getAttribute('data-hx-company') || 'Hypex',
      logo: b.getAttribute('data-hx-logo') || '',
      user: b.getAttribute('data-hx-user') || '—',
      title: b.getAttribute('data-hx-print-title') || document.title || 'تقرير',
      watermarkEnabled: wm !== '0' && wm !== 'false',
    };
  }

  function watermarkHtml(logo) {
    var src = String(logo || '').trim();
    if (!src) return '';
    return (
      '<div class="hx-logo-wm" aria-hidden="true">' +
      '<img src="' +
      esc(src) +
      '" alt="">' +
      '</div>'
    );
  }

  function ensureWatermarkOnPage(logo, enabled) {
    if (enabled === false) {
      document.querySelectorAll('.hx-logo-wm').forEach(function (el) {
        el.remove();
      });
      return;
    }
    var src = String(logo || '').trim();
    if (!src) return;
    var shells = document.querySelectorAll(
      '.hx-doc-sheet, .hx-print-content, .si-print-area, .ora-stmt'
    );
    if (!shells.length) shells = [document.body];
    shells.forEach(function (el) {
      if (!el || el.querySelector('.hx-logo-wm')) return;
      var style = window.getComputedStyle(el);
      if (style.position === 'static') el.style.position = 'relative';
      var wrap = document.createElement('div');
      wrap.className = 'hx-logo-wm hx-logo-wm--sheet';
      wrap.setAttribute('aria-hidden', 'true');
      wrap.innerHTML = '<img src="' + esc(src) + '" alt="">';
      el.insertBefore(wrap, el.firstChild);
    });
  }

  function fetchBrandThen(cb) {
    var fallback = brandFromDom();
    var url = baseUrl('/api/print-brand');
    fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('brand http ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (data && data.ok) {
          if (data.companyName) fallback.company = String(data.companyName);
          if (data.logoUrl != null) fallback.logo = String(data.logoUrl || '');
          if (data.watermarkEnabled != null) {
            fallback.watermarkEnabled = !!data.watermarkEnabled;
          }
          if (document.body) {
            document.body.setAttribute('data-hx-company', fallback.company);
            document.body.setAttribute(
              'data-hx-watermark',
              fallback.watermarkEnabled ? '1' : '0'
            );
            if (fallback.logo) document.body.setAttribute('data-hx-logo', fallback.logo);
            else document.body.removeAttribute('data-hx-logo');
          }
        }
        cb(fallback);
      })
      .catch(function () {
        cb(fallback);
      });
  }

  function stampNow() {
    var now = new Date();
    var pad = function (n) {
      return String(n).padStart(2, '0');
    };
    return (
      pad(now.getDate()) +
      '-' +
      pad(now.getMonth() + 1) +
      '-' +
      now.getFullYear() +
      ' ' +
      pad(now.getHours()) +
      ':' +
      pad(now.getMinutes())
    );
  }

  function moveTotalsToTableEnd(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('table').forEach(function (table) {
      // جداول فواتير الطباعة: لا تُضف صف إجمالي داخل الجدول
      if (table.classList && table.classList.contains('inv-print-table')) return;
      var tf = table.tFoot || table.querySelector('tfoot');
      if (!tf) return;
      var tb =
        (table.tBodies && table.tBodies[table.tBodies.length - 1]) || null;
      if (!tb) {
        tb = document.createElement('tbody');
        table.appendChild(tb);
      }
      Array.prototype.slice.call(tf.querySelectorAll('tr')).forEach(function (tr) {
        tr.classList.add('hx-print-total-row');
        tb.appendChild(tr);
      });
      tf.remove();
    });
  }

  /** مجاميع فاتورة المبيعات دائماً بعد جدول البنود */
  function ensureInvoiceTotalsAfterTable(root) {
    if (!root || !root.querySelector) return;
    var scope = root.querySelector
      ? root.querySelector('.inv-print-doc, .ora-stmt') || root
      : root;
    if (!scope.querySelector) return;
    var lines = scope.querySelector('.inv-print-lines, .ora-stmt-body');
    var totals = scope.querySelector('.inv-print-totals');
    if (lines && totals && lines.parentNode) {
      lines.parentNode.appendChild(totals);
    }
    scope.querySelectorAll('.inv-print-table tr.hx-print-total-row').forEach(function (tr) {
      tr.remove();
    });
  }

  function layoutOraImvTablesForPrint(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('.ora-imv-tables').forEach(function (wrap) {
      var nodes = Array.prototype.filter.call(wrap.children || [], function (el) {
        if (!el || !el.classList) return false;
        return el.classList.contains('ora-imv-cat-block') || el.classList.contains('ora-imv-rep-head');
      });
      if (!nodes.length) return;
      while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
      var prevWasTable = false;
      nodes.forEach(function (node) {
        var isHead = node.classList.contains('ora-imv-rep-head');
        var isTable = node.classList.contains('ora-imv-cat-block');
        if (prevWasTable && (isHead || isTable)) {
          var spacer = document.createElement('div');
          spacer.className = 'ora-imv-print-gap';
          spacer.setAttribute('aria-hidden', 'true');
          wrap.appendChild(spacer);
        }
        if (isTable) {
          node.classList.add('ora-imv-print-stack');
          node.style.width = '100%';
          node.style.maxWidth = '100%';
          node.style.margin = '0';
          node.style.overflow = 'visible';
        }
        if (isHead) {
          node.style.display = 'block';
          node.style.width = '100%';
          node.style.margin = '8px 0 4px';
        }
        wrap.appendChild(node);
        prevWasTable = isTable;
      });
    });
  }

  function getContentHtml() {
    var area =
      document.querySelector('.si-print-area') ||
      document.querySelector('.ora-stmt') ||
      document.querySelector('.hx-print-content') ||
      document.querySelector('main');
    if (!area) return '';
    var clone = area.cloneNode(true);
    clone
      .querySelectorAll(
        '.no-print, .si-rail, .ora-filters, script, style, .si-hero, .sidebar, .hx-doc-bar, .hx-doc-head, .hx-logo-wm,' +
          '.ora-report-chrome-spacer, .ora-report-sticky-chrome, .ora-tools, .ora-pick-bar, .ora-pick-foot,' +
          '.ora-year-note, .ora-cat-diff-toggle, .ora-report-sticky-note, .ora-legend-note, .ora-cat-qty-head .muted, .ora-doc-note'
      )
      .forEach(function (el) {
        el.remove();
      });
    /* أنماط الشاشة (fixed/zoom/height) لا تصلح للطباعة/PDF */
    clone.querySelectorAll('.ora-summary-block.is-collapsed').forEach(function (el) {
      el.classList.remove('is-collapsed');
    });
    clone.querySelectorAll('[style]').forEach(function (el) {
      var s = el.getAttribute('style') || '';
      if (
        !/position\s*:\s*fixed|height\s*:\s*\d|overflow\s*:\s*auto|zoom\s*:|transform\s*:/i.test(s)
      ) {
        return;
      }
      el.style.position = 'static';
      el.style.top = '';
      el.style.left = '';
      el.style.right = '';
      el.style.bottom = '';
      el.style.height = 'auto';
      el.style.maxHeight = 'none';
      el.style.overflow = 'visible';
      el.style.zoom = '';
      el.style.transform = '';
      el.style.transformOrigin = '';
      el.style.width = '';
      el.style.minWidth = '';
    });
    clone.querySelectorAll('.ora-year-zoom-wrap, .ora-portrait-wrap').forEach(function (el) {
      el.style.zoom = '';
      el.style.transform = '';
      el.style.width = '100%';
      el.style.overflow = 'visible';
    });
    ensureInvoiceTotalsAfterTable(clone);
    moveTotalsToTableEnd(clone);
    layoutOraImvTablesForPrint(clone);
    /* حقول القراءة فقط → نص ثابت ليطابق شكل الطباعة في PDF/wkhtml */
    clone.querySelectorAll('input.si-field, .si-field[readonly]').forEach(function (inp) {
      var d = document.createElement('div');
      d.className = String(inp.className || 'si-field') + ' si-field--printval';
      var dir = inp.getAttribute('dir');
      if (dir) d.setAttribute('dir', dir);
      d.textContent = inp.value != null ? String(inp.value) : String(inp.textContent || '');
      if (inp.parentNode) inp.parentNode.replaceChild(d, inp);
    });
    return clone.innerHTML;
  }

  function buildHeader(b) {
    var logo =
      b.logo !== ''
        ? '<img class="hx-print-logo" src="' +
          esc(b.logo) +
          '" alt="" width="' +
          LOGO_MAX +
          '" height="' +
          LOGO_MAX +
          '" style="display:block;max-width:' +
          LOGO_MAX +
          'px;max-height:' +
          LOGO_MAX +
          'px;width:auto;height:auto;object-fit:contain">'
        : '<span style="display:inline-flex;align-items:center;justify-content:center;width:56px;height:56px;border:1px solid #333;font:800 22px Arial,sans-serif">H</span>';

    return (
      '<header class="hx-print-head" style="margin:0 0 12px 0;padding:0 0 10px 0;border-bottom:1px solid #222">' +
      '<div style="display:flex;direction:ltr;align-items:center;justify-content:space-between;width:100%;gap:16px">' +
      '<div style="flex:0 0 auto;max-width:140px;max-height:120px;overflow:visible">' +
      logo +
      '</div>' +
      '<div dir="rtl" style="flex:1 1 auto;text-align:right;font:800 16pt/1.3 Arial,Helvetica,sans-serif;color:#0f172a">' +
      esc(b.company) +
      '</div>' +
      '</div>' +
      '<div style="text-align:center;font:700 12pt/1.3 Arial,Helvetica,sans-serif;margin-top:10px;color:#1e293b">' +
      esc(b.title) +
      '</div>' +
      '</header>'
    );
  }

  /** تاريخ الطباعة + اسم المستخدم — أسفل الصفحة بخط صغير */
  function buildPrintFoot(b, when) {
    var userPart =
      b.user && b.user !== '—'
        ? ' · ' + esc(b.user)
        : '';
    return (
      '<footer class="hx-print-foot" dir="rtl">' +
      'طُبع <span dir="ltr">' +
      esc(when) +
      '</span>' +
      userPart +
      '</footer>'
    );
  }

  function oraYearComparePrintCss() {
    return (
      /* كتل المندوب أطول من صفحة — avoid يسبب صفحة أولى فارغة في Chrome */
      '.ora-cust-block,.ora-summary-block,.ora-cat-totals-only,.ora-grand-final-block{margin:0 0 7px;page-break-inside:auto;break-inside:auto}' +
      '.si-table-wrap,.ora-portrait-wrap,.ora-rep-body{page-break-inside:auto;break-inside:auto}' +
      '.ora-cust-head{margin:0 0 3px;padding:2px 0;border:0;background:transparent!important;background-image:none!important;page-break-after:avoid;break-after:avoid;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-rep{font:800 10pt Arial,Helvetica,sans-serif;margin:0 0 2px;color:#000!important}' +
      '.ora-who{display:none!important}' +
      '.ora-year-note,.ora-legend-note,.ora-cat-qty-head .muted,.ora-cat-diff-toggle,.ora-pick-bar,.ora-pick-foot,.ora-tools,' +
      '.ora-cust-pick-lab,.ora-rep-pick-lab,.ora-rep-toggle,.ora-rep-cust-hint,' +
      'tr.ora-pick-sum,.ora-report-sticky-note,.ora-report-chrome-spacer{display:none!important}' +
      '.ora-summary-block.is-collapsed .ora-rep-body{display:block!important}' +
      'table.ora-summary-pick,table.ora-year-compare,table.ora-portrait-table{' +
      'width:100%!important;border-collapse:collapse!important;table-layout:auto!important;font-size:7.5pt!important}' +
      'table.ora-summary-pick th,table.ora-summary-pick td,' +
      'table.ora-year-compare th,table.ora-year-compare td{' +
      'border:1px solid #64748b!important;padding:2px 3px!important;vertical-align:middle!important;color:#000!important;' +
      'white-space:nowrap;overflow:visible;text-overflow:clip;line-height:1.2}' +
      'table.ora-summary-pick thead th,table.ora-year-compare thead th{' +
      'background:#c5d6ea!important;font-weight:800;text-align:center;color:#000!important;font-size:7pt!important}' +
      '.ora-cat-title{display:block;font-weight:800;margin:0 0 2px;color:#000;font-size:7pt}' +
      '.ora-yhead{display:flex!important;flex-wrap:nowrap!important;align-items:center;justify-content:center;gap:2px;margin-top:1px}' +
      '.ora-yhead-y{display:inline-block;padding:1px 3px;background:#e8eef8;border-radius:2px;font-size:6.5pt;font-weight:800;color:#000;min-width:0}' +
      '.ora-yhead-diff{background:#bfdbfe}' +
      '.ora-ystack{display:inline-flex!important;flex-direction:row!important;flex-wrap:nowrap!important;align-items:center;gap:2px;white-space:nowrap;max-width:none}' +
      '.ora-yline{display:inline-flex!important;flex-direction:row!important;align-items:center;justify-content:center;' +
      'padding:1px 3px;border:1px solid #cbd5e1;border-radius:2px;background:#f8fafc;min-width:0!important}' +
      '.ora-yval{font-size:7.5pt!important;font-weight:800;color:#000!important;font-variant-numeric:tabular-nums}' +
      '.ora-ydiff{background:#eff6ff;border-color:#93c5fd}' +
      'table.ora-year-compare:not(.is-show-cat-diff) .ora-cat-diff,' +
      'table.ora-year-compare:not(.is-show-cat-diff) .ora-cat-diff-head{display:none!important}' +
      'tr.ora-sum-row:nth-child(odd) td{background:#fff!important;color:#000!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'tr.ora-sum-row:nth-child(even) td{background:#f3f6fa!important;color:#000!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'tr.ora-cust-final td{background:#e8eef5!important;font-weight:800;color:#000!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'table.ora-summary-pick thead th,table.ora-year-compare thead th,table.ora-portrait-table thead th{' +
      'background:#c5d6ea!important;color:#000!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'td.ora-cust-name,.ora-cust-name{white-space:normal!important;max-width:34mm;font-size:7pt!important;color:#000!important;font-weight:700}' +
      'td.ora-cat-years,td.ora-total-years{white-space:nowrap!important}' +
      '.ora-grand,.ora-rep-total{margin:3px 0 6px;padding:3px 5px;border:1px solid #cbd5e1;font:800 8pt Arial,Helvetica,sans-serif;color:#000;background:#eef2f7}' +
      '.ora-cust-label{color:#000!important}'
    );
  }

  function tableCss(landscape) {
    var pageRule =
      '@page{size:A4 ' +
      (landscape ? 'landscape' : 'portrait') +
      ';margin:' +
      (landscape ? '5mm 5mm 7mm 5mm' : '10mm 8mm 10mm 8mm') +
      ';@bottom-center{content:counter(page) "/" counter(pages);font-family:Arial,Helvetica,sans-serif;font-size:8pt;font-weight:700;color:#0f172a}}';
    var repTable =
      landscape
        ? 'table{width:100%;border-collapse:collapse;font-size:7.5pt;table-layout:auto}' +
          'th,td{border:1px solid #64748b;padding:2px 3px;vertical-align:middle;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.25}' +
          'th{background:#e2e8f0;font-weight:800;text-align:center}' +
          '.si-col-timing,.si-col-status,.si-col-scope{overflow:visible;text-overflow:clip}' +
          '.si-ts-compact{display:inline-block;white-space:nowrap;direction:ltr;unicode-bidi:isolate;font-variant-numeric:tabular-nums}' +
          '.si-pill{display:inline-flex;white-space:nowrap;padding:1px 4px;border-radius:4px;font-size:7pt;font-weight:700}' +
          '.si-pill--live{background:#dcfce7;color:#166534}' +
          '.si-pill--wait{background:#fef3c7;color:#92400e}' +
          '.si-pill--lock{background:#fee2e2;color:#991b1b}' +
          '.si-rep-group-row td{background:#e2e8f0;font-weight:800;text-align:right;overflow:visible}' +
          '.muted{color:#64748b;font-size:7pt}'
        : 'table{width:100%;border-collapse:collapse;font-size:9pt}' +
          'th,td{border:1px solid #334155;padding:3px 4px;vertical-align:top}';
    return (
      pageRule +
      'html,body{margin:0;padding:0;direction:rtl;font:10pt Arial,Helvetica,sans-serif;color:#000;background:#fff;' +
      'height:auto!important;min-height:0!important;overflow:visible!important;position:relative}' +
      repTable +
      oraYearComparePrintCss() +
      'th{background:#e2e8f0;font-weight:800}' +
      '.cust-list-print .si-table-wrap,.cust-list-print .cust-list-scroll{max-height:none!important;height:auto!important;overflow:visible!important}' +      '.cust-list-print .no-print table th:last-child,.cust-list-print .no-print table td:last-child{display:none!important}' +      '.cust-list-print tr[hidden]{display:none!important}' +      '.cust-list-print table{width:100%;border-collapse:collapse;font-size:8pt}' +      '.cust-list-print th,.cust-list-print td{border:1px solid #94a3b8;padding:3px 4px}' +
      '.cust-list-print-by-rep .cust-list-rep-block{margin:0 0 12px;page-break-inside:avoid;break-inside:avoid}' +
      '.cust-list-print-by-rep .si-surface-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin:0 0 4px;padding:3px 0;border-bottom:1px solid #64748b}' +
      '.cust-list-print-by-rep .si-surface-head h2{margin:0;font:800 10pt Arial,Helvetica,sans-serif;color:#0f172a}' +
      '.cust-list-print-by-rep .si-count{font:700 8pt Arial,Helvetica,sans-serif;color:#334155}' +
      '.cust-list-print-by-rep .si-table-wrap{overflow:visible!important;height:auto!important;max-height:none!important}' +            /* أعمار الذمم Oracle — نفس ألوان مجاميع المندوبين */ +
      '.ora-aging-head,.ora-aging-cust-title{background:linear-gradient(90deg,#dbe7f5 0%,#f8fafc 70%)!important;border:1px solid #94a3b8!important;border-right:4px solid #1a4480!important;padding:6px 8px!important;margin:0!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-aging-who{font:800 11pt Arial,Helvetica,sans-serif;color:#0f172a;margin:0 0 2px}' +
      '.ora-aging-print-meta{font:700 8.5pt Arial,Helvetica,sans-serif;color:#000;margin:0}' +
      '.ora-aging-block{border:1px solid #94a3b8;margin:0 0 8px;overflow:hidden}' +
      '.ora-aging-table thead th,.ora-aging-table th.ora-vhead{background:#1e3a5f!important;color:#fff!important;border:1px solid #334155!important;font-weight:800;font-size:10pt!important;padding:4px 5px!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-aging-table td{font-size:10.5pt!important;padding:4px 5px!important}' +
      '.ora-aging-table tbody tr:nth-child(odd) td{background:#fff!important;color:#000!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-aging-table tbody tr:nth-child(even) td{background:#f8fafc!important;color:#000!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-aging-table tfoot td,.ora-aging-table tr.ora-aging-total td{background:#eef2f7!important;font-weight:800;font-size:10.5pt!important;color:#000!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-aging-table td.ora-aging-cust{font-weight:700;text-align:right;white-space:nowrap!important;overflow:hidden;text-overflow:ellipsis}' +
      '.ora-aging-table{table-layout:fixed!important;width:100%!important;font:700 10.5pt/1.3 Arial,Helvetica,sans-serif!important}.ora-aging-table col.ora-aging-seq{width:1.5rem!important}.ora-aging-table col.ora-aging-cust{width:36%!important}.ora-aging-table col.ora-aging-rep{width:11%!important}.ora-aging-table th.ora-aging-seq,.ora-aging-table td.ora-aging-seq{width:1.6rem!important;max-width:1.6rem!important;min-width:1.6rem!important;padding:2px!important;white-space:nowrap;text-align:center;overflow:hidden}' +
      'thead{display:table-header-group}' +
      'tfoot{display:table-row-group}' +
      'tbody{display:table-row-group}' +
      'tr{page-break-inside:avoid;break-inside:avoid}' +
      'tr.hx-print-total-row,tr.ora-foot,tfoot tr{font-weight:800;background:#f1f5f9}' +
      'tr.hx-print-total-row td,tr.ora-foot td{border-top:2px solid #0f172a}' +
      '.empty,.muted{color:#64748b}' +
      '.ora-stmt-head,.inv-print-meta{display:block;margin:0 0 10px;padding:0 0 8px;border-bottom:1px solid #ccc}' +
      '.ora-stmt-head__party{margin:0 0 4px;text-align:right}' +
      '.ora-stmt-name{font:800 12pt Arial,Helvetica,sans-serif;margin:2px 0}' +
      '.ora-stmt-rep{font:600 9pt Arial,Helvetica,sans-serif;margin:2px 0 0;color:#222}' +
      '.ora-stmt-rep .ora-stmt-label{font-weight:700;color:#555}' +
      '.ora-stmt-count{font:700 9pt Arial,Helvetica,sans-serif;margin:2px 0 0;color:#222}' +
      '.ora-stmt-kicker{display:none!important}' +
      '.ora-stmt-head__period{text-align:center;font:700 9.5pt Arial,Helvetica,sans-serif;margin:6px 0 0}' +
      '.ora-stmt-meta{font-size:9pt;color:#334155;margin:2px 0 0}' +
      '.hx-print-foot{margin:2px 0 0;padding:0;border:0;font:500 6pt Arial,Helvetica,sans-serif;color:#94a3b8;text-align:left;direction:rtl;' +
      'page-break-before:avoid!important;break-before:avoid-page!important;page-break-after:avoid!important;break-after:avoid-page!important}' +
      '.hx-print-doc{page-break-after:avoid!important;break-after:avoid-page!important}' +
      '.hx-print-doc .si-table-wrap:last-of-type,.hx-print-doc table:last-of-type{page-break-after:avoid!important}' +
      'tfoot tr.si-total,tr.si-total{page-break-after:avoid!important;break-after:avoid-page!important}' +
      '.inv-print-lines{display:block;margin:0 0 8px}' +
      '.inv-print-totals,.ora-stmt-totals.inv-print-totals{display:table!important;width:100%;table-layout:fixed;border-collapse:separate;border-spacing:6px 0;margin:12px 0 0!important;page-break-inside:avoid}' +
      '.inv-print-totals>.ora-stat,.ora-stmt-totals.inv-print-totals>.ora-stat{display:table-cell!important;width:33%;vertical-align:top;border:1px solid #cbd5e1;padding:4px 6px;background:#fff}' +
      '.ora-stat{border:1px solid #cbd5e1;padding:4px 6px;background:#fff}' +
      '.ora-stat span{display:block;font-size:7.5pt;color:#64748b;font-weight:700}' +
      '.ora-stat strong{display:block;font-size:9pt;font-weight:800;font-variant-numeric:tabular-nums}' +
      '.ora-stat--balance{background:#e0f2fe!important;border:2px solid #0369a1!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-stat--balance span,.ora-stat--balance strong{color:#0c4a6e!important}' +
      '.ora-stmt-cheques{margin-top:10px;padding:6px 0 4px;border-top:1px dashed #000;border-bottom:1px dashed #000;background:transparent;color:#000}' +
      '.ora-stmt-cheques__title{margin:0 0 6px;font:800 10pt Arial,Helvetica,sans-serif;text-decoration:underline;text-align:right;color:#000;border:0}' +
      '.ora-stmt-chq-wrap{max-width:420px}' +
      '.ora-stmt-chq-table{width:100%;max-width:420px;border-collapse:collapse;table-layout:fixed;font:800 9pt Arial,Helvetica,sans-serif;color:#000}' +
      '.ora-stmt-chq-table th,.ora-stmt-chq-table td{border:0!important;background:transparent!important;font-weight:800!important;color:#000!important;padding:1px 4px;text-align:right}' +
      '.ora-stmt-chq-table thead th{text-decoration:underline;padding-bottom:4px;white-space:nowrap}' +
      '.ora-stmt-chq-table td.col-money,.ora-stmt-chq-table th.col-money{text-align:left}' +
      '.ora-stmt-chq-table td.col-chq-date,.ora-stmt-chq-table td.col-chq-recv,.ora-stmt-chq-table td[dir="ltr"]{white-space:nowrap}' +
      '.ora-stmt-chq-table tfoot .ora-stmt-chq-total td{border-top:1px dashed #000!important;text-decoration:underline;padding-top:5px}' +
      '.ora-stmt-chq-table tfoot strong{font-weight:800;text-decoration:underline}' +
      /* تخطيط فاتورة Oracle متوافق مع wkhtmltopdf (بدون grid) */ +
      '.ora-doc-head{display:table!important;width:100%;table-layout:fixed;border-collapse:separate;border-spacing:8px 0;padding:6px!important;box-sizing:border-box}' +
      '.ora-doc-meta{display:table-cell!important;width:auto;vertical-align:top}' +
      '.ora-doc-meta .si-f{display:inline-block!important;width:32%;vertical-align:top;box-sizing:border-box;padding:0 4px 6px 0;margin:0}' +
      '.ora-doc-meta .si-f--cust{width:48%!important}' +
      '.ora-doc-meta .si-f--docno,.ora-doc-meta .si-f--date{width:32%!important}' +
      '.ora-doc-meta .si-f-head{display:block;font:700 7pt Arial,Helvetica,sans-serif;color:#64748b;margin:0 0 1px}' +
      '.ora-doc-meta .si-field,.ora-doc-meta .si-field--printval{display:block;border:0!important;border-bottom:1px solid #94a3b8!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;padding:2px 0!important;margin:0;font:800 9pt Arial,Helvetica,sans-serif!important;color:#0f172a!important;width:100%;text-align:right;min-height:1.1em}' +
      '.ora-doc-qr{display:table-cell!important;width:110px!important;vertical-align:top;padding:4px!important;border:1px solid #94a3b8!important;background:#fff;text-align:center}' +
      '.ora-doc-qr img{width:96px!important;height:96px!important;display:block;margin:0 auto}' +
      '.ora-doc-qr figcaption{font-size:6.5pt!important;margin-top:2px!important;color:#64748b}' +
      '.ora-doc-foot{display:block!important;width:100%;padding:8px 10px;box-sizing:border-box;text-align:left}' +
      '.ora-doc-note{display:none!important}' +
      '.ora-doc-note__head{display:none!important}' +
      
      '.ora-doc-totals{display:table!important;border-collapse:collapse;font-size:9pt;min-width:17rem;float:none;margin:0 0 0 auto;border:1px solid #cfd7e3!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-doc-foot .ora-doc-totals{display:table!important}' +
      '.ora-doc-totals th,.ora-doc-totals td{border:1px solid #dfe4ec!important;padding:3px 8px}' +
      '.ora-doc-totals th{background:#eef1f6!important;text-align:right;font-weight:600;color:#43506b;white-space:nowrap}' +
      '.ora-doc-totals td{text-align:left;font-weight:700;min-width:7rem;font-variant-numeric:tabular-nums}' +
      '.ora-doc-totals__grand th,.ora-doc-totals__grand td{background:#e3e9fb!important;font-weight:800;color:#1f2a44}' +
      '.ora-doc-lines th{background:#e2e8f0!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-doc-lines tfoot .ora-doc-lines__sum td{background:#f1f5f9!important;font-weight:800}' +
      '.si-surface,.ora-stmt-body,.inv-print-lines{border:1px solid #bbb;padding:0;margin:0 0 8px;overflow:visible!important}' +
      '.si-surface-head{padding:4px 6px;border-bottom:1px solid #ccc;font-weight:700}' +
      '.si-table-wrap,.ora-stmt,.hx-print-doc,.inv-print-doc{overflow:visible!important;position:relative}' +
      /* absolute وليس fixed — fixed+inset:0 يسبب صفحة فارغة أولى في Chromium */
      '.hx-logo-wm{display:none!important}' +
      '.hx-print-doc{padding-bottom:0;margin:0;position:relative;z-index:1;page-break-before:auto;break-before:auto}' +
      '.hx-print-head{page-break-after:avoid;break-after:avoid;page-break-inside:avoid;position:relative;z-index:1;margin:0 0 8px}' +
      '.si-hero,.sidebar,.no-print,.si-rail,.ora-filters,.si-btn{display:none!important}' +
      /* كشف حركات مادة: كل فئة جدول كامل العرض في الطباعة/PDF لتجنّب فراغ الصفحات */ +
      '.ora-imv-tables{display:block!important;width:100%!important;margin:0!important;padding:0!important}' +
      '.ora-imv-rep-head{display:block!important;visibility:visible!important;width:100%!important;margin:10px 0 6px!important;padding:5px 8px!important;font:800 12pt Arial,Helvetica,sans-serif!important;color:#0f172a!important;background:#dbe7f5!important;border:1px solid #94a3b8!important;border-right:4px solid #1a4480!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;page-break-after:avoid;break-after:avoid}' +
      '.ora-imv-print-gap{height:10px!important;margin:0!important;padding:0!important;border:0!important;page-break-inside:avoid;break-inside:avoid}' +
      '.ora-imv-cat-block,.ora-imv-print-stack,.ora-imv-result .ora-imv-cat-block.si-table-wrap{display:block!important;width:100%!important;max-width:100%!important;margin:0!important;overflow:visible!important;border:1px solid #334155!important;box-sizing:border-box!important;page-break-inside:auto!important;break-inside:auto!important}' +
      '.ora-imv-table{width:100%!important;max-width:100%!important;table-layout:auto!important;border-collapse:collapse!important;font-size:7.5pt!important;page-break-inside:auto!important}' +
      '.ora-imv-table thead{display:table-header-group!important}' +
      '.ora-imv-table tfoot{display:table-row-group!important}' +
      '.ora-imv-table tr{page-break-inside:avoid;break-inside:avoid}' +
      '.ora-imv-table th,.ora-imv-table td{font-size:7.5pt!important;padding:2px 3px!important;white-space:nowrap!important;border:1px solid #64748b!important;vertical-align:middle!important}' +
      '.ora-imv-table td.ora-imv-bc,.ora-imv-table th[data-sort="barcode"]{white-space:nowrap!important;word-break:keep-all!important}' +
      '.ora-imv-table td.ora-imv-name,.ora-imv-table th[data-sort="name"]{white-space:normal!important;max-width:42mm;overflow-wrap:anywhere}' +
      '.ora-imv-table thead tr.ora-imv-cat-banner th{background:#1e3a5f!important;color:#fff!important;font-size:9pt!important;font-weight:800!important;text-align:center!important;white-space:normal!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-imv-table thead tr:not(.ora-imv-cat-banner) th{background:#d8e0ea!important;color:#0f172a!important;font-weight:800!important;text-align:center!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.ora-imv-table tfoot tr.si-total th{background:#eef2f7!important;font-weight:800!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.print-only{display:block!important}' +
      'img.hx-print-logo,.hx-print-head img{width:96px!important;max-width:110px!important;max-height:96px!important;height:auto!important;object-fit:contain!important}'
    );
  }

  function isRepReportContent(content) {
    return /si-report-visits|si-report-tours/.test(String(content || ''));
  }

  function wantsLandscapePrint(content) {
    var c = String(content || '');
    if (
      /si-report-visits|si-report-tours|si-report-detailed|data-hx-print-landscape|ora-year-compare|ora-summary-pick|report_oracle_rep_item_sales|report_oracle_rep_cat_totals|report_oracle_all_reps|report_oracle_invoices|report_oracle_item_moves|report_oracle_receivables_aging|ora-aging-print|ora-aging-table|cust-list-print/.test(
        c
      )
    ) {
      return true;
    }
    var p = String(window.location.pathname || '');
    if (/\/sales-reps\/reports\/(visits|tours)/.test(p)) return true;
    if (/\/sales\/reports\/detailed/.test(p)) return true;
    if (/\/sales\/reports\/oracle-rep-items/.test(p)) return true;
    if (/\/sales\/reports\/oracle-cat-totals/.test(p)) return true;
    if (/\/sales\/reports\/oracle-all-reps/.test(p)) return true;
    if (/\/sales\/reports\/oracle-invoices/.test(p)) return true;
    if (/\/sales\/reports\/oracle-item-moves/.test(p)) return true;
    if (/\/accounting\/reports\/oracle-receivables-aging/.test(p)) return true;
    if (/\/customers\/list/.test(p)) return true;
    if (/\/accounting\/reports\/oracle_receivables_aging/.test(p)) return true;
    return !!document.querySelector(
      '.si-report-visits, .si-report-tours, [data-hx-print-landscape="1"], [data-report-route="report_oracle_rep_item_sales"], [data-report-route="report_oracle_rep_cat_totals"], [data-report-route="report_oracle_all_reps"], [data-report-route="report_oracle_invoices"], [data-report-route="report_oracle_item_moves"], [data-report-route="report_oracle_receivables_aging"], .ora-aging-print'
    );
  }

  function buildHtml(content, b) {
    var when = stampNow();
    var landscape = wantsLandscapePrint(content);
    return (
      '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
      '<title>' +
      esc(b.title) +
      '</title><style>' +
      tableCss(landscape) +
      '</style></head><body>' +
      '' + /* علامة مائية معطّلة في الطباعة/PDF */
      buildHeader(b) +
      '<div class="hx-print-doc">' +
      content +
      buildPrintFoot(b, when) +
      '</div>' +
      '</body></html>'
    );
  }

  function runStandalonePrint() {
    var content = getContentHtml();
    if (!content || !String(content).replace(/\s+/g, '')) {
      window.alert('لا يوجد محتوى للطباعة.');
      return;
    }

    fetchBrandThen(function (b) {
      var html = buildHtml(content, b);
      var frame = document.getElementById('hx-print-frame');
      if (frame) frame.remove();
      frame = document.createElement('iframe');
      frame.id = 'hx-print-frame';
      frame.setAttribute('title', 'print');
      frame.style.cssText =
        'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none';
      document.body.appendChild(frame);

      var win = frame.contentWindow;
      var doc = win.document;
      doc.open();
      doc.write(html);
      doc.close();

      var printed = false;
      function doPrint() {
        if (printed) return;
        printed = true;
        try {
          win.focus();
          win.print();
        } catch (e) {
          window.print();
        }
        setTimeout(function () {
          try {
            frame.remove();
          } catch (err) {
            /* ignore */
          }
        }, 1500);
      }

      var imgs = doc.images ? Array.prototype.slice.call(doc.images) : [];
      if (!imgs.length) {
        setTimeout(doPrint, 50);
        return;
      }
      var left = imgs.length;
      var done = function () {
        left -= 1;
        if (left <= 0) setTimeout(doPrint, 30);
      };
      imgs.forEach(function (img) {
        if (img.complete) done();
        else {
          img.onload = done;
          img.onerror = done;
        }
      });
      setTimeout(doPrint, 2500);
    });
  }

  function isSheetMode() {
    return document.body && document.body.getAttribute('data-hx-print-mode') === 'sheet';
  }

  /** طباعة صفحة الفاتورة كما تظهر — المجاميع تبقى تحت الجدول */
  function printCurrentSheet() {
    ensureInvoiceTotalsAfterTable(document);
    ensureWatermarkOnPage(brandFromDom().logo, false);
    try {
      window.focus();
      window.print();
    } catch (e) {
      /* ignore */
    }
  }

  function runPrint() {
    if (isSheetMode()) {
      printCurrentSheet();
      return;
    }
    // تقارير Oracle الأفقية: نفس محرك PDF ثم فتح حوار الطباعة — يطابق تصميم التحويل إلى PDF
    var usePdfPrint = !!document.querySelector(
      '[data-hx-print-landscape="1"], [data-report-route^="report_oracle"], .ora-rep-items-chrome, .ora-imv-page, .ora-summary-pick, .ora-year-compare'
    );
    if (usePdfPrint) {
      runPdfExport({ autoPrint: true });
      return;
    }
    runStandalonePrint();
  }


  function escapeRegExp(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function decodeHtmlAttrUrl(url) {
    return String(url || '')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/g, "'");
  }

  function liveImgDataUrl(src) {
    var want = decodeHtmlAttrUrl(src);
    var wantPath = '';
    var wantSearch = '';
    try {
      var wu = new URL(want, window.location.href);
      wantPath = wu.pathname;
      wantSearch = wu.search;
    } catch (e0) {
      wantPath = want.split('?')[0];
      wantSearch = want.indexOf('?') >= 0 ? '?' + want.split('?').slice(1).join('?') : '';
    }
    var imgs = document.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (!img || !img.complete || !(img.naturalWidth > 0)) continue;
      var attr = decodeHtmlAttrUrl(img.getAttribute('src') || '');
      var cur = img.currentSrc || img.src || '';
      var match = attr === want;
      if (!match) {
        try {
          var cu = new URL(cur, window.location.href);
          match = cu.pathname === wantPath && cu.search === wantSearch;
        } catch (e1) {
          match = false;
        }
      }
      if (!match) continue;
      try {
        var canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        return canvas.toDataURL('image/png');
      } catch (e2) {
        /* tainted canvas — جرّب fetch */
      }
    }
    return null;
  }

  /** تضمين الصور (QR/شعار) كـ data URL قبل إرسال HTML لـ wkhtmltopdf */
  function inlineImagesForPdf(html) {
    var srcs = [];
    String(html || '').replace(/\ssrc=(["'])([^"']+)\1/gi, function (_m, _q, url) {
      if (!url || /^data:/i.test(url) || /^blob:/i.test(url)) return;
      if (srcs.indexOf(url) < 0) srcs.push(url);
    });
    if (!srcs.length) return Promise.resolve(String(html || ''));

    return Promise.all(
      srcs.map(function (url) {
        var fromLive = liveImgDataUrl(url);
        if (fromLive) return Promise.resolve({ url: url, data: fromLive });

        var decoded = decodeHtmlAttrUrl(url);
        var abs = decoded;
        try {
          abs = new URL(decoded, window.location.href).href;
        } catch (e) {
          /* keep */
        }
        return fetch(abs, { credentials: 'same-origin', cache: 'force-cache' })
          .then(function (r) {
            if (!r.ok) throw new Error('img ' + r.status);
            return r.blob();
          })
          .then(function (blob) {
            return new Promise(function (resolve) {
              var fr = new FileReader();
              fr.onload = function () {
                resolve({ url: url, data: fr.result });
              };
              fr.onerror = function () {
                resolve(null);
              };
              fr.readAsDataURL(blob);
            });
          })
          .catch(function () {
            return null;
          });
      })
    ).then(function (items) {
      var out = String(html || '');
      items.forEach(function (it) {
        if (!it || !it.data) return;
        var re = new RegExp('(\\ssrc=["\'])' + escapeRegExp(it.url) + '(["\'])', 'gi');
        out = out.replace(re, '$1' + it.data + '$2');
      });
      return out;
    });
  }

  var _hxPdfObjectUrl = null;

  function closePdfViewer() {
    var ov = document.getElementById('hx-pdf-viewer');
    if (ov) ov.remove();
    if (_hxPdfObjectUrl) {
      try { URL.revokeObjectURL(_hxPdfObjectUrl); } catch (e) { /* ignore */ }
      _hxPdfObjectUrl = null;
    }
  }

  /** عرض PDF في نفس التبويب مع طباعة / إغلاق */
  function showPdfInPage(blob, fileName, autoPrint) {
    closePdfViewer();
    var url = URL.createObjectURL(blob);
    _hxPdfObjectUrl = url;
    var ov = document.createElement('div');
    ov.id = 'hx-pdf-viewer';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'معاينة PDF');
    ov.style.cssText =
      'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,.55);display:flex;flex-direction:column;' +
      'font-family:Arial,Helvetica,sans-serif';
    var bar = document.createElement('div');
    bar.className = 'no-print';
    bar.style.cssText =
      'flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:8px;' +
      'padding:10px 14px;background:#0f172a;color:#fff;direction:rtl';
    var title = document.createElement('div');
    title.textContent = fileName || 'document.pdf';
    title.style.cssText = 'font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    var actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;flex:0 0 auto';
    function mkBtn(label, primary) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText =
        'cursor:pointer;border:0;border-radius:8px;padding:8px 14px;font-weight:800;font-size:13px;' +
        (primary ? 'background:#0ea5e9;color:#fff;' : 'background:#334155;color:#fff;');
      return b;
    }
    var btnPrint = mkBtn('طباعة', true);
    var btnClose = mkBtn('إغلاق', false);
    var btnDl = mkBtn('تنزيل', false);
    btnPrint.addEventListener('click', function () {
      var frame = document.getElementById('hx-pdf-frame');
      try {
        if (frame && frame.contentWindow) {
          frame.contentWindow.focus();
          frame.contentWindow.print();
          return;
        }
      } catch (e) { /* ignore */ }
      // طباعة عبر iframe مخفي في نفس الصفحة (بدون تاب جديد)
      var ghost = document.getElementById('hx-pdf-print-ghost');
      if (ghost) ghost.remove();
      ghost = document.createElement('iframe');
      ghost.id = 'hx-pdf-print-ghost';
      ghost.src = url;
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none';
      document.body.appendChild(ghost);
      var done = false;
      function doGhostPrint() {
        if (done) return;
        done = true;
        try {
          ghost.contentWindow.focus();
          ghost.contentWindow.print();
        } catch (e2) { /* ignore */ }
        setTimeout(function () {
          try { ghost.remove(); } catch (e3) { /* ignore */ }
        }, 2000);
      }
      ghost.onload = function () {
        setTimeout(doGhostPrint, 400);
      };
      setTimeout(doGhostPrint, 1500);
    });
    btnClose.addEventListener('click', closePdfViewer);
    btnDl.addEventListener('click', function () {
      var a = document.createElement('a');
      a.href = url;
      a.download = fileName || 'document.pdf';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    actions.appendChild(btnPrint);
    actions.appendChild(btnDl);
    actions.appendChild(btnClose);
    bar.appendChild(title);
    bar.appendChild(actions);
    var frame = document.createElement('iframe');
    frame.id = 'hx-pdf-frame';
    frame.title = 'PDF';
    frame.src = url;
    frame.style.cssText = 'flex:1 1 auto;width:100%;border:0;background:#525659';
    ov.appendChild(bar);
    ov.appendChild(frame);
    document.body.appendChild(ov);
    document.addEventListener('keydown', function onEsc(ev) {
      if (ev.key === 'Escape') {
        document.removeEventListener('keydown', onEsc);
        closePdfViewer();
      }
    });
    if (autoPrint) {
      setTimeout(function () {
        try { btnPrint.click(); } catch (e) { /* ignore */ }
      }, 900);
    }
  }

  function runPdfExport(opts) {
    opts = opts || {};
    var content = getContentHtml();
    if (!content || !String(content).replace(/\s+/g, '')) {
      window.alert('لا يوجد محتوى للطباعة.');
      return;
    }
    fetchBrandThen(function (b) {
      var html = buildHtml(content, Object.assign({}, b, { watermarkEnabled: false }));
      var landscape = wantsLandscapePrint(content);
      var title = (b && b.title) || document.title || 'report';
      var safeName = String(title).replace(/[^\w\u0600-\u06FF.-]+/g, '_').slice(0, 80) || 'report';
      var btn = document.querySelector(opts.autoPrint ? '.si-btn--print, [data-print]' : '.si-btn--pdf, [data-pdf]') || document.querySelector('.si-btn--pdf, [data-pdf], .si-btn--print, [data-print]');
      var prev = btn ? btn.getAttribute('aria-busy') : null;
      if (btn) {
        btn.setAttribute('aria-busy', '1');
        btn.disabled = true;
      }
      inlineImagesForPdf(html)
        .catch(function () {
          return html;
        })
        .then(function (readyHtml) {
      fetch(baseUrl('/api/print/pdf'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/pdf, application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: readyHtml, landscape: landscape, filename: safeName + '.pdf' }),
      })
        .then(function (r) {
          var ct = String(r.headers.get('content-type') || '');
          if (!r.ok) {
            return r
              .text()
              .then(function (t) {
                var j = null;
                try { j = JSON.parse(t); } catch (e) { /* ignore */ }
                var msg = (j && (j.error || j.message)) || (t && String(t).trim().slice(0, 200)) || ('تعذر إنشاء PDF (' + r.status + ')');
                throw new Error(msg);
              });
          }
          if (ct.indexOf('application/pdf') < 0) {
            return r.text().then(function (t) {
              var j = null;
              try { j = JSON.parse(t); } catch (e) { /* ignore */ }
              throw new Error((j && (j.error || j.message)) || 'تعذر إنشاء PDF — استجابة غير متوقعة');
            });
          }
          return r.blob();
        })
        .then(function (blob) {
          showPdfInPage(blob, safeName + '.pdf', !!opts.autoPrint);
        })
        .catch(function (err) {
          if (opts.autoPrint) {
            try {
              if (isSheetMode()) printCurrentSheet();
              else runStandalonePrint();
              return;
            } catch (e2) { /* fall through */ }
          }
          window.alert((err && err.message) || 'تعذر إنشاء PDF');
        })
        .finally(function () {
          if (btn) {
            btn.disabled = false;
            if (prev == null) btn.removeAttribute('aria-busy');
            else btn.setAttribute('aria-busy', prev);
          }
        });
        });
    });
  }


  var HX_ICO_PRINT =
    '<svg class="si-tb-ico" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="#1a4480" d="M6 9V3h12v6h2a2 2 0 0 1 2 2v6h-4v4H6v-4H2v-6a2 2 0 0 1 2-2h2zm2 0h8V5H8v4zm0 6h8v4H8v-4z"/><path fill="#fff" d="M8 15h8v4H8z"/><path fill="#1a4480" d="M4 11h2v2H4zm14 0h2v2h-2z"/></svg>';
  var HX_ICO_PDF =
    '<svg class="si-tb-ico" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="#1a4480" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6z"/><path fill="#0b3d6e" d="M14 2v6h6"/><text x="12" y="17.2" text-anchor="middle" fill="#fff" font-family="Arial,Helvetica,sans-serif" font-size="5.2" font-weight="800">PDF</text></svg>';
  var HX_ICO_EXCEL =
    '<svg class="si-tb-ico" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="#1f6b3a" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6z"/><path fill="#145229" d="M14 2v6h6"/><path fill="#fff" d="M8.15 17.85 10.4 14.4 8.2 11h1.75l1.25 2.15L12.5 11H14.2l-2.15 3.35L14.35 17.85h-1.8l-1.35-2.25-1.35 2.25z"/></svg>';
  var HX_ICO_LIST =
    '<svg class="si-tb-ico" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="#1a4480" d="M4 6h2v2H4V6zm0 5h2v2H4v-2zm0 5h2v2H4v-2zm4-10h12v2H8V6zm0 5h12v2H8v-2zm0 5h12v2H8v-2z"/></svg>';

  function hxExportClass(kind) {
    return 'si-btn si-btn--icon si-btn--export si-btn--' + kind + ' no-print';
  }

  function hxUpgradeToExportIcon(el, kind, svg, label) {
    if (!el || el.dataset.hxExportIcon === '1') return el;
    el.dataset.hxExportIcon = '1';
    el.className = hxExportClass(kind);
    el.setAttribute('title', label);
    el.setAttribute('aria-label', label);
    el.innerHTML = svg;
    return el;
  }

  function hxEnsureExportBar(host) {
    if (!host) return null;
    if (host.classList && host.classList.contains('si-export-bar')) return host;
    var bar = host.querySelector && host.querySelector(':scope > .si-export-bar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.className = 'si-export-bar no-print';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'طباعة وتصدير');
    host.appendChild(bar);
    return bar;
  }

  function ensureAutoPdfButtons() {
    // ترقية أزرار Excel النصية إلى أيقونة
    document.querySelectorAll('#ora-excel-btn, [data-excel="1"], button.si-btn').forEach(function (btn) {
      if (!btn || btn.dataset.hxExportIcon === '1') return;
      var id = String(btn.id || '');
      var txt = String(btn.textContent || '').replace(/\s+/g, ' ').trim();
      var isExcel = id === 'ora-excel-btn' || btn.getAttribute('data-excel') === '1' || /^Excel$/i.test(txt) || txt === 'تصدير إلى Excel';
      if (!isExcel) return;
      hxUpgradeToExportIcon(btn, 'excel', HX_ICO_EXCEL, btn.getAttribute('title') || 'تنزيل Excel');
      btn.setAttribute('data-excel', '1');
    });

    document.querySelectorAll('.si-btn--print, [data-print="1"]').forEach(function (printBtn) {
      if (!printBtn) return;
      hxUpgradeToExportIcon(printBtn, 'print', HX_ICO_PRINT, printBtn.getAttribute('title') || 'طباعة');
      printBtn.setAttribute('data-print', '1');

      if (printBtn.dataset.hxPdfPaired === '1') return;
      printBtn.dataset.hxPdfPaired = '1';
      var host = printBtn.parentNode;
      if (!host) return;
      var bar = host.classList && host.classList.contains('si-export-bar')
        ? host
        : (host.querySelector && host.querySelector('.si-export-bar')) || hxEnsureExportBar(host);
      if (printBtn.parentNode !== bar) bar.appendChild(printBtn);

      var existingPdf = bar.querySelector('.si-btn--pdf, [data-pdf="1"]');
      if (existingPdf) {
        hxUpgradeToExportIcon(existingPdf, 'pdf', HX_ICO_PDF, existingPdf.getAttribute('title') || 'PDF');
        existingPdf.setAttribute('data-pdf', '1');
        return;
      }
      var pdf = document.createElement('button');
      pdf.type = 'button';
      pdf.className = hxExportClass('pdf');
      pdf.setAttribute('data-pdf', '1');
      pdf.setAttribute('title', 'PDF');
      pdf.setAttribute('aria-label', 'PDF');
      pdf.dataset.hxExportIcon = '1';
      pdf.innerHTML = HX_ICO_PDF;
      // ترتيب RTL المرئي: قائمة · طباعة · Excel · PDF  — نضع PDF بعد Excel إن وُجد
      var excelBtn = bar.querySelector('#ora-excel-btn, .si-btn--excel, [data-excel="1"]');
      if (excelBtn && excelBtn.parentNode === bar) {
        if (excelBtn.nextSibling) bar.insertBefore(pdf, excelBtn.nextSibling);
        else bar.appendChild(pdf);
      } else if (printBtn.nextSibling) bar.insertBefore(pdf, printBtn.nextSibling);
      else bar.appendChild(pdf);
    });

    // انقل Excel إلى شريط التصدير إن كان منفصلاً بجانب الطباعة
    document.querySelectorAll('#ora-excel-btn, .si-btn--excel, [data-excel="1"]').forEach(function (ex) {
      var bar = document.querySelector('.si-hero-actions .si-export-bar, .si-export-bar');
      if (!bar || !ex || ex.parentNode === bar) return;
      // فقط إن كان في نفس صفحة التقرير وبجوار أدوات العرض أو الترويسة
      if (!ex.closest('.si-hero-actions, .ora-tools, .si-rail, .si-stage')) return;
      var printInBar = bar.querySelector('.si-btn--print, [data-print="1"]');
      if (printInBar && printInBar.nextSibling) bar.insertBefore(ex, printInBar.nextSibling);
      else bar.appendChild(ex);
    });
  }

  function bind() {
    ensureAutoPdfButtons();
    document.querySelectorAll('.si-btn--print, [data-print]').forEach(function (btn) {
      if (btn.dataset.hxPrintBound === '1') return;
      btn.dataset.hxPrintBound = '1';
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        runPrint();
      });
    });
    document.querySelectorAll('.si-btn--pdf, [data-pdf]').forEach(function (btn) {
      if (btn.dataset.hxPdfBound === '1') return;
      btn.dataset.hxPdfBound = '1';
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        runPdfExport();
      });
    });
    // علامة مائية عند العرض (إن مفعّلة في الإعدادات)
    fetchBrandThen(function (b) {
      /* لا نحقن علامة مائية في DOM — تفسد Ctrl+P والطباعة */
      ensureWatermarkOnPage(b.logo, false);
    });
    if (document.body && document.body.getAttribute('data-hx-auto-print') === '1') {
      setTimeout(runPrint, 400);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }

  function openUrlPdf(path, fileName, autoPrint) {
    var url = baseUrl(String(path || ''));
    if (!url) {
      window.alert('رابط PDF غير صالح.');
      return;
    }
    var safeName = String(fileName || 'document.pdf').replace(/[^\w\u0600-\u06FF.-]+/g, '_');
    if (!/\.pdf$/i.test(safeName)) safeName += '.pdf';
    fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/pdf' } })
      .then(function (r) {
        var ct = String(r.headers.get('content-type') || '');
        if (!r.ok) {
          return r.text().then(function (t) {
            throw new Error((t && String(t).trim().slice(0, 200)) || ('تعذر إنشاء PDF (' + r.status + ')'));
          });
        }
        if (ct.indexOf('application/pdf') < 0) {
          return r.text().then(function (t) {
            throw new Error((t && String(t).trim().slice(0, 200)) || 'استجابة PDF غير متوقعة');
          });
        }
        return r.blob();
      })
      .then(function (blob) {
        showPdfInPage(blob, safeName, !!autoPrint);
      })
      .catch(function (err) {
        window.alert((err && err.message) || 'تعذر فتح PDF');
      });
  }

  /**
   * فتح ملف Excel دون فرض الحفظ.
   * - افتراضي: فتح/عرض الملف (المتصفح أو Excel)
   * - Shift+Click أو forceSave: حفظ باسم
   */
  function hypexOpenExcelBlob(blob, suggestedName, opts) {
    opts = opts || {};
    var forceSave = !!opts.forceSave;
    var name = suggestedName || 'report.xls';

    function hxBase() {
      var b = typeof window.__HYPEX_BASE__ === 'string' ? window.__HYPEX_BASE__ : '';
      if (b === '/') b = '';
      if (b && b.charAt(b.length - 1) === '/') b = b.slice(0, -1);
      return b || '';
    }

    function doSaveDownload() {
      try {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
          try { URL.revokeObjectURL(url); } catch (e1) {}
          try { a.remove(); } catch (e2) {}
        }, 60000);
      } catch (e) {
        console.error('excel download', e);
      }
    }

    function doSavePicker() {
      if (typeof window.showSaveFilePicker !== 'function') {
        doSaveDownload();
        return;
      }
      window
        .showSaveFilePicker({
          suggestedName: name,
          types: [{ description: 'Excel', accept: { 'application/vnd.ms-excel': ['.xls'] } }],
        })
        .then(function (handle) {
          return handle.createWritable().then(function (writable) {
            return writable.write(blob).then(function () {
              return writable.close();
            });
          });
        })
        .catch(function (err) {
          if (err && err.name === 'AbortError') return;
          doSaveDownload();
        });
    }

    if (forceSave) {
      doSavePicker();
      return;
    }

    // دائماً: تنزيل الملف في المتصفح (يعمل على localhost و static IP)
    doSaveDownload();

    // فتح Excel محلياً فقط للملفات الصغيرة — الملفات الكبيرة تبطئ/تعلّق التحويل
    if (opts.skipServerOpen || (blob && blob.size > 350000)) return;
    try {
      if (typeof FileReader === 'undefined' || typeof fetch !== 'function') return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var s = String(reader.result || '');
          var i = s.indexOf(',');
          var b64 = i >= 0 ? s.slice(i + 1) : s;
          if (!b64 || b64.length > 2 * 1024 * 1024) return;
          fetch((hxBase() || '') + '/api/excel/open', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name, contentBase64: b64 }),
          }).catch(function () {});
        } catch (eBg) {}
      };
      reader.readAsDataURL(blob);
    } catch (eOpen) {}
  }

  window.hypexOpenExcelBlob = hypexOpenExcelBlob;

  window.HypexPrint = {
    run: runPrint,
    sheet: printCurrentSheet,
    iframe: runStandalonePrint,
    pdf: runPdfExport,
    openUrl: openUrlPdf,
    show: showPdfInPage,
    openExcel: hypexOpenExcelBlob,
  };
})();
