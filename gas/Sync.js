// Sync.js — what happens AFTER "Send to Final":
//   1. the rows are in the source sheets (reviewSend_)            2. runAllImport() pulls them into MASTER DATA
//   3. cleanupSent_() deletes the app copies (HOURLY_LOG / ATT_DAILY / MANPOWER_EVENTS) so nothing is counted twice
//   4. caches cleared -> the app continues from MASTER DATA.
// Steps 2-4 run in a one-off trigger a few seconds after the send (afterSendJob), or by hand: admin.importNow.

var AFTER_SEND_FN = 'afterSendJob';

// No triggers (the web app's account has no trigger permission): the import + cleanup is marked as due and runs in the
// next quiet background call from a phone (m.warm, at most every 3 min while anyone has the app open) — or at once
// when the admin taps "Import data".
// MASTER DATA again from the main sheets on the server's timer (Cloudflare, every 10 min; user 21 Dec 2026): PMS and
// the reports read it, and until now only an app send started the import — output / endline / packing typed in the
// sheets by hand showed late (MASTER DATA was last built 14 Dec). Only the import + the summary cache here; the app
// copies are still cleaned after a send (afterSendJob) as before.
function importTimed_() {
  var log = String(runAllImport() || '');
  ['app_summary', 'orders_agg', 'hist_agg2'].forEach(function(k) { try { cacheDelBig_(k); } catch (e) {} });   // worked out from MASTER DATA
  bumpData_();
  return log.slice(0, 400);
}
// Somebody typed in a main sheet (the server saw it change): the numbers worked out from that sheet are made again at the
// next call, and every phone gets a new reply (22 Dec 2026; before, they could stay old until a phone's background call).
var SRC_CACHES_ = { ATT: ['sheet_att3', 'incharge_map'], LOADING: ['loading_agg', 'loading_rows', 'unload_agg'], ENDLINE: ['quality_agg', 'defects_master', 'qa_sum_endline', 'qa_sum_final', 'qa_defh_endline', 'qa_defh_final'],
  PLAN: ['plan_agg', 'plan_lc', 'plan_ext'], COST: ['bulletin_sam2', 'pack_sam'], ALLORDER: ['orders_agg'] };
