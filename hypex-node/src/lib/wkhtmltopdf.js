'use strict';

/**
 * تحويل HTML → PDF عبر wkhtmltopdf (سنابي / Snappy backend)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');
const basePath = require('./basePath');

const HYPEX_ROOT = path.join(__dirname, '..', '..', '..');
const NODE_PUBLIC = path.join(__dirname, '..', '..', 'public');

const DEFAULT_BINS = [
  process.env.WKHTMLTOPDF_PATH,
  config.wkhtmltopdfPath,
  'C:\\Program Files\\wkhtmltopdf\\bin\\wkhtmltopdf.exe',
  'C:\\Program Files (x86)\\wkhtmltopdf\\bin\\wkhtmltopdf.exe',
  '/usr/local/bin/wkhtmltopdf',
  '/usr/bin/wkhtmltopdf',
  'wkhtmltopdf',
].filter(Boolean);

let cachedBin = null;

function fileExists(p) {
  try {
    return !!(p && fs.existsSync(p));
  } catch {
    return false;
  }
}

function resolveBinary() {
  if (cachedBin && (cachedBin === 'wkhtmltopdf' || fileExists(cachedBin))) return cachedBin;
  for (const cand of DEFAULT_BINS) {
    if (cand === 'wkhtmltopdf') {
      cachedBin = cand;
      return cand;
    }
    if (fileExists(cand)) {
      cachedBin = cand;
      return cand;
    }
  }
  return null;
}

function isAvailable() {
  return !!resolveBinary();
}

function pathToFileUrl(absPath) {
  const normalized = path.resolve(absPath).replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(normalized)) {
    return 'file:///' + normalized;
  }
  return 'file://' + normalized;
}

/** تحويل مسار ويب /hypex/... إلى ملف محلي إن وُجد */
function webToLocalFile(webPath) {
  let p = String(webPath || '').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p) || /^file:/i.test(p) || /^data:/i.test(p)) return '';
  try {
    p = decodeURIComponent(p.split('?')[0].split('#')[0]);
  } catch {
    p = p.split('?')[0].split('#')[0];
  }
  const bp = basePath.basePath || '';
  if (bp && (p === bp || p.startsWith(bp + '/'))) {
    p = p.slice(bp.length) || '/';
  }
  p = p.replace(/^\/+/, '').replace(/\\/g, '/');
  if (!p || p.includes('..')) return '';

  const candidates = [];
  if (p.startsWith('assets/')) {
    candidates.push(path.join(HYPEX_ROOT, p));
    candidates.push(path.join(NODE_PUBLIC, p.replace(/^assets\//, '')));
  } else if (p.startsWith('uploads/')) {
    candidates.push(path.join(HYPEX_ROOT, p));
  } else {
    candidates.push(path.join(HYPEX_ROOT, p));
    candidates.push(path.join(HYPEX_ROOT, 'uploads', p));
    candidates.push(path.join(NODE_PUBLIC, p));
    candidates.push(path.join(HYPEX_ROOT, 'assets', p));
  }
  for (const c of candidates) {
    if (fileExists(c)) return c;
  }
  return '';
}

function rewriteHtmlAssets(html) {
  let out = String(html || '');
  out = out.replace(/\s(?:src|href)=(["'])([^"']+)\1/gi, (full, quote, url) => {
    const local = webToLocalFile(url);
    if (!local) return full;
    const attr = /\shref=/i.test(full) ? 'href' : 'src';
    return ` ${attr}=${quote}${pathToFileUrl(local)}${quote}`;
  });
  out = out.replace(/url\((['"]?)([^)'"]+)\1\)/gi, (full, quote, url) => {
    const local = webToLocalFile(url);
    if (!local) return full;
    const q = quote || '"';
    return `url(${q}${pathToFileUrl(local)}${q})`;
  });
  return out;
}


function rewriteOracleQrUrls(html) {
  const dir = String(config.oracleInvoiceQrDir || '').trim();
  if (!dir) return html;
  return String(html || '').replace(
    /((?:src|href)=["'])([^"']*oracle-sales-invoice\/qr\?[^"']*)(["'])/gi,
    (full, pre, url, post) => {
      try {
        let raw = String(url || '');
        raw = raw.replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"');
        const q = raw.split('?')[1] || '';
        const params = new URLSearchParams(q);
        const year = Number(params.get('year') || 0) || 0;
        const invoiceNo = Number(params.get('invoice_no') || params.get('v_num') || 0) || 0;
        if (year < 1900 || invoiceNo < 1) return full;
        const files = fs.readdirSync(dir, { withFileTypes: true });
        const rx = new RegExp('^' + year + '_[^_]+_' + invoiceNo + '\\.(?:jpe?g|png)$', 'i');
        const found = files.find((entry) => entry.isFile() && rx.test(entry.name));
        if (!found) return full;
        const abs = path.join(dir, found.name);
        const buf = fs.readFileSync(abs);
        const ext = path.extname(found.name).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
        return pre + ('data:' + mime + ';base64,' + buf.toString('base64')) + post;
      } catch {
        return full;
      }
    }
  );
}

function prepareHtmlForPdf(html) {
  let out = String(html || '');
  out = rewriteOracleQrUrls(out);
  out = out.replace(/<div class="hx-doc-bar[\s\S]*?<\/div>/i, '');
  // wkhtmltopdf يتجاهل opacity/min() — الشعار المائي يغطي الجداول
  out = out.replace(/<div class="hx-logo-wm[\s\S]*?<\/div>/gi, '');
  out = out.replace(/<div class="inv-v1-printmeta[\s\S]*?<\/div>/gi, '');
  out = out.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  out = out.replace(/\sdata-hx-auto-print="1"/gi, '');
  out = rewriteHtmlAssets(out);
  const pdfGuard =
    '<style>' +
    'html,body{background:#fff!important;height:auto!important;min-height:0!important;overflow:visible!important;margin:0;padding:0}' +
    '.hx-print-doc,.hx-doc-sheet,.si-print-area{height:auto!important;min-height:0!important;page-break-after:avoid!important;position:relative;z-index:1}' +
    '.hx-logo-wm,.si-hero,.sidebar,.no-print,.si-rail,.ora-nav,.ora-filters,.si-btn{display:none!important}' +
    'img{max-width:100%;page-break-inside:avoid}' +
    'img.hx-print-logo{width:96px!important;max-width:110px!important;max-height:96px!important;height:auto!important}' +
    '.hx-print-head{position:relative;z-index:2;page-break-after:avoid}' +
    '.ora-doc-head{display:table!important;width:100%;table-layout:fixed;border-collapse:separate;border-spacing:8px 0}' +
    '.ora-doc-meta{display:table-cell!important;vertical-align:top}' +
    '.ora-doc-meta .si-f{display:inline-block!important;width:32%;vertical-align:top;box-sizing:border-box;padding:0 4px 6px 0}' +
    '.ora-doc-meta .si-f--cust{width:48%!important}' +
    '.ora-doc-meta .si-f-head{display:block;font:700 7pt Arial,Helvetica,sans-serif;color:#64748b}' +
    '.ora-doc-meta .si-field,.ora-doc-meta .si-field--printval{display:block;border:0!important;border-bottom:1px solid #94a3b8!important;background:transparent!important;padding:2px 0!important;font:800 9pt Arial,Helvetica,sans-serif!important;color:#0f172a!important;width:100%;text-align:right}' +
    '.ora-doc-qr{display:table-cell!important;width:110px!important;vertical-align:top;padding:4px!important;border:1px solid #94a3b8!important;text-align:center;background:#fff}' +
    '.ora-doc-qr img{width:96px!important;height:96px!important;object-fit:contain}' +
    '.ora-doc-foot{display:table!important;width:100%;table-layout:fixed}' +
    '.ora-doc-note{display:none!important}' +
    '.ora-doc-totals{border-collapse:collapse!important;border:1px solid #cfd7e3!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    '.ora-doc-totals th{background:#eef1f6!important}' +
    '.ora-doc-totals__grand th,.ora-doc-totals__grand td{background:#e3e9fb!important}' +
    '.ora-doc-lines th{background:#e2e8f0!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    '.inv-v1-top{display:table!important;width:100%!important;table-layout:fixed!important;border-collapse:separate!important;border-spacing:8px 0!important}' +
    '.inv-v1-meta{display:table-cell!important;width:36%!important;vertical-align:top!important;text-align:right!important}' +
    '.inv-v1-title-block{display:table-cell!important;width:28%!important;vertical-align:middle!important;text-align:center!important}' +
    '.inv-v1-headband{display:block!important;width:100%!important;text-align:center!important;margin:0 0 10px!important}' +
    '.inv-v1-meta--grid{display:table!important;width:100%!important;table-layout:fixed!important;border-collapse:collapse!important;margin:0 0 12px!important}' +
    '.inv-v1-meta-row{display:table-row!important}' +
    '.inv-v1-meta--grid .inv-v1-kv{display:table-cell!important;width:33.33%!important;vertical-align:top!important;padding:5px 8px!important;border:1px solid #e2e8f0!important}' +
    '.inv-v1-meta--grid .inv-v1-meta-row:first-child .inv-v1-kv{width:25%!important}' +
    '.inv-v1-sign{margin-top:8px!important}' +
    '.inv-v1-sign-label{margin-bottom:10px!important}' +
    '.inv-v1-printmeta,.hx-logo-wm{display:none!important}' +
    '.hx-doc-sheet,.inv-v1,.si-print-area,.hx-print-content{min-height:0!important;height:auto!important;page-break-after:auto!important}' +
    '.inv-v1-qr{display:table-cell!important;width:36%!important;vertical-align:top!important;text-align:left!important}' +
    '.inv-v1-foot{display:block!important;width:100%!important;text-align:right!important}' +
    '.inv-v1-sumwrap{display:inline-block!important;vertical-align:top!important;text-align:right!important}' +
    '.inv-v1-sign{display:block!important;width:100%!important;text-align:left!important}' +
    '.inv-v1-table thead th{background:#5b6b7c!important;color:#fff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    '.inv-v1-table--order thead tr.co-print-subhead th.c-sub{background:#e8eef6!important;color:#334155!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    '.hx-doc-head__row{display:table!important;width:100%!important;table-layout:fixed!important}' +
    '.hx-doc-logo-wrap,.hx-doc-company{display:table-cell!important;vertical-align:middle!important}' +
    '.hx-doc-sheet{max-width:none!important;margin:0!important;padding:0!important;box-shadow:none!important;min-height:0!important;background:#fff!important}' +
    '.hx-doc-bar,.no-print{display:none!important}' +
    '.si-surface{border:1px solid #bbb;margin:0 0 8px}' +
    '.hx-print-foot{page-break-before:avoid!important;page-break-after:avoid!important;margin:2px 0 0!important;padding:0!important;border:0!important}' +
    '.hx-print-doc>*:last-child,.hx-print-foot{page-break-after:avoid!important}' +
    'tr{page-break-inside:auto}' +
    '</style>';
  if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, pdfGuard + '</head>');
  } else {
    out = pdfGuard + out;
  }
  return out;
}

function runWk(bin, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let stdout = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error('انتهت مهلة تحويل PDF'));
    }, timeoutMs);
    child.stderr.on('data', (d) => {
      stderr += String(d || '');
    });
    child.stdout.on('data', (d) => {
      stdout += String(d || '');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // wkhtmltopdf غالبا يرجع 1 عند تحذير تحميل صورة/مورد مع نجاح الملف
      if (code === 0 || code === 1) resolve({ code, stderr, stdout });
      else reject(new Error((stderr || stdout || 'wkhtmltopdf failed code ' + code).trim().slice(0, 500)));
    });
  });
}

/**
 * @param {string} html
 * @param {{ landscape?: boolean, title?: string, margins?: string }} [opts]
 * @returns {Promise<Buffer>}
 */
async function htmlToPdf(html, opts = {}) {
  const bin = resolveBinary();
  if (!bin) {
    const err = new Error('wkhtmltopdf غير مثبت أو المسار غير مضبوط (WKHTMLTOPDF_PATH)');
    err.code = 'WKHTML_MISSING';
    throw err;
  }

  const id = `hx-pdf-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const htmlFile = path.join(os.tmpdir(), `${id}.html`);
  const pdfFile = path.join(os.tmpdir(), `${id}.pdf`);
  const prepared = prepareHtmlForPdf(html);
  fs.writeFileSync(htmlFile, prepared, 'utf8');

  const margin = opts.margins || '6mm';
  const marginBottom = opts.marginBottom || '8mm';
  const args = [
    '--quiet',
    '--enable-local-file-access',
    '--print-media-type',
    '--encoding',
    'utf-8',
    '--page-size',
    'A4',
    '--orientation',
    opts.landscape ? 'Landscape' : 'Portrait',
    '--margin-top',
    margin,
    '--margin-right',
    margin,
    '--margin-bottom',
    marginBottom,
    '--margin-left',
    margin,
    '--footer-center',
    '[page] / [topage]',
    '--footer-font-size',
    '10',
    '--footer-font-name',
    'Arial',
    '--footer-spacing',
    '2',
    '--disable-smart-shrinking',
    htmlFile,
    pdfFile,
  ];

  // تجاهل أخطاء تحميل الموارد البعيدة (شعار/QR) حتى لا يفشل التحويل
  args.splice(1, 0, '--load-error-handling', 'ignore', '--load-media-error-handling', 'ignore');

  try {
    await runWk(bin, args, opts.timeoutMs || 120000);
    if (!fileExists(pdfFile) || fs.statSync(pdfFile).size < 100) {
      throw new Error('لم يُنشأ ملف PDF بشكل صحيح');
    }
    return fs.readFileSync(pdfFile);
  } finally {
    try {
      fs.unlinkSync(htmlFile);
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(pdfFile);
    } catch {
      /* ignore */
    }
  }
}

function sendPdf(res, buffer, filename) {
  const safe = String(filename || 'document.pdf').replace(/[^\w.\-]+/g, '_');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${safe}"`);
  res.setHeader('Content-Length', Buffer.byteLength(buffer));
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
}

module.exports = {
  resolveBinary,
  isAvailable,
  htmlToPdf,
  sendPdf,
  prepareHtmlForPdf,
  HYPEX_ROOT,
};
