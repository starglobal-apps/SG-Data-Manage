// mday.js — phone "Yesterday" tab (user, 11 Dec 2026): the Daily Stitching Output Report of a date (yesterday by
// default, any date can be picked), incharge-wise: Supervisor · Line · SRN · day plan / actual / variance / % achieve
// and total till that date (plan / actual / variance / %). A Stitching Incharge sees only his lines; admin / manager
// every incharge. Data: m.pdr (the same numbers as Reports -> Production output). Read-only.
(function () {
  'use strict';
  var S = window.SG, $ = S.$, esc = S.esc, state = S.state, icon = S.icon;
  var D = { date: '', r: null, busy: false, err: '', kind: '' };
  // stitching report (m.pdr) or packing report (m.packDay, Packing Incharge); admin / manager can switch
  function kind() { var u = state.user || {}; if (u.role === 'Packing Incharge') return 'pack'; if (u.role === 'Admin' || u.role === 'Manager') return D.kind || 'stitch'; return 'stitch'; }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function yesterday() { var d = new Date(); d.setDate(d.getDate() - 1); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function dmy(s) { var p = String(s).split('-'); return p.length === 3 ? +p[2] + '-' + MON[+p[1] - 1] + '-' + p[0] : s; }
  function n(v) { return v === '' || v === null || v === undefined ? '–' : Math.round(+v).toLocaleString('en-IN'); }
  function pct(a, p) { return +p ? Math.round(+a * 100 / +p) + '%' : '–'; }
  function codeOf(s) { var m = String(s || '').match(/^([A-Z]{1,4}\d{3,})/i); return m ? m[1].toUpperCase() : ''; }

  // the incharges of the report as this user may see them: [{ name, lines: [...] }] (lines with output that day)
  function groups(r) {
    var u = state.user || {}, mine = u.role === 'Stitching Incharge' || u.role === 'Supervisor' ? codeOf(u.staff) : '';   // supervisor: his incharge's lines
    return (r.masters || []).map(function (m) {
      var lines = m.lines.filter(function (l) { return !l.endOnly && (+l.out || +l.planOut) && (!mine || l.mcode === mine); });
      var code = (lines[0] && lines[0].mcode) || '';
      return { name: (code ? code + '-' : '') + m.master, lines: lines };
    }).filter(function (g) { return g.lines.length; });
  }
  function table(g) {
    var t = { plan: 0, out: 0, ovPlan: 0, ovOut: 0 };
    var rows = g.lines.map(function (l) {
      t.plan += +l.planOut || 0; t.out += +l.out || 0; t.ovPlan += +l.ovPlan || 0; t.ovOut += +l.ovOut || 0;
      var v = (+l.out || 0) - (+l.planOut || 0), ov = (+l.ovOut || 0) - (+l.ovPlan || 0);
      return '<tr><td class="s">' + esc(l.supervisor || '') + '</td><td class="s">' + esc(l.dept) + '</td><td class="s">' + esc(l.srn) + '</td>' +
        '<td>' + n(l.planOut) + '</td><td>' + n(l.out) + '</td><td class="' + (v < 0 ? 'bad' : '') + '">' + (l.planOut ? n(v) : '–') + '</td><td>' + pct(l.out, l.planOut) + '</td>' +
        '<td>' + n(l.ovPlan) + '</td><td>' + n(l.ovOut) + '</td><td class="' + (ov < 0 ? 'bad' : '') + '">' + (l.ovPlan ? n(ov) : '–') + '</td><td>' + pct(l.ovOut, l.ovPlan) + '</td></tr>';
    }).join('');
    var tv = t.out - t.plan, tov = t.ovOut - t.ovPlan;
    return '<div class="dr-card"><div class="dr-top"><div class="dr-co">STAR GLOBAL</div><div class="dr-ti">DAILY STITCHING OUTPUT REPORT</div></div>' +
      '<div class="dr-info"><span><small>In-charge:</small> <b>' + esc(g.name) + '</b></span><span><small>Department:</small> <b>Stitching</b></span><span><small>Date:</small> <b>' + esc(dmy(D.date)) + '</b></span></div>' +
      '<div class="dr-tw"><table class="dr-t"><thead><tr><th colspan="3"></th><th colspan="4">Day · ' + esc(dmy(D.date)) + '</th><th colspan="4">Total till ' + esc(dmy(D.date)) + '</th></tr>' +
      '<tr><th class="s">Supervisor Name</th><th class="s">Line Code</th><th class="s">SRN</th><th>Plan Output</th><th>Actual Output</th><th>Variance</th><th>% Achieve</th><th>Total Plan Output</th><th>Total Actual Output</th><th>Variance</th><th>% Achieve</th></tr></thead>' +
      '<tbody>' + rows + '<tr class="dr-tot"><td class="s" colspan="3">TOTAL</td><td>' + n(t.plan) + '</td><td>' + n(t.out) + '</td><td class="' + (tv < 0 ? 'bad' : '') + '">' + n(tv) + '</td><td>' + pct(t.out, t.plan) + '</td>' +
      '<td>' + n(t.ovPlan) + '</td><td>' + n(t.ovOut) + '</td><td class="' + (tov < 0 ? 'bad' : '') + '">' + n(tov) + '</td><td>' + pct(t.ovOut, t.ovPlan) + '</td></tr></tbody></table></div></div>';
  }
  // packing: one row per SRN packed that date — plan from the packing bulletin (3600 × man-hours ÷ bulletin time), packed
  function packTotals(rows) { return rows.reduce(function (a, x) { a.plan += +x.plan || 0; a.packed += +x.packed || 0; a.ovPlan += +x.ovPlan || 0; a.ovPacked += +x.ovPacked || 0; return a; }, { plan: 0, packed: 0, ovPlan: 0, ovPacked: 0 }); }
  function packTable(r) {
    var t = packTotals(r.rows), cl = function (v) { return v < 0 ? 'bad' : ''; };
    var rows = r.rows.map(function (x) {
      var v = (+x.packed || 0) - (+x.plan || 0), ov = (+x.ovPacked || 0) - (+x.ovPlan || 0);
      return '<tr><td class="s">' + esc(x.floors) + '</td><td class="s">' + esc(x.srn) + (x.noSam ? ' <small style="color:#b45309">no packing bulletin</small>' : '') + '</td><td class="s">' + esc(x.item || '') + '</td>' +
        '<td>' + n(x.plan) + '</td><td>' + n(x.packed) + '</td><td class="' + cl(v) + '">' + (x.plan !== '' ? n(v) : '–') + '</td><td>' + pct(x.packed, x.plan) + '</td>' +
        '<td>' + n(x.ovPlan) + '</td><td>' + n(x.ovPacked) + '</td><td class="' + cl(ov) + '">' + (x.ovPlan !== '' ? n(ov) : '–') + '</td><td>' + pct(x.ovPacked, x.ovPlan) + '</td></tr>';
    }).join('');
    return '<div class="dr-card"><div class="dr-top"><div class="dr-co">STAR GLOBAL</div><div class="dr-ti">DAILY PACKING OUTPUT REPORT</div></div>' +
      '<div class="dr-info"><span><small>Department:</small> <b>Packing</b></span><span><small>Date:</small> <b>' + esc(dmy(D.date)) + '</b></span></div>' +
      '<div class="dr-tw"><table class="dr-t"><thead><tr><th colspan="3"></th><th colspan="4">Day · ' + esc(dmy(D.date)) + '</th><th colspan="4">Total till ' + esc(dmy(D.date)) + '</th></tr>' +
      '<tr><th class="s">Floor</th><th class="s">SRN</th><th class="s">Style</th><th>Plan Output</th><th>Packed</th><th>Variance</th><th>% Achieve</th><th>Total Plan</th><th>Total Packed</th><th>Variance</th><th>% Achieve</th></tr></thead>' +
      '<tbody>' + rows + '<tr class="dr-tot"><td class="s" colspan="3">TOTAL</td><td>' + n(t.plan) + '</td><td>' + n(t.packed) + '</td><td class="' + cl(t.packed - t.plan) + '">' + n(t.packed - t.plan) + '</td><td>' + pct(t.packed, t.plan) + '</td>' +
      '<td>' + n(t.ovPlan) + '</td><td>' + n(t.ovPacked) + '</td><td class="' + cl(t.ovPacked - t.ovPlan) + '">' + n(t.ovPacked - t.ovPlan) + '</td><td>' + pct(t.ovPacked, t.ovPlan) + '</td></tr></tbody></table></div></div>' +
      '<p class="hint" style="margin:6px 0">Plan = 3600 × man-hours of the bulletin roles ÷ packing bulletin time (as the Packing Output Report).</p>';
  }
  function packImage(r) {
    var t = packTotals(r.rows), red = function (v) { return v < 0 ? '#c81e1e' : ''; };
    var rows = r.rows.map(function (x) {
      var v = (+x.packed || 0) - (+x.plan || 0), ov = (+x.ovPacked || 0) - (+x.ovPlan || 0);
      return { colors: { 5: red(v), 9: red(ov) }, cells: [x.floors, x.srn, x.item || '', n(x.plan), n(x.packed), x.plan !== '' ? n(v) : '–', pct(x.packed, x.plan), n(x.ovPlan), n(x.ovPacked), x.ovPlan !== '' ? n(ov) : '–', pct(x.ovPacked, x.ovPlan)] };
    });
    rows.push({ fill: '#e5e7eb', bold: true, colors: { 5: red(t.packed - t.plan), 9: red(t.ovPacked - t.ovPlan) }, cells: ['TOTAL', '', '', n(t.plan), n(t.packed), n(t.packed - t.plan), pct(t.packed, t.plan), n(t.ovPlan), n(t.ovPacked), n(t.ovPacked - t.ovPlan), pct(t.ovPacked, t.ovPlan)] });
    return S.tableImage({
      title: 'DAILY PACKING OUTPUT REPORT', sub: 'STAR GLOBAL', info: [['Department', 'Packing'], ['Date', dmy(D.date)]],
      groups: [{ t: '', n: 3 }, { t: 'Day · ' + dmy(D.date), n: 4 }, { t: 'Total till ' + dmy(D.date), n: 4 }],
      cols: [{ t: 'Floor', w: 190, align: 'left' }, { t: 'SRN', w: 104, align: 'left' }, { t: 'Style', w: 200, align: 'left' }, { t: 'Plan Output', w: 84 }, { t: 'Packed', w: 84 }, { t: 'Variance', w: 80 }, { t: '% Achieve', w: 76 },
             { t: 'Total Plan', w: 90 }, { t: 'Total Packed', w: 90 }, { t: 'Variance', w: 84 }, { t: '% Achieve', w: 76 }],
      rows: rows,
    });
  }
  function render() {
    var u = state.user || {}, canSwitch = u.role === 'Admin' || u.role === 'Manager';
    var html = (canSwitch ? '<div class="seg mo-seg"><button data-mdk="stitch" class="' + (kind() === 'stitch' ? 'on' : '') + '">Stitching</button><button data-mdk="pack" class="' + (kind() === 'pack' ? 'on' : '') + '">Packing</button></div>' : '') +
      '<div class="card pa-top"><div class="field"><label>Date</label><input type="date" id="md-date" value="' + esc(D.date) + '" max="' + S.todayStr() + '"></div></div>';
    if (D.busy) html += '<div class="empty">Loading report…</div>';
    else if (D.err) html += '<div class="empty">' + esc(D.err) + '<br><button class="btn primary" data-mdre="1" style="margin-top:10px">Try again</button></div>';
    else if (D.r && D.r.kind === 'pack') {
      if (!D.r.rows.length) html += '<div class="empty">No packing on ' + esc(dmy(D.date)) + '</div>';
      else html += packTable(D.r) + '<div class="dr-acts"><button class="btn wa" data-mdwp="1">' + icon('wa') + ' Share image</button><button class="btn" data-mdpp="1">🖨 Print</button></div>';
    }
    else if (D.r) {
      var gs = groups(D.r);
      if (!gs.length) html += '<div class="empty">No stitching output on ' + esc(dmy(D.date)) + (state.user && state.user.staff ? ' for your lines' : '') + '</div>';
      gs.forEach(function (g, i) { html += table(g) + '<div class="dr-acts"><button class="btn wa" data-mdwa="' + i + '">' + icon('wa') + ' Share image</button><button class="btn" data-mdpr="' + i + '">🖨 Print</button></div>'; });
    }
    $('#mday-body').innerHTML = html;
  }
  function load() {
    D.busy = true; D.err = ''; render();
    var d = D.date, k = kind();
    S.api(k === 'pack' ? 'm.packDay' : 'm.pdr', { factory: state.factory, date: d }, { quiet: true })
      .then(function (r) { if (d !== D.date || k !== kind()) return; r.kind = k; D.r = r; D.busy = false; render(); })
      .catch(function (e) { if (d !== D.date) return; D.busy = false; D.err = e.message; render(); });
  }
  // shared / printed report: under the table a REASON REPORT to fill by hand — every row more than 30 pcs below its plan
  // (variance < -30): not achieved qty, reason 1-3 with impact qty, supervisor's sign; then in-charge / production manager sign
  var SHORT = 30;
  function withReasons(main, reasonRows, firstCols) {
    var cols = firstCols.concat([{ t: 'Not Achieved Output', w: 116 }, { t: 'Reason 1', w: 170 }, { t: 'Impact Qty', w: 70 }, { t: 'Reason 2', w: 170 }, { t: 'Impact Qty', w: 70 },
                                 { t: 'Reason 3', w: 170 }, { t: 'Impact Qty', w: 70 }, { t: 'Sign of Supervisor', w: 110 }]);
    var rs = reasonRows.length ? S.tableImage({ title: 'REASON REPORT', cols: cols, rowH: 64, rows: reasonRows.map(function (x) { return { colors: { [firstCols.length]: '#c81e1e' }, boldCols: [firstCols.length], cells: x.concat(['', '', '', '', '', '', '']) }; }) }) : null;
    var Z = 2, signH = 130 * Z, W = Math.max(main.width, rs ? rs.width : 0), H = main.height + (rs ? rs.height : 0) + signH;
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
    c.drawImage(main, 0, 0); if (rs) c.drawImage(rs, 0, main.height);
    var y = main.height + (rs ? rs.height : 0) + 70 * Z, pad = 24 * Z, half = W / 2;
    c.strokeStyle = '#111827'; c.lineWidth = 2;
    [[pad, half - 30 * Z, 'In-charge Sign'], [half + 30 * Z, W - pad, 'Production Manager Sign']].forEach(function (s) {
      c.beginPath(); c.moveTo(s[0], y); c.lineTo(s[1], y); c.stroke();
      c.fillStyle = '#111827'; c.font = '700 ' + (16 * Z) + 'px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'top'; c.fillText(s[2], (s[0] + s[1]) / 2, y + 10 * Z);
    });
    return cv;
  }
  function stitchShort(g) { return g.lines.filter(function (l) { return l.planOut !== '' && (+l.out || 0) - (+l.planOut || 0) < -SHORT; }).map(function (l) { return [l.supervisor || '', l.dept, l.srn, n((+l.planOut || 0) - (+l.out || 0))]; }); }
  function packShort(r) { return r.rows.filter(function (x) { return x.plan !== '' && (+x.packed || 0) - (+x.plan || 0) < -SHORT; }).map(function (x) { return [x.floors, x.srn, n((+x.plan || 0) - (+x.packed || 0))]; }); }
  function stitchSheet(g) { return withReasons(image(g), stitchShort(g), [{ t: 'Supervisor', w: 170, align: 'left' }, { t: 'Line', w: 210, align: 'left' }, { t: 'SRN', w: 104, align: 'left' }]); }
  function packSheet(r) { return withReasons(packImage(r), packShort(r), [{ t: 'Floor', w: 190, align: 'left' }, { t: 'SRN', w: 104, align: 'left' }]); }
  // print: the same sheet as an image on its own page
  function printCanvas(cv) {
    var area = document.getElementById('print-area');
    if (!area) { area = document.createElement('div'); area.id = 'print-area'; document.body.appendChild(area); }
    area.innerHTML = '<img src="' + cv.toDataURL('image/png') + '">';
    document.body.classList.add('printing');
    var done = function () { document.body.classList.remove('printing'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(function () { window.print(); setTimeout(done, 1500); }, 100);
  }
  // WhatsApp: the same report as an image
  function image(g) {
    var rows = g.lines.map(function (l) {
      var v = (+l.out || 0) - (+l.planOut || 0), ov = (+l.ovOut || 0) - (+l.ovPlan || 0);
      return { colors: { 5: v < 0 ? '#c81e1e' : '', 9: ov < 0 ? '#c81e1e' : '' }, cells: [l.supervisor || '', l.dept, l.srn, n(l.planOut), n(l.out), l.planOut ? n(v) : '–', pct(l.out, l.planOut), n(l.ovPlan), n(l.ovOut), l.ovPlan ? n(ov) : '–', pct(l.ovOut, l.ovPlan)] };
    });
    var t = g.lines.reduce(function (a, l) { a[0] += +l.planOut || 0; a[1] += +l.out || 0; a[2] += +l.ovPlan || 0; a[3] += +l.ovOut || 0; return a; }, [0, 0, 0, 0]);
    rows.push({ fill: '#e5e7eb', bold: true, colors: { 5: t[1] - t[0] < 0 ? '#c81e1e' : '', 9: t[3] - t[2] < 0 ? '#c81e1e' : '' }, cells: ['TOTAL', '', '', n(t[0]), n(t[1]), n(t[1] - t[0]), pct(t[1], t[0]), n(t[2]), n(t[3]), n(t[3] - t[2]), pct(t[3], t[2])] });
    return S.tableImage({
      title: 'DAILY STITCHING OUTPUT REPORT', sub: 'STAR GLOBAL',
      info: [['In-charge', g.name], ['Date', dmy(D.date)], ['Department', 'Stitching']],
      groups: [{ t: '', n: 3 }, { t: 'Day · ' + dmy(D.date), n: 4 }, { t: 'Total till ' + dmy(D.date), n: 4 }],
      cols: [{ t: 'Supervisor Name', w: 170, align: 'left' }, { t: 'Line Code', w: 210, align: 'left' }, { t: 'SRN', w: 104, align: 'left' }, { t: 'Plan Output', w: 84 }, { t: 'Actual Output', w: 84 }, { t: 'Variance', w: 80 }, { t: '% Achieve', w: 76 },
             { t: 'Total Plan', w: 90 }, { t: 'Total Actual', w: 90 }, { t: 'Variance', w: 84 }, { t: '% Achieve', w: 76 }],
      rows: rows,
    });
  }
  S.tabs.mday = function () { if (!D.date) D.date = yesterday(); if (!D.r || D.r.kind !== kind() || D.r.factory !== String(state.factory).replace(/^FAC/i, '')) load(); else render(); };
  $('#tab-mday').addEventListener('change', function (e) { if (e.target.id === 'md-date') { var v = e.target.value; if (v && v <= S.todayStr()) { D.date = v; load(); } else e.target.value = D.date; } });
  $('#tab-mday').addEventListener('click', function (e) {
    if (e.target.closest('[data-mdre]')) { load(); return; }
    var kb = e.target.closest('[data-mdk]'); if (kb) { D.kind = kb.dataset.mdk; D.r = null; load(); return; }
    if (e.target.closest('[data-mdwp]') && D.r && D.r.kind === 'pack') { S.shareImage('Daily Packing Output Report', packSheet(D.r), 'DailyPacking_FAC' + D.r.factory + '_' + D.date + '.png'); return; }
    if (e.target.closest('[data-mdpp]') && D.r && D.r.kind === 'pack') { printCanvas(packSheet(D.r)); return; }
    var pb = e.target.closest('[data-mdpr]'); if (pb && D.r) { var pg = groups(D.r)[+pb.dataset.mdpr]; if (pg) printCanvas(stitchSheet(pg)); return; }
    var b = e.target.closest('[data-mdwa]'); if (!b || !D.r) return;
    var g = groups(D.r)[+b.dataset.mdwa]; if (g) S.shareImage('Daily Stitching Output Report', stitchSheet(g), 'DailyStitching_' + g.name.replace(/[^A-Za-z0-9]+/g, '') + '_' + D.date + '.png');
  });
})();