function srcChanged_(srcs) {
  (srcs || []).forEach(function(s) { (SRC_CACHES_[s] || []).forEach(function(k) { try { cacheDelBig_(k); } catch (e) {} }); });
  bumpData_();
  return srcs;
}
// What the app saved against what is in the main sheets now, the last `days` days (server status page, reads only):
//   att: each line / shift the app sent -> people in the app and in the sheet (missing / double / differs)
//   out: each stitching output of the app with its status -> pieces in the app and in the Data sheet
function health_(days) {
  var from = fmtDate_(new Date(new Date().getTime() - (Number(days) || 3) * 86400000)); if (from < OUT_FROM_) from = OUT_FROM_;
  var sh = sheetAttAgg_(), res = { from: from, att: [], out: [], hand: [] }, seen = {}, made = {};
  ['STITCH_666', 'STITCH_117'].forEach(function(tk) {
    var T = CFG.FINAL_TARGETS[tk], col = {}; Object.keys(T.cols).forEach(function(c) { col[T.cols[c]] = +c - 1; });
    (Sheets.Spreadsheets.Values.get(srcId_(T.srcKey), "'" + T.sheet + "'!A" + T.minRow + ':P', { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' }).values || []).forEach(function(r) {
      var d = dateKey_(r[col.date]); if (d === '9999-12-31' || d < from) return;
      var k = [d, str_(r[col.dept]), str_(r[col.srn]).toUpperCase(), /^final$/i.test(str_(r[col.shift])) ? 'Final' : 'OT'].join('|'); (made[k] = made[k] || []).push({ q: num_(r[col.output]), mp: num_(r[col.manpower]), h: num_(r[col.hours]) });
    });
  });
  readTab_(CFG.TABS.DAY_SUMMARY).forEach(function(r) {
    var d = str_(r.date), dept = str_(r.dept), s = str_(r.shift) || 'Final', p = parseJsonObj_(r.payload); if (d < from) return;
    if (str_(r.type) === 'ATT') {
      var k = d + '|' + dept + '|' + s, n = num_(p.manpower), have = sh[k] ? sh[k].count : 0; seen[k] = 1;
      res.att.push([k, n, have, n === have ? 'ok' : !have ? 'MISSING' : have === 2 * n ? 'DOUBLE' : 'DIFFERS', str_(r.submitted_by), str_(r.submitted_at)]);
    } else if (str_(r.type) === 'STITCH') {
      var o = [d, dept, str_(r.srn).toUpperCase(), s === 'Final' ? 'Final' : 'OT'].join('|'), q = num_(p.output), m = made[o] || [], st = str_(r.status), qs = m.map(function(x) { return x.q; });
      res.out.push([o, st, q + ' (' + num_(p.operators !== undefined ? p.operators : p.manpower) + ' x ' + num_(p.hours) + 'h)', m.map(function(x) { return x.q + ' (' + x.mp + ' x ' + x.h + 'h)'; }).join(' + '), st === 'Sent' ? (qs.indexOf(q) >= 0 ? (m.length > 1 ? 'ok, ' + m.length + ' rows' : 'ok') : 'MISSING') : qs.indexOf(q) >= 0 ? 'already in the sheet' : '', str_(r.submitted_by), str_(r.submitted_at)]);
    }
  });
  // the sheet's rows (with their row numbers) of the lines that are not the same
  res.rows = {}; var want = {}; res.att.forEach(function(a) { if (a[3] !== 'ok') want[a[0]] = res.rows[a[0]] = []; });
  if (Object.keys(want).length) ['ATT_666', 'ATT_117', 'ATT_OT'].forEach(function(tk) {
    var T = CFG.FINAL_TARGETS[tk], col = {}; Object.keys(T.cols).forEach(function(c) { col[T.cols[c]] = +c - 1; });
    (Sheets.Spreadsheets.Values.get(srcId_(T.srcKey), "'" + T.sheet + "'!A1:O", { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' }).values || []).forEach(function(r, i) {
      var dept = str_(r[col.dept]); if (!dept) return;
      var s = tk === 'ATT_OT' ? (/night/i.test(str_(r[col.otType])) ? 'Night' : 'OT') : 'Final', l = want[dateKey_(r[col.date]) + '|' + dept + '|' + s];
      if (l) l.push([i + 1, str_(r[col.role]), num_(r[col.hours]), num_(r[col.count]), str_(r[col.incharge]), str_(r[col.supervisor]), str_(r[col.srn]), str_(r[col.status])].join(' | '));
    });
  });
  // lines whose output is not filled yet (Output tab)
  var adm = usersRows_().filter(function(u) { return isAdmin_(u); })[0]; res.pending = [];
  if (adm) ['666', '117'].forEach(function(f) { try { (mOut_({ factory: f }, adm).groups || []).forEach(function(g) { g.lines.forEach(function(l) { if (l.date >= from) res.pending.push([l.date, l.dept, l.shift].join('|')); }); }); } catch (e) { res.pending.push('error ' + e.message); } });
  Object.keys(sh).forEach(function(k) { if (k.slice(0, 10) >= from && !seen[k] && /\|FAC.*(Line|Packing)/i.test(k)) res.hand.push([k, sh[k].count]); });
  return res;
}
function scheduleAfterSend_() {
  try { PropertiesService.getScriptProperties().setProperty('IMPORT_DUE', String(Date.now())); return true; } catch (e) { return false; }
}
function runDueImport_() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('IMPORT_DUE')) return '';
  props.deleteProperty('IMPORT_DUE');
  return afterSendJob();
}

// Trigger entry point (also run once by hand from the editor to grant the trigger permission)
function afterSendJob() {
  // guard with a property (not the script lock: cleanupSent_ / import take the lock themselves)
  var props = PropertiesService.getScriptProperties(), running = Number(props.getProperty('SYNC_RUNNING') || 0);
  if (running && Date.now() - running < 10 * 60000) return 'busy';
  props.setProperty('SYNC_RUNNING', String(Date.now()));
  var log = [];
  try {
    var t0 = new Date().getTime();
    var imp = runAllImport();
    log.push('import ' + Math.round((new Date().getTime() - t0) / 1000) + 's' + (/FAIL/.test(String(imp)) ? ' (with FAIL lines)' : ''));
    if (/READ FAIL|SHEET WRITE FAIL/.test(String(imp))) { log.push('cleanup skipped — import had failures'); }
    else { var c = cleanupSent_(); log.push('cleanup: ' + JSON.stringify(c)); }
    clearAllCaches_();
  } catch (e) { log.push('ERROR ' + (e && e.message || e)); }
  finally { props.deleteProperty('SYNC_RUNNING'); }
  try { appendRows_(CFG.TABS.AUDIT_LOG, [{ at: nowStr_(), user: 'trigger', action: 'sync.afterSend', ref: '', detail: log.join(' | ') }]); } catch (e3) {}
  return log.join('\n');
}

