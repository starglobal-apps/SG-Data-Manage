// overrides.js — the few gas functions that must work differently in the Cloudflare Durable Object. Added after gas/*.js
// in bundle.js, so these definitions replace the ones of the same name. Same results as the originals.
// __HOOKS: given by the runtime (runtime.js) — release(ssId, sheetName) drops a source sheet from memory.

// runAllImport (gas/Import.js): the same MASTER DATA, but one column at a time. The original reads every source sheet
// at once (~112 MB with the real data); the Durable Object has 128 MB in all. Each source sheet is read, put in its
// MASTER DATA column, and dropped from memory before the next one.
// AttSync.js replaceLine_: on the server the line's rewrite goes to Google as one change (runtime.js asOne -> outbox 'line')
function replaceLine_(T, dateIso, dept, shift, fn) {
  if (!__HOOKS.asOne) return fn();
  var c = {}; Object.keys(T.cols).forEach(function(k) { c[T.cols[k]] = +k; });
  return __HOOKS.asOne({ ssId: srcId_(T.srcKey), sheet: T.sheet, match: { date: dateIso, dept: dept, night: c.otType ? shift === 'Night' : false, cDate: c.date, cDept: c.dept, cOt: c.otType || 0 } }, fn);
}
function runAllImport() {
  var t0 = new Date().getTime();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ssId = ss.getId();
  var log = ['SOURCE FETCH: one column at a time'];
  var md = ss.getSheetByName(MASTER_SHEET_NAME);
  if (!md) md = ss.insertSheet(MASTER_SHEET_NAME);
  var wlog = [], needs = {}, written = 0;

  MASTER_PUSH.forEach(function(m) {
    var g = { width: m.width, rows: [] }, any = false;
    IMPORT_JOBS.forEach(function(job) {
      if (job.sheetOnly || job.tgt !== m.sheet) return;
      var raw = null;
      try {
        raw = Sheets.Spreadsheets.Values.get(srcId_(job.srcKey), a1_(job.srcSheet, job.srcRow, job.srcCol, job.cols),
          { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' }).values || [];
      } catch (e) { raw = null; }
      try { if (__HOOKS.release) __HOOKS.release(srcId_(job.srcKey), job.srcSheet); } catch (e2) {}
      if (raw === null) { log.push((job.optional ? 'NOT READ (optional): ' : 'READ FAIL: ') + job.srcSheet); return; }
      var got = shapeJob_(job, raw), off = job.tgtCol - 1;
      for (var r = 0; r < got.values.length; r++) {
        if (!g.rows[r]) g.rows[r] = new Array(g.width).fill('');
        for (var c = 0; c < got.width; c++) { if (off + c < g.width) g.rows[r][off + c] = got.values[r][c]; }
      }
      any = true;
      log.push(job.tgt + ' <- ' + job.srcSheet + ' : ' + got.values.length + ' rows');
    });
    // writeMaster_: a column without a job (or with no rows) comes from the app sheet of that name, if there is one
    if (!g.rows.length && ss.getSheetByName(m.sheet)) {
      try {
        g.rows = Sheets.Spreadsheets.Values.get(ssId, a1_(m.sheet, m.dataRow, 1, m.width), { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' }).values || [];
      } catch (e3) {}
    }
    if (!g.rows.length) { wlog.push(m.sheet + ' : no source (job or sheet) — column left untouched'); needs[m.col] = 0; return; }
    var col = [];
    for (var i = 0; i < g.rows.length; i++) {
      var row = padRow_(g.rows[i], m.width).map(mdCell_), blank = true;
      for (var j = 0; j < row.length; j++) { if (row[j] !== '' && row[j] !== 0) { blank = false; break; } }
      if (!blank) col.push([JSON.stringify(row)]);
    }
    g = null;
    var need = col.length + 2;
    needs[m.col] = need;
    if (need > md.getMaxRows()) md.insertRowsAfter(md.getMaxRows(), need - md.getMaxRows() + 500);
    var mdRows = md.getMaxRows(), data = [{ range: a1_(MASTER_SHEET_NAME, 1, m.col, 1, 1), values: [[m.sheet]] }];
    if (col.length) data.push({ range: a1_(MASTER_SHEET_NAME, 3, m.col, 1, need), values: col });
    if (need < mdRows) { try { Sheets.Spreadsheets.Values.batchClear({ ranges: [a1_(MASTER_SHEET_NAME, need + 1, m.col, 1, mdRows)] }, ssId); } catch (e4) {} }
    Sheets.Spreadsheets.Values.batchUpdate({ valueInputOption: 'RAW', data: data }, ssId);
    written++;
    wlog.push(m.sheet + ' : ' + col.length + ' rows');
  });
  // columns after the MASTER_PUSH ones are cleared (as writeMaster_ does)
  var lastCol = md.getLastColumn();
  if (lastCol > MASTER_PUSH.length) {
    try { Sheets.Spreadsheets.Values.batchClear({ ranges: [a1_(MASTER_SHEET_NAME, 1, MASTER_PUSH.length + 1, lastCol - MASTER_PUSH.length, md.getMaxRows())] }, ssId); } catch (e5) {}
  }
  log.push('');
  log.push(wlog.concat(['MASTER DATA WRITE: ' + written + ' columns']).join('\n'));
  log.push('');
  log.push('TOTAL: ' + (new Date().getTime() - t0) + ' ms');
  var out = log.join('\n');
  Logger.log(out);
  return out;
}

// summaryAgg_ (gas/Summary.js): the 'APP SUMMARY' tab is Google Sheets formulas over MASTER DATA (setupAppSummary).
// No formula engine here, so the same numbers are worked out in JavaScript from the same MASTER DATA columns, rule by
// rule (field n of a JSON cell as REGEXEXTRACT gives it, VALUE, UPPER / TRIM, SUMIF / VLOOKUP case-insensitive, QUERY
// group by, SORT desc, DATEVALUE >= APP_START_DATE). Same shape: { lines, pms, late }.
var SUMMARY_DMY_ = true;   // DATEVALUE of "01/10/2026": day first (the app spreadsheet's locale); set by the runtime
function sumFields_(cell) {   // the top-level fields of a JSON row as REGEXEXTRACT + REGEXREPLACE("^\"|\"$") see them
  var s = String(cell), out = [], i = 1, n = s.length;
  if (s.charAt(0) !== '[') return out;
  while (i < n) {
    var c = s.charAt(i);
    if (c === '"') {
      var j = i + 1;
      while (j < n && s.charAt(j) !== '"') { if (s.charAt(j) === '\\') j++; j++; }
      out.push(s.slice(i + 1, j)); i = j + 1;
    } else {
      var k = i; while (k < n && s.charAt(k) !== ',' && s.charAt(k) !== ']') k++;
      out.push(s.slice(i, k)); i = k;
    }
    if (s.charAt(i) === ',') { i++; continue; }
    break;
  }
  return out;
}
function sumVal_(t) {   // IFERROR(VALUE(text), 0)
  t = String(t === undefined ? '' : t).trim();
  if (t === '') return 0;
  var m = t.match(/^([+-]?)([\d,]*\.?\d+(?:[eE][+-]?\d+)?)(%?)$/);
  if (!m || /,,|^,|,\./.test(m[2])) return 0;
  var v = Number(m[2].replace(/,/g, '')); if (isNaN(v)) return 0;
  if (m[1] === '-') v = -v;
  return m[3] ? v / 100 : v;
}
function sumTrim_(t) { return String(t === undefined ? '' : t).replace(/^ +| +$/g, '').replace(/ {2,}/g, ' '); }   // Sheets TRIM
function sumDate_(t) {   // DATEVALUE -> 'yyyy-mm-dd' or ''
  t = String(t || '').trim(); if (!t) return '';
  var M = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }, y, mo, d, m;
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = t.match(/^(\d{1,2})[-\/ ]([A-Za-z]{3})[A-Za-z]*[-\/ ,]+(\d{2,4})(?:\s.*)?$/))) { d = +m[1]; mo = M[m[2].toLowerCase()]; y = +m[3]; }
  else if ((m = t.match(/^([A-Za-z]{3})[A-Za-z]* (\d{1,2}),? (\d{4})/))) { mo = M[m[1].toLowerCase()]; d = +m[2]; y = +m[3]; }
  else if ((m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})(?:\s.*)?$/))) { if (SUMMARY_DMY_) { d = +m[1]; mo = +m[2]; } else { mo = +m[1]; d = +m[2]; } y = +m[3]; }
  else return '';
  if (y < 100) y += 2000;
  if (!mo || mo > 12 || !d || d > 31) return '';
  var dt = new Date(Date.UTC(y, mo - 1, d)); if (dt.getUTCMonth() !== mo - 1) return '';
  return y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2);
}
function summaryAgg_() {
  var hit = cacheGetBig_('app_summary');
  if (hit) return hit;
  var out = { lines: [], pms: [], late: [] }, md = getSS_().getSheetByName(MASTER_SHEET_NAME);
  if (!md || md.getLastRow() < 3) { cachePutBig_('app_summary', out, 600); return out; }
  var n = md.getLastRow() - 2, lc = Math.min(12, md.getMaxColumns());
  var V = md.getRange(3, 1, n, lc).getValues();
  var col = function(c) { var a = []; for (var i = 0; i < V.length; i++) { var v = V[i][c - 1]; if (v !== '' && v !== null && v !== undefined) a.push(sumFields_(v)); } return a; };
  var lo = function(s) { return String(s).toLowerCase(); };
  var add = function(map, k, v) { k = lo(k); map[k] = (map[k] || 0) + v; };
  var first = function(map, k, v) { k = lo(k); if (!(k in map)) map[k] = v; };
  var f = function(r, i) { return r[i] === undefined ? '' : r[i]; };
  var H = col(8), D = col(4), E = col(5), G = col(7), F = col(6), J = col(10), I = col(9);
  // helpers AA..AV
  var ldGroup = {}, ldOrder = [], ldQty = {}, ldFac = {}, ldLabel = {}, srnSet = {};
  H.forEach(function(r) {
    var srn = sumTrim_(f(r, 5)).toUpperCase(), party = sumTrim_(f(r, 10)), q = sumVal_(f(r, 7));
    add(ldQty, srn, q); first(ldFac, srn, String(f(r, 3)).replace(/^FAC/, '')); first(ldLabel, srn, f(r, 4));
    if (srn.slice(0, 3) === 'SRN') srnSet[srn] = 1;
    if (srn.indexOf('SRN') === 0 && party !== '') { var k = srn + '\u0000' + party; if (!(k in ldGroup)) { ldGroup[k] = 0; ldOrder.push([srn, party]); } ldGroup[k] += q; }
  });
  var stKey = {}, stSrn = {};
  D.forEach(function(r) { var s = sumTrim_(f(r, 3)).toUpperCase(), q = sumVal_(f(r, 8)); add(stKey, s + '|' + sumTrim_(f(r, 2)), q); add(stSrn, s, q); });
  E.forEach(function(r) { var s = sumTrim_(f(r, 4)).toUpperCase(), q = sumVal_(f(r, 8)); add(stKey, s + '|' + sumTrim_(f(r, 3)), q); add(stSrn, s, q); });
  var endPass = {}; G.forEach(function(r) { add(endPass, sumTrim_(f(r, 3)).toUpperCase(), sumVal_(f(r, 10))); });
  var packed = {}; F.forEach(function(r) { add(packed, sumTrim_(f(r, 0)).toUpperCase(), sumVal_(f(r, 3))); });
  var unl = {}; J.forEach(function(r) {
    var q = /reject|cancel/.test(lo(f(r, 15))) ? 0 : (sumVal_(f(r, 17)) > 0 ? sumVal_(f(r, 17)) : sumVal_(f(r, 10)));
    add(unl, sumTrim_(f(r, 4)).toUpperCase(), q);
  });
  var shipped = {}, ordQty = {}, ordStatus = {}, ordStyle = {};
  I.forEach(function(r) { var s = sumTrim_(f(r, 2)).toUpperCase(); add(shipped, s, sumVal_(f(r, 23))); add(ordQty, s, sumVal_(f(r, 6))); first(ordStatus, s, f(r, 19)); first(ordStyle, s, f(r, 12)); });
  // A..E: QUERY group by SRN, line (order by both, ascending)
  ldOrder.sort(function(a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0); });
  ldOrder.forEach(function(x) {
    var load = ldGroup[x[0] + '\u0000' + x[1]], made = stKey[lo(x[0] + '|' + x[1])] || 0;
    out.lines.push([x[0].toUpperCase(), x[1], made, load]);
  });
  // F..P: one row per SRN, newest first
  Object.keys(srnSet).sort().reverse().forEach(function(s) {
    var k = lo(s), st = ordStyle[k] !== undefined ? ordStyle[k] : (ldLabel[k] !== undefined ? ldLabel[k] : '');
    out.pms.push([s, ldQty[k] || 0, stSrn[k] || 0, endPass[k] || 0, packed[k] || 0, unl[k] || 0, shipped[k] || 0, String(ordStatus[k] === undefined ? '' : ordStatus[k]), ordQty[k] || 0, String(ldFac[k] === undefined ? '' : ldFac[k]), String(st)]);
  });
  // R..W: sheet rows dated from APP_START_DATE (S stitching D, E · E endline G · P packing F)
  var since = CFG.APP_START_DATE;
  var late = function(rows, type, dI, dAlt, deptI, srnI, qtyI, shiftI) {
    rows.forEach(function(r) {
      var dt = f(r, dI); if (dAlt !== null && dt === '') dt = f(r, dAlt);
      var d = sumDate_(dt); if (!d || d < since) return;
      var line = deptI === null ? '' : sumTrim_(f(r, deptI)), sh = shiftI === null ? '' : f(r, shiftI);
      out.late.push([type, line, sumTrim_(f(r, srnI)).toUpperCase(), d, sumVal_(f(r, qtyI)), /OT/i.test(String(sh)) ? 'OT' : 'Final']);
    });
  };
  late(D, 'S', 0, null, 2, 3, 8, 5); late(E, 'S', 0, null, 3, 4, 8, 5); late(G, 'E', 2, 0, 5, 3, 10, null); late(F, 'P', 1, null, null, 0, 3, null);
  cachePutBig_('app_summary', out, 600);
  return out;
}
