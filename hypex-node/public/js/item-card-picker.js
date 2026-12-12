/**
 * قائمة المواد لبطاقة المادة — نفس أعمدة طلبات الشراء:
 * رقم المادة | الباركود | اسم المادة
 * أسهم التنقّل أسفل القائمة؛ الاختيار يعرض البطاقة بالحقول.
 */
(function () {
  'use strict';

  var root = document.getElementById('ic-pick');
  if (!root) return;

  (function styleDockCols() {
    var cols = root.querySelector('.ic-list-dock__cols');
    if (!cols) return;
    cols.setAttribute('data-ic', 'ic-list-dock__cols-inline');
    cols.style.cssText =
      'display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;align-items:center!important;' +
      'gap:10px!important;padding:4px 10px!important;background:#d8d4cc!important;border-bottom:1px solid #808080!important;' +
      'font-size:10px!important;font-weight:800!important;color:#333!important;';
    var spans = cols.querySelectorAll('span');
    if (spans[0]) spans[0].style.cssText = 'flex:0 0 5.8rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    if (spans[1]) spans[1].style.cssText = 'flex:0 0 9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    if (spans[2]) spans[2].style.cssText = 'flex:0 0 6.5rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;';
    if (spans[3]) spans[3].style.cssText = 'flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  })();

  var qEl = document.getElementById('ic-pick-q');
  var catEl = document.getElementById('ic-pick-cat');
  var listEl = document.getElementById('ic-pick-list');
  var hintEl = document.getElementById('ic-pick-hint');
  var selEl = document.getElementById('ic-list-sel');
  var navIdEl = document.getElementById('ic-card-nav-id');
  var timer = null;
  var seq = 0;
  var rows = [];
  var active = -1;
  var currentId = Number((listEl && listEl.getAttribute('data-current-id')) || 0) || 0;

  function esc(s) {
    var d = document.createElement('span');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  function skuOf(r) {
    return String(r.sku != null ? r.sku : '').trim() || '—';
  }

  function barcodeOf(r) {
    var bc = String(r.barcode != null ? r.barcode : '').trim();
    if (!bc) {
      var code = String(r.code != null ? r.code : '').trim();
      if (code && code !== String(r.sku || '').trim()) bc = code;
    }
    return bc || '—';
  }

  function nameOf(r) {
    return String(r.name_ar != null ? r.name_ar : '').trim() || '—';
  }

  function catOf(r) {
    return String(r.category_name != null ? r.category_name : (r.category || '')).trim() || '—';
  }

  function markCurrentInList(id) {
    var nid = Number(id) || 0;
    listEl.querySelectorAll('.ic-pick__row').forEach(function (btn, idx) {
      var isCur = nid > 0 && Number(btn.getAttribute('data-id')) === nid;
      btn.classList.toggle('is-current', isCur);
      btn.style.background = isCur ? '#dce8ff' : idx % 2 ? '#f7f7f7' : '#fff';
    });
    listEl.setAttribute('data-current-id', String(nid || 0));
  }

  function notifyEmbedNav(href) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'manager:mdi-parent-nav', href: href }, window.location.origin);
      }
    } catch (e) {}
  }

  function openItem(id) {
    var n = Number(id);
    if (!n) return;
    if (n === currentId) {
      markCurrentInList(n);
      return;
    }
    if (root.dataset.loading === '1') return;
    root.dataset.loading = '1';
    var listScroll = listEl.scrollTop;
    var url = '/inventory/items/' + n;
    fetch(url, {
      credentials: 'same-origin',
      headers: { Accept: 'text/html', 'X-Requested-With': 'XMLHttpRequest' },
    })
      .then(function (r) {
        if (!r.ok) throw new Error('http');
        return r.text();
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var newForm = doc.querySelector('#item-form');
        var oldForm = document.querySelector('#item-form');
        var newTb = doc.querySelector('.si-doc-toolbar');
        var oldTb = document.querySelector('.si-doc-toolbar');
        if (!newForm || !oldForm) {
          window.location.href = url;
          return;
        }
        if (newTb && oldTb) oldTb.replaceWith(document.importNode(newTb, true));
        oldForm.replaceWith(document.importNode(newForm, true));
        var newSel = doc.querySelector('#ic-list-sel');
        if (newSel && selEl) selEl.textContent = newSel.textContent || '';
        if (navIdEl) navIdEl.value = String(n);
        try { history.pushState({ icItemId: n }, '', url); } catch (e) {}
        currentId = n;
        markCurrentInList(n);
        listEl.scrollTop = listScroll;
        if (typeof window.HxItemCardBind === 'function') window.HxItemCardBind();
        notifyEmbedNav(window.location.href);
      })
      .catch(function () {
        window.location.href = url;
      })
      .finally(function () {
        root.dataset.loading = '0';
      });
  }

  function focusForm() {
    var el =
      document.querySelector('#item-form input[name="name_ar"]') ||
      document.querySelector('#item-form input[name="barcode"]');
    if (!el) return;
    try {
      if (typeof el.focus === 'function') el.focus({ preventScroll: true });
      else el.focus();
      if (typeof el.select === 'function') el.select();
    } catch (e) {
      try { el.focus(); } catch (e2) { /* ignore */ }
    }
  }

  function focusListSearch() {
    if (!qEl) return;
    try {
      if (typeof qEl.focus === 'function') qEl.focus({ preventScroll: true });
      else qEl.focus();
      qEl.select();
      // لا scrollIntoView للجذر — كان يحرّك الإطار ويسبب ارتجاجًا
    } catch (e) {
      /* ignore */
    }
  }

  function setActive(i, opts) {
    var buttons = listEl.querySelectorAll('.ic-pick__row');
    if (!buttons.length) {
      active = -1;
      return;
    }
    if (i < 0) i = 0;
    if (i >= buttons.length) i = buttons.length - 1;
    if (i === active && !(opts && opts.force)) {
      // لا تمرير/إعادة رسم إن لم يتغيّر الصف — يمنع الارتجاج
      return;
    }
    active = i;
    var doScroll = !!(opts && opts.scroll);
    buttons.forEach(function (btn, idx) {
      var on = idx === active;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && doScroll) {
        try {
          btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        } catch (e) {
          /* ignore */
        }
      }
    });
  }

  function render(list, meta) {
    rows = Array.isArray(list) ? list : [];
    if (!rows.length) {
      listEl.innerHTML = '';
      hintEl.textContent = meta || 'لا توجد نتائج';
      active = -1;
      return;
    }
    hintEl.textContent = meta || rows.length + ' مادة — اختر لعرض البطاقة بالأسفل';
    var rowStyle =
      'display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;' +
      'align-items:center!important;gap:10px!important;width:100%!important;' +
      'box-sizing:border-box!important;margin:0!important;padding:6px 10px!important;' +
      'border:none!important;border-bottom:1px solid #e0e0e0!important;border-radius:0!important;' +
      'text-align:start!important;cursor:pointer;font:inherit;color:inherit;' +
      'min-height:30px!important;white-space:nowrap!important;';
    var skuStyle =
      'flex:0 0 5.8rem!important;display:block!important;overflow:hidden!important;text-overflow:ellipsis!important;' +
      'white-space:nowrap!important;font:700 12px ui-monospace,Consolas,monospace!important;color:#1e4d8c!important;line-height:1.2!important;';
    var bcStyle =
      'flex:0 0 9rem!important;display:block!important;overflow:hidden!important;text-overflow:ellipsis!important;' +
      'white-space:nowrap!important;font:700 12px ui-monospace,Consolas,monospace!important;color:#1e4d8c!important;line-height:1.2!important;';
    var catStyle =
      'flex:0 0 6.5rem!important;display:block!important;overflow:hidden!important;text-overflow:ellipsis!important;' +
      'white-space:nowrap!important;font:700 11px Tahoma,Arial,sans-serif!important;color:#334155!important;' +
      'background:#f1f5f9!important;border:1px solid #cbd5e1!important;border-radius:3px!important;' +
      'padding:1px 6px!important;text-align:center!important;line-height:1.3!important;box-sizing:border-box!important;';
    var nameStyle =
      'flex:1 1 auto!important;min-width:0!important;display:block!important;overflow:hidden!important;text-overflow:ellipsis!important;' +
      'white-space:nowrap!important;font:700 12px Tahoma,Arial,sans-serif!important;color:#0f172a!important;' +
      'line-height:1.2!important;flex-direction:unset!important;gap:0!important;';
    listEl.innerHTML = rows
      .map(function (r, i) {
        var id = Number(r.id) || 0;
        var isCur = currentId && id === currentId;
        var bg = isCur ? '#dce8ff' : i % 2 ? '#f7f7f7' : '#fff';
        return (
          '<button type="button" class="ic-pick__row ic-pick__row--item' +
          (isCur ? ' is-current' : '') +
          '" role="option" data-id="' +
          esc(id) +
          '" data-i="' +
          i +
          '" aria-selected="false" title="' +
          esc([skuOf(r), barcodeOf(r), catOf(r), nameOf(r)].join(' · ')) +
          '" style="' +
          rowStyle +
          'background:' +
          bg +
          '!important;">' +
          '<span class="ic-pick__sku" dir="ltr" style="' +
          skuStyle +
          '">' +
          esc(skuOf(r)) +
          '</span>' +
          '<span class="ic-pick__bc" dir="ltr" style="' +
          bcStyle +
          '">' +
          esc(barcodeOf(r)) +
          '</span>' +
          '<span class="ic-pick__cat" style="' +
          catStyle +
          '">' +
          esc(catOf(r)) +
          '</span>' +
          '<strong class="ic-pick__name" style="' +
          nameStyle +
          '">' +
          esc(nameOf(r)) +
          '</strong>' +
          '</button>'
        );
      })
      .join('');

    var curIdx = -1;
    if (currentId) {
      for (var j = 0; j < rows.length; j++) {
        if (Number(rows[j].id) === currentId) {
          curIdx = j;
          break;
        }
      }
    }
    setActive(curIdx >= 0 ? curIdx : 0, { force: true });
    if (curIdx >= 0 && selEl && rows[curIdx]) {
      selEl.textContent = nameOf(rows[curIdx]);
    }
  }

  function selectedCat() {
    return catEl ? String(catEl.value || '').trim() : '';
  }

  function loadCategories() {
    if (!catEl || catEl.dataset.loaded === '1') return Promise.resolve();
    return fetch('/api/lookup/item-categories', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var cur = selectedCat();
        catEl.innerHTML = '<option value="">كل الفئات</option>';
        (data.rows || []).forEach(function (row) {
          var id = row.id != null ? String(row.id) : '';
          if (!id) return;
          var o = document.createElement('option');
          o.value = id;
          o.textContent = String(row.name || row.name_ar || row.code || id);
          catEl.appendChild(o);
        });
        if (cur) catEl.value = cur;
        catEl.dataset.loaded = '1';
      })
      .catch(function () { /* ignore */ });
  }

  function search(q) {
    var my = ++seq;
    hintEl.textContent = 'جاري البحث…';
    var url = '/api/lookup/items?q=' + encodeURIComponent(q || '') + '&limit=500';
    var cat = selectedCat();
    if (cat) url += '&cat=' + encodeURIComponent(cat);
    fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        if (my !== seq) return;
        if (!data || !data.ok) {
          render([], (data && data.error) || 'تعذّر البحث');
          return;
        }
        render(data.rows || [], '');
      })
      .catch(function () {
        if (my !== seq) return;
        render([], 'تعذّر الاتصال');
      });
  }

  function gotoByNavId(raw) {
    var s = String(raw || '').trim();
    if (!s) {
      focusListSearch();
      return;
    }
    var n = Number(s);
    if (Number.isFinite(n) && n > 0) {
      openItem(n);
      return;
    }
    if (qEl) {
      qEl.value = s;
      search(s);
      focusListSearch();
    }
  }

  listEl.addEventListener('click', function (e) {
    var btn = e.target.closest('.ic-pick__row');
    if (!btn) return;
    openItem(btn.getAttribute('data-id'));
  });

  listEl.addEventListener('mouseover', function (e) {
    var btn = e.target.closest('.ic-pick__row');
    if (!btn) return;
    var i = Number(btn.getAttribute('data-i'));
    if (!isNaN(i)) setActive(i);
  });

  if (catEl) {
    catEl.addEventListener('change', function () {
      search(qEl ? qEl.value : '');
    });
  }

  if (qEl) {
    qEl.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        search(qEl.value);
      }, 180);
    });

    qEl.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive(active + 1, { scroll: true });
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive(active - 1, { scroll: true });
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (active >= 0 && rows[active]) openItem(rows[active].id);
      }
    });
  }

  if (navIdEl) {
    navIdEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        gotoByNavId(navIdEl.value);
      }
    });
  }

  document.addEventListener('click', function (e) {
    var trigger =
      e.target && e.target.closest && e.target.closest('[data-hx-item-picker]');
    if (!trigger) return;
    e.preventDefault();
    focusListSearch();
  });

  window.HxItemPicker = {
    open: focusListSearch,
    close: function () {},
    search: search,
  };

  window.addEventListener('popstate', function (e) {
    var id = 0;
    if (e.state && e.state.icItemId) id = Number(e.state.icItemId);
    if (!id) {
      var m = String(location.pathname || '').match(/\/items\/(\d+)/);
      id = m ? Number(m[1]) : 0;
    }
    if (id > 0 && id !== currentId) {
      currentId = 0;
      openItem(id);
    }
  });

  loadCategories().then(function () {
    search(qEl ? qEl.value : '');
  });
  if (!currentId && qEl) {
    setTimeout(focusListSearch, 40);
  }
})();