// Admin button: import + cleanup in the background (one-off trigger, ~20 s later)
function adminImportNow_(req, user) {
  if (!isAdmin_(user)) return fail_('PERM', 'Sirf admin');
  var running = Number(PropertiesService.getScriptProperties().getProperty('SYNC_RUNNING') || 0);
  if (running && Date.now() - running < 10 * 60000) return { ok: true, scheduled: false, running: true };
  // runs now (about 10 s): main sheets -> MASTER DATA, then the app copies of sent data are cleaned
  var log = afterSendJob();
  if (log === 'busy') return { ok: true, running: true };
  return { ok: true, done: true, log: log };
}

// Delete the app copies of every DAY_SUMMARY row that is Sent and not yet cleaned.
//   STITCH / ENDLINE / PACKING -> HOURLY_LOG rows (date, factory, dept, type, srn, shift)
//   ATT (only for days before today, the app still needs today's attendance) -> ATT_DAILY rows (date, factory, dept, shift)
//        + MANPOWER_EVENTS of that dept/date when the Final shift goes
function cleanupSent_() {
  var today = todayStr_(), keepFrom = fmtDate_(new Date(new Date().getTime() - 60 * 86400000)), head = physHeadOf_(CFG.TABS.DAY_SUMMARY), sh = tab_(CFG.TABS.DAY_SUMMARY, true);
  if (head.indexOf('cleaned_at') < 0) return { error: 'cleaned_at column missing in CFG' };
  if (sh.getLastColumn() < head.length) ensureHeaders_(CFG.TABS.DAY_SUMMARY);
  var ds = readTab_(CFG.TABS.DAY_SUMMARY).filter(function(r) { return (str_(r.status) === 'Sent' || str_(r.status) === 'Synced') && !str_(r.cleaned_at); });
  if (!ds.length) return { rows: 0 };
  var hourly = readTab_(CFG.TABS.HOURLY_LOG), att = readTab_(CFG.TABS.ATT_DAILY), ev = readTab_(CFG.TABS.MANPOWER_EVENTS);
  var delH = {}, delA = {}, delE = {}, done = [], stamp = nowStr_();
  ds.forEach(function(r) {
    var date = str_(r.date), factory = str_(r.factory), dept = str_(r.dept), type = str_(r.type), srn = str_(r.srn), shift = str_(r.shift);
    if (type === 'ATT') {
      // the app's attendance is the phone's only attendance source now (the main sheets are not read): keep 60 days
      if (date >= keepFrom) return;
      att.forEach(function(a) { if (str_(a.date) === date && str_(a.factory) === factory && str_(a.dept) === dept && str_(a.shift) === shift) delA[a._row] = 1; });
      if (shift === 'Final') ev.forEach(function(e) { if (str_(e.date) === date && str_(e.factory) === factory && str_(e.dept) === dept) delE[e._row] = 1; });
    } else {
      hourly.forEach(function(h) { if (str_(h.date) === date && str_(h.factory) === factory && str_(h.dept) === dept && str_(h.type) === type && str_(h.srn) === srn && str_(h.shift) === shift) delH[h._row] = 1; });
    }
    done.push(r);
  });
  var toNums = function(m) { return Object.keys(m).map(Number); };
  withLock_(function() {
    // stamp first: the review rows share the sheet with the output rows deleted below (row numbers shift)
    var cc = head.indexOf('cleaned_at') + 1;
    done.forEach(function(r) { sh.getRange(r._row, cc).setValue(stamp); });
    deleteRowsMany_([{ table: CFG.TABS.HOURLY_LOG, rows: toNums(delH) }, { table: CFG.TABS.ATT_DAILY, rows: toNums(delA) }, { table: CFG.TABS.MANPOWER_EVENTS, rows: toNums(delE) }]);
  });
  invalidateDaily_(CFG.TABS.DAY_SUMMARY); invalidateAppAgg_();
  // the log (OUTPUT sheet, table 'Log') keeps the last 30 days only
  try { var old = fmtDate_(new Date(new Date().getTime() - 30 * 86400000)), lg = readTab_(CFG.TABS.AUDIT_LOG).filter(function(r) { var a = str_(r.at).slice(0, 10); return a && a < old; });
        if (lg.length) withLock_(function() { deleteRows_(CFG.TABS.AUDIT_LOG, lg.map(function(r) { return r._row; })); }); } catch (e) {}
  return { rows: done.length, hourly: toNums(delH).length, att: toNums(delA).length, events: toNums(delE).length };
}

