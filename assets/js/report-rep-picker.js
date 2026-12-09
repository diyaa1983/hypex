(function () {
  'use strict';

  /**
   * اختيار المندوب عبر نافذة hx-lk (مثل قائمة المواد).
   * @param {HTMLElement} root
   * @param {Array<{id:number,name_ar:string,code:string}>} reps
   * @param {{ initialId?: number, onChange?: function }} opts
   */
  function initRepPicker(root, reps, opts) {
    if (!root || !Array.isArray(reps)) return;

    opts = opts || {};
    var hidden = root.querySelector('[data-rep-id]');
    var input = root.querySelector('[data-rep-search]');
    var list = root.querySelector('[data-rep-list]');
    if (!hidden || !input) return;

    var items = reps.map(function (r) {
      return {
        id: parseInt(r.id, 10) || 0,
        name_ar: String(r.name_ar || ''),
        code: String(r.code || ''),
        label: String(r.name_ar || ''),
      };
    });
    root.__hxPickItems = items.map(function (r) {
      return { id: r.id, code: r.code, label: r.name_ar };
    });
    root.setAttribute('data-hx-ent-bound', '1');

    function findById(id) {
      var n = parseInt(id, 10) || 0;
      if (n < 1) return null;
      for (var i = 0; i < items.length; i++) {
        if (items[i].id === n) return items[i];
      }
      return null;
    }

    function labelOf(rep) {
      if (!rep) return '';
      var name = String(rep.name_ar || '').trim();
      var code = String(rep.code || '').trim();
      if (name && code) return name + ' (' + code + ')';
      return name || code;
    }

    function setSelection(rep, optsSilent) {
      if (rep) {
        hidden.value = String(rep.id);
        input.value = labelOf(rep);
      } else {
        hidden.value = '';
        input.value = '';
      }
      if (list) list.hidden = true;
      root.classList.remove('is-open');
      if (!optsSilent && typeof opts.onChange === 'function') {
        opts.onChange(rep ? rep.id : 0, rep || null);
      }
    }

    function openModal() {
      if (list) list.hidden = true;
      root.classList.remove('is-open');
      var selected = hidden.value ? [String(hidden.value)] : [];
      var modalItems = items.map(function (r) {
        return { id: r.id, code: r.code, label: r.name_ar };
      });

      function applyIds(ids, chosen) {
        if (!ids || !ids.length) {
          setSelection(null);
          return;
        }
        var rep = (chosen && chosen[0]) || findById(ids[0]);
        if (rep && !rep.name_ar && rep.label) rep = { id: rep.id, name_ar: rep.label, code: rep.code || '' };
        if (!rep) rep = findById(ids[0]);
        setSelection(rep || { id: parseInt(ids[0], 10), name_ar: String(ids[0]), code: '' });
      }

      if (window.ReportEntityModal && typeof window.ReportEntityModal.open === 'function') {
        window.ReportEntityModal.open({
          title: 'اختيار المندوبين',
          kicker: 'المندوبون',
          items: modalItems,
          selectedIds: selected,
          single: true,
          allowEmptyAsAll: true,
          applyAllLabel: 'اعتماد الكل (بدون تحديد)',
          hint: '✓ اختر مندوباً ثم إضافة · نقر مزدوج للتأكيد · Esc للإغلاق',
          onApply: applyIds,
        });
        return;
      }

      // احتياط: إن لم تُحمَّل النافذة
      input.readOnly = false;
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

    var initial = findById(opts.initialId || hidden.value);
    if (initial) setSelection(initial, true);
  }

  window.ReportRepPicker = { init: initRepPicker };
})();
