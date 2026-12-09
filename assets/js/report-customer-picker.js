(function () {
  'use strict';

  /**
   * اختيار العميل عبر نافذة hx-lk (مثل قائمة المواد).
   * @param {HTMLElement} root
   * @param {Array<{id:number,name_ar:string,code:string}>} customers
   * @param {{ initialId?: number, allowAllCustomers?: boolean, onSelect?: function, onChange?: function }} opts
   */
  function initCustomerPicker(root, customers, opts) {
    if (!root || !Array.isArray(customers)) return;

    opts = opts || {};
    var allowAll = !!opts.allowAllCustomers;
    var ALL_CUSTOMERS = { id: 0, name_ar: 'جميع العملاء', code: '', label: 'جميع العملاء' };
    var hidden = root.querySelector('[data-cust-id]');
    var input = root.querySelector('[data-cust-search]');
    var list = root.querySelector('[data-cust-list]');
    if (!hidden || !input) return;

    var items = customers.map(function (c) {
      return {
        id: parseInt(c.id, 10) || 0,
        name_ar: String(c.name_ar || ''),
        code: String(c.code || ''),
        label: String(c.name_ar || ''),
      };
    });
    root.__hxPickItems = items.map(function (c) {
      return { id: c.id, code: c.code, label: c.name_ar };
    });
    root.setAttribute('data-hx-ent-bound', '1');

    function findById(id) {
      var n = parseInt(id, 10);
      if (allowAll && n === 0) return ALL_CUSTOMERS;
      if (!isFinite(n) || n < 1) return null;
      for (var i = 0; i < items.length; i++) {
        if (items[i].id === n) return items[i];
      }
      return null;
    }

    function labelOf(cust) {
      if (!cust) return '';
      if (allowAll && Number(cust.id) === 0) return 'جميع العملاء';
      var name = String(cust.name_ar || cust.label || '').trim();
      var code = String(cust.code || '').trim();
      if (name && code) return code + ' — ' + name;
      return name || code;
    }

    function setSelection(cust, silent) {
      if (cust) {
        hidden.value = String(cust.id);
        input.value = labelOf(cust);
      } else {
        hidden.value = allowAll ? '0' : '';
        input.value = allowAll ? 'جميع العملاء' : '';
      }
      if (list) list.hidden = true;
      root.classList.remove('is-open');
      try {
        hidden.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (evErr) {}
      if (!silent) {
        if (typeof opts.onSelect === 'function') opts.onSelect(cust || null);
        if (typeof opts.onChange === 'function') opts.onChange(cust ? cust.id : 0, cust || null);
      }
    }

    function openModal() {
      if (list) list.hidden = true;
      var selected = [];
      var hv = String(hidden.value || '');
      if (hv !== '' && !(allowAll && hv === '0')) selected = [hv];

      var modalItems = items.map(function (c) {
        return { id: c.id, code: c.code, label: c.name_ar };
      });

      function applyIds(ids, chosen) {
        if (!ids || !ids.length) {
          setSelection(allowAll ? ALL_CUSTOMERS : null);
          return;
        }
        var one = (chosen && chosen[0]) || null;
        var cust = one
          ? { id: one.id, name_ar: one.label || one.name || '', code: one.code || '' }
          : findById(ids[0]);
        setSelection(cust || findById(ids[0]));
      }

      if (window.ReportEntityModal && typeof window.ReportEntityModal.open === 'function') {
        window.ReportEntityModal.open({
          title: 'اختيار العملاء',
          kicker: 'العملاء',
          items: modalItems,
          selectedIds: selected,
          single: true,
          allowEmptyAsAll: true,
          applyAllLabel: allowAll ? 'اعتماد «جميع العملاء»' : 'اعتماد الكل (بدون تحديد)',
          hint: '✓ اختر عميلاً ثم إضافة · نقر مزدوج للتأكيد · Esc للإغلاق',
          onApply: applyIds,
        });
        return;
      }
    }

    input.setAttribute('readonly', 'readonly');
    input.style.cursor = 'pointer';

    input.addEventListener('focus', function (e) {
      e.preventDefault();
      openModal();
      try {
        input.blur();
      } catch (eB) {}
    });
    input.addEventListener('click', function (e) {
      e.preventDefault();
      openModal();
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        openModal();
      }
    });

    var toggleBtn = root.querySelector('[data-cust-toggle]');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', function (e) {
        e.preventDefault();
        openModal();
      });
    }

    var initial = findById(opts.initialId != null ? opts.initialId : hidden.value);
    if (initial) setSelection(initial, true);
    else if (allowAll && (hidden.value === '' || hidden.value === '0')) setSelection(ALL_CUSTOMERS, true);
  }

  window.ReportCustomerPicker = { init: initCustomerPicker };
})();
