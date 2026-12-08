// overrides.js — the few gas functions that must work differently in the Cloudflare Durable Object. Added after gas/*.js
// in bundle.js, so these definitions replace the ones of the same name. Same results as the originals.
// __HOOKS: given by the runtime (runtime.js) — release(ssId, sheetName) drops a source sheet from memory.

// runAllImport (gas/Import.js): the same MASTER DATA, but one column at a time. The original reads every source sheet
// at once (~112 MB with the real data); the Durable Object has 128 MB in all. Each source sheet is read, put in its
// MASTER DATA column, and dropped from memory before the next one.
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
