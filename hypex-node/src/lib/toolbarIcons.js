'use strict';

const { esc } = require('./html');

const BACK_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

/* أيقونات التصدير بنفس شكل شريط طلبات العملاء (مملوءة) */
const PRINT_ICON_SVG =
  '<svg class="si-tb-ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M6 9V3h12v6h2a2 2 0 0 1 2 2v6h-4v4H6v-4H2v-6a2 2 0 0 1 2-2h2zm2 0h8V5H8v4zm-2 4H4v2h2v-2zm12 0v2h2v-2h-2zM8 15v4h8v-4H8z"/></svg>';

const EXCEL_ICON_SVG =
  '<svg class="si-tb-ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm1 7V3.5L19.5 9H15zM8.2 18l2.1-3.2L8.3 11.5h1.7l1.2 2.1 1.3-2.1h1.6L12.4 14.8 14.6 18h-1.7l-1.4-2.2L10 18H8.2z"/></svg>';

const PDF_ICON_SVG =
  '<svg class="si-tb-ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm1 7V3.5L19.5 9H15zM8 12h2.2c1.1 0 1.8.6 1.8 1.5S11.3 15 10.2 15H9.2V17H8v-5zm1.2 1v1.2h.9c.4 0 .7-.2.7-.6s-.3-.6-.7-.6h-.9zm4.1-1H16c1.1 0 1.8.7 1.8 1.7V15c0 1-.7 1.7-1.8 1.7h-1.7V12zm1.2 1v2.4h.5c.45 0 .8-.3.8-1.2v-.1c0-.9-.35-1.1-.8-1.1h-.5z"/></svg>';

const LIST_ICON_SVG =
  '<svg class="si-tb-ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M4 6h2v2H4V6zm0 5h2v2H4v-2zm0 5h2v2H4v-2zm4-10h12v2H8V6zm0 5h12v2H8v-2zm0 5h12v2H8v-2z"/></svg>';

function backAction(href, label = 'عودة') {
  return { icon: 'back', href, label, ghost: true };
}

function printAction(label = 'طباعة') {
  return { icon: 'print', label, primary: false, print: true };
}

function pdfAction(label = 'PDF') {
  return { icon: 'pdf', label, primary: false, pdf: true };
}

function excelAction(label = 'Excel') {
  return { icon: 'excel', label, excel: true };
}

function listAction(href, label = 'قائمة') {
  return { icon: 'list', href, label, ghost: true };
}

function exportBtnClass(kind) {
  const color =
    kind === 'excel'
      ? ' si-btn--excel'
      : kind === 'pdf'
        ? ' si-btn--pdf'
        : kind === 'print'
          ? ' si-btn--print'
          : kind === 'list'
            ? ' si-btn--list'
            : '';
  return `si-btn si-btn--icon si-btn--export${color} no-print`;
}

function backLinkHtml(href, label = 'عودة', className = 'hx-doc-btn hx-doc-btn--icon') {
  return `<a class="${esc(className)}" href="${esc(href)}" aria-label="${esc(label)}" title="${esc(label)}">${BACK_ICON_SVG}</a>`;
}

function printBtnHtml(label = 'طباعة', className = 'hx-doc-btn hx-doc-btn--pri hx-doc-btn--icon', extra = '') {
  return `<button type="button" class="${esc(className)}" data-print="1" aria-label="${esc(label)}" title="${esc(label)}"${extra}>${PRINT_ICON_SVG}</button>`;
}

function siPrintBtnHtml(label = 'طباعة') {
  return `<button type="button" class="${exportBtnClass('print')}" data-print="1" aria-label="${esc(label)}" title="${esc(label)}">${PRINT_ICON_SVG}</button>`;
}

function siPdfBtnHtml(label = 'PDF') {
  return `<button type="button" class="${exportBtnClass('pdf')}" data-pdf="1" aria-label="${esc(label)}" title="${esc(label)}">${PDF_ICON_SVG}</button>`;
}

function siExcelBtnHtml(label = 'Excel', extraAttrs = '') {
  return `<button type="button" class="${exportBtnClass('excel')}" id="ora-excel-btn" data-excel="1" aria-label="${esc(label)}" title="${esc(label)}"${extraAttrs}>${EXCEL_ICON_SVG}</button>`;
}

function siListLinkHtml(href, label = 'قائمة') {
  return `<a class="${exportBtnClass('list')}" href="${esc(href)}" aria-label="${esc(label)}" title="${esc(label)}">${LIST_ICON_SVG}</a>`;
}

function siBackLinkHtml(href, label = 'عودة') {
  return `<a class="si-btn si-btn--ghost si-btn--icon no-print" href="${esc(href)}" aria-label="${esc(label)}" title="${esc(label)}">${BACK_ICON_SVG}</a>`;
}

function siExportBarHtml({ listHref = '', listLabel = 'قائمة', excel = false, excelLabel = 'Excel' } = {}) {
  const parts = [];
  if (listHref) parts.push(siListLinkHtml(listHref, listLabel));
  parts.push(siPrintBtnHtml('طباعة'));
  if (excel) parts.push(siExcelBtnHtml(excelLabel));
  parts.push(siPdfBtnHtml('PDF'));
  return `<div class="si-export-bar no-print" role="group" aria-label="طباعة وتصدير">${parts.join('')}</div>`;
}

function heroActionHtml(a, cls) {
  const aria = esc(
    a.label ||
      (a.icon === 'back'
        ? 'عودة'
        : a.icon === 'pdf'
          ? 'PDF'
          : a.icon === 'excel'
            ? 'Excel'
            : a.icon === 'list'
              ? 'قائمة'
              : 'طباعة')
  );
  if (a.icon === 'print') {
    return `<button type="button" class="${exportBtnClass('print')}" data-print="1" aria-label="${aria}" title="${aria}">${PRINT_ICON_SVG}</button>`;
  }
  if (a.icon === 'pdf') {
    return `<button type="button" class="${exportBtnClass('pdf')}" data-pdf="1" aria-label="${aria}" title="${aria}">${PDF_ICON_SVG}</button>`;
  }
  if (a.icon === 'excel') {
    const idAttr = a.id ? ` id="${esc(a.id)}"` : ' id="ora-excel-btn"';
    return `<button type="button" class="${exportBtnClass('excel')}"${idAttr} data-excel="1" aria-label="${aria}" title="${aria}">${EXCEL_ICON_SVG}</button>`;
  }
  if (a.icon === 'list') {
    const target = a.external ? ' target="_blank" rel="noopener"' : '';
    return `<a class="${exportBtnClass('list')}" href="${esc(a.href || '#')}" aria-label="${aria}" title="${aria}"${target}>${LIST_ICON_SVG}</a>`;
  }
  if (a.icon === 'back') {
    const target = a.external ? ' target="_blank" rel="noopener"' : '';
    return `<a class="${cls} si-btn--icon no-print" href="${esc(a.href || '#')}" aria-label="${aria}" title="${aria}"${target}>${BACK_ICON_SVG}</a>`;
  }
  return '';
}

module.exports = {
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
  exportBtnClass,
};
