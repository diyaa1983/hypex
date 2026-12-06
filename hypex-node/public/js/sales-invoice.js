(function () {
  'use strict';

  var root = document.getElementById('si-initial');
  if (!root) return;

  (function bindSiStickyChrome() {
    var chrome = document.getElementById('si-sticky-chrome');
    if (!chrome) return;
    function sync() {
      var h = Math.ceil(chrome.getBoundingClientRect().height || 0);
      document.documentElement.style.setProperty('--co-sticky-h', h + 'px');
    }
    sync();
    if (window.ResizeObserver) {
      try { new ResizeObserver(sync).observe(chrome); } catch (e) {}
    }
    window.addEventListener('resize', sync);
  })();

  var state = JSON.parse(root.textContent || '{}');
  var posted = !!state.is_posted;
  var defaultTax = Number((state.defaults && state.defaults.tax) || 16);
  var taxRates = Array.isArray(state.defaults && state.defaults.tax_rates)
    ? state.defaults.tax_rates
    : [];
  var msgEl = document.getElementById('si-msg');
  var tbody = document.getElementById('si-lines-body');
  var custTimer = null;
  var itemTimers = {};
  var busy = false;
  var formDirty = false;
  var suppressDirtyMark = 0;
  var oraLoadSeq = 0;
  var siGlobalSuggest = null;
  var siSuggestGuardUntil = 0;

  function isSearchOnlyField(el) {
    if (!el || !el.id) return false;
    return el.id === 'inv_no';
  }

  function markFormDirty() {
    if (suppressDirtyMark > 0 || posted) return;
    formDirty = true;
  }

  function markFormDirtyFromEvent(e) {
    if (e && e.target && isSearchOnlyField(e.target)) return;
    markFormDirty();
  }

  function clearFormDirty() {
    formDirty = false;
  }

  function getSiItemSuggest() {
    if (siGlobalSuggest && siGlobalSuggest.isConnected) return siGlobalSuggest;
    var existing = document.getElementById('si-global-item-suggest');
    if (existing) {
      siGlobalSuggest = existing;
      return siGlobalSuggest;
    }
    siGlobalSuggest = document.createElement('div');
    siGlobalSuggest.id = 'si-global-item-suggest';
    siGlobalSuggest.className = 'si-suggest js-item-suggest';
    siGlobalSuggest.hidden = true;
    siGlobalSuggest.setAttribute('hidden', '');
    document.body.appendChild(siGlobalSuggest);
    return siGlobalSuggest;
  }

  function rateClose(a, b) {
    return Math.abs(Number(a) - Number(b)) < 0.0001;
  }

  /** نص خيار الضريبة: 16% فقط، أو 0% — معفى إن كان الاسم وصفياً */
  function taxRateLabel(t, rate) {
    var pct =
      rate.toLocaleString('en-US', { maximumFractionDigits: 3 }) + '%';
    var name = String((t && t.name_ar) || '').trim();
    if (!name) return pct;
    var nameBare = name.replace(/%/g, '').replace(/,/g, '').replace(/\s+/g, '').trim();
    if (nameBare === '' || rateClose(nameBare, rate)) return pct;
    if (nameBare === pct.replace(/%/g, '').replace(/,/g, '').replace(/\s+/g, '')) return pct;
    return pct + ' — ' + name;
  }

  /** قائمة الضريبة من الإعدادات (sys_tax_rate) */
  function taxSelectHtml(selected, disabled) {
    var cur = Number(selected != null && selected !== '' ? selected : defaultTax);
    if (!Number.isFinite(cur)) cur = defaultTax;
    var opts = '';
    var found = false;
    for (var i = 0; i < taxRates.length; i++) {
      var t = taxRates[i];
      var rate = Number(t.rate_percent);
      if (!Number.isFinite(rate)) continue;
      var sel = rateClose(rate, cur);
      if (sel) found = true;
      var label = taxRateLabel(t, rate);
      opts +=
        '<option value="' +
        escAttr(String(rate)) +
        '"' +
        (sel ? ' selected' : '') +
        '>' +
        escAttr(label) +
        '</option>';
    }
    if (!opts || !found) {
      opts =
        '<option value="' +
        escAttr(String(cur)) +
        '" selected>' +
        escAttr(cur + '%') +
        '</option>' +
        opts;
    }
    return (
      '<select class="js-tax"' +
      (disabled ? ' disabled' : '') +
      ' title="نسبة الضريبة">' +
      opts +
      '</select>'
    );
  }

  function r3(n) {
    if (window.HxDec && typeof window.HxDec.roundAmount === 'function') {
      return window.HxDec.roundAmount(n);
    }
    return Math.round((Number(n) || 0) * 1000) / 1000;
  }

  function rUnit(n) {
    if (window.HxDec && typeof window.HxDec.roundUnit === 'function') {
      return window.HxDec.roundUnit(n);
    }
    return r3(n);
  }

  /** سعر أقل وحدة × معامل وحدة الصرف (غير شامل ضريبة) */
  function unitSalePrice(baseSale, factor) {
    var f = Number(factor) > 0 ? Number(factor) : 1;
    return rUnit((Number(baseSale) || 0) * f);
  }

  /** الجملة والتجزئة افتراضياً، وسعر كبار العملاء إذا عُلِّم العميل */
  var customerUsesWholesale = true;

  function itemListPrice(it) {
    if (!it) return 0;
    var sale = Number(it.base_sale != null ? it.base_sale : it.sale_price) || 0;
    if (!customerUsesWholesale) return sale;
    var wh = Number(it.base_wholesale != null ? it.base_wholesale : it.wholesale_price) || 0;
    return wh > 0 ? wh : sale;
  }

  function activeBaseOfLine(ln) {
    if (!ln) return 0;
    var sale = Number(ln.base_list_sale != null ? ln.base_list_sale : ln.base_sale) || 0;
    if (!customerUsesWholesale) return sale;
    var wh = ln.base_wholesale != null ? Number(ln.base_wholesale) || 0 : 0;
    return wh > 0 ? wh : sale;
  }

  function nQty(v) {
    var n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function unitKey(u) {
    var id = Number(u && u.unit_id) || 0;
    if (id) return String(id);
    return 'n:' + String((u && u.name) || '') + ':' + String((u && u.factor) || 1);
  }

  function sameUnit(a, b) {
    if (!a || !b) return false;
    if (Number(a.unit_id) > 0 && Number(a.unit_id) === Number(b.unit_id)) return true;
    return a.name === b.name && Number(a.factor) === Number(b.factor);
  }

  function splitUnits(ln) {
    var raw = ln && Array.isArray(ln.units) ? ln.units : [];
    var seen = {};
    var list = [];
    raw.forEach(function (u) {
      var fac = Number(u.factor) > 0 ? Number(u.factor) : 1;
      var name = String(u.name || '').trim() || 'وحدة';
      var row = {
        unit_id: Number(u.unit_id) || 0,
        name: name,
        factor: fac,
        is_base: !!(u.is_base || u.isBase) || fac <= 1.001,
        sale_price: u.sale_price,
        wholesale_price: u.wholesale_price,
      };
      var key = unitKey(row);
      if (seen[key]) return;
      seen[key] = 1;
      list.push(row);
    });
    if (!list.length) {
      var fac0 = Number(ln && ln.unit_factor) > 0 ? Number(ln.unit_factor) : 1;
      list.push({
        unit_id: Number(ln && ln.unit_id) || 0,
        name: String((ln && ln.unit_name) || 'قطعة'),
        factor: fac0,
        is_base: fac0 <= 1.001,
      });
    }
    list.sort(function (a, b) {
      return b.factor - a.factor;
    });
    var piece = null;
    list.forEach(function (u) {
      if (!(u.is_base || u.factor <= 1.001)) return;
      if (!piece || u.factor < piece.factor) piece = u;
    });
    if (!piece) piece = list[list.length - 1];
    var carton = null;
    list.forEach(function (u) {
      if (sameUnit(u, piece)) return;
      if (!carton || u.factor > carton.factor) carton = u;
    });
    return { piece: piece, carton: carton, list: list };
  }

  function qtyOf(ln, unit, kind) {
    var map = kind === 'extra' ? ln && ln.extra_by : ln && ln.qty_by;
    var key = unitKey(unit);
    if (map && Object.prototype.hasOwnProperty.call(map, key)) return map[key];
    var split = splitUnits(ln);
    if (kind === 'extra') {
      if (sameUnit(unit, split.piece)) return ln.extra_piece;
      if (sameUnit(unit, split.carton)) return ln.extra_carton;
    } else {
      if (sameUnit(unit, split.piece)) return ln.qty_piece;
      if (sameUnit(unit, split.carton)) return ln.qty_carton;
    }
    return '';
  }

  function hydrateQtySplit(ln) {
    ln = ln || {};
    if (!ln.qty_by || typeof ln.qty_by !== 'object') ln.qty_by = {};
    if (!ln.extra_by || typeof ln.extra_by !== 'object') ln.extra_by = {};
    if (
      ln.qty_piece != null ||
      ln.qty_carton != null ||
      ln.extra_piece != null ||
      ln.extra_carton != null ||
      Object.keys(ln.qty_by).length ||
      Object.keys(ln.extra_by).length
    ) {
      return ln;
    }
    var fac = Number(ln.unit_factor) > 0 ? Number(ln.unit_factor) : 1;
    var name = String(ln.unit_name || '');
    var isCarton = fac > 1.001 || name.indexOf('كرتون') >= 0;
    var key = Number(ln.unit_id) > 0 ? String(ln.unit_id) : 'n:' + name + ':' + fac;
    ln.qty_by[key] = ln.qty || '';
    ln.extra_by[key] = ln.qty_extra || '';
    ln.qty_piece = isCarton ? '' : ln.qty || '';
    ln.qty_carton = isCarton ? ln.qty || '' : '';
    ln.extra_piece = isCarton ? '' : ln.qty_extra || '';
    ln.extra_carton = isCarton ? ln.qty_extra || '' : '';
    return ln;
  }

  function unitPriceOf(ln, unit) {
    if (!unit) return 0;
    if (customerUsesWholesale && unit.wholesale_price != null && unit.wholesale_price !== '') {
      var whUnit = Number(unit.wholesale_price) || 0;
      if (whUnit > 0) return rUnit(whUnit);
    }
    if (!customerUsesWholesale && unit.sale_price != null && unit.sale_price !== '') {
      return rUnit(Number(unit.sale_price) || 0);
    }
    return unitSalePrice(activeBaseOfLine(ln), unit.factor);
  }

  function cartonPackText(ln) {
    var units = splitUnits(ln);
    var carton = units.carton;
    if (!carton || sameUnit(carton, units.piece) || Number(carton.factor) <= 1) return '—';
    return String(Math.round(Number(carton.factor)));
  }

  function priceChipsHtml(ln, unit) {
    var ex = unitPriceOf(ln, unit);
    var tax = Number(ln && ln.tax_rate_percent) || 0;
    var inc = r3(ex * (1 + tax / 100));
    function money(n) {
      return escAttr(fmt(n || 0));
    }
    function chip(title, amount) {
      return (
        '<span class="co-price-chip" title="' +
        escAttr(title) +
        '"><em dir="ltr">' +
        money(amount) +
        '</em></span>'
      );
    }
    return (
      '<span class="co-price-side co-price-side--compact" dir="ltr">' +
      '<span class="co-price-side__vals">' +
      chip('غير شامل', ex) +
      chip('شامل', inc) +
      '</span></span>'
    );
  }

  function priceSideHtml(ln, side, withHidden) {
    var units = splitUnits(ln);
    var unit = side === 'carton' ? units.carton : units.piece;
    var html = priceChipsHtml(ln, unit);
    if (withHidden) {
      var pieceEx = unitPriceOf(ln, units.piece) || Number(ln.unit_price) || 0;
      html += '<input type="hidden" class="js-price" value="' + escAttr(pieceEx) + '">';
    }
    return html;
  }

  function qtySlotHtml(ln, kind, slot, lockedRow) {
    var units = splitUnits(ln);
    var piece = units.piece;
    var carton = units.carton;
    if (carton && piece && sameUnit(carton, piece)) carton = null;
    var extra = kind === 'extra';
    var ro = lockedRow ? 'readonly' : '';
    var unit = slot === 'carton' ? carton : piece;
    var pieceCls = extra ? 'js-uextra js-extra-piece' : 'js-uqty js-qty-piece js-qty';
    var cartonCls = extra ? 'js-uextra js-extra-carton' : 'js-uqty js-qty-carton';
    var cls = slot === 'carton' ? cartonCls : pieceCls;
    var fallback =
      slot === 'carton'
        ? extra
          ? ln.extra_carton
          : ln.qty_carton
        : extra
          ? ln.extra_piece
          : ln.qty_piece;
    var slotKey = slot === 'carton' ? 'slot:carton' : 'slot:piece';
    var val = unit ? qtyOf(ln, unit, extra ? 'extra' : 'qty') : fallback;
    var key = unit ? unitKey(unit) : slotKey;
    var title = slot === 'carton' ? 'كرتونة' : 'قطعة';
    return (
      '<input class="' +
      cls +
      ' co-qty-in" type="number" step="1" min="0" inputmode="numeric" data-nav="1" data-unit-key="' +
      escAttr(key) +
      '" title="' +
      escAttr(title) +
      '" value="' +
      escAttr(userNumAttr(val)) +
      '" ' +
      ro +
      '>'
    );
  }

  function expandQtyLine(ln) {
    var units = splitUnits(ln);
    var rows = [];
    function push(unit, qty, extra) {
      var q = nQty(qty);
      var e = nQty(extra);
      if (q < 1 && e < 1) return;
      var copy = Object.assign({}, ln);
      copy.qty = q;
      copy.qty_extra = e;
      copy.unit_id = unit.unit_id || 0;
      copy.unit_name = unit.name || '';
      copy.unit_factor = unit.factor || 1;
      copy.unit_price = unitPriceOf(ln, unit);
      rows.push(copy);
    }
    units.list.forEach(function (u) {
      push(u, qtyOf(ln, u, 'qty'), qtyOf(ln, u, 'extra'));
    });
    if (!units.carton && (nQty(ln.qty_carton) || nQty(ln.extra_carton))) {
      push({ unit_id: 0, name: 'كرتونة', factor: 1 }, ln.qty_carton, ln.extra_carton);
    }
    return rows;
  }

  function syncSiLinesStickyHeader() {
    var table = document.getElementById('si-lines');
    if (!table) return;
    var row1 = table.querySelector('thead tr.co-lines-head--group');
    if (!row1) return;
    var h = Math.ceil(row1.getBoundingClientRect().height || 0);
    if (h < 1) h = 30;
    table.style.setProperty('--co-head1-h', h + 'px');
  }


  function repriceOpenLines() {
    if (!state || !Array.isArray(state.lines)) return;
    state.lines.forEach(function (ln, idx) {
      if (!ln || !ln.item_id) return;
      var base = activeBaseOfLine(ln);
      ln.base_sale = base;
      ln.unit_price = unitSalePrice(base, ln.unit_factor);
      var tr =
        tbody && tbody.querySelector('tr[data-idx="' + String(idx) + '"]');
      if (!tr) return;
      var baseEl = tr.querySelector('.js-base-sale');
      if (baseEl) baseEl.value = String(base);
      var pe = tr.querySelector('.js-price');
      if (pe) pe.value = String(ln.unit_price);
      var t = lineTotals(ln);
      var subEl = tr.querySelector('.js-sub');
      var grossEl = tr.querySelector('.js-gross');
      if (subEl) subEl.textContent = fmt(t.sub);
      if (grossEl) grossEl.textContent = fmt(t.gross);
    });
    recomputeFooter();
  }

  function setCustomerPriceMode(c, opts) {
    opts = opts || {};
    if (!c || c.use_wholesale_price == null || c.use_wholesale_price === '') {
      customerUsesWholesale = true;
    } else {
      customerUsesWholesale = Number(c.use_wholesale_price) === 1 || c.use_wholesale_price === true;
    }
    var hint = document.getElementById('inv_price_mode_hint');
    if (hint) {
      hint.textContent = customerUsesWholesale ? 'الجملة والتجزئة' : 'سعر كبار العملاء';
      hint.title = customerUsesWholesale
        ? 'تسعير العميل: الجملة والتجزئة'
        : 'تسعير العميل: سعر كبار العملاء';
      hint.hidden = false;
      hint.classList.toggle('is-wholesale', customerUsesWholesale);
    }
    if (opts.reprice === false || posted) return;
    repriceOpenLines();
  }

  function priceStep() {
    return window.HxDec && window.HxDec.unitStep ? window.HxDec.unitStep() : '0.001';
  }

  function qtyStep() {
    return window.HxDec && window.HxDec.amountStep ? window.HxDec.amountStep() : '0.001';
  }

  function defaultUnitOf(it) {
    var units = (it && it.units) || [];
    if (!units.length) {
      return {
        unit_id: 0,
        name: 'قطعة',
        factor: 1,
        sale_price: Number(it && it.sale_price) || 0,
      };
    }
    return (
      units.find(function (u) {
        return u.is_default;
      }) ||
      units.find(function (u) {
        return u.is_base;
      }) ||
      units[0]
    );
  }

  function itemBarcodeOnly(it) {
    if (!it) return '';
    var b = String(it.barcode != null ? it.barcode : '').trim();
    if (b) return cleanBarcodeText(b);
    var c = String(it.code != null ? it.code : it.sku != null ? it.sku : '').trim();
    return cleanBarcodeText(c);
  }

  function itemSkuOnly(it) {
    if (!it) return '';
    return String(it.sku != null ? it.sku : '').trim();
  }

  function itemCodeSuggestLabel(it) {
    var sku = itemSkuOnly(it);
    var bc = itemBarcodeOnly(it);
    if (sku && bc && sku !== bc) return sku + ' · ' + bc;
    return sku || bc || itemNameOnly(it);
  }

  function itemExactCodeMatch(it, q) {
    q = String(q || '').trim().toLowerCase();
    if (!q || !it) return false;
    var keys = [it.sku, it.barcode, it.code, it.oracle_key];
    for (var i = 0; i < keys.length; i++) {
      var v = String(keys[i] != null ? keys[i] : '')
        .trim()
        .toLowerCase();
      if (v && v === q) return true;
    }
    return false;
  }

  function findExactItemInRows(rows, q) {
    if (!Array.isArray(rows) || !rows.length) return null;
    for (var i = 0; i < rows.length; i++) {
      if (itemExactCodeMatch(rows[i], q)) return rows[i];
    }
    return null;
  }

  function cleanBarcodeText(s) {
    s = String(s || '').trim();
    if (!s) return '';
    if (s.indexOf(' — ') >= 0) s = s.split(' — ')[0].trim();
    else if (s.indexOf(' - ') >= 0 && /^\d/.test(s)) s = s.split(' - ')[0].trim();
    return s;
  }

  function itemNameOnly(it) {
    if (!it) return '';
    var n = String(it.name_ar != null ? it.name_ar : it.name != null ? it.name : '').trim();
    if (!n) return '';
    if (n.indexOf(' — ') >= 0) {
      var parts = n.split(' — ');
      n = (parts[1] || parts[0] || '').trim();
    }
    n = n.replace(/\s*·\s*[\d.,]+$/, '').trim();
    return n;
  }

  /** عرض حقل رقمي يُدخلها المستخدم — فارغ بدل صفر تلقائي */
  function userNumAttr(v) {
    if (v === '' || v == null) return '';
    var n = Number(v);
    if (!Number.isFinite(n) || n === 0) return '';
    return String(v);
  }

  function applyItemToLine(ln, it) {
    ln = ln || {};
    ln.item_id = it.id;
    ln.item_sku = itemSkuOnly(it);
    ln.item_barcode = itemBarcodeOnly(it);
    ln.item_code = ln.item_barcode || ln.item_sku;
    ln.name_ar = itemNameOnly(it);
    ln.base_list_sale = Number(it.base_sale != null ? it.base_sale : it.sale_price) || 0;
    ln.base_wholesale = Number(it.base_wholesale != null ? it.base_wholesale : it.wholesale_price) || 0;
    ln.base_sale = itemListPrice(it);
    ln.units = Array.isArray(it.units) ? it.units : [];
    var du = defaultUnitOf(it);
    ln.unit_id = du.unit_id || 0;
    ln.unit_name = du.name || 'قطعة';
    ln.unit_factor = Number(du.factor) > 0 ? Number(du.factor) : 1;
    if (customerUsesWholesale && du.wholesale_price != null) {
      ln.unit_price = rUnit(Number(du.wholesale_price) || 0);
    } else if (!customerUsesWholesale && du.sale_price != null) {
      ln.unit_price = rUnit(Number(du.sale_price) || 0);
    } else {
      ln.unit_price = unitSalePrice(ln.base_sale, ln.unit_factor);
    }
    if (ln.qty == null) ln.qty = '';
    if (ln.qty_extra == null) ln.qty_extra = '';
    if (ln.discount_pct == null) ln.discount_pct = '';
    if (it.tax_rate_percent != null && it.tax_rate_percent !== '') {
      ln.tax_rate_percent = Number(it.tax_rate_percent);
    } else if (ln.tax_rate_percent == null) {
      ln.tax_rate_percent = defaultTax;
    }
    if (window.HxOffers && typeof window.HxOffers.refreshLine === 'function') {
      window.HxOffers.refreshLine({
        ln: ln,
        onDone: function (updated) {
          if (updated) {
            ln.qty_extra = updated.qty_extra;
            ln.discount_pct = updated.discount_pct;
            ln._offer_driven = updated._offer_driven;
            ln._offer_driven_type = updated._offer_driven_type;
            ln._offer_hint = updated._offer_hint;
          }
          if (!tbody) return;
          var rows = tbody.querySelectorAll('tr[data-idx]');
          for (var ri = 0; ri < rows.length; ri++) {
            var hid = rows[ri].querySelector('.js-item-id');
            if (!hid || Number(hid.value) !== Number(ln.item_id)) continue;
            var tr = rows[ri];
            var qtyEx = tr.querySelector('.js-qty-extra');
            if (qtyEx && ln.qty_extra != null) qtyEx.value = String(ln.qty_extra);
            var discEl = tr.querySelector('.js-disc');
            if (discEl && ln.discount_pct != null) discEl.value = String(ln.discount_pct);
            var pe = tr.querySelector('.js-price');
            if (pe) pe.value = String(ln.unit_price != null ? ln.unit_price : 0);
            var t = lineTotals(ln);
            var subEl = tr.querySelector('.js-sub');
            var grossEl = tr.querySelector('.js-gross');
            if (subEl) subEl.textContent = fmt(t.sub);
            if (grossEl) grossEl.textContent = fmt(t.gross);
            recomputeFooter();
            break;
          }
        },
      });
    }
    return ln;
  }

  function unitSelectHtml(ln, disabled) {
    var units = Array.isArray(ln.units) && ln.units.length
      ? ln.units
      : [
          {
            unit_id: ln.unit_id || 0,
            name: ln.unit_name || 'قطعة',
            factor: ln.unit_factor || 1,
          },
        ];
    var curId = Number(ln.unit_id) || 0;
    var opts = units
      .map(function (u) {
        var uid = Number(u.unit_id) || 0;
        var fac = Number(u.factor) > 0 ? Number(u.factor) : 1;
        var label = (u.name || 'وحدة') + (fac > 1 ? ' × ' + fac : '');
        var sel = curId ? uid === curId : Number(ln.unit_factor || 1) === fac;
        return (
          '<option value="' +
          uid +
          '" data-factor="' +
          fac +
          '" data-name="' +
          escAttr(u.name || '') +
          '"' +
          (sel ? ' selected' : '') +
          '>' +
          escAttr(label) +
          '</option>'
        );
      })
      .join('');
    return (
      '<select class="js-unit" title="وحدة الصرف"' +
      (disabled || !ln.item_id ? ' disabled' : '') +
      '>' +
      opts +
      '</select>'
    );
  }

  function fmt(n) {
    if (window.HxDec && typeof window.HxDec.fmt === 'function') {
      return window.HxDec.fmt(n);
    }
    return r3(n).toLocaleString('en-US', {
      minimumFractionDigits: 3,
      maximumFractionDigits: 3,
    });
  }

  function setMsg(text, type) {
    if (!msgEl) return;
    if (type === 'ok') {
      msgEl.textContent = '';
      msgEl.className = 'si-msg';
      if (text && window.HypexUI && typeof window.HypexUI.toast === 'function') {
        window.HypexUI.toast(text, 'ok', 1000);
      }
      return;
    }
    msgEl.textContent = text || '';
    msgEl.className = 'si-msg' + (type === 'error' ? ' is-error' : '');
    if (text && type === 'error' && window.HypexUI && typeof window.HypexUI.toast === 'function') {
      window.HypexUI.toast(text, 'error', 4200);
    }
  }

  function hxAlert(msg, opts) {
    opts = opts || {};
    var kind = opts.kind || 'warning';
    var title = opts.title || (kind === 'error' ? 'تعذّر الإكمال' : 'تحذير');
    setMsg(msg || '', kind === 'ok' ? 'ok' : 'error');
    if (window.AppDialog) {
      if (kind === 'error' && typeof window.AppDialog.error === 'function') {
        return window.AppDialog.error(String(msg || ''), { title: title, theme: 'oracle' });
      }
      if (typeof window.AppDialog.alert === 'function') {
        return window.AppDialog.alert(String(msg || ''), {
          title: title,
          type: kind === 'ok' ? 'success' : kind === 'error' ? 'error' : 'warning',
          theme: 'oracle',
        });
      }
    }
    if (window.HypexUI && window.HypexUI.alert) {
      return window.HypexUI.alert(String(msg || ''), kind === 'error' ? 'error' : 'warning');
    }
    window.alert((title ? title + '\n' : '') + (msg || ''));
    return Promise.resolve(true);
  }

  function lineTotals(ln) {
    var units = splitUnits(ln);
    var pieceP = unitPriceOf(ln, units.piece);
    var discPct = Number(ln.discount_pct) || 0;
    var taxRate = Number(ln.tax_rate_percent) || 0;
    var sub = 0;
    units.list.forEach(function (u) {
      sub += nQty(qtyOf(ln, u, 'qty')) * unitPriceOf(ln, u);
    });
    if (!sub && nQty(ln.qty)) sub = nQty(ln.qty) * (Number(ln.unit_price) || pieceP);
    var disc = discPct > 0 ? r3((sub * discPct) / 100) : 0;
    sub = r3(sub - disc);
    var tax = r3((sub * taxRate) / 100);
    return { sub: sub, tax: tax, gross: r3(sub + tax), disc: disc };
  }

  function headerDiscountAmount(sumSub, raw) {
    raw = String(raw || '').trim();
    if (!raw || sumSub <= 0) return 0;
    var d = 0;
    if (raw.endsWith('%')) {
      d = r3((sumSub * (parseFloat(raw) || 0)) / 100);
    } else if (raw.indexOf('.') === -1 && Number(raw) >= 1 && Number(raw) <= 100) {
      d = r3((sumSub * Number(raw)) / 100);
    } else {
      d = r3(parseFloat(raw) || 0);
    }
    return Math.min(d, sumSub);
  }

  function recomputeFooter() {
    var sumSub = 0;
    var sumTax = 0;
    var sumGross = 0;
    (state.lines || []).forEach(function (ln) {
      if (!ln.item_id) return;
      var t = lineTotals(ln);
      sumSub += t.sub;
      sumTax += t.tax;
      sumGross += t.gross;
    });
    sumSub = r3(sumSub);
    sumTax = r3(sumTax);
    sumGross = r3(sumGross);
    var discInput = document.getElementById('inv_discount');
    var hDisc = headerDiscountAmount(sumSub, discInput ? discInput.value : '');
    if (hDisc > 0 && sumSub > 0) {
      var ratio = (sumSub - hDisc) / sumSub;
      sumTax = r3(sumTax * ratio);
      sumSub = r3(sumSub - hDisc);
      sumGross = r3(sumSub + sumTax);
    }
    var elSub = document.getElementById('sum_sub');
    var elTax = document.getElementById('sum_tax');
    var elGrand = document.getElementById('sum_grand');
    if (elSub) elSub.textContent = fmt(sumSub);
    if (elTax) elTax.textContent = fmt(sumTax);
    if (elGrand) elGrand.textContent = fmt(sumGross);
  }

  function readLineFromRow(tr) {
    var idx = Number(tr.getAttribute('data-idx'));
    var ln = state.lines[idx] || {};
    var qtyEl = tr.querySelector('.js-qty-piece');
    var qtyCartonEl = tr.querySelector('.js-qty-carton');
    var qtyExtraEl = tr.querySelector('.js-extra-piece');
    var extraCartonEl = tr.querySelector('.js-extra-carton');
    if (!ln.qty_by || typeof ln.qty_by !== 'object') ln.qty_by = {};
    if (!ln.extra_by || typeof ln.extra_by !== 'object') ln.extra_by = {};
    tr.querySelectorAll('.js-uqty').forEach(function (el) {
      var key = el.getAttribute('data-unit-key') || '';
      if (key) ln.qty_by[key] = el.value;
    });
    tr.querySelectorAll('.js-uextra').forEach(function (el) {
      var key = el.getAttribute('data-unit-key') || '';
      if (key) ln.extra_by[key] = el.value;
    });
    if (qtyEl) ln.qty_piece = qtyEl.value;
    if (qtyCartonEl) ln.qty_carton = qtyCartonEl.value;
    if (qtyExtraEl) ln.extra_piece = qtyExtraEl.value;
    if (extraCartonEl) ln.extra_carton = extraCartonEl.value;
    function sumMap(map) {
      var n = 0;
      Object.keys(map || {}).forEach(function (k) {
        n += nQty(map[k]);
      });
      return n;
    }
    ln.qty = sumMap(ln.qty_by) || nQty(ln.qty_piece) + nQty(ln.qty_carton);
    ln.qty_extra = sumMap(ln.extra_by) || nQty(ln.extra_piece) + nQty(ln.extra_carton);
    var units = splitUnits(ln);
    if (units.piece) {
      ln.unit_id = units.piece.unit_id || 0;
      ln.unit_factor = units.piece.factor || 1;
      ln.unit_name = units.piece.name || 'قطعة';
      ln.unit_price = unitPriceOf(ln, units.piece);
    }
    var baseEl = tr.querySelector('.js-base-sale');
    if (baseEl && baseEl.value !== '') ln.base_sale = Number(baseEl.value) || 0;
    var priceEl = tr.querySelector('.js-price');
    if (priceEl) priceEl.value = String(ln.unit_price || 0);
    var discEl = tr.querySelector('.js-disc');
    var taxEl = tr.querySelector('.js-tax');
    if (discEl) ln.discount_pct = discEl.value;
    if (taxEl) ln.tax_rate_percent = taxEl.value;
    var hid = tr.querySelector('.js-item-id');
    if (hid && hid.value) ln.item_id = Number(hid.value) || 0;
    var codeEl = tr.querySelector('.js-item-code');
    var skuEl = tr.querySelector('.js-item-sku');
    var nameEl = tr.querySelector('.js-item-name');
    if (skuEl) ln.item_sku = String(skuEl.value || '').trim();
    if (codeEl) {
      var bc = cleanBarcodeText(codeEl.value);
      ln.item_barcode = bc;
      ln.item_code = bc || ln.item_sku || '';
    }
    if (nameEl) ln.name_ar = itemNameOnly({ name_ar: nameEl.value });
    state.lines[idx] = ln;
    var pk = tr.querySelector('.co-price-cell--k');
    var pq = tr.querySelector('.co-price-cell--q');
    if (pk) pk.innerHTML = priceSideHtml(ln, 'carton', false);
    if (pq) pq.innerHTML = priceSideHtml(ln, 'piece', true);
    var packEl = tr.querySelector('.co-pack-cell');
    if (packEl) packEl.textContent = cartonPackText(ln);
    var t = lineTotals(ln);
    var subEl = tr.querySelector('.js-sub');
    var grossEl = tr.querySelector('.js-gross');
    if (subEl) subEl.textContent = fmt(t.sub);
    if (grossEl) grossEl.textContent = fmt(t.gross);
    recomputeFooter();
  }

  function syncLinesFromDom() {
    if (!tbody) return;
    tbody.querySelectorAll('tr').forEach(function (tr) {
      readLineFromRow(tr);
    });
  }

  function buildPayload() {
    syncLinesFromDom();
    return {
      id: state.id || 0,
      invoice_no: (document.getElementById('inv_no') || {}).value || '',
      invoice_date: (document.getElementById('inv_date') || {}).value || '',
      customer_id: Number((document.getElementById('inv_customer_id') || {}).value || 0),
      payment_type: (document.getElementById('inv_pay') || {}).value || 'credit',
      warehouse_id: Number((document.getElementById('inv_wh') || {}).value || 0) || null,
      notes: (document.getElementById('inv_notes') || {}).value || '',
      invoice_discount: (document.getElementById('inv_discount') || {}).value || '',
      lines: (function () {
        var out = [];
        (state.lines || []).forEach(function (ln) {
          if (!ln || !ln.item_id) return;
          var rows = expandQtyLine(hydrateQtySplit(ln));
          if (!rows.length) {
            // احتفظ بالسطر فارغ الكمية للتحقق من الواجهة
            out.push(ln);
            return;
          }
          rows.forEach(function (r) {
            out.push(r);
          });
        });
        return out;
      })(),
    };
  }

  function validatePayload(payload, opts) {
    opts = opts || {};
    if (!payload.customer_id) {
      hxAlert('اختر العميل.', { title: 'تنبيه', kind: 'warning' });
      return false;
    }
    // السماح بحفظ بدون بنود لفاتورة مسجّلة (تفريغ البنود) — ليس للفواتير الجديدة
    if (!payload.lines.length && !(opts.allowEmptyLines && payload.id > 0)) {
      hxAlert('أضف بنداً واحداً على الأقل.', { title: 'تنبيه', kind: 'warning' });
      return false;
    }
    for (var i = 0; i < (payload.lines || []).length; i++) {
      var ln = payload.lines[i];
      if (!ln || !ln.item_id) continue;
      var iq = Number(ln.qty) || 0;
      var iqe = Number(ln.qty_extra) || 0;
      if (!(iq > 0) && !(iqe > 0)) {
        hxAlert('أدخل الكمية أو الكمية الإضافية للبند رقم ' + (i + 1) + ' قبل الحفظ.', {
          title: 'الكمية مطلوبة',
          kind: 'warning',
        });
        focusLineField(i, '.js-qty', true);
        return false;
      }
      var bonusOnlyInv = !(iq > 0) && iqe > 0;
      if (!(Number(ln.unit_price) > 0) && !bonusOnlyInv) {
        hxAlert('سعر المادة في البطاقة صفر. حدّد ' + (customerUsesWholesale ? 'الجملة والتجزئة' : 'سعر كبار العملاء') + ' من شاشة تعديل الأسعار.', {
          title: 'تنبيه',
          kind: 'warning',
        });
        return false;
      }
    }
    return true;
  }

  function setBtn(id, enabled) {
    var el = document.getElementById(id);
    if (!el) return;
    el.disabled = !enabled;
  }

  /** تفعيل/تعطيل أزرار الشريط حسب الحالة الحالية (بعد الحفظ دون reload) */
  function applyToolbarState() {
    var hasId = !!(Number(state.id) > 0);
    var bar = document.getElementById('si-doc-bar');
    var c = state.caps || {};

    function allowFlag(capKey, dataName, defaultOn) {
      if (c[capKey] != null) return !!c[capKey];
      if (bar && bar.hasAttribute('data-allow-' + dataName)) {
        return bar.getAttribute('data-allow-' + dataName) === '1';
      }
      return defaultOn !== false;
    }

    var allowPost = allowFlag('allowPost', 'post', true);
    var allowUnpost = allowFlag('allowUnpost', 'unpost', true);
    var allowDelete = allowFlag('allowDelete', 'delete', true);
    var allowArchive = allowFlag('allowArchive', 'archive', true);
    var allowEinvoice = allowFlag('allowEinvoice', 'einvoice', true);

    setBtn('si-save', !posted);
    setBtn('si-post', !posted && (hasId ? allowPost : true));
    setBtn('si-unpost', posted && allowUnpost);
    setBtn('si-delete', hasId && !posted && allowDelete);
    setBtn('si-print', hasId);
    setBtn('si-pdf', hasId);
    setBtn('si-excel', hasId);
    setBtn('si-email', hasId);
    setBtn('si-archive', hasId && allowArchive);
    setBtn('si-einvoice', posted && allowEinvoice);

    if (bar) {
      bar.setAttribute('data-invoice-id', String(state.id || 0));
      bar.setAttribute('data-posted', posted ? '1' : '0');
    }

    state.caps = Object.assign({}, c, {
      canSave: !posted,
      canPost: !posted && hasId && allowPost,
      canUnpost: posted && allowUnpost,
      canDelete: hasId && !posted && allowDelete,
      canPrint: hasId,
      canPdf: hasId,
      canExcel: hasId,
      canEmail: hasId,
      canArchive: hasId && allowArchive,
      canEinvoice: posted && allowEinvoice,
      allowPost: allowPost,
      allowUnpost: allowUnpost,
      allowDelete: allowDelete,
      allowArchive: allowArchive,
      allowEinvoice: allowEinvoice,
    });
  }

  function setBusy(on, message) {
    busy = !!on;
    ['si-save', 'si-post', 'si-unpost', 'si-delete', 'si-einvoice', 'si-add-line', 'si-print', 'si-pdf', 'si-excel', 'si-email', 'si-archive'].forEach(
      function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        if (on) {
          if (el.dataset.hxBusyPrev == null) {
            el.dataset.hxBusyPrev = el.disabled ? '1' : '0';
          }
          el.disabled = true;
        } else {
          if (el.dataset.hxBusyPrev != null) {
            el.disabled = el.dataset.hxBusyPrev === '1';
            delete el.dataset.hxBusyPrev;
          }
        }
      }
    );
    if (window.AppBusy) {
      if (on && typeof window.AppBusy.show === 'function') {
        window.AppBusy.show(message || 'جاري التنفيذ…');
      } else if (!on && typeof window.AppBusy.hide === 'function') {
        window.AppBusy.hide(true);
      }
    }
    // بعد انتهاء العملية أعد الحالة الصحيحة (طباعة/حذف… حسب وجود id)
    if (!on) applyToolbarState();
  }

  function renderLines() {
    if (!tbody) return;
    closeFloatSuggest(getSiItemSuggest());
    tbody.innerHTML = '';
    (state.lines || []).forEach(function (ln, idx) {
      ln = hydrateQtySplit(ln);
      state.lines[idx] = ln;
      var t = lineTotals(ln);
      var barcode = cleanBarcodeText(ln.item_barcode || '');
      var sku = String(ln.item_sku || '').trim();
      if (!barcode && !sku) {
        barcode = cleanBarcodeText(ln.item_code || '');
      }
      var nameOnly = itemNameOnly({ name_ar: ln.name_ar || '' });
      if (!nameOnly && String(ln.item_code || '').indexOf(' — ') >= 0) {
        var raw = String(ln.item_code);
        barcode = cleanBarcodeText(raw);
        nameOnly = itemNameOnly({ name_ar: raw.split(' — ')[1] || '' });
      }
      ln.item_barcode = barcode;
      ln.item_sku = sku;
      ln.item_code = barcode || sku;
      ln.name_ar = nameOnly;
      var tr = document.createElement('tr');
      tr.setAttribute('data-idx', String(idx));
      tr.innerHTML =
        '<td dir="ltr" class="si-row-num">' +
        (idx + 1) +
        '</td>' +
        '<td class="si-item-sku-cell">' +
        '<div class="si-item-sku-wrap">' +
        '<input class="js-item-sku" type="text" inputmode="search" autocomplete="off" spellcheck="false" dir="ltr" ' +
        'placeholder="" data-nav="1" title="' +
        escAttr(sku) +
        '" value="' +
        escAttr(sku) +
        '" ' +
        (posted ? 'readonly' : '') +
        '>' +
        (posted
          ? ''
          : '<button type="button" class="si-item-pick js-item-pick" tabindex="-1" title="قائمة المواد (F3)" aria-label="قائمة المواد">▾</button>') +
        '</div>' +
        '</td>' +
        '<td class="si-item-code-cell">' +
        '<input type="hidden" class="js-item-id" value="' +
        (ln.item_id || '') +
        '">' +
        '<input type="hidden" class="js-base-sale" value="' +
        escAttr(ln.base_sale != null ? ln.base_sale : '') +
        '">' +
        '<input class="js-item-code" type="text" inputmode="search" autocomplete="off" spellcheck="false" dir="ltr" ' +
        'placeholder="" data-nav="1" title="' +
        escAttr(barcode) +
        '" value="' +
        escAttr(barcode) +
        '" ' +
        (posted ? 'readonly' : '') +
        '>' +
        '<div class="si-suggest js-item-suggest" hidden></div>' +
        '</td>' +
        '<td class="si-item-name-cell">' +
        '<input class="js-item-name" type="text" autocomplete="off" spellcheck="false" dir="rtl" placeholder="" data-nav="1" title="' +
        escAttr(nameOnly) +
        '" value="' +
        escAttr(nameOnly) +
        '" ' +
        (posted || ln.item_id ? 'readonly' : '') +
        '>' +
        '</td>' +
        '<td class="si-unit-cell co-pack-cell" dir="ltr">' +
        cartonPackText(ln) +
        '</td>' +
        '<td class="co-qty-cell co-qty-cell--qty-k">' +
        qtySlotHtml(ln, 'qty', 'carton', posted) +
        '</td>' +
        '<td class="co-qty-cell co-qty-cell--qty-q">' +
        qtySlotHtml(ln, 'qty', 'piece', posted) +
        '</td>' +
        '<td class="co-qty-cell co-qty-cell--extra-k">' +
        qtySlotHtml(ln, 'extra', 'carton', posted) +
        '</td>' +
        '<td class="co-qty-cell co-qty-cell--extra-q">' +
        qtySlotHtml(ln, 'extra', 'piece', posted) +
        '</td>' +
        '<td class="co-price-cell co-price-cell--k">' +
        priceSideHtml(ln, 'carton', false) +
        '</td>' +
        '<td class="co-price-cell co-price-cell--q">' +
        priceSideHtml(ln, 'piece', true) +
        '</td>' +
        '<td><input class="js-disc" type="number" step="' +
        qtyStep() +
        '" min="0" max="100" data-nav="1" value="' +
        escAttr(userNumAttr(ln.discount_pct)) +
        '" ' +
        (posted ? 'readonly' : '') +
        '></td>' +
        '<td class="co-tax-cell">' +
        taxSelectHtml(ln.tax_rate_percent != null ? ln.tax_rate_percent : defaultTax, posted).replace(
          'class="js-tax"',
          'class="js-tax" data-nav="1"'
        ) +
        '</td>' +
        '<td class="js-sub si-num-out" dir="ltr">' +
        fmt(t.sub) +
        '</td>' +
        '<td class="js-gross si-num-out" dir="ltr">' +
        fmt(t.gross) +
        '</td>' +
        '<td class="si-col-del">' +
        (posted
          ? ''
          : '<button type="button" class="si-del js-del" title="حذف البند" aria-label="حذف البند" tabindex="-1">' +
            '<svg class="si-del-ico" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">' +
            '<path fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" d="M4 7h16"/>' +
            '<path fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>' +
            '<path fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" d="M18.5 7l-.7 12.2a1.5 1.5 0 0 1-1.5 1.4H7.7a1.5 1.5 0 0 1-1.5-1.4L5.5 7"/>' +
            '<path fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" d="M10 11v6M14 11v6"/>' +
            '</svg></button>') +
        '</td>';
      tbody.appendChild(tr);
      bindRow(tr);
    });
    recomputeFooter();
    syncSiLinesStickyHeader();
    try {
      document.dispatchEvent(new CustomEvent('hx:lines-rendered', { bubbles: true }));
    } catch (e) {
      /* ignore */
    }
  }

  function escAttr(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;');
  }

  function placeFloatSuggest(box, anchor) {
    if (!box || !anchor) return;
    var tr = (anchor.closest && anchor.closest('tr[data-idx]')) || box._hxRow || null;
    if (tr) box._hxRow = tr;
    if (box.parentNode !== document.body) {
      document.body.appendChild(box);
    }

    var r = anchor.getBoundingClientRect();
    var mode = 'barcode';
    if (anchor.classList) {
      if (anchor.classList.contains('js-item-name')) mode = 'name';
      else if (anchor.classList.contains('js-item-sku')) mode = 'sku';
    }
    box.classList.remove('si-suggest--barcode', 'si-suggest--name', 'si-suggest--sku');
    box.classList.add(
      mode === 'name' ? 'si-suggest--name' : mode === 'sku' ? 'si-suggest--sku' : 'si-suggest--barcode'
    );
    box.setAttribute('data-mode', mode);

    var width =
      mode === 'name'
        ? Math.min(Math.max(r.width, 280), Math.min(440, window.innerWidth - 16))
        : Math.min(Math.max(Math.round(r.width), 220), Math.min(340, window.innerWidth - 16));

    var left = Math.round(r.right - width);
    if (left < 8) left = 8;
    if (left + width > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - width - 8);
    }

    var top = Math.round(r.bottom + 3);
    var approxH = Math.min(260, window.innerHeight * 0.45);
    if (top + 100 > window.innerHeight && r.top > approxH + 8) {
      top = Math.max(8, Math.round(r.top - 3 - approxH));
    }

    siSuggestGuardUntil = Date.now() + 450;
    box.hidden = false;
    box.removeAttribute('hidden');
    box.classList.add('si-suggest--float');
    box.style.display = 'block';
    box.style.position = 'fixed';
    box.style.zIndex = '99999';
    box.style.width = width + 'px';
    box.style.minWidth = width + 'px';
    box.style.maxWidth = width + 'px';
    box.style.left = left + 'px';
    box.style.top = top + 'px';
    box.style.right = 'auto';
    box.style.inset = 'auto';
    box.style.visibility = 'visible';
    box.style.opacity = '1';
    box.style.pointerEvents = 'auto';
  }

  function closeFloatSuggest(box) {
    box = box || siGlobalSuggest;
    if (!box) return;
    box.hidden = true;
    box.setAttribute('hidden', '');
    box.classList.remove('si-suggest--float', 'si-suggest--barcode', 'si-suggest--name', 'si-suggest--sku');
    box.style.left = '';
    box.style.top = '';
    box.style.width = '';
    box.style.minWidth = '';
    box.style.maxWidth = '';
    box.style.right = '';
    box.style.position = '';
    box.style.zIndex = '';
    box.style.display = '';
    box.style.inset = '';
    box.style.visibility = '';
    box.style.opacity = '';
    box.style.pointerEvents = '';
    box.innerHTML = '';
    box._hxRows = [];
  }

  function openItemListForField(anchor) {
    if (!anchor || posted) return;
    if (
      !anchor.classList.contains('js-item-sku') &&
      !anchor.classList.contains('js-item-code') &&
      !anchor.classList.contains('js-item-name')
    ) {
      return;
    }
    var tr = anchor.closest('tr[data-idx]');
    if (!tr || !tbody || !tbody.contains(tr)) return;
    var box = getSiItemSuggest();
    box._hxRow = tr;
    siSuggestGuardUntil = Date.now() + 450;
    box.innerHTML =
      '<div class="si-suggest-empty" style="padding:.55rem .75rem;color:#64748b;font-size:.82rem;text-align:right">جاري التحميل…</div>';
    placeFloatSuggest(box, anchor);
    searchItems(anchor.value || '', box, tr, anchor);
  }

  function removeLineAt(idx) {
    if (posted) return;
    idx = Number(idx);
    if (!Number.isFinite(idx) || idx < 0) return;
    syncLinesFromDom();
    if (!state.lines || !state.lines[idx]) return;
    state.lines.splice(idx, 1);
    if (!state.lines.length) addEmptyLine({ force: true });
    else renderLines();
    // حذف البند دون رسالة — تثبيت صامت في القاعدة إن وُجدت فاتورة
    if (state.id) {
      saveInvoice(null, { allowEmptyLines: true, silent: true });
    }
  }

  function openItemsPickerForRow(tr) {
    if (posted || !tr) return;
    var field = tr.querySelector('.js-item-sku') || tr.querySelector('.js-item-code');
    if (field) {
      try {
        field.focus();
      } catch (e) {
        /* ignore */
      }
    }
    window.setTimeout(function () {
      if (window.HypexShortcuts && typeof window.HypexShortcuts.items === 'function') {
        window.HypexShortcuts.items();
        return;
      }
      if (field) openItemListForField(field);
    }, 0);
  }

  function bindItemPickButton(tr) {
    if (!tr || posted) return;
    var btn = tr.querySelector('.js-item-pick');
    if (!btn || btn.getAttribute('data-si-pick') === '1') return;
    btn.setAttribute('data-si-pick', '1');
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      openItemsPickerForRow(tr);
    });
  }

  function bindRow(tr) {
    ['js-uqty', 'js-uextra', 'js-disc', 'js-tax'].forEach(function (cls) {
      tr.querySelectorAll('.' + cls).forEach(function (el) {
        if (!el) return;
        var ev = el.tagName === 'SELECT' ? 'change' : 'input';
        el.addEventListener(ev, function () {
          readLineFromRow(tr);
          if ((cls === 'js-uqty' || cls === 'js-uextra') && window.HxOffers) {
            var idx = Number(tr.getAttribute('data-idx'));
            var ln = state.lines[idx];
            window.HxOffers.refreshLine({
              idx: idx,
              ln: ln,
              tr: tr,
              onDone: function () {
                readLineFromRow(tr);
              },
            });
          }
        });
        if (cls === 'js-uqty' && el.classList.contains('js-qty')) {
          el.addEventListener('blur', function () {
            enforceQtyBeforeLeave(el);
          });
        }
      });
    });
    var unitEl = tr.querySelector('.js-unit');
    if (unitEl) {
      unitEl.addEventListener('change', function () {
        var idx = Number(tr.getAttribute('data-idx'));
        var ln = state.lines[idx] || {};
        var opt = unitEl.selectedOptions && unitEl.selectedOptions[0];
        if (opt) {
          ln.unit_id = Number(unitEl.value) || 0;
          ln.unit_factor = Number(opt.getAttribute('data-factor')) || 1;
          ln.unit_name = opt.getAttribute('data-name') || '';
          ln.unit_price = unitSalePrice(activeBaseOfLine(ln), ln.unit_factor);
          state.lines[idx] = ln;
          var priceEl = tr.querySelector('.js-price');
          if (priceEl) priceEl.value = String(ln.unit_price);
        }
        readLineFromRow(tr);
        if (window.HxOffers && Number(ln.item_id)) {
          window.HxOffers.refreshLine({
            idx: idx,
            ln: state.lines[idx],
            tr: tr,
            onDone: function () {
              readLineFromRow(tr);
            },
          });
        }
      });
    }
    // حذف البند — التفويض العام على tbody أدناه
    var skuInput = tr.querySelector('.js-item-sku');
    var codeInput = tr.querySelector('.js-item-code');
    var nameInput = tr.querySelector('.js-item-name');

    function clearLineItemChoice(idx) {
      var hid = tr.querySelector('.js-item-id');
      if (hid) hid.value = '';
      if (nameInput) {
        nameInput.value = '';
        nameInput.readOnly = false;
      }
      if (state.lines[idx]) {
        state.lines[idx].item_id = 0;
        state.lines[idx].name_ar = '';
      }
    }

    if (skuInput && !posted) {
      skuInput.addEventListener('input', function () {
        var idx = Number(tr.getAttribute('data-idx'));
        clearLineItemChoice(idx);
        if (codeInput) codeInput.value = '';
        if (state.lines[idx]) {
          state.lines[idx].item_sku = String(skuInput.value || '').trim();
          state.lines[idx].item_barcode = '';
          state.lines[idx].item_code = '';
        }
        clearTimeout(itemTimers['s' + idx]);
        itemTimers['s' + idx] = setTimeout(function () {
          if (String(skuInput.value || '').trim()) openItemListForField(skuInput);
          else closeFloatSuggest(getSiItemSuggest());
        }, 200);
      });
    }

    if (codeInput && !posted) {
      codeInput.addEventListener('input', function () {
        var idx = Number(tr.getAttribute('data-idx'));
        clearLineItemChoice(idx);
        if (skuInput) skuInput.value = '';
        if (state.lines[idx]) {
          state.lines[idx].item_code = cleanBarcodeText(codeInput.value);
          state.lines[idx].item_barcode = state.lines[idx].item_code;
          state.lines[idx].item_sku = '';
        }
        clearTimeout(itemTimers[idx]);
        itemTimers[idx] = setTimeout(function () {
          if (String(codeInput.value || '').trim()) openItemListForField(codeInput);
          else closeFloatSuggest(getSiItemSuggest());
        }, 200);
      });
    }
    if (nameInput && !posted) {
      nameInput.addEventListener('input', function () {
        if (nameInput.readOnly) return;
        var idx = Number(tr.getAttribute('data-idx'));
        var hid = tr.querySelector('.js-item-id');
        if (hid) hid.value = '';
        if (state.lines[idx]) {
          state.lines[idx].item_id = 0;
          state.lines[idx].name_ar = nameInput.value;
        }
        clearTimeout(itemTimers['n' + idx]);
        itemTimers['n' + idx] = setTimeout(function () {
          if (String(nameInput.value || '').trim()) openItemListForField(nameInput);
          else closeFloatSuggest(getSiItemSuggest());
        }, 200);
      });
    }
    bindItemPickButton(tr);
  }

  function searchItems(q, box, tr, anchor) {
    box = box || getSiItemSuggest();
    if (tr) box._hxRow = tr;
    var mode = 'barcode';
    if (anchor && anchor.classList) {
      if (anchor.classList.contains('js-item-name')) mode = 'name';
      else if (anchor.classList.contains('js-item-sku')) mode = 'sku';
    }
    if (box) {
      box.classList.remove('si-suggest--barcode', 'si-suggest--name', 'si-suggest--sku');
      box.classList.add(
        mode === 'name' ? 'si-suggest--name' : mode === 'sku' ? 'si-suggest--sku' : 'si-suggest--barcode'
      );
      box.setAttribute('data-mode', mode);
    }
    var urls = [
      '/api/items?q=' + encodeURIComponent(q || ''),
      '/api/lookup/items?q=' + encodeURIComponent(q || ''),
    ];
    function tryFetch(i) {
      if (i >= urls.length) {
        showItemSuggest(box, anchor, tr, {
          ok: false,
          error: 'تعذر تحميل المواد',
        });
        return;
      }
      fetch(urls[i], {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      })
        .then(function (r) {
          if (!r.ok) throw new Error('http ' + r.status);
          return r.json();
        })
        .then(function (data) {
          showItemSuggest(box, anchor, tr, data || { ok: false });
        })
        .catch(function () {
          tryFetch(i + 1);
        });
    }
    tryFetch(0);
  }

  function showItemSuggest(box, anchor, tr, data) {
    if (!box) return;
    box.innerHTML = '';
    var cell = box.closest('.si-item-code-cell') || box.closest('.si-item-cell');
    if (cell) cell.classList.add('is-open');
    var mode = 'barcode';
    if (anchor && anchor.classList) {
      if (anchor.classList.contains('js-item-name')) mode = 'name';
      else if (anchor.classList.contains('js-item-sku')) mode = 'sku';
    }
    var fallback =
      anchor ||
      tr.querySelector('.js-item-sku') ||
      tr.querySelector('.js-item-code') ||
      tr.querySelector('.js-item');

    if (!data || !data.ok) {
      var err = document.createElement('div');
      err.className = 'si-suggest-empty';
      err.style.cssText = 'padding:.65rem .8rem;color:#b91c1c;font-size:.85rem';
      err.textContent = (data && data.error) || 'تعذر تحميل المواد';
      box.appendChild(err);
      box.hidden = false;
      box.removeAttribute('hidden');
      placeFloatSuggest(box, fallback);
      return;
    }

    var rows = data.rows || [];
    if (!rows.length) {
      box._hxRows = [];
      var empty = document.createElement('div');
      empty.className = 'si-suggest-empty';
      empty.style.cssText = 'padding:.65rem .8rem;color:#64748b;font-size:.85rem';
      empty.textContent = (function () {
        var qq = String((anchor && anchor.value) || '').trim();
        if (qq) return 'لا توجد مواد مطابقة.';
        if (mode === 'name') return 'اكتب اسم المادة…';
        if (mode === 'sku') return 'اكتب رقم المادة…';
        return 'اكتب الباركود…';
      })();
      box.appendChild(empty);
      box.hidden = false;
      box.removeAttribute('hidden');
      placeFloatSuggest(box, fallback);
      return;
    }

    box._hxRows = rows;
    rows.slice(0, 40).forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      var code = itemBarcodeOnly(it);
      var sku = itemSkuOnly(it);
      var name = itemNameOnly(it);
      if (mode === 'name') {
        b.textContent =
          name + (sku || code ? ' · ' + (sku || code) : '') + ' · ' + fmt(it.sale_price);
      } else if (mode === 'sku') {
        b.textContent = (sku || code || name) + ' — ' + name + ' · ' + fmt(it.sale_price);
        b.title = name ? name + (code ? ' · باركود ' + code : '') : code || sku;
      } else {
        b.textContent = (code || sku || name) + ' — ' + name + ' · ' + fmt(it.sale_price);
        b.title = name ? name + (sku ? ' · رقم ' + sku : '') : sku || code;
      }
      b.setAttribute('data-barcode', code);
      b.setAttribute('data-sku', sku);
      b.addEventListener('mousedown', function (e) {
        e.preventDefault();
      });
      b.addEventListener('click', function () {
        var idx = Number(tr.getAttribute('data-idx'));
        state.lines[idx] = applyItemToLine(state.lines[idx] || {}, it);
        markFormDirty();
        closeFloatSuggest(box);
        renderLines();
        window.setTimeout(function () {
          if (window.HxShortcuts && window.HxShortcuts.focusLineQty) {
            window.HxShortcuts.focusLineQty(idx, '#si-lines-body');
          } else {
            var row = tbody && tbody.querySelector('tr[data-idx="' + idx + '"]');
            var q = row && row.querySelector('.js-qty');
            if (q) {
              q.focus({ preventScroll: true });
              if (q.select) q.select();
            }
          }
        }, 40);
      });
      box.appendChild(b);
    });
    box.hidden = false;
    box.removeAttribute('hidden');
    placeFloatSuggest(box, fallback);
  }

  function addEmptyLine(opts) {
    opts = opts || {};
    if (!opts.force && !canAddNewLine()) return;
    state.lines = state.lines || [];
    state.lines.push({
      item_id: 0,
      item_sku: '',
      item_code: '',
      item_barcode: '',
      name_ar: '',
      qty: '',
      qty_extra: '',
      qty_piece: '',
      qty_carton: '',
      extra_piece: '',
      extra_carton: '',
      qty_by: {},
      extra_by: {},
      unit_price: 0,
      base_sale: 0,
      unit_id: 0,
      unit_name: 'قطعة',
      unit_factor: 1,
      units: [],
      discount_pct: '',
      tax_rate_percent: defaultTax,
    });
    renderLines();
  }

  document.addEventListener('hx:item-picked', function (e) {
    if (posted || !document.getElementById('si-lines-body')) return;
    var it = e.detail;
    if (!it || !it.id) return;
    e.preventDefault();
    var idx = -1;
    for (var i = 0; i < (state.lines || []).length; i++) {
      if (!state.lines[i] || !state.lines[i].item_id) {
        idx = i;
        break;
      }
    }
    if (idx < 0) {
      addEmptyLine({ force: true });
      idx = state.lines.length - 1;
    }
    state.lines[idx] = applyItemToLine(state.lines[idx] || {}, it);
    renderLines();
    if (window.HxShortcuts && window.HxShortcuts.focusLineQty) {
      window.HxShortcuts.focusLineQty(idx, '#si-lines-body');
    } else {
      setTimeout(function () {
        var tr = tbody && tbody.querySelector('tr[data-idx="' + idx + '"]');
        var q = tr && tr.querySelector('.js-qty');
        if (q) {
          q.focus({ preventScroll: true });
          if (q.select) q.select();
        }
      }, 40);
    }
  });

  document.addEventListener('hx:customer-picked', function (e) {
    if (posted || !document.getElementById('inv_customer')) return;
    var c = e.detail;
    if (!c || !c.id) return;
    onCustomerSelected(c);
    e.preventDefault();
  });

  document.addEventListener('hx:add-line', function (e) {
    if (posted) return;
    if (!document.getElementById('si-lines-body')) return;
    e.preventDefault();
    addEmptyLine();
  });

  document.addEventListener('hx:save', function (e) {
    if (!document.getElementById('si-save')) return;
    e.preventDefault();
    saveInvoice();
  });

  // customer search
  var custInput = document.getElementById('inv_customer');
  var custId = document.getElementById('inv_customer_id');
  var custBox = document.getElementById('cust_suggest');

  function fmtArAmt(n) {
    var x = Number(n) || 0;
    return x.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  }

  function fmtArDate(iso) {
    iso = String(iso || '').trim();
    if (!iso) return '—';
    var m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[3] + '-' + m[2] + '-' + m[1];
    return iso;
  }

  function setOraStatus(text, kind) {
    var el = document.getElementById('inv-ora-ar-status');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.classList.remove('is-error');
    if (kind === 'error') el.classList.add('is-error');
  }

  function renderOraCheques(list) {
    var tb = document.getElementById('inv-ora-ar-chq-body');
    if (!tb) return;
    tb.innerHTML = '';
    if (!list || !list.length) {
      tb.innerHTML =
        '<tr><td colspan="4" class="muted">لا شيكات قيد التحصيل لهذا العميل.</td></tr>';
      return;
    }
    list.forEach(function (ch) {
      var tr = document.createElement('tr');
      tr.innerHTML =
        '<td dir="ltr"></td><td dir="ltr"></td><td dir="ltr" class="col-money"></td><td dir="ltr"></td>';
      tr.cells[0].textContent = ch.chq_no || ch.check_no || '—';
      tr.cells[1].textContent = fmtArDate(ch.chq_date || ch.due_date || ch.check_date);
      tr.cells[2].textContent = fmtArAmt(ch.amount || ch.check_amount);
      tr.cells[3].textContent = fmtArDate(ch.receipt_date || ch.capture_date);
      tb.appendChild(tr);
    });
  }

  function loadCustomerAr(customerId, opts) {
    opts = opts || {};
    var panel = document.getElementById('inv-ora-ar-panel');
    var summary = document.getElementById('inv-ora-ar-summary');
    if (!panel) return;
    customerId = parseInt(customerId, 10) || 0;
    if (!(customerId > 0)) {
      panel.hidden = true;
      if (summary) summary.hidden = true;
      setOraStatus('اختر عميلاً لعرض الرصيد (مدين / دائن) والشيكات قيد التحصيل.', null);
      return;
    }
    panel.hidden = false;
    if (summary) summary.hidden = true;
    setOraStatus('جاري جلب رصيد العميل والشيكات…', null);
    var seq = ++oraLoadSeq;
    fetch('/api/sales/invoices/customer-ar?customer_id=' + encodeURIComponent(String(customerId)), {
      credentials: 'same-origin',
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (x) {
        if (seq !== oraLoadSeq) return;
        if (!x || !x.ok) {
          setOraStatus((x && (x.message || x.error)) || 'تعذر جلب رصيد العميل.', 'error');
          if (summary) summary.hidden = true;
          return;
        }
        setOraStatus('', null);
        if (summary) summary.hidden = false;
        var nameEl = document.getElementById('inv-ora-ar-name');
        var balEl = document.getElementById('inv-ora-ar-balance');
        var debEl = document.getElementById('inv-ora-ar-debit');
        var creEl = document.getElementById('inv-ora-ar-credit');
        var totEl = document.getElementById('inv-ora-ar-chq-total');
        var metaEl = document.getElementById('inv-ora-ar-meta');
        var linkEl = document.getElementById('inv-ora-ar-full-link');
        if (nameEl) nameEl.textContent = x.name || x.account || '—';
        if (debEl) debEl.textContent = fmtArAmt(x.total_debit);
        if (creEl) creEl.textContent = fmtArAmt(x.total_credit);
        if (balEl) balEl.textContent = fmtArAmt(x.balance);
        if (totEl) totEl.textContent = fmtArAmt(x.cheque_total);
        if (metaEl) {
          metaEl.textContent =
            (x.account ? 'الحساب: ' + x.account + ' · ' : '') +
            'الفترة: ' +
            fmtArDate(x.from) +
            ' — ' +
            fmtArDate(x.to) +
            (x.cheque_count != null ? ' · شيكات: ' + String(x.cheque_count) : '');
        }
        if (linkEl) {
          if (x.statement_url) {
            linkEl.href = x.statement_url;
            linkEl.hidden = false;
          } else {
            linkEl.hidden = true;
          }
        }
        renderOraCheques(x.cheques || []);
        if (opts.scroll) {
          try {
            panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } catch (e) {
            /* ignore */
          }
        }
      })
      .catch(function () {
        if (seq !== oraLoadSeq) return;
        setOraStatus('فشل الاتصال أثناء جلب رصيد العميل.', 'error');
        if (summary) summary.hidden = true;
      });
  }

  function onCustomerSelected(c) {
    if (!c || !c.id) return;
    if (custId) custId.value = c.id;
    if (custInput) custInput.value = String(c.name_ar || c.name || '').trim() || String(c.code || '');
    setCustomerPriceMode(c);
    if (custBox) {
      custBox.hidden = true;
      custBox.setAttribute('hidden', '');
    }
    loadCustomerAr(c.id, { scroll: true });
    focusFirstItemBarcode();
  }

  function focusFirstItemBarcode() {
    setTimeout(function () {
      if (posted) return;
      if (!(state.lines || []).length) addEmptyLine({ force: true });
      focusLineField(0, '.js-item-sku', true);
    }, 40);
  }

  function renderCustomerSuggestions(data) {
    if (!custBox) return;
    custBox.innerHTML = '';
    var rows = (data && data.rows) || [];
    if (!data || !data.ok) {
      var err = document.createElement('div');
      err.className = 'si-suggest-empty';
      err.textContent = (data && data.error) || 'تعذر تحميل العملاء';
      err.style.cssText = 'padding:.65rem .8rem;color:#b91c1c;font-size:.85rem';
      custBox.appendChild(err);
      custBox.hidden = false;
      return;
    }
    if (!rows.length) {
      var empty = document.createElement('div');
      empty.className = 'si-suggest-empty';
      empty.textContent = 'لا يوجد عملاء مطابقون. أضف عميلاً من قائمة العملاء.';
      empty.style.cssText = 'padding:.65rem .8rem;color:#64748b;font-size:.85rem';
      custBox.appendChild(empty);
      custBox.hidden = false;
      return;
    }
    rows.slice(0, 25).forEach(function (c) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = (c.code || '') + ' — ' + (c.name_ar || '');
      b.addEventListener('click', function () {
        onCustomerSelected(c);
      });
      custBox.appendChild(b);
    });
    custBox.hidden = false;
  }

  function searchCustomers(q) {
    return fetch('/api/customers?q=' + encodeURIComponent(q || ''), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(function (r) {
        if (!r.ok) throw new Error('http ' + r.status);
        return r.json();
      })
      .then(function (data) {
        renderCustomerSuggestions(data);
        if (custBox) {
          custBox.hidden = false;
          custBox.removeAttribute('hidden');
        }
      })
      .catch(function () {
        renderCustomerSuggestions({ ok: false, error: 'تعذر الاتصال بخدمة العملاء' });
        if (custBox) {
          custBox.hidden = false;
          custBox.removeAttribute('hidden');
        }
      });
  }

  function openCustomerListModal() {
    if (posted) return;
    if (custBox) {
      custBox.hidden = true;
      custBox.setAttribute('hidden', '');
      custBox.innerHTML = '';
    }
    if (window.HypexShortcuts && typeof window.HypexShortcuts.customers === 'function') {
      window.HypexShortcuts.customers();
      return;
    }
  }

  if (custInput && custBox && !posted) {
    /* مثل قائمة المواد: الضغط/السهم يفتح نافذة القائمة */
    custInput.addEventListener('click', function () {
      openCustomerListModal();
    });
    custInput.addEventListener('input', function () {
      if (custId) custId.value = '';
      setCustomerPriceMode({ use_wholesale_price: 1 });
      loadCustomerAr(0);
      clearTimeout(custTimer);
      custTimer = setTimeout(function () {
        searchCustomers(custInput.value || '');
      }, 220);
    });
    document.addEventListener('hx:open-customer-suggest', function () {
      openCustomerListModal();
    });
    document.addEventListener('click', function (e) {
      if (!custBox.contains(e.target) && e.target !== custInput) {
        if (e.target.closest && e.target.closest('.hx-lov-btn, .hx-lov-wrap')) return;
        custBox.hidden = true;
        custBox.setAttribute('hidden', '');
      }
    });
  }

  document.addEventListener('mousedown', function (e) {
    if (!document.getElementById('si-doc-bar') && !document.getElementById('si-lines-body')) return;
    var box = getSiItemSuggest();
    if (!box || box.hidden) return;
    if (box.contains(e.target)) return;
    var t = e.target;
    if (
      t &&
      t.classList &&
      (t.classList.contains('js-item-sku') ||
        t.classList.contains('js-item-code') ||
        t.classList.contains('js-item-name'))
    ) {
      return;
    }
    window.setTimeout(function () {
      if (!box || box.hidden) return;
      if (Date.now() < siSuggestGuardUntil) return;
      var ae = document.activeElement;
      if (
        ae &&
        ae.classList &&
        (ae.classList.contains('js-item-sku') ||
          ae.classList.contains('js-item-code') ||
          ae.classList.contains('js-item-name')) &&
        box._hxRow &&
        box._hxRow.contains(ae)
      ) {
        return;
      }
      if (box.contains(ae)) return;
      closeFloatSuggest(box);
    }, 20);
  });
  window.addEventListener(
    'scroll',
    function () {
      var box = getSiItemSuggest();
      if (box.hidden) return;
      var ae = document.activeElement;
      if (
        ae &&
        (ae.classList.contains('js-item-sku') ||
          ae.classList.contains('js-item-code') ||
          ae.classList.contains('js-item-name'))
      ) {
        placeFloatSuggest(box, ae);
      }
    },
    true
  );

  var disc = document.getElementById('inv_discount');
  if (disc) disc.addEventListener('input', recomputeFooter);

  var invDateEl = document.getElementById('inv_date');
  if (invDateEl && window.HxOffers) {
    invDateEl.addEventListener('change', function () {
      state.lines.forEach(function (ln, idx) {
        if (!ln || !Number(ln.item_id)) return;
        var tr = document.querySelector('#si-lines-body tr[data-idx="' + idx + '"]') ||
          document.querySelector('tr[data-idx="' + idx + '"]');
        window.HxOffers.refreshLine({
          idx: idx,
          ln: ln,
          tr: tr,
          onDone: function () {
            if (tr) readLineFromRow(tr);
            else if (typeof renderLines === 'function') renderLines();
          },
        });
      });
    });
  }

  function saveInvoice(then, opts) {
    opts = opts || {};
    if (posted) {
      if (!opts.silent) setMsg('الفاتورة مرحّلة — الحفظ غير متاح.', 'error');
      return Promise.resolve(null);
    }
    var payload = buildPayload();
    if (!validatePayload(payload, opts)) return Promise.resolve(null);
    if (!opts.silent) setMsg('جاري الحفظ…');
    setBusy(true);
    return fetch('/api/sales/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        if (!data.ok) {
          setBusy(false);
          setMsg(data.error || 'تعذر الحفظ', 'error');
          return null;
        }
        // حدّث id قبل فك القفل حتى applyToolbarState تُفعّل الطباعة فوراً
        state.id = data.id;
        if (data.invoice_no) {
          var noEl = document.getElementById('inv_no');
          if (noEl) noEl.value = data.invoice_no;
          state.invoice_no = data.invoice_no;
        }
        setBusy(false);
        clearFormDirty();
        if (!opts.silent) {
          setMsg(data.message || 'تم الحفظ بدون قيود محاسبية · ' + (data.invoice_no || ''), 'ok');
        } else if (msgEl) {
          msgEl.textContent = '';
          msgEl.className = 'si-msg';
        }
        // عنوان الصفحة + الرابط
        if (data.invoice_no) {
          try {
            document.title = document.title.replace(
              /^فاتورة مبيعات جديدة|^فاتورة\s+\S+/,
              'فاتورة ' + data.invoice_no
            );
            var h1 =
              document.getElementById('si-screen-title') || document.querySelector('.si-doc-screen-title');
            if (h1) h1.textContent = 'فاتورة ' + data.invoice_no;
          } catch (e) {
            /* ignore */
          }
        }
        if (typeof then === 'function') return then(data);
        // فاتورة جديدة: حدّث الرابط دون إعادة تحميل كاملة (لتبقى التعديلات متاحة فوراً)
        if (data.id && /\/sales\/invoices\/new\/?$/.test(location.pathname)) {
          try {
            history.replaceState({}, '', '/sales/invoices/' + data.id);
          } catch (e) {
            /* ignore */
          }
        }
        return data;
      })
      .catch(function () {
        setBusy(false);
        setMsg('تعذر الاتصال بالخادم', 'error');
        return null;
      });
  }

  function postInvoice() {
    if (posted) {
      setMsg('الفاتورة مرحّلة مسبقاً.', 'error');
      return;
    }
    var payload = buildPayload();
    if (!validatePayload(payload)) return;
    var ask =
      window.HypexUI && window.HypexUI.confirm
        ? window.HypexUI.confirm(
            'سيتم: إنشاء القيود المحاسبية + خصم المستودع، ثم الإرسال إلى الفوترة الإلكترونية.',
            { title: 'ترحيل الفاتورة؟', okLabel: 'ترحيل', cancelLabel: 'إلغاء' }
          )
        : Promise.resolve(
            window.confirm(
              'ترحيل الفاتورة؟\nسيتم: إنشاء القيود المحاسبية + خصم المستودع، ثم الإرسال إلى الفوترة الإلكترونية.'
            )
          );
    ask.then(function (ok) {
      if (!ok) return;
      setMsg('جاري الحفظ ثم الترحيل…');
      setBusy(true);
      fetch('/api/sales/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
        .then(function (r) {
          return r.json();
        })
        .then(function (saved) {
          if (!saved.ok) {
            setBusy(false);
            setMsg(saved.error || 'تعذر الحفظ قبل الترحيل', 'error');
            return null;
          }
          state.id = saved.id;
          setMsg('تم الحفظ — جاري الترحيل والفوترة…');
          return fetch('/api/sales/invoices/' + saved.id + '/post', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ auto_einvoice: true }),
          }).then(function (r) {
            return r.json();
          });
        })
        .then(function (data) {
          setBusy(false);
          if (!data) return;
          if (!data.ok) {
            setMsg(data.error || data.message || 'تعذر الترحيل', 'error');
            return;
          }
          setMsg(data.message || 'تم الترحيل.', 'ok');
          setTimeout(function () {
            window.location.href = '/sales/invoices/' + (data.invoice_id || state.id);
          }, 600);
        })
        .catch(function () {
          setBusy(false);
          setMsg('تعذر الاتصال بالخادم', 'error');
        });
    });
  }

  function unpostInvoice() {
    if (!state.id || !posted) return;
    var ask =
      window.HypexUI && window.HypexUI.confirm
        ? window.HypexUI.confirm('فك ترحيل الفاتورة؟ (عكس القيود وإرجاع المخزون)', {
            title: 'فك الترحيل',
            okLabel: 'فك الترحيل',
            cancelLabel: 'إلغاء',
            danger: true,
          })
        : Promise.resolve(window.confirm('فك ترحيل الفاتورة؟ (عكس القيود وإرجاع المخزون)'));
    ask.then(function (ok) {
      if (!ok) return;
      setBusy(true);
      setMsg('جاري فك الترحيل…');
      fetch('/api/sales/invoices/' + state.id + '/unpost', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then(function (r) {
          return r.json();
        })
        .then(function (data) {
          setBusy(false);
          if (!data.ok) {
            setMsg(data.error || data.message || 'تعذر فك الترحيل', 'error');
            return;
          }
          setMsg(data.message || 'تم فك الترحيل', 'ok');
          setTimeout(function () {
            location.reload();
          }, 500);
        })
        .catch(function () {
          setBusy(false);
          setMsg('تعذر الاتصال', 'error');
        });
    });
  }

  function deleteInvoice() {
    if (!state.id || posted) {
      setMsg(posted ? 'لا يمكن حذف فاتورة مرحّلة.' : 'احفظ الفاتورة أولاً.', 'error');
      return;
    }
    var invNo = state.invoice_no || String(state.id);
    var warnMsg =
      'تحذير: سيتم أولاً حذف جميع بنود المواد من الفاتورة، ثم حذف الفاتورة نفسها نهائياً.\n\n' +
      'رقم الفاتورة: ' +
      invNo +
      '\n\n' +
      'لا يمكن التراجع عن هذه العملية.';
    var ask =
      window.HypexUI && window.HypexUI.confirm
        ? window.HypexUI.confirm(warnMsg, {
            title: 'حذف الفاتورة',
            okLabel: 'حذف نهائياً',
            cancelLabel: 'إلغاء',
            danger: true,
            kind: 'warn',
          })
        : Promise.resolve(window.confirm(warnMsg));
    ask.then(function (ok) {
      if (!ok) return;
      setBusy(true);
      setMsg('جاري حذف البنود ثم الفاتورة…');
      fetch('/api/sales/invoices/' + state.id + '/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then(function (r) {
          return r.json();
        })
        .then(function (data) {
          setBusy(false);
          if (!data.ok) {
            setMsg(data.error || data.message || 'تعذر الحذف', 'error');
            return;
          }
          if (window.HypexUI && window.HypexUI.toast) {
            window.HypexUI.toast(data.message || 'تم حذف الفاتورة', 'ok', 2500);
          }
          formDirty = false;
          var goId = Number(data.redirect_id || data.next_id || data.prev_id || 0);
          var hx = typeof window.hxPath === 'function' ? window.hxPath : function (p) { return p; };
          if (goId > 0) {
            window.location.href = hx('/sales/invoices/' + goId);
          } else {
            window.location.href = hx('/sales/invoices/new');
          }
        })
        .catch(function () {
          setBusy(false);
          setMsg('تعذر الاتصال', 'error');
        });
    });
  }

  function sendEinvoice() {
    if (!state.id || !posted) {
      setMsg('يجب ترحيل الفاتورة قبل الإرسال إلى الفوترة.', 'error');
      return;
    }
    var ask =
      window.HypexUI && window.HypexUI.confirm
        ? window.HypexUI.confirm('إرسال الفاتورة إلى الفوترة الإلكترونية؟', {
            title: 'الفوترة',
            okLabel: 'إرسال',
            cancelLabel: 'إلغاء',
          })
        : Promise.resolve(window.confirm('إرسال الفاتورة إلى الفوترة الإلكترونية؟'));
    ask.then(function (ok) {
      if (!ok) return;
      setBusy(true);
      setMsg('جاري الإرسال للفوترة…');
      fetch('/api/sales/invoices/' + state.id + '/einvoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then(function (r) {
          return r.json();
        })
        .then(function (data) {
          setBusy(false);
          if (!data.ok) {
            setMsg(data.error || data.message || 'فشل الإرسال', 'error');
            return;
          }
          setMsg(data.message || 'تم الإرسال', 'ok');
        })
        .catch(function () {
          setBusy(false);
          setMsg('تعذر الاتصال', 'error');
        });
    });
  }

  function exportExcel() {
    if (!state.id) {
      setMsg('احفظ الفاتورة أولاً.', 'error');
      return;
    }
    syncLinesFromDom();
    var rows = [
      ['#', 'رمز', 'مادة', 'كمية', 'إضافية', 'سعر', 'خصم%', 'ضريبة%', 'صافي', 'إجمالي'],
    ];
    (state.lines || []).forEach(function (ln, i) {
      if (!ln.item_id) return;
      var t = lineTotals(ln);
      rows.push([
        i + 1,
        ln.item_code || '',
        ln.name_ar || '',
        ln.qty,
        ln.qty_extra || 0,
        ln.unit_price,
        ln.discount_pct || 0,
        ln.tax_rate_percent || 0,
        t.sub,
        t.gross,
      ]);
    });
    var csv = rows
      .map(function (r) {
        return r
          .map(function (c) {
            var s = String(c == null ? '' : c).replace(/"/g, '""');
            return '"' + s + '"';
          })
          .join(',');
      })
      .join('\r\n');
    var bom = '\uFEFF';
    var blob = new Blob([bom + csv], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'invoice_' + (state.invoice_no || state.id) + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
    setMsg('تم تصدير Excel (CSV).', 'ok');
  }

  function openPrint() {
    if (!state.id) {
      setMsg('احفظ الفاتورة أولاً.', 'error');
      return;
    }
    var openPrintNav = window.__hypexOpenPrint || function (u) { window.location.assign(u); };
    openPrintNav('/sales/invoices/' + state.id + '/print');
  }

  function openPdf() {
    if (!state.id) {
      setMsg('احفظ الفاتورة أولاً.', 'error');
      return;
    }
    var pdfPath = '/sales/invoices/' + state.id + '/pdf';
    var fileName = 'invoice-' + String(state.invoice_no || state.id || 'doc').replace(/[^\w.-]+/g, '_') + '.pdf';
    if (window.HypexPrint && typeof window.HypexPrint.openUrl === 'function') {
      window.HypexPrint.openUrl(pdfPath, fileName);
      return;
    }
    var openPrintNav = window.__hypexOpenPrint || function (u) { window.location.assign(u); };
    openPrintNav(pdfPath);
  }

  // toolbar bindings
  if (tbody && !tbody._hxDelBound) {
    tbody._hxDelBound = true;
    tbody.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.js-del') : null;
      if (!btn || posted) return;
      e.preventDefault();
      e.stopPropagation();
      var tr = btn.closest('tr');
      if (!tr) return;
      removeLineAt(Number(tr.getAttribute('data-idx')));
    });
  }

  var saveBtn = document.getElementById('si-save');
  if (saveBtn) saveBtn.addEventListener('click', function () {
    if (busy || posted) return;
    saveInvoice();
  });

  var postBtn = document.getElementById('si-post');
  if (postBtn) postBtn.addEventListener('click', function () {
    if (busy || posted) return;
    postInvoice();
  });

  var unpostBtn = document.getElementById('si-unpost');
  if (unpostBtn) unpostBtn.addEventListener('click', unpostInvoice);

  var delBtn = document.getElementById('si-delete');
  if (delBtn) delBtn.addEventListener('click', deleteInvoice);

  var einvBtn = document.getElementById('si-einvoice');
  if (einvBtn) einvBtn.addEventListener('click', sendEinvoice);

  var printBtn = document.getElementById('si-print');
  if (printBtn) printBtn.addEventListener('click', function () {
    openPrint();
  });

  var pdfBtn = document.getElementById('si-pdf');
  if (pdfBtn) pdfBtn.addEventListener('click', function () {
    openPdf();
  });

  var excelBtn = document.getElementById('si-excel');
  if (excelBtn) excelBtn.addEventListener('click', exportExcel);

  var searchBtn = document.getElementById('si-search');
  if (searchBtn) {
    searchBtn.addEventListener('click', function () {
      leaveTo('/sales/documents');
    });
  }

  var newBtn = document.getElementById('si-new');
  if (newBtn) {
    newBtn.addEventListener('click', function () {
      leaveTo('/sales/invoices/new');
    });
  }

  function leaveTo(href) {
    if (!href) return;
    if (window.ScreenExitGuard && typeof window.ScreenExitGuard.confirmLeave === 'function') {
      window.ScreenExitGuard.confirmLeave(function () {
        if (window.ScreenExitGuard.navigateExit) window.ScreenExitGuard.navigateExit(href);
        else window.location.href = href;
      });
      return;
    }
    window.location.href = href;
  }

  function confirmUnsavedChanges(onProceed, onCancel) {
    if (window.ScreenExitGuard && typeof window.ScreenExitGuard.confirmSaveDiscardLeave === 'function') {
      window.ScreenExitGuard.confirmSaveDiscardLeave({
        when: function () {
          return formDirty && !posted;
        },
        onSave: function (proceed) {
          saveInvoice(function (data) {
            if (data && data.ok) {
              clearFormDirty();
              if (proceed) proceed();
            }
            return data;
          });
        },
        onDiscard: function () {
          clearFormDirty();
        },
        onProceed: onProceed,
        onCancel: onCancel,
      });
      return;
    }
    if (!formDirty || posted) {
      if (onProceed) onProceed();
      return;
    }
    if (window.confirm('هناك تعديلات غير محفوظة. المتابعة بدون حفظ؟')) {
      clearFormDirty();
      if (onProceed) onProceed();
    } else if (onCancel) {
      onCancel();
    }
  }

  if (window.ScreenExitGuard && typeof window.ScreenExitGuard.registerScreenExitDeferred === 'function') {
    window.ScreenExitGuard.registerScreenExitDeferred({
      hasUnsaved: function () {
        return formDirty && !posted;
      },
      confirmLeave: confirmUnsavedChanges,
    });
  } else if (window.ScreenExitGuard && typeof window.ScreenExitGuard.registerScreenExit === 'function') {
    window.ScreenExitGuard.registerScreenExit({
      hasUnsaved: function () {
        return formDirty && !posted;
      },
      confirmLeave: confirmUnsavedChanges,
    });
  }

  window.addEventListener('beforeunload', function (e) {
    if (window.__managerAllowUnload) return;
    if (!formDirty || posted) return;
    e.preventDefault();
    e.returnValue = '';
  });

  var stageEl = document.querySelector('.si-stage');
  if (stageEl && !posted) {
    stageEl.addEventListener('input', markFormDirtyFromEvent, true);
    stageEl.addEventListener('change', markFormDirtyFromEvent, true);
  }

  var archiveBtn = document.getElementById('si-archive');
  if (archiveBtn) {
    archiveBtn.addEventListener('click', function () {
      if (!state.id) {
        setMsg('احفظ الفاتورة أولاً.', 'error');
        return;
      }
      var url = (state.defaults && state.defaults.archiveUrl) || '';
      if (url) {
        var openPrintNav = window.__hypexOpenPrint || function (u) { window.location.assign(u); };
        openPrintNav(url);
      } else setMsg('احفظ الفاتورة أولاً لفتح الأرشيف/الطباعة.', 'error');
    });
  }

  var emailBtn = document.getElementById('si-email');
  if (emailBtn) {
    emailBtn.addEventListener('click', function () {
      if (!state.id) {
        setMsg('احفظ الفاتورة أولاً.', 'error');
        return;
      }
      if (busy) return;

      function defaultToEmail() {
        if (state.customer_email) return String(state.customer_email).trim();
        var el = document.getElementById('inv_customer_email');
        return el && el.value ? String(el.value).trim() : '';
      }

      function askEmail() {
        var def = defaultToEmail();
        if (window.HypexUI && typeof window.HypexUI.prompt === 'function') {
          return window.HypexUI.prompt(
            'أدخل البريد الإلكتروني للمستلم. سيُرسل من إعدادات SMTP في شاشة الإعدادات.',
            {
              title: 'إرسال الفاتورة بالبريد',
              defaultValue: def,
              placeholder: 'name@example.com',
              inputLabel: 'بريد المستلم',
              okLabel: 'إرسال',
              cancelLabel: 'إلغاء',
            }
          );
        }
        var typed = window.prompt('بريد المستلم:', def);
        return Promise.resolve(typed == null ? null : typed);
      }

      askEmail().then(function (to) {
        if (to == null) return;
        to = String(to || '').trim();
        if (!to) {
          setMsg('أدخل بريداً إلكترونياً صالحاً.', 'error');
          return;
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
          setMsg('صيغة البريد الإلكتروني غير صالحة.', 'error');
          return;
        }
        setMsg('جاري إرسال البريد…');
        setBusy(true);
        fetch('/api/sales/invoices/' + state.id + '/email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ to_email: to }),
        })
          .then(function (r) {
            return r.json().then(function (data) {
              return { status: r.status, data: data };
            });
          })
          .then(function (res) {
            setBusy(false);
            var data = res.data || {};
            if (!data.ok) {
              setMsg(data.error || 'تعذر إرسال البريد.', 'error');
              return;
            }
            state.customer_email = to;
            setMsg(data.message || 'تم إرسال البريد بنجاح.', 'ok');
            if (window.HypexUI && window.HypexUI.toast) {
              window.HypexUI.toast(data.message || 'تم الإرسال', 'ok');
            }
          })
          .catch(function () {
            setBusy(false);
            setMsg('تعذر الاتصال بالخادم لإرسال البريد.', 'error');
          });
      });
    });
  }

  function dateIso(v) {
    if (!v) return '';
    var s = String(v);
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    if (window.AppFormat && AppFormat.parseDateToIso) {
      return AppFormat.parseDateToIso(s) || s;
    }
    if (window.AppDatePicker && AppDatePicker.parseDmYToIso) {
      return AppDatePicker.parseDmYToIso(s) || s;
    }
    return s;
  }

  /** عرض تاريخ يوم-شهر-سنة في الحقول */
  function dateDisplay(v) {
    var iso = dateIso(v);
    if (!iso) return '';
    if (window.AppFormat && AppFormat.formatDateDmY) return AppFormat.formatDateDmY(iso);
    if (window.AppDatePicker && AppDatePicker.formatIsoToDmY) {
      return AppDatePicker.formatIsoToDmY(iso) || iso;
    }
    var m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[3] + '-' + m[2] + '-' + m[1];
    return iso;
  }

  function setDateField(el, v) {
    if (!el) return;
    el.value = dateDisplay(v);
    try {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) {
      /* ignore */
    }
  }

  function setLockedField(el, lock) {
    if (!el) return;
    if (el.tagName === 'SELECT' || el.tagName === 'BUTTON') {
      el.disabled = !!lock;
    } else {
      el.readOnly = !!lock;
    }
  }

  function updateHero(inv) {
    var h1 = document.getElementById('si-screen-title') || document.querySelector('.si-doc-screen-title');
    var no = inv.invoice_no || '';
    if (h1) h1.textContent = no ? 'فاتورة ' + no : 'فاتورة مبيعات';
    try {
      document.title = (no ? 'فاتورة ' + no : 'فاتورة') + ' · Hypex';
    } catch (e) {
      /* ignore */
    }
    var badge = document.getElementById('si-screen-badge') || document.querySelector('.si-doc-screen-badge');
    if (badge) {
      if (inv.is_posted) {
        badge.innerHTML = '<span class="si-pill si-pill--lock">مرحّلة — قراءة فقط</span>';
      } else {
        badge.innerHTML = '<span class="si-pill si-pill--wait">مسودة</span>';
      }
    }
    var st = document.getElementById('si-doc-status');
    if (st) {
      var txt = st.querySelector('.co-doc-status__txt');
      if (inv.is_posted) {
        st.className = 'co-doc-status co-doc-status--approved';
        st.setAttribute('data-status', 'posted');
        st.setAttribute('title', 'مرحّلة — قراءة فقط');
        if (txt) txt.textContent = 'مرحّلة';
      } else {
        st.className = 'co-doc-status co-doc-status--draft';
        st.setAttribute('data-status', 'draft');
        st.setAttribute('title', 'مسودة');
        if (txt) txt.textContent = 'مسودة';
      }
    }
  }

  function applyInvoiceToForm(inv, nav, caps) {
    posted = !!inv.is_posted;
    state.id = Number(inv.id) || 0;
    state.invoice_no = inv.invoice_no || '';
    state.is_posted = posted;
    state.customer_id = Number(inv.customer_id) || 0;
    state.customer_email = inv.customer_email != null ? String(inv.customer_email) : '';
    state.lines =
      inv.lines && inv.lines.length
        ? inv.lines.map(function (ln) {
            ln = hydrateQtySplit(Object.assign({}, ln));
            var barcode = cleanBarcodeText(ln.item_barcode || '');
            var sku = String(ln.item_sku || '').trim();
            if (!barcode && !sku) {
              barcode = cleanBarcodeText(ln.item_code || '');
            }
            var nameOnly = itemNameOnly({ name_ar: ln.name_ar || '' });
            if (!nameOnly && String(ln.item_code || '').indexOf(' — ') >= 0) {
              var raw = String(ln.item_code);
              barcode = cleanBarcodeText(raw);
              nameOnly = itemNameOnly({ name_ar: raw.split(' — ')[1] || '' });
            }
            return Object.assign({}, ln, {
              item_sku: sku,
              item_barcode: barcode,
              item_code: barcode || sku,
              name_ar: nameOnly,
            });
          })
        : [
            {
              item_id: 0,
              item_sku: '',
              item_code: '',
              item_barcode: '',
              name_ar: '',
              qty: '',
              qty_extra: '',
              unit_price: 0,
              discount_pct: '',
              tax_rate_percent: defaultTax,
            },
          ];
    if (nav) {
      state.prev_id = nav.prev_id || 0;
      state.next_id = nav.next_id || 0;
      state.first_id = nav.first_id || 0;
      state.last_id = nav.last_id || 0;
    }
    if (caps) {
      state.caps = Object.assign({}, state.caps || {}, caps);
    }
    if (state.defaults) {
      state.defaults.archiveUrl = state.id ? state.defaults.archiveUrl || '' : '';
      if (state.id && state.defaults.phpBase) {
        /* keep */
      }
    }

    var noEl = document.getElementById('inv_no');
    if (noEl) noEl.value = state.invoice_no;
    var dateEl = document.getElementById('inv_date');
    if (dateEl) setDateField(dateEl, inv.invoice_date);
    var payEl = document.getElementById('inv_pay');
    if (payEl) payEl.value = inv.payment_type || 'credit';
    var cid = document.getElementById('inv_customer_id');
    if (cid) cid.value = inv.customer_id || '';
    var cust = document.getElementById('inv_customer');
    if (cust) {
      cust.value = String(inv.customer_name || '').trim() || String(inv.customer_code || '').trim();
    }
    setCustomerPriceMode({ use_wholesale_price: inv.use_wholesale_price }, { reprice: false });
    var wh = document.getElementById('inv_wh');
    if (wh) wh.value = inv.warehouse_id != null ? String(inv.warehouse_id) : '';
    var notes = document.getElementById('inv_notes');
    if (notes) notes.value = inv.notes || '';
    var disc = document.getElementById('inv_discount');
    if (disc) disc.value = inv.invoice_discount_input || '';

    setLockedField(dateEl, posted);
    setLockedField(payEl, posted);
    setLockedField(cust, posted);
    setLockedField(wh, posted);
    setLockedField(notes, posted);
    setLockedField(disc, posted);

    updateHero(inv);
    renderLines();
    applyToolbarState();
    clearFormDirty();

    if (docNavApi) {
      docNavApi.setState({
        firstId: state.first_id,
        prevId: state.prev_id,
        nextId: state.next_id,
        lastId: state.last_id,
        currentId: state.id,
        currentNo: state.invoice_no || '',
      });
    }

    try {
      history.replaceState({ invoiceId: state.id }, '', '/sales/invoices/' + state.id);
    } catch (e) {
      /* ignore */
    }

    loadCustomerAr(state.customer_id, { scroll: false });
  }

  var docNavApi = null;
  var navLoading = false;

  function loadInvoiceSoft(id) {
    id = Number(id);
    if (!id || navLoading) return Promise.resolve();
    if (Number(state.id) === id) return Promise.resolve();
    navLoading = true;
    var stage = document.querySelector('.si-stage');
    if (stage) {
      stage.classList.add('is-nav-loading');
      stage.classList.remove('is-nav-flash');
    }
    return fetch('/api/sales/invoices/' + id, { headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        if (!data || !data.ok || !data.invoice) {
          throw new Error((data && data.error) || 'الفاتورة غير موجودة');
        }
        applyInvoiceToForm(data.invoice, data.nav, data.caps);
        if (stage) {
          stage.classList.remove('is-nav-loading');
          stage.classList.add('is-nav-flash');
          setTimeout(function () {
            stage.classList.remove('is-nav-flash');
          }, 240);
        }
        setMsg('', '');
      })
      .catch(function (err) {
        if (stage) stage.classList.remove('is-nav-loading');
        throw err;
      })
      .finally(function () {
        navLoading = false;
      });
  }

  renderLines();
  setCustomerPriceMode({ use_wholesale_price: state.use_wholesale_price }, { reprice: false });
  clearFormDirty();

  try {
    window.scrollTo(0, 0);
  } catch (e) {
    /* ignore */
  }

  var initialCustomerId =
    Number((document.getElementById('inv_customer_id') || {}).value || state.customer_id || 0) || 0;
  if (initialCustomerId > 0) {
    loadCustomerAr(initialCustomerId, { scroll: false });
  }
  var refreshArBtn = document.getElementById('inv-ora-ar-refresh');
  if (refreshArBtn) {
    refreshArBtn.addEventListener('click', function () {
      var cid = Number((document.getElementById('inv_customer_id') || {}).value || 0) || 0;
      loadCustomerAr(cid, { scroll: false });
    });
  }

  function lineHasItem(ln) {
    return !!(ln && Number(ln.item_id) > 0);
  }

  function lineQtyValue(src) {
    if (src == null) return 0;
    if (typeof src === 'object' && !(src instanceof HTMLElement)) {
      return Number(src.qty) || 0;
    }
    if (src && src.value != null) return Number(src.value) || 0;
    return Number(src) || 0;
  }

  function lineQtyExtraValue(ln) {
    if (!ln) return 0;
    var q = Number(ln.qty_extra);
    return Number.isFinite(q) ? q : 0;
  }

  function lineHasQty(ln) {
    return lineQtyValue(ln) > 0 || lineQtyExtraValue(ln) > 0;
  }

  var qtyLeaveGuard = false;

  function enforceQtyBeforeLeave(qtyEl, opts) {
    // لا نمنع مغادرة الحقل ولا نُظهر تنبيه الكمية أثناء اختيار المواد — التحقق عند الحفظ فقط
    return true;
  }

  function canAddNewLine(opts) {
    opts = opts || {};
    try {
      syncLinesFromDom();
    } catch (e) {
      /* ignore */
    }
    var lines = state.lines || [];
    for (var i = 0; i < lines.length; i++) {
      if (!lineHasItem(lines[i])) {
        if (!opts.silent) {
          focusLineField(i, '.js-item-sku', true);
          setMsg('اختر المادة في السطر الحالي قبل إضافة سطر جديد.', 'error');
        }
        return false;
      }

    }
    return true;
  }

  function scrollLineIntoView(el) {
    if (!el || !el.getBoundingClientRect) return;
    var tr = el.closest ? el.closest('tr[data-idx]') : null;
    var target = tr || el;
    var wrap = (target.closest && target.closest('.si-lines-wrap')) || null;
    if (!wrap) {
      try {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch (e0) {}
      return;
    }
    var table = (target.closest && target.closest('table')) || wrap.querySelector('table');
    var thead = table && table.tHead ? table.tHead : null;
    var headH = 0;
    if (thead) {
      var hr = thead.getBoundingClientRect();
      headH = Math.max(0, Math.round(hr.height) || 0);
    }
    var wr = wrap.getBoundingClientRect();
    var er = target.getBoundingClientRect();
    var padBottom = 10;
    var padTop = headH + 8;
    if (er.bottom > wr.bottom - padBottom) {
      wrap.scrollTop += er.bottom - wr.bottom + padBottom;
    } else if (er.top < wr.top + padTop) {
      wrap.scrollTop -= wr.top + padTop - er.top;
    }
  }


  function focusLineField(idx, cls, doSelect) {
    if (!tbody) return;
    var tr = tbody.querySelector('tr[data-idx="' + idx + '"]');
    if (!tr) return;
    var el = tr.querySelector(cls || '.js-item-code');
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
      if (doSelect && typeof el.select === 'function') el.select();
    } catch (e) {
      try {
        el.focus();
        if (doSelect && typeof el.select === 'function') el.select();
      } catch (e2) {
        /* ignore */
      }
    }
    scrollLineIntoView(el);
  }

  var LINE_NAV = ['.js-item-sku', '.js-item-code', '.js-item-name', '.js-unit', '.js-qty', '.js-qty-extra', '.js-disc', '.js-tax'];

  function lineNavEls(tr) {
    var list = [];
    LINE_NAV.forEach(function (sel) {
      var el = tr.querySelector(sel);
      if (!el || el.disabled) return;
      if (el.readOnly && !el.classList.contains('js-item-name')) return;
      if (el.classList.contains('js-item-name') && el.readOnly) return;
      list.push(el);
    });
    return list;
  }

  function headerNavEls() {
    var ids = ['inv_date', 'inv_pay', 'inv_wh', 'inv_customer'];
    var list = [];
    ids.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el || el.disabled) return;
      list.push(el);
    });
    return list;
  }

  function focusElement(el, doSelect) {
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
      if (doSelect && typeof el.select === 'function' && el.tagName === 'INPUT') el.select();
    } catch (e) {
      try {
        el.focus();
        if (doSelect && typeof el.select === 'function' && el.tagName === 'INPUT') el.select();
      } catch (e2) {
        /* ignore */
      }
    }
    if (el.closest && el.closest('tr[data-idx]')) scrollLineIntoView(el);
  }

  function findRowSuggest(tr) {
    if (!tr) return null;
    var box = getSiItemSuggest();
    box._hxRow = tr;
    return box;
  }

  function getOpenSuggest(fromEl) {
    if (!fromEl) return null;
    var box = getSiItemSuggest();
    if (!box.hidden && box.querySelector('button')) {
      var tr = fromEl.closest ? fromEl.closest('tr[data-idx]') : null;
      if (!tr || box._hxRow === tr) return box;
    }
    if (fromEl.id === 'inv_customer') {
      var cs = document.getElementById('cust_suggest');
      if (cs && !cs.hidden && cs.querySelector('button')) return cs;
    }
    return null;
  }

  function suggestButtons(box) {
    return box ? Array.prototype.slice.call(box.querySelectorAll('button')) : [];
  }

  function setSuggestActive(box, idx) {
    var btns = suggestButtons(box);
    if (!btns.length) return;
    if (idx < 0) idx = btns.length - 1;
    if (idx >= btns.length) idx = 0;
    btns.forEach(function (b, i) {
      if (i === idx) b.classList.add('is-active');
      else b.classList.remove('is-active');
    });
    box.dataset.hxUserNav = '1';
    try {
      btns[idx].scrollIntoView({ block: 'nearest' });
    } catch (e) {
      /* ignore */
    }
  }

  function moveSuggestActive(box, dir) {
    var btns = suggestButtons(box);
    if (!btns.length) return false;
    var cur = -1;
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].classList.contains('is-active')) {
        cur = i;
        break;
      }
    }
    if (cur < 0) cur = dir > 0 ? -1 : 0;
    setSuggestActive(box, cur + dir);
    return true;
  }

  function pickActiveSuggest(box) {
    if (!box || box.hidden) return false;
    if (box.dataset.hxUserNav !== '1') return false;
    var active = box.querySelector('button.is-active');
    if (!active) return false;
    active.click();
    return true;
  }

  function pickExactCodeSuggest(box, q) {
    var it = findExactItemInRows((box && box._hxRows) || [], q);
    if (!it) return false;
    var tr = (box && box._hxRow) || (box && box.closest && box.closest('tr[data-idx]')) || null;
    if (!tr) return false;
    var idx = Number(tr.getAttribute('data-idx'));
    if (box) {
      box.dataset.hxUserNav = '1';
      closeFloatSuggest(box);
    }
    state.lines[idx] = applyItemToLine(state.lines[idx] || {}, it);
    markFormDirty();
    renderLines();
    window.setTimeout(function () {
      if (window.HxShortcuts && window.HxShortcuts.focusLineQty) {
        window.HxShortcuts.focusLineQty(idx, '#si-lines-body');
      } else {
        focusLineField(idx, '.js-qty', true);
      }
    }, 40);
    return true;
  }

  function lineMatchesTypedCode(ln, fromEl, q) {
    if (!ln || !Number(ln.item_id)) return false;
    q = String(q || '').trim().toLowerCase();
    if (!q) return false;
    if (fromEl.classList.contains('js-item-sku')) {
      return String(ln.item_sku || '').trim().toLowerCase() === q;
    }
    if (fromEl.classList.contains('js-item-code')) {
      return (
        String(ln.item_barcode || ln.item_code || '')
          .trim()
          .toLowerCase() === q
      );
    }
    return false;
  }

  function resolveItemCodeOnEnter(fromEl, tr, done) {
    var q = String(fromEl.value || '').trim();
    if (!q) {
      done('empty');
      return;
    }
    var idx = Number(tr.getAttribute('data-idx'));
    var ln = state.lines[idx];
    if (lineMatchesTypedCode(ln, fromEl, q)) {
      done('ok');
      return;
    }
    var box = getSiItemSuggest();
    if (pickExactCodeSuggest(box, q)) {
      done('picked');
      return;
    }
    setMsg('جاري التحقق من المادة…', 'error');
    fetch('/api/lookup/items?q=' + encodeURIComponent(q), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        var rows = (data && data.ok && data.rows) || [];
        var exact = findExactItemInRows(rows, q);
        if (exact) {
          state.lines[idx] = applyItemToLine(state.lines[idx] || {}, exact);
          markFormDirty();
          renderLines();
          window.setTimeout(function () {
            focusLineField(idx, '.js-qty', true);
          }, 40);
          setMsg('', '');
          done('picked');
          return;
        }
        hxAlert('المادة غير موجودة في بطاقة المواد.\nالرقم المدخل: ' + q, {
          title: 'مادة غير موجودة',
          kind: 'warning',
        }).then(function () {
          try {
            fromEl.focus();
            if (typeof fromEl.select === 'function') fromEl.select();
          } catch (e) {
            /* ignore */
          }
        });
        done('missing');
      })
      .catch(function () {
        hxAlert('تعذر التحقق من المادة. حاول مرة أخرى.', { title: 'تنبيه', kind: 'error' });
        done('error');
      });
  }

  function goToNextLineSku(fromIdx) {
    var idx = Number(fromIdx);
    if (!Number.isFinite(idx)) return false;
    var nextIdx = idx + 1;
    if (nextIdx < (state.lines || []).length) {
      window.setTimeout(function () {
        focusLineField(nextIdx, '.js-item-sku', true);
      }, 0);
      return true;
    }
    if (!canAddNewLine()) return false;
    addEmptyLine();
    var newIdx = (state.lines || []).length - 1;
    if (newIdx <= idx) return false;
    window.setTimeout(function () {
      focusLineField(newIdx, '.js-item-sku', true);
    }, 0);
    return true;
  }

  function continueGoNextField(fromEl) {
    var tr = fromEl.closest ? fromEl.closest('tr[data-idx]') : null;
    if (tr && tbody && tbody.contains(tr)) {
      var idx = Number(tr.getAttribute('data-idx'));
      var curLn = state.lines[idx];
      try {
        readLineFromRow(tr);
      } catch (e) {
        /* ignore */
      }
      var rowEls = lineNavEls(tr);
      var i = rowEls.indexOf(fromEl);
      if (i < 0) {
        for (var ri = 0; ri < rowEls.length; ri++) {
          if (rowEls[ri] === fromEl || (fromEl.contains && fromEl.contains(rowEls[ri]))) {
            i = ri;
            break;
          }
        }
      }
      if (i >= 0 && i < rowEls.length - 1) {
        if (fromEl.classList && fromEl.classList.contains('js-qty') && !enforceQtyBeforeLeave(fromEl)) {
          return;
        }
        focusElement(rowEls[i + 1], true);
        return;
      }
      if (!lineHasItem(curLn)) {
        focusLineField(idx, '.js-item-sku', true);
        hxAlert('اختر المادة أولاً قبل الانتقال لسطر جديد.', { title: 'تنبيه', kind: 'warning' });
        return;
      }
      goToNextLineSku(idx);
      return;
    }

    var headers = headerNavEls();
    var hi = headers.indexOf(fromEl);
    if (hi >= 0 && hi < headers.length - 1) {
      focusElement(headers[hi + 1], true);
      return;
    }
    if (hi === headers.length - 1 || fromEl.id === 'inv_customer') {
      if (!(state.lines || []).length) addEmptyLine({ force: true });
      focusLineField(0, '.js-item-sku', true);
    }
  }

  function goNextField(fromEl) {
    if (posted || !fromEl) return;
    var itemSug =
      fromEl.closest && fromEl.closest('tr[data-idx]')
        ? findRowSuggest(fromEl.closest('tr[data-idx]'))
        : null;
    if (
      itemSug &&
      !itemSug.hidden &&
      itemSug.querySelector('button') &&
      (fromEl.classList.contains('js-item-sku') ||
        fromEl.classList.contains('js-item-code') ||
        fromEl.classList.contains('js-item-name'))
    ) {
      if (pickActiveSuggest(itemSug)) return;
    } else if (fromEl.id === 'inv_customer') {
      var cs = document.getElementById('cust_suggest');
      if (cs && !cs.hidden && cs.querySelector('button')) {
        if (pickActiveSuggest(cs) || cs.querySelector('button')) {
          var btn = cs.querySelector('button.is-active') || cs.querySelector('button');
          if (btn) {
            btn.click();
            return;
          }
        }
      }
    }

    var trItem = fromEl.closest ? fromEl.closest('tr[data-idx]') : null;
    if (
      trItem &&
      (fromEl.classList.contains('js-item-sku') || fromEl.classList.contains('js-item-code'))
    ) {
      resolveItemCodeOnEnter(fromEl, trItem, function (result) {
        if (result === 'empty' || result === 'ok') {
          if (itemSug && !itemSug.hidden) closeFloatSuggest(itemSug);
          continueGoNextField(fromEl);
        }
      });
      return;
    }

    if (itemSug && !itemSug.hidden) closeFloatSuggest(itemSug);
    continueGoNextField(fromEl);
  }

  function goPrevField(fromEl) {
    if (posted || !fromEl) return;
    var tr = fromEl.closest ? fromEl.closest('tr[data-idx]') : null;
    if (tr && tbody && tbody.contains(tr)) {
      var rowEls = lineNavEls(tr);
      var i = rowEls.indexOf(fromEl);
      if (i > 0) {
        focusElement(rowEls[i - 1], true);
        return;
      }
      var idx = Number(tr.getAttribute('data-idx'));
      if (idx > 0) {
        var prevTr = tbody.querySelector('tr[data-idx="' + (idx - 1) + '"]');
        var prevEls = prevTr ? lineNavEls(prevTr) : [];
        if (prevEls.length) focusElement(prevEls[prevEls.length - 1], true);
      } else {
        var headers = headerNavEls();
        if (headers.length) focusElement(headers[headers.length - 1], true);
      }
      return;
    }
    var headers2 = headerNavEls();
    var hi = headers2.indexOf(fromEl);
    if (hi > 0) focusElement(headers2[hi - 1], true);
  }

  function goVerticalField(fromEl, dir) {
    if (posted || !fromEl || !tbody) return;
    var tr = fromEl.closest ? fromEl.closest('tr[data-idx]') : null;
    if (!tr || !tbody.contains(tr)) return;
    var idx = Number(tr.getAttribute('data-idx'));
    var nextIdx = idx + (dir > 0 ? 1 : -1);
    if (nextIdx < 0) return;
    if (nextIdx >= (state.lines || []).length) {
      if (dir > 0) {
        if (!lineHasItem(state.lines[idx])) {
          setMsg('اختر المادة أولاً قبل إضافة سطر جديد.', 'error');
          return;
        }
        addEmptyLine();
        nextIdx = (state.lines || []).length - 1;
      } else return;
    }
    var cls = null;
    LINE_NAV.forEach(function (sel) {
      if (fromEl.matches && fromEl.matches(sel)) cls = sel;
      else if (fromEl.classList && fromEl.classList.contains(sel.slice(1))) cls = sel;
    });
    focusLineField(nextIdx, cls || '.js-item-code', true);
  }

  if (!document._siFieldNavBound) {
    document._siFieldNavBound = true;
    document.addEventListener(
      'keydown',
      function (e) {
        if (!document.getElementById('si-doc-bar')) return;
        var t = e.target;
        if (!t || !t.closest) return;
        if (!t.closest('.si-stage')) return;
        if (t.id === 'inv_no') return;
        if (t.tagName === 'TEXTAREA') return;
        if (posted) return;

        var openSug = getOpenSuggest(t);

        if (e.key === 'Escape' && openSug) {
          e.preventDefault();
          if (openSug.id === 'cust_suggest') {
            openSug.hidden = true;
            openSug.setAttribute('hidden', '');
          } else {
            closeFloatSuggest(openSug);
          }
          return;
        }

        if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
          if (t.tagName === 'BUTTON') return;
          e.preventDefault();
          goNextField(t);
          return;
        }
        if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey) {
          if (openSug && moveSuggestActive(openSug, 1)) {
            e.preventDefault();
            return;
          }
          if (t.closest && t.closest('tr[data-idx]')) {
            e.preventDefault();
            goVerticalField(t, 1);
          }
          return;
        }
        if (e.key === 'ArrowUp' && !e.altKey && !e.ctrlKey) {
          if (openSug && moveSuggestActive(openSug, -1)) {
            e.preventDefault();
            return;
          }
          if (t.closest && t.closest('tr[data-idx]')) {
            e.preventDefault();
            goVerticalField(t, -1);
          }
          return;
        }
        if (e.key === 'ArrowLeft' && !e.altKey && !e.ctrlKey) {
          var inLineL = t.closest && t.closest('tr[data-idx]');
          var inHeadL = t.getAttribute && t.getAttribute('data-nav') === '1';
          if (!inLineL && !inHeadL) return;
          if (
            (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') &&
            t.type !== 'number' &&
            t.type !== 'date' &&
            typeof t.selectionStart === 'number' &&
            t.selectionStart > 0 &&
            t.selectionStart === t.selectionEnd
          ) {
            return;
          }
          e.preventDefault();
          goPrevField(t);
          return;
        }
        if (e.key === 'ArrowRight' && !e.altKey && !e.ctrlKey) {
          var inLineR = t.closest && t.closest('tr[data-idx]');
          var inHeadR = t.getAttribute && t.getAttribute('data-nav') === '1';
          if (!inLineR && !inHeadR) return;
          if (
            (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') &&
            t.type !== 'number' &&
            t.type !== 'date' &&
            typeof t.selectionStart === 'number' &&
            t.selectionEnd < String(t.value || '').length &&
            t.selectionStart === t.selectionEnd
          ) {
            return;
          }
          e.preventDefault();
          goNextField(t);
        }
      },
      true
    );
  }

  if (window.HypexDocNav) {
    docNavApi = window.HypexDocNav.bind({
      input: 'inv_no',
      firstBtn: 'inv_first',
      prevBtn: 'inv_prev',
      nextBtn: 'inv_next',
      lastBtn: 'inv_last',
      firstId: state.first_id,
      prevId: state.prev_id,
      nextId: state.next_id,
      lastId: state.last_id,
      currentId: state.id,
      openPath: '/sales/invoices',
      findApi: '/api/sales/invoices/by-no',
      currentNo: state.invoice_no || '',
      onOpen: function (id) {
        return loadInvoiceSoft(id);
      },
    });
  }
})();
