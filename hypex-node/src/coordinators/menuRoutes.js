'use strict';

const express = require('express');
const auth = require('../auth');
const masters = require('./mastersService');
const ui = require('../lib/salesUi');
const { coordinatorsCatalog } = require('./catalog');
const { esc, todayIso, parseDateToIso, isoToDmy } = require('../lib/html');

const router = express.Router();
const HUB = '/coordinators';
const KICKER = 'المنسقين';
const DAY_LABELS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function can(user, code) {
  return auth.userCan(user, code) || user.is_admin;
}

function forbid(res) {
  res.status(403).send('<div class="si-stage"><p class="muted">لا توجد صلاحية.</p></div>');
}

function guard(code) {
  return (req, res, next) => {
    if (!can(req.session.user, code)) return res.status(403).send('ممنوع');
    next();
  };
}

function parseIds(query, key) {
  const raw = query[key];
  if (raw == null || raw === '') return [];
  const arr = Array.isArray(raw) ? raw : String(raw).split(',');
  return [...new Set(arr.map((x) => Number(String(x).trim()) || 0).filter((n) => n > 0))];
}

router.use((req, res, next) => {
  const p = req.path || '';
  if (!(p.startsWith('/coordinators') || p.startsWith('/api/coordinators'))) return next('router');
  return auth.requireAuth(req, res, (err) => {
    if (err) return next(err);
    const u = req.session.user;
    if (u.is_admin) return next();
    const flat = coordinatorsCatalog.flatMap((g) => g.items);
    const any = flat.some((it) => can(u, it.r));
    if (!any) return res.status(403).send('ممنوع');
    next();
  });
});

router.get('/coordinators', async (req, res) => {
  try {
    await masters.ensureSchema();
    const adminService = require('../system/adminService');
    if (adminService.ensureCoordinatorScreens) await adminService.ensureCoordinatorScreens();
  } catch (e) {
    console.error('coordinators schema', e.message || e);
  }
  const user = req.session.user;
  const body = `
    <div class="si-stage">
      ${ui.hero({
        mark: 'Cd',
        kicker: KICKER,
        title: 'المنسقين',
        subtitle: 'زيارات العملاء بدون بيع أو طلبات شراء. تطبيق الهاتف يُبنى لاحقاً.',
        actions: [
          { label: 'قائمة المنسقين', href: '/coordinators/list', primary: true },
          { label: 'لوحة التحكم', href: '/app', ghost: true },
        ],
      })}
      ${ui.hubTiles(can, user, coordinatorsCatalog)}
    </div>`;
  res.send(ui.salesPage({ user, title: 'المنسقين', bodyHtml: body }));
});

