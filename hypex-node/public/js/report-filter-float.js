/**
 * قوائم فلاتر التقارير (مندوب/عميل/ora-multi) — position:fixed فوق المحتوى
 * حتى لا تُقصّ بسبب overflow في main / sticky الجداول.
 */
(function () {
  'use strict';

  var FLOAT_CLS = 'hx-filter-panel--float';
  var Z = '100600';

  function setImp(el, prop, val) {
    el.style.setProperty(prop, val, 'important');
  }

  function clearFloat(panel) {
    if (!panel) return;
    panel.classList.remove(FLOAT_CLS);
    ['position', 'top', 'left', 'right', 'bottom', 'width', 'max-height', 'z-index', 'min-width'].forEach(function (p) {
      panel.style.removeProperty(p);
    });
  }

  function findAnchor(panel) {
    if (!panel) return null;
    var id = panel.id;
    if (id) {
      var byAria = document.querySelector('[aria-controls="' + id + '"]');
      if (byAria) return byAria;
    }
    var root = panel.closest('.hx-smart-cust, .ora-multi, .report-cust-pick');
    if (!root) return null;
    return (
      root.querySelector('.hx-smart-cust-toggle, [data-ora-multi-btn], .report-cust-pick-inp, .ora-multi-btn') ||
      root.querySelector('button, input.si-field')
    );
  }

  function placePanel(panel, anchor) {
    if (!panel || !anchor || panel.hidden || panel.hasAttribute('hidden')) return;
    panel.classList.add(FLOAT_CLS);

    var rect = anchor.getBoundingClientRect();
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 768;
    var pad = 8;
    var width = Math.max(rect.width, 260);
    var maxW = Math.min(420, Math.max(240, vw - pad * 2));
    if (width > maxW) width = maxW;

    var left = rect.right - width;
    if (left < pad) left = pad;
    if (left + width > vw - pad) left = Math.max(pad, vw - pad - width);

    var top = rect.bottom + 4;
    var maxH = Math.min(Math.floor(vh * 0.7), 360, Math.max(160, vh - top - pad));

    setImp(panel, 'position', 'fixed');
    setImp(panel, 'z-index', Z);
    setImp(panel, 'left', Math.round(left) + 'px');
    setImp(panel, 'right', 'auto');
    setImp(panel, 'top', Math.round(top) + 'px');
    setImp(panel, 'bottom', 'auto');
    setImp(panel, 'width', Math.round(width) + 'px');
    setImp(panel, 'min-width', Math.round(Math.min(width, rect.width)) + 'px');
    setImp(panel, 'max-height', Math.round(maxH) + 'px');
    setImp(panel, 'display', 'flex');
    setImp(panel, 'flex-direction', 'column');

    window.requestAnimationFrame(function () {
      if (panel.hidden || panel.hasAttribute('hidden')) return;
      var pr = panel.getBoundingClientRect();
      var nextTop = top;
      if (pr.bottom > vh - pad) {
        var above = rect.top - pr.height - 4;
        if (above >= pad) nextTop = above;
        else {
          nextTop = pad;
          setImp(panel, 'max-height', Math.max(140, vh - pad * 2) + 'px');
        }
      }
      setImp(panel, 'top', Math.round(nextTop) + 'px');
    });
  }

  function isFilterPanel(el) {
    if (!el || !el.classList) return false;
    return (
      el.classList.contains('hx-smart-cust-panel') ||
      el.classList.contains('ora-multi-panel') ||
      el.classList.contains('report-cust-pick-list') ||
      el.hasAttribute('data-ora-multi-panel')
    );
  }

  function isOpen(el) {
    return el && !el.hidden && !el.hasAttribute('hidden');
  }

  function repositionOpen() {
    document.querySelectorAll('.hx-smart-cust-panel, .ora-multi-panel, [data-ora-multi-panel], .report-cust-pick-list').forEach(function (panel) {
      if (!isOpen(panel)) return;
      var anchor = findAnchor(panel);
      if (anchor) placePanel(panel, anchor);
    });
  }

  var obs = new MutationObserver(function (muts) {
    muts.forEach(function (m) {
      if (m.type !== 'attributes' || m.attributeName !== 'hidden') return;
      var el = m.target;
      if (!isFilterPanel(el)) return;
      if (!isOpen(el)) {
        clearFloat(el);
        return;
      }
      var anchor = findAnchor(el);
      if (anchor) placePanel(el, anchor);
    });
  });

  function watchAll(root) {
    (root || document).querySelectorAll('.hx-smart-cust-panel, .ora-multi-panel, [data-ora-multi-panel], .report-cust-pick-list').forEach(function (p) {
      obs.observe(p, { attributes: true, attributeFilter: ['hidden'] });
      if (isOpen(p)) {
        var a = findAnchor(p);
        if (a) placePanel(p, a);
      }
    });
  }

  function boot() {
    watchAll(document);
    window.addEventListener('resize', repositionOpen);
    window.addEventListener('scroll', repositionOpen, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // صفحات تُنشئ اللوحات لاحقاً
  document.addEventListener('ora-multi-change', function () {
    setTimeout(function () { watchAll(document); }, 0);
  });
})();
