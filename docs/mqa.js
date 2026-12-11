// mqa.js — phone "Quality" tab (user, 11 Dec 2026): Quality Incharge / Supervisor see the quality work due (End Line
// Checkers of each line, Checkers of each packing floor: attendance hours not yet entered), send the photos of the FTR /
// DHU sheets, and follow them: AI reading → waiting for the admin → approved / sent back. The admin reviews in a full
// screen (Approve tab → Quality photos): photos, issues, W/H against attendance, every cell editable, Approve / Reject.
// Server: cloudflare/src/qa.js (photos + AI), gas/Quality.js (due, draft, checks, rows into the QMS sheets).
(function () {
  'use strict';
  var S = window.SG, $ = S.$, $$ = S.$$, esc = S.esc, api = S.api, state = S.state, toast = S.toast;
  var Q = { home: null, type: 'quality', date: '', files: [], sending: null, timer: 0, err: '' };
  var V = { id: '', it: null, draft: null, issues: [], photos: {}, show: 0, zoom: false, list: null };
  var TYPE = { endline: 'Endline', final: 'Final', quality: 'Endline + Final' };
  var ST = { Uploading: 'Sending photos…', Queued: 'In the queue for the AI', Reading: 'AI is reading…', Ready: 'Waiting for admin approval', Saving: 'Saving…',
             Approved: 'Approved ✓', Rejected: 'Sent back', 'Read failed': 'AI could not read' };
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function ymd(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function yesterday() { var d = new Date(); d.setDate(d.getDate() - 1); if (d.getDay() === 0) d.setDate(d.getDate() - 1); return ymd(d); }
  function dmy(s) { var p = String(s || '').split('-'); return p.length === 3 ? +p[2] + ' ' + MON[+p[1] - 1] : s; }
  function hrs(v) { v = Math.round((+v || 0) * 100) / 100; return v + ' h'; }
  function when(t) { var d = new Date(+t); return d.getDate() + ' ' + MON[d.getMonth()] + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function busyItems(items) { return (items || []).some(function (x) { return x.status === 'Queued' || x.status === 'Reading' || x.status === 'Saving'; }); }

  // ---------- the tab ----------
  S.tabs.mqa = function () { if (!Q.date) Q.date = yesterday(); render(); load(); };
  function load(quiet) {
    clearTimeout(Q.timer);
    return api('qa.home', { factory: state.factory }, { quiet: true, silent: !!quiet }).then(function (r) {
      Q.home = r; Q.err = ''; if (S.curTab() === 'mqa') render();
      if (busyItems(r.items)) Q.timer = setTimeout(function () { if (S.curTab() === 'mqa') load(true); }, 8000);
    }).catch(function (e) { Q.err = e.message; if (S.curTab() === 'mqa') render(); });
  }
  function render() {
    var b = $('#mqa-body'); if (!b) return;
    var h = Q.home, html = sendCard();
    if (!h) html += '<div class="empty">' + (Q.err ? esc(Q.err) : 'Loading…') + '</div>';
    else {
      html += itemsCard(h.items || [], h.canReview);
      html += dueCard((h.due && h.due.items) || []);
    }
    b.innerHTML = html;
  }
  function sendCard() {
    var sending = Q.sending;
    return '<div class="card qa-send"><div class="qa-h">Send quality sheets</div>' +
      '<div class="seg qa-type">' + ['quality', 'endline', 'final'].map(function (t) { return '<button data-qtype="' + t + '" class="' + (Q.type === t ? 'on' : '') + '">' + TYPE[t] + '</button>'; }).join('') + '</div>' +
      '<label class="qa-l">Date of the sheets</label><input type="date" id="qa-date" value="' + esc(Q.date) + '" max="' + esc(S.todayStr()) + '">' +
      '<label class="qa-l">Photos of the FTR master + DHU sheets (up to 20)</label>' +
      '<label class="btn ghost qa-pick"><input type="file" id="qa-files" accept="image/*" multiple hidden>📷 ' + (Q.files.length ? Q.files.length + ' photo(s) chosen — add more' : 'Take / choose photos') + '</label>' +
      (Q.files.length ? '<div class="qa-thumbs">' + Q.files.map(function (f, i) { return '<span class="qa-th"><img src="' + f.url + '" alt=""><button data-qrm="' + i + '">✕</button><i>' + (i + 1) + '</i></span>'; }).join('') + '</div>' : '') +
      (sending ? '<div class="qa-prog">' + esc(sending) + '</div>' : '') +
      '<button class="btn primary big" data-qsend="1"' + (Q.files.length && !sending ? '' : ' disabled') + '>Send for AI entry</button>' +
      '<p class="hint">The AI reads the sheets and sends the entry to the admin for approval. Clear, straight photos read best.</p></div>';
  }
  function itemsCard(items, canReview, title) {
    var mine = items.filter(function (x) { return canReview || x.byId === (state.user || {}).user_id; }).slice(0, 30);
    if (!mine.length) return '';
    return '<h2 class="mo-date">' + esc(title || 'Sent') + '</h2>' + mine.map(function (x) {
      var cls = x.status === 'Approved' ? 'ok' : x.status === 'Rejected' || x.status === 'Read failed' ? 'bad' : x.status === 'Ready' ? 'wait' : 'run';
      var acts = '';
      if (canReview && x.status === 'Ready') acts += '<button class="btn small ok" data-qopen="' + esc(x.id) + '">Review</button>';
      if (x.status === 'Read failed' || x.status === 'Rejected') acts += '<button class="btn small ghost" data-qretry="' + esc(x.id) + '">Read again</button>';
      if (x.status !== 'Approved' && x.status !== 'Saving' && x.status !== 'Reading') acts += '<button class="btn small danger" data-qdel="' + esc(x.id) + '">Delete</button>';
      return '<div class="card qa-item ' + cls + '"><div class="qa-ih"><b>' + esc(TYPE[x.type] || x.type) + ' · ' + esc(dmy(x.date)) + '</b><span class="qa-st">' + esc(ST[x.status] || x.status) + '</span></div>' +
        '<div class="m">' + x.nimg + ' photo(s)' + (x.rows ? ' · ' + x.rows + ' rows · ' + x.defects + ' defects' : '') + (canReview ? ' · by ' + esc(x.by) : '') + ' · ' + esc(when(x.at)) + '</div>' +
        (x.status === 'Ready' && (x.blocks || x.musts) ? '<div class="m rv-flag block">⚠ ' + (x.blocks) + ' issue(s) to check</div>' : '') +
        (x.err ? '<div class="m rv-flag block">' + esc(x.err) + '</div>' : '') +
        (x.result ? '<div class="m">' + (x.status === 'Rejected' ? 'Reason: ' : '') + esc(x.result) + (x.revBy ? ' — ' + esc(x.revBy) : '') + '</div>' : '') +
        (acts ? '<div class="qa-acts">' + acts + '</div>' : '') + '</div>';
    }).join('');
  }
  function dueCard(items) {
    var open = items.filter(function (x) { return !x.isDone; });
    var fl = (Q.home && Q.home.due && Q.home.due.floors) || [];
    var html = '<h2 class="mo-date">Work due <span>' + (open.length ? open.length + ' open' : '') + '</span></h2>' + (fl.length ? '<div class="qa-dd" style="margin-top:0">Your floor: ' + esc(fl.join(', ')) + '</div>' : '');
    if (!items.length) return html + '<div class="empty">No QC attendance in the last days</div>';
    if (!open.length) return html + '<div class="empty">✓ All QC hours of the last days are entered</div>';
    var last = '';
    open.forEach(function (x) {
      if (x.date !== last) { last = x.date; html += '<div class="qa-dd">' + esc(S.fmtDay(x.date)) + (x.late ? ' <em class="late">late</em>' : '') + '</div>'; }
      var mp = (x.mpF || 0) + (x.mpO ? ' + ' + x.mpO + ' OT' : '');
      html += '<button type="button" class="qa-due" data-qdue="' + esc(x.date) + '|' + esc(x.module) + '"><span class="b"><b>' + esc(x.module === 'endline' ? S.shortLine(x.label) : x.label) + '</b>' +
        '<small>' + (x.module === 'endline' ? 'End Line Checker' : 'Final checker') + ' · ' + mp + ' people · ' + hrs(x.att) + (x.done ? ' · entered ' + hrs(x.done) : '') + '</small></span>' +
        '<span class="v">' + hrs(x.left) + '<small>open</small></span></button>';
    });
    return html;
  }

  // photos: made smaller on the phone (long side 1800 px, JPEG) — one per call, so the server never gets one big body
  function shrink(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 1800, w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        var q = 0.8, b64 = c.toDataURL('image/jpeg', q).split(',')[1];
        while (b64.length > 1800000 && q > 0.4) { q -= 0.15; b64 = c.toDataURL('image/jpeg', q).split(',')[1]; }
        resolve(b64);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Could not open a photo')); };
      img.src = url;
    });
  }
  function send() {
    if (!Q.files.length || Q.sending) return;
    var files = Q.files.slice(), id = '', n = 0;
    var step = function (msg) { Q.sending = msg; render(); };
    step('Starting…');
    api('qa.new', { type: Q.type, date: Q.date, factory: state.factory }, { quiet: true }).then(function (r) {
      id = r.id;
      var next = function () {
        if (n >= files.length) return api('qa.go', { id: id, count: files.length }, { quiet: true });
        step('Sending photo ' + (n + 1) + ' of ' + files.length + '…');
        return shrink(files[n].file).then(function (b64) {
          var tryOnce = function (left) { return api('qa.img', { id: id, n: n + 1, b64: b64, mime: 'image/jpeg' }, { quiet: true, silent: true }).catch(function (e) { if (left > 0) return tryOnce(left - 1); throw e; }); };
          return tryOnce(2);
        }).then(function () { n++; return next(); });
      };
      return next();
    }).then(function () {
      Q.files.forEach(function (f) { URL.revokeObjectURL(f.url); }); Q.files = []; Q.sending = null;
      toast('Sent — the AI is reading it', 'ok'); load();
    }).catch(function (e) {
      Q.sending = null; render();
      toast((id ? 'Stopped at photo ' + (n + 1) + ': ' : '') + e.message + (id ? ' — press Send again' : ''), 'bad', 6000);
      if (id) api('qa.del', { id: id }, { quiet: true, silent: true }).catch(function () {});
    });
  }
  var body = function () { return $('#mqa-body'); };
  document.addEventListener('click', function (e) {
    if (!body() || !body().contains(e.target)) return;
    var t = e.target.closest('[data-qtype]'); if (t) { Q.type = t.dataset.qtype; render(); return; }
    t = e.target.closest('[data-qrm]'); if (t) { var f = Q.files.splice(+t.dataset.qrm, 1)[0]; if (f) URL.revokeObjectURL(f.url); render(); return; }
    if (e.target.closest('[data-qsend]')) { send(); return; }
    t = e.target.closest('[data-qdue]'); if (t) { var p = t.dataset.qdue.split('|'); Q.date = p[0]; window.scrollTo(0, 0); render(); toast('Date set to ' + S.fmtDay(p[0]) + ' — add the photos', ''); return; }
    t = e.target.closest('[data-qopen]'); if (t) { openReview(t.dataset.qopen); return; }
    t = e.target.closest('[data-qretry]'); if (t) { api('qa.retry', { id: t.dataset.qretry }, { quiet: true }).then(function () { toast('The AI reads it again', 'ok'); load(); }).catch(function (er) { toast(er.message, 'bad'); }); return; }
    t = e.target.closest('[data-qdel]'); if (t) { var id = t.dataset.qdel; S.ask('Delete this upload and its photos?', { ok: 'Delete', danger: true }).then(function (y) { if (y) api('qa.del', { id: id }, { quiet: true }).then(function () { load(); }).catch(function (er) { toast(er.message, 'bad'); }); }); }
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'qa-date') { Q.date = e.target.value; return; }
    if (e.target.id === 'qa-files') {
      Array.prototype.forEach.call(e.target.files || [], function (f) { if (Q.files.length < 20 && /^image\//.test(f.type)) Q.files.push({ file: f, url: URL.createObjectURL(f) }); });
      if ((e.target.files || []).length + Q.files.length > 20) toast('At most 20 photos at a time', 'bad');
      e.target.value = ''; render();
    }
  });

  // ---------- admin: list + review (full screen) ----------
  S.qaRevCard = function (mount) {   // Approve tab: how many quality uploads wait
    api('qa.list', {}, { quiet: true, silent: true }).then(function (r) {
      var ready = (r.items || []).filter(function (x) { return x.status === 'Ready'; }).length, run = (r.items || []).filter(function (x) { return x.status === 'Queued' || x.status === 'Reading'; }).length;
      if (!mount.isConnected) return;
      mount.innerHTML = ready || run ? '<button class="card pdr-cta ' + (ready ? 'wait' : 'ready') + ' qa-cta" data-qalist="1"><div><b>Quality photos (AI entry)</b><span>' + (ready ? ready + ' waiting for approval' : '') + (ready && run ? ' · ' : '') + (run ? run + ' being read' : '') + '</span></div><span class="btn small ' + (ready ? 'ok' : 'ghost') + '">Open</span></button>' : '';
    }).catch(function () {});
  };
  document.addEventListener('click', function (e) { if (e.target.closest('[data-qalist]')) openList(); });
  function openList() {
    V.id = ''; S.push('qa', 'Quality photos');
    $('#qa-body').innerHTML = '<div class="empty">Loading…</div>';
    api('qa.list', {}, { quiet: true }).then(function (r) {
      V.list = r.items || [];
      var ready = V.list.filter(function (x) { return x.status === 'Ready'; }), other = V.list.filter(function (x) { return x.status !== 'Ready'; }).slice(0, 20);
      $('#qa-body').innerHTML = (ready.length ? '' : '<div class="empty">✓ Nothing waiting for approval</div>') + itemsCard(ready, true, 'Waiting for approval') + itemsCard(other, true, 'Recent');
    }).catch(function (e) { $('#qa-body').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }
  function openReview(id) {
    V.id = id; V.photos = {}; V.show = 0; V.zoom = false;
    S.push('qa', 'Quality entry');
    $('#qa-body').innerHTML = '<div class="empty">Loading…</div>';
    api('qa.get', { id: id }, { quiet: true }).then(function (r) { V.it = r.item; V.draft = r.draft; V.issues = r.issues || []; drawReview(); showPhoto(1); })
      .catch(function (e) { $('#qa-body').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }
  function showPhoto(n) {
    V.show = n;
    if (V.photos[n]) { drawPhoto(); return; }
    drawPhoto();
    api('qa.photo', { id: V.id, n: n }, { quiet: true, silent: true }).then(function (r) { V.photos[n] = 'data:' + r.mime + ';base64,' + r.b64; if (V.show === n) drawPhoto(); }).catch(function (e) { toast(e.message, 'bad'); });
  }
  function drawPhoto() {
    var box = $('#qa-photo'); if (!box) return;
    $$('[data-qph]').forEach(function (b) { b.classList.toggle('on', +b.dataset.qph === V.show); });
    box.className = 'qa-photo' + (V.zoom ? ' zoom' : '');
    box.innerHTML = V.photos[V.show] ? '<img src="' + V.photos[V.show] + '" alt="photo ' + V.show + '">' : '<div class="empty">Loading photo ' + V.show + '…</div>';
  }
  function cell(path, val, cls, opt) {
    opt = opt || {};
    if (opt.list) return '<select data-qp="' + path + '" class="' + cls + '">' + opt.list.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(val) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
    return '<input data-qp="' + path + '" class="' + cls + '" value="' + esc(val === undefined || val === null ? '' : val) + '"' + (opt.num ? ' inputmode="decimal"' : '') + (opt.ro ? ' readonly' : '') + '>';
  }
  function flag(x, f) { return (x.uns || []).indexOf(f) >= 0 ? 'uns' : (x.chg || []).indexOf(f) >= 0 ? 'chg' : ''; }
  function drawReview() {
    var d = V.draft || { parts: {} }, it = V.it || {};
    var html = '<div class="card"><div class="qa-ih"><b>' + esc(TYPE[it.type] || it.type) + ' · by ' + esc(it.by) + '</b><span class="qa-st">' + esc(ST[it.status] || it.status) + '</span></div>' +
      '<label class="qa-l">Date of the sheets</label><input type="date" data-qd="want" value="' + esc(d.want || d.date || '') + '"></div>';
    html += '<div class="qa-phs">' + Array.apply(null, { length: it.nimg || 0 }).map(function (_, i) { return '<button data-qph="' + (i + 1) + '" class="' + (V.show === i + 1 ? 'on' : '') + '">Photo ' + (i + 1) + '</button>'; }).join('') +
      '<button data-qzoom="1">' + (V.zoom ? 'Fit' : 'Zoom') + '</button></div><div id="qa-photo" class="qa-photo"></div>';
    var order = { block: 0, warn: 1, ok: 2 };
    html += '<div class="card qa-iss">' + (V.issues.length ? V.issues.slice().sort(function (a, b) { return order[a.lvl] - order[b.lvl]; }).map(function (x) { return '<div class="rv-flag ' + (x.lvl === 'ok' ? 'okk' : x.lvl) + '">' + (x.lvl === 'ok' ? '✓ ' : '⚠ ') + esc(x.msg) + (x.must ? ' <b>(must fix)</b>' : '') + '</div>'; }).join('') : '<div class="rv-flag okk">✓ No issue found</div>') + '</div>';
    ['endline', 'final'].forEach(function (m) {
      var p = (d.parts || {})[m] || {}, rows = p.rows || [], defs = p.defects || [];
      if (!rows.length && !defs.length) return;
      html += '<h2 class="mo-date">' + (m === 'endline' ? 'Endline QC' : 'Final QC') + ' <span>' + rows.length + ' rows</span></h2>';
      (p.match || []).forEach(function (mb) { html += '<div class="qa-mt ' + (mb.ok ? 'ok' : 'no') + '"><b>' + esc(mb.label) + '</b> entry ' + hrs(mb.got) + ' · attendance open ' + hrs(mb.left) + (mb.done ? ' (entered ' + hrs(mb.done) + ')' : '') + '</div>'; });
      var sheets = [];
      rows.forEach(function (r) { if (sheets.indexOf(r.sheet) < 0) sheets.push(r.sheet); });
      defs.forEach(function (x) { if (sheets.indexOf(x.sheet) < 0) sheets.push(x.sheet); });
      sheets.forEach(function (sh) {
        html += '<div class="card qa-sheet"><div class="qa-ih"><b>Sheet ' + esc(String(sh).replace(/^#/, '')) + '</b></div>';
        rows.forEach(function (r, i) {
          if (r.sheet !== sh) return;
          var P = m + '.rows.' + i + '.';
          html += '<div class="qa-row">' + (r.img ? '<button class="qa-img" data-qph="' + r.img + '">P' + r.img + '</button>' : '') + '<button class="qa-x" data-qrow="' + m + '.' + i + '">✕</button>' +
            '<div class="qa-g">' +
            '<label>Type' + cell(P + 'mod', r.mod || m, flag(r, 'mod'), { list: [['endline', 'Endline'], ['final', 'Final']] }) + '</label>' +
            '<label>SRN' + cell(P + 'srn', r.srn, flag(r, 'srn')) + '</label>' +
            '<label>Checker' + cell(P + 'checker', r.checker, flag(r, 'checker')) + '</label>' +
            '<label>Checker 2' + cell(P + 'checker2', r.checker2, flag(r, 'checker2')) + '</label>' +
            '<label>Floor' + cell(P + 'floor', r.floor, flag(r, 'floor')) + '</label>' +
            (m === 'endline' ? '<label>Line' + cell(P + 'line', r.line, flag(r, 'line')) + '</label>' : '<label>Line' + cell(P + 'line', r.line, '') + '</label>') +
            '<label>Style' + cell(P + 'style', r.style, flag(r, 'style')) + '</label>' +
            '<label>W/H' + cell(P + 'wh', r.wh, flag(r, 'wh'), { num: 1 }) + '</label>' +
            '<label>Check' + cell(P + 'total', r.total, flag(r, 'total'), { num: 1 }) + '</label>' +
            '<label>Pass' + cell(P + 'pass', r.pass, flag(r, 'pass'), { num: 1 }) + '</label>' +
            '<label>Fail' + cell(P + 'fail', Math.max(0, (+r.total || 0) - (+r.pass || 0)), 'ro', { ro: 1 }) + '</label></div></div>';
        });
        var dl = defs.map(function (x, i) { return [x, i]; }).filter(function (a) { return a[0].sheet === sh; });
        html += '<div class="qa-defs"><div class="qa-dh">Defects</div>' + dl.map(function (a) {
          var x = a[0], P = m + '.defects.' + a[1] + '.';
          return '<div class="qa-def">' + cell(P + 'srn', x.srn, flag(x, 'srn')) + cell(P + 'defect', x.defect, flag(x, 'defect')) + cell(P + 'qty', x.qty, flag(x, 'qty'), { num: 1 }) + '<button class="qa-x" data-qdefx="' + m + '.' + a[1] + '">✕</button></div>';
        }).join('') + '<button class="btn small ghost" data-qdefadd="' + m + '|' + esc(sh) + '">+ Defect</button></div></div>';
      });
    });
    html += '<div class="qa-bar"><button class="btn ghost" data-qcheck="1">Check again</button><button class="btn danger" data-qrej="1">Reject</button><button class="btn ok" data-qok="1">Approve</button></div>' +
      '<p class="hint">Yellow = not clear in the photo · blue = changed by the second reading / audit. Approve writes the rows to the quality sheets.</p>';
    $('#qa-body').innerHTML = html;
    drawPhoto();
  }
  function setPath(path, v) {
    var p = path.split('.'), node = V.draft.parts;
    for (var i = 0; i < p.length - 1; i++) node = node[/^\d+$/.test(p[i]) ? +p[i] : p[i]];
    var k = p[p.length - 1];
    node[k] = /^(wh|total|pass|qty)$/.test(k) ? (v === '' ? '' : +v || 0) : v;
    if (node.uns) node.uns = node.uns.filter(function (f) { return f !== k; });
  }
  function save(then) {
    return api('qa.save', { id: V.id, draft: V.draft }, { quiet: true }).then(function (r) { V.draft = r.draft; V.issues = r.issues || []; drawReview(); if (then) then(r); })
      .catch(function (e) { toast(e.message, 'bad'); });
  }
  function approve(force) {
    api('qa.approve', { id: V.id, draft: V.draft, force: !!force }, { quiet: true, busy: true }).then(function (r) {
      var n = r.rows || {};
      toast('Approved — Endline ' + (n.endline || 0) + ' · Final ' + (n.final || 0) + ' rows in the sheet', 'ok', 5000);
      openList();
    }).catch(function (e) {
      if (e.data && e.data.draft) { V.draft = e.data.draft; V.issues = e.data.issues || V.issues; drawReview(); }
      if (e.code === 'BLOCK') { S.ask(e.message + '. Approve anyway?', { ok: 'Approve anyway' }).then(function (y) { if (y) approve(true); }); return; }
      toast(e.message, 'bad', 6000);
    });
  }
  document.addEventListener('change', function (e) {
    var qb = $('#qa-body'); if (!qb || !qb.contains(e.target) || !V.draft) return;
    if (e.target.dataset.qd === 'want') { V.draft.want = V.draft.date = e.target.value; return; }
    var p = e.target.dataset.qp; if (!p) return;
    setPath(p, e.target.value);
    if (/\.(mod|total|pass)$/.test(p)) save();   // type moves the sheet; check / pass: the fail and the defects add up again
  });
  document.addEventListener('click', function (e) {
    var qb = $('#qa-body'); if (!qb || !qb.contains(e.target)) return;
    var t = e.target.closest('[data-qopen]'); if (t) { openReview(t.dataset.qopen); return; }
    t = e.target.closest('[data-qretry]'); if (t) { api('qa.retry', { id: t.dataset.qretry }, { quiet: true }).then(openList).catch(function (er) { toast(er.message, 'bad'); }); return; }
    t = e.target.closest('[data-qdel]'); if (t) { var did = t.dataset.qdel; S.ask('Delete this upload and its photos?', { ok: 'Delete', danger: true }).then(function (y) { if (y) api('qa.del', { id: did }, { quiet: true }).then(openList).catch(function (er) { toast(er.message, 'bad'); }); }); return; }
    if (!V.draft) return;
    t = e.target.closest('[data-qph]'); if (t) { showPhoto(+t.dataset.qph); var ph = $('#qa-photo'); if (ph) ph.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
    if (e.target.closest('[data-qzoom]')) { V.zoom = !V.zoom; e.target.textContent = V.zoom ? 'Fit' : 'Zoom'; drawPhoto(); return; }
    t = e.target.closest('[data-qrow]'); if (t) { var a = t.dataset.qrow.split('.'); V.draft.parts[a[0]].rows.splice(+a[1], 1); save(); return; }
    t = e.target.closest('[data-qdefx]'); if (t) { var b = t.dataset.qdefx.split('.'); V.draft.parts[b[0]].defects.splice(+b[1], 1); save(); return; }
    t = e.target.closest('[data-qdefadd]'); if (t) { var c = t.dataset.qdefadd.split('|'), pr = V.draft.parts[c[0]], r0 = (pr.rows || []).filter(function (r) { return r.sheet === c[1]; })[0] || {}; pr.defects = pr.defects || []; pr.defects.push({ sheet: c[1], srn: r0.srn || '', defect: '', qty: 0, uns: [], chg: [] }); drawReview(); return; }
    if (e.target.closest('[data-qcheck]')) { save(function () { toast('Checked again', 'ok'); }); return; }
    if (e.target.closest('[data-qok]')) { approve(false); return; }
    if (e.target.closest('[data-qrej]')) {
      S.askText('Why is it sent back? (the uploader sees this)', { ok: 'Reject', title: 'Reject' }).then(function (why) {
        if (!why) return;
        api('qa.reject', { id: V.id, reason: why }, { quiet: true }).then(function () { toast('Sent back', 'ok'); openList(); }).catch(function (er) { toast(er.message, 'bad'); });
      });
    }
  });
})();