router.get('/coordinators/list', guard('coordinators'), async (req, res) => {
  await masters.ensureSchema();
  const qv = String(req.query.q || '');
  const showAll = String(req.query.all || '') === '1';
  const flash = String(req.query.msg || '');
  const rows = await masters.listCoordinators({ q: qv, activeOnly: !showAll });
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td dir="ltr">${ui.esc(r.code || '')}</td>
      <td><a href="/coordinators/${r.id}">${ui.esc(r.name_ar || '')}</a></td>
      <td dir="ltr">${ui.esc(r.phone || '—')}</td>
      <td dir="ltr">${ui.esc(r.username || '—')}</td>
      <td class="si-num" dir="ltr">${Number(r.customer_count || 0)}</td>
      <td>${Number(r.is_active) === 1 ? ui.statusPill('ok', 'نشط') : ui.statusPill('wait', 'موقوف')}</td>
      <td><a class="si-btn" href="/coordinators/${r.id}">تعديل</a></td>
    </tr>`
      )
      .join('') || ui.emptyRow(7, 'لا منسقين');
  const body = `
    <div class="si-stage">
      ${ui.hero({
        mark: 'Cd',
        kicker: KICKER,
        title: 'المنسقين',
        subtitle: 'إضافة المنسق وربطه بحساب هاتف وعملاء الزيارة',
        actions: [
          { label: '＋ منسق جديد', href: '/coordinators/new', primary: true },
          { label: 'الجولات', href: '/coordinators/route' },
          { label: 'لوحة المنسقين', href: HUB },
        ],
      })}
      ${flash ? `<p class="si-pill si-pill--ok" style="display:inline-block">${ui.esc(flash)}</p>` : ''}
      <div class="si-rail">
        <form class="si-search" method="get" action="/coordinators/list" style="display:flex;flex-wrap:wrap;gap:.4rem;align-items:center">
          <input type="search" name="q" value="${ui.esc(qv)}" placeholder="بحث بالرمز / الاسم / الهاتف / المستخدم…">
          <label style="font-size:.8rem;font-weight:700;display:flex;align-items:center;gap:.3rem">
            <input type="checkbox" name="all" value="1" ${showAll ? 'checked' : ''}> عرض الموقوفين
          </label>
          <button class="si-btn si-btn--primary" type="submit">عرض</button>
        </form>
      </div>
      ${ui.tableSurface('المنسقين', `${rows.length} صف`, ['الرمز', 'الاسم', 'الهاتف', 'مستخدم الهاتف', 'عملاء', 'الحالة', ''], rowsHtml)}
    </div>`;
  res.send(ui.salesPage({ user: req.session.user, title: 'المنسقين', bodyHtml: body }));
});

async function coordinatorForm(req, res, id) {
  if (!can(req.session.user, 'coordinators')) return res.status(403).send('ممنوع');
  await masters.ensureSchema();
  const row = id ? await masters.getCoordinator(id) : null;
  if (id && !row) return res.status(404).send('غير موجود');
  const isNew = !row;
  const err = String(req.query.err || '');
  const customers = row?.customers || [];
  const selectedJson = JSON.stringify(customers.map((c) => ({
    id: Number(c.id),
    code: c.code || '',
    name: c.name_ar || '',
    phone: c.phone || '',
  }))).replace(/</g, '\\u003c');
  const hasLogin = !!(row && row.username);
  const body = `
    <div class="si-stage">
      ${ui.hero({
        mark: 'Cd',
        kicker: KICKER,
        title: isNew ? 'إضافة منسق' : 'تعديل منسق',
        subtitle: 'المنسق يزور العميل فقط — بدون بيع وبدون طلب شراء',
        actions: [{ label: 'رجوع للقائمة', href: '/coordinators/list' }],
      })}
      ${err ? `<p class="si-pill si-pill--lock" style="display:inline-block">${esc(err)}</p>` : ''}
      <section class="si-surface si-surface--master">
        <div class="si-surface-head"><h2>${isNew ? 'منسق جديد' : esc(row.name_ar || '')}</h2></div>
        <form method="post" action="${isNew ? '/coordinators/new' : '/coordinators/' + id}" class="si-master-form" id="coord-form">
          <input type="hidden" name="id" value="${row ? row.id : 0}">
          <div class="si-master-grid">
            <label class="si-mf"><span class="si-mf-label">اسم المنسق <em>*</em></span>
              <input class="si-field" name="name_ar" required value="${esc(row?.name_ar || '')}" autocomplete="off">
            </label>
            <label class="si-mf"><span class="si-mf-label">الرمز</span>
              <input class="si-field" name="code" value="${esc(row?.code || '')}" dir="ltr" placeholder="فارغ = تلقائي CRD-####">
            </label>
            <label class="si-mf"><span class="si-mf-label">الهاتف</span>
              <input class="si-field" name="phone" value="${esc(row?.phone || '')}" dir="ltr">
            </label>
            <label class="si-mf si-mf--full"><span class="si-mf-label">العنوان</span>
              <textarea class="si-field" name="address_ar" rows="2">${esc(row?.address_ar || '')}</textarea>
            </label>
            <label class="si-mf si-mf--full"><span class="si-mf-label">ملاحظات</span>
              <textarea class="si-field" name="notes" rows="2">${esc(row?.notes || '')}</textarea>
            </label>
          </div>

          <h3 style="margin:1rem 0 .4rem">حساب الهاتف</h3>
          <p class="muted" style="margin:0 0 .5rem">اسم مستخدم وكلمة سر خاصة بالمنسق. الدخول من تطبيق الهاتف. الشاشات تظهر في صلاحيات تطبيق الموبايل ويمكن منحها لمجموعة المنسقين أو المندوبين.</p>
          <label style="display:flex;gap:.4rem;align-items:center;font-weight:700;margin-bottom:.5rem">
            <input type="checkbox" name="make_login" value="1" id="coord-make-login" ${hasLogin || isNew ? 'checked' : ''}>
            إنشاء / تفعيل حساب الهاتف
          </label>
          <div class="si-master-grid" id="coord-login-box">
            <label class="si-mf"><span class="si-mf-label">اسم المستخدم</span>
              <input class="si-field" name="username" value="${esc(row?.username || '')}" dir="ltr" autocomplete="off">
            </label>
            <label class="si-mf"><span class="si-mf-label">البريد (اختياري)</span>
              <input class="si-field" name="email" value="${esc(row?.user_email || '')}" dir="ltr" autocomplete="off">
            </label>
            <label class="si-mf"><span class="si-mf-label">كلمة السر ${hasLogin ? '' : '<em>*</em>'}</span>
              <input class="si-field" type="password" name="password" dir="ltr" autocomplete="new-password" minlength="6">
              ${hasLogin ? '<span class="muted">اتركها فارغة للإبقاء على الحالية</span>' : ''}
            </label>
            <label class="si-mf"><span class="si-mf-label">تأكيد كلمة السر</span>
              <input class="si-field" type="password" name="password_confirm" dir="ltr" autocomplete="new-password">
            </label>
          </div>

          <h3 style="margin:1rem 0 .4rem">عملاء الزيارة</h3>
          <p class="muted" style="margin:0 0 .5rem">اربط العملاء الذين يزورهم هذا المنسق. الجولة تُبنى من هؤلاء فقط. ابحث برمز العميل أو اسمه أو هاتفه.</p>
          <style>
            .coord-pick{border:1px solid #d5deea;border-radius:10px;overflow:hidden;margin:.35rem 0 .8rem;background:#fff}
            .coord-pick-head{display:flex;justify-content:space-between;align-items:center;gap:.6rem;background:#1e3a5f;color:#fff;padding:.5rem .75rem;font-weight:700}
            .coord-pick-head span{font-weight:600;opacity:.9;font-size:.82rem}
            .coord-pick-tools{display:flex;gap:.4rem;flex-wrap:wrap;padding:.65rem .75rem;background:#f4f7fb;border-bottom:1px solid #e2e8f0}
            .coord-pick-tools .si-field{flex:1;min-width:14rem}
            .coord-pick-scroll{max-height:280px;overflow:auto}
            .coord-pick table{width:100%;border-collapse:collapse}
            .coord-pick th,.coord-pick td{padding:.42rem .65rem;border-bottom:1px solid #e8eef5;text-align:right;vertical-align:middle}
            .coord-pick th{background:#e8eef5;color:#1e3a5f;font-size:.8rem;position:sticky;top:0}
            .coord-pick tr.is-linked td{color:#64748b;background:#f8fafc}
            .coord-pick .muted-cell{color:#64748b}
            .coord-linked-filter{margin:.2rem 0 .45rem}
          </style>
          <div class="coord-pick">
            <div class="coord-pick-head"><strong>بحث العملاء</strong><span>اكتب حرفين على الأقل</span></div>
            <div class="coord-pick-tools">
              <input class="si-field" id="coord-cust-q" placeholder="رمز العميل أو الاسم أو الهاتف…" autocomplete="off">
              <button type="button" class="si-btn si-btn--primary" id="coord-cust-search">بحث</button>
            </div>
            <div class="coord-pick-scroll" id="coord-cust-results"><p class="muted" style="margin:.7rem">اكتب رمز العميل أو جزءاً من الاسم ثم اضغط بحث.</p></div>
          </div>
          <div class="coord-pick">
            <div class="coord-pick-head"><strong>العملاء المربوطون</strong><span id="coord-cust-count">0</span></div>
            <div class="coord-pick-tools">
              <input class="si-field coord-linked-filter" id="coord-cust-filter" placeholder="تصفية المربوطين…" autocomplete="off">
            </div>
            <div class="coord-pick-scroll" id="coord-cust-selected"></div>
          </div>
          <div id="coord-cust-hiddens"></div>

          <div class="si-form-actions" style="margin-top:1rem">
            <button class="si-btn si-btn--primary" type="submit">حفظ</button>
            <a class="si-btn" href="/coordinators/list">إلغاء</a>
            ${
              !isNew
                ? `<button class="si-btn" formaction="/coordinators/${id}/toggle" formmethod="post">${
                    Number(row.is_active) === 1 ? 'إيقاف' : 'تفعيل'
                  }</button>`
                : ''
            }
          </div>
        </form>
      </section>
    </div>
    <script>
    (function(){
      var selected = ${selectedJson};
      var box = document.getElementById('coord-cust-selected');
      var hid = document.getElementById('coord-cust-hiddens');
      var results = document.getElementById('coord-cust-results');
      var countEl = document.getElementById('coord-cust-count');
      var filterEl = document.getElementById('coord-cust-filter');
      var lastRows = [];
      function escHtml(s){ return String(s||'').replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); }); }
      function isLinked(id){ return selected.some(function(x){ return Number(x.id)===Number(id); }); }
      function renderResults(rows){
        lastRows = rows || [];
        if(!lastRows.length){ results.innerHTML = '<p class="muted" style="margin:.7rem">لا نتائج مطابقة.</p>'; return; }
        results.innerHTML = '<table><thead><tr><th>الرمز</th><th>العميل</th><th>الهاتف</th><th></th></tr></thead><tbody>' +
          lastRows.map(function(c){
            var linked = isLinked(c.id);
            return '<tr class="'+(linked?'is-linked':'')+'"><td dir="ltr">'+escHtml(c.code||'')+'</td><td>'+escHtml(c.name_ar||'')+'</td><td dir="ltr" class="muted-cell">'+escHtml(c.phone||'—')+'</td><td>' +
              (linked ? 'مربوط' : '<button type="button" class="si-btn si-btn--primary" data-add="'+c.id+'" data-code="'+escHtml(c.code||'')+'" data-name="'+escHtml(c.name_ar||'')+'" data-phone="'+escHtml(c.phone||'')+'">إضافة</button>') +
              '</td></tr>';
          }).join('') + '</tbody></table>';
      }
      function render(){
        hid.innerHTML = selected.map(function(c){ return '<input type="hidden" name="customer_ids" value="'+c.id+'">'; }).join('');
        countEl.textContent = selected.length + ' عميل';
        var q = String(filterEl.value || '').trim().toLowerCase();
        var rows = selected.filter(function(c){
          if(!q) return true;
          return String(c.code||'').toLowerCase().indexOf(q) >= 0 || String(c.name||'').toLowerCase().indexOf(q) >= 0 || String(c.phone||'').toLowerCase().indexOf(q) >= 0;
        });
        if(!selected.length){ box.innerHTML = '<p class="muted" style="margin:.7rem">لا عملاء مربوطين بعد.</p>'; return; }
        if(!rows.length){ box.innerHTML = '<p class="muted" style="margin:.7rem">لا عميل مطابق للتصفية.</p>'; return; }
        box.innerHTML = '<table><thead><tr><th>الرمز</th><th>العميل</th><th>الهاتف</th><th></th></tr></thead><tbody>' +
          rows.map(function(c){
            return '<tr><td dir="ltr">'+escHtml(c.code)+'</td><td>'+escHtml(c.name)+'</td><td dir="ltr" class="muted-cell">'+escHtml(c.phone||'—')+'</td><td><button type="button" class="si-btn" data-del="'+c.id+'">إزالة</button></td></tr>';
          }).join('') + '</tbody></table>';
      }
      function doSearch(){
        var q = String(document.getElementById('coord-cust-q').value || '').trim();
        if(q.length < 2){ results.innerHTML = '<p class="muted" style="margin:.7rem">اكتب حرفين على الأقل من الرمز أو الاسم أو الهاتف.</p>'; return; }
        results.innerHTML = '<p class="muted" style="margin:.7rem">جاري البحث…</p>';
        fetch('/api/coordinators/customer-search?q=' + encodeURIComponent(q), { credentials:'same-origin' })
          .then(function(r){ return r.json(); })
          .then(function(data){ renderResults((data && data.rows) || []); })
          .catch(function(){ results.innerHTML = '<p class="muted" style="margin:.7rem">تعذر البحث.</p>'; });
      }
      box.addEventListener('click', function(ev){
        var b = ev.target.closest('[data-del]');
        if(!b) return;
        var id = Number(b.getAttribute('data-del'));
        selected = selected.filter(function(c){ return Number(c.id)!==id; });
        render();
        if(lastRows.length) renderResults(lastRows);
      });
      function addCust(c){
        if(isLinked(c.id)) return;
        selected.push({ id:Number(c.id), code:c.code||'', name:c.name_ar||c.name||'', phone:c.phone||'' });
        selected.sort(function(a,b){ return String(a.name||'').localeCompare(String(b.name||''), 'ar'); });
        render();
        if(lastRows.length) renderResults(lastRows);
      }
      document.getElementById('coord-cust-search').addEventListener('click', doSearch);
      document.getElementById('coord-cust-q').addEventListener('keydown', function(ev){
        if(ev.key === 'Enter'){ ev.preventDefault(); doSearch(); }
      });
      filterEl.addEventListener('input', render);
      results.addEventListener('click', function(ev){
        var b = ev.target.closest('[data-add]');
        if(!b) return;
        addCust({ id:b.getAttribute('data-add'), code:b.getAttribute('data-code'), name_ar:b.getAttribute('data-name'), phone:b.getAttribute('data-phone') });
      });
      render();
    })();
    </script>`;
  res.send(ui.salesPage({ user: req.session.user, title: isNew ? 'إضافة منسق' : 'تعديل منسق', bodyHtml: body }));
}

router.get('/coordinators/new', (req, res) => coordinatorForm(req, res, 0));
router.post('/coordinators/new', async (req, res) => {
  if (!can(req.session.user, 'coordinators')) return res.status(403).send('ممنوع');
  const result = await masters.saveCoordinator(req.body || {});
  if (!result.ok) return res.redirect('/coordinators/new?err=' + encodeURIComponent(result.error));
  res.redirect('/coordinators/list?msg=' + encodeURIComponent(result.message || 'تم'));
});

router.get('/api/coordinators/customer-search', guard('coordinators'), async (req, res) => {
  const rows = await masters.searchCustomers(String(req.query.q || ''));
  res.json({ ok: true, rows });
});

router.get('/api/coordinators/tour-customers', guard('coordinator_route'), async (req, res) => {
  const rows = await masters.listLinkedCustomers(Number(req.query.coordinator_id || 0), {
    search: String(req.query.q || ''),
  });
  res.json({ ok: true, rows });
});
function statusPill(st) {
  return String(st) === 'posted' ? ui.statusPill('ok', 'مرحّلة') : ui.statusPill('wait', 'مسودة');
}

router.get('/coordinators/route', guard('coordinator_route'), async (req, res) => {
  await masters.ensureSchema();
  const filterId = Number(req.query.coordinator_id || 0) || 0;
  const editId = Number(req.query.id || 0) || 0;
  const wantForm = editId > 0 || String(req.query.new || '') === '1';
  const flash = String(req.query.msg || '');
  const err = String(req.query.err || '');
  const coords = await masters.listSimple();

  if (!wantForm) {
    const tours = await masters.listTours({ coordinatorId: filterId });
    const listHtml =
      tours
        .map(
          (r) => `<tr>
        <td class="si-num" dir="ltr">#${r.id}</td>
        <td>${ui.esc(r.coordinator_name || '')}</td>
        <td class="si-num" dir="ltr">${ui.esc(isoToDmy(String(r.date_from).slice(0, 10)))} – ${ui.esc(isoToDmy(String(r.date_to).slice(0, 10)))}</td>
        <td class="si-num" dir="ltr">${Number(r.customer_count || 0)}</td>
        <td>${statusPill(r.status)}</td>
        <td>
          <a class="si-btn" href="/coordinators/route?id=${r.id}">${String(r.status) === 'posted' ? 'عرض' : 'تعديل'}</a>
          <a class="si-btn" href="/coordinators/tour-map?tour_id=${r.id}&coordinator_id=${Number(r.coordinator_id) || 0}">خريطة</a>
        </td>
      </tr>`
        )
        .join('') || ui.emptyRow(6, 'لا جولات');
    const opts = coords
      .map((c) => `<option value="${c.id}" ${Number(c.id) === filterId ? 'selected' : ''}>${esc(c.name_ar || '')}</option>`)
      .join('');
    const body = `
      <div class="si-stage">
        ${ui.hero({
          mark: 'Cd',
          kicker: KICKER,
          title: 'جولات المنسقين',
          subtitle: 'جولة شهرية للزيارة فقط — بدون بيع',
          actions: [
            { label: '＋ جولة جديدة', href: '/coordinators/route?new=1', primary: true },
            { label: 'خريطة الجولة', href: '/coordinators/tour-map' },
            { label: 'تقرير الزيارات', href: '/coordinators/reports/visits' },
          ],
        })}
        ${flash ? `<p class="si-pill si-pill--ok" style="display:inline-block">${ui.esc(flash)}</p>` : ''}
        <form method="get" action="/coordinators/route" class="si-search" style="margin-bottom:.6rem">
          <select name="coordinator_id" class="si-field" onchange="this.form.submit()">
            <option value="0">كل المنسقين</option>
            ${opts}
          </select>
        </form>
        ${ui.tableSurface('الجولات', `${tours.length} جولة`, ['#', 'المنسق', 'الفترة', 'تعيينات', 'الحالة', ''], listHtml)}
      </div>`;
    return res.send(ui.salesPage({ user: req.session.user, title: 'جولات المنسقين', bodyHtml: body }));
  }

  const edit = editId ? await masters.getTour(editId) : null;
  if (editId && !edit) return res.status(404).send('الجولة غير موجودة');
  const posted = edit && String(edit.status) === 'posted';
  const selectedCoord = edit ? Number(edit.coordinator_id) : filterId;
  const bounds = masters.monthBoundsIso(
    edit ? new Date(String(edit.date_from).slice(0, 10) + 'T12:00:00') : new Date()
  );
  const linesJson = JSON.stringify(
    (edit?.lines || []).map((ln) => ({
      customer_id: Number(ln.customer_id),
      weekday: Number(ln.weekday),
      code: ln.customer_code || '',
      name: ln.customer_name || '',
      region_id: ln.region_id || null,
      region_address_id: ln.region_address_id || null,
      region_name: ln.region_name || '',
      address_name: ln.address_name || '',
    }))
  ).replace(/</g, '\\u003c');
  const coordOpts = coords
    .map((c) => `<option value="${c.id}" ${Number(c.id) === selectedCoord ? 'selected' : ''}>${esc(c.name_ar || '')}</option>`)
    .join('');
  const dayBtns = DAY_LABELS.map(
    (lab, i) => `<button type="button" class="si-btn coord-day" data-wd="${i}">${lab}</button>`
  ).join('');

  const body = `
    <div class="si-stage">
      ${ui.hero({
        mark: 'Cd',
        kicker: KICKER,
        title: edit ? (posted ? 'عرض جولة #' + edit.id : 'تعديل جولة #' + edit.id) : 'جولة منسق جديدة',
        subtitle: 'اختر المنسق والشهر، ثم اليوم، ثم عملاء ذلك اليوم',
        actions: [{ label: 'قائمة الجولات', href: '/coordinators/route' }],
      })}
      ${err ? `<p class="si-pill si-pill--lock" style="display:inline-block">${ui.esc(err)}</p>` : ''}
      <form method="post" action="/coordinators/route" id="coord-tour-form" class="si-surface" style="padding:1rem">
        <input type="hidden" name="id" value="${edit ? edit.id : 0}">
        <input type="hidden" name="lines_json" id="coord-lines-json" value="">
        <div class="si-master-grid">
          <label class="si-mf"><span class="si-mf-label">المنسق</span>
            <select class="si-field" name="coordinator_id" id="coord-tour-coord" required ${posted ? 'disabled' : ''}>
              <option value="">— اختر —</option>
              ${coordOpts}
            </select>
            ${posted ? `<input type="hidden" name="coordinator_id" value="${selectedCoord}">` : ''}
          </label>
          <label class="si-mf"><span class="si-mf-label">شهر الجولة</span>
            <input class="si-field" type="month" id="coord-tour-month" value="${esc(String(bounds.from).slice(0, 7))}" ${posted ? 'disabled' : ''}>
            <input type="hidden" name="date_from" id="coord-date-from" value="${esc(bounds.from)}">
            <input type="hidden" name="date_to" id="coord-date-to" value="${esc(bounds.to)}">
          </label>
          <label class="si-mf si-mf--full"><span class="si-mf-label">ملاحظات</span>
            <input class="si-field" name="notes" value="${esc(edit?.notes || '')}" ${posted ? 'disabled' : ''}>
          </label>
        </div>
        ${
          posted
            ? ''
            : `<div style="margin:.7rem 0;display:flex;flex-wrap:wrap;gap:.3rem">${dayBtns}</div>
               <div style="display:flex;gap:.4rem;flex-wrap:wrap;margin-bottom:.4rem">
                 <input class="si-field" id="coord-tour-q" placeholder="بحث عملاء المنسق…">
                 <button type="button" class="si-btn" id="coord-tour-search">بحث</button>
               </div>
               <style>
                 .coord-pick{border:1px solid #d5deea;border-radius:10px;overflow:hidden;margin:.35rem 0 .8rem;background:#fff}
                 .coord-pick-scroll{max-height:280px;overflow:auto}
                 .coord-pick table{width:100%;border-collapse:collapse}
                 .coord-pick th,.coord-pick td{padding:.42rem .65rem;border-bottom:1px solid #e8eef5;text-align:right}
                 .coord-pick th{background:#e8eef5;color:#1e3a5f;font-size:.8rem;position:sticky;top:0}
               </style>
               <div id="coord-tour-results"></div>`
        }
        <div id="coord-tour-plan" style="margin-top:.6rem"></div>
        <div class="si-form-actions" style="margin-top:.8rem">
          ${posted ? '' : '<button class="si-btn si-btn--primary" type="submit">حفظ المسودة</button>'}
          <a class="si-btn" href="/coordinators/route">رجوع</a>
        </div>
      </form>
      ${
        edit
          ? `<div style="display:flex;gap:.4rem;flex-wrap:wrap;margin-top:.7rem">
              ${
                posted
                  ? `<form method="post" action="/coordinators/route/unpost"><input type="hidden" name="id" value="${edit.id}"><button class="si-btn" type="submit">فك الترحيل</button></form>`
                  : `<form method="post" action="/coordinators/route/post"><input type="hidden" name="id" value="${edit.id}"><button class="si-btn si-btn--primary" type="submit">ترحيل الجولة</button></form>
                     <form method="post" action="/coordinators/route/delete" onsubmit="return confirm('حذف الجولة؟');"><input type="hidden" name="id" value="${edit.id}"><button class="si-btn" type="submit">حذف</button></form>`
              }
              <a class="si-btn" href="/coordinators/tour-map?tour_id=${edit.id}&coordinator_id=${selectedCoord}">خريطة الجولة</a>
            </div>`
          : ''
      }
    </div>
    <script>
    (function(){
      var days = ${JSON.stringify(DAY_LABELS)};
      var selected = ${linesJson};
      var activeWd = null;
      var posted = ${posted ? 'true' : 'false'};
      var plan = document.getElementById('coord-tour-plan');
      var hid = document.getElementById('coord-lines-json');
      function escHtml(s){ return String(s||'').replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); }); }
      function monthBounds(ym){
        var p = String(ym||'').split('-');
        var y = Number(p[0]), m = Number(p[1]);
        if(!y || !m) return;
        var last = new Date(y, m, 0).getDate();
        document.getElementById('coord-date-from').value = y + '-' + String(m).padStart(2,'0') + '-01';
        document.getElementById('coord-date-to').value = y + '-' + String(m).padStart(2,'0') + '-' + String(last).padStart(2,'0');
      }
      var monthEl = document.getElementById('coord-tour-month');
      if(monthEl) monthEl.addEventListener('change', function(){ monthBounds(monthEl.value); });
      function render(){
        hid.value = JSON.stringify(selected.map(function(r){
          return { customer_id:r.customer_id, weekday:r.weekday, region_id:r.region_id, region_address_id:r.region_address_id };
        }));
        if(!selected.length){ plan.innerHTML = '<p class="muted">لم يُضف عملاء بعد.</p>'; return; }
        var rows = selected.slice().sort(function(a,b){ return Number(a.weekday)-Number(b.weekday); });
        plan.innerHTML = '<table class="si-table"><thead><tr><th>اليوم</th><th>الرمز</th><th>العميل</th><th>المنطقة</th>' + (posted?'':'<th></th>') + '</tr></thead><tbody>' +
          rows.map(function(r){
            var place = [r.region_name, r.address_name].filter(Boolean).join(' / ') || '—';
            return '<tr><td>'+escHtml(days[r.weekday]||'')+'</td><td dir="ltr">'+escHtml(r.code)+'</td><td>'+escHtml(r.name)+'</td><td>'+escHtml(place)+'</td>' +
              (posted?'':'<td><button type="button" class="si-btn" data-del="'+r.customer_id+'" data-wd="'+r.weekday+'">حذف</button></td>') + '</tr>';
          }).join('') + '</tbody></table>';
      }
      plan.addEventListener('click', function(ev){
        var b = ev.target.closest('[data-del]');
        if(!b) return;
        var cid = Number(b.getAttribute('data-del'));
        var wd = Number(b.getAttribute('data-wd'));
        selected = selected.filter(function(r){ return !(Number(r.customer_id)===cid && Number(r.weekday)===wd); });
        render();
      });
      document.querySelectorAll('.coord-day').forEach(function(btn){
        btn.addEventListener('click', function(){
          activeWd = Number(btn.getAttribute('data-wd'));
          document.querySelectorAll('.coord-day').forEach(function(x){ x.classList.remove('si-btn--primary'); });
          btn.classList.add('si-btn--primary');
        });
      });
      var searchBtn = document.getElementById('coord-tour-search');
      if(searchBtn) searchBtn.addEventListener('click', function(){
        var cid = Number(document.getElementById('coord-tour-coord').value || 0);
        if(!cid){ alert('اختر المنسق أولاً'); return; }
        if(activeWd === null){ alert('اختر يوم الأسبوع أولاً'); return; }
        var q = document.getElementById('coord-tour-q').value || '';
        fetch('/api/coordinators/tour-customers?coordinator_id=' + cid + '&q=' + encodeURIComponent(q), { credentials:'same-origin' })
          .then(function(r){ return r.json(); })
          .then(function(data){
            var rows = (data && data.rows) || [];
            var box = document.getElementById('coord-tour-results');
            if(!rows.length){ box.innerHTML = '<p class="muted">لا عملاء مربوطين. اربطهم من بطاقة المنسق.</p>'; return; }
            box.innerHTML = '<div class="coord-pick" style="margin-top:.4rem"><div class="coord-pick-scroll"><table><thead><tr><th>الرمز</th><th>العميل</th><th>المنطقة</th><th></th></tr></thead><tbody>' +
              rows.map(function(c){
                var place = [c.region_name, c.address_name].filter(Boolean).join(' / ') || '—';
                return '<tr><td dir="ltr">'+escHtml(c.code||'')+'</td><td>'+escHtml(c.name_ar||'')+'</td><td>'+escHtml(place)+'</td><td><button type="button" class="si-btn si-btn--primary" data-add="'+c.id+'" data-code="'+escHtml(c.code||'')+'" data-name="'+escHtml(c.name_ar||'')+'" data-region="'+(c.region_id||'')+'" data-addr="'+(c.region_address_id||'')+'" data-rn="'+escHtml(c.region_name||'')+'" data-an="'+escHtml(c.address_name||'')+'">إضافة</button></td></tr>';
              }).join('') + '</tbody></table></div></div>';
          });
      });
      var results = document.getElementById('coord-tour-results');
      if(results) results.addEventListener('click', function(ev){
        var b = ev.target.closest('[data-add]');
        if(!b || activeWd === null) return;
        var cid = Number(b.getAttribute('data-add'));
        if(selected.some(function(r){ return Number(r.customer_id)===cid && Number(r.weekday)===activeWd; })) return;
        selected.push({
          customer_id: cid,
          weekday: activeWd,
          code: b.getAttribute('data-code') || '',
          name: b.getAttribute('data-name') || '',
          region_id: b.getAttribute('data-region') || null,
          region_address_id: b.getAttribute('data-addr') || null,
          region_name: b.getAttribute('data-rn') || '',
          address_name: b.getAttribute('data-an') || ''
        });
        render();
      });
      var form = document.getElementById('coord-tour-form');
      form.addEventListener('submit', function(){ render(); });
      render();
    })();
    </script>`;
  res.send(ui.salesPage({ user: req.session.user, title: 'جولات المنسقين', bodyHtml: body }));
});

router.post('/coordinators/route', guard('coordinator_route'), async (req, res) => {
  const result = await masters.saveTour(req.body || {}, req.session.user && req.session.user.id);
  if (!result.ok) {
    const id = Number(req.body?.id || 0);
    const back = id > 0 ? '/coordinators/route?id=' + id : '/coordinators/route?new=1';
    return res.redirect(back + '&err=' + encodeURIComponent(result.error));
  }
  res.redirect('/coordinators/route?id=' + result.id + '&msg=' + encodeURIComponent(result.message || 'تم'));
});

router.post('/coordinators/route/post', guard('coordinator_route'), async (req, res) => {
  const id = Number(req.body?.id || 0);
  const result = await masters.postTour(id, req.session.user && req.session.user.id);
  res.redirect('/coordinators/route?id=' + id + (result.ok ? '&msg=' : '&err=') + encodeURIComponent(result.message || result.error || ''));
});

router.post('/coordinators/route/unpost', guard('coordinator_route'), async (req, res) => {
  const id = Number(req.body?.id || 0);
  const result = await masters.unpostTour(id, req.session.user && req.session.user.id);
  res.redirect('/coordinators/route?id=' + id + (result.ok ? '&msg=' : '&err=') + encodeURIComponent(result.message || result.error || ''));
});

router.post('/coordinators/route/delete', guard('coordinator_route'), async (req, res) => {
  const result = await masters.deleteTour(Number(req.body?.id || 0));
  res.redirect('/coordinators/route?' + (result.ok ? 'msg=' : 'err=') + encodeURIComponent(result.message || result.error || ''));
});
router.get('/coordinators/tour-map', async (req, res) => {
  if (!can(req.session.user, 'coordinator_tour_map') && !can(req.session.user, 'coordinator_route') && !can(req.session.user, 'coordinators')) {
    return forbid(res);
  }
  await masters.ensureSchema();
  const coords = await masters.listSimple();
  let coordinatorId = Number(req.query.coordinator_id || 0) || 0;
  const tourId = Number(req.query.tour_id || 0) || 0;
  const mapDate = masters.normalizeIsoDate(req.query.map_date || '');
  let mapData = null;
  if (tourId > 0) {
    mapData = await masters.getTourMapData(tourId, mapDate);
    if (mapData && !coordinatorId) coordinatorId = Number(mapData.tour.coordinator_id) || 0;
  }
  const tours = coordinatorId > 0 ? await masters.listTours({ coordinatorId }) : [];
  const coordOpts = coords
    .map((c) => `<option value="${c.id}" ${Number(c.id) === coordinatorId ? 'selected' : ''}>${esc(c.name_ar || '')}</option>`)
    .join('');
  const tourOpts =
    tours
      .map((t) => {
        const label = `#${t.id} · ${isoToDmy(String(t.date_from).slice(0, 10))} → ${isoToDmy(String(t.date_to).slice(0, 10))}`;
        return `<option value="${t.id}" ${Number(t.id) === tourId ? 'selected' : ''}>${esc(label)}</option>`;
      })
      .join('') || '<option value="">— اختر المنسق أولاً —</option>';
  const pointsJson = JSON.stringify(mapData?.points || []).replace(/</g, '\\u003c');
  const totals = mapData?.totals || { customers: 0, with_gps: 0, visited: 0 };
  const assetV = String(Date.now());
  const body = `
    <div class="si-stage">
      ${ui.hero({
        mark: 'Cd',
        kicker: KICKER,
        title: 'خريطة جولة المنسق',
        subtitle: 'عملاء الجولة ومواقعهم. الزيارة تظهر بعد تسجيلها من تطبيق المنسق.',
        actions: [{ label: 'الجولات', href: '/coordinators/route' }],
      })}
      <form method="get" action="/coordinators/tour-map" class="si-search" style="display:flex;flex-wrap:wrap;gap:.4rem;margin-bottom:.7rem">
        <select class="si-field" name="coordinator_id" onchange="this.form.submit()">
          <option value="">— المنسق —</option>
          ${coordOpts}
        </select>
        <select class="si-field" name="tour_id">
          <option value="">— الجولة —</option>
          ${tourOpts}
        </select>
        <input class="si-field" type="date" name="map_date" value="${esc(mapDate)}">
        <button class="si-btn si-btn--primary" type="submit">عرض الخريطة</button>
      </form>
      ${
        mapData
          ? `<p class="muted">عملاء: ${totals.customers} · بإحداثيات: ${totals.with_gps} · تمت زيارتهم: ${totals.visited}</p>
             <div id="coord-tour-map" style="height:520px;border:1px solid #cbd5e1;border-radius:8px"></div>`
          : '<p class="muted">اختر المنسق والجولة ثم اعرض الخريطة.</p>'
      }
    </div>
    ${
      mapData
        ? `<script>
      (function(){
        var points = ${pointsJson};
        function boot(){
          if(!window.L){ setTimeout(boot, 80); return; }
          var map = L.map('coord-tour-map').setView([31.9539, 35.9106], 8);
          L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { attribution: 'Esri' }).addTo(map);
          var bounds = [];
          points.forEach(function(p){
            if(!p.has_gps) return;
            var color = p.visited ? '#15803d' : '#1e3a5f';
            var m = L.circleMarker([p.lat, p.lng], { radius: 8, color: color, fillColor: color, fillOpacity: 0.85 });
            m.bindPopup((p.name||'') + (p.visited ? ' — تمت الزيارة' : ' — لم تتم الزيارة'));
            m.addTo(map);
            bounds.push([p.lat, p.lng]);
          });
          if(bounds.length) map.fitBounds(bounds, { padding: [24, 24] });
        }
        boot();
      })();
    </script>`
        : ''
    }`;
  res.send(
    ui.salesPage({
      user: req.session.user,
      title: 'خريطة جولة المنسق',
      bodyHtml: body,
      css: [`/hypex/assets/vendor/leaflet/leaflet.css?v=${assetV}`],
      js: [`/hypex/assets/vendor/leaflet/leaflet.js?v=${assetV}`],
    })
  );
});

