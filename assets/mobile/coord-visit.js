(function () {
  var root = document.getElementById('coord-visit-root');
  if (!root) return;

  var csrf = root.getAttribute('data-csrf') || '';
  var checkinUrl = root.getAttribute('data-checkin') || '';
  var checkoutUrl = root.getAttribute('data-checkout') || '';
  var pingUrl = root.getAttribute('data-ping') || '';
  var canAct = root.getAttribute('data-can-act') === '1';
  var trackEl = document.getElementById('coord-track-status');
  var busy = false;

  function deviceId() {
    var key = 'hypex_visit_device_id';
    var id = '';
    try { id = localStorage.getItem(key) || ''; } catch (e) { id = ''; }
    if (!id) {
      id = 'pwa' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      try { localStorage.setItem(key, id); } catch (e2) { /* ignore */ }
    }
    return id.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 64);
  }

  function setTrack(text) {
    if (trackEl) trackEl.textContent = text;
  }

  var gpsWait = null;
  function readGps() {
    if (gpsWait) return gpsWait;
    gpsWait = readGpsFresh().then(function (gps) {
      gpsWait = null;
      return gps;
    }, function (err) {
      gpsWait = null;
      throw err;
    });
    return gpsWait;
  }
  function readGpsFresh() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) {
        reject(new Error('هذا الجهاز لا يدعم الموقع.'));
        return;
      }
      function ok(pos) {
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        });
      }
      navigator.geolocation.getCurrentPosition(
        ok,
        function () {
          navigator.geolocation.getCurrentPosition(
            ok,
            function () {
              reject(new Error('تعذّر قراءة الموقع. اسمح للموقع من إعدادات المتصفح.'));
            },
            { enableHighAccuracy: false, timeout: 15000, maximumAge: 15000 }
          );
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 }
      );
    });
  }

  function ping(gps) {
    if (!pingUrl || !gps) return;
    var fd = new FormData();
    fd.append('_csrf', csrf);
    fd.append('latitude', String(gps.latitude));
    fd.append('longitude', String(gps.longitude));
    if (gps.accuracy != null) fd.append('gps_accuracy', String(gps.accuracy));
    fd.append('gps_source', 'mobile');
    fd.append('device_id', deviceId());
    fd.append('device_label', 'هاتف زيارة');
    fetch(pingUrl, {
      method: 'POST',
      body: fd,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-CSRF-Token': csrf, 'X-Device-Id': deviceId() }
    }).then(function (res) { return res.json().catch(function () { return {}; }); })
      .then(function (data) {
        if (data && data.ok) {
          var now = new Date();
          var hh = String(now.getHours()).padStart(2, '0');
          var mm = String(now.getMinutes()).padStart(2, '0');
          setTrack('التتبع يعمل — آخر إرسال ' + hh + ':' + mm);
        } else if (data && data.disabled) {
          setTrack('التتبع متوقف من إعدادات النظام. وقت الزيارة ما زال يُحفظ.');
        } else {
          setTrack('تعذّر إرسال الموقع للتتبع. الزيارة يمكن تسجيلها.');
        }
      })
      .catch(function () {
        setTrack('تعذّر إرسال الموقع للتتبع.');
      });
  }

  function trackOnce() {
    readGps().then(ping).catch(function (err) {
      setTrack(err.message || 'بانتظار إذن الموقع.');
    });
  }

  function showMsg(card, text, ok) {
    var el = card.querySelector('.m-coord-msg');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.className = 'm-coord-msg ' + (ok ? 'is-ok' : 'is-err');
  }

  function postVisit(url, payload) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrf
      },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false, message: 'استجابة غير مفهومة.' }; });
    });
  }

  function askManual(message) {
    return window.confirm((message || 'تعذّر التسجيل بالموقع.') + '\n\nهل تريد التسجيل يدوياً مع حفظ موقعك الحالي؟');
  }

  function reasonIds(data) {
    var reasons = Array.isArray(data && data.no_order_reasons) ? data.no_order_reasons : [];
    if (!reasons.length) return [];
    var lines = reasons.map(function (r, i) {
      return (i + 1) + ') ' + (r.name_ar || r.name || r.id);
    }).join('\n');
    var picked = window.prompt('لم تُسجّل طلبية. أدخل رقم سبب عدم الطلب:\n' + lines, '1');
    var idx = parseInt(picked || '', 10) - 1;
    if (!reasons[idx]) return [];
    return [Number(reasons[idx].id || 0)].filter(function (id) { return id > 0; });
  }

  function run(card, act, method, extra) {
    if (busy) return;
    busy = true;
    showMsg(card, 'جاري قراءة الموقع…', true);
    readGps().then(function (gps) {
      ping(gps);
      var payload = {
        customer_id: Number(card.getAttribute('data-customer-id') || 0),
        method: method,
        latitude: gps.latitude,
        longitude: gps.longitude,
        accuracy: gps.accuracy
      };
      if (extra && extra.no_order_reason_ids) {
        payload.no_order_reason_ids = extra.no_order_reason_ids;
      }
      return postVisit(act === 'in' ? checkinUrl : checkoutUrl, payload).then(function (data) {
        if (data && data.ok) {
          showMsg(card, data.message || 'تم.', true);
          window.setTimeout(function () { window.location.reload(); }, 700);
          return;
        }
        if (data && data.requires_no_order_reason) {
          var ids = reasonIds(data);
          busy = false;
          if (!ids.length) {
            showMsg(card, data.message || 'اختر سبب عدم الطلب.', false);
            return;
          }
          run(card, act, method, { no_order_reason_ids: ids });
          return;
        }
        if (data && data.suggest_manual && method !== 'MANUAL' && askManual(data.message)) {
          busy = false;
          run(card, act, 'MANUAL');
          return;
        }
        showMsg(card, (data && data.message) || 'تعذّر التسجيل.', false);
      });
    }).catch(function (err) {
      showMsg(card, err.message || 'تعذّر قراءة الموقع.', false);
    }).then(function () {
      busy = false;
    });
  }

  if (canAct) {
    root.addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-act]');
      if (!btn || !root.contains(btn)) return;
      var card = btn.closest('.m-coord-card');
      if (!card) return;
      run(card, btn.getAttribute('data-act'), 'GPS');
    });
  }

  trackOnce();
  window.setInterval(trackOnce, 60000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) trackOnce();
  });
})();
