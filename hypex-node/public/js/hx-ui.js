/**
 * Hypex UI — نوافذ تنبيه/تأكيد وسط الصفحة + توست
 * window.HypexUI.alert / .confirm / .toast
 */
(function () {
  'use strict';

  var root = null;
  var queue = Promise.resolve();
  var toastHost = null;
  var GUARD_MS = 350;

  function ensureRoot() {
    if (root && document.body.contains(root)) return root;
    root = document.createElement('div');
    root.id = 'hx-ui-root';
    root.className = 'hx-ui';
    root.hidden = true;
    root.setAttribute('role', 'presentation');
    root.innerHTML =
      '<div class="hx-ui__backdrop" tabindex="-1" aria-hidden="true"></div>' +
      '<div class="hx-ui__panel" role="dialog" aria-modal="true" aria-labelledby="hx-ui-title">' +
      '<p class="hx-ui__kicker" id="hx-ui-kicker">تنبيه النظام</p>' +
      '<h2 class="hx-ui__title" id="hx-ui-title"></h2>' +
      '<p class="hx-ui__msg" id="hx-ui-msg"></p>' +
      '<div class="hx-ui__field" id="hx-ui-field" hidden>' +
      '<label class="hx-ui__field-label" id="hx-ui-field-label" for="hx-ui-input"></label>' +
      '<input class="hx-ui__input" id="hx-ui-input" type="text" dir="ltr" autocomplete="email">' +
      '</div>' +
      '<div class="hx-ui__actions" id="hx-ui-actions"></div>' +
      '</div>';
    document.body.appendChild(root);
    return root;
  }

  var toastHostCenter = null;

  function ensureToastHost(center) {
    if (center) {
      if (toastHostCenter && document.body.contains(toastHostCenter)) return toastHostCenter;
      toastHostCenter = document.createElement('div');
      toastHostCenter.className = 'hx-ui-toast-host is-center';
      toastHostCenter.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastHostCenter);
      return toastHostCenter;
    }
    if (toastHost && document.body.contains(toastHost)) return toastHost;
    toastHost = document.createElement('div');
    toastHost.className = 'hx-ui-toast-host';
    toastHost.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastHost);
    return toastHost;
  }

  function closeDialog() {
    if (!root) return;
    root.hidden = true;
    root.classList.remove('hx-ui--warn', 'hx-ui--error', 'hx-ui--ok', 'hx-ui--info', 'hx-ui--open');
  }

  /**
   * @param {object} opts
   * @returns {Promise<*>}
   */
  function showDialog(opts) {
    opts = opts || {};
    var message = String(opts.message == null ? '' : opts.message);
    var title = String(opts.title || '');
    var kind = String(opts.kind || 'info');
    var buttons =
      Array.isArray(opts.buttons) && opts.buttons.length
        ? opts.buttons
        : [{ label: 'حسناً', value: true, primary: true }];
    var closeOnBackdrop =
      typeof opts.closeOnBackdrop === 'boolean'
        ? opts.closeOnBackdrop
        : kind !== 'warn' && kind !== 'error' && kind !== 'danger';

    return new Promise(function (resolve) {
      queue = queue.then(function () {
        return new Promise(function (done) {
          var el = ensureRoot();
          var openedAt = Date.now();
          var finished = false;
          var panel = el.querySelector('.hx-ui__panel');
          var backdrop = el.querySelector('.hx-ui__backdrop');
          var actions = el.querySelector('#hx-ui-actions');
          var fieldWrap = el.querySelector('#hx-ui-field');
          var fieldLabel = el.querySelector('#hx-ui-field-label');
          var fieldInput = el.querySelector('#hx-ui-input');
          var isPrompt = !!opts.prompt;

          el.hidden = false;
          el.classList.remove('hx-ui--warn', 'hx-ui--error', 'hx-ui--ok', 'hx-ui--info');
          el.classList.add('hx-ui--' + (kind === 'danger' ? 'error' : kind), 'hx-ui--open');

          var kickers = {
            info: 'تنبيه النظام',
            warn: 'تأكيد العملية',
            error: 'خطأ',
            ok: 'نجاح',
          };
          el.querySelector('#hx-ui-kicker').textContent = kickers[kind] || kickers.info;
          el.querySelector('#hx-ui-title').textContent =
            title || (isPrompt ? 'إدخال' : kind === 'warn' ? 'هل أنت متأكد؟' : 'رسالة');
          el.querySelector('#hx-ui-msg').textContent = message;
          el.querySelector('#hx-ui-msg').hidden = !message;

          if (fieldWrap && fieldInput) {
            if (isPrompt) {
              fieldWrap.hidden = false;
              if (fieldLabel) {
                fieldLabel.textContent = opts.inputLabel || 'البريد الإلكتروني';
              }
              fieldInput.type = opts.inputType || 'email';
              fieldInput.placeholder = opts.placeholder || 'name@example.com';
              fieldInput.value = opts.defaultValue != null ? String(opts.defaultValue) : '';
              fieldInput.dir = opts.dir || 'ltr';
            } else {
              fieldWrap.hidden = true;
              fieldInput.value = '';
            }
          }

          actions.innerHTML = '';

          function cleanup() {
            document.removeEventListener('keydown', onKey, true);
            if (backdrop) backdrop.onclick = null;
            if (el) el.onclick = null;
            if (actions) actions.onclick = null;
          }

          function finish(val) {
            if (finished) return;
            finished = true;
            cleanup();
            closeDialog();
            resolve(val);
            done();
          }

          function cancelValue() {
            if (isPrompt) return null;
            var cancel = buttons.find(function (x) {
              return x.value === false;
            });
            return cancel ? false : buttons[0] ? buttons[0].value : false;
          }

          function okValue() {
            if (isPrompt && fieldInput) return String(fieldInput.value || '');
            return true;
          }

          buttons.forEach(function (b, i) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
              'hx-ui__btn' +
              (b.primary ? ' hx-ui__btn--primary' : '') +
              (b.danger ? ' hx-ui__btn--danger' : '');
            btn.textContent = b.label || 'حسناً';
            btn.setAttribute('data-hx-ui-idx', String(i));
            btn.addEventListener('click', function (e) {
              e.preventDefault();
              e.stopPropagation();
              if (b.value === false || b.cancel) finish(cancelValue());
              else finish(isPrompt ? okValue() : b.value);
            });
            actions.appendChild(btn);
          });

          actions.onclick = function (e) {
            var t = e.target && e.target.closest ? e.target.closest('.hx-ui__btn') : null;
            if (!t || !actions.contains(t) || finished) return;
            var i = Number(t.getAttribute('data-hx-ui-idx'));
            if (!Number.isFinite(i) || !buttons[i]) return;
            e.preventDefault();
            e.stopPropagation();
            var b = buttons[i];
            if (b.value === false || b.cancel) finish(cancelValue());
            else finish(isPrompt ? okValue() : b.value);
          };

          function onKey(e) {
            if (finished) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              finish(cancelValue());
              return;
            }
            if (e.key === 'Enter') {
              if (isPrompt && fieldInput && e.target === fieldInput) {
                e.preventDefault();
                e.stopPropagation();
                finish(okValue());
                return;
              }
              var tgt = e.target;
              if (tgt && tgt.classList && tgt.classList.contains('hx-ui__btn')) {
                e.preventDefault();
                e.stopPropagation();
                var idx = Number(tgt.getAttribute('data-hx-ui-idx'));
                if (Number.isFinite(idx) && buttons[idx]) {
                  var bb = buttons[idx];
                  if (bb.value === false || bb.cancel) finish(cancelValue());
                  else finish(isPrompt ? okValue() : bb.value);
                }
              }
            }
          }
          document.addEventListener('keydown', onKey, true);

          function tryBackdropClose(e) {
            if (!closeOnBackdrop || finished) return;
            if (Date.now() - openedAt < GUARD_MS) return;
            var t = e && e.target;
            if (panel && (t === panel || panel.contains(t))) return;
            if (t !== backdrop && t !== el) return;
            finish(cancelValue());
          }

          if (backdrop) backdrop.onclick = tryBackdropClose;
          el.onclick = function (e) {
            if (e.target === el || e.target === backdrop) tryBackdropClose(e);
          };

          setTimeout(function () {
            if (finished) return;
            if (isPrompt && fieldInput) {
              try {
                fieldInput.focus({ preventScroll: true });
                fieldInput.select();
              } catch (err) {
                try {
                  fieldInput.focus();
                } catch (e2) {
                  /* ignore */
                }
              }
              return;
            }
            var cancelBtn = actions.querySelector('.hx-ui__btn:not(.hx-ui__btn--primary)');
            var focusBtn =
              kind === 'warn' || kind === 'error'
                ? cancelBtn || actions.querySelector('.hx-ui__btn')
                : actions.querySelector('.hx-ui__btn--primary') || actions.querySelector('.hx-ui__btn');
            if (focusBtn) {
              try {
                focusBtn.focus({ preventScroll: true });
              } catch (err) {
                focusBtn.focus();
              }
            }
          }, 40);
        });
      });
    });
  }

  function alert(message, kind) {
    if (window.AppDialog && typeof window.AppDialog.alert === 'function') {
      var type =
        kind === 'error'
          ? 'error'
          : kind === 'ok' || kind === 'success'
            ? 'success'
            : kind === 'warn' || kind === 'warning'
              ? 'warning'
              : 'info';
      var title =
        type === 'error' ? 'تعذّر الإكمال' : type === 'success' ? 'تم' : type === 'warning' ? 'تحذير' : 'تنبيه';
      return window.AppDialog.alert(String(message || ''), {
        type: type,
        title: title,
        theme: 'oracle',
      });
    }
    return showDialog({
      message: message,
      kind: kind || 'info',
      title: kind === 'error' ? 'تعذّر الإكمال' : kind === 'ok' ? 'تم' : 'تنبيه',
      closeOnBackdrop: true,
      buttons: [{ label: 'حسناً', value: true, primary: true }],
    });
  }

  function confirm(message, opts) {
    opts = opts || {};
    if (window.AppDialog && typeof window.AppDialog.confirm === 'function') {
      return window.AppDialog.confirm(String(message || ''), {
        title: opts.title || 'تأكيد',
        okText: opts.okLabel || 'موافق',
        cancelText: opts.cancelLabel || 'إلغاء',
        danger: !!opts.danger,
        type: opts.kind === 'error' ? 'error' : opts.kind === 'warning' || opts.kind === 'warn' ? 'warning' : 'confirm',
        theme: 'oracle',
      });
    }
    return showDialog({
      message: message,
      kind: opts.kind || 'warn',
      title: opts.title || 'تأكيد',
      closeOnBackdrop: false,
      buttons: [
        { label: opts.cancelLabel || 'إلغاء', value: false },
        {
          label: opts.okLabel || 'موافق',
          value: true,
          primary: true,
          danger: !!opts.danger,
        },
      ],
    });
  }

  /**
   * @param {string} message
   * @param {{ title?: string, defaultValue?: string, placeholder?: string, inputLabel?: string, okLabel?: string, cancelLabel?: string }} [opts]
   * @returns {Promise<string|null>} النص أو null عند الإلغاء
   */
  function prompt(message, opts) {
    opts = opts || {};
    return showDialog({
      message: message || '',
      kind: 'info',
      title: opts.title || 'إدخال',
      prompt: true,
      defaultValue: opts.defaultValue || '',
      placeholder: opts.placeholder || '',
      inputLabel: opts.inputLabel || '',
      inputType: opts.inputType || 'email',
      dir: opts.dir || 'ltr',
      closeOnBackdrop: false,
      buttons: [
        { label: opts.cancelLabel || 'إلغاء', value: false, cancel: true },
        { label: opts.okLabel || 'إرسال', value: true, primary: true },
      ],
    });
  }

  function clearToastTimer(el) {
    if (!el || !el._hxToastTimer) return;
    clearTimeout(el._hxToastTimer);
    el._hxToastTimer = null;
  }

  function scheduleToastRemove(el, duration) {
    clearToastTimer(el);
    el._hxToastTimer = setTimeout(function () {
      el.style.opacity = '0';
      el.style.transition = 'opacity .18s ease';
      setTimeout(function () {
        if (el && el.parentNode) el.remove();
      }, 200);
    }, duration);
  }

  function toast(message, kind, ms, opts) {
    if (ms && typeof ms === 'object') {
      opts = ms;
      ms = opts.ms;
    }
    opts = opts || {};
    /* افتراضي: وسط الشاشة بشكل موحّد؛ يمكن تعطيله بـ center:false */
    var center =
      opts.center === false || opts.position === 'bottom'
        ? false
        : opts.center === true || opts.position === 'center' || opts.center == null;
    var host = ensureToastHost(center);
    var text = String(message || '');
    var duration =
      ms != null
        ? ms
        : kind === 'ok'
          ? 1000
          : kind === 'error'
            ? 4200
            : 2800;

    /* منع تكديس نفس الرسالة (مثل سهم لأسفل المتكرر على سطر بلا مادة) */
    var existing = null;
    var kids = host.querySelectorAll('.hx-ui-toast');
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].textContent === text) {
        existing = kids[i];
        break;
      }
    }
    if (existing) {
      existing.className =
        'hx-ui-toast' +
        (kind ? ' is-' + kind : '') +
        (center ? ' is-center' : '');
      existing.style.opacity = '1';
      existing.style.transition = '';
      scheduleToastRemove(existing, duration);
      return;
    }

    /* وسط الشاشة: توست واحد فقط */
    if (center) {
      while (host.firstChild) {
        clearToastTimer(host.firstChild);
        host.removeChild(host.firstChild);
      }
    } else {
      /* حد أقصى 3 توستات جانبية */
      while (host.children.length >= 3) {
        clearToastTimer(host.firstChild);
        host.removeChild(host.firstChild);
      }
    }

    var el = document.createElement('div');
    el.className =
      'hx-ui-toast' +
      (kind ? ' is-' + kind : '') +
      (center ? ' is-center' : '');
    el.textContent = text;
    host.appendChild(el);
    scheduleToastRemove(el, duration);
  }

  function extractConfirmMsg(attr) {
    if (!attr) return null;
    var m = String(attr).match(/confirm\s*\(\s*(['"])([\s\S]*?)\1\s*\)/);
    if (!m) return null;
    return m[2].replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\"/g, '"');
  }

  function stripConfirmFromAttr(attr) {
    return String(attr || '')
      .replace(/return\s+confirm\s*\([^)]*\)\s*;?/g, 'return true;')
      .replace(/confirm\s*\([^)]*\)/g, 'true');
  }

  function installLegacyHooks() {
    document.addEventListener(
      'submit',
      function (e) {
        var form = e.target;
        if (!form || form.tagName !== 'FORM') return;
        if (form.getAttribute('data-hx-ui-pass') === '1') {
          form.removeAttribute('data-hx-ui-pass');
          return;
        }
        var onsubmit = form.getAttribute('onsubmit') || '';
        if (onsubmit.indexOf('confirm') === -1) return;
        var msg = extractConfirmMsg(onsubmit);
        if (msg == null) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        confirm(msg).then(function (ok) {
          if (!ok) return;
          form.setAttribute('data-hx-ui-pass', '1');
          var prev = form.getAttribute('onsubmit');
          form.setAttribute('onsubmit', stripConfirmFromAttr(prev));
          try {
            if (typeof form.requestSubmit === 'function') form.requestSubmit();
            else form.submit();
          } finally {
            if (prev != null) form.setAttribute('onsubmit', prev);
          }
        });
      },
      true
    );

    document.addEventListener(
      'click',
      function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[onclick]') : null;
        if (!el) return;
        if (el.getAttribute('data-hx-ui-pass') === '1') {
          el.removeAttribute('data-hx-ui-pass');
          return;
        }
        var oc = el.getAttribute('onclick') || '';
        if (oc.indexOf('confirm') === -1) return;
        var msg = extractConfirmMsg(oc);
        if (msg == null) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        confirm(msg).then(function (ok) {
          if (!ok) return;
          el.setAttribute('data-hx-ui-pass', '1');
          var prev = el.getAttribute('onclick');
          el.setAttribute('onclick', stripConfirmFromAttr(prev));
          try {
            el.click();
          } finally {
            if (prev != null) el.setAttribute('onclick', prev);
          }
        });
      },
      true
    );

    window.alert = function (message) {
      alert(message, 'info');
    };
  }

  window.HypexUI = {
    alert: alert,
    confirm: confirm,
    prompt: prompt,
    toast: toast,
    dialog: showDialog,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installLegacyHooks);
  } else {
    installLegacyHooks();
  }
})();
