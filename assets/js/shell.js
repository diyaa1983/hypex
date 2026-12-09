(function () {
  'use strict';

  /** منع زوم المتصفح حتى لا يتغيّر شكل القوائم والواجهة */
  (function lockAppZoom() {
    function isZoomKey(e) {
      var k = e.key || '';
      return (
        k === '+' ||
        k === '=' ||
        k === '-' ||
        k === '_' ||
        k === 'Add' ||
        k === 'Subtract' ||
        k === '0' ||
        e.code === 'NumpadAdd' ||
        e.code === 'NumpadSubtract' ||
        e.code === 'Equal' ||
        e.code === 'Minus' ||
        e.code === 'Digit0'
      );
    }
    document.addEventListener(
      'keydown',
      function (e) {
        if ((e.ctrlKey || e.metaKey) && isZoomKey(e)) {
          e.preventDefault();
        }
      },
      { passive: false }
    );
    document.addEventListener(
      'wheel',
      function (e) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
      },
      { passive: false }
    );
    document.addEventListener(
      'gesturestart',
      function (e) {
        e.preventDefault();
      },
      { passive: false }
    );
    document.addEventListener(
      'gesturechange',
      function (e) {
        e.preventDefault();
      },
      { passive: false }
    );
    try {
      document.documentElement.style.touchAction = 'pan-x pan-y';
      document.body && (document.body.style.touchAction = 'pan-x pan-y');
    } catch (err) {
      /* ignore */
    }
  })();

  document.querySelectorAll('[data-toggle-domain]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var section = btn.closest('.nav-domain');
      if (section) section.classList.toggle('is-open');
    });
  });

  var root = document.querySelector('.hx-topnav');
  if (root) {



    var NAV_Z = '2147483000';

    function setImp(el, prop, val) {
      el.style.setProperty(prop, val, 'important');
    }

    function ensureNavStackStyle() {
      if (document.getElementById('hx-nav-stack-style')) return;
      var st = document.createElement('style');
      st.id = 'hx-nav-stack-style';
      st.textContent = [
        'body.hx-nav-menu-open .hx-ora-screen-title,',
        'body.hx-nav-menu-open .dashboard-ora-screen-title,',
        'body.hx-nav-menu-open .report-ora12-screen-title,',
        'body.hx-nav-menu-open .app-screen-head,',
        'body.hx-nav-menu-open .app-screen-title-bar,',
        'body.hx-nav-menu-open .app-mdi-window-head,',
        'body.hx-nav-menu-open .master-toolbar{z-index:1!important;position:relative!important}',
        'body.hx-nav-menu-open .hx-topnav{z-index:2147483000!important;overflow:visible!important}',
        'body.hx-nav-menu-open .app-shell,',
        'body.hx-nav-menu-open .app-shell--focus,',
        'body.hx-nav-menu-open main.main,',
        'body.hx-nav-menu-open .main.si-main,',
        'body.hx-nav-menu-open .app-embed-main,',
        'body.hx-nav-menu-open .hx-ora-screen,',
        'body.hx-nav-menu-open .hx-ora-screen-body{overflow:visible!important}',
        'body.hx-nav-menu-open:has(#co-ora-root) .app-shell,',
        'body.hx-nav-menu-open:has(#co-ora-root) main.main,',
        'body.hx-nav-menu-open:has(#co-ora-root) .hx-ora-screen{overflow:visible!important}',
        'body > .hx-nav-drop.hx-nav-drop--fixed,',
        'body > .hx-nav-fly.hx-nav-fly--fixed{z-index:2147483000!important;position:fixed!important;visibility:visible!important;opacity:1!important;pointer-events:auto!important;display:block!important;transform:none!important;background:#fff!important}'
      ].join('');
      (document.head || document.documentElement).appendChild(st);
    }
    ensureNavStackStyle();

    function setNavMenuOpenLocal(open) {
      try {
        document.body.classList.toggle('hx-nav-menu-open', !!open);
      } catch (eL) {}
    }

    function topnavBottom() {
      try {
        var r = root.getBoundingClientRect();
        return Math.ceil(r.bottom || 0);
      } catch (eB) {
        return 0;
      }
    }

    /** أسفل شريط العنوان الأزرق إن غطّى القائمة */
    function screenChromeBottom() {
      var maxB = 0;
      var sels = [
        '.hx-ora-screen-title',
        '.dashboard-ora-screen-title',
        '.report-ora12-screen-title',
        '.app-screen-head',
        '.app-screen-title-bar',
        '.app-mdi-window-head'
      ];
      for (var i = 0; i < sels.length; i++) {
        var nodes = document.querySelectorAll(sels[i]);
        for (var j = 0; j < nodes.length; j++) {
          var el = nodes[j];
          if (!el || el.closest && el.closest('.hx-nav-drop, .hx-nav-fly')) continue;
          try {
            var r = el.getBoundingClientRect();
            if (r && r.height > 0 && r.bottom > maxB) maxB = Math.ceil(r.bottom);
          } catch (eR) {}
        }
      }
      return maxB;
    }

    function menuTopFor(triggerBottom) {
      var top = Math.max(Math.round(triggerBottom || 0), topnavBottom());
      /* لا ننزل تحت شريط العنوان — نُبقي القائمة فوقه عبر z-index؛ إن بقي مغطى يُستخدم الدفن في CSS */
      return top;
    }

    function portalToBody(el) {
      if (!el) return;
      if (el.parentElement === document.body) return;
      el.__hxOrigParent = el.parentNode;
      el.__hxOrigNext = el.nextSibling;
      document.body.appendChild(el);
    }

    function restorePortal(el) {
      if (!el || !el.__hxOrigParent) return;
      try {
        if (el.__hxOrigNext && el.__hxOrigNext.parentNode === el.__hxOrigParent) {
          el.__hxOrigParent.insertBefore(el, el.__hxOrigNext);
        } else {
          el.__hxOrigParent.appendChild(el);
        }
      } catch (eR) {
        try { el.__hxOrigParent.appendChild(el); } catch (eR2) {}
      }
      el.__hxOrigParent = null;
      el.__hxOrigNext = null;
    }

    function clearPlaceStyles(el) {
      if (!el) return;
      ['position', 'top', 'left', 'right', 'bottom', 'max-height', 'transform', 'margin', 'z-index', 'width', 'visibility', 'opacity', 'pointer-events', 'display'].forEach(function (p) {
        el.style.removeProperty(p);
      });
      el.style.removeProperty('inset-inline-start');
      el.style.removeProperty('inset-inline-end');
    }

    function resetFlyPlace(fly) {
      if (!fly) return;
      fly.classList.remove('hx-nav-fly--flip', 'hx-nav-fly--fixed');
      clearPlaceStyles(fly);
      restorePortal(fly);
    }

    function resetDropPlace(drop) {
      if (!drop) return;
      drop.classList.remove('hx-nav-drop--fixed');
      clearPlaceStyles(drop);
      restorePortal(drop);
    }

    /** القائمة الرئيسية: fixed على body تحت كامل الشريط (قائمة+تبويبات) وفوق شريط العنوان */
    function placeDropInView(drop, item) {
      if (!drop || !item) return;
      ensureNavStackStyle();
      setNavMenuOpenLocal(true);
      var trigger = item.querySelector('[data-nav-menu]') || item;
      var rect = trigger.getBoundingClientRect();
      var pad = 8;
      var vw = window.innerWidth || 1024;
      var vh = window.innerHeight || 600;
      var top = menuTopFor(rect.bottom);
      portalToBody(drop);
      drop.classList.add('hx-nav-drop--fixed');
      drop.setAttribute('data-hx-nav-portal', '1');
      setImp(drop, 'position', 'fixed');
      setImp(drop, 'z-index', NAV_Z);
      setImp(drop, 'transform', 'none');
      setImp(drop, 'margin', '0');
      setImp(drop, 'visibility', 'visible');
      setImp(drop, 'opacity', '1');
      setImp(drop, 'pointer-events', 'auto');
      setImp(drop, 'display', 'block');
      setImp(drop, 'top', top + 'px');
      setImp(drop, 'left', 'auto');
      setImp(drop, 'right', Math.max(pad, Math.round(vw - rect.right)) + 'px');
      setImp(drop, 'max-height', Math.max(160, Math.min(Math.floor(vh * 0.75), vh - top - pad)) + 'px');
      setImp(drop, 'overflow-x', 'visible');
      setImp(drop, 'overflow-y', 'auto');
      setImp(drop, 'background', '#fff');
      window.requestAnimationFrame(function () {
        if (!drop.classList.contains('hx-nav-drop--fixed')) return;
        var r2 = trigger.getBoundingClientRect();
        var top2 = menuTopFor(r2.bottom);
        setImp(drop, 'top', top2 + 'px');
        setImp(drop, 'right', Math.max(pad, Math.round(vw - r2.right)) + 'px');
        setImp(drop, 'max-height', Math.max(160, Math.min(Math.floor(vh * 0.75), vh - top2 - pad)) + 'px');
        setImp(drop, 'z-index', NAV_Z);
        /* إن غطّى شريط العنوان أول عناصر القائمة فعلياً — انزل تحت الشريط */
        try {
          var dropR = drop.getBoundingClientRect();
          var probeX = Math.round((dropR.left + dropR.right) / 2);
          var probeY = Math.round(dropR.top + 10);
          var hit = document.elementFromPoint(probeX, probeY);
          var covered = !!(hit && !drop.contains(hit) && !(hit.closest && hit.closest('.hx-nav-drop, .hx-nav-fly')));
          if (covered) {
            var chromeB = screenChromeBottom();
            if (chromeB > top2) {
              top2 = chromeB;
              setImp(drop, 'top', top2 + 'px');
              setImp(drop, 'max-height', Math.max(160, Math.min(Math.floor(vh * 0.75), vh - top2 - pad)) + 'px');
            }
          }
        } catch (eC) {}
      });
    }

    /** fixed على الشاشة حتى لا تُغطّى بترويسة الجداول sticky */
    function placeFlyInView(fly, sub) {
      if (!fly || !sub) return;
      ensureNavStackStyle();
      setNavMenuOpenLocal(true);
      fly.classList.add('hx-nav-fly--fixed');
      fly.classList.remove('hx-nav-fly--flip');
      fly.style.removeProperty('inset-inline-start');
      fly.style.removeProperty('inset-inline-end');

      var pad = 8;
      var vw = window.innerWidth || 1024;
      var vh = window.innerHeight || 600;
      var anchor = sub.getBoundingClientRect();
      var maxH = Math.min(Math.floor(vh * 0.7), vh - pad * 2);
      maxH = Math.max(140, maxH);

      portalToBody(fly);
      setImp(fly, 'position', 'fixed');
      setImp(fly, 'transform', 'none');
      setImp(fly, 'margin', '0');
      setImp(fly, 'z-index', NAV_Z);
      setImp(fly, 'visibility', 'visible');
      setImp(fly, 'opacity', '1');
      setImp(fly, 'pointer-events', 'auto');
      setImp(fly, 'display', 'block');
      setImp(fly, 'background', '#fff');
      setImp(fly, 'left', 'auto');
      setImp(fly, 'right', Math.max(pad, Math.round(vw - anchor.left)) + 'px');
      setImp(fly, 'top', Math.max(pad, Math.round(anchor.top)) + 'px');
      setImp(fly, 'max-height', maxH + 'px');

      window.requestAnimationFrame(function () {
        var rect = fly.getBoundingClientRect();
        var top = anchor.top;
        var overflowBottom = top + rect.height - (vh - pad);
        if (overflowBottom > 0) top -= overflowBottom;
        if (top < pad) top = pad;
        var space = vh - pad - top;
        if (space > 0 && space < maxH) {
          maxH = Math.max(140, Math.floor(space));
          setImp(fly, 'max-height', maxH + 'px');
        }
        setImp(fly, 'top', Math.round(top) + 'px');
        setImp(fly, 'right', Math.max(pad, Math.round(vw - anchor.left)) + 'px');
        setImp(fly, 'left', 'auto');
      });
    }

    function notifyParentNavMenu(open) {
      setNavMenuOpenLocal(!!open);
      try {
        if (!window.parent || window.parent === window) return;
        window.parent.postMessage({ type: 'hypex-nav-menu', open: !!open }, '*');
      } catch (eN) {}
    }

    function syncTopnavStackHeight() {
      try {
        var h = Math.ceil(root.getBoundingClientRect().height || 0);
        if (h > 0) {
          document.documentElement.style.setProperty('--hx-topnav-stack-h', h + 'px');
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'hypex-topnav-height', height: h }, '*');
          }
        }
      } catch (eH) {}
    }

    function closeMenus(except) {
      root.querySelectorAll('.hx-nav-item.is-open').forEach(function (el) {
        if (el === except) return;
        el.classList.remove('is-open');
        var trigger = el.querySelector('[data-nav-menu]');
        if (trigger) trigger.setAttribute('aria-expanded', 'false');
        resetDropPlace(dropForItem(el));
        el.__hxDropEl = null;
      });
      var subScope = [];
      root.querySelectorAll('.hx-nav-sub.is-open').forEach(function (el) { subScope.push(el); });
      document.querySelectorAll('body > .hx-nav-drop .hx-nav-sub.is-open').forEach(function (el) { subScope.push(el); });
      subScope.forEach(function (el) {
        if (except && except.contains(el)) return;
        el.classList.remove('is-open');
        resetFlyPlace(el.__hxFlyEl || el.querySelector('.hx-nav-fly'));
        el.__hxFlyEl = null;
      });
      if (!except) {
        document.querySelectorAll('body > .hx-nav-drop.hx-nav-drop--fixed, body > .hx-nav-fly.hx-nav-fly--fixed').forEach(function (el) {
          if (el.classList.contains('hx-nav-drop')) resetDropPlace(el);
          else resetFlyPlace(el);
        });
        notifyParentNavMenu(false);
      } else {
        notifyParentNavMenu(!!root.querySelector('.hx-nav-item.is-open'));
      }
    }

    function dropForItem(item) {
      if (!item) return null;
      if (item.__hxDropEl && item.__hxDropEl.isConnected) return item.__hxDropEl;
      return item.querySelector('.hx-nav-drop');
    }

    function setItemOpen(item, open) {
      if (!item) return;
      item.classList.toggle('is-open', open);
      var trigger = item.querySelector('[data-nav-menu]');
      if (trigger) trigger.setAttribute('aria-expanded', String(open));
      var drop = dropForItem(item);
      if (!open) {
        item.querySelectorAll('.hx-nav-fly').forEach(resetFlyPlace);
        resetDropPlace(drop);
        item.__hxDropEl = null;
      } else {
        if (drop) item.__hxDropEl = drop;
        placeDropInView(drop, item);
      }
      var anyOpen = !!root.querySelector('.hx-nav-item.is-open');
      notifyParentNavMenu(anyOpen);
      if (anyOpen) syncTopnavStackHeight();
    }

    /* القائمة العلوية: فتح بالنقر فقط */
    root.querySelectorAll('.hx-nav-item').forEach(function (item) {
      var trigger = item.querySelector('[data-nav-menu]');
      if (!trigger) return;
      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var willOpen = !item.classList.contains('is-open');
        closeMenus(willOpen ? item : null);
        setItemOpen(item, willOpen);
      });
    });

    /* القائمة الجانبية (فرعية): فتح عند تمرير الماوس بعد فتح العلوية */
    root.querySelectorAll('.hx-nav-sub').forEach(function (sub) {
      var fly = sub.querySelector('.hx-nav-fly');
      if (!fly) return;

      function openFly() {
        var openSubs = [];
        root.querySelectorAll('.hx-nav-sub.is-open').forEach(function (el) { openSubs.push(el); });
        document.querySelectorAll('body > .hx-nav-drop .hx-nav-sub.is-open').forEach(function (el) { openSubs.push(el); });
        openSubs.forEach(function (other) {
          if (other !== sub && !other.contains(sub)) {
            other.classList.remove('is-open');
            resetFlyPlace(other.__hxFlyEl || other.querySelector('.hx-nav-fly'));
            other.__hxFlyEl = null;
          }
        });
        sub.classList.add('is-open');
        sub.__hxFlyEl = fly;
        placeFlyInView(fly, sub);
      }

      var closeTimer = null;
      function cancelClose() {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      }
      function scheduleClose() {
        cancelClose();
        closeTimer = setTimeout(function () {
          closeTimer = null;
          if (sub.matches(':hover') || fly.matches(':hover')) return;
          sub.classList.remove('is-open');
          resetFlyPlace(fly);
        }, 140);
      }
      sub.addEventListener('mouseenter', function () {
        cancelClose();
        openFly();
      });
      fly.addEventListener('mouseenter', function () {
        cancelClose();
        openFly();
      });
      sub.addEventListener('mouseleave', function (e) {
        if (e.relatedTarget && (sub.contains(e.relatedTarget) || fly.contains(e.relatedTarget))) return;
        scheduleClose();
      });
      fly.addEventListener('mouseleave', function (e) {
        if (e.relatedTarget && (sub.contains(e.relatedTarget) || fly.contains(e.relatedTarget))) return;
        scheduleClose();
      });
    });

    document.addEventListener('click', function (e) {
      if (e.target.closest('.hx-nav-item, .hx-nav-drop, .hx-nav-fly')) return;
      closeMenus();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeMenus();
    });
    function repositionOpenFly() {
      var openItem = root.querySelector('.hx-nav-item.is-open');
      if (openItem) {
        var drop = dropForItem(openItem) || document.querySelector('body > .hx-nav-drop.hx-nav-drop--fixed');
        if (drop) placeDropInView(drop, openItem);
      }
      var openSub = root.querySelector('.hx-nav-sub.is-open') || document.querySelector('body > .hx-nav-drop .hx-nav-sub.is-open');
      if (openSub) {
        var openFly = openSub.__hxFlyEl || openSub.querySelector('.hx-nav-fly') || document.querySelector('body > .hx-nav-fly.hx-nav-fly--fixed');
        if (openFly) placeFlyInView(openFly, openSub);
      }
    }
    window.addEventListener('resize', function () {
      syncTopnavStackHeight();
      repositionOpenFly();
    });
    window.addEventListener('scroll', repositionOpenFly, true);
    syncTopnavStackHeight();
    setTimeout(syncTopnavStackHeight, 50);
    setTimeout(syncTopnavStackHeight, 300);
  }

  /** تمييز القسم النشط من المسار الحالي (أو المسار الحقيقي عند إخفاء الروابط) */
  var base = typeof window.__HYPEX_BASE__ === 'string' ? window.__HYPEX_BASE__ : '';
  if (base && base.charAt(base.length - 1) === '/') base = base.slice(0, -1);
  var path =
    typeof window.__HYPEX_PATH__ === 'string' && window.__HYPEX_PATH__
      ? window.__HYPEX_PATH__
      : window.location.pathname || '';
  if (
    !(typeof window.__HYPEX_PATH__ === 'string' && window.__HYPEX_PATH__) &&
    base &&
    (path === base || path.indexOf(base + '/') === 0)
  ) {
    path = path.slice(base.length) || '/';
  }
  var sidebar = root || document.querySelector('.sidebar--2027');
  if (!sidebar || !path) return;

  var PREFIXES = {
    main: ['/app'],
    sales: ['/hub/sales', '/sales'],
    customers: ['/hub/customers', '/customers'],
    suppliers: ['/hub/suppliers', '/suppliers'],
    sales_reps: ['/hub/sales-reps', '/sales-reps'],
    purchases: ['/hub/purchases', '/purchases'],
    inventory: ['/hub/inventory', '/inventory'],
    accounting: ['/hub/accounting', '/accounting'],
    hr: ['/hub/hr', '/hr'],
    system: ['/hub/system', '/system', '/mobile'],
    mobile: ['/mobile'],
    favorites: ['/hub/favorites'],
    backup: ['/system/backup'],
  };

  function matchDomain(id, href) {
    if (href === '/app') return path === '/' || path === '/app';
    if (id === 'backup') return path.indexOf('backup') !== -1;
    if (id === 'system' && path.indexOf('/system/backup') === 0) return false;
    var list = PREFIXES[id] || [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (path === p || path.indexOf(p + '/') === 0) return true;
    }
    if (href && (path === href || path.indexOf(href + '/') === 0)) return true;
    return false;
  }

  sidebar.querySelectorAll('.nav-domain-link').forEach(function (a) {
    a.classList.toggle(
      'is-active',
      matchDomain(a.getAttribute('data-domain') || '', a.getAttribute('data-nav-path') || a.getAttribute('href') || '')
    );
  });
})();