router.get('/api/coordinators/gps-live', async (req, res) => {
  if (!can(req.session.user, 'coordinator_gps_tracker')) {
    return res.status(403).json({ ok: false, error: 'forbidden' });
  }
  const data = await masters.coordinatorGpsLive({
    onlineSec: Number(req.query.online_seconds || 60) || 60,
    includeDay: String(req.query.include_day_reps || '1') !== '0',
    search: String(req.query.q || ''),
  });
  res.json(data);
});

router.get('/api/coordinators/gps-track-day', async (req, res) => {
  if (!can(req.session.user, 'coordinator_gps_tracker')) {
    return res.status(403).json({ ok: false, error: 'forbidden' });
  }
  const gpsService = require('../system/gpsService');
  const userId = Number(req.query.user_id || 0) || 0;
  if (userId > 0 && !(await masters.isCoordinatorUser(userId))) {
    return res.status(403).json({ ok: false, error: 'forbidden' });
  }
  const data = await gpsService.trackDayPayload({ userId, date: String(req.query.date || '') });
  data.users = await masters.coordinatorTrackUsers();
  res.json(data);
});

router.get('/coordinators/gps-tracker', guard('coordinator_gps_tracker'), async (req, res) => {
  const gpsService = require('../system/gpsService');
  const gps = await gpsService.getGpsSettings();
  let mapProviderRaw = String(gps.map_provider || 'esri').toLowerCase();
  if (mapProviderRaw === 'carto') mapProviderRaw = 'osm';
  const tileUrl =
    mapProviderRaw === 'osm'
      ? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
      : 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
  const attribution = mapProviderRaw === 'osm' ? '© OpenStreetMap' : '© Esri — OpenStreetMap contributors';
  const today = todayIso();
  const gkey = esc(gps.google_maps_api_key || '');
  const mapEngine = esc(gps.map_engine || 'leaflet');
  const mapProvider = esc(mapProviderRaw);
  const assetV = String(Date.now());
  const body = `
    <div class="si-stage" style="padding-top:.5rem">
      <div class="ugt-page" id="ugt-root"
           data-api="/api/coordinators/gps-live"
           data-track-api="/api/coordinators/gps-track-day"
           data-tile-url="${esc(tileUrl)}"
           data-attribution="${esc(attribution)}"
           data-map-provider="${mapProvider}"
           data-map-engine="${mapEngine}"
           data-google-key="${gkey}"
           data-poll-sec="3"
           data-online-seconds="60"
           data-stale-seconds="60"
           data-today="${esc(today)}"
           data-include-day-reps="1"
           data-mode="desktop">
        <div class="ugt-toolbar">
          <div class="ugt-toolbar__title">
            <span class="ugt-toolbar__icon" aria-hidden="true">📡</span>
            <div>
              <strong>تتبع مواقع المنسقين</strong>
              <small>يظهر الموقع بعد تشغيل تطبيق المنسق. الزيارة بدون بيع.</small>
            </div>
          </div>
          <div class="ugt-modeswitch" role="tablist">
            <button type="button" class="ugt-modeswitch__btn is-active" id="ugt-mode-live">التتبّع الحي</button>
            <button type="button" class="ugt-modeswitch__btn" id="ugt-mode-route">المسار اليومي</button>
          </div>
        </div>
        <div id="ugt-live-view" class="ugt-live-view">
          <div class="ugt-subbar">
            <div class="ugt-toolbar__stats" id="ugt-stats">
              <span class="ugt-chip ugt-chip--online"><b id="ugt-cnt-online">0</b> متصل</span>
              <span class="ugt-chip"><b id="ugt-cnt-total">0</b> على الخريطة</span>
            </div>
            <div class="ugt-subbar__actions">
              <label class="ugt-check"><input type="checkbox" id="ugt-day-reps" checked><span>منسقو اليوم</span></label>
              <input type="search" id="ugt-search" class="ugt-search" placeholder="بحث بالاسم..." autocomplete="off">
              <button type="button" class="btn btn-sm btn-secondary" id="ugt-clear-trails">مسح الخط</button>
              <button type="button" class="btn btn-sm btn-primary" id="ugt-refresh">تحديث</button>
            </div>
          </div>
          <div class="ugt-body">
            <aside class="ugt-sidebar" id="ugt-sidebar">
              <div class="ugt-sidebar__head">المتصلون الآن</div>
              <div class="ugt-sidebar__list" id="ugt-list"><div class="ugt-empty">جاري التحميل...</div></div>
            </aside>
            <div class="ugt-map-wrap">
              <div id="ugt-map" class="ugt-map" role="application" aria-label="خريطة تتبع المنسقين"></div>
              <div class="ugt-status" id="ugt-status">تحديث كل 3 ثوانٍ</div>
            </div>
          </div>
        </div>
        <div id="ugt-route-view" hidden>
          <div class="ugr-root" id="ugr-root"
               data-track-api="/api/coordinators/gps-track-day"
               data-tile-url="${esc(tileUrl)}"
               data-attribution="${esc(attribution)}"
               data-map-provider="${mapProvider}"
               data-google-key="${gkey}"
               data-today="${esc(today)}"
               data-mode="desktop">
            <div class="ugr-controls">
              <label class="ugr-field"><span>المنسق</span>
                <select id="ugr-user" class="ugr-select"><option value="">— اختر —</option></select>
              </label>
              <label class="ugr-field"><span>التاريخ</span>
                <input type="date" id="ugr-date" class="ugr-date" value="${esc(today)}" max="${esc(today)}">
              </label>
              <button type="button" class="btn btn-sm btn-primary" id="ugr-load">عرض المسار</button>
            </div>
            <div class="ugr-summary" id="ugr-summary"></div>
            <div class="ugr-body">
              <aside class="ugr-sidebar" id="ugr-stops"><div class="ugr-sidebar__head">التوقفات</div></aside>
              <div class="ugr-map-wrap"><div id="ugr-map" class="ugr-map"></div><div class="ugr-status" id="ugr-status"></div></div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <script>
      window.AppOsmConfig = {
        tileUrl: ${JSON.stringify(tileUrl)},
        attribution: ${JSON.stringify(attribution)},
        mapProvider: ${JSON.stringify(mapProviderRaw)},
        mapEngine: ${JSON.stringify(gps.map_engine || 'leaflet')},
        googleMapsKey: ${JSON.stringify(gps.google_maps_api_key || '')}
      };
    </script>`;
  res.send(
    ui.salesPage({
      user: req.session.user,
      title: 'تتبع مواقع المنسقين',
      bodyHtml: body,
      css: [
        `/hypex/assets/css/user-gps-tracker.css?v=${assetV}`,
        `/hypex/assets/vendor/leaflet/leaflet.css?v=${assetV}`,
      ],
      js: [
        `/hypex/assets/vendor/leaflet/leaflet.js?v=${assetV}`,
        `/hypex/assets/js/leaflet-map-layers.js?v=${assetV}`,
        `/hypex/assets/js/user-gps-tracker.js?v=${assetV}`,
        `/hypex/assets/js/user-gps-route.js?v=${assetV}`,
      ],
    })
  );
});

