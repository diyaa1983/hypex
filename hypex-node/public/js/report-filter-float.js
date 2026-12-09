/**
 * قوائم فلاتر التقارير (مندوب/عميل/ora-multi) — fixed على body فوق المحتوى
 * حتى لا تُقصّ بسبب overflow في main / sticky / print-area.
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
    ['position', 'top', 'left', 'right', 'bottom', 'width', 'max-height', 'z-index', 'min-width', 'display', 'flex-direction', 'visibility', 'opacity', 'pointer-events', 'background', 'overflow-y'].forEach(function (p) {
      panel.style.removeProperty(p);
    });
    restorePortal(panel);
  }

  function portalToBody(el) {
    if (!el || el.parentElement === document.body) return;
    el.__hxFilterOrigParent = el.parentNode;
    el.__hxFilterOrigNext = el.nextSibling;
    document.body.appendChild(el);
  }

  function restorePortal(el) {
    if (!el || !el.__hxFilterOrigParent) return;
    try {
      if (el.__hxFilterOrigNext && el.__hxFilterOrigNext.parentNode === el.__hxFilterOrigParent) {
        el.__hxFilterOrigParent.insertBefore(el, el.__hxFilterOrigNext);
      } else {
        el.__hxFilterOrigParent.appendChild(el);
      }
    } catch (eR) {
      try { el.__hxFilterOrigParent.appendChild(el); } catch (eR2) {}
    }
    el.__hxFilterOrigParent = null;
    el.__hxFilterOrigNext = null;
  }

  function findAnchor(panel) {
    if (!panel) return null;
    if (panel.__hxFilterAnchor && panel.__hxFilterAnchor.isConnected) return panel.__hxFilterAnchor;
    var id = panel.id;
    if (id) {
      var byAria = document.querySelector('[aria-controls="' + id + '"]');
      if (byAria) return byAria;
    }
    var root = panel.closest('.hx-smart-cust, .ora-multi, .report-cust-pick');
    if (!root && panel.__hxFilterOrigParent) {
      root = panel.__hxFilterOrigParent.closest
        ? panel.__hxFilterOrigParent.closest('.hx-smart-cust, .ora-multi, .report-cust-pick')
        : null;
      if (!root && panel.__hxFilterOrigParent.classList && panel.__hxFilterOrigParent.classList.contains('hx-smart-cust')) {
        root = panel.__hxFilterOrigParent;
      }
    }
    if (!root) return null;
    return (
      root.querySelector('.hx-smart-cust-toggle, [data-ora-multi-btn], .report-cust-pick-inp, .ora-multi-btn') ||
      root.querySelector('button, input.si-field')
    );
  }

  function placePanel(panel, anchor) {
    if (!panel) return;
    if (panel.hidden || panel.hasAttribute('hidden')) return;
    anchor = anchor || findAnchor(panel);
    if (!anchor) return;
    panel.__hxFilterAnchor = anchor;
    portalToBody(panel);
    panel.classList.add(FLOAT_CLS);

    var rect = anchor.getBoundingClientRect();
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 768;
    var pad = 8;
    var width = Math.max(rect.width, 280);
    var maxW = Math.min(440, Math.max(260, vw - pad * 2));
    if (width > maxW) width = maxW;

    var left = rect.right - width;
    if (left < pad) left = pad;
    if (left + width > vw - pad) left = Math.max(pad, vw - pad - width);

    var top = rect.bottom + 4;
    var maxH = Math.max(180, Math.min(Math.floor(vh * 0.72), 420, vh - top - pad));

    setImp(panel, 'position', 'fixed');
    setImp(panel, 'z-index', Z);
    setImp(panel, 'left', Math.round(left) + 'px');
    setImp(panel, 'right', 'auto');
    setImp(panel, 'top', Math.round(top) + 'px');
    setImp(panel, 'bottom', 'auto');
    setImp(panel, 'width', Math.round(width) + 'px');
    setImp(panel, 'min-width', Math.round(Math.min(width, Math.max(rect.width, 240))) + 'px');
    setImp(panel, 'max-height', Math.round(maxH) + 'px');
    setImp(panel, 'display', 'flex');
    setImp(panel, 'flex-direction', 'column');
    setImp(panel, 'visibility', 'visible');
    setImp(panel, 'opacity', '1');
    setImp(panel, 'pointer-events', 'auto');
    setImp(panel, 'background', '#fff');

    window.requestAnimationFrame(function () {
      if (panel.hidden || panel.hasAttribute('hidden')) return;
      var pr = panel.getBoundingClientRect();
      var nextTop = top;
      if (pr.bottom > vh - pad) {
        var above = rect.top - pr.height - 4;
        if (above >= pad) nextTop = above;
        else {
          nextTop = pad;
          setImp(panel, 'max-height', Math.max(160, vh - pad * 2) + 'px');
        }
      }
      setImp(panel, 'top', Math.round(nextTop) + 'px');
      setImp(panel, 'z-index', Z);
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
      window.setTimeout(function () {
        if (isOpen(el)) placePanel(el, findAnchor(el));
      }, 0);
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
    document.addEventListener(
      'click',
      function () {
        window.setTimeout(repositionOpen, 0);
      },
      true
    );
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  document.addEventListener('ora-multi-change', function () {
    setTimeout(function () { watchAll(document); }, 0);
  });

  window.HypexFilterFloat = {
    place: placePanel,
    clear: clearFloat,
    refresh: repositionOpen,
    watch: watchAll,
  };
})();