// Admin: today's attendance straight to review — builds the ATT day rows for the chosen depts, approves and sends them.
// { date, factory, depts: [] }
function attSend_(req, user) {
  if (!isAdmin_(user)) return fail_('PERM', 'Sirf admin');
  var date = str_(req.date), factory = str_(req.factory), depts = (Array.isArray(req.depts) ? req.depts : []).map(str_).filter(String);
  if (!isDateStr_(date)) return fail_('DATE', 'Date galat');
  if (!depts.length) return fail_('VAL', 'Line chuno');
  var ids = [];
  depts.forEach(function(d) {
    var b = dayBuild_({ date: date, factory: factory, dept: d, onlyType: 'ATT' }, user);
    if (!b.ok) return;
  });
  var sh = tab_(CFG.TABS.DAY_SUMMARY, true), head = physHeadOf_(CFG.TABS.DAY_SUMMARY), stamp = nowStr_();
  var ci = { status: head.indexOf('status') + 1, sby: head.indexOf('submitted_by') + 1, sat: head.indexOf('submitted_at') + 1, rby: head.indexOf('reviewed_by') + 1, rat: head.indexOf('reviewed_at') + 1 };
  withLock_(function() {
    readTab_(CFG.TABS.DAY_SUMMARY).forEach(function(r) {
      if (str_(r.date) !== date || str_(r.factory) !== factory || str_(r.type) !== 'ATT' || depts.indexOf(str_(r.dept)) < 0) return;
      if (isLocked_(str_(r.status)) && str_(r.status) !== 'Approved') return;
      sh.getRange(r._row, ci.status).setValue('Approved');
      sh.getRange(r._row, ci.sby).setValue(userName_(user)); sh.getRange(r._row, ci.sat).setValue(stamp);
      sh.getRange(r._row, ci.rby).setValue(userName_(user)); sh.getRange(r._row, ci.rat).setValue(stamp);
      ids.push(str_(r.id));
    });
  });
  invalidateDaily_(CFG.TABS.DAY_SUMMARY);
  if (!ids.length) return fail_('NONE', 'Is date ki attendance nahi mili (ya pehle se Sent hai)');
  audit_(user, 'att.send', date + '|' + factory, { depts: depts, ids: ids.length });
  return reviewSend_({ ids: ids }, user);
}

// Admin: the day's attendance per line/shift with its review status — for the Review tab
function attToday_(req, user) {
  if (!isAdmin_(user)) return fail_('PERM', 'Sirf admin');
  var date = str_(req.date) || todayStr_(), factory = str_(req.factory);
  var byKey = {};
  readDaily_(CFG.TABS.ATT_DAILY).forEach(function(r) {
    if (str_(r.date) !== date || (factory && str_(r.factory) !== factory)) return;
    var k = str_(r.dept) + '|' + str_(r.shift);
    if (!byKey[k]) byKey[k] = { dept: str_(r.dept), shift: str_(r.shift), manpower: 0, manhours: 0, srn: str_(r.srn), supervisor: str_(r.supervisor), incharge: str_(r.incharge), by: str_(r.entered_by), at: str_(r.entered_at), status: '' };
    byKey[k].manpower += num_(r.count); byKey[k].manhours += num_(r.count) * num_(r.hours);
  });
  readDaily_(CFG.TABS.DAY_SUMMARY).forEach(function(r) {
    if (str_(r.date) !== date || (factory && str_(r.factory) !== factory) || str_(r.type) !== 'ATT') return;
    var k = str_(r.dept) + '|' + str_(r.shift); if (byKey[k]) byKey[k].status = str_(r.status);
  });
  var list = Object.keys(byKey).map(function(k) { return byKey[k]; });
  list.sort(function(a, b) { return a.dept.localeCompare(b.dept) || a.shift.localeCompare(b.shift); });
  return { ok: true, date: date, items: list };
}
