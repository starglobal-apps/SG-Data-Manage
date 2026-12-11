// mobile.js — phone "Output" tab: only what is still to be filled. Every line / shift (from 29 Sep 2026) that has
// attendance — filled in the app or typed in the main sheet — but no stitching output yet, grouped by date. Once the
// output is saved (or found typed in the main sheet) the line drops off the list, so nothing is entered twice.
// Tap -> type the pieces; SRN, manpower and hours come by themselves; loading is checked while typing (more is allowed
// with an alert). Save = goes to the admin for review (day.submit); only after approval does it reach the main sheet.
// Stored in the shift's last slot (Day 5–6 PM, OT 9–10 PM) so Day Close / reports / PMS / Send to Final work unchanged.
(function () {
  'use strict';
  var S = window.SG, $ = S.$, esc = S.esc, api = S.api, state = S.state, toast = S.toast, icon = S.icon;
  var O = { groups: [], done: [], waiting: [], today: '', saving: false, loaded: false, view: 'pending', day: '', dayRows: null, dayErr: '' };
  function num(v) { var n = Number(v); return isNaN(n) ? 0 : n; }
  function pad(n) { return String(n).padStart(2, '0'); }
  function shLabel(sh) { return sh === 'OT' ? 'OT' : sh === 'Night' ? 'Night' : 'Shift'; }
  function shBadge(sh) { return '<em class="ot sh-' + esc(sh) + '">' + shLabel(sh) + ' output</em>'; }
  function total(l) { var t = 0; (l.entries || []).forEach(function (e) { t += num(e.total); }); return t; }
  function srnOpt(l, srn) { return (l.srns || []).filter(function (x) { return x.srn === srn; })[0] || null; }
  function statusText(st) { return st === 'Submitted' ? '⏳ Pending approval' : st === 'Approved' ? 'Approved' : st === 'Sent' ? '✓ In main sheet' : st === 'Rejected' ? 'Sent back by admin — fill again' : st; }

  // data comes from the phone store (phone.js): drawn at once, fetched only when missing / old / after a save
  function apply(r) {
    O.loaded = true; O.today = r.today || S.todayStr();
    var groups = (r.groups || []).map(function (g) { return { date: g.date, lines: g.lines.slice() }; }), waiting = (r.waiting || []).slice();
    S.pd.outbox().filter(function (it) { return it.kind === 'out'; }).forEach(function (it) {
      var same = function (l) { return l.date === it.date && l.dept === it.dept && l.shift === it.shift; };
      groups.forEach(function (g) { g.lines = g.lines.filter(function (l) { return !same(l); }); });
      waiting = waiting.filter(function (l) { return !same(l); });
      var m = it.line || {};
      waiting.unshift({ date: it.date, dept: it.dept, shift: it.shift, mp: m.mp || 0, mpBase: m.mpBase || 0, hours: m.hours || 0, entries: [{ srn: m.srn || it.payload.srn, total: m.qty || 0, other: 0 }], status: 'Outbox', ob: it });
    });
    O.groups = groups.filter(function (g) { return g.lines.length; }); O.waiting = waiting; O.done = r.done || [];
    render();
  }
  function fail(e) { $('#mout-body').innerHTML = '<div class="empty">' + esc(e.message) + '<br><button class="btn primary" data-reload="1" style="margin-top:10px">Try again</button></div>'; }
  S.tabs.mout = function () {
    var d = S.pd.need();
    if (d && d.out && d.out.ok !== false) apply(d.out);
    else if (d && d.out) fail(new Error(d.out.message || 'Error'));
    else $('#mout-body').innerHTML = '<div class="empty">Loading pending output…</div>';
  };
  S.pdRender.mout = function () { var d = S.pd.get(); if (d && d.out && d.out.ok !== false) apply(d.out); };
  S.pdFail.mout = fail;

  // today's shift output opens 30 min before the line's work ends (5:30 PM; whole line on half day: 12:30 PM)
  function hmNow() { var d = new Date(); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function hm12(hm) { var p = String(hm).split(':'), h = +p[0]; return (h % 12 || 12) + ':' + p[1] + (h >= 12 ? ' PM' : ' AM'); }
  // "Format" on a saved output: the same Making Output Report the admin sees in Approve -> Review (to copy into the paper format)
  function fmtBtns(l) {
    var seen = {}, list = (l.entries || []).map(function (e) { return e.srn; }).filter(function (s) { if (!s || seen[s]) return false; seen[s] = 1; return true; });
    if (!list.length) return '';
    return '<span class="mo-fmt">' + list.map(function (s) { return '<span class="btn small ghost" data-fmt="' + esc(l.dept + '|' + s) + '">📄 Format' + (list.length > 1 ? ' ' + esc(s) : '') + '</span>'; }).join('') + '</span>';
  }
  function openFormat(dept, srn) {
    S.sheet.open('Making Output Report', '<div class="empty">Loading format…</div>');
    S.api('m.srnReport', { factory: state.factory, srn: srn, dept: dept }, { quiet: true }).then(function (r) {
      if (!r.head || r.dept !== dept) { $('#sheet-content').innerHTML = '<div class="empty">No report found for ' + esc(S.shortLine(dept)) + ' · ' + esc(srn) + '</div>'; return; }
      var html = '<div class="rp-head"><b>' + esc(S.shortLine(dept)) + ' · ' + esc(srn) + '</b></div>' + S.morTable(r, {}) +
        '<p class="hint" style="margin:6px 0">Light rows = output in the app, waiting for approval / not in the main sheet yet.</p>' +
        (S.morImage ? '<button class="btn big wa" data-fmtwa="1" style="display:flex;align-items:center;justify-content:center;gap:8px">' + icon('wa') + ' Share image</button>' : '');
      $('#sheet-content').innerHTML = html;
      $('#sheet-content').onclick = function (e) {
        if (e.target.closest('[data-fmtwa]')) S.shareImage('Making Output Report', S.morImage(r), 'Making_' + S.shortLine(dept).replace(/[^A-Za-z0-9-]+/g, '') + '_' + srn + '_' + S.todayStr() + '.png');
      };
    }).catch(function (e) { $('#sheet-content').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }
  function card(l, gi, li) {
    if (l.opensAt && hmNow() < l.opensAt) return '<div class="mo-card lock early"><span class="b"><span class="nm">' + esc(S.shortLine(l.dept)) + ' ' + shBadge(l.shift) + '</span>' +
      '<span class="s">' + esc(l.attSrn || ((l.srns || [])[0] || {}).srn || 'SRN') + ' · ' + l.mp + ' people · ' + l.hours + ' hrs</span><span class="st">🔒 Output opens at ' + hm12(l.opensAt) + '</span></span><span class="v"><small>locked</small></span></div>';
    return '<button type="button" class="mo-card" data-open="' + gi + '|' + li + '">' +
      '<span class="b"><span class="nm">' + esc(S.shortLine(l.dept)) + ' ' + shBadge(l.shift) + (l.fromSheet ? ' <em class="ot">sheet att.</em>' : '') + '</span>' +
      '<span class="s">' + esc(l.attSrn || ((l.srns || [])[0] || {}).srn || 'SRN') + ' · ' + l.mp + ' people' + (l.mp !== l.mpBase ? ' (morning ' + l.mpBase + ')' : '') + ' · ' + l.hours + ' hrs</span>' +
      (l.status === 'Rejected' ? '<span class="st" style="color:var(--bad)">' + esc(statusText(l.status)) + (l.remark ? ' · ' + esc(l.remark) : '') + '</span>' : '') + '</span>' +
      '<span class="v"><small>fill ›</small></span></button>';
  }
  // top switch: Pending (what is still to fill + waiting for the admin) · By date (who entered how much that day)
  function viewTabs() {
    return '<div class="seg mo-seg"><button data-view="pending" class="' + (O.view === 'pending' ? 'on' : '') + '">Pending</button><button data-view="day" class="' + (O.view === 'day' ? 'on' : '') + '">By date</button></div>';
  }
  function render() {
    if (O.view === 'day') { renderDay(); return; }
    var html = viewTabs(), n = 0;
    O.groups.forEach(function (g, gi) {
      html += '<h2 class="mo-date">' + (g.date === O.today ? 'Today · ' : '') + esc(S.fmtDay(g.date)) + ' <span>' + g.lines.length + ' pending</span></h2>';
      g.lines.forEach(function (l, li) { n++; html += card(l, gi, li); });
    });
    if (!n) html += '<div class="empty">✓ No output pending<br><span class="muted" style="font-size:13px">Lines with attendance show up here for output</span></div>';
    if (O.waiting.length) {
      html += '<h2 class="mo-date">Waiting for approval <span>' + O.waiting.length + '</span></h2>' + O.waiting.map(function (l, i) {
        var edit = l.status === 'Submitted', ob = l.ob;
        return '<' + (edit ? 'button type="button" data-wopen="' + i + '"' : 'div') + ' class="mo-card wait' + (edit ? '' : ' lock') + '"><span class="b"><span class="nm">' + esc(S.shortLine(l.dept)) + ' ' + shBadge(l.shift) + '</span><span class="s">' + esc(S.fmtDay(l.date)) + ' · ' + l.entries.map(function (e) { return esc(e.srn); }).join(', ') + ' · ' + l.mp + ' people</span>' +
          (ob ? (ob.state === 'failed' ? '<span class="ob-line bad"><span>⚠ Not saved' + (ob.error ? ' — ' + esc(ob.error) : '') + '</span><span class="btn small" data-resend="' + esc(ob.id) + '">Resend</span> <span class="btn small ghost" data-drop="' + esc(ob.id) + '">Remove</span></span>' : '<span class="ob-line"><span class="ob-spin"></span>Saving…</span>')
             : '<span class="st" style="color:var(--warn)">' + (l.status === 'Approved' ? 'Approved — going to main sheet' : '⏳ Pending approval · tap to edit') + '</span>' + fmtBtns(l)) + '</span><span class="v">' + total(l) + '<small>pcs</small></span></' + (edit ? 'button' : 'div') + '>';
      }).join('');
    }
    if (O.done.length) {
      var t = 0; O.done.forEach(function (l) { t += total(l); });
      html += '<h2 class="mo-date">Filled today <span>' + t + ' pcs</span></h2>' + O.done.map(function (l) {
        return '<div class="mo-card done lock"><span class="b"><span class="nm">' + esc(S.shortLine(l.dept)) + ' ' + shBadge(l.shift) + '</span><span class="s">' + l.entries.map(function (e) { return esc(e.srn); }).join(', ') + ' · ' + l.mp + ' people</span>' + (l.status ? '<span class="st">' + esc(statusText(l.status)) + '</span>' : '') + fmtBtns(l) + '</span><span class="v">' + total(l) + '<small>pcs</small></span></div>';
      }).join('');
      html += '<div class="sticky-bottom"><button class="btn big wa" data-wa="1" style="display:flex;align-items:center;justify-content:center;gap:8px">' + icon('wa') + ' Share today\'s output (image)</button></div>';
    }
    $('#mout-body').innerHTML = html;
  }

  // ---- By date: every line's output of the chosen date and who entered it (m.outDay, small call)
  function renderDay() {
    if (!O.day) O.day = S.todayStr();
    var html = viewTabs() + '<div class="card pa-top"><div class="field"><label>Date</label><input type="date" id="mo-day" value="' + esc(O.day) + '" max="' + S.todayStr() + '"></div></div>';
    if (O.dayErr) html += '<div class="empty">' + esc(O.dayErr) + '</div>';
    else if (!O.dayRows) html += '<div class="empty">Loading…</div>';
    else if (!O.dayRows.length) html += '<div class="empty">No output entered on this date</div>';
    else {
      var by = {}, grand = 0;
      O.dayRows.forEach(function (r) { (by[r.by || '—'] = by[r.by || '—'] || []).push(r); grand += r.qty || 0; });
      html += '<div class="mo-sum">' + O.dayRows.length + ' entries · <b>' + grand + ' pcs</b></div>';
      Object.keys(by).forEach(function (who) {
        var list = by[who], t = 0; list.forEach(function (r) { t += r.qty || 0; });
        html += '<h2 class="mo-date">' + esc(who) + ' <span>' + t + ' pcs</span></h2>' + list.map(function (r) {
          var st = r.status === 'Pending' ? '⚠ Output not entered' : r.status === 'Submitted' ? '⏳ Pending approval' : r.status === 'Sent' ? '✓ In main sheet' : r.status === 'Approved' ? 'Approved' : r.status === 'Rejected' ? 'Sent back' + (r.remark ? ': ' + r.remark : '') : r.status;
          var col = r.status === 'Rejected' || r.status === 'Pending' ? 'var(--bad)' : r.status === 'Submitted' || r.status === 'Not submitted' ? 'var(--warn)' : 'var(--ok)';
          return '<div class="mo-card lock"><span class="b"><span class="nm">' + esc(S.shortLine(r.dept)) + ' ' + shBadge(r.shift) + (r.type !== 'STITCH' ? ' <em class="ot">' + esc(r.type.toLowerCase()) + '</em>' : '') + '</span><span class="s">' + esc(r.srn) + '</span><span class="st" style="color:' + col + '">' + esc(st) + '</span></span><span class="v">' + (r.qty === null ? '—' : r.qty) + '<small>pcs</small></span></div>';
        }).join('');
      });
    }
    $('#mout-body').innerHTML = html;
  }
  function loadDay() {
    O.dayRows = null; O.dayErr = ''; renderDay();
    var d = O.day;
    api('m.outDay', { date: d, factory: state.factory }, { quiet: true })
      .then(function (r) { if (d !== O.day) return; O.dayRows = r.rows || []; if (O.view === 'day') renderDay(); })
      .catch(function (e) { if (d !== O.day) return; O.dayErr = e.message; if (O.view === 'day') renderDay(); });
  }

  // ---- one line + shift of a date: SRN dropdown (this line's loading), auto manpower/hours, qty, live loading check
  function openLine(l) {
    if (!l) return;
    var opts = l.srns || [], cur = l.entries[0] || { srn: l.attSrn || (opts[0] || {}).srn || '', total: 0, other: 0 };
    // sent back by the admin: the recorder may pick another SRN (one SRN, nothing filled hour-wise from the computer)
    var canSrn = l.status === 'Rejected' && l.entries.length === 1 && !num(cur.other), fixed = !!l.entries.length && !canSrn;
    var mpNote = l.events && l.events.length ? l.events.map(function (e) { return e.event === 'LINE_CLOSED' ? 'line closed ' + e.time : e.count + ' ' + e.role + ' ' + evLabel(e.event) + (e.time ? ' ' + e.time : ''); }).join(', ') : '';
    var html = '<div class="mo-info"><div><span>People</span><b>' + l.mp + '</b>' + (l.mp !== l.mpBase ? '<small>morning ' + l.mpBase + '</small>' : '') + '</div><div><span>Hours</span><b>' + l.hours + '</b></div><div><span>Date</span><b style="font-size:15px">' + esc(S.fmtDay(l.date)) + '</b></div></div>' +
      (mpNote ? '<div class="hint" style="margin:0 0 8px">Changes: ' + esc(mpNote) + '</div>' : '') +
      '<label>SRN</label><select id="mo-srn"' + (fixed ? ' disabled' : '') + '>' + (cur.srn && !srnOpt(l, cur.srn) ? '<option>' + esc(cur.srn) + '</option>' : '') + (opts.length ? '' : '<option value="">No loading found on this line</option>') +
        opts.map(function (o) { return '<option value="' + esc(o.srn) + '"' + (o.srn === cur.srn ? ' selected' : '') + '>' + esc(o.srn) + ' · ' + o.balance + ' left</option>'; }).join('') + '</select>' +
      '<div id="mo-load" class="mo-load"></div>' +
      '<label>Pieces made (' + shLabel(l.shift) + ' output)</label><input id="mo-qty" class="mo-big" type="number" inputmode="numeric" min="0" placeholder="0" value="' + (cur.total || '') + '">' +
      (cur.other ? '<div class="hint">' + cur.other + ' already filled hour-wise (from computer) — total cannot be less than this</div>' : '') +
      '<div id="mo-chk" class="mo-chk"></div>' +
      '<label>Reason <small class="muted">(optional — e.g. why output is low)</small></label><textarea id="mo-why" rows="2" maxlength="300" placeholder="e.g. machine breakdown 2 hrs, new style learning">' + esc(l.reason || '') + '</textarea>' +
      '<button class="btn primary big" id="mo-save">Save · send to admin</button>';
    S.sheet.open(S.shortLine(l.dept) + ' · ' + shLabel(l.shift) + ' output', html);
    var box = $('#sheet-content');
    function srnNow() { return fixed ? cur.srn : ($('#mo-srn') || {}).value || ''; }
    function check() {
      var srn = srnNow(), o = srnOpt(l, srn), q = num($('#mo-qty').value), delta = q - num(cur.total), info = $('#mo-load'), chk = $('#mo-chk');
      if (!o) { info.innerHTML = srn ? 'No loading of this SRN found on this line' : ''; chk.innerHTML = q && srn ? '<div class="warn">⚠ No loading found — it will save, admin gets an alert</div>' : ''; return { over: q > 0 ? q : 0 }; }
      info.innerHTML = 'Loading <b>' + o.limit + '</b> · made <b>' + o.used + '</b> · can still make <b>' + Math.max(0, o.balance + num(cur.total)) + '</b>';
      var over = delta - o.balance;
      chk.innerHTML = !q ? '' : over > 0 ? '<div class="warn">⚠ <b>' + over + '</b> more than loading. You can save, admin gets an alert.</div>' : '<div class="okk">✓ Within loading</div>';
      return { over: over > 0 ? over : 0 };
    }
    box.oninput = check; box.onchange = function (e) { if (e.target.id === 'mo-srn') check(); };
    check();
    setTimeout(function () { var q = $('#mo-qty'); if (q) q.focus(); }, 150);
    box.onclick = function (e) {
      if (!e.target.closest('#mo-save')) return;
      var srn = srnNow(), v = String($('#mo-qty').value).trim(), q = num(v);
      if (!v || !/^\d+$/.test(v)) { toast('Pieces made — enter a whole number', 'bad'); return; }
      if (q > 0 && !srn) { toast('Select SRN', 'bad'); return; }
      if (q < num(cur.other)) { toast(cur.other + ' already filled hour-wise from computer — total cannot be less than ' + cur.other, 'bad', 6000); return; }
      var why = ($('#mo-why') || {}).value || '';
      var c = check(), go = function () { saveLine(l, { srn: srn, oldSrn: canSrn && cur.srn !== srn ? cur.srn : '', qty: q, other: num(cur.other), allowOver: c.over > 0, reason: why.trim() }); };
      if (q === 0) { S.ask('Save 0 pieces for ' + S.shortLine(l.dept) + ' (' + shLabel(l.shift) + ')? It goes to the admin as no output.', { ok: 'Yes, 0 output', cancel: 'Cancel' }).then(function (ok) { if (ok) go(); }); return; }
      if (c.over > 0) S.ask(c.over + ' pcs more than loading. Save anyway? Admin gets an alert.', { ok: 'Yes, save', cancel: 'Let me fix it' }).then(function (ok) { if (ok) go(); });
      else go();
    };
  }
  function evLabel(k) { return { HALF_DAY: 'half day', LEFT_AT: 'left early', LATE_JOIN: 'came late', ABSENT: 'absent', EXTRA: 'extra', TRANSFER_OUT: 'transferred out', TRANSFER_IN: 'transferred in', LINE_CLOSED: 'line closed' }[k] || k; }

  // shown at once as "waiting for approval", sent in the background in one call (phone.js outbox, m.outSave);
  // a failed one stays there with Resend
  function saveLine(l, x) {
    S.pd.send('m.outSave', { date: l.date, factory: state.factory, dept: l.dept, shift: l.shift, slot: l.slot, srn: x.srn, qty: x.qty, other: x.other, floor: l.floor, allowOver: x.allowOver, reason: x.reason || '', oldSrn: x.oldSrn || '' },
              { kind: 'out', dept: l.dept, date: l.date, shift: l.shift, label: 'Output ' + x.qty + ' pcs', line: { mp: l.mp, mpBase: l.mpBase, hours: l.hours, srn: x.srn, qty: x.qty } });
    S.sheet.close();
    toast('Saved · ' + S.shortLine(l.dept) + ' sent for approval ✓', 'ok');
  }

  // ---- WhatsApp text for today's output (same plain style as the attendance message)
  function waOutputText() {
    var p = O.today.split('-'), mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+p[1] - 1];
    var out = ['Date:- ' + pad(+p[2]) + ' ' + mon + ' ' + p[0] + ' - FAC' + state.factory, 'Stitching Output', ''], grand = 0;
    O.done.forEach(function (l) {
      var t = total(l); if (!t) return; grand += t;
      out.push(S.shortLine(l.dept) + (l.shift !== 'Final' ? ' (' + l.shift + ')' : '') + ' - ' + l.entries.filter(function (e) { return e.total; }).map(function (e) { return e.srn; }).join(', '));
      out.push('Manpower ' + l.mp + (l.mp !== l.mpBase ? ' (morning ' + l.mpBase + ')' : ''));
      if (l.entries.length > 1) l.entries.forEach(function (e) { if (e.total) out.push(e.srn + ' - ' + e.total + ' pcs'); });
      out.push('Output ' + t + ' pcs');
      out.push('');
    });
    out.push('Total output ' + grand + ' pcs'); out.push('');
    out.push('- ' + (state.user.name || ''));
    return out.join('\n');
  }
  // ---- today's output as an image (WhatsApp group): one row per line / shift / SRN, total at the end
  function outputImage() {
    var p = O.today.split('-'), rows = [], grand = 0;
    O.done.forEach(function (l) {
      var t = total(l); if (!t) return; grand += t;
      var es = l.entries.filter(function (e) { return e.total; });
      es.forEach(function (e, i) {
        rows.push({ cells: [i ? '' : S.shortLine(l.dept), i ? '' : (l.shift === 'Final' ? 'Shift' : l.shift), e.srn, i ? '' : String(l.mp) + (l.mp !== l.mpBase ? ' (' + l.mpBase + ')' : ''), String(e.total)], boldCols: [4] });
      });
    });
    rows.push({ fill: '#f3f4f6', bold: true, cells: ['Total', '', '', '', String(grand)] });
    return S.tableImage({
      title: 'Stitching Output', sub: p[2] + '/' + p[1] + '/' + p[0] + ' · FAC' + state.factory,
      cols: [{ t: 'Line', w: 300, align: 'left' }, { t: 'Shift', w: 90 }, { t: 'SRN', w: 150 }, { t: 'Manpower', w: 130 }, { t: 'Output pcs', w: 130 }],
      rows: rows, foot: ['Total output ' + grand + ' pcs'], stamp: S.imgStamp()
    });
  }
  S.shareText = function (title, text) {
    S.sheet.open(title, '<pre class="wa-prev">' + esc(text) + '</pre>' +
      '<a class="btn big wa" id="wa-open" href="https://wa.me/?text=' + encodeURIComponent(text) + '" target="_blank" rel="noopener" style="display:flex;align-items:center;justify-content:center;gap:8px;text-decoration:none">' + icon('wa') + ' Send on WhatsApp</a>' +
      '<button class="btn ghost big" id="wa-copy">Copy text</button>');
    $('#sheet-content').onclick = function (e) {
      if (e.target.closest('#wa-copy')) { try { navigator.clipboard.writeText(text); toast('Copied', 'ok'); } catch (er) { toast('Could not copy', 'bad'); } }
      if (e.target.closest('#wa-open')) setTimeout(S.sheet.close, 300);
    };
  };

  $('#mout-body').addEventListener('change', function (ev) {
    if (ev.target.id === 'mo-day') { var v = ev.target.value; if (v && v <= S.todayStr()) { O.day = v; loadDay(); } else ev.target.value = O.day; }
  });
  $('#mout-body').addEventListener('click', function (ev) {
    var rs = ev.target.closest('[data-resend]'); if (rs) { S.pd.resend(rs.dataset.resend); toast('Sending again…', ''); return; }
    var fm = ev.target.closest('[data-fmt]'); if (fm) { ev.preventDefault(); var fp = fm.dataset.fmt.split('|'); openFormat(fp[0], fp[1]); return; }
    var dr = ev.target.closest('[data-drop]'); if (dr) { S.ask('Remove this unsaved output? The line goes back to pending.', { ok: 'Remove', cancel: 'Cancel', danger: true }).then(function (ok) { if (ok) S.pd.drop(dr.dataset.drop); }); return; }
    var b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.view) { O.view = b.dataset.view; if (O.view === 'day') loadDay(); else render(); return; }
    if (b.dataset.open) { var p = b.dataset.open.split('|'); openLine(O.groups[+p[0]] && O.groups[+p[0]].lines[+p[1]]); return; }
    if (b.dataset.wopen) { openLine(O.waiting[+b.dataset.wopen]); return; }
    if (b.dataset.wa) { if (!O.done.some(function (l) { return total(l); })) { toast('No output filled today yet', 'bad'); return; } S.shareImage('Send output to group', outputImage(), 'Output_FAC' + state.factory + '_' + O.today + '.png'); return; }
    if (b.dataset.reload) { $('#mout-body').innerHTML = '<div class="empty">Loading…</div>'; S.pd.load(false, true).catch(fail); return; }
  });
})();
