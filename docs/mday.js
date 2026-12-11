// mday.js — phone "Yesterday" tab (user, 11 Dec 2026): the Daily Stitching Output Report of a date (yesterday by
// default, any date can be picked), incharge-wise: Supervisor · Line · SRN · day plan / actual / variance / % achieve
// and total till that date (plan / actual / variance / %). A Stitching Incharge sees only his lines; admin / manager
// every incharge. Data: m.pdr (the same numbers as Reports -> Production output). Read-only.
(function () {
  'use strict';
  var S = window.SG, $ = S.$, esc = S.esc, state = S.state, icon = S.icon;
  var D = { date: '', r: null, busy: false, err: '' };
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
  function render() {
    var html = '<div class="card pa-top"><div class="field"><label>Date</label><input type="date" id="md-date" value="' + esc(D.date) + '" max="' + S.todayStr() + '"></div></div>';
    if (D.busy) html += '<div class="empty">Loading report…</div>';
    else if (D.err) html += '<div class="empty">' + esc(D.err) + '<br><button class="btn primary" data-mdre="1" style="margin-top:10px">Try again</button></div>';
    else if (D.r) {
      var gs = groups(D.r);
      if (!gs.length) html += '<div class="empty">No stitching output on ' + esc(dmy(D.date)) + (state.user && state.user.staff ? ' for your lines' : '') + '</div>';
      gs.forEach(function (g, i) { html += table(g) + '<button class="btn wa" data-mdwa="' + i + '" style="display:flex;align-items:center;justify-content:center;gap:8px;margin:6px 0 16px">' + icon('wa') + ' Share image</button>'; });
    }
    $('#mday-body').innerHTML = html;
  }
  function load() {
    D.busy = true; D.err = ''; render();
    var d = D.date;
    S.api('m.pdr', { factory: state.factory, date: d }, { quiet: true })
      .then(function (r) { if (d !== D.date) return; D.r = r; D.busy = false; render(); })
      .catch(function (e) { if (d !== D.date) return; D.busy = false; D.err = e.message; render(); });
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
      cols: [{ t: 'Supervisor Name', w: 170, align: 'left' }, { t: 'Line Code', w: 170, align: 'left' }, { t: 'SRN', w: 104, align: 'left' }, { t: 'Plan Output', w: 84 }, { t: 'Actual Output', w: 84 }, { t: 'Variance', w: 80 }, { t: '% Achieve', w: 76 },
             { t: 'Total Plan', w: 90 }, { t: 'Total Actual', w: 90 }, { t: 'Variance', w: 84 }, { t: '% Achieve', w: 76 }],
      rows: rows,
    });
  }
  S.tabs.mday = function () { if (!D.date) D.date = yesterday(); if (!D.r || D.r.factory !== String(state.factory).replace(/^FAC/i, '')) load(); else render(); };
  $('#tab-mday').addEventListener('change', function (e) { if (e.target.id === 'md-date') { var v = e.target.value; if (v && v <= S.todayStr()) { D.date = v; load(); } else e.target.value = D.date; } });
  $('#tab-mday').addEventListener('click', function (e) {
    if (e.target.closest('[data-mdre]')) { load(); return; }
    var b = e.target.closest('[data-mdwa]'); if (!b || !D.r) return;
    var g = groups(D.r)[+b.dataset.mdwa]; if (g) S.shareImage('Daily Stitching Output Report', image(g), 'DailyStitching_' + g.name.replace(/[^A-Za-z0-9]+/g, '') + '_' + D.date + '.png');
  });
})();
