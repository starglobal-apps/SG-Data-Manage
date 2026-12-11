// mrev.js — phone "Approve" tab (admin only): output the recorders saved, waiting for approval. Approve = approved and
// written to the main sheet at once; Reject asks a reason and the line goes back to that recorder's pending list.
// Data comes with the phone store (m.all -> rev), so it opens without loading.
(function () {
  'use strict';
  var S = window.SG, $ = S.$, esc = S.esc, api = S.api, state = S.state, toast = S.toast;
  var R = { items: [], busy: false };

  function apply(r) { R.items = r.items || []; badge(); render(); }
  function badge() {
    var b = $('#nav button[data-tab="mrev"]'); if (!b) return;
    var dot = b.querySelector('.nav-dot'), n = R.items.length;
    if (!n) { if (dot) dot.remove(); return; }
    if (!dot) { dot = document.createElement('i'); dot.className = 'nav-dot'; b.appendChild(dot); }
    dot.textContent = n;
  }
  S.revBadge = function (d) { if (d && d.rev && d.rev.items) { R.items = d.rev.items; badge(); } };
  S.tabs.mrev = function () {
    var d = S.pd.need();
    if (d && d.rev && d.rev.ok !== false) apply(d.rev);
    else if (d && d.rev) $('#mrev-body').innerHTML = '<div class="empty">' + esc(d.rev.message || 'Error') + '</div>';
    else $('#mrev-body').innerHTML = '<div class="empty">Loading…</div>';
  };
  S.pdRender.mrev = function () { var d = S.pd.get(); if (d && d.rev && d.rev.ok !== false) apply(d.rev); };
  S.pdFail.mrev = function (e) { $('#mrev-body').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; };

  function shLabel(sh) { return sh === 'OT' ? 'OT' : sh === 'Night' ? 'Night' : 'Shift'; }
  // yesterday's report to share once its output is approved; on Monday: last week's (Monday..Saturday)
  function pdrCard() {
    var wk = new Date().getDay() === 1 && S.pdrLastWeek, r = wk ? S.pdrLastWeek() : null;
    var d = new Date(); d.setDate(d.getDate() - 1);
    var y = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
    var left = R.items.filter(function (it) { return it.type === 'STITCH' && (wk ? it.date >= r.from && it.date <= r.to : it.date === y); }).length;
    var title = wk ? 'Weekly report · ' + S.fmtDay(r.from) + ' – ' + S.fmtDay(r.to) : 'Production output · ' + S.fmtDay(y);
    return '<div class="card pdr-cta ' + (left ? 'wait' : 'ready') + '"><div><b>' + esc(title) + '</b><span>' + (left ? left + ' output of ' + (wk ? 'that week' : 'that day') + ' still waiting — approve them first' : 'All output of ' + (wk ? 'that week' : 'that day') + ' approved — make the image and send it') + '</span></div>' +
      '<button class="btn small ' + (left ? 'ghost' : 'ok') + '" data-pdr="' + (wk ? r.to : y) + '"' + (wk ? ' data-pdrwk="1"' : '') + '>Open report</button></div>';
  }
  // an output already in the main sheet entered wrong (e.g. yesterday's on today's line): the admin corrects it here
  function fixBtn() { return '<button class="btn ghost fix-btn" data-fixout="1">✎ Correct an output already in the main sheet</button>'; }
  function ymdOf(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  var FX = { date: '', dept: '', lines: null, linesFor: '', rows: null, busy: '', err: '' };
  // the date's lines that have output in the main sheet -> pick one -> its rows
  function fxLoadLines() {
    FX.lines = null; FX.linesFor = FX.date; FX.dept = ''; FX.rows = null; FX.err = ''; FX.busy = 'lines'; fixSheet();
    var want = FX.date;
    S.api('m.sentRows', { factory: state.factory, date: want }, { quiet: true }).then(function (d) { if (FX.date === want) FX.lines = d.lines || []; })
      .catch(function (er) { FX.err = er.message; }).then(function () { if (FX.date === want) { FX.busy = ''; fixSheet(); } });
  }
  function fxLoadRows() {
    FX.rows = null; FX.err = ''; FX.busy = 'rows'; fixSheet();
    var want = FX.date + '|' + FX.dept;
    S.api('m.sentRows', { factory: state.factory, date: FX.date, dept: FX.dept }, { quiet: true }).then(function (d) { if (FX.date + '|' + FX.dept === want) FX.rows = d.rows || []; })
      .catch(function (er) { FX.err = er.message; }).then(function () { if (FX.date + '|' + FX.dept === want) { FX.busy = ''; fixSheet(); } });
  }
  function fixSheet() {
    if (!FX.date) { var y = new Date(); y.setDate(y.getDate() - 1); FX.date = ymdOf(y); }
    var lines = FX.lines || [];
    var html = '<div class="row"><div class="field small"><label>Date</label><input type="date" id="fx-date" value="' + esc(FX.date) + '" max="' + S.todayStr() + '"></div>' +
      '<div class="field"><label>Line' + (FX.lines ? ' · ' + lines.length + ' with output' : '') + '</label><select id="fx-dept"' + (FX.lines && lines.length ? '' : ' disabled') + '><option value="">' + (FX.busy === 'lines' ? 'Loading lines…' : FX.lines && !lines.length ? 'No output on this date' : '— select line —') + '</option>' +
        lines.map(function (l) { return '<option value="' + esc(l.dept) + '"' + (l.dept === FX.dept ? ' selected' : '') + '>' + esc(S.shortLine(l.dept)) + ' · ' + l.output + ' pcs</option>'; }).join('') + '</select></div></div>' +
      '<div id="fx-rows" style="margin-top:6px">' +
      (FX.err ? '<div class="hint" style="color:var(--bad)">' + esc(FX.err) + '</div>' : FX.busy === 'rows' ? '<div class="hint">Reading the main sheet…</div>' :
        !FX.dept || !FX.rows ? '<div class="hint">Only the lines that have output in the main sheet on this date are listed. The output can be changed here; the change is logged.</div>' :
        !FX.rows.length ? '<div class="empty">No output of this line on ' + esc(S.fmtDay(FX.date)) + ' in the main sheet</div>' :
        FX.rows.map(function (r, i) { return '<div class="card fx-row"><div><b>' + esc(r.srn) + '</b> · ' + (r.shift === 'Final' ? 'Shift' : 'OT') + '<small>MP ' + r.manpower + ' · ' + r.hours + ' hrs · sheet row ' + r.row + '</small></div>' +
          '<div class="fx-edit"><input type="number" inputmode="numeric" min="0" id="fx-q' + i + '" value="' + r.output + '"><button class="btn small primary" data-fxsave="' + i + '">Save</button></div>' +
          (FX.rows.findIndex(function (x) { return x.srn === r.srn && x.shift === r.shift; }) === i ? '<button class="btn small ghost fx-redo" data-fxredo="' + i + '">↻ Fill again from attendance now <small>manpower and hours as they are now (half day, absent, transfers)</small></button>' : '') + '</div>'; }).join('') +
        '<input id="fx-why" class="fx-why" placeholder="Reason (e.g. 15 Oct output was put on 16 Oct)" maxlength="200">') + '</div>';
    S.sheet.open('Correct output', html);
    if (FX.linesFor !== FX.date && !FX.busy) { fxLoadLines(); return; }
    var box = $('#sheet-content');
    box.onchange = function (e) {
      if (e.target.id === 'fx-date' && e.target.value) { FX.date = e.target.value; fxLoadLines(); }
      if (e.target.id === 'fx-dept') { FX.dept = e.target.value; if (FX.dept) fxLoadRows(); else { FX.rows = null; fixSheet(); } }
    };
    box.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.fxredo !== undefined) {
        var rr = FX.rows[+b.dataset.fxredo], grp = FX.rows.filter(function (x) { return x.srn === rr.srn && x.shift === rr.shift; }), why0 = (($('#fx-why') || {}).value || '').trim(), keep = { date: FX.date, dept: FX.dept };
        S.ask('Fill ' + S.shortLine(FX.dept) + ' · ' + S.fmtDay(FX.date) + ' · ' + rr.srn + ' again?\n\n' + grp.length + (grp.length > 1 ? ' rows' : ' row') + ' (' + grp.reduce(function (t, x) { return t + x.output; }, 0) + ' pcs) ' + (grp.length > 1 ? 'are' : 'is') + ' removed from the main sheet and the line goes back to Output → Pending. Fill the output there again: it takes the manpower and hours from the attendance as it is now, and after approval it goes to the main sheet again.',
          { ok: 'Yes, fill again', cancel: 'Cancel', danger: true }).then(function (ok) {
          if (!ok) { fixSheet(); return; }
          S.api('m.outRedo', { factory: state.factory, date: keep.date, dept: keep.dept, srn: rr.srn, shift: rr.shift, rows: grp.map(function (x) { return x.row; }), reason: why0 }, { quiet: true })
            .then(function () { S.toast(S.shortLine(keep.dept) + ' · ' + S.fmtDay(keep.date) + ' is back in Output → Pending — fill it again there', 'ok', 8000); FX.linesFor = ''; if (S.pd) { S.pd.dirty = true; S.pd.load(true).catch(function () {}); } fixSheet(); })
            .catch(function (er) { S.toast(er.message, 'bad', 7000); fixSheet(); });
        });
        return;
      }
      if (b.dataset.fxsave === undefined) return;
      var r = FX.rows[+b.dataset.fxsave], v = String(($('#fx-q' + b.dataset.fxsave) || {}).value).trim(), why = (($('#fx-why') || {}).value || '').trim();
      if (!/^\d+$/.test(v)) { S.toast('Pieces — whole number', 'bad'); return; }
      if (+v === r.output) { S.toast('Same as now — nothing to change', ''); return; }
      b.disabled = true;
      S.api('m.outFix', { factory: state.factory, date: FX.date, dept: FX.dept, row: r.row, srn: r.srn, old: r.output, output: +v, reason: why }, { quiet: true })
        .then(function (d) { S.toast(S.shortLine(FX.dept) + ' · ' + S.fmtDay(FX.date) + ': ' + d.from + ' → ' + d.to + ' pcs ✓', 'ok', 6000); var ln = (FX.lines || []).filter(function (x) { return x.dept === FX.dept; })[0]; if (ln) ln.output += d.to - d.from; r.output = d.to; fixSheet(); if (S.pd) { S.pd.dirty = true; S.pd.load(true).catch(function () {}); } })
        .catch(function (er) { S.toast(er.message, 'bad', 7000); b.disabled = false; });
    };
  }
  // quality photos waiting (mqa.js asks the server)
  function qaMount() { return S.qaRevCard ? '<div id="qa-rev-cta"></div>' : ''; }
  function qaFill() { var m = $('#qa-rev-cta'); if (m && S.qaRevCard) S.qaRevCard(m); }
  function render() {
    if (!R.items.length) { $('#mrev-body').innerHTML = qaMount() + pdrCard() + fixBtn() + '<div class="empty">✓ Nothing waiting for approval</div>'; qaFill(); return; }
    var html = qaMount() + pdrCard() + fixBtn() + '<button class="btn ok big" data-all="1" style="margin:0 0 10px">Approve all · ' + R.items.length + '</button>', last = '';
    R.items.forEach(function (it) {
      if (it.date !== last) { last = it.date; html += '<h2 class="mo-date">' + esc(S.fmtDay(it.date)) + '</h2>'; }
      var block = it.flags.filter(function (f) { return f.level === 'block'; }).length;
      html += '<div class="card rv-card">' +
        '<div class="rv-h"><b>' + esc(S.shortLine(it.dept)) + '</b> <em class="ot">' + shLabel(it.shift) + ' ' + esc(it.type === 'STITCH' ? 'output' : it.type.toLowerCase()) + '</em><span class="rv-q">' + it.qty + ' <small>pcs</small></span></div>' +
        '<div class="m">' + esc(it.srn) + (it.manpower ? ' · ' + it.manpower + ' people' : '') + (it.hours ? ' · ' + it.hours + ' hrs' : '') + (it.plan !== '' ? ' · plan ' + it.plan : '') + '</div>' +
        (it.reason ? '<div class="m" style="color:var(--text)">Reason: ' + esc(it.reason) + '</div>' : '') +
        '<div class="m">by ' + esc(it.by) + (it.at ? ' · ' + esc(String(it.at).slice(0, 16)) : '') + '</div>' +
        it.flags.map(function (f) { return '<div class="m rv-flag ' + f.level + '">⚠ ' + esc(f.msg) + '</div>'; }).join('') +
        (it.noFloor ? '<div class="rv-floor"><select data-floorsel="' + esc(it.dept) + '"><option value="">— floor of ' + esc(S.shortLine(it.dept)) + ' —</option>' + ['Ground', 'First', 'Second'].map(function (f) { return '<option>' + f + '</option>'; }).join('') + '</select><button class="btn small" data-setfloor="' + esc(it.dept) + '">Set floor</button></div>' : '') +
        '<div class="rv-acts four">' + (it.edit ? '<button class="btn small ghost" data-edit="' + esc(it.id) + '">Edit</button>' : '') + '<button class="btn small ghost" data-rv="' + esc(it.id) + '">Review</button><button class="btn small danger" data-rej="' + esc(it.id) + '">Reject</button><button class="btn small ok" data-ok="' + esc(it.id) + '"' + (block ? ' data-block="1"' : '') + '>Approve</button></div></div>';
    });
    $('#mrev-body').innerHTML = html; qaFill();
  }
  function decide(ids, decision, remark, reasons) {
    if (R.busy) return; R.busy = true;
    api('m.reviewDecide', { ids: ids, decision: decision, remark: remark || '', reasons: reasons || {} }, { busy: true })
      .then(function (r) {
        R.busy = false;
        R.items = R.items.filter(function (x) { return ids.indexOf(x.id) < 0; }); badge(); render();
        var msg = decision === 'approve' ? (r.sent || r.approved) + ' approved · in main sheet' : 'Sent back to the recorder';
        if (r.skipped && r.skipped.length) toast(msg + ' · skipped: ' + r.skipped.join('; '), 'bad', 9000);
        else if (r.sendError) toast('Approved, but main sheet not written: ' + r.sendError, 'bad', 9000);
        else toast(msg + ' ✓', 'ok');
        S.pd.dirty = true; S.pd.load(true).catch(function () {});
      })
      .catch(function (e) { R.busy = false; toast(e.message, 'bad', 7000); });
  }
  // ---- Review: "Making Output Report" of the line + SRN (main sheet days + output waiting here + loading challans).
  // More than one page (15 rows): the first row carries forward the older days. Output below plan: optional reason.
  function n(v) { return v === '' || v === null || v === undefined ? '' : (Math.round(+v * 10) / 10).toLocaleString('en-IN'); }
  function report(id) {
    S.sheet.open('Making Output Report', '<div class="empty">Loading report…</div>');
    api('m.reviewReport', { id: id }, { quiet: true }).then(function (r) { drawReport(r, id); })
      .catch(function (e) { $('#sheet-content').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }
  // Making Output Report table (Approve -> Review and the Report tab). mine: review rows the admin decides here (reason inputs)
  S.morTable = function (r, mine) {
    mine = mine || {}; var h = r.head;
    var cell = function (v, cls) { return '<td' + (cls ? ' class="' + cls + '"' : '') + '>' + v + '</td>'; };
    var html = '<div class="mor"><table class="mor-t"><tr><th colspan="2">Factory</th><td colspan="9">' + esc(h.factory) + '</td><th colspan="3">Incharge</th><td colspan="3">' + esc(h.incharge) + '</td></tr>' +
      '<tr><th colspan="2">SRN</th><td colspan="9">' + esc(h.srn) + '</td><th colspan="3">Supervisor</th><td colspan="3">' + esc(h.supervisor) + '</td></tr>' +
      '<tr><th colspan="2">Line</th><td colspan="9">' + esc(S.shortLine(h.line)) + '</td><th colspan="3">Junior supervisor</th><td colspan="3">' + esc(h.junior) + '</td></tr>' +
      '<tr class="mor-g"><th colspan="7">Output detail</th><th colspan="7">Manpower detail</th><th colspan="3">Loading details</th></tr>' +
      '<tr class="mor-h"><th>Date</th><th>Operation</th><th>Plan output</th><th>Actual output</th><th>Total act output</th><th>Variance (plan − actual)</th><th>Remark / reason</th>' +
      '<th>Operator</th><th>Helper</th><th>Paster</th><th>Endline QC</th><th>Thread cutter</th><th>Hand needle</th><th>Working hour</th><th>Challan no.</th><th>Loading qty</th><th>Total loading qty</th></tr>';
    if (r.carry) html += '<tr class="mor-cf">' + cell('') + cell('Carry forward (' + r.carry.days + ' days)') + cell(n(r.carry.plan)) + cell(n(r.carry.actual)) + cell(n(r.carry.total)) + cell(n(r.carry.variance)) + cell('') +
      cell('') + cell('') + cell('') + cell('') + cell('') + cell('') + cell('') + cell('') + cell(n(r.carry.load)) + cell(n(r.carry.loadTotal)) + '</tr>';
    r.rows.forEach(function (x) {
      var pend = x.id && mine[x.id], low = pend && x.plan !== '' && +x.actual < +x.plan;
      var why = low ? '<input class="mor-why" data-why="' + esc(x.id) + '" placeholder="Reason (optional)" value="' + esc(x.remark || '') + '">' : esc(x.remark || '');
      html += '<tr class="' + (pend ? 'mor-pend' : x.src === 'app' ? 'mor-app' : '') + '">' + cell(esc(x.date ? S.fmtDay(x.date) : '')) + cell(x.shift === 'OT' ? 'OT' : x.shift ? 'Shift' : '') +
        cell(n(x.plan)) + cell(x.src === 'loading' ? '' : n(x.actual)) + cell(n(x.total)) + cell(n(x.variance), x.variance > 0 ? 'bad' : '') + cell(why) +
        cell(n(x.op)) + cell(n(x.r1)) + cell(n(x.r2)) + cell(n(x.r4)) + cell(n(x.r3)) + cell(n(x.r5)) + cell(n(x.hours)) + cell(esc(x.challan || '')) + cell(n(x.load)) + cell(x.load ? n(x.loadTotal) : '') + '</tr>';
    });
    return html + '</table></div>';
  };
  function drawReport(r, id) {
    var mine = {}; R.items.forEach(function (x) { mine[x.id] = x; });
    var html = S.morTable(r, mine);
    html += '<p class="hint" style="margin:6px 0">Highlighted row = waiting for approval' + (r.rows.some(function (x) { return x.src === 'app' && !(x.id && mine[x.id]); }) ? ' · light rows = in the app, not in the main sheet yet' : '') + '</p>';
    if (mine[id]) html += '<div class="tr-acts"><button class="btn danger" data-rrej="' + esc(id) + '">Reject</button><button class="btn ok" data-rok="' + esc(id) + '">Approve</button></div>';
    $('#sheet-content').innerHTML = html;
    $('#sheet-content').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var reasons = {}; S.$$('.mor-why', $('#sheet-content')).forEach(function (i) { if (i.value.trim()) reasons[i.dataset.why] = i.value.trim(); });
      if (b.dataset.rok) {
        var it = mine[b.dataset.rok], block = it && it.flags.some(function (f) { return f.level === 'block'; });
        if (block) { S.askText('This has a loading alert. Why approve it?', { ok: 'Approve' }).then(function (v) { if (v) { S.sheet.close(); decide([b.dataset.rok], 'approve', v, reasons); } }); return; }
        S.sheet.close(); decide([b.dataset.rok], 'approve', '', reasons); return;
      }
      if (b.dataset.rrej) { var rid = b.dataset.rrej; S.askText('Reject reason (the recorder sees it):', { ok: 'Reject' }).then(function (v) { if (v) decide([rid], 'reject', v); }); }
    };
  }

  // ---- Edit: the admin changes anything (SRN, floor, pieces, hours, manpower per role, reason) and approves in one go
  var ROLES = ['Operator', 'Helper', 'Paster', 'Thread cutter', 'End Line Checker', 'Hand needle'];
  function editSheet(it) {
    var ed = it.edit || {}, roles = ed.roles || {}, srns = (ed.srns || []).slice(); if (it.srn && srns.indexOf(it.srn) < 0) srns.unshift(it.srn);
    var html = '<div class="m" style="margin:0 0 8px">' + esc(S.shortLine(it.dept)) + ' · ' + esc(S.fmtDay(it.date)) + ' · ' + esc(shLabel(it.shift)) + ' · by ' + esc(it.by) + '</div>' +
      '<div class="row"><div class="field"><label>SRN</label><select id="e-srn">' + srns.map(function (s) { return '<option' + (s === it.srn ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('') + '</select></div>' +
      '<div class="field small"><label>Floor</label><select id="e-floor"><option value="">—</option>' + ['Ground', 'First', 'Second'].map(function (f) { return '<option' + (f === it.floor ? ' selected' : '') + '>' + f + '</option>'; }).join('') + '</select></div></div>' +
      '<div class="row"><div class="field"><label>Pieces (output)</label><input id="e-out" type="number" inputmode="numeric" min="0" value="' + (ed.output || 0) + '"></div>' +
      '<div class="field small"><label>Working hours</label><input id="e-hrs" type="number" inputmode="decimal" min="1" max="14" step="0.5" value="' + (ed.hours || 8) + '"></div></div>' +
      '<label>Manpower <small class="muted">(changes go into the attendance too)</small></label><div class="e-roles">' + ROLES.map(function (r) { return '<div class="field"><label>' + esc(r) + '</label><input type="number" inputmode="numeric" min="0" data-erole="' + esc(r) + '" value="' + (roles[r] || 0) + '"></div>'; }).join('') + '</div>' +
      '<label>Reason <small class="muted">(optional)</small></label><textarea id="e-why" rows="2" maxlength="300">' + esc(it.reason || '') + '</textarea>' +
      '<button class="btn ok big" id="e-approve">Save & approve</button><button class="btn ghost big" id="e-save" style="margin-top:8px">Save only</button>';
    S.sheet.open('Edit · ' + S.shortLine(it.dept), html);
    $('#sheet-content').onclick = function (e) {
      var b = e.target.closest('button'); if (!b || (b.id !== 'e-approve' && b.id !== 'e-save')) return;
      var rolesOut = {}; S.$$('[data-erole]', $('#sheet-content')).forEach(function (i) { rolesOut[i.dataset.erole] = Number(i.value) || 0; });
      var payload = { id: it.id, srn: $('#e-srn').value, floor: $('#e-floor').value, output: Number($('#e-out').value), hours: Number($('#e-hrs').value), roles: rolesOut, reason: $('#e-why').value.trim(), approve: b.id === 'e-approve' };
      if (!payload.floor) { toast('Select the floor', 'bad'); return; }
      if (R.busy) return; R.busy = true;
      api('m.reviewEdit', payload, { busy: true }).then(function (r) {
        R.busy = false; S.sheet.close();
        var att = r.attError ? ' · attendance NOT updated: ' + r.attError : (r.attChanged ? ' · attendance updated too' : '');
        if (payload.approve) { R.items = R.items.filter(function (x) { return x.id !== it.id; }); badge(); render(); toast((r.skipped && r.skipped.length ? 'Saved · not approved: ' + r.skipped.join('; ') : (r.sendError ? 'Approved, but main sheet not written: ' + r.sendError : 'Saved & approved · in main sheet ✓')) + att, r.skipped && r.skipped.length || r.sendError || r.attError ? 'bad' : 'ok', 8000); }
        else { if (r.id) { it.id = r.id; R.items.forEach(function (x) { if (x.dept === it.dept && x.date === it.date && x.shift === it.shift) x.id = r.id; }); } toast('Saved ✓' + att, r.attError ? 'bad' : 'ok', 6000); }
        S.pd.dirty = true; S.pd.load(true).catch(function () {});
      }).catch(function (e2) { R.busy = false; toast(e2.message, 'bad', 7000); });
    };
  }

  $('#mrev-body').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.dataset.fixout) { FX.linesFor = ''; fixSheet(); return; }
    if (b.dataset.pdr) { if (S.openPdr) S.openPdr(b.dataset.pdr, b.dataset.pdrwk === '1'); return; }
    if (b.dataset.all) {
      var blocked = R.items.filter(function (x) { return x.flags.some(function (f) { return f.level === 'block'; }); }).length;
      S.ask('Approve all ' + R.items.length + ' and write them to the main sheet?' + (blocked ? ' (' + blocked + ' with a loading alert are approved too)' : ''), { ok: 'Approve all', cancel: 'Cancel' })
        .then(function (ok) { if (ok) decide(R.items.map(function (x) { return x.id; }), 'approve', blocked ? 'Approved all on phone' : ''); });
      return;
    }
    if (b.dataset.ok) {
      if (b.dataset.block) { S.askText('This has a loading alert. Why approve it?', { ok: 'Approve' }).then(function (v) { if (v) decide([b.dataset.ok], 'approve', v); }); return; }
      decide([b.dataset.ok], 'approve'); return;
    }
    if (b.dataset.setfloor) {
      var dept = b.dataset.setfloor, sel = $('#mrev-body select[data-floorsel="' + dept + '"]'), floor = sel ? sel.value : '';
      if (!floor) { toast('Select the floor first', 'bad'); return; }
      api('m.setFloor', { dept: dept, floor: floor }, { busy: true }).then(function (r) {
        R.items.forEach(function (x) { if (x.dept === dept) { x.noFloor = false; x.flags = x.flags.filter(function (f) { return !/Floor of this line/.test(f.msg); }); } });
        render(); toast(S.shortLine(dept) + ' → ' + r.floor + ' ✓ (saved for every day)', 'ok', 5000); S.pd.dirty = true; S.pd.load(true).catch(function () {});
      }).catch(function (e) { toast(e.message, 'bad', 7000); });
      return;
    }
    if (b.dataset.edit) { var ei = R.items.filter(function (x) { return x.id === b.dataset.edit; })[0]; if (ei) editSheet(ei); return; }
    if (b.dataset.rv) { report(b.dataset.rv); return; }
    if (b.dataset.rej) { S.askText('Reject reason (the recorder sees it):', { ok: 'Reject' }).then(function (v) { if (v) decide([b.dataset.rej], 'reject', v); }); }
  });
})();