router.get('/coordinators/reports/tours', guard('report_coordinator_tours'), async (req, res) => {
  await masters.ensureSchema();
  const today = todayIso();
  const from = parseDateToIso(req.query.from || '', today.slice(0, 8) + '01');
  const to = parseDateToIso(req.query.to || '', today);
  const coordinatorId = Number(req.query.coordinator_id || 0) || 0;
  const coords = await masters.listSimple();
  const rows = await masters.reportTours({ from, to, coordinatorId });
  const opts = coords
    .map((c) => `<option value="${c.id}" ${Number(c.id) === coordinatorId ? 'selected' : ''}>${esc(c.name_ar || '')}</option>`)
    .join('');
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td class="si-num" dir="ltr">#${r.id}</td>
      <td>${ui.esc(r.coordinator_name || '')}</td>
      <td dir="ltr">${ui.esc(isoToDmy(String(r.date_from).slice(0, 10)))} – ${ui.esc(isoToDmy(String(r.date_to).slice(0, 10)))}</td>
      <td>${String(r.status) === 'posted' ? 'مرحّلة' : 'مسودة'}</td>
      <td class="si-num" dir="ltr">${Number(r.plan_count || 0)}</td>
      <td class="si-num" dir="ltr">${Number(r.visit_count || 0)}</td>
    </tr>`
      )
      .join('') || ui.emptyRow(6, 'لا جولات في الفترة');
  const body = `
    <div class="si-stage">
      ${ui.hero({ mark: 'Cd', kicker: KICKER, title: 'تقرير جولات المنسقين', subtitle: 'الخطة مقابل الزيارات المسجّلة' })}
      <form method="get" class="si-search" style="display:flex;gap:.4rem;flex-wrap:wrap;margin-bottom:.6rem">
        <input class="si-field" type="date" name="from" value="${esc(from)}">
        <input class="si-field" type="date" name="to" value="${esc(to)}">
        <select class="si-field" name="coordinator_id"><option value="0">كل المنسقين</option>${opts}</select>
        <button class="si-btn si-btn--primary" type="submit">عرض</button>
      </form>
      ${ui.tableSurface('الجولات', `${rows.length} صف`, ['#', 'المنسق', 'الفترة', 'الحالة', 'تعيينات', 'زيارات'], rowsHtml)}
    </div>`;
  res.send(ui.salesPage({ user: req.session.user, title: 'تقرير جولات المنسقين', bodyHtml: body }));
});

router.get('/coordinators/reports/visits', guard('report_coordinator_visits'), async (req, res) => {
  await masters.ensureSchema();
  const today = todayIso();
  const from = parseDateToIso(req.query.from || '', today);
  const to = parseDateToIso(req.query.to || '', today);
  const coordinatorIds = parseIds(req.query, 'coordinator_id');
  const coordinatorId = coordinatorIds.length === 1 ? coordinatorIds[0] : 0;
  const coords = await masters.listSimple();
  const rows = await masters.reportVisits({ from, to, coordinatorIds });
  const opts = coords
    .map((c) => `<option value="${c.id}" ${Number(c.id) === coordinatorId ? 'selected' : ''}>${esc(c.name_ar || '')}</option>`)
    .join('');
  function fmtTs(v) {
    if (!v) return '—';
    const s = String(v);
    return s.length >= 16 ? isoToDmy(s.slice(0, 10)) + ' ' + s.slice(11, 16) : s;
  }
  const rowsHtml =
    rows
      .map(
        (r) => `<tr>
      <td dir="ltr">${ui.esc(isoToDmy(String(r.route_date).slice(0, 10)))}</td>
      <td>${ui.esc(r.coordinator_name || '')}</td>
      <td>${ui.esc(r.customer_name || '')}</td>
      <td dir="ltr">${ui.esc(fmtTs(r.visit_checkin_at))}</td>
      <td dir="ltr">${ui.esc(fmtTs(r.visit_checkout_at))}</td>
      <td>${ui.esc(r.checkin_method || '—')}</td>
      <td>${ui.esc(r.visit_notes || '')}</td>
    </tr>`
      )
      .join('') || ui.emptyRow(7, 'لا زيارات في الفترة. الزيارات تُسجَّل من تطبيق المنسق لاحقاً.');
  const body = `
    <div class="si-stage">
      ${ui.hero({
        mark: 'Cd',
        kicker: KICKER,
        title: 'تقرير زيارات المنسقين',
        subtitle: 'زيارة العميل فقط — بدون طلب شراء وبدون بيع',
      })}
      <form method="get" class="si-search" style="display:flex;gap:.4rem;flex-wrap:wrap;margin-bottom:.6rem">
        <input class="si-field" type="date" name="from" value="${esc(from)}">
        <input class="si-field" type="date" name="to" value="${esc(to)}">
        <select class="si-field" name="coordinator_id"><option value="0">كل المنسقين</option>${opts}</select>
        <button class="si-btn si-btn--primary" type="submit">عرض</button>
      </form>
      ${ui.tableSurface('الزيارات', `${rows.length} زيارة`, ['التاريخ', 'المنسق', 'العميل', 'دخول', 'خروج', 'الطريقة', 'ملاحظات'], rowsHtml)}
    </div>`;
  res.send(ui.salesPage({ user: req.session.user, title: 'تقرير زيارات المنسقين', bodyHtml: body }));
});

router.get('/coordinators/:id', (req, res, next) => {
  const id = Number(req.params.id || 0);
  if (!id) return next();
  return coordinatorForm(req, res, id);
});

router.post('/coordinators/:id/toggle', guard('coordinators'), async (req, res) => {
  const id = Number(req.params.id || 0);
  const row = await masters.getCoordinator(id);
  if (!row) return res.status(404).send('غير موجود');
  const result = await masters.setCoordinatorActive(id, Number(row.is_active) !== 1);
  res.redirect('/coordinators/list?msg=' + encodeURIComponent(result.message || result.error || ''));
});

router.post('/coordinators/:id', async (req, res) => {
  if (!can(req.session.user, 'coordinators')) return res.status(403).send('ممنوع');
  const id = Number(req.params.id || 0);
  const body = { ...(req.body || {}), id };
  const result = await masters.saveCoordinator(body);
  if (!result.ok) return res.redirect('/coordinators/' + id + '?err=' + encodeURIComponent(result.error));
  res.redirect('/coordinators/list?msg=' + encodeURIComponent(result.message || 'تم'));
});

module.exports = router;