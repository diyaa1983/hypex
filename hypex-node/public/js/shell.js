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


    function resetFlyPlace(fly) {
      if (!fly) return;
      fly.style.position = '';
      fly.style.top = '';
      fly.style.left = '';
      fly.style.right = '';
      fly.style.bottom = '';
      fly.style.maxHeight = '';
      fly.style.transform = '';
      fly.style.margin = '';
      fly.style.insetInlineStart = '';
      fly.style.insetInlineEnd = '';
      fly.classList.remove('hx-nav-fly--flip');
    }

    /** القائمة الجانبية بجانب العنصر — محاذاة رأسية داخل الشاشة دون فتحها للأسفل */
    function placeFlyInView(fly, sub) {
      if (!fly) return;
      fly.style.position = '';
      fly.style.left = '';
      fly.style.right = '';
      fly.style.bottom = '';
      fly.style.transform = 'none';
      fly.style.margin = '0';
      fly.style.top = '0px';
      fly.classList.remove('hx-nav-fly--flip');

      window.requestAnimationFrame(function () {
        var pad = 8;
        var vh = window.innerHeight || 600;
        var vw = window.innerWidth || 800;
        var isRtl = (document.documentElement.getAttribute('dir') || '').toLowerCase() === 'rtl';
        var maxH = Math.min(Math.floor(vh * 0.7), vh - pad * 2);
        fly.style.maxHeight = Math.max(140, maxH) + 'px';

        var rect = fly.getBoundingClientRect();
        var overflowBottom = rect.bottom - (vh - pad);
        if (overflowBottom > 0) {
          var nextTop = -overflowBottom;
          var newTopEdge = rect.top - overflowBottom;
          if (newTopEdge < pad) nextTop += pad - newTopEdge;
          fly.style.top = Math.round(nextTop) + 'px';
          rect = fly.getBoundingClientRect();
        }
        var space = vh - pad - rect.top;
        if (space > 0 && space < maxH) {
          fly.style.maxHeight = Math.max(140, Math.floor(space)) + 'px';
        }

        /* إن خرجت أفقياً عن الشاشة اقلبها للجهة الأخرى (تبقى بجانب العنصر) */
        rect = fly.getBoundingClientRect();
        if (isRtl) {
          if (rect.left < pad - 2) fly.classList.add('hx-nav-fly--flip');
        } else {
          if (rect.right > vw - pad + 2) fly.classList.add('hx-nav-fly--flip');
        }
      });
    }

    function closeMenus(except) {
      root.querySelectorAll('.hx-nav-item.is-open').forEach(function (el) {
        if (el === except) return;
        el.classList.remove('is-open');
        var trigger = el.querySelector('[data-nav-menu]');
        if (trigger) trigger.setAttribute('aria-expanded', 'false');
      });
      root.querySelectorAll('.hx-nav-sub.is-open').forEach(function (el) {
        if (except && except.contains(el)) return;
        el.classList.remove('is-open');
        resetFlyPlace(el.querySelector('.hx-nav-fly'));
      });
    }

    function setItemOpen(item, open) {
      if (!item) return;
      item.classList.toggle('is-open', open);
      var trigger = item.querySelector('[data-nav-menu]');
      if (trigger) trigger.setAttribute('aria-expanded', String(open));
      if (!open) {
        item.querySelectorAll('.hx-nav-fly').forEach(resetFlyPlace);
      }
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
        root.querySelectorAll('.hx-nav-sub.is-open').forEach(function (other) {
          if (other !== sub && !other.contains(sub)) {
            other.classList.remove('is-open');
            resetFlyPlace(other.querySelector('.hx-nav-fly'));
          }
        });
        sub.classList.add('is-open');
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
      if (!e.target.closest('.hx-nav-item')) closeMenus();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeMenus();
    });
    window.addEventListener('resize', function () {
      var openFly = root.querySelector('.hx-nav-sub.is-open > .hx-nav-fly');
      if (openFly) placeFlyInView(openFly, openFly.parentElement);
    });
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
