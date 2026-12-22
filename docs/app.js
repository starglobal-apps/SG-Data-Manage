// app.js — SG Data core: state, API + offline queue, auth, navigation (tabs + pushed screens),
// context bar (line · factory · date), attendance form, Main tab. Feature tabs live in home.js / entry.js / data.js.
(function () {
  'use strict';

  var API_URL = (window.SG_CONFIG && window.SG_CONFIG.API_URL) || '';
  // Cloudflare Worker in front of Apps Script (cloudflare/): m.all comes from its D1 cache. Empty = call Apps Script directly.
  var WORKER_URL = (window.SG_CONFIG && window.SG_CONFIG.WORKER_URL) || '';
  var VERSION = '2.0';
  var BUILD = 'v135';   // bump with CACHE in sw.js: the Worker / server never answer a new build with a copy made by older code
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };

  var state = {
    token: localStorage.getItem('sg_token') || '',
    user: parse(localStorage.getItem('sg_user')),
    masters: parse(localStorage.getItem('sg_masters')),
    date: todayStr(),
    factory: localStorage.getItem('sg_factory') || '666',
    line: localStorage.getItem('sg_line') || ''
  };
  var nav = { tab: 'home', sub: null };
  var tabs = {}, screens = {};
  var WRITE_ACTIONS = ['att.save', 'hourly.save', 'hourly.slot', 'manpower.save'];

  function parse(s) { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } }
  function pad(n) { return String(n).padStart(2, '0'); }
  function todayStr() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fmtDay(iso) {
    var p = (iso || '').split('-'); if (p.length !== 3) return iso;
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ' ' + d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function nowHour() { var d = new Date(); return d.getHours() + d.getMinutes() / 60; }
  function isToday() { return state.date === todayStr(); }
  function remember(k, v) { try { localStorage.setItem('sg_' + k, v); } catch (e) {} }
  function recall(k) { return localStorage.getItem('sg_' + k) || ''; }

  // ---------- ui helpers ----------

  var toastTimer;
  function toast(msg, kind, ms) {
    var t = $('#toast');
    t.textContent = msg; t.className = 'toast ' + (kind || ''); t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3200);
  }
  function busy(on) { $('#busy').hidden = !on; }
  function pill(s) { return s ? '<span class="pill ' + esc(s) + '">' + esc(s) + '</span>' : ''; }
  function icon(name) { return '<svg><use href="#i-' + name + '"/></svg>'; }

  // ---------- navigation ----------

  function showOnly(id) {
    $$('.screen').forEach(function (s) { s.hidden = s.id !== id; s.classList.remove('in'); });
    var el = document.getElementById(id); if (el) { void el.offsetWidth; el.classList.add('in'); }
    window.scrollTo(0, 0);
  }
  function setHeader(title, sub, back) {
    $('#hdr-title').textContent = title;
    $('#hdr-sub').textContent = sub || '';
    $('#hdr-back').hidden = !back;
    $('#hdr-ctx').disabled = !!back;
  }
  function shortLine(d) { return (d || '').replace(/^FAC\d+-/, ''); }
  function ctxSub() { return 'FAC' + state.factory + ' · ' + fmtDay(state.date) + (isToday() ? '' : ' (purana din)'); }

  var popping = false, skipPop = false;
  function pushHist(st) { if (popping) return; try { history.pushState(st, ''); } catch (e) {} }
  window.addEventListener('popstate', function () {
    if (skipPop) { skipPop = false; return; }
    popping = true;
    try {
      if (!$('#sheet').hidden) { $('#sheet').hidden = true; }
      else if (nav.sub) { tab(nav.tab); }
      else if (nav.tab !== 'home' && state.user) { tab('home'); }
      else { pushHist({ tab: 'home' }); } // stay in the app; a second back on Home is left to the browser
    } finally { popping = false; }
  });

  function tab(name) {
    if (!state.user) return;
    if (name === 'review' && !isAdmin()) name = 'home';
    if (isRecorder() && (name === 'reports' || name === 'data' || name === 'pms')) name = 'home';
    if (isMobile() && userTabs().indexOf(name) < 0) name = userTabs()[0];
    if (!isMobile() && (name === 'matt' || name === 'mout' || name === 'mpms' || name === 'mrep' || name === 'mrev' || name === 'mday' || name === 'mqa')) name = 'home';
    applyRoleNav();
    if (nav.sub || nav.tab !== name) pushHist({ tab: name });
    nav.tab = name; nav.sub = null;
    showOnly('tab-' + name);
    document.body.classList.add('has-nav');
    $('#nav').hidden = false;
    $$('#nav button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === name); });
    $('#hdr-refresh').hidden = false; $('#hdr-bell').hidden = isMobile();
    if (name === 'home' || name === 'reports' || name === 'pms') setHeader('FAC' + state.factory + ' · ' + fmtDay(state.date), (name === 'pms' ? 'PMS · meri lines' : name === 'reports' ? 'Reports · ' + (isToday() ? 'aaj' : 'is din ke') : (isToday() ? 'Aaj' : 'Purana din') + ' · poori factory'), false);
    else if (name === 'data') setHeader(shortLine(state.line) || 'Line chuno', ctxSub(), false);
    else if (name === 'matt') setHeader('Attendance', 'FAC' + state.factory + ' · ' + fmtDay(state.date), false);
    else if (name === 'mout') setHeader('Output · stitching', 'FAC' + state.factory + ' · pending', false);
    else if (name === 'mpms') setHeader('PMS data', 'FAC' + state.factory + ' · not shipped', false);
    else if (name === 'mrep') setHeader('Reports', 'FAC' + state.factory + ' · SRN report · Production output', false);
    else if (name === 'mrev') setHeader('Approve output', 'FAC' + state.factory + ' · waiting for approval', false);
    else if (name === 'mday') setHeader('Yesterday report', 'FAC' + state.factory + ' · day + total till date', false);
    else if (name === 'mqa') setHeader('Quality', 'FAC' + state.factory + ' · endline + final QC entry', false);
    else if (name === 'target') setHeader('Hourly target', 'FAC' + state.factory + ' · ' + fmtDay(state.date) + ' · attendance × SAM', false);
    else if (name === 'grid') setHeader('Aaj ke ghante', 'FAC' + state.factory + ' · ' + fmtDay(state.date) + ' · cell tap = bharo', false);
    else if (name === 'review') setHeader('Review', 'FAC' + state.factory, false);
    else setHeader('Main', state.user.name, false);
    if (tabs[name]) tabs[name]();
  }
  function push(id, title) {
    if (nav.sub !== id) pushHist({ sub: id });
    nav.sub = id;
    showOnly('scr-' + id);
    $('#nav').hidden = true;
    document.body.classList.remove('has-nav');
    $('#hdr-refresh').hidden = true; $('#hdr-bell').hidden = true;
    setHeader(title, '', true);
  }
  function back() { tab(nav.tab); }
  function refresh() { if (nav.sub) return; tab(nav.tab); }
  function home() { tab('home'); }

  // ---------- api + offline queue ----------

  // Google sometimes answers with an HTML page instead of JSON (just after a new version is published, or when too many
  // requests run at once). Phone: calls that are safe to repeat (login, reading, background saves with an id) are tried
  // again up to 3 times; otherwise a clear "server busy" message instead of a JSON error.
  var SAFE_AGAIN = /^(login|me|masters|m\.all|m\.outDay|m\.reviewReport|m\.srnReport|m\.warm|users\.list|staff\.list|orders\.active|att\.get)$/;
  // Worker first (when set); when it cannot be reached or crashes, the call goes to Apps Script directly and the Worker
  // is skipped for 10 min. A save that is not safe to send twice (no rid) is never re-sent automatically.
  // calls that only read (same list as READ_ACTIONS in cloudflare/src/index.js): safe to send to Apps Script after the Worker failed
  var READ_CALLS = /^(qa\.(home|list|get|photo)|ping|login|me|masters|m\.(all|att|out|pms|pmsFind|pmsIn|packDay|outDay|reviewReport|srnReport|pdr|sentRows|warm)|att\.(get|status|prev|today)|orders\.active|hourly\.(get|day|rows)|hour\.get|factory\.today|line\.today|review\.(count|list)|users\.(recorders|list)|staff\.list|pms\.get|report\.(check|line|packing|srn|endline)|target\.get|defects\.list|manpower\.get|audit\.recent|push\.(sub|unsub|key|status|test))$/;
  function workerOn() { if (!WORKER_URL) return false; var t = 0; try { t = +localStorage.getItem('sg_wdown') || 0; } catch (e) {} return Date.now() - t > 120000; }   // after a failure: Apps Script direct for 2 min
  function workerDown() { try { localStorage.setItem('sg_wdown', String(Date.now())); } catch (e) {} }
  function directPost(body, text, attempt, mob, again) {
    return fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: text, redirect: 'follow' })
      .then(function (r) {
        if (!mob) return r.json();
        return r.text().then(function (t) {
          try { return JSON.parse(t); } catch (e) {
            if (attempt < 3 && again) {
              return new Promise(function (res) { setTimeout(res, [1000, 2500, 4000][attempt]); }).then(function () { return directPost(body, text, attempt + 1, mob, again); });
            }
            return { ok: false, error: 'BUSY', message: 'Server is busy — please try again' };
          }
        });
      });
  }
  function workerPost(text, noWorker, safe, n) {
    var again = function (netErr) {
      if (safe && n < 2) return new Promise(function (res) { setTimeout(res, [1200, 3500][n]); }).then(function () { return workerPost(text, noWorker, safe, n + 1); });
      if (noWorker) return noWorker;
      if (netErr) throw netErr;
      return { ok: false, error: 'BUSY', message: tx('Server busy — thodi der me dobara karo', 'Server is busy — trying again in a moment') };
    };
    return fetch(WORKER_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: text }).then(function (r) {
      var xc = r.headers.get('X-Cache');
      if (!xc || r.status >= 500) return again();   // not the server's own answer (Cloudflare error page)
      return r.text().then(function (t) {
        var d = null; try { d = JSON.parse(t); } catch (e) {}
        if (!d || typeof d !== 'object' || (xc === 'ERROR' && d.error === 'BUSY')) return again();
        d._cache = xc;
        return d;
      });
    }, function (err) { return again(err); });
  }
  function rawPost(body) {
    var mob = isMobile(), text = JSON.stringify(mob ? Object.assign({ lang: 'en' }, body) : body);
    var again = SAFE_AGAIN.test(String(body.action)) || !!body.rid;   // Google HTML page: tried again (as before)
    var resend = READ_CALLS.test(String(body.action)) || !!body.rid;  // Worker failed: reading, or a save the server applies only once
    // notifications live only in the Worker: never sent to Apps Script (it does not know them), even after a Worker failure
    var pushCall = /^push\./.test(String(body.action));
    var noWorker = { ok: false, error: 'BUSY', message: 'Notification server not reachable — check the internet and try again' };
    if (pushCall && !WORKER_URL) return Promise.resolve(noWorker);
    // the app lives on the Cloudflare server (22 Dec 2026): never answered by Apps Script any more — its data stopped on
    // 11 Dec, a short server break showed old numbers. Safe calls are tried again; else the phone keeps its last data
    if (WORKER_URL) return workerPost(text, pushCall ? noWorker : null, resend && !pushCall, 0);
    // after a Worker failure only reads skip it for 2 min; saves always try it first (their notifications are sent there)
    if (!pushCall && (!WORKER_URL || (!workerOn() && READ_CALLS.test(String(body.action))))) return directPost(body, text, 0, mob, again);
    return fetch(WORKER_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: text })
      .then(function (r) {
        var xc = r.headers.get('X-Cache');
        if (!xc || r.status >= 500) {   // not the Worker's own answer (Cloudflare error page / Worker crashed)
          if (pushCall) return noWorker;
          workerDown();
          if (resend) return directPost(body, text, 0, mob, again);
          return { ok: false, error: 'BUSY', message: tx('Server busy — dekho save hua ya nahi, phir dobara karo', 'Server is busy — check whether it was saved, then try again') };
        }
        return r.text().then(function (t) {
          var d = null; try { d = JSON.parse(t); } catch (e) {}
          // Google busy behind the Worker: calls that are safe to repeat go to Apps Script directly (with its retries)
          if (!d && pushCall) return noWorker;
          if (!d || (xc === 'ERROR' && resend && !pushCall)) {
            if (resend) return directPost(body, text, 0, mob, again);
            return { ok: false, error: 'BUSY', message: 'Server is busy — please try again' };
          }
          if (typeof d === 'object') d._cache = xc;
          return d;
        });
      }, function (err) {   // Worker not reachable: reading / once-only saves go direct; other saves report "no network" as before
        if (pushCall) return noWorker;
        workerDown();
        if (resend) return directPost(body, text, 0, mob, again);
        throw err;
      });
  }

  var inflight = 0;
  var progTimer;
  function prog(on) {
    inflight += on ? 1 : -1; if (inflight < 0) inflight = 0;
    $('#hdr-prog').hidden = inflight === 0;
    clearTimeout(progTimer);
    if (inflight) progTimer = setTimeout(function () { inflight = 0; $('#hdr-prog').hidden = true; }, 20000);
  }
  function api(action, payload, opts) {
    opts = opts || {};
    if (!API_URL) return Promise.reject(new Error('API URL set nahi hai — docs/config.js me daalo'));
    var blocking = opts.busy || (WRITE_ACTIONS.indexOf(action) >= 0 || /\.(save|decide|send|submit|create|clear|delete|refresh)$/.test(action)) && !opts.quiet;
    if (blocking) busy(true); else if (!opts.silent) prog(true);
    return rawPost(Object.assign({}, payload || {}, { action: action, token: state.token }))
      .then(function (data) {
        if (!data.ok) {
          if (data.error === 'AUTH') logout();
          var err = new Error(data.message || data.error || 'Server error'); err.code = data.error; err.data = data; throw err;
        }
        if (queue().length) setTimeout(flushQueue, 50);
        if (SG.pd && (WRITE_ACTIONS.indexOf(action) >= 0 || /\.(save|decide|send|submit|create|clear|delete)$/.test(action) || /^m\.(attUpd|trCreate|trDecide)$/.test(action))) SG.pd.dirty = true;
        return data;
      })
      .catch(function (err) {
        if (err instanceof TypeError) {
          if (WRITE_ACTIONS.indexOf(action) >= 0 && !opts.noQueue) { enqueue(action, payload); return { ok: true, queued: true }; }
          throw new Error(tx('Network nahi mila — internet check karo', 'No network — check internet'));
        }
        throw err;
      })
      .finally(function () { if (blocking) busy(false); else if (!opts.silent) prog(false); });
  }

  // stale-while-revalidate for read calls: instant data from the last copy + a promise for fresh data
  function swr(action, payload, ttl) {
    var key = 'sg_c_' + action + '_' + JSON.stringify(payload || {});
    var hit = parse(localStorage.getItem(key)), fresh = hit && Date.now() - hit.t < (ttl || 15000);
    var p = fresh ? Promise.resolve(hit.d) : api(action, payload, { quiet: true }).then(function (d) { try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: d })); } catch (e) {} return d; });
    return { data: hit ? hit.d : null, fresh: fresh, promise: p };
  }
  function clearLocalCaches() { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('sg_c_') === 0 || k.indexOf('sg_ft_') === 0) localStorage.removeItem(k); }); }
  function hardRefresh() {
    clearLocalCaches(); invalidateAll();
    return api('cache.clear').then(function () { return api('me', {}, { quiet: true }); }).then(function (d) { setUser(d.user); return loadMasters(); })
      .then(function () { ensureLine(); toast('Sab data refresh ho gaya', 'ok'); refresh(); }).catch(function (e) { toast(e.message, 'bad'); refresh(); });
  }

  function queue() { return parse(localStorage.getItem('sg_queue')) || []; }
  function saveQueue(q) { localStorage.setItem('sg_queue', JSON.stringify(q)); renderQueueBadge(); }
  function enqueue(action, payload) {
    var q = queue();
    q.push({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), action: action, payload: payload, ts: new Date().toISOString(), error: '' });
    saveQueue(q);
    toast('Offline — entry save hogi jab net aayega (' + q.length + ' pending)', '', 4000);
  }
  var flushing = false;
  function flushQueue() {
    if (flushing || !navigator.onLine || !state.token) return Promise.resolve();
    var q = queue(); if (!q.length) return Promise.resolve();
    var item = q.filter(function (x) { return !x.error; })[0]; if (!item) return Promise.resolve();
    flushing = true;
    return rawPost(Object.assign({}, item.payload, { action: item.action, token: state.token }))
      .then(function (data) {
        var cur = queue();
        if (data.ok) { saveQueue(cur.filter(function (x) { return x.id !== item.id; })); toast(tx('Offline entry sync ho gayi', 'Offline entry synced'), 'ok'); invalidate(); }
        else if (data.error === 'AUTH') logout();
        else saveQueue(cur.map(function (x) { if (x.id === item.id) x.error = data.message || data.error; return x; }));
      })
      .catch(function () {})
      .finally(function () { flushing = false; if (queue().some(function (x) { return !x.error; })) setTimeout(flushQueue, 500); });
  }
  function renderQueueBadge() { var q = queue(); var b = $('#queue-badge'); b.hidden = !q.length; b.textContent = '⏳ ' + q.length; }
  window.addEventListener('online', function () { flushQueue(); });

  // ---------- auth ----------

  function login() {
    var pin = $('#in-pin').value.trim();
    $('#login-msg').textContent = '';
    if (!pin) { $('#login-msg').textContent = tx('PIN daalo', 'Enter PIN'); return; }
    try { if (isMobile() && window.Notification && Notification.permission === 'default' && SG.notify && SG.notify.supported()) Notification.requestPermission(); } catch (e) {}
    api('login', { pin: pin })
      .then(function (d) {
        state.token = d.token; state.user = d.user;
        localStorage.setItem('sg_token', d.token); localStorage.setItem('sg_user', JSON.stringify(d.user));
        $('#in-pin').value = '';
        return loadMasters();
      })
      .then(function () { ensureLine(); home(); flushQueue(); if (SG.notify) SG.notify.refresh(); })
      .catch(function (e) { $('#login-msg').textContent = e.message; });
  }
  function logout() {
    if (window.SG && SG.notify && state.token) SG.notify.off();   // this phone stops getting this user's notifications
    state.token = ''; state.user = null;
    localStorage.removeItem('sg_token'); localStorage.removeItem('sg_user');
    $('#nav').hidden = true; document.body.classList.remove('has-nav');
    setHeader('SG Data', '', false);
    showOnly('scr-login');
  }
  function setUser(u) { if (!u) return; state.user = u; localStorage.setItem('sg_user', JSON.stringify(u)); }
  function loadMasters() {
    return api('masters').then(function (d) { state.masters = d; localStorage.setItem('sg_masters', JSON.stringify(d)); try { localStorage.setItem('sg_masters_at', String(Date.now())); } catch (e) {} });
  }
  // phone: lines / roles change rarely — reuse the saved copy for 6 h ("Fresh data" reloads them)
  function mastersFresh() { var at = 0; try { at = Number(localStorage.getItem('sg_masters_at') || 0); } catch (e) {} return !!state.masters && Date.now() - at < 6 * 3600 * 1000; }
  // phone: after a screen is shown, the server quietly rebuilds sheet data that is past its refresh time (at most every 3 min)
  function warm() {
    var at = 0; try { at = Number(localStorage.getItem('sg_warm_at') || 0); } catch (e) {}
    if (Date.now() - at < 180000) return;
    try { localStorage.setItem('sg_warm_at', String(Date.now())); } catch (e) {}
    api('m.warm', {}, { quiet: true, silent: true }).catch(function () {});
  }

  // ---------- masters helpers ----------

  function M(type) { return (state.masters && state.masters.masters && state.masters.masters[type]) || []; }
  function isManager() { return !!state.user && (state.user.role === 'Manager' || state.user.role === 'Admin'); }
  function isRecorder() { return !!state.user && !isManager(); }
  // Phone = the simple app: Attendance · Output · Main. The web (computer) keeps every tab exactly as before.
  // An admin/manager on a phone can switch to the full app from Main (sg_full).
  var PHONE_TABS = ['matt', 'mout', 'mpms', 'mrep', 'mday', 'mqa', 'mrev', 'main'];   // mrev: admin only
  // the phone tabs this user sees: ticked by the admin (Main -> Users), else the role's usual ones; Approve only admin
  function userTabs() {
    var u = state.user || {}, t = (u.tabs || []).filter(function (x) { return PHONE_TABS.indexOf(x) >= 0 && x !== 'mrev' && x !== 'main'; });
    if (!t.length) t = /^Quality /.test(u.role || '') ? ['mqa'] : /Incharge$/.test(u.role || '') ? ['mpms', 'mday'] : isManager() ? ['matt', 'mout', 'mpms', 'mrep', 'mday'] : ['matt', 'mout', 'mpms', 'mrep'];
    return t.concat(isAdmin() ? ['mrev', 'main'] : ['main']);
  }
  function isPhoneScreen() { try { return window.matchMedia('(max-width: 820px)').matches; } catch (e) { return false; } }
  // phone app text is English; the web keeps its text
  function tx(hi, en) { return isMobile() ? en : hi; }
  function isMobile() { var full = false; try { full = localStorage.getItem('sg_full') === '1'; } catch (e) {} return isPhoneScreen() && !(full && isManager()); }
  // recorder on the web: Aaj · Ghante · Target · Main; manager/admin: everything
  // static page text: English on the phone (data-en / data-en-ph), the original text on the web
  function applyLang() {
    var en = isMobile();
    document.body.classList.toggle('phone', en);   // phone-only compact design (style.css: body.phone); the web layout is untouched
    $$('[data-en]').forEach(function (el) { if (el.dataset.hi === undefined) el.dataset.hi = el.textContent; el.textContent = en ? el.dataset.en : el.dataset.hi; });
    $$('[data-en-ph]').forEach(function (el) { if (el.dataset.hiPh === undefined) el.dataset.hiPh = el.placeholder; el.placeholder = en ? el.dataset.enPh : el.dataset.hiPh; });
  }
  function applyRoleNav() {
    applyLang();
    var rec = isRecorder(), mob = isMobile();
    $$('#nav button').forEach(function (b) {
      var t = b.dataset.tab;
      if (mob) { b.hidden = userTabs().indexOf(t) < 0; return; }
      b.hidden = false;
      if (t === 'matt' || t === 'mout' || t === 'mpms' || t === 'mrep' || t === 'mrev' || t === 'mday' || t === 'mqa') b.hidden = true;
      if (t === 'reports' || t === 'data' || t === 'pms') b.hidden = rec;
      if (t === 'review') b.hidden = !isAdmin();
    });
  }
  function isAdmin() { return !!state.user && state.user.role === 'Admin'; }
  function allowedFactories() {
    var all = (state.masters && state.masters.factories) || ['666', '117'];
    return state.user && state.user.factory ? all.filter(function (f) { return f === state.user.factory; }) : all;
  }
  function catOrder(cat) { var cats = (state.masters && state.masters.categories) || []; for (var i = 0; i < cats.length; i++) if (cats[i].key === cat) return i; return cats.length; }
  function catLabel(cat) { var c = ((state.masters && state.masters.categories) || []).filter(function (x) { return x.key === cat; })[0]; return c ? c.label : (cat || ''); }
  function deptsFor(factory, cat) {
    var list = M('DEPT').filter(function (d) { return d.factory === factory && (!cat || d.extra === cat) && (d.extra === 'STITCH' || d.extra === 'PACKING'); });
    if (state.user && state.user.depts && state.user.depts.length) list = list.filter(function (d) { return state.user.depts.indexOf(d.key) >= 0; });
    // a supervisor of an incharge: the incharge's lines (the server's attendance line list)
    else if (state.user && state.user.role === 'Supervisor' && state.user.staff && window.SG && window.SG.paLines) list = list.filter(function (d) { return window.SG.paLines.indexOf(d.key) >= 0; });
    return list.sort(function (a, b) { return (catOrder(a.extra) - catOrder(b.extra)) || a.key.localeCompare(b.key); });
  }
  function deptCategory(dept) { var d = M('DEPT').filter(function (x) { return x.key === dept; })[0]; return d ? d.extra : ''; }
  function rolesForDept(dept) {
    var cat = deptCategory(dept);
    var list = M('CAT_ROLE').filter(function (r) { return r.key === cat; }).sort(function (a, b) { return Number(a.extra) - Number(b.extra); }).map(function (r) { return r.value; });
    return list.length ? list : M('ROLE').map(function (r) { return r.key; });
  }
  function deptOptions(depts, selected) {
    var groups = {}, order = [];
    depts.forEach(function (d) { var g = catLabel(d.extra) || 'Other'; if (!groups[g]) { groups[g] = []; order.push(g); } groups[g].push(d); });
    return order.map(function (g) {
      return '<optgroup label="' + esc(g) + '">' + groups[g].map(function (d) { return '<option value="' + esc(d.key) + '"' + (d.key === selected ? ' selected' : '') + '>' + esc(d.key) + '</option>'; }).join('') + '</optgroup>';
    }).join('');
  }
  function slots(shift) { return (state.masters.slots || []).filter(function (s) { return !shift || s.shift === shift; }); }
  function slotDef(key) { return (state.masters.slots || []).filter(function (s) { return s.key === key; })[0]; }
  function slotStart(key) { return Number(key.split('-')[0]); }
  function lineCat() { return deptCategory(state.line); }
  function hourlyType() { var c = lineCat(); return c === 'STITCH' ? 'STITCH' : c === 'PACKING' ? 'PACKING' : ''; }
  function ensureLine() {
    var facs = allowedFactories(); if (facs.indexOf(state.factory) < 0) state.factory = facs[0];
    var depts = deptsFor(state.factory);
    if (!depts.some(function (d) { return d.key === state.line; })) state.line = depts.length ? depts[0].key : '';
    localStorage.setItem('sg_line', state.line); localStorage.setItem('sg_factory', state.factory);
  }

  // ---------- today's data (shared cache) ----------

  var cache = { key: '', data: null, t: 0, p: null };
  function invalidate() { cache.data = null; cache.p = null; fcache.t = 0; }
  function loadToday(force) {
    var key = [state.date, state.factory, state.line].join('|');
    if (!force && cache.key === key && cache.data && Date.now() - cache.t < 30000) return Promise.resolve(cache.data);
    if (cache.key === key && cache.p) return cache.p;
    cache.key = key; cache.data = null;
    cache.p = api('line.today', { date: state.date, factory: state.factory, dept: state.line }, { quiet: true })
      .then(function (d) { cache.data = d; cache.t = Date.now(); cache.p = null; return d; })
      .catch(function (e) { cache.p = null; throw e; });
    return cache.p;
  }
  function today() { return cache.data; }

  // factory.today: instant render from the last copy, then refresh from the server
  var fcache = { key: '', data: null, t: 0, p: null };
  function fkey() { return state.date + '|' + state.factory; }
  function factoryData() { if (fcache.key !== fkey()) return parse(localStorage.getItem('sg_ft_' + fkey())); return fcache.data; }
  function loadFactory(force) {
    var key = fkey();
    if (!force && fcache.key === key && fcache.data && Date.now() - fcache.t < 20000) return Promise.resolve(fcache.data);
    if (fcache.key === key && fcache.p) return fcache.p;
    fcache.key = key;
    fcache.p = api('factory.today', { date: state.date, factory: state.factory }, { quiet: true })
      .then(function (d) { fcache.data = d; fcache.t = Date.now(); fcache.p = null; try { localStorage.setItem('sg_ft_' + key, JSON.stringify(d)); } catch (e) {} setBell(d.transfers && d.transfers.incoming ? d.transfers.incoming.length : 0); return d; })
      .catch(function (e) { fcache.p = null; throw e; });
    return fcache.p;
  }
  function invalidateAll() { invalidate(); fcache.data = null; fcache.t = 0; }
  function lockedType(type) { var s = today() && today().statuses && today().statuses[type]; s = s && s.status; return s === 'Submitted' || s === 'Approved' || s === 'Sent'; }

  // ---------- context: line / factory / date ----------

  function setLine(d) { state.line = d; localStorage.setItem('sg_line', d); invalidate(); refresh(); }
  function setFactory(f) { state.factory = f; localStorage.setItem('sg_factory', f); ensureLine(); invalidate(); refresh(); }
  function setDate(d) { state.date = d || todayStr(); invalidate(); refresh(); }

  function openContext() {
    var facs = allowedFactories(), depts = deptsFor(state.factory);
    var html = '';
    if (facs.length > 1) html += '<label>Factory</label><div class="toggle">' + facs.map(function (f) { return '<button data-f="' + esc(f) + '" class="' + (f === state.factory ? 'on' : '') + '">FAC' + esc(f) + '</button>'; }).join('') + '</div>';
    html += '<label>Line / Dept</label>';
    if (depts.length <= 10) html += '<div class="chips" style="flex-wrap:wrap">' + depts.map(function (d) { return '<button data-d="' + esc(d.key) + '" class="' + (d.key === state.line ? 'on' : '') + '">' + esc(d.key) + '</button>'; }).join('') + '</div>';
    else html += '<select id="ctx-line">' + deptOptions(depts, state.line) + '</select>';
    html += '<label>Date</label><div class="row"><input id="ctx-date" type="date" value="' + esc(state.date) + '"><button class="btn ghost" data-today="1">Aaj</button></div>';
    SG.sheet.open('Line · Factory · Date', html);
    var c = $('#sheet-content');
    c.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.f) { setFactory(b.dataset.f); openContext(); }
      else if (b.dataset.d) { setLine(b.dataset.d); SG.sheet.close(); }
      else if (b.dataset.today) { setDate(todayStr()); SG.sheet.close(); }
    };
    c.onchange = function (e) {
      if (e.target.id === 'ctx-date') { setDate(e.target.value); SG.sheet.close(); }
      if (e.target.id === 'ctx-line') { setLine(e.target.value); SG.sheet.close(); }
    };
  }

  // ---------- attendance form (pushed screen) ----------

  var att = { dept: '', shift: 'Final', srn: '', srns: [], staff: null };
  function loadStaff() {
    if (att.staff) return;
    api('staff.list', {}, { quiet: true }).then(function (d) {
      att.staff = d;
      $('#staff-sup').innerHTML = d.supervisors.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('');
      $('#staff-inc').innerHTML = d.incharges.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('');
      $('#staff-qc').innerHTML = (d.qcs || []).map(function (n) { return '<option value="' + esc(n) + '">'; }).join('');
      staffPick('#att-sup', $('#att-sup').value); staffPick('#att-inc', $('#att-inc').value);
      renderQc();
    }).catch(function () {});
  }
  // phone: Supervisor / Incharge come only from the admin's list (a select instead of a text box). A saved name that is
  // no longer in the list stays selectable, so an old attendance can still be saved unchanged. Web: text box as before.
  function staffPick(sel, value) {
    var el = $(sel); if (!el) return;
    value = String(value || '').trim();
    if (!isMobile()) {   // web: the text box with name suggestions (put back if the phone view had replaced it)
      if (el.tagName === 'SELECT') { var t = document.createElement('input'); t.id = el.id; t.type = 'text'; t.autocomplete = 'off'; t.setAttribute('list', sel === '#att-sup' ? 'staff-sup' : 'staff-inc'); t.placeholder = 'naam'; el.parentNode.replaceChild(t, el); el = t; }
      el.value = value; return;
    }
    if (el.tagName !== 'SELECT') { var s2 = document.createElement('select'); s2.id = el.id; s2.className = 'staff-sel'; el.parentNode.replaceChild(s2, el); el = s2; }
    var list = ((att.staff || {})[sel === '#att-sup' ? 'supervisors' : 'incharges'] || []).slice();
    if (value && list.indexOf(value) < 0) list.unshift(value);
    el.innerHTML = '<option value="">' + (att.staff ? '— select —' : 'Loading names…') + '</option>' + list.map(function (n) { return '<option value="' + esc(n) + '"' + (n === value ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('');
    el.value = value;
  }
  var QC_ROLES = ['End Line Checker', 'Line Qc.', 'Final Checker'];
  function qcNeed() { var n = 0; collectAttRows().forEach(function (r) { if (QC_ROLES.indexOf(r.role) >= 0) n += r.count; }); return n; }
  var qcKey = '';
  function renderQc(force) {
    var need = qcNeed(), wrap = $('#att-qc-wrap');
    wrap.hidden = !need || attType() === 'PACKING' || isMobile();   // phone: no Endline QC names
    if (wrap.hidden) { qcKey = ''; return; }
    var all = (att.staff && att.staff.qcs) || [], sel = att.qc || [];
    var key = need + '|' + sel.join(',') + '|' + all.length;
    if (!force && key === qcKey) return;
    qcKey = key;
    $('#att-qc-need').textContent = '(' + sel.length + ' / ' + need + ' chuno)';
    $('#att-qc').innerHTML = all.map(function (n) { return '<button type="button" data-qc="' + esc(n) + '" class="' + (sel.indexOf(n) >= 0 ? 'on' : '') + '">' + esc(n) + '</button>'; }).join('') +
      '<button type="button" data-qcadd="1" class="qc" style="border-style:dashed">+ naya naam</button>';
  }
  $('#att-qc').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.dataset.qcadd) {
      askText('Endline QC ka naam', { ok: 'Add' }).then(function (n) {
        if (!n) return;
        api('staff.save', { name: n, kind: 'Endline QC' }).then(function () { att.staff = null; att.qc = (att.qc || []).concat([n]); loadStaff(); }).catch(function (er) { toast(er.message, 'bad'); });
      });
      return;
    }
    var n = b.dataset.qc, sel = att.qc || [];
    if (sel.indexOf(n) >= 0) att.qc = sel.filter(function (x) { return x !== n; });
    else if (sel.length >= qcNeed()) { toast('Utne hi naam chuno jitne QC hain (' + qcNeed() + ')', 'bad'); return; }
    else att.qc = sel.concat([n]);
    renderQc();
  });
  function attType() { var c = deptCategory(att.dept); return c === 'PACKING' ? 'PACKING' : 'STITCH'; }
  function renderAttSrns() {
    var box = $('#att-srn'), list = att.srns || [];
    if (att.srns === null) { box.className = ''; box.innerHTML = '<span class="muted" style="font-size:12px">' + tx('SRN aa rahe hain…', 'Loading SRNs…') + '</span>'; return; }
    if (attType() === 'PACKING') {
      box.className = '';
      SG.srnPicker(box, { list: list, value: att.srn, placeholder: tx('SRN number likho (jaise 596)', 'Type SRN number (e.g. 596)'), onPick: function (v) { att.srn = v; updateAttTarget(); } });
      return;
    }
    if (isMobile()) {
      box.className = '';
      if (!list.length) { box.innerHTML = '<span class="muted" style="font-size:12px">No loading found on this line</span>'; return; }
      // the recorder picks the SRN every time (never pre-selected, even when the line has only one)
      box.innerHTML = '<select id="att-srn-sel" class="al-srn' + (att.srn ? '' : ' need') + '"><option value="">— select SRN —</option>' + (!att.srn || list.some(function (x) { return x.srn === att.srn; }) ? '' : '<option value="' + esc(att.srn) + '">' + esc(att.srn) + '</option>') + list.map(function (x) { return '<option value="' + esc(x.srn) + '"' + (x.srn === att.srn ? ' selected' : '') + '>' + esc(x.srn) + (x.balance !== '' ? ' · ' + x.balance + ' left' : '') + '</option>'; }).join('') + '</select>';
      return;
    }
    box.className = 'chips';
    if (att.srn && !list.some(function (x) { return x.srn === att.srn; })) list = [{ srn: att.srn, balance: '' }].concat(list);
    box.innerHTML = list.length ? list.map(function (x) { return '<button data-srn="' + esc(x.srn) + '" class="' + (x.srn === att.srn ? 'on' : '') + '">' + esc(x.srn) + (x.balance !== '' ? '<small>bal ' + x.balance + '</small>' : '') + '</button>'; }).join('')
      : '<span class="muted" style="font-size:12px">Is line par loading nahi mili</span>';
  }
  function loadAttSrns() {
    att.srns = null; renderAttSrns();
    api('orders.active', { factory: state.factory, dept: att.dept, type: attType(), lite: isMobile() }, { quiet: true })
      .then(function (d) { att.srns = d.srns; if (!att.srn && d.srns[0] && !d.all && !isMobile()) att.srn = d.srns[0].srn; renderAttSrns(); updateAttTotals(); })
      .catch(function () { att.srns = []; renderAttSrns(); });
  }
  $('#att-floor').addEventListener('change', function () { $('#att-floor').classList.toggle('need', !$('#att-floor').value); });
  $('#att-srn').addEventListener('change', function (e) { if (e.target.id === 'att-srn-sel') { att.srn = e.target.value; e.target.classList.toggle('need', !att.srn); updateAttTotals(); } });
  $('#att-srn').addEventListener('click', function (e) { var b = e.target.closest('.chips button[data-srn]'); if (!b) return; att.srn = b.dataset.srn; renderAttSrns(); });
  function openAttendance(shift, dept, opts) {
    opts = opts || {};
    att.moveFrom = isMobile() && opts.change ? dept : '';
    var depts = deptsFor(state.factory);
    if (!depts.length) { toast(tx('Is factory ke depts MASTERS me nahi hain', 'No depts of this factory in MASTERS'), 'bad'); return; }
    if (shift) att.shift = shift;
    att.dept = dept || state.line || depts[0].key;
    if (!depts.some(function (d) { return d.key === att.dept; })) {
      if (dept) { depts = depts.concat([{ key: dept, factory: state.factory, extra: deptCategory(dept) || 'STITCH' }]); loadMasters().catch(function () {}); }
      else att.dept = depts[0].key;
    }
    $('#att-dept').innerHTML = deptOptions(depts, att.dept);
    $('#att-shift').innerHTML = state.masters.shifts.map(function (s) { return '<option value="' + esc(s.key) + '"' + (s.key === att.shift ? ' selected' : '') + '>' + esc(s.label) + '</option>'; }).join('');
    push('att', (att.moveFrom ? 'Change attendance' : att.shift === 'Final' ? 'Attendance' : att.shift + ' attendance') + ' · ' + fmtDay(state.date));
    $('#att-inc-wrap').hidden = attType() === 'PACKING';
    $('#att-floor-wrap').hidden = !isMobile() || attType() === 'PACKING' || att.shift !== 'Final';
    $('#att-floor').value = ''; $('#att-floor').disabled = false; $('#att-floor').classList.remove('need');
    $('#att-cancel').hidden = true;
    att.srn = ''; staffPick('#att-sup', ''); staffPick('#att-inc', ''); loadStaff(); loadAttendance();
  }
  function shiftDef() { return state.masters.shifts.filter(function (s) { return s.key === att.shift; })[0] || state.masters.shifts[0]; }
  function loadAttendance() {
    var banner = $('#att-banner'); banner.hidden = true;
    api('att.get', { date: state.date, factory: state.factory, dept: att.dept, shift: att.shift })
      .then(function (d) {
        // phone: a new day's attendance (copied from the last day) has no SRN until the recorder picks it
        att.srn = isMobile() && (d.prefill || d.fromSheet) ? '' : (d.srn || ''); loadAttSrns();
        // floor: only a saved attendance of this date shows its floor; a new entry is picked every time
        var fl = $('#att-floor'); fl.value = !d.prefill && !d.fromSheet && d.floor ? String(d.floor).replace(/^.*Stitching\s+/, '') : ''; if (fl.value && !/^(Ground|First|Second)$/.test(fl.value)) fl.value = '';
        // auto floor (admin setting, default on): the line's fixed floor, the recorder cannot change it
        fl.disabled = !!d.autoFloor; if (d.autoFloor) { fl.value = d.autoFloor; fl.classList.remove('need'); }
        staffPick('#att-sup', d.supervisor); staffPick('#att-inc', d.incharge);
        att.qc = d.qc_names || [];
        renderAttRows(d.rows); renderQc();
        $('#att-cancel').hidden = !(isMobile() && d.rows.length && !d.prefill);
        if (d.fromSheet) { banner.className = 'banner'; banner.hidden = false; banner.textContent = tx('Ye attendance main sheet me bhari hai — badal ke Save karo, main sheet ki rows turant badal jayengi.', 'This attendance is in the main sheet — change it and Save; the main sheet rows are replaced right away.'); }
        else if (d.prefill) { banner.className = 'banner'; banner.hidden = false; banner.textContent = tx('Ye ' + d.prefillDate + ' ka data prefill hai — check karke Save karo', 'Prefilled from ' + d.prefillDate + ' — check and Save'); }
        else if (d.rows.length) { banner.className = 'banner ok'; banner.hidden = false; banner.textContent = 'Saved (' + d.rows[0].by + ', ' + d.rows[0].at + '). ' + tx('Badal ke phir Save kar sakte ho.', 'You can change it and Save again.'); }
      })
      .catch(function (e) { toast(e.message, 'bad'); renderAttRows([]); });
  }
  // shift working hours: the largest hours entered for the shift (day 9–6 = 8, but the day can end early; OT / night vary)
  function shiftWorkHours(rows) { var h = 0; (rows || []).forEach(function (r) { if (r.count > 0 && r.hours > h) h = r.hours; }); return h || shiftDef().hours; }
  function renderAttRows(rows) {
    var sd = shiftDef(), byRole = {};
    rows.forEach(function (r) { byRole[r.role] = r; });
    var roles = rolesForDept(att.dept);
    rows.forEach(function (r) { if (roles.indexOf(r.role) < 0) roles.push(r.role); });
    var wh = shiftWorkHours(rows); $('#att-hours').value = wh;
    $('#att-rows').innerHTML = roles.map(function (role) {
      var r = byRole[role] || { hours: wh, count: 0 }, opts = sd.hourOptions.slice();
      if (opts.indexOf(wh) < 0) opts.unshift(wh);
      if (opts.indexOf(r.hours) < 0 && r.hours) opts.push(r.hours);
      return '<tr data-role="' + esc(role) + '" class="' + (r.count ? 'filled' : '') + '"><td>' + esc(role) + '</td>' +
        '<td><select class="att-hrs">' + opts.map(function (h) { return '<option value="' + h + '"' + (h === r.hours ? ' selected' : '') + '>' + h + '</option>'; }).join('') + '</select></td>' +
        '<td><div class="step"><button type="button" class="st-dec" tabindex="-1">−</button><input class="att-count" type="number" inputmode="numeric" min="0" step="1" value="' + (r.count || '') + '" placeholder="0"><button type="button" class="st-inc" tabindex="-1">+</button></div></td></tr>';
    }).join('');
    updateAttTotals();
  }
  function collectAttRows() { return $$('#att-rows tr').map(function (tr) { return { role: tr.dataset.role, hours: Number($('.att-hrs', tr).value), count: Number($('.att-count', tr).value || 0) }; }); }
  // hourly target (same as the PMS app) = 3600 × productive people ÷ SAM in seconds × learning curve factor (display only)
  //   SAM: the SRN's Making Bulletin (SG.samB, seconds), else its master SRN's (SRN0621A -> SRN0621), else a SAM typed in the
  //   app (SG.samMap, minutes × 60). Learning curve factor (0–1) of the line + SRN for the date: SG.lcMap (no plan -> 1).
  // productive people: only these roles count (same list as the server's CFG.TARGET_ROLES)
  var TARGET_ROLES = ['Operator', 'Helper', 'Thread cutter', 'End Line Checker', 'Hand needle', 'Paster'];
  function targetMp(roles) { var n = 0; Object.keys(roles || {}).forEach(function (r) { if (TARGET_ROLES.indexOf(r) >= 0) n += Number(roles[r]) || 0; }); return n; }
  function samSecOf(srn) {
    var k = String(srn || '').toUpperCase(), m = k.replace(/^(SRN\d+)[A-Z]+$/, '$1'), b = SG.samB || {}, t = SG.samMap || {};
    if (b[k] > 0) return { sec: +b[k], by: 'bulletin' };
    if (m !== k && b[m] > 0) return { sec: +b[m], by: 'bulletin of ' + m };
    if (t[k] > 0) return { sec: t[k] * 60, by: 'SAM typed' };
    if (m !== k && t[m] > 0) return { sec: t[m] * 60, by: 'SAM typed for ' + m };
    return null;
  }
  function hourlyTarget(srn, mp, dept) {
    var s = srn ? samSecOf(srn) : null;
    if (!s) return { v: 0, noSam: true, html: 'Hourly target: <span class="muted">' + tx(esc(srn || 'SRN') + ' ka SAM set nahi', 'no SAM for ' + esc(srn || 'SRN')) + '</span>' + (srn ? ' <button type="button" class="lnk" data-setsam="' + esc(srn) + '">' + tx('SAM daalo', 'Enter SAM') + '</button>' : '') };
    var lm = SG.lcMap || {}, key = (dept || '') + '|' + String(srn).toUpperCase(), lc = lm[key] !== undefined && lm[key] !== null ? +lm[key] : 1;   // 0 is a real factor
    var v = mp > 0 ? Math.round(3600 * mp / s.sec * lc) : 0;
    return { v: v, ok: true, sec: s.sec, lc: lc, html: 'Hourly target <b>' + v + ' pcs</b> <small>(3600 × ' + mp + tx(' log', ' productive people') + ' ÷ ' + Math.round(s.sec) + ' s SAM × LC ' + Math.round(lc * 100) + '% · ' + esc(s.by) + ')</small>' };
  }
  // packing hourly target (user, 19 Dec 2026): 3600 × people of the packing bulletin's roles ÷ the bulletin's total time
  //   (Packing Bulletin Data of the SRN, else of its first 7 characters) — the same rule as the Packing Output Report plan
  var PACK_ROLE = function (type) { var t = String(type).toLowerCase(); return t.indexOf('press') > -1 ? 'Press Man' : t.indexOf('thread') > -1 ? 'Thread cutter' : t.indexOf('helper') > -1 ? 'Helper' : t.indexOf('sup') > -1 ? 'Supervisor' : (t.indexOf('check') > -1 || t.indexOf('qc') > -1 || t.indexOf('final') > -1 || t.indexOf('endline') > -1) ? 'Checker' : ''; };
  function packTarget(srn, roles) {
    var B = SG.packB || {}, k = String(srn || '').toUpperCase(), s = B[k];
    if (!s && k) { var alt = Object.keys(B).filter(function (x) { return x.substring(0, 7) === k.substring(0, 7); })[0]; if (alt) s = B[alt]; }
    if (!s) return { v: 0, noSam: true, html: 'Hourly target: <span class="muted">no packing bulletin for ' + esc(srn || 'SRN') + '</span>' };
    var tot = 0, ppl = 0;
    Object.keys(s).forEach(function (type) { var sec = +s[type] || 0; if (!sec) return; tot += sec; var role = PACK_ROLE(type); if (role) ppl += +(roles || {})[role] || 0; });
    var v = tot > 0 ? Math.round(3600 * ppl / tot) : 0;
    return { v: v, ok: tot > 0, html: 'Hourly target <b>' + v + ' pcs</b> <small>(3600 × ' + ppl + ' people of the packing bulletin ÷ ' + Math.round(tot) + ' s)</small>' };
  }
  function updateAttTarget(c) {
    var el = $('#att-target'); if (!el) return;
    el.hidden = !isMobile() || att.shift !== 'Final' || (attType() === 'PACKING' && !att.srn);
    if (!el.hidden) { var roles = {}; collectAttRows().forEach(function (r) { roles[r.role] = (roles[r.role] || 0) + r.count; }); el.innerHTML = attType() === 'PACKING' ? packTarget(att.srn, roles).html : hourlyTarget(att.srn, targetMp(roles), att.dept).html; }
  }
  function updateAttTotals() {
    var c = 0, h = 0;
    collectAttRows().forEach(function (r) { c += r.count; h += r.count * r.hours; });
    $('#att-total-count').textContent = c; $('#att-total-hrs').textContent = h;
    updateAttTarget(c);
    $$('#att-rows tr').forEach(function (tr) { tr.classList.toggle('filled', Number($('.att-count', tr).value || 0) > 0); });
  }
  function saveAttendance() {
    var rows = collectAttRows().filter(function (r) { return r.count > 0; });
    if (!rows.length) { ask(tx('Koi count nahi bhara. Khali save karein?', 'No count filled. Save empty?')).then(function (ok) { if (ok) saveAttendance2(rows); }); return; }
    saveAttendance2(rows);
  }
  function saveAttendance2(rows) {
    if (!att.srn && (att.srns || []).length) { toast(tx('Pehle SRN chuno', 'Select the SRN running on this line'), 'bad', 5000); var ss = $('#att-srn-sel'); if (ss) { ss.classList.add('need'); ss.focus(); } return; }
    var sup = $('#att-sup').value.trim(), inc = $('#att-inc').value.trim(), need = qcNeed(), qc = att.qc || [];
    if (rows.length && att.shift === 'Final') {
      if (!sup) { toast(tx('Supervisor ka naam likho', isMobile() ? 'Select the supervisor' : 'Enter supervisor name'), 'bad'); $('#att-sup').focus(); return; }
      if (attType() !== 'PACKING' && !inc) { toast(tx('Incharge ka naam likho', isMobile() ? 'Select the incharge' : 'Enter incharge name'), 'bad'); $('#att-inc').focus(); return; }
      if (attType() !== 'PACKING' && need && qc.length !== need && !isMobile()) { toast('Endline QC ke ' + need + ' naam chuno (abhi ' + qc.length + ')', 'bad'); return; }
    }
    var floorEl = $('#att-floor'), floor = floorEl && !$('#att-floor-wrap').hidden ? floorEl.value : '';
    if (rows.length && isMobile() && attType() !== 'PACKING' && att.shift === 'Final' && !floor) { toast('Select the floor of this line', 'bad', 5000); floorEl.classList.add('need'); floorEl.focus(); return; }
    var from = att.moveFrom && att.moveFrom !== att.dept ? att.moveFrom : '';
    if (from && !att.moveOk && SG.phoneLineFilled && SG.phoneLineFilled(att.dept)) {
      ask(shortLine(att.dept) + ' already has attendance — it will be replaced by this one. OK?', { ok: 'Yes, replace', cancel: 'Wait' }).then(function (ok) { if (ok) { att.moveOk = true; saveAttendance2(rows); } });
      return;
    }
    att.moveOk = false;
    // phone: shown as saved at once, sent in the background (phone.js outbox); a failed save shows Resend on its line
    if (isMobile()) {
      var label = att.shift === 'Final' ? 'Attendance' : att.shift + ' attendance';
      SG.pd.send('att.save', { phone: true, date: state.date, factory: state.factory, dept: att.dept, shift: att.shift, srn: att.srn, floor: floor, supervisor: sup, incharge: inc, qc_names: qc, rows: rows },
                 { dept: att.dept, date: state.date, shift: att.shift, kind: 'att', label: label });
      if (from) SG.pd.send('att.save', { date: state.date, factory: state.factory, dept: from, shift: att.shift, rows: [] }, { dept: from, date: state.date, shift: att.shift, kind: 'att', label: 'Line change' });
      toast(from ? 'Line changed · ' + shortLine(from) + ' → ' + shortLine(att.dept) + ' ✓' : label + ' saved ✓', 'ok');
      att.moveFrom = ''; back();
      return;
    }
    api('att.save', { date: state.date, factory: state.factory, dept: att.dept, shift: att.shift, srn: att.srn, supervisor: sup, incharge: inc, qc_names: qc, rows: rows })
      .then(function (d) {
        // line changed in "Change attendance": the old line's attendance is removed
        if (from && !d.queued) return api('att.save', { date: state.date, factory: state.factory, dept: from, shift: att.shift, rows: [] }).then(function () { return d; });
        return d;
      })
      .then(function (d) {
        if (!d.sheetError) toast(d.queued ? tx('Offline me save — baad me sync hoga', 'Saved offline — will sync later') : (from ? 'Line changed · ' + shortLine(from) + ' → ' + shortLine(att.dept) : 'Saved: ' + d.saved + ' roles') + tx(' · main sheet me gaya', ' · in main sheet'), 'ok');
        if (d.sheetError) toast(d.sheetError, 'bad', 9000);
        att.moveFrom = ''; invalidateAll(); back();
        if (!d.queued && !isMobile()) setTimeout(function () { offerGroup((att.shift === 'Final' ? 'Attendance' : att.shift + ' attendance') + ' group me bhejein?'); }, 400);
      })
      .catch(function (e) { toast(e.message, 'bad'); });
  }
  function cancelAttendance() {
    ask('Cancel ' + (att.shift === 'Final' ? '' : att.shift + ' ') + 'attendance of ' + shortLine(att.dept) + '? This line will be removed from this date\'s list.', { danger: true, ok: 'Yes, cancel', cancel: 'No' }).then(function (ok) {
      if (!ok) return;
      if (isMobile()) {
        SG.pd.send('att.save', { date: state.date, factory: state.factory, dept: att.dept, shift: att.shift, rows: [] }, { dept: att.dept, date: state.date, shift: att.shift, kind: 'att', label: 'Cancel' });
        toast('Attendance cancelled ✓', 'ok'); att.moveFrom = ''; back(); return;
      }
      api('att.save', { date: state.date, factory: state.factory, dept: att.dept, shift: att.shift, rows: [] })
        .then(function () { toast('Attendance cancelled', 'ok'); att.moveFrom = ''; invalidateAll(); back(); })
        .catch(function (e) { toast(e.message, 'bad'); });
    });
  }

  // ---------- in-app dialogs: never the browser's confirm()/prompt() ----------
  function ask(msg, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      SG.sheet.open(opts.title || 'Confirm', '<div class="dlg-msg">' + esc(msg) + '</div><div class="actions"><button class="btn ghost" data-dlg="0">' + esc(opts.cancel || tx('Nahi', 'No')) + '</button><button class="btn ' + (opts.danger ? 'danger' : 'primary') + '" data-dlg="1">' + esc(opts.ok || tx('Haan', 'Yes')) + '</button></div>');
      var done = false;
      $('#sheet-content').onclick = function (e) { var b = e.target.closest('[data-dlg]'); if (!b) return; done = true; SG.sheet.close(); resolve(b.dataset.dlg === '1'); };
      SG.sheet.onClose = function () { if (!done) { done = true; resolve(false); } };
    });
  }
  function askText(msg, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      SG.sheet.open(opts.title || tx('Likho', 'Enter'), '<div class="dlg-msg">' + esc(msg) + '</div><input id="dlg-in" type="text" placeholder="' + esc(opts.placeholder || '') + '"><div class="actions" style="margin-top:10px"><button class="btn ghost" data-dlg="0">Cancel</button><button class="btn primary" data-dlg="1">' + esc(opts.ok || 'OK') + '</button></div>');
      setTimeout(function () { var i = $('#dlg-in'); if (i) i.focus(); }, 80);
      var done = false;
      $('#sheet-content').onclick = function (e) { var b = e.target.closest('[data-dlg]'); if (!b) return; var v = $('#dlg-in').value.trim(); done = true; SG.sheet.close(); resolve(b.dataset.dlg === '1' ? v : null); };
      $('#sheet-content').onkeydown = function (e) { if (e.key === 'Enter') { var v = $('#dlg-in').value.trim(); done = true; SG.sheet.close(); resolve(v); } };
      SG.sheet.onClose = function () { if (!done) { done = true; resolve(null); } };
    });
  }

  // ---------- WhatsApp: attendance summary for the group ----------
  var ROLE_SHORT = { Operator: 'Op', Helper: 'Hlp', Supervisor: 'Sup', Incharge: 'Inch', Feeder: 'Fdr', 'Data Collector': 'DC', 'Thread cutter': 'TC', 'End Line Checker': 'ELC', 'Hand needle': 'HN', Paster: 'Pst', Checker: 'Chk', 'Press Man': 'Press', 'Line Qc.': 'QC', 'Final Checker': 'FC', 'Cutting master': 'CM', 'Die cutter': 'Die', 'Layer cutter': 'Layer', Assistant: 'Asst' };
  var EV_LABEL = { HALF_DAY: 'half day', LEFT_AT: 'chhutti gaya', LATE_JOIN: 'late aaya', ABSENT: 'absent', EXTRA: 'extra aaya', TRANSFER_OUT: 'transfer gaya', TRANSFER_IN: 'transfer se aaya', LINE_CLOSED: 'line band' };
  var EV_LABEL_EN = { HALF_DAY: 'half day', LEFT_AT: 'left early', LATE_JOIN: 'came late', ABSENT: 'absent', EXTRA: 'extra', TRANSFER_OUT: 'transferred out', TRANSFER_IN: 'transferred in', LINE_CLOSED: 'line closed' };
  function longDate(iso) {
    var p = iso.split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
    return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()] + ', ' + pad(d.getDate()) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getFullYear();
  }
  function ampm(hhmm) { var m = (hhmm || '').match(/^(\d{1,2}):(\d{2})/); if (!m) return hhmm || ''; var h = +m[1]; return (h % 12 || 12) + ':' + m[2] + ' ' + (h >= 12 ? 'PM' : 'AM'); }
  function floorOf(dept) {
    var lf = M('LINE_FLOOR').filter(function (x) { return x.key === dept; })[0];
    var m = lf && lf.value.match(/(Ground|First|Second|Third)/i);
    return m ? m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() + ' floor' : '';
  }
  function waAttendanceText(d, shift) {
    shift = shift || 'Final';
    var lines = d.depts.filter(function (x) { return d.att[x.dept + '|' + shift]; });
    if (!lines.length) return '';
    var floors = lines.map(function (x) { return floorOf(x.dept); }).filter(String);
    var oneFloor = floors.length && floors.every(function (f) { return f === floors[0]; }) ? floors[0] : '';
    var p = state.date.split('-'), dateStr = pad(+p[2]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+p[1] - 1] + ' ' + p[0];
    var out = [], grand = 0;
    out.push('Date:- ' + dateStr + (oneFloor ? ' - ' + oneFloor : '') + (shift !== 'Final' ? ' - ' + shift : '') + ' - FAC' + state.factory);
    out.push('');
    lines.forEach(function (x) {
      var mp = d.att[x.dept + '|' + shift], roles = (d.attRoles && d.attRoles[x.dept + '|' + shift]) || {};
      grand += mp;
      var fl = !oneFloor ? floorOf(x.dept) : '';
      out.push(shortLine(x.dept) + (d.attSrn && d.attSrn[x.dept] ? ' - ' + d.attSrn[x.dept] : '') + (fl ? ' (' + fl + ')' : ''));
      Object.keys(roles).forEach(function (r) { out.push(r + ' - ' + roles[r]); });
      out.push('Total manpower ' + mp);
      out.push('');
    });
    if (lines.length > 1) { out.push('Grand total ' + grand + ' manpower'); out.push(''); }
    var evs = (d.eventList || []);
    if (shift === 'Final' && evs.length) {
      out.push('Changes:');
      var byDept = {};
      evs.forEach(function (e) { (byDept[e.dept] = byDept[e.dept] || []).push(e); });
      Object.keys(byDept).forEach(function (dept) {
        var parts = byDept[dept].map(function (e) { return e.event === 'LINE_CLOSED' ? tx('Line band', 'Line closed') + (e.time ? ' ' + ampm(e.time) : '') : e.count + ' ' + e.role + ' ' + ((isMobile() ? EV_LABEL_EN : EV_LABEL)[e.event] || e.event) + (e.time ? ' (' + ampm(e.time) + ')' : ''); });
        var nowMp = d.mpNow && d.mpNow[dept], isClosed = byDept[dept].some(function (e) { return e.event === 'LINE_CLOSED'; });
        out.push(shortLine(dept) + ' - ' + parts.join(', ') + (nowMp !== undefined && !isClosed ? tx(' - ab ', ' - now ') + nowMp : ''));
      });
      out.push('');
    }
    out.push('- ' + (state.user.name || ''));
    return out.join('\n');
  }
  // fresh data -> preview sheet -> WhatsApp (the button click is the user gesture that opens the app)
  function sendToGroup(shift) {
    busy(true);
    loadFactory(true).then(function (d) {
      busy(false);
      var text = waAttendanceText(d, shift);
      if (!text) { toast('Abhi koi attendance nahi bhari', 'bad'); return; }
      SG.sheet.open('Group me bhejo', '<pre class="wa-prev">' + esc(text) + '</pre>' +
        '<a class="btn big wa" id="wa-open" href="https://wa.me/?text=' + encodeURIComponent(text) + '" target="_blank" rel="noopener" style="display:flex;align-items:center;justify-content:center;gap:8px;text-decoration:none">' + icon('wa') + ' WhatsApp me bhejo</a>' +
        '<button class="btn ghost big" id="wa-copy">Copy text</button>');
      $('#sheet-content').onclick = function (e) {
        if (e.target.closest('#wa-copy')) { try { navigator.clipboard.writeText(text); toast('Copy ho gaya', 'ok'); } catch (er) { toast('Copy nahi hua', 'bad'); } }
        if (e.target.closest('#wa-open')) setTimeout(SG.sheet.close, 300);
      };
    }).catch(function (e) { busy(false); toast(e.message, 'bad'); });
  }
  function offerGroup(msg) { ask(msg || 'Attendance update group me bhejein?', { ok: 'Bhejo', cancel: 'Abhi nahi' }).then(function (ok) { if (ok) sendToGroup('Final'); }); }
  function waTransferText(t) {
    var p = state.date.split('-'), dateStr = pad(+p[2]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+p[1] - 1] + ' ' + p[0];
    var out = ['Manpower Transfer - ' + dateStr + ' - FAC' + state.factory, '', shortLine(t.from_dept) + ' → ' + t.to_name + (t.time ? ' (' + ampm(t.time) + ')' : '')];
    var total = 0; t.items.forEach(function (x) { out.push(x.role + ' - ' + x.count); total += x.count; });
    out.push('Total ' + total + ' manpower'); if (t.note) out.push('Note: ' + t.note);
    out.push(''); out.push('- ' + (state.user.name || ''));
    return out.join('\n');
  }
  function sendTransferToGroup(t) {
    var text = waTransferText(t);
    SG.sheet.open('Transfer group me bhejo', '<pre class="wa-prev">' + esc(text) + '</pre><a class="btn big wa" href="https://wa.me/?text=' + encodeURIComponent(text) + '" target="_blank" rel="noopener" style="display:flex;align-items:center;justify-content:center;gap:8px;text-decoration:none">' + icon('wa') + ' WhatsApp me bhejo</a><button class="btn ghost big" data-skip="1">Baad me</button>');
    $('#sheet-content').onclick = function (e) { if (e.target.closest('[data-skip]')) SG.sheet.close(); if (e.target.closest('a.btn')) setTimeout(SG.sheet.close, 300); };
  }

  // ---------- Main tab ----------

  tabs.main = function () {
    var u = state.user, q = queue();
    if (isMobile()) { phoneMain(u, q); return; }
    var html = '<div class="card me"><div class="av">' + esc((u.name || '?').charAt(0).toUpperCase()) + '</div><div><div class="n">' + esc(u.name) + '</div><div class="s">' + esc(u.role) + (u.factory ? ' · FAC' + esc(u.factory) : ' · dono factory') + (u.depts && u.depts.length ? ' · ' + u.depts.length + ' dept' : '') + '</div></div></div>';
    if (u.role === 'Admin') html += '<h2>Admin</h2><div class="menu"><div class="task" data-m="users"><div class="ic">' + icon('user') + '</div><div class="b"><div class="n">Users & access</div><div class="s">Naya user, PIN, lines / floors, active</div></div>' + icon('chev') + '</div></div>';
    html += '<h2>Staff</h2><div class="menu"><div class="task" data-m="staff"><div class="ic">' + icon('att') + '</div><div class="b"><div class="n">Staff names</div><div class="s">Supervisor · Incharge · Endline QC</div></div>' + icon('chev') + '</div></div>';
    html += '<h2>Reports</h2><div class="menu"><div class="task" data-m="print"><div class="ic">' + icon('table') + '</div><div class="b"><div class="n">Print SRN report (PDF)</div><div class="s">SRN chuno → saari lines, saare pages</div></div>' + icon('chev') + '</div></div>';
    html += '<h2>Setting</h2><div class="menu">';
    html += '<div class="task" data-m="ctx"><div class="ic">' + icon('home') + '</div><div class="b"><div class="n">Entry / Data ki line</div><div class="s">' + esc(state.line || '—') + ' · FAC' + esc(state.factory) + '</div></div>' + icon('chev') + '</div>';
    html += '<div class="task" data-m="endline"><div class="ic">' + icon('qc') + '</div><div class="b"><div class="n">Endline timeline me dikhao</div><div class="s">QC checker ke liye on karo</div></div><span class="v">' + (recall('show_endline') === '1' ? 'On' : 'Off') + '</span></div>';
    html += '<div class="task" data-m="hard"><div class="ic">' + icon('refresh') + '</div><div class="b"><div class="n">Refresh sab data</div><div class="s">Sheet me haath se kuch badla / delete kiya ho to</div></div>' + icon('chev') + '</div>';
    if (isAdmin()) { var afOn = autoFloorOn(); html += '<div class="task" data-m="autofloor"><div class="ic"' + (afOn ? ' style="background:var(--ok-soft);color:var(--ok)"' : '') + '>' + icon('att') + '</div><div class="b"><div class="n">Auto floor · ' + (afOn ? 'On' : 'Off') + '</div><div class="s">' + (afOn ? 'Attendance floor fixed by line: Line 1–2 Ground, 3–4 First, 5–6 Second' : 'Recorders select the floor themselves') + '</div></div><span class="v">' + (afOn ? 'On' : 'Off') + '</span></div>'; }
    if (isAdmin()) html += '<div class="task" data-m="import"><div class="ic">' + icon('table') + '</div><div class="b"><div class="n">Import + cleanup chalao</div><div class="s">Background me: main sheet → MASTER DATA, phir Sent data app se hataye</div></div>' + icon('chev') + '</div>';
    html += '<div class="task" data-m="refresh"><div class="ic">' + icon('refresh') + '</div><div class="b"><div class="n">Loading refresh</div><div class="s">Nayi loading sheet me aayi ho to</div></div>' + icon('chev') + '</div>';
    html += '<div class="task" data-m="masters"><div class="ic">' + icon('table') + '</div><div class="b"><div class="n">Masters reload</div><div class="s">Depts / roles badle ho to</div></div>' + icon('chev') + '</div>';
    html += '</div>';
    if (q.length) {
      html += '<h2>Offline pending (' + q.length + ')</h2><div class="list">' + q.map(function (x) {
        var p = x.payload || {};
        return '<div class="item"><div><div class="name">' + esc(x.action.replace('.save', '').replace('.slot', ' slot')) + ' · ' + esc(p.dept || '') + (p.srn ? ' · ' + esc(p.srn) : '') + (p.slot ? ' · ' + esc(p.slot) : '') + '</div><div class="sub" style="color:' + (x.error ? 'var(--bad)' : 'var(--muted)') + '">' + esc(x.error || 'Sync ka wait') + '</div></div>' +
          '<div class="actions-inline"><button class="btn small" data-retry="' + x.id + '">Retry</button><button class="btn danger small" data-drop="' + x.id + '">✕</button></div></div>';
      }).join('') + '</div>';
    }
    if (isManager() && isPhoneScreen()) html += '<h2>Phone</h2><div class="menu"><div class="task" data-m="fullapp"><div class="ic">' + icon('table') + '</div><div class="b"><div class="n">' + (isMobile() ? 'Poora app dikhao' : 'Simple phone app par wapas') + '</div><div class="s">' + (isMobile() ? 'Reports, Review, PMS — computer wala app' : 'Sirf Attendance · Output · Main') + '</div></div>' + icon('chev') + '</div></div>';
    html += '<h2>App</h2><div class="menu"><div class="task" data-m="logout"><div class="ic" style="background:var(--bad-soft);color:var(--bad)">' + icon('logout') + '</div><div class="b"><div class="n">Logout</div><div class="s">SG Data v' + VERSION + '</div></div></div></div>';
    $('#main-body').innerHTML = html;
  };
  function queueHtml(q) {
    return '<h2>Offline pending (' + q.length + ')</h2><div class="list">' + q.map(function (x) {
      var p = x.payload || {};
      return '<div class="item"><div><div class="name">' + esc(x.action.replace('.save', '').replace('.slot', ' slot')) + ' · ' + esc(p.dept || '') + (p.srn ? ' · ' + esc(p.srn) : '') + '</div><div class="sub" style="color:' + (x.error ? 'var(--bad)' : 'var(--muted)') + '">' + esc(x.error || tx('Sync ka wait', 'Waiting to sync')) + '</div></div>' +
        '<div class="actions-inline"><button class="btn small" data-retry="' + x.id + '">Retry</button><button class="btn danger small" data-drop="' + x.id + '">✕</button></div></div>';
    }).join('') + '</div>';
  }
  // phone: profile, staff names (for attendance), one refresh, offline queue, logout
  function phoneMain(u, q) {
    var lines = deptsFor(state.factory).length;
    var html = '<div class="card me"><div class="av">' + esc((u.name || '?').charAt(0).toUpperCase()) + '</div><div><div class="n">' + esc(u.name) + '</div><div class="s">' + esc(u.role) + (u.factory ? ' · FAC' + esc(u.factory) : '') + ' · ' + lines + ' lines / floors</div></div></div>';
    html += '<div class="menu">';
    if (isAdmin()) html += '<div class="task" data-m="users"><div class="ic">' + icon('user') + '</div><div class="b"><div class="n">Users</div><div class="s">Add or remove users, PIN, lines</div></div>' + icon('chev') + '</div>' +
      '<div class="task" data-m="staff"><div class="ic">' + icon('att') + '</div><div class="b"><div class="n">Supervisor / Incharge</div><div class="s">Add or remove the names shown in attendance</div></div>' + icon('chev') + '</div>';
    html += '<div class="task" data-m="pclear"><div class="ic">' + icon('data') + '</div><div class="b"><div class="n">Clear cache</div><div class="s">Remove the data and app files saved on this phone and load everything new (login and unsent saves stay)</div></div>' + icon('chev') + '</div>';
    html += '<div class="task" data-m="prefresh"><div class="ic">' + icon('refresh') + '</div><div class="b"><div class="n">Fresh data</div><div class="s">Load the latest loading, SRN, attendance, output, PMS from the sheets</div></div>' + icon('chev') + '</div>';
    var ns = SG.notify ? SG.notify.state() : 'unsupported', non = ns === 'granted' && SG.notify.on();
    html += '<div class="task" data-m="notif"><div class="ic"' + (non ? ' style="background:var(--ok-soft);color:var(--ok)"' : '') + '>' + icon('bell') + '</div><div class="b"><div class="n">Notifications · ' + (non ? 'On' : ns === 'denied' ? 'Blocked' : ns === 'unsupported' ? 'Not available' : 'Off') + '</div><div class="s">' +
      (non ? 'Transfer requests, approvals, sent-back output' : ns === 'denied' ? 'Allow notifications for this app in the phone settings' : ns === 'unsupported' ? 'iPhone: add the app to the Home Screen first' : 'Tap to turn on') + '</div></div>' + icon('chev') + '</div>';
    if (isAdmin()) html += '<div class="task" data-m="import"><div class="ic">' + icon('table') + '</div><div class="b"><div class="n">Import data</div><div class="s">Main sheets → MASTER DATA (runs in background, 1–2 min)</div></div>' + icon('chev') + '</div>';
    html += '</div>';
    if (q.length) html += queueHtml(q);
    html += '<div class="menu" style="margin-top:12px"><div class="task" data-m="logout"><div class="ic" style="background:var(--bad-soft);color:var(--bad)">' + icon('logout') + '</div><div class="b"><div class="n">Logout</div><div class="s">SG Data v' + VERSION + '</div></div></div></div>';
    $('#main-body').innerHTML = html;
  }
  function autoFloorOn() { var h = M('APP_SETTING').filter(function (x) { return x.key === 'AUTO_FLOOR'; })[0]; return !h || String(h.value).toUpperCase() !== 'OFF'; }
  // phone "Clear cache": everything kept on the phone except the login, unsent saves (outbox / queue) and the notification
  // registration; the app files cache too; then a fresh start (the first data call asks the server for a new copy)
  function clearPhoneCache() {
    var keep = /^(sg_token|sg_user|sg_outbox|sg_queue|sg_push_|sg_full)/;
    try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('sg_') === 0 && !keep.test(k)) localStorage.removeItem(k); }); } catch (e) {}
    var jobs = [];
    if (window.caches) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); }).catch(function () {}));
    if ('serviceWorker' in navigator) jobs.push(navigator.serviceWorker.getRegistration().then(function (r) { return r && r.update(); }).catch(function () {}));
    try { localStorage.setItem('sg_pd_fresh', '1'); } catch (e) {}
    busy(true);
    Promise.all(jobs).then(function () { location.reload(); });
  }
  // phone refresh: new loading + masters + access, then only the current screen (no server-wide cache clear)
  function phoneRefresh() {
    busy(true);
    Promise.all([api('me', {}, { quiet: true }).then(function (d) { setUser(d.user); }), loadMasters()])
      .then(function () {
        busy(false); ensureLine(); clearLocalCaches(); tab(nav.tab);
        // the sheets are read again on the server in the background (about a minute); the app stays usable meanwhile
        toast('Loading fresh data from the sheets — about 1 minute', '', 6000);
        try { localStorage.setItem('sg_warm_at', String(Date.now())); } catch (e) {}
        api('m.warm', { all: 1 }, { quiet: true, silent: true }).then(function () { toast('Fresh data loaded', 'ok'); tab(nav.tab); }).catch(function (er) { toast(er.message, 'bad'); });
      })
      .catch(function (e) { busy(false); toast(e.message, 'bad'); });
  }
  $('#main-body').addEventListener('click', function (e) {
    var b = e.target.closest('button'); var t = e.target.closest('[data-m]');
    if (b && b.dataset.drop) { ask(tx('Ye offline entry hata dein?', 'Remove this offline entry?'), { danger: true, ok: tx('Hatao', 'Remove') }).then(function (ok) { if (ok) { saveQueue(queue().filter(function (x) { return x.id !== b.dataset.drop; })); tabs.main(); } }); return; }
    if (b && b.dataset.retry) { saveQueue(queue().map(function (x) { if (x.id === b.dataset.retry) x.error = ''; return x; })); flushQueue().then(tabs.main); return; }
    if (!t) return;
    var m = t.dataset.m;
    if (m === 'ctx') openContext();
    else if (m === 'users') screens.users();
    else if (m === 'hard') hardRefresh();
    else if (m === 'prefresh') phoneRefresh();
    else if (m === 'pclear') ask(tx('Phone ka cache saaf karein?', 'Clear the cache on this phone? The app reloads with fresh data. Your login and unsent saves stay.'), { ok: tx('Saaf karo', 'Clear cache') }).then(function (ok) { if (ok) clearPhoneCache(); });
    else if (m === 'autofloor') { var on = autoFloorOn(); ask(on ? 'Turn auto floor off? Recorders will select the floor themselves.' : 'Turn auto floor on? The floor comes from the line (1–2 Ground, 3–4 First, 5–6 Second) and recorders cannot change it.', { ok: on ? 'Turn off' : 'Turn on' }).then(function (ok) { if (!ok) return; api('m.autoFloor', { on: !on }, { busy: true }).then(function () { return loadMasters(); }).then(function () { toast('Auto floor ' + (on ? 'off' : 'on'), 'ok'); tabs.main(); }).catch(function (er) { toast(er.message, 'bad'); }); }); }
    else if (m === 'notif') { if (SG.notify) { SG.notify.screen(); SG.sheet.onClose = function () { tabs.main(); }; } }
    else if (m === 'import') ask(tx('Import + cleanup background me chalayein? 1–2 minute me ho jayega.', 'Run import in the background? It takes 1–2 minutes.'), { ok: tx('Chalao', 'Run') }).then(function (ok) { if (!ok) return; toast(tx('Import chal raha hai… (lagbhag 30 sec)', 'Import running… (about 30 sec)'), '', 6000); api('admin.importNow', {}, { quiet: true }).then(function (d) { toast(d.running ? tx('Import pehle se chal raha hai — 2 min baad Refresh karo', 'Import is already running — try again in 2 min') : tx('Import ho gaya ✓', 'Import done ✓ — loading the new data'), 'ok', 8000); if (d.done && SG.pd) { SG.pd.dirty = true; SG.pd.load(true).catch(function () {}); } }).catch(function (er) { toast(er.message, 'bad', 9000); }); });
    else if (m === 'print') SG.printSrn();
    else if (m === 'staff') screens.staff();
    else if (m === 'endline') { remember('show_endline', recall('show_endline') === '1' ? '0' : '1'); tabs.main(); }
    else if (m === 'refresh') api('orders.refresh').then(function () { toast('Loading refresh ho gayi', 'ok'); invalidate(); }).catch(function (er) { toast(er.message, 'bad'); });
    else if (m === 'masters') loadMasters().then(function () { ensureLine(); toast('Masters reload ho gaye', 'ok'); }).catch(function (er) { toast(er.message, 'bad'); });
    else if (m === 'fullapp') { try { localStorage.setItem('sg_full', isMobile() ? '1' : '0'); } catch (e2) {} applyRoleNav(); tab(isMobile() ? 'main' : 'home'); }
    else if (m === 'logout') ask('Logout karein?', { ok: 'Logout', danger: true }).then(function (ok) { if (ok) logout(); });
  });

  // ---------- events ----------

  $('#btn-login').addEventListener('click', login);
  $('#in-pin').addEventListener('keydown', function (e) { if (e.key === 'Enter') login(); });
  $('#hdr-back').addEventListener('click', back);
  $('#hdr-ctx').addEventListener('click', function () { if (state.user && !nav.sub) openContext(); });
  $('#hdr-refresh').addEventListener('click', function () { if (isMobile()) { if (nav.sub) return; SG.pd.load(false, true).then(function () { toast('Updated', 'ok'); }).catch(function (e) { toast(e.message, 'bad'); }); } else hardRefresh(); });
  $('#hdr-bell').addEventListener('click', function () { if (SG.transferInbox) SG.transferInbox(); });
  function setBell(n) { var b = $('#hdr-bell'); b.hidden = !state.user; $('#bell-dot').hidden = !n; }
  $('#nav').addEventListener('click', function (e) { var b = e.target.closest('button[data-tab]'); if (b) tab(b.dataset.tab); });
  $('#att-dept').addEventListener('change', function () {
    att.dept = this.value; att.srn = ''; $('#att-inc-wrap').hidden = attType() === 'PACKING';
    if (att.moveFrom) { var fl = $('#att-floor'), lm = /^FAC666-Line\s*(\d+)\b/i.exec(att.dept), af = lm && autoFloorOn() ? ({ 1: 'Ground', 2: 'Ground', 3: 'First', 4: 'First', 5: 'Second', 6: 'Second' })[+lm[1]] || '' : ''; fl.disabled = !!af; if (af) fl.value = af; }
    if (att.moveFrom) { loadAttSrns(); updateAttTotals(); toast('Save par attendance ' + shortLine(att.dept) + ' par chali jayegi', '', 4000); return; }   // phone "Change": keep what is typed, only the line changes
    loadAttendance();
  });
  $('#att-cancel').addEventListener('click', cancelAttendance);
  $('#att-shift').addEventListener('change', function () { att.shift = this.value; loadAttendance(); });
  // one number for the whole shift: every role's hours follow it (a single role can still be changed below)
  $('#att-hours').addEventListener('change', function () {
    var h = Number(this.value); if (!(h > 0)) { this.value = shiftWorkHours(collectAttRows()); return; }
    h = Math.round(h * 2) / 2; this.value = h;
    $$('#att-rows select.att-hrs').forEach(function (sel) {
      if (![].some.call(sel.options, function (o) { return Number(o.value) === h; })) sel.insertAdjacentHTML('afterbegin', '<option value="' + h + '">' + h + '</option>');
      sel.value = String(h);
    });
    updateAttTotals();
  });
  $('#att-rows').addEventListener('input', function () { updateAttTotals(); renderQc(); });
  $('#att-rows').addEventListener('click', function (e) {
    var b = e.target.closest('.st-dec, .st-inc'); if (!b) return;
    var inp = $('.att-count', b.parentNode), v = Number(inp.value || 0) + (b.classList.contains('st-inc') ? 1 : -1);
    inp.value = v > 0 ? v : ''; updateAttTotals(); renderQc();
  });
  $('#btn-att-save').addEventListener('click', saveAttendance);

  // ---------- shared namespace ----------

  window.SG = {
    state: state, nav: nav, tabs: tabs, screens: screens, VERSION: VERSION,
    $: $, $$: $$, esc: esc, api: api, toast: toast, busy: busy, pill: pill, icon: icon,
    M: M, isManager: isManager, deptsFor: deptsFor, deptOptions: deptOptions, deptCategory: deptCategory, rolesForDept: rolesForDept, catLabel: catLabel,
    todayStr: todayStr, fmtDay: fmtDay, nowHour: nowHour, isToday: isToday, slots: slots, slotDef: slotDef, slotStart: slotStart,
    lineCat: lineCat, hourlyType: hourlyType, lockedType: lockedType, remember: remember, recall: recall, isRecorder: isRecorder, isMobile: isMobile, build: BUILD, tx: tx, warm: warm, curTab: function () { return nav.sub ? '' : nav.tab; }, hourlyTarget: hourlyTarget, targetMp: targetMp, packTarget: packTarget,
    tab: tab, push: push, back: back, refresh: refresh, home: home, invalidate: invalidate, invalidateAll: invalidateAll, loadToday: loadToday, today: today,
    loadFactory: loadFactory, factoryData: factoryData, shortLine: shortLine, swr: swr, hardRefresh: hardRefresh, clearLocalCaches: clearLocalCaches,
    skipPop: function () { skipPop = true; }, isAdmin: isAdmin, sendToGroup: sendToGroup, waAttendanceText: waAttendanceText, offerGroup: offerGroup,
    invalidateStaff: function () { att.staff = null; }, ensureStaff: loadStaff,
    ask: ask, askText: askText, sendTransferToGroup: sendTransferToGroup, setBell: setBell,
    setLine: setLine, setDate: setDate, setFactory: setFactory, openContext: openContext, openAttendance: openAttendance, loadMasters: loadMasters
  };

  // ---------- boot ----------

  function boot() {
    try { history.replaceState({ tab: 'home' }, ''); } catch (e) {}
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
    renderQueueBadge();
    $$('.manager-only').forEach(function (el) { el.hidden = !isManager(); });
    $$('.admin-only').forEach(function (el) { el.hidden = !isAdmin(); });
    if (!API_URL) { showOnly('scr-login'); $('#login-msg').textContent = 'docs/config.js me API_URL set karo'; return; }
    if (state.token && state.user) {
      var shown = !!state.masters;
      if (shown) { ensureLine(); home(); }
      if (SG.notify) { SG.notify.openFromHash(); setTimeout(SG.notify.refresh, 3000); }
      var meAt = 0; try { meAt = Number(localStorage.getItem('sg_me_at') || 0); } catch (e) {}
      var meP = isMobile() && shown && Date.now() - meAt < 6 * 3600 * 1000 ? Promise.resolve({ user: state.user }) : api('me', {}, { quiet: true }).then(function (d) { try { localStorage.setItem('sg_me_at', String(Date.now())); } catch (e) {} return d; });
      meP.then(function (d) { if (d.token) { state.token = d.token; localStorage.setItem('sg_token', d.token); } setUser(d.user); return isMobile() && mastersFresh() ? null : loadMasters(); }).then(function () { ensureLine(); $$('.manager-only').forEach(function (el) { el.hidden = !isManager(); }); $$('.admin-only').forEach(function (el) { el.hidden = !isAdmin(); }); if (!nav.sub && !(shown && isMobile())) tab(nav.tab); else applyRoleNav(); flushQueue(); })
        .catch(function (e) { if (!state.masters || !/Network/.test(e.message || '')) logout(); });
    } else showOnly('scr-login');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else setTimeout(boot, 0);
})();
