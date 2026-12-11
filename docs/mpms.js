// mpms.js — phone "PMS" tab: every unshipped SRN of the factory with loading · stitching · endline pass · pack · unloading · shipped,
// so the recorder can see how much is left before filling output. Read-only.
(function () {
  'use strict';
  var S = window.SG, $ = S.$, esc = S.esc, api = S.api, state = S.state;
  var P = { rows: null, q: '', fac: '', found: [], fq: '' };

  // data comes from the phone store (phone.js): drawn at once, fetched only when missing / old / after a save
  // incharges (user, 11 Dec 2026): Stitching Incharge -> his lines, each line's unshipped SRNs (loading, output,
  // endline pass, final check pass); Packing Incharge -> every unshipped SRN (loading, making, endline, final, packed).
  // Admin / manager: a "View" select (normal / packing / any incharge) to see what they see. Data: m.pmsIn (in m.all for incharges).
  function role() { return (state.user && state.user.role) || ''; }
  // a supervisor tied to an incharge sees what his incharge sees
  function inView() { return P.as || (role() === 'Stitching Incharge' || (role() === 'Supervisor' && state.user.staff) ? 'stitch' : role() === 'Packing Incharge' ? 'pack' : ''); }
  function apply(r) {
    var d = S.pd.get();
    if (!P.as && inView() && d && d.pmsIn && d.pmsIn.ok !== false) P.inc = d.pmsIn;
    var a = document.activeElement, typing = a && a.id === 'pm-q', pos = typing ? a.selectionStart : 0;
    P.rows = r.rows || []; P.err = r.unloadError || ''; S.srnNames = r.names || P.rows.map(function (x) { return x.srn; }); S.srnRows = P.rows; render();
    if (typing) { var i = $('#pm-q'); i.focus(); try { i.setSelectionRange(pos, pos); } catch (e) {} }
  }
  function fail(e) { $('#mpms-body').innerHTML = '<div class="empty">' + esc(e.message) + '<br><button class="btn primary" data-reload="1" style="margin-top:10px">Try again</button></div>'; }
  S.tabs.mpms = function () {
    var d = S.pd.need();
    if (d && d.pms && d.pms.ok !== false) apply(d.pms);
    else if (d && d.pms) fail(new Error(d.pms.message || 'Error'));
    else $('#mpms-body').innerHTML = '<div class="empty">Loading PMS data…</div>';
  };
  S.pdRender.mpms = function () { var d = S.pd.get(); if (d && d.pms && d.pms.ok !== false) apply(d.pms); };
  S.pdFail.mpms = fail;

  function n(v) { return (Math.round(+v || 0)).toLocaleString('en-IN'); }
  function cell(label, v, warn) { return '<span class="pm-c' + (warn ? ' warn' : '') + '"><small>' + label + '</small><b>' + n(v) + '</b></span>'; }
  // share of the loading that reached each step: a thin bar under the numbers
  function bar(r) { var base = Math.max(+r.loading || 0, +r.order || 0); if (!base) return ''; var w = function (v) { return Math.max(0, Math.min(100, Math.round((+v || 0) * 100 / base))); };
    return '<div class="pm-bar"><i style="width:' + w(r.stitched) + '%"></i><i class="pk" style="width:' + w(r.packed) + '%"></i><i class="sh" style="width:' + w(r.shipped) + '%"></i></div>'; }

  function viewSelect() {
    if (!S.isManager || !S.isManager()) return '';
    if (!P.incList && !P.incAsked) {   // the incharges, once (small call)
      P.incAsked = true;
      S.api('m.pmsIn', { factory: state.factory }, { quiet: true, silent: true }).then(function (r) { P.incList = r.incharges || []; var sel = $('#pm-view'); if (sel) { if (inView()) renderIn(); else render(); } }).catch(function () { P.incAsked = false; });
    }
    var list = (P.incList || []), cur = P.as === 'stitch' ? 'c:' + (P.code || '') : P.as === 'pack' ? 'pack' : '';
    return '<div class="field" style="margin:0 0 8px"><label>View</label><select id="pm-view"><option value="">All SRN (normal)</option><option value="pack"' + (cur === 'pack' ? ' selected' : '') + '>Packing incharge (SRN-wise + final)</option>' +
      list.map(function (x) { return '<option value="c:' + esc(x.code) + '"' + (cur === 'c:' + x.code ? ' selected' : '') + '>Stitching · ' + esc(x.name) + ' (' + x.lines + ' lines)</option>'; }).join('') + '</select></div>';
  }
  var qn = function (v) { v = +v; return !v ? '–' : v >= 100000 ? (Math.round(v / 1000) / 100) + 'L' : n(v); };
  function renderIn() {
    var I = P.inc, mode = inView(), html = viewSelect();
    if (!I) { $('#mpms-body').innerHTML = html + '<div class="empty">Loading…</div>'; return; }
    var td = function (v, bad) { return '<td class="' + (bad ? 'bad' : '') + (+v ? '' : ' z') + '">' + qn(v) + '</td>'; };
    if (mode === 'stitch') {
      // SRN wise (default): each SRN over all his lines; Line wise: each SRN split by line, with the line's supervisor(s)
      // and what each made. Order: newest SRN first, A before B (0644A, 0644B, 0622A, 0622B) (user, 11 Dec 2026)
      var by = {}, order = [];
      I.lines.forEach(function (l) { l.srns.forEach(function (r) {
        var o = by[r.srn]; if (!o) { o = by[r.srn] = { srn: r.srn, style: r.style, loading: 0, output: 0, endPass: 0, finalPass: 0, lines: [] }; order.push(r.srn); }
        o.loading += +r.loading || 0; o.output += +r.output || 0; o.endPass += +r.endPass || 0; o.finalPass += +r.finalPass || 0;
        o.lines.push({ dept: l.dept, sup: l.supervisor, r: r });
      }); });
      var key = function (srn) { var m = /^SRN0*(\d+)([A-Z]*)$/i.exec(srn) || [0, 0, srn]; return [+m[1], m[2]]; };
      order.sort(function (a, b) { var x = key(a), y = key(b); return y[0] - x[0] || String(x[1]).localeCompare(String(y[1])); });
      var nm = function (v) { return String(v || '').replace(/^[A-Z]{1,4}\d{3,}\s*-\s*/i, ''); };
      var mode2 = P.inMode || 'srn';
      html += '<div class="seg mo-seg"><button data-inm="srn" class="' + (mode2 === 'srn' ? 'on' : '') + '">SRN wise</button><button data-inm="line" class="' + (mode2 === 'line' ? 'on' : '') + '">Line wise</button></div>';
      html += '<div class="pm-sub">' + esc(I.name || 'Incharge') + ' · ' + I.lines.length + ' lines · ' + order.length + ' unshipped SRN · Out = making output · End / Final = check pass</div>';
      if (!I.lines.length) html += '<div class="empty">No line found for ' + esc(I.name || 'this incharge') + '<br><span class="muted" style="font-size:12.5px">Lines come from the main stitching sheet (MASTER NAME) and the attendance of the last days</span></div>';
      else if (!order.length) html += '<div class="empty">No unshipped SRN loaded on his lines</div>';
      else if (mode2 === 'srn') {
        html += '<div class="pm-tw"><table class="pm-t"><thead><tr><th class="s">SRN</th><th>Load</th><th>Out</th><th>End</th><th>Final</th><th>Bal</th></tr></thead><tbody>' + order.map(function (srn) {
          var r = by[srn], ln = r.lines.map(function (x) { return S.shortLine(x.dept).replace(/^Line\s*/i, 'L'); }).join(' · ');
          return '<tr data-rep="' + esc(r.srn) + '"><td class="s"><b>' + esc(r.srn.replace(/^SRN/, '')) + '</b>' + (r.style ? '<small>' + esc(r.style) + '</small>' : '') + '<small class="ct">' + esc(ln) + '</small></td>' +
            td(r.loading) + td(r.output, r.output > r.loading) + td(r.endPass, r.endPass > r.output) + td(r.finalPass, r.finalPass > r.endPass) + td(r.loading - r.output, r.loading - r.output < 0) + '</tr>';
        }).join('') + '</tbody></table></div>';
      } else {
        order.forEach(function (srn) {
          var g = by[srn];
          html += '<h2 class="mo-date">' + esc(srn) + (g.style ? ' <span>' + esc(g.style) + '</span>' : '') + '</h2>';
          html += '<div class="pm-tw"><table class="pm-t pm-tl"><thead><tr><th class="s">Line</th><th>Load</th><th>Out</th><th>End</th><th>Final</th><th>Bal</th><th class="sp">Supervisor</th></tr></thead><tbody>' + g.lines.map(function (x) {
            var r = x.r, sups = (r.sups || []).filter(function (u) { return u.name !== '—'; });
            var sp = sups.length > 1 ? sups.map(function (u) { return esc(u.name) + ' <i>' + qn(u.out) + '</i>'; }).join('<br>') : esc(sups.length ? sups[0].name : nm(x.sup));
            return '<tr data-rep="' + esc(srn) + '"><td class="s"><b>' + esc(S.shortLine(x.dept).replace(/^Line\s*/i, 'L')) + '</b></td>' +
              td(r.loading) + td(r.output, r.output > r.loading) + td(r.endPass, r.endPass > r.output) + td(r.finalPass, r.finalPass > r.endPass) + td(r.loading - r.output, r.loading - r.output < 0) +
              '<td class="sp">' + sp + '</td></tr>';
          }).join('') + '<tr class="tot"><td class="s"><b>Total</b></td>' + td(g.loading) + td(g.output) + td(g.endPass) + td(g.finalPass) + td(g.loading - g.output, g.loading - g.output < 0) + '<td class="sp"></td></tr></tbody></table></div>';
        });
      }
    } else {
      var q = P.q.trim().toUpperCase(), rows = I.srns.filter(function (r) { return !q || (r.srn + ' ' + r.style).toUpperCase().indexOf(q) >= 0; });
      html += '<input id="pm-q" class="pm-q" type="search" inputmode="search" placeholder="Search SRN / style" value="' + esc(P.q) + '">';
      html += '<div class="pm-sub">' + rows.length + ' unshipped SRN · Making = stitching output · End / Final = check pass</div>';
      html += '<div class="pm-tw"><table class="pm-t"><thead><tr><th class="s">SRN</th><th>Load</th><th>Making</th><th>End</th><th>Final</th><th>Pack</th></tr></thead><tbody>' + rows.slice(0, 400).map(function (r) {
        return '<tr data-rep="' + esc(r.srn) + '"><td class="s"><b>' + esc(r.srn.replace(/^SRN/, '')) + '</b>' + (r.order ? '<small class="oq">' + n(r.order) + ' pcs</small>' : '') + (r.style ? '<small>' + esc(r.style) + '</small>' : '') + '</td>' +
          td(r.loading) + td(r.output, r.output > r.loading) + td(r.endPass, r.endPass > r.output) + td(r.finalPass, r.finalPass > r.endPass) + td(r.packed, r.packed > (r.finalPass || r.endPass)) + '</tr>';
      }).join('') + '</tbody></table></div>';
    }
    html += '<p class="pm-note">L = lakh · red = more than the step before it · tap a row for its day-wise report</p>';
    $('#mpms-body').innerHTML = html;
    var inp = $('#pm-q');
    if (inp) inp.addEventListener('input', function () { P.q = inp.value; var pos = inp.selectionStart; renderIn(); var i2 = $('#pm-q'); i2.focus(); try { i2.setSelectionRange(pos, pos); } catch (e) {} });
  }
  // admin / manager: what an incharge sees (asked from the server on demand)
  function loadAs(code, mode) {
    P.as = mode; P.code = code || ''; P.inc = null; renderIn();
    S.api('m.pmsIn', { factory: state.factory, code: code || '' }, { quiet: true }).then(function (r) { P.inc = r; if (r.incharges && r.incharges.length) P.incList = r.incharges; if (P.as) renderIn(); else render(); })
      .catch(function (e) { $('#mpms-body').innerHTML = viewSelect() + '<div class="empty">' + esc(e.message) + '</div>'; });
  }
  function render() {
    if (inView()) { renderIn(); return; }
    var q = P.q.trim().toUpperCase();
    var rows = P.rows.filter(function (r) { return !q || (r.srn + ' ' + r.style + ' ' + r.buyer).toUpperCase().indexOf(q) >= 0; });
    // a search also brings shipped SRNs (from the server), after the open ones
    if (q && P.fq === q) P.found.forEach(function (f) { if (!rows.some(function (r) { return r.srn === f.srn; })) rows.push(f); });
    var html = viewSelect() + '<input id="pm-q" class="pm-q" type="search" inputmode="search" placeholder="Search SRN (e.g. 630) / style" value="' + esc(P.q) + '">';
    html += '<div class="pm-sub">' + (q ? rows.length + ' found' + (P.fq !== q && q.length >= 2 ? ' · looking in shipped…' : '') : P.rows.length + ' open SRN (not shipped) · search finds shipped ones too') + (P.err ? ' · <span style="color:var(--bad)">unloading not available</span>' : '') + '</div>';
    if (!rows.length) html += '<div class="empty">' + (q ? (P.fq === q ? 'No SRN found' : 'Searching…') : 'No open SRN') + '</div>';
    // one row per SRN: a plain table (tap a row: its day-wise report)
    // numbers fit the narrow columns of a phone: 1 lakh and more -> 1.02L
    var fmt = function (v) { v = +v; return v >= 100000 ? (Math.round(v / 1000) / 100) + 'L' : n(v); };
    var num = function (v, bad) { return '<td class="' + (bad ? 'bad' : '') + (+v ? '' : ' z') + '">' + (+v ? fmt(v) : '–') + '</td>'; };
    if (rows.length) html += '<div class="pm-tw"><table class="pm-t"><thead><tr><th class="s">SRN</th><th>Load</th><th>Stitch</th><th>End</th><th>Pack</th><th>Unld</th><th>Ship</th></tr></thead><tbody>' +
      rows.slice(0, 400).map(function (r) {
        var sub = [r.buyer, r.style].filter(Boolean).join(' · ');
        return '<tr data-rep="' + esc(r.srn) + '" class="' + (r.isShipped ? 'shipped' : '') + '"><td class="s"><b>' + esc(r.srn.replace(/^SRN/, '')) + '</b>' + (r.isShipped ? '<i class="ok">shipped</i>' : '') +
          (r.order ? '<small class="oq">' + n(r.order) + ' pcs</small>' : '') + (sub ? '<small>' + esc(sub) + '</small>' : '') +
          (r.contractor ? '<small class="ct">Contractor ' + n(r.contractor) + '</small>' : '') + '</td>' +
          num(r.loading) + num(r.stitched, r.stitched > r.loading - (r.contractor || 0)) + num(r.endPass, r.endPass > r.stitched) +
          num(r.packed, r.packed > r.endPass + (r.contractor || 0)) + num(r.unloaded) + num(r.shipped) + '</tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="pm-note">Under the SRN: order qty · Unld = unloaded · L = lakh · red = more than the step before it · contractor stitching / endline is not reported · tap a row for its day-wise report</p>';
    $('#mpms-body').innerHTML = html;
    var inp = $('#pm-q');
    inp.addEventListener('input', function () { P.q = inp.value; var pos = inp.selectionStart; render(); var i2 = $('#pm-q'); i2.focus(); try { i2.setSelectionRange(pos, pos); } catch (e) {} find(); });
  }

  // tap an SRN: its day-wise report (Report tab)
  $('#tab-mpms').addEventListener('click', function (e) { var c = e.target.closest('[data-rep]'); if (c && S.openSrnReport) S.openSrnReport(c.dataset.rep); });
  // shipped SRNs come from the server when searching (2+ characters), a moment after typing stops
  var findT = null;
  function find() {
    clearTimeout(findT); var q = P.q.trim().toUpperCase(); if (q.length < 2) return;
    findT = setTimeout(function () {
      S.api('m.pmsFind', { factory: state.factory, q: q }, { quiet: true, silent: true }).then(function (r) {
        if (P.q.trim().toUpperCase() !== q) return;
        P.found = r.rows || []; P.fq = q;
        var a = document.activeElement, typing = a && a.id === 'pm-q', pos = typing ? a.selectionStart : 0;
        render(); if (typing) { var i = $('#pm-q'); i.focus(); try { i.setSelectionRange(pos, pos); } catch (e) {} }
      }).catch(function () {});
    }, 350);
  }
  $('#tab-mpms').addEventListener('click', function (e) { var m = e.target.closest('[data-inm]'); if (m) { P.inMode = m.dataset.inm; renderIn(); } });
  $('#tab-mpms').addEventListener('change', function (e) {
    if (e.target.id !== 'pm-view') return;
    var v = e.target.value;
    if (!v) { P.as = ''; P.inc = null; render(); return; }
    if (v === 'pack') loadAs('', 'pack'); else loadAs(v.slice(2), 'stitch');
  });
  $('#tab-mpms').addEventListener('click', function (e) { if (e.target.closest('[data-reload]')) { $('#mpms-body').innerHTML = '<div class="empty">Loading…</div>'; S.pd.load(false, true).catch(fail); } });
})();
