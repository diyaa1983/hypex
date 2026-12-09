/**
 * نافذة اختيار مندوب/عميل (ومتشابهاتها) بطراز قائمة المواد (hx-lk).
 */
(function () {
  'use strict';

  var modal = null;
  var state = null;
  var qTimer = null;

  var ORA_JSON = {
    sales_rep_id: ['report-sales-reps-json', 'ora-imv-reps-json'],
    customer_id: ['report-sales-customers-json', 'ora-imv-customers-json'],
    category_id: ['report-sales-categories-json', 'ora-imv-categories-json'],
    item_code: ['ora-imv-items-json'],
    report_year: ['ora-imv-years-json', 'report-sales-years-json'],
    report_month: ['ora-imv-months-json', 'report-sales-months-json'],
    report_day: ['ora-imv-days-json']
  };

  var ORA_ROOT_JSON = {
    'ora-imv-rep-multi': 'ora-imv-reps-json',
    'ora-imv-cat-multi': 'ora-imv-categories-json',
    'ora-imv-item-multi': 'ora-imv-items-json',
    'ora-imv-year-multi': 'ora-imv-years-json',
    'ora-imv-month-multi': 'ora-imv-months-json',
    'ora-imv-day-multi': 'ora-imv-days-json',
    'ora-rep-multi': 'report-sales-reps-json',
    'ora-cust-multi': 'report-sales-customers-json',
    'ora-cat-multi': 'report-sales-categories-json',
    'ora-year-multi': 'report-sales-years-json',
    'ora-month-multi': 'report-sales-months-json'
  };

  function esc(s) {
    var d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  function ensureModal() {
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'hx-entity-lk';
    modal.className = 'hx-lk hx-entity-lk';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="hx-lk__backdrop" data-hx-ent-close="1"></div>' +
      '<div class="hx-lk__panel" role="dialog" aria-modal="true" aria-labelledby="hx-ent-title">' +
      '<header class="hx-lk__head">' +
      '<div><p class="hx-lk__kicker" id="hx-ent-kicker">اختيار</p>' +
      '<h2 id="hx-ent-title">القائمة</h2></div>' +
      '<button type="button" class="hx-lk__x" data-hx-ent-close="1" aria-label="إغلاق">×</button>' +
      '</header>' +
      '<div class="hx-lk__search">' +
      '<input type="search" id="hx-ent-q" class="hx-lk__input" placeholder="…ابحث" autocomplete="off">' +
      '</div>' +
      '<div class="hx-lk__cols" id="hx-ent-cols" role="row">' +
      '<div class="hx-lk__cols-check" aria-hidden="true"></div>' +
      '<div class="hx-lk__cols-code" id="hx-ent-col-code">الرمز</div>' +
      '<div class="hx-lk__cols-name" id="hx-ent-col-name">الاسم</div>' +
      '</div>' +
      '<div class="hx-lk__list" id="hx-ent-list" role="listbox"></div>' +
      '<footer class="hx-lk__foot">' +
      '<span class="hx-lk__foot-hint" id="hx-ent-hint">✓ عدة عناصر ثم إضافة · نقر مزدوج لعنصر واحد · Esc للإغلاق</span>' +
      '<button type="button" class="hx-lk__add" id="hx-ent-add" disabled>إضافة المحدد</button>' +
      '<button type="button" class="hx-lk__link" id="hx-ent-all">تحديد الكل / إلغاء</button>' +
      '</footer></div>';
    document.body.appendChild(modal);

    modal.addEventListener('click', function (e) {
      var t = e.target;
      if (t && t.getAttribute && t.getAttribute('data-hx-ent-close')) close();
    });

    var qEl = modal.querySelector('#hx-ent-q');
    qEl.addEventListener('input', function () {
      clearTimeout(qTimer);
      qTimer = setTimeout(function () {
        var needle = qEl.value || '';
        renderList(needle);
        if (state && typeof state.onSearch === 'function') {
          state.onSearch(needle, function (extra) {
            if (!state || !Array.isArray(extra) || !extra.length) return;
            var seen = {};
            state.items.forEach(function (it) {
              seen[String(it.id)] = true;
            });
            extra.forEach(function (it) {
              if (!it || it.id == null || seen[String(it.id)]) return;
              seen[String(it.id)] = true;
              state.items.push({
                id: it.id,
                code: String(it.code || ''),
                label: String(it.label || it.name || ''),
              });
            });
            renderList((modal.querySelector('#hx-ent-q') || {}).value || '');
          });
        }
      }, 160);
    });
    qEl.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        apply();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        var first = modal.querySelector('.hx-lk__row');
        if (first) first.focus();
      }
    });

    modal.querySelector('#hx-ent-add').addEventListener('click', function (e) {
      e.preventDefault();
      apply();
    });
    modal.querySelector('#hx-ent-all').addEventListener('click', function (e) {
      e.preventDefault();
      toggleSelectAll();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && !modal.hidden) {
        e.preventDefault();
        close();
      }
    });

    return modal;
  }

  function selectedCount() {
    if (!state) return 0;
    var n = 0;
    Object.keys(state.sel).forEach(function (k) {
      if (state.sel[k]) n += 1;
    });
    return n;
  }

  function updateAddBtn() {
    if (!modal || !state) return;
    var btn = modal.querySelector('#hx-ent-add');
    var n = selectedCount();
    if (state.allowEmptyAsAll && n < 1) {
      btn.disabled = false;
      btn.textContent = state.applyAllLabel || 'اعتماد الكل';
    } else {
      btn.disabled = n < 1;
      btn.textContent = n > 0 ? 'إضافة المحدد (' + n + ')' : 'إضافة المحدد';
    }
  }

  function toggleSelectAll() {
    if (!state) return;
    var ids = state.items.map(function (it) {
      return String(it.id);
    });
    var allOn = ids.length > 0 && ids.every(function (id) {
      return !!state.sel[id];
    });
    state.sel = {};
    if (!allOn) {
      ids.forEach(function (id) {
        state.sel[id] = true;
      });
    }
    renderList((modal.querySelector('#hx-ent-q') || {}).value || '');
    updateAddBtn();
  }

  function setRowSelected(row, it, on) {
    if (!row || !it || !state) return;
    var id = String(it.id);
    var cb = row.querySelector('.hx-lk__check');
    if (on) {
      state.sel[id] = true;
      row.classList.add('is-selected');
      if (cb) cb.checked = true;
    } else {
      delete state.sel[id];
      row.classList.remove('is-selected');
      if (cb) cb.checked = false;
    }
    updateAddBtn();
  }

  function renderList(needle) {
    if (!modal || !state) return;
    var list = modal.querySelector('#hx-ent-list');
    var q = String(needle || '')
      .trim()
      .toLowerCase();
    list.innerHTML = '';
    var shown = 0;
    state.items.forEach(function (it) {
      var code = String(it.code || '');
      var label = String(it.label || it.name || '');
      var hay = (code + ' ' + label + ' ' + String(it.id || '')).toLowerCase();
      if (q && hay.indexOf(q) < 0) return;
      shown += 1;
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'hx-lk__row hx-lk__row--item hx-lk__row--party';
      row.setAttribute('data-id', String(it.id));
      if (state.sel[String(it.id)]) row.classList.add('is-selected');
      var codeShow = code || String(it.id || '');
      row.innerHTML =
        '<input type="checkbox" class="hx-lk__check" tabindex="-1"' +
        (state.sel[String(it.id)] ? ' checked' : '') +
        '>' +
        '<span class="hx-lk__code" dir="ltr">' +
        esc(codeShow) +
        '</span>' +
        '<span class="hx-lk__nm">' +
        esc(label || codeShow) +
        '</span>';
      row.addEventListener('click', function (e) {
        if (state.single) {
          var on = true;
          if (e.target && e.target.classList && e.target.classList.contains('hx-lk__check')) {
            on = !!e.target.checked;
          } else {
            on = !state.sel[String(it.id)];
          }
          state.sel = {};
          Array.prototype.forEach.call(list.querySelectorAll('.hx-lk__row'), function (r) {
            r.classList.remove('is-selected');
            var c = r.querySelector('.hx-lk__check');
            if (c) c.checked = false;
          });
          if (on) setRowSelected(row, it, true);
          else updateAddBtn();
          return;
        }
        if (e.target && e.target.classList && e.target.classList.contains('hx-lk__check')) {
          setRowSelected(row, it, e.target.checked);
          return;
        }
        setRowSelected(row, it, !state.sel[String(it.id)]);
      });
      row.addEventListener('dblclick', function (e) {
        e.preventDefault();
        state.sel = {};
        state.sel[String(it.id)] = true;
        apply();
      });
      list.appendChild(row);
    });
    if (!shown) {
      list.innerHTML = '<div class="hx-lk__empty">لا نتائج مطابقة</div>';
    }
    updateAddBtn();
  }

  function apply() {
    if (!state) return;
    var ids = Object.keys(state.sel).filter(function (k) {
      return state.sel[k];
    });
    var items = state.items.filter(function (it) {
      return !!state.sel[String(it.id)];
    });
    var cb = state.onApply;
    close();
    if (typeof cb === 'function') cb(ids, items);
  }

  function open(opts) {
    opts = opts || {};
    ensureModal();
    state = {
      title: opts.title || 'اختيار',
      kicker: opts.kicker || 'فلاتر التقرير',
      items: Array.isArray(opts.items) ? opts.items.slice() : [],
      sel: {},
      single: !!opts.single,
      allowEmptyAsAll: opts.allowEmptyAsAll !== false,
      applyAllLabel: opts.applyAllLabel || 'اعتماد الكل',
      onApply: opts.onApply || null,
      onSearch: typeof opts.onSearch === 'function' ? opts.onSearch : null,
      hint:
        opts.hint ||
        (opts.single
          ? '✓ اختر عنصراً ثم إضافة · نقر مزدوج للتأكيد · Esc للإغلاق'
          : '✓ عدة عناصر ثم إضافة · نقر مزدوج لعنصر واحد · Esc للإغلاق'),
    };
    (opts.selectedIds || []).forEach(function (id) {
      if (id != null && String(id) !== '') state.sel[String(id)] = true;
    });
    modal.querySelector('#hx-ent-title').textContent = state.title;
    modal.querySelector('#hx-ent-kicker').textContent = state.kicker;
    modal.querySelector('#hx-ent-hint').textContent = state.hint;
    var colCode = modal.querySelector('#hx-ent-col-code');
    var colName = modal.querySelector('#hx-ent-col-name');
    if (colCode) colCode.textContent = opts.colCode || 'الرمز';
    if (colName) colName.textContent = opts.colName || 'الاسم';
    var allBtn = modal.querySelector('#hx-ent-all');
    if (allBtn) allBtn.hidden = !!state.single;
    var qEl = modal.querySelector('#hx-ent-q');
    qEl.value = '';
    modal.classList.toggle('is-large', !!opts.large);
    modal.hidden = false;
    document.body.classList.add('hx-entity-lk-open');
    renderList('');
    setTimeout(function () {
      try {
        qEl.focus();
        qEl.select();
      } catch (eF) {}
    }, 30);
  }

  function close() {
    if (!modal) return;
    modal.hidden = true;
    document.body.classList.remove('hx-entity-lk-open');
    state = null;
  }

  function readJson(el) {
    if (!el) return [];
    try {
      var data = JSON.parse(el.textContent || '[]');
      return Array.isArray(data) ? data : [];
    } catch (e) {
      return [];
    }
  }

  function normalizeItems(raw) {
    return (raw || [])
      .map(function (r) {
        var id = r.id != null ? r.id : r.value != null ? r.value : r.code;
        var label = String(r.label || r.name || r.name_ar || r.text || '').trim();
        var code = String(r.code || r.sku || r.barcode || r.man_no || '').trim();
        return { id: id, code: code, label: label };
      })
      .filter(function (it) {
        return it.id != null && String(it.id) !== '';
      });
  }

  function detectKind(root) {
    var id = String((root && root.id) || '').toLowerCase();
    if (id.indexOf('rep') >= 0) return 'rep';
    if (id.indexOf('cust') >= 0 || id.indexOf('customer') >= 0) return 'customer';
    var name = '';
    if (root && root.getAttribute) name = String(root.getAttribute('data-ora-name') || '').toLowerCase();
    if (name.indexOf('rep') >= 0) return 'rep';
    if (name.indexOf('cust') >= 0 || name.indexOf('customer') >= 0) return 'customer';
    return 'entity';
  }

  function titlesFor(kind) {
    if (kind === 'rep') {
      return { title: 'اختيار المندوبين', kicker: 'المندوبون', all: 'كل المندوبين', many: 'مندوبون محددون', one: 'مندوب', colCode: 'الرقم', colName: 'اسم المندوب' };
    }
    if (kind === 'customer') {
      return { title: 'اختيار العملاء', kicker: 'العملاء', all: 'كل العملاء', many: 'عملاء محددون', one: 'عميل', colCode: 'الرمز', colName: 'اسم العميل' };
    }
    if (kind === 'category') {
      return { title: 'اختيار الفئات', kicker: 'الفئات', all: 'كل الفئات', many: 'فئات محددة', one: 'فئة', colCode: 'الرمز', colName: 'اسم الفئة' };
    }
    if (kind === 'item') {
      return { title: 'اختيار المواد', kicker: 'المواد', all: 'كل المواد', many: 'مواد محددة', one: 'مادة', colCode: 'الرقم', colName: 'اسم المادة' };
    }
    if (kind === 'year') {
      return { title: 'اختيار السنوات', kicker: 'السنوات', all: 'كل السنوات', many: 'سنوات محددة', one: 'سنة', colCode: 'السنة', colName: 'البيان' };
    }
    if (kind === 'month') {
      return { title: 'اختيار الأشهر', kicker: 'الأشهر', all: 'كل الأشهر', many: 'أشهر محددة', one: 'شهر', colCode: 'الرقم', colName: 'الشهر' };
    }
    if (kind === 'day') {
      return { title: 'اختيار الأيام', kicker: 'الأيام', all: 'كل الأيام', many: 'أيام محددة', one: 'يوم', colCode: 'اليوم', colName: 'البيان' };
    }
    return { title: 'اختيار', kicker: 'القائمة', all: 'الكل', many: 'عناصر محددة', one: 'عنصر', colCode: 'الرمز', colName: 'الاسم' };
  }

  function enhanceSmartCust(root) {
    // المندوب/العميل يبقيان قائمة ذكية أسفل الحقل — لا مودال
    return;
    if (!root || root.getAttribute('data-hx-ent-bound') === '1') return;
    var toggle = root.querySelector('.hx-smart-cust-toggle');
    if (!toggle) return;
    root.setAttribute('data-hx-ent-bound', '1');

    var kind = detectKind(root);
    var meta = titlesFor(kind);
    var labelEl = root.querySelector('.hx-smart-cust-toggle-text');
    var panel = root.querySelector('.hx-smart-cust-panel');
    var list = root.querySelector('.hx-smart-cust-list');
    var hiddenHost = root.querySelector('[id$="-hidden"]');
    var allCb =
      root.querySelector('input[type="checkbox"][id$="-all"]') ||
      root.querySelector('input[type="checkbox"][id*="-all"]');
    var jsonEl = root.querySelector('script[type="application/json"]');

    var fieldName = kind === 'rep' ? 'sales_rep_id' : 'customer_id';
    if (hiddenHost) {
      var sample = hiddenHost.querySelector('input[type="hidden"]');
      if (sample && sample.name) fieldName = sample.name;
    }

    var oneCls = kind === 'rep' ? 'hx-rep-one' : 'hx-cust-one';
    if (list) {
      var sampleOne = list.querySelector('input[type="checkbox"]');
      if (sampleOne && sampleOne.className) {
        var m = String(sampleOne.className).match(/\b(hx-[a-z0-9_-]+-one)\b/);
        if (m) oneCls = m[1];
      }
    }

    var allLabel = meta.all;
    if (allCb && allCb.parentElement) {
      var sp = allCb.parentElement.querySelector('span');
      if (sp && String(sp.textContent || '').trim()) allLabel = String(sp.textContent).trim();
    }

    function currentSelectedIds() {
      var ids = [];
      if (hiddenHost) {
        Array.prototype.forEach.call(hiddenHost.querySelectorAll('input[type="hidden"]'), function (inp) {
          if (inp.value) ids.push(String(inp.value));
        });
      }
      if (!ids.length && list) {
        Array.prototype.forEach.call(list.querySelectorAll('input[type="checkbox"].' + oneCls + ':checked'), function (inp) {
          ids.push(String(inp.value));
        });
      }
      return ids;
    }

    function loadItems() {
      var raw = normalizeItems(readJson(jsonEl));
      if (raw.length) return raw;
      var out = [];
      if (list) {
        Array.prototype.forEach.call(list.querySelectorAll('.hx-cust-check-item'), function (lab) {
          if (lab.classList.contains('hx-cust-check-item--all')) return;
          var inp = lab.querySelector('input[type="checkbox"]');
          if (!inp || !inp.classList.contains(oneCls)) return;
          var text = String(lab.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          out.push({ id: inp.value, code: '', label: text });
        });
      }
      return out;
    }

    function applyToDom(ids, items) {
      var idSet = {};
      ids.forEach(function (id) {
        idSet[String(id)] = true;
      });
      if (list) {
        Array.prototype.forEach.call(list.querySelectorAll('input[type="checkbox"].' + oneCls), function (inp) {
          inp.checked = !!idSet[String(inp.value)];
        });
      }
      if (allCb) allCb.checked = ids.length < 1;
      if (hiddenHost) {
        hiddenHost.innerHTML = '';
        ids.forEach(function (id) {
          var inp = document.createElement('input');
          inp.type = 'hidden';
          inp.name = fieldName;
          inp.value = String(id);
          hiddenHost.appendChild(inp);
        });
      }
      if (labelEl) {
        if (ids.length < 1) labelEl.textContent = allLabel;
        else if (ids.length === 1) {
          var one = (items && items[0]) || null;
          if (one) {
            labelEl.textContent = one.code ? one.code + ' — ' + one.label : one.label || meta.one;
          } else labelEl.textContent = meta.one;
        } else labelEl.textContent = ids.length + ' ' + meta.many;
      }
      if (panel) {
        panel.hidden = true;
        panel.setAttribute('hidden', '');
      }
      toggle.setAttribute('aria-expanded', 'false');
      try {
        root.dispatchEvent(new CustomEvent('hx-entity-change', { bubbles: true, detail: { ids: ids, kind: kind } }));
      } catch (e0) {}
    }

    toggle.addEventListener(
      'click',
      function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        open({
          title: meta.title,
          kicker: meta.kicker,
          colCode: meta.colCode,
          colName: meta.colName,
          items: loadItems(),
          selectedIds: currentSelectedIds(),
          allowEmptyAsAll: true,
          applyAllLabel: 'اعتماد «' + allLabel + '»',
          onApply: applyToDom,
        });
      },
      true
    );
  }

  function loadOraItems(root, name) {
    var api = root && root.__oraApi;
    if (api && typeof api.visibleItems === 'function') {
      var vis = api.visibleItems();
      if (vis && vis.length) return normalizeItems(vis);
    }
    if (api && typeof api.allItems === 'function') {
      var all = api.allItems();
      if (all && all.length) return normalizeItems(all);
    }
    if (root && root.__hxOraItems && root.__hxOraItems.length) {
      return root.__hxOraItems.slice();
    }
    var ids = [];
    var mapped = ORA_JSON[name];
    if (Array.isArray(mapped)) ids = ids.concat(mapped);
    else if (mapped) ids.push(mapped);
    if (root && root.id && ORA_ROOT_JSON[root.id]) ids.push(ORA_ROOT_JSON[root.id]);
    // تخمين شائع: ora-imv-rep-multi → ora-imv-reps-json
    if (root && root.id) {
      var guess = String(root.id).replace(/-multi$/, '-json');
      ids.push(guess);
      if (guess.indexOf('-rep-') >= 0) ids.push(guess.replace('-rep-', '-reps-'));
      if (guess.indexOf('-cat-') >= 0) ids.push(guess.replace('-cat-', '-categories-'));
      if (guess.indexOf('-item-') >= 0) ids.push(guess.replace('-item-', '-items-'));
      if (guess.indexOf('-year-') >= 0) ids.push(guess.replace('-year-', '-years-'));
      if (guess.indexOf('-month-') >= 0) ids.push(guess.replace('-month-', '-months-'));
      if (guess.indexOf('-day-') >= 0) ids.push(guess.replace('-day-', '-days-'));
    }
    var seenId = {};
    for (var i = 0; i < ids.length; i += 1) {
      var jid = ids[i];
      if (!jid || seenId[jid]) continue;
      seenId[jid] = true;
      var el = document.getElementById(jid);
      var raw = normalizeItems(readJson(el));
      if (raw.length) {
        if (root) root.__hxOraItems = raw.slice();
        return raw;
      }
    }
    var panel = root.querySelector('[data-ora-multi-panel]');
    var out = [];
    if (panel) {
      Array.prototype.forEach.call(panel.querySelectorAll('.ora-multi-item'), function (row) {
        var cb = row.querySelector('input[type="checkbox"]');
        var nm = row.querySelector('.ora-multi-name');
        var code = row.querySelector('.ora-multi-code');
        if (!cb) return;
        out.push({
          id: cb.value || '',
          code: code ? String(code.textContent || '').trim() : '',
          label: nm ? String(nm.textContent || '').trim() : String(cb.value || ''),
        });
      });
    }
    out = out.filter(function (it) {
      return String(it.id) !== '';
    });
    if (root && out.length) root.__hxOraItems = out.slice();
    return out;
  }

  function oraKind(nameLc, rootId) {
    nameLc = String(nameLc || '').toLowerCase();
    rootId = String(rootId || '').toLowerCase();
    if (nameLc === 'sales_rep_id' || nameLc === 'rep_id' || rootId.indexOf('-rep-') >= 0 || /(?:^|-)rep(?:-|$)/.test(rootId))
      return 'rep';
    if (nameLc === 'customer_id' || nameLc.indexOf('customer') >= 0 || rootId.indexOf('cust') >= 0) return 'customer';
    if (nameLc === 'category_id' || rootId.indexOf('cat') >= 0) return 'category';
    if (nameLc === 'item_code' || nameLc === 'item_id' || rootId.indexOf('item') >= 0) return 'item';
    if (nameLc === 'report_year' || nameLc === 'year' || rootId.indexOf('year') >= 0) return 'year';
    if (nameLc === 'report_month' || nameLc === 'month' || rootId.indexOf('month') >= 0) return 'month';
    if (nameLc === 'report_day' || nameLc === 'day' || rootId.indexOf('day') >= 0) return 'day';
    return '';
  }

  function enhanceOraMulti(root) {
    if (!root || root.getAttribute('data-hx-ent-bound') === '1') return;
    var name = String(root.getAttribute('data-ora-name') || '');
    var nameLc = name.toLowerCase();
    var kind = oraKind(nameLc, root.id || '');
    if (!kind) return;
    var rid = String(root.id || '');
    // المندوب والعميل والفئات: قائمة منسدلة عادية — المودال للمواد فقط
    if (kind === 'rep' || kind === 'customer' || kind === 'category') return;
    // كشف حركات مادة: نافذة كبيرة للمواد فقط — باقي القوائم منسدلة عادية
    if (rid.indexOf('ora-imv-') === 0 && kind !== 'item') return;
    // سنة/شهر/يوم تبقى دائماً قائمة عادية
    if (kind === 'year' || kind === 'month' || kind === 'day') return;
    var btn = root.querySelector('[data-ora-multi-btn]');
    var panel = root.querySelector('[data-ora-multi-panel]');
    if (!btn || !panel) return;
    root.setAttribute('data-hx-ent-bound', '1');

    var meta = titlesFor(kind);
    var emptyLabel = root.getAttribute('data-ora-empty') || meta.all;
    var useLarge = kind === 'item';

    function selectedIds() {
      var api = root.__oraApi;
      if (api && typeof api.selectedIds === 'function') return api.selectedIds() || [];
      return Array.prototype.slice
        .call(root.querySelectorAll('input[data-ora-hidden]'))
        .map(function (inp) {
          return String(inp.value);
        })
        .filter(Boolean);
    }

    function applyIds(ids) {
      var api = root.__oraApi;
      if (api && typeof api.setSelectedIds === 'function') {
        api.setSelectedIds(ids);
      } else {
        root.querySelectorAll('input[data-ora-hidden]').forEach(function (n) {
          n.remove();
        });
        ids.forEach(function (id) {
          var input = document.createElement('input');
          input.type = 'hidden';
          input.name = name || 'id';
          input.value = String(id);
          input.setAttribute('data-ora-hidden', '1');
          root.appendChild(input);
        });
        if (!ids.length) btn.textContent = emptyLabel;
        else if (ids.length === 1) {
          var items = loadOraItems(root, name);
          var one = null;
          for (var i = 0; i < items.length; i += 1) {
            if (String(items[i].id) === String(ids[0])) {
              one = items[i];
              break;
            }
          }
          btn.textContent = one ? one.label || one.code || ids[0] : ids[0];
        } else btn.textContent = ids.length + ' محدد';
      }
      panel.hidden = true;
      try {
        root.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (e1) {}
      try {
        root.dispatchEvent(new CustomEvent('ora-multi-change', { bubbles: true }));
      } catch (e2) {}
    }

    function openPicker() {
      open({
        title: meta.title,
        kicker: meta.kicker,
        colCode: meta.colCode,
        colName: meta.colName,
        items: loadOraItems(root, name),
        selectedIds: selectedIds(),
        allowEmptyAsAll: true,
        large: useLarge,
        applyAllLabel: 'اعتماد «' + emptyLabel + '»',
        onApply: function (ids) {
          applyIds(ids);
        },
      });
    }

    btn.addEventListener(
      'click',
      function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        panel.hidden = true;
        var items = loadOraItems(root, name);
        if (!items.length) {
          setTimeout(function () {
            openPicker();
          }, 80);
          return;
        }
        openPicker();
      },
      true
    );
  }


  function enhanceReportCustPick(root) {
    // قائمة ذكية أسفل الحقل — لا تحويل إلى مودال
    return;
    if (!root || root.getAttribute('data-hx-ent-bound') === '1') return;
    // منتقي المندوب/العميل المخصص يفتح النافذة بنفسه
    if (root.querySelector('[data-rep-search], [data-cust-search], [data-rep-id], [data-cust-id]')) return;
    var input =
      root.querySelector('[data-rep-search]') ||
      root.querySelector('[data-cust-search]') ||
      root.querySelector('.report-cust-pick-inp');
    var hidden =
      root.querySelector('[data-rep-id]') ||
      root.querySelector('[data-cust-id]') ||
      root.querySelector('input[type="hidden"]');
    var list =
      root.querySelector('[data-rep-list]') ||
      root.querySelector('[data-cust-list]') ||
      root.querySelector('.report-cust-pick-list');
    if (!input || !hidden) return;

    var isRep = !!(root.querySelector('[data-rep-search]') || root.querySelector('[data-rep-id]'));
    var kind = isRep ? 'rep' : 'customer';
    var meta = titlesFor(kind);
    root.setAttribute('data-hx-ent-bound', '1');

    function loadItems() {
      var jsonId = isRep ? 'report-sales-reps-json' : 'report-sales-customers-json';
      var el = document.getElementById(jsonId);
      var raw = normalizeItems(readJson(el));
      if (raw.length) return raw;
      // من كاش المنتقي إن وُجد
      if (root.__hxPickItems && root.__hxPickItems.length) return root.__hxPickItems.slice();
      return [];
    }

    function openFromPick(e) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      }
      if (list) list.hidden = true;
      var selected = hidden.value ? [String(hidden.value)] : [];
      open({
        title: meta.title,
        kicker: meta.kicker,
        colCode: meta.colCode,
        colName: meta.colName,
        items: loadItems(),
        selectedIds: selected,
        single: true,
        allowEmptyAsAll: true,
        applyAllLabel: 'اعتماد الكل (بدون تحديد)',
        onApply: function (ids, items) {
          if (!ids.length) {
            hidden.value = '';
            input.value = '';
          } else {
            var one = (items && items[0]) || null;
            hidden.value = String(ids[0]);
            if (one) {
              var lab = one.label || '';
              var code = one.code || '';
              input.value = lab && code ? lab + ' (' + code + ')' : lab || code;
            } else {
              input.value = String(ids[0]);
            }
          }
          try {
            hidden.dispatchEvent(new Event('change', { bubbles: true }));
          } catch (eCh) {}
        },
      });
    }

    input.addEventListener(
      'focus',
      function (e) {
        openFromPick(e);
      },
      true
    );
    input.addEventListener(
      'click',
      function (e) {
        openFromPick(e);
      },
      true
    );
    input.addEventListener(
      'keydown',
      function (e) {
        if (e.key === 'ArrowDown' || e.key === 'Enter') openFromPick(e);
      },
      true
    );
  }

  function boot() {
    document.querySelectorAll('.hx-smart-cust').forEach(enhanceSmartCust);
    document.querySelectorAll('.ora-multi[data-ora-name]').forEach(enhanceOraMulti);
    document.querySelectorAll('.report-cust-pick').forEach(enhanceReportCustPick);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setTimeout(boot, 400);
  setTimeout(boot, 1200);

  window.ReportEntityModal = {
    open: open,
    close: close,
    enhanceSmartCust: enhanceSmartCust,
    enhanceOraMulti: enhanceOraMulti,
    enhanceReportCustPick: enhanceReportCustPick,
  };
})();
