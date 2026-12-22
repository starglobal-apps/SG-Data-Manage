// Run from the repo root: node test/harness.js   (expects '0 FAIL')
// End-to-end harness: the real gas/*.js server code on fake Google services + in-memory spreadsheets.
var fs = require('fs'), vm = require('vm'), crypto = require('crypto');
var RESULTS = []; function check(name, ok, info) { RESULTS.push((ok ? 'PASS ' : 'FAIL ') + name + (info !== undefined && !ok ? ' -> ' + JSON.stringify(info) : '')); }
// ---------- fake sheets ----------
function colNum(l) { var n = 0; for (var i = 0; i < l.length; i++) n = n * 26 + (l.charCodeAt(i) - 64); return n; }
function Sheet(ss, name) { this.ss = ss; this.name = name; this.data = []; this.maxCols = 30; this.maxRows = 2000; this.id = Math.floor(Math.random() * 1e6); }
Sheet.prototype = {
  getName() { return this.name; }, setName(n) { this.name = n; }, getSheetId() { return this.id; },
  getLastRow() { var last = 0; this.data.forEach((r, i) => { if (r && r.some(c => c !== '' && c !== null && c !== undefined)) last = i + 1; }); return last; },
  getLastColumn() { var m = 0; this.data.forEach(r => { if (!r) return; for (var j = r.length - 1; j >= 0; j--) if (r[j] !== '' && r[j] !== undefined && r[j] !== null) { m = Math.max(m, j + 1); break; } }); return m; },
  getMaxColumns() { return this.maxCols; }, getMaxRows() { return this.maxRows; },
  insertColumnsAfter(a, n) { this.maxCols += n; }, insertRowsAfter(a, n) { this.maxRows += n; }, setFrozenRows() {}, clear() { this.data = []; },
  deleteRow(r) { this.data.splice(r - 1, 1); },
  insertColumnBefore(c) { this.data.forEach(r => { if (r) r.splice(c - 1, 0, ''); }); this.maxCols++; },
  getRange(a, b, c, d) {
    var sh = this, r, col, nr, nc;
    if (typeof a === 'string') { var m = a.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+)?)?$/); r = +m[2]; col = colNum(m[1]); nc = m[3] ? colNum(m[3]) - col + 1 : 1; nr = m[4] ? +m[4] - r + 1 : (m[3] ? Math.max(1, sh.getLastRow() - r + 1) : 1); }
    else { r = a; col = b; nr = c || 1; nc = d || 1; }
    if (col + nc - 1 > sh.maxCols) throw new Error('Range out of bounds (cols ' + (col + nc - 1) + ' > ' + sh.maxCols + ') on ' + sh.name);
    var R = {
      setValues(v) { v.forEach((row, i) => { var rr = sh.data[r - 1 + i] = sh.data[r - 1 + i] || []; row.forEach((x, j) => rr[col - 1 + j] = x); }); return R; },
      setValue(x) { var rr = sh.data[r - 1] = sh.data[r - 1] || []; rr[col - 1] = x; return R; }, setFormula(f) { return R.setValue(f); },
      clearContent() { for (var i = 0; i < nr; i++) { var rr = sh.data[r - 1 + i]; if (rr) for (var j = 0; j < nc; j++) rr[col - 1 + j] = ''; } return R; },
      getValue() { return R.getValues()[0][0]; },
      getValues() { var out = []; for (var i = 0; i < nr; i++) { var row = sh.data[r - 1 + i] || [], o = []; for (var j = 0; j < nc; j++) { var v = row[col - 1 + j]; o.push(v === undefined || v === null ? '' : v); } out.push(o); } return out; },
      getDisplayValues() { return R.getValues().map(row => row.map(v => v instanceof Date ? fmt(v, 'dd-MMM-yyyy') : String(v))); },
      getFormulas() { return R.getValues().map(row => row.map(v => typeof v === 'string' && v[0] === '=' ? v : '')); },
      setFontWeight() { return R; }, setNumberFormat() { return R; }
    };
    return R;
  }
};
function Spreadsheet(id, name) { this.id = id; this.name = name; this.sheets = []; }
Spreadsheet.prototype = { getId() { return this.id; }, getName() { return this.name; }, getSheets() { return this.sheets.slice(); },
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }, insertSheet(n) { var s = new Sheet(this, n); this.sheets.push(s); return s; },
  deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); }, setActiveSheet() {}, moveActiveSheet() {} };
var SSS = {}; function ssById(id) { if (!SSS[id]) SSS[id] = new Spreadsheet(id, id); return SSS[id]; }
var APP = ssById('APP');
// A1 range on a spreadsheet: "'Sheet'!A10:L" | "A1:B2"
function parseRange(ss, a1) {
  var sheetName = null, cells = a1, m = a1.match(/^'((?:[^']|'')*)'!(.*)$/); if (m) { sheetName = m[1].replace(/''/g, "'"); cells = m[2]; } else if ((m = a1.match(/^([^!]+)!(.*)$/))) { sheetName = m[1]; cells = m[2]; }
  var sh = sheetName ? ss.getSheetByName(sheetName) : ss.sheets[0]; if (!sh) throw new Error('Unable to parse range: ' + a1);
  var c = cells.match(/^([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/); if (!c) throw new Error('bad range ' + a1);
  var c1 = colNum(c[1]), r1 = c[2] ? +c[2] : 1, c2 = c[3] ? colNum(c[3]) : c1, r2 = c[4] ? +c[4] : null;
  return { sh: sh, c1: c1, r1: r1, c2: c2, r2: r2 };
}
function trimRows(rows) { rows = rows.map(r => { var i = r.length; while (i > 0 && (r[i - 1] === '' || r[i - 1] === null || r[i - 1] === undefined)) i--; return r.slice(0, i); }); while (rows.length && !rows[rows.length - 1].length) rows.pop(); return rows; }
var Sheets = { Spreadsheets: {
  get(id, opts) { var ss = ssById(id); return { sheets: ss.sheets.map(s => ({ properties: { title: s.name, sheetId: s.id, gridProperties: { rowCount: s.maxRows } }, data: [] })) }; },
  batchUpdate(body, id) { var ss = ssById(id); (body.requests || []).forEach(q => { if (q.appendDimension) { ss.sheets.find(s => s.id === q.appendDimension.sheetId).maxRows += q.appendDimension.length; return; } if (q.deleteDimension) { var g = q.deleteDimension.range, sh = ss.sheets.find(s => s.id === g.sheetId); for (var i = g.endIndex - 1; i >= g.startIndex; i--) sh.data.splice(i, 1); } }); return {}; },
  Values: {
    get(id, range, opts) { var p = parseRange(ssById(id), range), r2 = p.r2 || p.sh.getLastRow(), out = []; for (var r = p.r1; r <= r2; r++) { var row = p.sh.data[r - 1] || [], o = []; for (var c = p.c1; c <= p.c2; c++) { var v = row[c - 1]; if (v instanceof Date) v = (opts && opts.valueRenderOption === 'UNFORMATTED_VALUE') ? fmt(v, 'yyyy-MM-dd') : fmt(v, 'dd-MMM-yyyy'); o.push(v === undefined || v === null ? '' : v); } out.push(o); } return { values: trimRows(out) }; },
    batchGet(id, opts) { return { valueRanges: opts.ranges.map(r => Sheets.Spreadsheets.Values.get(id, r, opts)) }; },
    update(body, id, range, opts) { var p = parseRange(ssById(id), range); if (p.r1 - 1 + body.values.length > p.sh.maxRows) throw new Error('Range (' + range + ') exceeds grid limits. Max rows: ' + p.sh.maxRows); body.values.forEach((row, i) => { var rr = p.sh.data[p.r1 - 1 + i] = p.sh.data[p.r1 - 1 + i] || []; row.forEach((v, j) => { if (v !== null) rr[p.c1 - 1 + j] = v; }); }); return {}; },
    batchUpdate(body, id) { (body.data || []).forEach(d => Sheets.Spreadsheets.Values.update({ values: d.values }, id, d.range, {})); return {}; },
    batchClear(body, id) { (body.ranges || []).forEach(r => { var p = parseRange(ssById(id), r), r2 = p.r2 || p.sh.getLastRow(); for (var x = p.r1; x <= r2; x++) { var row = p.sh.data[x - 1]; if (row) for (var c = p.c1; c <= p.c2; c++) row[c - 1] = ''; } }); return {}; },
    append(body, id, range, opts) { var p = parseRange(ssById(id), range); var r = p.sh.getLastRow() + 1; body.values.forEach((row, i) => { var rr = p.sh.data[r - 1 + i] = []; row.forEach((v, j) => rr[p.c1 - 1 + j] = v); }); return {}; }
  } } };
// ---------- other services ----------
function pad(n, w) { return String(n).padStart(w || 2, '0'); }
function fmt(d, pat) { var MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']; return pat.replace(/yyyy|MMM|MM|dd|HH|mm|ss|M|d/g, t => ({ yyyy: d.getFullYear(), MMM: MON[d.getMonth()], MM: pad(d.getMonth() + 1), dd: pad(d.getDate()), HH: pad(d.getHours()), mm: pad(d.getMinutes()), ss: pad(d.getSeconds()), M: d.getMonth() + 1, d: d.getDate() })[t]); }
var CACHE = {}, PROPS = {};
global.SpreadsheetApp = { getActiveSpreadsheet: () => APP, openById: id => ssById(id), flush() {}, getUi() { return { createMenu() { return { addItem() { return this; }, addSeparator() { return this; }, addToUi() {} }; } }; } };
global.CacheService = { getScriptCache: () => ({ get: k => (k in CACHE ? CACHE[k] : null), put: (k, v) => { CACHE[k] = String(v); }, putAll: m => Object.assign(CACHE, m), getAll: ks => { var o = {}; ks.forEach(k => { if (k in CACHE) o[k] = CACHE[k]; }); return o; }, remove: k => { delete CACHE[k]; }, removeAll: ks => ks.forEach(k => delete CACHE[k]) }) };
global.LockService = { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) };
global.PropertiesService = { getScriptProperties: () => ({ getProperty: k => (k in PROPS ? PROPS[k] : null), setProperty: (k, v) => { PROPS[k] = String(v); }, deleteProperty: k => { delete PROPS[k]; } }) };
global.Session = { getScriptTimeZone: () => 'Asia/Kolkata' };
global.Utilities = { formatDate: (d, tz, p) => fmt(d, p), getUuid: () => crypto.randomUUID(), sleep() {},
  newBlob: x => ({ getBytes: () => Buffer.from(typeof x === 'string' ? x : Buffer.from(x)), getDataAsString: () => Buffer.from(x).toString('utf8') }),
  computeHmacSha256Signature: (s, k) => Array.from(crypto.createHmac('sha256', k).update(typeof s === 'string' ? s : Buffer.from(s)).digest()),
  base64EncodeWebSafe: b => Buffer.from(typeof b === 'string' ? b : Buffer.from(b)).toString('base64url'), base64DecodeWebSafe: s => Array.from(Buffer.from(s, 'base64url')),
  computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(String(s)).digest()).map(b => b > 127 ? b - 256 : b), DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' } };
global.ContentService = { createTextOutput: s => ({ _s: s, setMimeType() { return this; }, getContent() { return this._s; } }), MimeType: { JSON: 'json' } };
global.Logger = { log() {} }; global.ScriptApp = { getProjectTriggers() { throw new Error('no triggers'); } };
global.Sheets = Sheets;
// ---------- load the server ----------
// BACKEND=do: the same gas code as the Cloudflare Durable Object runs it (cloudflare/src/gas/bundle.js on the Google
// services of cloudflare/src/gas/google.js); otherwise the gas files straight on the fakes above.
var DO_MODE = process.env.BACKEND === 'do';
if (DO_MODE) {
  // the Durable Object runtime: every sheet kept in SQLite (node:sqlite here), only changed chunks written per call
  var SQLD = require('../cloudflare/src/gas/store.js').nodeSql(require('node:sqlite').DatabaseSync);
  var TXN = fn => { SQLD.db.exec('BEGIN'); try { fn(); SQLD.db.exec('COMMIT'); } catch (e) { SQLD.db.exec('ROLLBACK'); throw e; } };
  var RT = require('../cloudflare/src/gas/runtime.js').createRuntime({ sql: SQLD, txn: TXN, sourceIds: {} });
  var GG = RT.GG, GAS = RT.GAS;
  ssById = GG.ssById; APP = GG.APP; PROPS = GG.props; Sheets = GG.services.Sheets;
  Object.assign(global, GG.services);
  GAS.names.forEach(n => { var d = Object.getOwnPropertyDescriptor(globalThis, n); if (d && !d.configurable) return; Object.defineProperty(globalThis, n, { get: () => GAS.get(n), set: v => GAS.set(n, v), configurable: true }); });
} else fs.readdirSync('gas').filter(f => f.endsWith('.js') && f !== 'Sources.js').sort().forEach(f => vm.runInThisContext(fs.readFileSync('gas/' + f, 'utf8'), { filename: f }));
// fake source ids: the test never needs (or touches) the real spreadsheets
globalThis.SOURCE_IDS = {}; ['ATT', 'STITCH117', 'PACKING', 'ENDLINE', 'LOADING', 'ALLORDER', 'COST', 'PLAN', 'CUTTING'].forEach(k => { SOURCE_IDS[k] = 'fake_' + k; });
globalThis.nowHm_ = () => '18:00';   // the tests save today's output after the day (output opens 30 min before the line's work ends)
// ---------- seed data ----------
var TODAY = todayStr_();
OUT_FROM_ = '2000-01-01';   // the 18 Dec 2026 output restart is tested on its own (test 46)
function seed(ssId, name, rows, maxCols) { var sh = ssById(ssId).getSheetByName(name) || ssById(ssId).insertSheet(name); sh.maxCols = maxCols || 40; rows.forEach((r, i) => { sh.data[i] = r.slice(); }); return sh; }
seed('APP', 'USERS', [CFG.HEADERS.USERS, ['admin', 'Admin', '1111', 'Admin', '', '', 'TRUE', ''], ['rec1', 'Ravi', '2222', 'Data Collector', '666', 'FAC666-Line 1-SL001,FAC666-Line 2-SL002', 'TRUE', ''], ['rec2', 'Mohan', '3333', 'Data Collector', '666', 'FAC666-Line 3-SL003', 'TRUE', '']]);
var S = [CFG.HEADERS.MASTERS]; ['FAC666-Line 1-SL001', 'FAC666-Line 2-SL002', 'FAC666-Line 3-SL003'].forEach(d => S.push(['DEPT', d, d, '666', 'STITCH', 'TRUE'])); S.push(['DEPT', 'FAC666-Packing Ground', 'FAC666-Packing Ground', '666', 'PACKING', 'TRUE']);
CFG.DEPT_CATEGORIES.forEach(c => c.roles.forEach((r, i) => S.push(['CAT_ROLE', c.key, r, '', i + 1, 'TRUE']))); S.push(['LINE_STAFF', 'FAC666-Line 1-SL001', 'SG01-Inch', '', 'SG02-Sup', 'TRUE']); S.push(['SAM', 'SRN0621A', 20, '', 'admin', 'TRUE']);
seed('APP', 'SETTINGS', S);
var MD = [['FAC666-Final Attendance', '', '', 'Stitching Data', '', 'Packing Data', 'END LINE DATA', 'Loading Data', 'All order', 'Unloading Data', 'Making Plan', 'Cutting Data'], []]; seed('APP', 'MASTER DATA', MD, 12);
seed('APP', 'APP SUMMARY', [[ 'x', '', 0, '', '', '', '', 0, '', '', '', '', '', '', '', '', '', '', '', '', '', 0 ]], 60);
var ATTID = SOURCE_IDS.ATT; seed(ATTID, ' karigar att_666', [['', '', 'Date', 'location', 'department', 'designation', 'working hour', 'manpower', 'Blank', 'Incharge', 'Supervisor', 'SRN', 'Remark', 'Status']]);
seed(ATTID, 'OT att', [['', '', 'Date', 'Location', 'Line', 'OT', 'Degination', 'OT hours', 'Manpower', 'total', 'Incharge', 'Supervisor', 'SRN', 'Remark', 'Status']]); seed(ATTID, '117', [['', '', 'Date']]);
var DH = ['Date', 'LINE NO', 'Code', 'SRN', 'FLOOR', 'OT', 'Actual Manpower', 'hours', 'OUTPUT', 'MASTER', 'SUPERVISOR', 'Remark', 'Plan', 'variance', 'Reason']; while (DH.length < 27) DH.push('r'); seed(ATTID, 'Data', [DH]);
var LD = []; for (var i = 0; i < 9; i++) LD.push(['h']); LD.push(['01/10/2026 10:00:00', '1-Oct-2026', '7001', 'FAC666', 'SRN0620A -5 Below - TOTE(73500pcs)', 'SRN0620A', 'Line 1', 936, '', 'Star-Line', 'FAC666-Line 1-SL001', 'SL001']); LD.push(['02/10/2026 10:00:00', '2-Oct-2026', '7002', 'FAC666', 'SRN0621A -Zudio - BAG(1000pcs)', 'SRN0621A', 'Line 3', 500, '', 'Star-Line', 'FAC666-Line 3-SL003', 'SL003']);
seed(SOURCE_IDS.LOADING, 'loading_chalaan', LD); seed(SOURCE_IDS.LOADING, 'Unloading_chalaan', [['h']]);
seed(SOURCE_IDS.COST, 'Making Bulletin Data', [['h'], ['9/1/2026', '2026-09-01', 'SRN0620A', 'TOTE', '', 'op1', 'Operator', '', 'Making Bulletin', 1, 600], ['9/1/2026', '2026-09-01', 'SRN0620A', 'TOTE', '', 'op2', 'Helper', '', 'Making Bulletin', 1, 600]]);   // SAM 20 min
seed(SOURCE_IDS.PLAN, 'Making Plan Response for Production', [['h']]);
// plan row in MASTER DATA col K: L1 / SRN0620A / today: 220 pcs, 20 op + {"Helper":5} = 25 people, 10 h -> rate 0.88
var md = APP.getSheetByName('MASTER DATA'); md.data[2] = []; md.data[2][10] = JSON.stringify(['ts', 'SRN0620A', 'TOTE', 'FAC666-Line 1-SL001', TODAY.split('-').reverse().join('/'), 'Thu', 220, 1000, '{}', 20, '{"Helper":5}', 25, 10, 220]);
// ---------- helpers ----------
// DO mode: every call that changed a main sheet is kept as (sheets before, the changes sent out, sheets after); at the end
// the changes are sent (cloudflare/src/sync/outbox.js) to a copy of the sheets before, which must then equal the sheets after
var REPLAY = [];
function extSnap() { var o = {}; Object.keys(SOURCE_IDS).forEach(k => { var id = SOURCE_IDS[k]; if (o[id]) return; o[id] = {}; GG.ssById(id).getSheets().forEach(sh => { o[id][sh.getName()] = { rows: JSON.parse(JSON.stringify(sh.rows)), maxRows: sh.maxRows, maxCols: sh.maxCols }; }); }); return o; }
function post(body) {
  if (DO_MODE) {
    var before = extSnap(), res = JSON.parse(RT.handle(JSON.stringify(body)));
    var ops = RT.store.all("SELECT id, op FROM outbox WHERE state = 'new' ORDER BY id").map(r => JSON.parse(r.op));
    if (ops.length) { RT.store.run("UPDATE outbox SET state = 'done' WHERE state = 'new'"); REPLAY.push({ action: body.action, before: before, ops: ops, after: extSnap() }); }
    return res;
  }
  var out = doPost({ postData: { contents: JSON.stringify(body) } }); return JSON.parse(out.getContent());
}
var TOK = {}; TOK.rec1 = post({ action: 'login', pin: '2222' }).token; TOK.rec2 = post({ action: 'login', pin: '3333' }).token; TOK.admin = post({ action: 'login', pin: '1111' }).token;
function call(who, action, p) { return post(Object.assign({}, p || {}, { action: action, token: TOK[who], lang: 'en' })); }
var L1 = 'FAC666-Line 1-SL001', L2 = 'FAC666-Line 2-SL002', L3 = 'FAC666-Line 3-SL003';
function attSheetRows(dept, date) { var sh = ssById(ATTID).getSheetByName(' karigar att_666'); return sh.data.filter(r => r && str_(r[4]) === dept && dateKey_(r[2]) === date).map(r => ({ role: r[5], hours: r[6], count: r[7], inc: r[9], sup: r[10], srn: r[11], remark: r[12] || '', status: r[13] || '' })); }
function attRows(dept, date, shift) { return readTab_(CFG.TABS.ATT_DAILY).filter(r => str_(r.dept) === dept && str_(r.date) === date && str_(r.shift) === (shift || 'Final')); }
function dsRows(dept, type) { return readTab_(CFG.TABS.DAY_SUMMARY).filter(r => str_(r.dept) === dept && (!type || str_(r.type) === type)); }
function sum(rows, f) { return rows.reduce((t, r) => t + num_(r[f]), 0); }
// ========== 1. login & empty state ==========
check('login recorder/admin', !!TOK.rec1 && !!TOK.admin);
var a0 = call('rec1', 'm.all', { factory: '666', date: TODAY });
check('m.all empty att/out, pms shows loaded SRN', a0.ok && a0.att.items.length === 0 && a0.out.groups.length === 0 && a0.pms.rows.some(r => r.srn === 'SRN0620A' && r.loading === 936), { pms: a0.pms });
// ========== 2. attendance save (phone) ==========
var ROWS = [{ role: 'Operator', hours: 8, count: 20 }, { role: 'Helper', hours: 8, count: 5 }, { role: 'Supervisor', hours: 8, count: 1 }];
call('admin', 'm.autoFloor', { on: false });   // auto floor off: the recorder must pick the floor
var noFloor = call('rec1', 'att.save', { phone: true, rid: 'r0', date: TODAY, factory: '666', dept: L1, shift: 'Final', srn: 'SRN0620A', supervisor: 'SG02-Sup', incharge: 'SG01-Inch', rows: ROWS });
check('att.save without floor refused (phone)', !noFloor.ok && /floor/i.test(noFloor.message), noFloor);
call('admin', 'm.autoFloor', { on: true });
var s1 = call('rec1', 'att.save', { phone: true, rid: 'r1', date: TODAY, factory: '666', dept: L1, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'SG02-Sup', incharge: 'SG01-Inch', rows: ROWS });
check('att.save ok + sheet 3 rows', s1.ok && s1.sheet === 3, s1);
var sr = attSheetRows(L1, TODAY);
check('sheet rows: dept/date/srn/status blank/names', sr.length === 3 && sr.every(r => r.srn === 'SRN0620A' && r.status === '' && r.inc === 'SG01-Inch' && r.sup === 'SG02-Sup') && sum(sr, 'count') === 26, sr);
check('LINE_FLOOR set from attendance', readTab_(CFG.TABS.MASTERS).some(r => r.type === 'LINE_FLOOR' && r.key === L1 && r.value === 'FAC666-Stitching Ground'));
check('ATT_DAILY floor stored', attRows(L1, TODAY).every(r => r.floor === 'FAC666-Stitching Ground'));
var s1b = call('rec1', 'att.save', { phone: true, rid: 'r1', date: TODAY, factory: '666', dept: L1, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'SG02-Sup', incharge: 'SG01-Inch', rows: ROWS });
check('same rid again: no double rows', s1b.ok && attSheetRows(L1, TODAY).length === 3 && attRows(L1, TODAY).length === 3, { sheet: attSheetRows(L1, TODAY).length, app: attRows(L1, TODAY).length });
// change attendance: operator 22
var ROWS2 = [{ role: 'Operator', hours: 8, count: 22 }, { role: 'Helper', hours: 8, count: 5 }, { role: 'Supervisor', hours: 8, count: 1 }];
var s2 = call('rec1', 'att.save', { phone: true, rid: 'r2', date: TODAY, factory: '666', dept: L1, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'SG02-Sup', incharge: 'SG01-Inch', rows: ROWS2 });
sr = attSheetRows(L1, TODAY);
check('change: sheet replaced, 3 rows, operator 22, status blank', s2.ok && sr.length === 3 && sr.find(r => r.role === 'Operator').count === 22 && sr.every(r => r.status === ''), sr);
// HR approves in the sheet, then recorder marks half day -> status must stay
ssById(ATTID).getSheetByName(' karigar att_666').data.forEach(r => { if (r && str_(r[4]) === L1) r[13] = 'Approved'; });
var u1 = call('rec1', 'm.attUpd', { rid: 'r3', date: TODAY, factory: '666', dept: L1, role: 'Operator', halfDay: 2, hours: 4, absent: 1 });
sr = attSheetRows(L1, TODAY);
var ops = sr.filter(r => r.role === 'Operator');
check('update: half day row 4h x2 + absent remark, status kept', u1.ok && ops.length === 2 && ops.some(r => r.hours === 4 && r.count === 2 && /Half day 2/.test(r.remark)) && ops.some(r => r.hours === 8 && r.count === 19 && /Absent 1/.test(r.remark)) && sr.every(r => r.status === 'Approved'), { ops: ops, all: sr });
var a1 = call('rec1', 'm.all', { factory: '666', date: TODAY });
var it = a1.att.items.find(x => x.dept === L1);
check('m.all att item count/events', it && it.count === 28 && it.events.length === 2 && it.srn === 'SRN0620A' && (it.mpNow === 25 || it.mpNow === 27), it);
var rn = it && it.rolesNow || {}, rnSum = Object.keys(rn).reduce((t, k) => t + rn[k], 0);
check('people there now by role (hourly target): sums to manpower now; absent operator gone', it && rnSum === it.mpNow && rn.Operator === it.roles.Operator - (it.mpNow === 25 ? 3 : 1), [it && it.roles, rn, it && it.mpNow]);
var pend = a1.out.groups.flatMap(g => g.lines);
check('output pending: L1 with srn list + mp 25 + plan', pend.length === 1 && pend[0].dept === L1 && pend[0].mp === 25 && pend[0].srns.some(s => s.srn === 'SRN0620A' && s.balance === 936), pend);
check('plan for today given to phone', a1.att.plan && a1.att.plan[L1 + '|SRN0620A'] && Math.abs(a1.att.plan[L1 + '|SRN0620A'].rate - 0.88) < 0.001, a1.att.plan);
// ========== 3. output save ==========
var o1 = call('rec1', 'm.outSave', { rid: 'o1', date: TODAY, factory: '666', dept: L1, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 150, other: 0, floor: pend[0].floor, allowOver: false, reason: 'machine down' });
var ds = dsRows(L1, 'STITCH'), p = ds.length ? parseJsonObj_(ds[0].payload) : {};
check('m.outSave: one Submitted row, payload right', o1.ok && ds.length === 1 && ds[0].status === 'Submitted' && p.output === 150 && p.operators === 21 && p.manpower === 27 && p.hours === 8 && p.floor === 'FAC666-Stitching Ground' && p.reason === 'machine down' && p.splits.length === 2, { o1: o1, p: p });
// plan like PMS = production man-hours (operators 19x8 + 2x4 + helpers 5x8 = 200) x 3600 / SAM 1200 s x LC 1 (plan qty 220 / daily target 220) = 600
check('plan output like PMS: man-hours x 3600 / SAM sec x LC', p.plan === 600 && p.planFrom === 'pms', p.plan);
check('HOURLY_LOG one row qty 150', readTab_(CFG.TABS.HOURLY_LOG).filter(r => r.dept === L1).length === 1);
var o1b = call('rec1', 'm.outSave', { rid: 'o1', date: TODAY, factory: '666', dept: L1, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 150, other: 0, floor: '', allowOver: false, reason: 'machine down' });
check('same rid output: no duplicate', o1b.ok && dsRows(L1, 'STITCH').length === 1 && readTab_(CFG.TABS.HOURLY_LOG).filter(r => r.dept === L1).length === 1);
var a2 = call('rec1', 'm.all', { factory: '666', date: TODAY });
check('after save: not pending, in waiting', a2.out.groups.flatMap(g => g.lines).length === 0 && a2.out.waiting.length === 1 && a2.out.waiting[0].status === 'Submitted' && a2.out.waiting[0].reason === 'machine down', a2.out);
// edit while waiting
var o2 = call('rec1', 'm.outSave', { rid: 'o2', date: TODAY, factory: '666', dept: L1, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 160, other: 0, floor: '', allowOver: false, reason: '' });
ds = dsRows(L1, 'STITCH'); p = parseJsonObj_(ds[0].payload);
check('edit while waiting: still one row, qty 160', o2.ok && ds.length === 1 && ds[0].status === 'Submitted' && p.output === 160 && readTab_(CFG.TABS.HOURLY_LOG).filter(r => r.dept === L1).length === 1, { ds: ds.length, p: p.output });
// zero output on another line (rec2 / L3)
call('rec2', 'att.save', { phone: true, rid: 'r4', date: TODAY, factory: '666', dept: L3, shift: 'Final', srn: 'SRN0621A', floor: 'First', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 10 }] });
var oz = call('rec2', 'm.outSave', { rid: 'o3', date: TODAY, factory: '666', dept: L3, shift: 'Final', slot: '17-18', srn: 'SRN0621A', qty: 0, other: 0, floor: '', allowOver: false, reason: '' });
var dz = dsRows(L3, 'STITCH');
check('zero output recorded + submitted', oz.ok && dz.length === 1 && dz[0].status === 'Submitted' && parseJsonObj_(dz[0].payload).output === 0, { oz: oz, dz: dz.length });
// ========== 4. admin review ==========
var ad = call('admin', 'm.all', { factory: '666', date: TODAY });
check('admin review list has both', ad.rev && ad.rev.items.length === 2 && ad.rev.items.find(x => x.dept === L1).edit.roles.Operator === 21, ad.rev);
var id1 = ad.rev.items.find(x => x.dept === L1).id, id3 = ad.rev.items.find(x => x.dept === L3).id;
var e1 = call('admin', 'm.reviewEdit', { id: id1, srn: 'SRN0620A', floor: 'First', output: 155, hours: 8, roles: { Operator: 20, Helper: 5, Paster: 1, 'Thread cutter': 0, 'End Line Checker': 0, 'Hand needle': 0 }, reason: 'admin fixed', approve: false });
p = parseJsonObj_(dsRows(L1, 'STITCH')[0].payload);
var ar = attRows(L1, TODAY);
check('reviewEdit: payload + attendance rows updated', e1.ok && e1.attChanged > 0 && !e1.attError && p.output === 155 && p.operators === 19 && p.manpower === 26 && p.floor === 'FAC666-Stitching First' && p.reason === 'admin fixed' && p.splits.length === 2 && ar.find(r => r.role === 'Operator').count === 20 && ar.find(r => r.role === 'Paster').count === 1 && ar.every(r => r.floor === 'FAC666-Stitching First'), { e1: e1, p: p, ar: ar });
sr = attSheetRows(L1, TODAY);
check('reviewEdit: HR sheet re-synced, status kept, paster added', sr.find(r => r.role === 'Paster') && sr.every(r => r.status === 'Approved') && sum(sr.filter(r => r.role === 'Operator'), 'count') === 19 /* 20 - 1 absent */, sr);
var rj = call('admin', 'm.reviewDecide', { ids: [id3], decision: 'reject', remark: 'wrong qty' });
check('reject: status Rejected + remark', rj.ok && dsRows(L3, 'STITCH')[0].status === 'Rejected' && dsRows(L3, 'STITCH')[0].remark === 'wrong qty', rj);
var a3 = call('rec2', 'm.all', { factory: '666', date: TODAY });
check('rejected line pending again with reason', a3.out.groups.flatMap(g => g.lines).some(l => l.dept === L3 && l.remark === 'wrong qty'), a3.out);
var ap = call('admin', 'm.reviewDecide', { ids: [e1.id || id1], decision: 'approve', remark: '', reasons: {} });
check('approve -> sent', ap.ok && ap.sent === 1 && dsRows(L1, 'STITCH')[0].status === 'Sent', ap);
var dataRows = ssById(ATTID).getSheetByName('Data').data.slice(1).filter(r => r && str_(r[2]) === L1);
var m0 = dataRows[0] || [], m1 = dataRows[1] || [];
check('Data sheet: 2 rows (8h group + half-day group)', dataRows.length === 2, dataRows);
check('Data row1: date/dept/srn/floor/shift/G=operators/hours/output/master/sup/plan/reason/roles', m0[0] === fmt(new Date(), 'd-MMM-yyyy') && m0[3] === 'SRN0620A' && m0[4] === 'FAC666-Stitching First' && m0[5] === 'Final' && m0[6] === 17 && m0[7] === 8 && m0[8] === 155 && m0[9] === 'SG01-Inch' && m0[10] === 'SG02-Sup' && m0[14] === 'admin fixed' && m0[22] === 5 && m0[23] === 1, m0);
check('Data row2: half-day group 4h, 2 operators, output 0, remark', m1[6] === 2 && m1[7] === 4 && m1[8] === 0 && /Half day/.test(String(m1[11])), m1);
check('import marked due after send', !!PROPS.IMPORT_DUE);
// cleanup must keep today's attendance
var cl = cleanupSent_();
check('cleanup keeps attendance, removes sent output copies', cl.att === 0 && cl.hourly === 1 && attRows(L1, TODAY).length > 0, cl);
var sentRow = dsRows(L1, 'STITCH').find(r => r.status === 'Sent'); var wrongStamp = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.cleaned_at && r.status !== 'Sent');
check('cleanup stamped the right row only', sentRow && sentRow.cleaned_at && wrongStamp.length === 0 && readTab_(CFG.TABS.HOURLY_LOG).filter(r => r.dept === L3).length === 1, { sent: sentRow && sentRow.cleaned_at, wrong: wrongStamp.length });
var a4 = call('rec1', 'm.all', { factory: '666', date: TODAY });
check('after cleanup: L1 not pending again, attendance still shown', !a4.out.groups.flatMap(g => g.lines).some(l => l.dept === L1) && a4.att.items.some(x => x.dept === L1), a4.out);
// ========== 5. transfer ==========
var t1 = call('rec1', 'm.trCreate', { date: TODAY, factory: '666', from_dept: L1, to_dept: L3, hour: 11, items: [{ role: 'Operator', count: 3 }] });
check('transfer create', t1.ok && t1.total === 3, t1);
check('transfer waiting: nothing changes on L1 or its main sheet yet', !attSheetRows(L1, TODAY).some(r => /transferred out/.test(r.remark)) && !readTab_(CFG.TABS.MANPOWER_EVENTS).some(e => String(e.note).indexOf('transfer:' + t1.id) === 0), attSheetRows(L1, TODAY));
var a5 = call('rec2', 'm.all', { factory: '666', date: TODAY });
check('receiver sees request', a5.att.incoming.length === 1 && a5.att.incoming[0].from === L1, a5.att.incoming);
var t2 = call('rec2', 'm.trDecide', { id: t1.id, decision: 'accept' });
var sr3 = attSheetRows(L3, TODAY);
check('accept: L3 sheet has 6h transferred-in row', t2.ok && sr3.some(r => r.role === 'Operator' && r.hours === 6 && r.count === 3 && /transferred in/.test(r.remark)), sr3);
sr = attSheetRows(L1, TODAY);
check('L1 sheet: 3 operators moved out (2h row)', sr.some(r => r.role === 'Operator' && r.hours === 2 && r.count === 3 && /transferred out/.test(r.remark)), sr);
var t3 = call('rec1', 'm.trCreate', { date: TODAY, factory: '666', from_dept: L1, to_dept: L3, hour: 14, items: [{ role: 'Helper', count: 2 }] });
var evBefore = readTab_(CFG.TABS.MANPOWER_EVENTS).length;
var t4 = call('rec2', 'm.trDecide', { id: t3.id, decision: 'reject' });
var trRows = readTab_(CFG.TABS.TRANSFERS);
check('transfer reject: right transfer row marked, nothing else changes', t4.ok && trRows.find(x => x.id === t3.id).status === 'Rejected' && trRows.find(x => x.id === t1.id).status === 'Accepted' && readTab_(CFG.TABS.MANPOWER_EVENTS).length === evBefore, { tr: trRows.map(x => x.id.slice(0, 4) + ':' + x.status), ev: readTab_(CFG.TABS.MANPOWER_EVENTS).length });
// ========== 6. cancel attendance ==========
var cx = call('rec2', 'att.save', { phone: true, rid: 'r9', date: TODAY, factory: '666', dept: L3, shift: 'Final', rows: [] });
check('cancel: sheet rows removed', cx.ok && attSheetRows(L3, TODAY).length === 0 && attRows(L3, TODAY).length === 0, attSheetRows(L3, TODAY));
// ========== 7. users ==========
var us = call('admin', 'users.save', { user_id: '', name: 'New Rec', pin: '4444', role: 'Data Collector', factory: '666', depts: [L2], active: true });
check('users.save + login', us.ok && post({ action: 'login', pin: '4444' }).ok, us);
// ========== 8. staff names (Supervisor / Incharge list for the phone dropdowns) ==========
var stA = call('admin', 'staff.save', { name: 'Test Sup One', kind: 'Supervisor' });
var stL = call('rec1', 'staff.list', {});
check('staff.save: name in the supervisor list', stA.ok && stL.supervisors.indexOf('Test Sup One') >= 0, stL.supervisors);
var stR = call('admin', 'staff.remove', { name: 'Test Sup One', kind: 'Supervisor' });
var stL2 = call('rec1', 'staff.list', {});
var stRow = readTab_(CFG.TABS.MASTERS).filter(r => r.type === 'STAFF' && r.key === 'Test Sup One');
check('staff.remove: hidden, active=FALSE in the right column', stR.ok && stL2.supervisors.indexOf('Test Sup One') < 0 && stRow.length === 1 && String(stRow[0].active).toUpperCase() === 'FALSE' && stRow[0].value === 'Supervisor' && /admin|Admin/.test(String(stRow[0].extra)), stRow);
var stA2 = call('admin', 'staff.save', { name: 'test sup one', kind: 'Supervisor' });
var stRow2 = readTab_(CFG.TABS.MASTERS).filter(r => r.type === 'STAFF' && r.key.toLowerCase() === 'test sup one');
check('staff.save again: same row re-activated (no duplicate)', stA2.ok && stRow2.length === 1 && String(stRow2[0].active).toUpperCase() === 'TRUE' && call('rec1', 'staff.list', {}).supervisors.indexOf('Test Sup One') >= 0, stRow2);
var hidden = call('admin', 'staff.remove', { name: 'Name From History', kind: 'Incharge' });
check('staff.remove of a name not in SETTINGS: hidden by a new row', hidden.ok && readTab_(CFG.TABS.MASTERS).some(r => r.type === 'STAFF' && r.key === 'Name From History' && String(r.active).toUpperCase() === 'FALSE'));
check('staff.remove: bad kind rejected', call('admin', 'staff.remove', { name: 'X', kind: 'Boss' }).ok === false);
// ========== 9. notifications (reply.notify, sent by the Worker) ==========
var nTo = (r, id) => (r.notify || []).some(n => n.to.indexOf(id) >= 0);
check('notify: attendance save -> admin, not the saver', nTo(s1, 'admin') && !nTo(s1, 'rec1') && /Attendance · Line 1-SL001/.test(s1.notify[0].title) && /by Ravi/.test(s1.notify[0].body), s1.notify);
check('notify: same rid resent -> no second notification', !s1b.notify, s1b.notify);
check('notify: output saved -> admin, opens Approve', nTo(o1, 'admin') && o1.notify[0].url === '#mrev' && /Output for approval/.test(o1.notify[0].title) && /150 pcs/.test(o1.notify[0].body), o1.notify);
check('notify: transfer request -> recorder of the receiving line only', nTo(t1, 'rec2') && !nTo(t1, 'rec1') && !nTo(t1, 'admin') && /Transfer request · Line 1-SL001 → /.test(t1.notify[0].title), t1.notify);
check('notify: transfer accepted -> who asked + admin, not the one who accepted', nTo(t2, 'rec1') && nTo(t2, 'admin') && !nTo(t2, 'rec2') && /Transfer accepted/.test(t2.notify[0].title), t2.notify);
check('notify: transfer rejected -> who asked + admin', nTo(t4, 'rec1') && nTo(t4, 'admin') && /Transfer rejected/.test(t4.notify[0].title), t4.notify);
check('notify: output sent back -> recorder of that line (L3: rec2) with the reason', nTo(rj, 'rec2') && !nTo(rj, 'rec1') && !nTo(rj, 'admin') && /Output sent back/.test(rj.notify[0].title) && /wrong qty/.test(rj.notify[0].body), rj.notify);
check('notify: output approved -> line recorder', nTo(ap, 'rec1') && /Output approved/.test(ap.notify[0].title), ap.notify);
var nr = call('rec1', 'm.out', {});
check('notify: reads carry no notify', !nr.notify);
var ps = call('rec1', 'push.sub', { sub: { endpoint: 'https://push.example/abc', keys: { p256dh: 'x', auth: 'y' } } });
check('push.sub: confirms the user', ps.ok && ps.user_id === 'rec1' && call('rec1', 'push.sub', { sub: {} }).ok === false, ps);
// ========== 10. transfers: once-only by rid; notification to the recorder named on the receiving line's attendance ==========
var aL2 = call('admin', 'att.save', { phone: true, rid: 'aL2', date: TODAY, factory: '666', dept: L2, shift: 'Final', srn: 'SRN0620A', floor: 'First', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 10 }, { role: 'Helper', hours: 8, count: 2 }] });
var trBefore = readTab_(CFG.TABS.TRANSFERS).length;
var tx1 = call('rec1', 'm.trCreate', { rid: 'tx1', date: TODAY, factory: '666', from_dept: L1, to_dept: L2, hour: 15, items: [{ role: 'Helper', count: 1 }] });
var tx1b = call('rec1', 'm.trCreate', { rid: 'tx1', date: TODAY, factory: '666', from_dept: L1, to_dept: L2, hour: 15, items: [{ role: 'Helper', count: 1 }] });
check('m.trCreate with the same rid twice: one transfer, second reply has no notify', aL2.ok && tx1.ok && tx1b.ok && tx1b.id === tx1.id && readTab_(CFG.TABS.TRANSFERS).length === trBefore + 1 && !tx1b.notify, [aL2.message, tx1.message, readTab_(CFG.TABS.TRANSFERS).length - trBefore]);
var newRec = readTab_(CFG.TABS.USERS).filter(u => u.name === 'New Rec')[0];
check('transfer request -> the recorder named on L2 attendance (Admin), not the other L2 user', nTo(tx1, 'admin') && !nTo(tx1, newRec.user_id) && !nTo(tx1, 'rec1'), tx1.notify);
var td1 = call('admin', 'm.trDecide', { rid: 'td1', id: tx1.id, decision: 'reject' });
var td1b = call('admin', 'm.trDecide', { rid: 'td1', id: tx1.id, decision: 'reject' });
check('m.trDecide same rid twice: applied once, requester told once', td1.ok && td1b.ok && nTo(td1, 'rec1') && !td1b.notify, [td1, td1b]);
check('transfer to L1 (Admin also named there after the edit): Admin told, sender not', (function () { var r = call('rec1', 'm.trCreate', { rid: 'tx2', date: TODAY, factory: '666', from_dept: L2, to_dept: L1, hour: 16, items: [{ role: 'Operator', count: 1 }] }); return r.ok && nTo(r, 'admin') && !nTo(r, 'rec1'); })());
appendRows_(CFG.TABS.ATT_DAILY, [{ id: 'x1', date: TODAY, factory: '666', dept: 'FAC666-Line 9-SL009', shift: 'Final', role: 'Operator', hours: 8, count: 5, entered_by: 'Ravi', entered_at: '', srn: '', supervisor: '', incharge: '', qc_names: '', keep_status: '', floor: '' }]); invalidateDaily_(CFG.TABS.ATT_DAILY);
var rec1u = usersRows_().filter(u => u.user_id === 'rec1')[0];
var selfN = notifyFor_('m.trCreate', { date: TODAY, factory: '666', from_dept: L1, to_dept: 'FAC666-Line 9-SL009', hour: 12, items: [{ role: 'Operator', count: 1 }] }, rec1u, { ok: true, id: 'z' });
var otherN = notifyFor_('m.trCreate', { date: TODAY, factory: '666', from_dept: L1, to_dept: 'FAC666-Line 9-SL009', hour: 12, items: [{ role: 'Operator', count: 1 }] }, usersRows_().filter(u => u.user_id === 'rec2')[0], { ok: true, id: 'z2' });
check('transfer to a line whose only recorder is the sender: nobody told (not the admins either)', selfN === null, selfN);
check('same line, someone else sends: the recorder named there (Ravi) is told', otherN && otherN[0].to.join() === 'rec1', otherN);
// ========== 11. a recorder sees only the lines whose attendance they filled ==========
var nrTok = post({ action: 'login', pin: '4444' }); TOK.newrec = nrTok.token;
var attOf = (who) => call(who, 'm.att', { date: TODAY, factory: '666' });
var a1 = attOf('rec1'), a2 = attOf('newrec');
check('line filled only by the admin (L2): every user of the line sees it', a1.items.some(x => x.dept === L2) && a2.items.some(x => x.dept === L2), [a1.items.map(x => x.dept), a2.items.map(x => x.dept)]);
var nrSave = call('newrec', 'att.save', { phone: true, rid: 'nr1', date: TODAY, factory: '666', dept: L2, shift: 'Final', srn: 'SRN0620A', floor: 'First', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 9 }] });
a1 = attOf('rec1'); a2 = attOf('newrec');
var pickL2 = a1.lines.filter(l => l.dept === L2)[0];
check('L2 filled by New Rec: New Rec sees it, Ravi does not (picker says whose)', nrSave.ok && a2.items.some(x => x.dept === L2) && !a1.items.some(x => x.dept === L2) && pickL2 && pickL2.filled && pickL2.by === 'New Rec', [nrSave.message, a1.items.map(x => x.dept), pickL2]);
check('Ravi still sees his own line L1', a1.items.some(x => x.dept === L1));
check('admin sees every filled line', attOf('admin').items.some(x => x.dept === L2) && attOf('admin').items.some(x => x.dept === L1));
var tx3 = call('rec1', 'm.trCreate', { rid: 'tx3', date: TODAY, factory: '666', from_dept: L1, to_dept: L2, hour: 13, items: [{ role: 'Helper', count: 1 }] });
check('transfer to L2: request shows for New Rec (L2 recorder), not for Ravi, and goes to New Rec', tx3.ok && attOf('newrec').incoming.some(t => t.id === tx3.id) && !attOf('rec1').incoming.some(t => t.id === tx3.id) && nTo(tx3, nrTok.user.user_id), [tx3.message, tx3.notify]);
// ========== 12. phone: any recorder may fill any line; the line then belongs to the recorder named on it ==========
var r1L3 = call('rec1', 'att.save', { phone: true, rid: 'r1L3', date: TODAY, factory: '666', dept: L3, shift: 'Final', srn: 'SRN0620A', floor: 'Second', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 7 }] });
var A1 = attOf('rec1'), A2 = attOf('rec2');
check('Ravi (not assigned L3) can fill L3 on the phone', r1L3.ok, r1L3);
check('picker lists only the lines the recorder has access to (user, 11 Dec 2026): Ravi L1 L2, Mohan L3', A1.lines.map(l => l.dept).join() === [L1, L2].join() && A2.lines.map(l => l.dept).join() === L3, [A1.lines.map(l => l.dept), A2.lines.map(l => l.dept)]);
check('L3 card: Ravi sees it, Mohan (assigned L3) does not; picker tells Mohan whose it is', A1.items.some(x => x.dept === L3) && !A2.items.some(x => x.dept === L3) && A2.lines.filter(l => l.dept === L3)[0].by === 'Ravi', [A2.items.map(x => x.dept), A2.lines]);
var O1 = call('rec1', 'm.out', { factory: '666' }), O2 = call('rec2', 'm.out', { factory: '666' });
var hasL3 = o => (o.groups || []).some(g => g.lines.some(l => l.dept === L3 && l.date === TODAY));
check('Output pending of L3 today: Ravi has it, Mohan does not', hasL3(O1) && !hasL3(O2), [hasL3(O1), hasL3(O2)]);
var txL3 = call('newrec', 'm.trCreate', { rid: 'txL3', date: TODAY, factory: '666', from_dept: L2, to_dept: L3, hour: 12, items: [{ role: 'Operator', count: 1 }] });
var badDecide = call('rec2', 'm.trDecide', { rid: 'bd1', id: txL3.id, decision: 'accept' });
var goodDecide = call('rec1', 'm.trDecide', { rid: 'gd1', id: txL3.id, decision: 'accept' });
check('transfer to L3: only its recorder (Ravi) can accept', txL3.ok && nTo(txL3, 'rec1') && !nTo(txL3, 'rec2') && badDecide.ok === false && badDecide.error === 'PERM' && goodDecide.ok, [txL3.message, badDecide, goodDecide.message]);
// ========== 13. notification status / test routes ==========
var pst = call('admin', 'push.status', {}), pstR = call('rec1', 'push.status', {}), ptt = call('rec1', 'push.test', {});
check('push.status: admin gets the active users, a recorder is refused', pst.ok && pst.users.some(u => u.id === 'rec1' && u.name === 'Ravi') && pstR.ok === false && pstR.error === 'PERM', [pstR]);
check('push.test: confirms who asked', ptt.ok && ptt.user_id === 'rec1');
// ========== 14. accept a transfer and split the people over several lines ==========
var sp = call('newrec', 'm.trCreate', { rid: 'sp1', date: TODAY, factory: '666', from_dept: L2, to_dept: L1, hour: 14, items: [{ role: 'Operator', count: 4 }] });
var spBad1 = call('rec1', 'm.trDecide', { rid: 'spb1', id: sp.id, decision: 'accept', allocations: [{ dept: L1, role: 'Operator', count: 2 }, { dept: L3, role: 'Operator', count: 3 }] });
var spBad2 = call('rec1', 'm.trDecide', { rid: 'spb2', id: sp.id, decision: 'accept', allocations: [{ dept: L1, role: 'Operator', count: 2 }, { dept: L2, role: 'Operator', count: 2 }] });
check('split: not more than came, and not back to the line they came from', sp.ok && spBad1.ok === false && /4 came, 5 placed/.test(spBad1.message) && spBad2.ok === false && /reject/.test(spBad2.message), [sp.message, spBad1.message, spBad2.message]);
var l3SheetBefore = attSheetRows(L3, TODAY).length;
var spOk = call('rec1', 'm.trDecide', { rid: 'spok', id: sp.id, decision: 'accept', allocations: [{ dept: L1, role: 'Operator', count: 2 }, { dept: L3, role: 'Operator', count: 2 }] });
var spEv = readTab_(CFG.TABS.MANPOWER_EVENTS).filter(e => e.event === 'TRANSFER_IN' && String(e.note).indexOf('transfer:' + sp.id) === 0);
var spRow = readTab_(CFG.TABS.TRANSFERS).filter(t => t.id === sp.id)[0];
check('split: 2 in on L1 and 2 in on L3, allocations kept, status Accepted', spOk.ok && spEv.length === 2 && spEv.some(e => e.dept === L1 && +e.count === 2) && spEv.some(e => e.dept === L3 && +e.count === 2) && spRow.status === 'Accepted' && JSON.parse(spRow.allocations).length === 2, [spOk.message, spEv.map(e => e.dept + ':' + e.count)]);
var l3Sheet = attSheetRows(L3, TODAY);
check('split: L3 main sheet has the 2 transferred-in operators', l3Sheet.some(r => r.role === 'Operator' && r.count === 2 && /transferred in/.test(r.remark)), l3Sheet);
var spView = call('rec1', 'm.att', { date: TODAY, factory: '666' });
var l3Item = spView.items.filter(x => x.dept === L3)[0], l1Item = spView.items.filter(x => x.dept === L1)[0];
check('split: each line card lists the transfer with its own people', l3Item && l3Item.transfers.some(t => t.id === sp.id && t.total === 2) && l1Item.transfers.some(t => t.id === sp.id && t.total === 2), [l3Item && l3Item.transfers]);
check('split: requester + admin told where they went', nTo(spOk, nrTok.user.user_id) && nTo(spOk, 'admin') && /Line 1-SL001 \(2 Operator\), Line 3-SL003 \(2 Operator\)/.test(spOk.notify[0].body), spOk.notify);
var plain = call('newrec', 'm.trCreate', { rid: 'sp2', date: TODAY, factory: '666', from_dept: L2, to_dept: L1, hour: 15, items: [{ role: 'Operator', count: 1 }] });
var plainOk = call('rec1', 'm.trDecide', { rid: 'sp2ok', id: plain.id, decision: 'accept' });
check('accept without a split: all to the receiving line (as before)', plainOk.ok && readTab_(CFG.TABS.MANPOWER_EVENTS).some(e => e.event === 'TRANSFER_IN' && String(e.note).indexOf('transfer:' + plain.id) === 0 && e.dept === L1 && +e.count === 1));
// ========== 15. accept fewer than asked (8 of 10): only those move, the rest is not transferred ==========
var pa = call('newrec', 'm.trCreate', { rid: 'pa1', date: TODAY, factory: '666', from_dept: L2, to_dept: L1, hour: 16, items: [{ role: 'Operator', count: 2 }] });
var paNone = call('rec1', 'm.trDecide', { rid: 'pa0', id: pa.id, decision: 'accept', allocations: [] });
var paOk = call('rec1', 'm.trDecide', { rid: 'pa2', id: pa.id, decision: 'accept', allocations: [{ dept: L1, role: 'Operator', count: 1 }] });
var paEv = readTab_(CFG.TABS.MANPOWER_EVENTS).filter(e => String(e.note).indexOf('transfer:' + pa.id) === 0);
check('accept fewer: nobody accepted is refused; 1 of 2 -> 1 out of L2, 1 into L1', pa.ok && paNone.ok === false && /reject/.test(paNone.message) && paOk.ok && paOk.accepted === 1 && paOk.came === 2 &&
  paEv.some(e => e.event === 'TRANSFER_OUT' && e.dept === L2 && +e.count === 1) && paEv.some(e => e.event === 'TRANSFER_IN' && e.dept === L1 && +e.count === 1) && paEv.length === 2, [pa.message, paNone.message, paOk.message, paEv.map(e => e.event + ':' + e.dept + ':' + e.count)]);
check('accept fewer: sender told 1 of 2, 1 not accepted', nTo(paOk, nrTok.user.user_id) && /partly accepted/.test(paOk.notify[0].title) && /1 of 2 people/.test(paOk.notify[0].body) && /1 not accepted/.test(paOk.notify[0].body), paOk.notify);
var paView = call('newrec', 'm.att', { date: TODAY, factory: '666' });
var paL2 = (paView.items.filter(x => x.dept === L2)[0] || {}).transfers || [];
check('accept fewer: the sending line shows 1 went (of 2 asked)', paL2.some(t => t.id === pa.id && t.total === 1 && t.asked === 2), paL2);
check('accept fewer: L2 main sheet shows the 1 operator moved out at 16:00', attSheetRows(L2, TODAY).some(r => r.role === 'Operator' && r.count === 1 && /transferred out 16:00/.test(r.remark)), attSheetRows(L2, TODAY));
// a waiting request keeps its people: they cannot be asked for twice
var l2Ops = attRows(L2, TODAY).filter(r => r.role === 'Operator').reduce((a, r) => a + +r.count, 0);
var outNow = readTab_(CFG.TABS.MANPOWER_EVENTS).filter(e => e.dept === L2 && e.event === 'TRANSFER_OUT').reduce((a, e) => a + +e.count, 0);
var waiting = readTab_(CFG.TABS.TRANSFERS).filter(t => t.status === 'Pending' && t.from_dept === L2 && t.date === TODAY).reduce((a, t) => a + JSON.parse(t.items).reduce((b, i) => b + +i.count, 0), 0);
var free = l2Ops - outNow - waiting;
var hold = call('newrec', 'm.trCreate', { rid: 'h1', date: TODAY, factory: '666', from_dept: L2, to_dept: L3, hour: 16, items: [{ role: 'Operator', count: free }] });
var hold2 = call('newrec', 'm.trCreate', { rid: 'h2', date: TODAY, factory: '666', from_dept: L2, to_dept: L1, hour: 16, items: [{ role: 'Operator', count: 1 }] });
check('people in a waiting request cannot be transferred again', free > 0 && hold.ok && hold2.ok === false && /Only 0 Operator available/.test(hold2.message), [free, hold.message, hold2.message]);
// ========== 16. Report tab: SRN day-wise report (and the admin Review report on the same builder) ==========
var rp = call('rec1', 'm.srnReport', { factory: '666', srn: 'srn0620a' });
var rpL1 = rp.lines && rp.lines.filter(l => l.dept === L1)[0];
check('srn report: lines of the SRN with output, L1 report day-wise with cumulative total', rp.ok && rp.srn === 'SRN0620A' && rpL1 && rpL1.output > 0 && rp.dept && rp.rows.length > 0 && rp.rows[rp.rows.length - 1].total >= rp.rows[0].total, [rp.message, rp.lines, rp.dept]);
var rp1 = call('rec2', 'm.srnReport', { factory: '666', srn: 'SRN0620A', dept: L1 });
check('srn report for a chosen line: that line, any user may read it', rp1.ok && rp1.dept === L1 && rp1.head.line === L1 && rp1.rows.some(x => x.actual > 0), [rp1.message, rp1.head]);
check('srn report: bad SRN refused', call('rec1', 'm.srnReport', { factory: '666', srn: 'x' }).ok === false);
var anyRev = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.type === 'STITCH')[0];
var rv = call('admin', 'm.reviewReport', { id: anyRev.id });
check('admin review report still works on the shared builder', rv.ok && rv.head && rv.head.line === anyRev.dept && Array.isArray(rv.rows) && call('rec1', 'm.reviewReport', { id: anyRev.id }).ok === false, [rv.message]);
// ========== 17. the main sheet has no empty rows: rows are added; approved rows that did not reach it are sent again ==========
var dataSh = ssById(ATTID).getSheetByName('Data');
var pendRows = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.type === 'STITCH' && (r.status === 'Submitted'));
if (!pendRows.length) { call('rec1', 'm.outSave', { rid: 'full1', date: TODAY, factory: '666', dept: L3, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 5, other: 0, floor: 'Second', allowOver: true, reason: '' }); pendRows = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.type === 'STITCH' && r.status === 'Submitted'); }
var target = pendRows[0];
dataSh.maxRows = dataSh.getLastRow();   // sheet full: not one empty row
var before17 = dataSh.getLastRow();
var apFull = call('admin', 'm.reviewDecide', { ids: [target.id], decision: 'approve', remark: '', reasons: {} });
var st17 = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.id === target.id)[0].status;
check('sheet without empty rows: rows added, output written, row Sent', apFull.ok && apFull.sent === 1 && st17 === 'Sent' && dataSh.getLastRow() > before17 && dataSh.maxRows > before17, [apFull, st17, before17, dataSh.getLastRow(), dataSh.maxRows]);
// an Approved row left behind (send failed earlier) goes in the background (m.warm), once
var left = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.type === 'STITCH' && r.status === 'Sent')[0];
setField_(CFG.TABS.DAY_SUMMARY, left._row, 'status', 'Approved'); invalidateDaily_(CFG.TABS.DAY_SUMMARY);
var leftSig = stitchSig_(finalRow_(left, parseJsonObj_(left.payload)).rows[0]);   // a send that failed: its row is not in the sheet
dataSh.data = dataSh.data.filter((r, i) => i === 0 || !r || stitchSig_({ date: r[0], dept: r[2], srn: r[3], shift: r[5], manpower: r[6], hours: r[7], output: r[8] }) !== leftSig);
var rowsBefore = dataSh.getLastRow();
var w1 = call('rec2', 'm.warm', {}), afterW1 = dataSh.getLastRow();
var w2 = call('rec2', 'm.warm', {}), afterW2 = dataSh.getLastRow();
check('approved row left behind: sent by m.warm, only once', w1.ok && w1.resent === 1 && afterW1 > rowsBefore && readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.id === left.id)[0].status === 'Sent' && (w2.resent || 0) === 0 && afterW2 === afterW1, [w1, w2, rowsBefore, afterW1, afterW2]);
// ========== 18. shift output done -> the OT output of the same line still pending and can be saved ==========
var otAtt = call('rec1', 'att.save', { phone: true, rid: 'ot18', date: TODAY, factory: '666', dept: L3, shift: 'OT', srn: 'SRN0620A', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 2, count: 6 }] });
var finSt = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.date === TODAY && r.dept === L3 && r.type === 'STITCH' && (r.shift || 'Final') === 'Final').map(r => r.status);
var mo18 = call('rec1', 'm.out', { factory: '666' });
var otPend = (mo18.groups || []).some(g => g.lines.some(l => l.dept === L3 && l.date === TODAY && l.shift === 'OT'));
check('shift output of L3 already ' + (finSt[0] || 'none') + ': L3 OT output is still pending', otAtt.ok && finSt.length && otPend, [otAtt.message, finSt, mo18.groups && mo18.groups.map(g => g.lines.map(l => l.dept.slice(-5) + ':' + l.shift))]);
var otSave = call('rec1', 'm.outSave', { rid: 'ots18', date: TODAY, factory: '666', dept: L3, shift: 'OT', slot: '21-22', srn: 'SRN0620A', qty: 30, other: 0, floor: '', allowOver: true, reason: '' });
var ds18 = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.date === TODAY && r.dept === L3 && r.type === 'STITCH');
check('OT output saves and goes for approval; the shift row keeps its status', otSave.ok && ds18.some(r => r.shift === 'OT' && r.status === 'Submitted') && ds18.filter(r => (r.shift || 'Final') === 'Final').map(r => r.status).join() === finSt.join(), [otSave.message, ds18.map(r => (r.shift || 'Final') + ':' + r.status)]);
// ========== 19. PMS: one list for everybody, every unshipped SRN; search finds shipped ones ==========
var pm1 = call('rec1', 'm.pms', { factory: '666' }), pm2 = call('rec2', 'm.pms', { factory: '666' });
check('PMS: same list for every user, names include every SRN of the list', pm1.ok && JSON.stringify(pm1.rows.map(r => r.srn)) === JSON.stringify(pm2.rows.map(r => r.srn)) && pm1.rows.every(r => pm1.names.indexOf(r.srn) >= 0) && pm1.rows.every(r => !r.isShipped), [pm1.message, pm1.rows.length, pm1.names.length]);
var pf = call('rec1', 'm.pmsFind', { factory: '666', q: '620' });
check('PMS search by number: finds SRN0620A', pf.ok && pf.rows.some(r => r.srn === 'SRN0620A'), [pf.message, pf.rows.map(r => r.srn)]);
check('PMS search needs 2+ characters', call('rec1', 'm.pmsFind', { factory: '666', q: '6' }).rows.length === 0);
// ========== 20. PDR: master-wise report of a date ==========
var pdr = call('rec1', 'm.pdr', { factory: '666', date: TODAY });
var allLines = pdr.ok ? [].concat.apply([], pdr.masters.map(m => m.lines)) : [];
var l3ot = allLines.filter(l => l.dept === L3)[0];
check('PDR: masters with their lines, output from the main sheet + pending app output, shift + OT hours', pdr.ok && pdr.masters.length >= 1 && allLines.some(l => l.dept === L1 && l.out > 0) && l3ot && l3ot.hoursOt === 2 && l3ot.pending === true && pdr.masters.every(m => m.master && m.lines.length), [pdr.message, pdr.masters && pdr.masters.map(m => m.master + ':' + m.lines.map(l => l.dept.slice(-5) + '/' + l.out + '/' + l.hours + '+' + l.hoursOt).join(','))]);
check('PDR: achievement % = actual / plan output', allLines.every(l => l.planOut === '' || Math.abs(l.ach - Math.round(l.out * 1000 / l.planOut) / 10) < 0.01) && (pdr.total.out === allLines.reduce((a, l) => a + l.out, 0)), pdr.total);
check('PDR: each line carries its supervisor', allLines.every(l => typeof l.supervisor === 'string') && allLines.some(l => l.supervisor), allLines.map(l => l.supervisor));
check('PDR: bad date refused', call('rec1', 'm.pdr', { factory: '666', date: 'x' }).ok === false);
// ========== 21. plan: learning curve (col P) and 100% after the plan's last day; PDR plan = rate × actual man-hours ==========
check('learning curve values: "60%", 0.6, 60, blank', planLc_('60%') === 60 && planLc_(0.6) === 60 && planLc_(60) === 60 && planLc_('') === 100);
var D0 = (function () { var d = new Date(TODAY + 'T00:00:00'); d.setDate(d.getDate() - 2); return d.toISOString().slice(0, 10); })();
md.data[3] = []; md.data[3][10] = JSON.stringify(['ts', 'SRN0620A', 'TOTE', L3, D0.split('-').reverse().join('/'), 'Mon', 100, 0, '{}', 10, '{}', 10, 10, 100, '', '50%']);
cacheDelBig_('plan_agg'); cacheDelBig_('plan_lc'); try { CacheService.getScriptCache().remove('plan_agg#t'); } catch (e) {}
var pD0 = planOf_(D0, L3, 'SRN0620A'), pAfter = planOf_(TODAY, L3, 'SRN0620A'), pL1 = planOf_(TODAY, L1, 'SRN0620A');
check('plan day at 50%: rate of the day 1.0, full rate 2.0', pD0 && Math.abs(pD0.rate - 1) < 1e-9 && pD0.lc === 50 && Math.abs(pD0.rate100 - 2) < 1e-9, pD0);
check('after the last plan day: 100% of the rate (2.0)', pAfter && pAfter.after === true && pAfter.lc === 100 && Math.abs(pAfter.rate - 2) < 1e-9, pAfter);
check('no plan before the plan starts / other SRN', planOf_(D0, L1, 'SRN0620A') === null && planOf_(TODAY, L3, 'SRN9999X') === null);
var pdr2 = call('admin', 'm.pdr', { factory: '666', date: TODAY });
var lines2 = [].concat.apply([], pdr2.masters.map(m => m.lines));
var pl1 = lines2.filter(l => l.dept === L1 && l.srn === 'SRN0620A')[0], pl2 = lines2.filter(l => l.dept === L3 && l.srn === 'SRN0620A')[0];
check('PDR plan output like PMS: man-hours × 3600 ÷ SAM sec × LC (L1, plan day)', pl1 && pl1.planFrom === 'pms' && pl1.sam === 1200 && pl1.planOut === Math.round(pl1.manhours * 3600 / 1200 * hourlyLc_(TODAY, L1, 'SRN0620A')), [pl1, hourlyLc_(TODAY, L1, 'SRN0620A')]);
check('PDR after the plan ended (L3): LC 100% × man-hours × 3600 ÷ SAM sec', pl2 && pl2.planFrom === 'pms' && pl2.lc === 100 && pl2.planOut === Math.round(pl2.manhours * 3600 / 1200), pl2);
// no plan for the line: Making Bulletin SAM (20 min for SRN0620A) × the SRN's learning curve that day (L1 plan: 100%)
md.data[3][10] = JSON.stringify(['ts', 'SRN0999Z', 'X', L3, D0.split('-').reverse().join('/'), 'Mon', 100, 0, '{}', 10, '{}', 10, 10, 100, '', '50%']);
cacheDelBig_('plan_agg'); cacheDelBig_('plan_lc'); try { CacheService.getScriptCache().remove('plan_agg#t'); } catch (e) {}
var pdr3 = call('admin', 'm.pdr', { factory: '666', date: TODAY });
var pl3 = [].concat.apply([], pdr3.masters.map(m => m.lines)).filter(l => l.dept === L3 && l.srn === 'SRN0620A')[0];
check('PDR without a line plan: LC 1 × man-hours × 3600 ÷ SAM sec', pl3 && pl3.planFrom === 'pms' && pl3.sam === 1200 && pl3.lc === 100 && pl3.planOut === Math.round(pl3.manhours * 3600 / 1200), pl3);
// ========== 22. PDR: endline (checked / pass) after the actual output, and floor-wise packing ==========
seed(SOURCE_IDS.ENDLINE, 'Quality Endline data', [['h'], ['h'],
  ['13-Oct-2026', 'FAC666', TODAY, 'SRN0620A', 'TOTE', L1, 'Ground', 'Q1', 8, 100, 95, 5],
  ['13-Oct-2026', 'FAC666', TODAY, 'SRN0620A', 'TOTE', L2, 'Ground', 'Q2', 8, 50, 48, 2],
  ['13-Oct-2026', 'FAC117', TODAY, 'SRN0620A', 'TOTE', L1, 'Ground', 'Q3', 8, 999, 999, 0]]);
var PK = [['ts', 'srn', 'date', 'x', 'qty', 'ctn', 'pcs', 'x', 'factory', 'x', 'x', 'x', 'x', 'press', 'sup', 'chk', 'tc', 'help', 'hrs', 'x', 'x', 'x', 'floor', 'item']];
PK.push(['t', 'SRN0620A', TODAY, '', 300, 10, 30, '', '666', '', '', '', '', 2, 'SG00505-Pack Sup', 3, 1, 2, 8, '', '', '', 'FAC666-Packing Ground', 'TOTE']);
PK.push(['t', 'SRN0620A', TODAY, '', 200, 7, 30, '', '666', '', '', '', '', 2, 'SG00505-Pack Sup', 3, 1, 2, 4, '', '', '', 'FAC666-Packing Ground', 'TOTE']);
PK.push(['t', 'SRN0621A', TODAY, '', 120, 4, 30, '', '666', '', '', '', '', 1, '', 1, 0, 1, 8, '', '', '', 'FAC666-Packing First', 'BAG']);
seed(SOURCE_IDS.PACKING, 'Finishing_Res', PK);
var pdr4 = call('admin', 'm.pdr', { factory: '666', date: TODAY });
var l4 = [].concat.apply([], pdr4.masters.map(m => m.lines));
var e1 = l4.filter(l => l.dept === L1 && l.srn === 'SRN0620A')[0], e2 = l4.filter(l => l.dept === L2 && l.srn === 'SRN0620A')[0];
check('PDR endline: checked / pass on the line (other factory left out)', e1 && e1.endChecked === 100 && e1.endPass === 95, e1);
check('PDR endline of a line without stitching that day: listed too', e2 && e2.endOnly && e2.endPass === 48 && pdr4.total.endPass === 143, [e2, pdr4.total]);
var pk = pdr4.packing || [], gr = pk.filter(f => f.floor === 'FAC666-Packing Ground')[0];
check('PDR packing floor-wise: per floor and SRN, pcs + cartons added, manpower, hours, supervisor', pk.length === 2 && gr && gr.qty === 500 && gr.cartons === 17 && gr.rows[0].mp === 8 && gr.rows[0].hours === 8 && gr.rows[0].supervisor === 'Pack Sup', pk);
// ========== 23. cutting: import of 'cutting data_R' (date, SRN, intent, fabric, qty) and the report's cutting part ==========
var cj = IMPORT_JOBS.filter(j => j.tgt === 'Cutting Data')[0];
var cs = shapeJob_(cj, [['14-Oct-2026 09:55:47', '13-Oct-2026', 'SRN0620A', 'CA0001750', 'Poly | Quilted', 600, 81.5, 8], ['', '28/05/2026', 'SRN0610A', 'CA0001630', 'Jacquard', 250, 43, 8]]);
check('cutting import keeps date, SRN, intent, fabric, qty (col L)', MASTER_PUSH.some(m => m.col === 12 && m.sheet === 'Cutting Data' && m.width === 5) && cs.width === 5 && cs.values[0].join('|') === '13-Oct-2026|SRN0620A|CA0001750|Poly | Quilted|600', cs);
check('cutting dates: 06-Oct-2026 and 05/06/2026 (day first)', cutDate_('06-Oct-2026') === '2026-10-06' && cutDate_('05/06/2026') === '2026-06-05' && cutDate_('') === '', [cutDate_('06-Oct-2026'), cutDate_('05/06/2026')]);
var TD = TODAY.split('-'), MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+TD[1] - 1];
md.data[2][11] = JSON.stringify([TD[2] + '-' + MON + '-' + TD[0], 'SRN0620A', 'CA1', 'Poly Quilted', 600, ]);
md.data[3][11] = JSON.stringify([TD[2] + '/' + TD[1] + '/' + TD[0], 'SRN0620A', 'CA2', 'Lining', 250]);
md.data[4] = md.data[4] || []; md.data[4][11] = JSON.stringify([TD[2] + '-' + MON + '-' + TD[0], 'SRN0620A', 'CA1', 'Poly Quilted', 100]);
md.data[5] = md.data[5] || []; md.data[5][11] = JSON.stringify(['01-Jan-2020', 'SRN0620A', 'CA9', 'Old', 999]);
var cut = pdrCutting_('666', TODAY);
check('cutting of the date (kept for later, not in the report): SRN-wise, fabric rows added up (other dates left out)', cut.length === 1 && cut[0].srn === 'SRN0620A' && cut[0].qty === 950 && cut[0].rows.length === 2 && cut[0].rows[0].fabric === 'Poly Quilted' && cut[0].rows[0].qty === 700 && cut[0].rows[0].intent === 'CA1', cut);
seed(SOURCE_IDS.CUTTING, 'cutting data_R', [['Timestamps', 'Date', 'SRN', 'Intent', 'Fabric', 'Qty'], ['t', '13-Oct-2026', 'SRN0620A', 'CA1', 'Poly', 600], ['', '28/05/2026', 'SRN0610A', 'CA2', 'Foam', 250]]);
var keepK = md.data[2][10], ci = importCutting_();
check('cutting-only import: header + rows in col L, other columns untouched', /2 rows/.test(ci) && md.data[0][11] === 'Cutting Data' && JSON.parse(md.data[2][11])[3] === 'Poly' && JSON.parse(md.data[3][11])[1] === 'SRN0610A' && !md.data[4][11] && md.data[2][10] === keepK, [ci, md.data[0][11], md.data[2][11]]);
// ========== 24. report: overall per line / SRN (every day up to the date) and the endline table ==========
var YD = fmtDate_(new Date(new Date(TODAY + 'T12:00:00').getTime() - 86400000)), YDs = fmtSheetDate_(YD);   // the main sheet writes 6-Nov-2026
var pdr6a = call('admin', 'm.pdr', { factory: '666', date: TODAY }), la = [].concat.apply([], pdr6a.masters.map(m => m.lines)).filter(l => l.dept === L1 && l.srn === 'SRN0620A')[0];
var DR = []; DR[0] = YDs; DR[2] = L1; DR[3] = 'SRN0620A'; DR[5] = 'Final'; DR[6] = 10; DR[7] = 8; DR[8] = 150; DR[12] = 0; dataSh.data.push(DR);
var DR2 = DR.slice(); DR2[0] = '01/01/2099'; DR2[8] = 999; dataSh.data.push(DR2);   // after the report date: left out
var pdr6 = call('admin', 'm.pdr', { factory: '666', date: TODAY }), lb = [].concat.apply([], pdr6.masters.map(m => m.lines)).filter(l => l.dept === L1 && l.srn === 'SRN0620A')[0];
check('overall: the day before adds its output, a later date does not', la && lb && lb.ovOut === la.ovOut + 150 && lb.ovDays === la.ovDays + 1 && lb.ovFrom === YD && lb.out === la.out, [la && [la.ovOut, la.ovDays], lb && [lb.ovOut, lb.ovDays, lb.ovFrom]]);
check('overall plan and variance: plan of each day (from its man-hours; the day before the plan starts: LC 0), variance = actual - plan', lb && lb.ovPlan === la.ovPlan + Math.round(80 * 3600 / 1200 * hourlyLc_(YD, L1, 'SRN0620A')) && lb.ovVar === lb.ovOut - lb.ovPlan && pdr6.total.ovOut >= lb.ovOut, lb);
var el = pdr6.endline || [], el1 = el.filter(e => e.dept === L1)[0];
check('endline table: line-wise checked / pass / fail (reject column), no cutting in the reply', el.length === 2 && el1 && el1.checked === 100 && el1.pass === 95 && el1.fail === 5 && pdr6.total.endFail === 7 && !('cutting' in pdr6), el);
// ========== 25. weekly report: a range of days (Monday..Saturday) ==========
var wk = call('admin', 'm.pdr', { factory: '666', from: YD, date: TODAY }), lw = [].concat.apply([], wk.masters.map(m => m.lines)).filter(l => l.dept === L1 && l.srn === 'SRN0620A')[0];
var dYD = call('admin', 'm.pdr', { factory: '666', date: YD }), ly = [].concat.apply([], dYD.masters.map(m => m.lines)).filter(l => l.dept === L1 && l.srn === 'SRN0620A')[0];
check('week: output and plan of each day added up, manpower = average per day, overall up to the last day', wk.ok && wk.weekly && lw && ly && lw.out === lb.out + ly.out && lw.planOut === num_(lb.planOut) + num_(ly.planOut) && lw.days === 2 && lw.mp === Math.round((lb.mp + ly.mp) / 2) && lw.ovOut === lb.ovOut, [lw && [lw.out, lw.planOut, lw.mp, lw.days], ly && [ly.out, ly.planOut, ly.mp], lb && [lb.out, lb.planOut, lb.mp]]);
check('week: from after the date is refused; a day report is not weekly', call('admin', 'm.pdr', { factory: '666', from: TODAY, date: YD }).ok === false && pdr6.weekly === false && pdr6.from === TODAY);
// ========== 26. today's output opens 30 min before the line's work ends; admin corrects an output in the main sheet ==========
check('output opens: 8 h -> 5:30 PM, whole line half day 4 h -> 12:30 PM, 6 h -> 3:30 PM', outOpenAt_(8) === '17:30' && outOpenAt_(4) === '12:30' && outOpenAt_(6) === '15:30' && outOpenAt_('') === '17:30');
var oL = call('rec1', 'm.out', { factory: '666' }), tl = [].concat.apply([], (oL.groups || []).map(g => g.lines)).concat(oL.waiting || []).filter(l => l.date === TODAY && l.shift === 'Final')[0];
check('today\'s shift line carries its opening time', !tl || tl.opensAt === '17:30' || tl.opensAt === '12:30', tl && tl.opensAt);
globalThis.nowHm_ = () => '10:00';
var early = call('rec1', 'm.outSave', { rid: 'early1', date: TODAY, factory: '666', dept: L1, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 5, other: 0, floor: '', allowOver: true, reason: '' });
var earlyOld = call('rec1', 'm.outSave', { rid: 'early2', date: YD, factory: '666', dept: L1, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 5, other: 0, floor: '', allowOver: true, reason: '' });
globalThis.nowHm_ = () => '18:00';
check('10 AM: today\'s shift output refused, yesterday\'s still allowed', early.ok === false && early.error === 'EARLY' && /5:30 PM/.test(early.message) && earlyOld.error !== 'EARLY', [early, earlyOld.error]);
var sr0 = call('admin', 'm.sentRows', { factory: '666', date: YD, dept: L1 }), s150 = (sr0.rows || []).filter(r => r.output === 150)[0];
check('admin: main sheet rows of a date + line', sr0.ok && s150 && s150.srn === 'SRN0620A' && s150.shift === 'Final' && s150.row > 1, sr0);
var sl0 = call('admin', 'm.sentRows', { factory: '666', date: YD });
check('admin: only the lines with output in the main sheet on that date', sl0.ok && (sl0.lines || []).length >= 1 && sl0.lines.every(l => l.rows > 0) && sl0.lines.some(l => l.dept === L1 && l.output >= 150) && !sl0.lines.some(l => l.dept === L2 && !l.rows), sl0.lines);
var fxBad = call('admin', 'm.outFix', { factory: '666', date: YD, dept: L1, row: s150.row, srn: 'SRN0620A', old: 999, output: 140 });
var fxRec = call('rec1', 'm.outFix', { factory: '666', date: YD, dept: L1, row: s150.row, srn: 'SRN0620A', old: 150, output: 140 });
var fx = call('admin', 'm.outFix', { factory: '666', date: YD, dept: L1, row: s150.row, srn: 'SRN0620A', old: 150, output: 140, reason: 'wrong day' });
check('admin corrects the output in the sheet (changed row / recorder refused)', fx.ok && fx.from === 150 && fx.to === 140 && dataSh.data[s150.row - 1][8] === 140 && fxBad.error === 'CHANGED' && fxRec.error === 'PERM', [fx, fxBad.error, fxRec.error, dataSh.data[s150.row - 1]]);
var sent1 = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.type === 'STITCH' && r.status === 'Sent' && r.factory == '666')[0];
if (sent1) {
  var sh1 = (sent1.shift || 'Final') === 'Final' ? 'Final' : 'OT', srn1 = String(sent1.srn).toUpperCase();
  var rs1 = call('admin', 'm.sentRows', { factory: '666', date: sent1.date, dept: sent1.dept }).rows.filter(r => r.srn === srn1 && r.shift === sh1).map(r => r.row);
  var bad1 = call('admin', 'm.outRedo', { factory: '666', date: sent1.date, dept: sent1.dept, srn: srn1, shift: sh1, rows: [99999] });
  var rd = call('admin', 'm.outRedo', { factory: '666', date: sent1.date, dept: sent1.dept, srn: srn1, shift: sh1, rows: rs1, reason: 'half day' });
  var after1 = call('admin', 'm.sentRows', { factory: '666', date: sent1.date, dept: sent1.dept }).rows.filter(r => r.srn === srn1 && r.shift === sh1);
  var ds1 = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => r.id === sent1.id)[0];
  var pend1 = [].concat.apply([], (call('admin', 'm.out', { factory: '666' }).groups || []).map(g => g.lines)).filter(l => l.date === sent1.date && l.dept === sent1.dept && l.shift === (sent1.shift || 'Final'))[0];
  check('fill again: the main sheet rows go, the output is pending again (sent back) to be built from the attendance now', rs1.length > 0 && bad1.error === 'CHANGED' && rd.ok && rd.deleted === rs1.length && rd.reopened === 1 && !after1.length && ds1.status === 'Rejected' && /fill again/.test(ds1.remark) && pend1 && pend1.status === 'Rejected', [rs1, rd, after1.length, ds1 && ds1.status, pend1 && pend1.status]);
} else check('fill again: a sent output to test with', false);
// ========== 27. hourly target like the PMS app: 3600 × productive people ÷ SAM seconds × learning curve factor ==========
var MB = ssById(SOURCE_IDS.COST).getSheetByName('Making Bulletin Data');
MB.data.push(['10/1/2026', '2026-10-01', 'SRN0621A', 'BAG', '', 'op1', 'Operator', '', 'Making Bulletin', 1, 300], ['10/1/2026', '2026-10-01', 'SRN0621A', 'BAG', '', 'op2', 'Helper', '', 'Making Bulletin', 1, 292],
             ['10/1/2026', '2026-10-01', 'SRN0621A', 'BAG', '', 'op3', 'Operator', '', 'Making Bulletin', 1, 200],
             ['10/1/2026', '2026-10-01', 'SRN0700', 'TEE', '', 'op1', 'Operator', '', 'Making Bulletin', 1, 600]);
var SL30 = 'FAC666-Line 1-SL030', PR = (ts, srn, line, d, qty, target, del, p) => JSON.stringify([ts, srn, 'X', line, d, 'Mon', qty, 0, '', 40, '{}', 40, 10, '', del, p === undefined ? '' : p].map((v, i) => i === 13 ? target : v));
var mdRows = [PR('10/10/2026 09:00:00', 'SRN0621A', SL30, '12/10/2026', 300, 1000, '30/11/2026', ''),      // blank P -> qty ÷ target = 0.3
  PR('10/10/2026 09:00:00', 'SRN0621A', SL30, '13/10/2026', 600, 1000, '30/11/2026', ''),
  PR('10/11/2026 09:00:00', 'SRN0621A', SL30, '13/10/2026', 800, 1000, '30/11/2026', ''),                     // same day re-entered: newest only (0.8), not 0.6 + 0.8
  PR('10/10/2026 09:00:00', 'SRN0621A', SL30, '14/10/2026', 0, 1000, '30/11/2026', ''),                       // Sunday: the day before (0.8)
  PR('10/10/2026 09:00:00', 'SRN0621A', SL30, '15/10/2026', 0, 1000, '30/11/2026', '60%'),                    // col P wins
  PR('10/10/2026 09:00:00', 'SRN0621A', SL30, '20/10/2026', 1000, 1000, '30/11/2026', 100),
  PR('10/10/2026 09:00:00', 'SRN0700A', SL30, '22/10/2026', 0, 1000, '30/11/2026', 0)];                        // 0% is a real value
mdRows.forEach((r, i) => { md.data[40 + i] = md.data[40 + i] || []; md.data[40 + i][10] = r; });
cacheDelBig_('plan_lc'); cacheDelBig_('bulletin_sam2');
var ht = hourlyTargetOf_('2026-10-23', SL30, 'SRN0621A', 52);
check('PMS case: 23-Oct SL030 SRN0621A, 52 people, SAM 792 s, LC 1 (after the plan) -> 236 / hr', ht && ht.sec === 792 && ht.lc === 1 && ht.v === 236, ht);
check('learning curve from the plan (kept, not used): before the plan 0, blank P = qty ÷ target, newest re-entry only, holiday = day before, col P, after the plan 1, no plan 1',
  hourlyLcFromPlan_('2026-10-11', SL30, 'SRN0621A') === 0 && hourlyLcFromPlan_('2026-10-12', SL30, 'SRN0621A') === 0.3 && hourlyLcFromPlan_('2026-10-13', SL30, 'SRN0621A') === 0.8 &&
  hourlyLcFromPlan_('2026-10-14', SL30, 'SRN0621A') === 0.8 && hourlyLcFromPlan_('2026-10-15', SL30, 'SRN0621A') === 0.6 && hourlyLcFromPlan_('2026-10-17', SL30, 'SRN0621A') === 0.6 &&
  hourlyLcFromPlan_('2026-10-21', SL30, 'SRN0621A') === 1 && hourlyLcFromPlan_('2026-10-12', 'FAC666-Line 9-SL099', 'SRN0621A') === 1,
  ['11', '12', '13', '14', '15', '17', '21'].map(d => hourlyLcFromPlan_('2026-10-' + d, SL30, 'SRN0621A')));
var ht0 = hourlyTargetOf_('2026-10-22', SL30, 'SRN0700A', 30);
check('sub-SRN without a bulletin uses the master SRN (SRN0700A -> SRN0700, 600 s); LC always 100% (a 0% plan day too)', ht0 && ht0.sec === 600 && ht0.lc === 1 && ht0.v === 180 && /SRN0700/.test(ht0.by), ht0);
check('LC always 100%: before the plan, a plan day at 30%, no plan', ['2026-10-11', '2026-10-12'].every(d => hourlyLc_(d, SL30, 'SRN0621A') === 1) && hourlyLc_('2026-10-12', 'FAC666-Line 9-SL099', 'SRN0621A') === 1);
appendRows_(CFG.TABS.MASTERS, [{ type: 'SAM', key: 'SRN0800A', value: 12, extra: 'admin', active: 'TRUE' }]); invalidateMasters_();
var htT = hourlyTargetOf_('2026-10-23', SL30, 'SRN0800A', 20), htB = samSecOf_('SRN0621A');
check('typed SAM (minutes × 60) only when no bulletin; the bulletin wins over a typed SAM', htT && htT.sec === 720 && htT.v === 100 && htB.by === 'bulletin', [htT, htB]);
var att27 = call('admin', 'm.att', { factory: '666', date: TODAY });
check('phone gets the bulletin seconds and the learning curve map', att27.samB && att27.samB.SRN0621A === 792 && att27.lc && typeof att27.sam === 'object', [att27.samB && att27.samB.SRN0621A, att27.lc]);
// ========== 28. OT hourly target apart from the shift target: the phone gets the OT people by role ==========
var at28 = call('admin', 'm.att', { factory: '666', date: TODAY }), otIt = (at28.items || []).filter(x => x.ot > 0)[0];
check('line with OT: OT people by role (sum = OT count) for its own hourly target', otIt && Object.keys(otIt.otRoles || {}).reduce((t, k) => t + otIt.otRoles[k], 0) === otIt.ot && 'otSrn' in otIt, otIt && [otIt.dept, otIt.ot, otIt.otRoles, otIt.otSrn]);
// ========== 29. attendance changed after the output went for approval: the waiting output's plan follows ==========
var R29 = h => [{ role: 'Operator', hours: h, count: 10 }, { role: 'Helper', hours: h, count: 2 }];
call('rec1', 'att.save', { phone: true, rid: 'a29a', date: TODAY, factory: '666', dept: L2, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'S', incharge: 'I', rows: R29(4) });
var o29 = call('rec1', 'm.outSave', { rid: 'o29', date: TODAY, factory: '666', dept: L2, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 222, other: 0, floor: 'Ground', allowOver: true, reason: 'new style' });
var d29 = () => { var r = readTab_(CFG.TABS.DAY_SUMMARY).filter(x => x.date === TODAY && x.dept === L2 && x.type === 'STITCH' && (x.shift || 'Final') === 'Final' && x.status === 'Submitted'); return r.length === 1 ? Object.assign({ by: r[0].submitted_by }, parseJsonObj_(r[0].payload)) : r.length; };
var b29 = d29();
call('rec1', 'att.save', { phone: true, rid: 'a29b', date: TODAY, factory: '666', dept: L2, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'S', incharge: 'I', rows: R29(8) });
var a29 = d29();
check('attendance 4 h -> 8 h after the output was sent: plan rebuilt bigger, pieces / reason / sender stay, still waiting', o29.ok && b29.hours < 8 && a29.hours === 8 && a29.plan > b29.plan && a29.output === 222 && a29.reason === 'new style' && a29.by === b29.by, [b29.hours, a29.hours, b29.plan, a29.plan, a29.output, a29.reason, a29.by, b29.by]);
call('rec1', 'm.attUpd', { rid: 'a29c', date: TODAY, factory: '666', dept: L2, role: 'Operator', halfDay: 2, hours: 4, absent: 0 });
var h29 = d29();
check('half day after the output was sent: plan follows (2 operators only 4 h)', h29.plan < a29.plan && h29.output === 222, [a29.plan, h29.plan]);
call('rec1', 'm.outSave', { rid: 'o29b', date: TODAY, factory: '666', dept: L2, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 222, other: 0, floor: 'Ground', allowOver: true, reason: 'new style' });
check('rebuilt plan = the plan of saving the output again now', d29().plan === h29.plan, [h29.plan, d29().plan]);
// ========== 30. no double attendance: saving reads the sheet as it is now, never a stale cached copy ==========
var D30 = '2026-10-05', R30 = n => [{ role: 'Operator', hours: 8, count: n }, { role: 'Helper', hours: 8, count: 4 }];
call('rec2', 'att.save', { phone: true, rid: 'a30a', date: D30, factory: '666', dept: L3, shift: 'Final', srn: 'SRN0620A', floor: 'First', supervisor: 'S', incharge: 'I', rows: R30(23) });
readDaily_(CFG.TABS.ATT_DAILY); call('rec2', 'm.att', { factory: '666', date: D30 });   // a copy is cached
var attSh = APP.getSheetByName(sheetOf_(CFG.TABS.ATT_DAILY)), head30 = physHeadOf_(CFG.TABS.ATT_DAILY), evLabel = store_(CFG.TABS.MANPOWER_EVENTS).label;
var other = head30.map(h => h === 'table' ? evLabel : h === 'id' ? 'keep-me' : h === 'date' ? D30 : h === 'dept' ? L1 : h === 'factory' ? '666' : h === 'event' ? 'ABSENT' : h === 'count' ? 1 : h === 'role' ? 'Helper' : '');
attSh.data.splice(1, 0, other);   // another phone's row lands above: every row number moves, the cached copy is now wrong
DAILY_MEM_ = {};
call('rec2', 'att.save', { phone: true, rid: 'a30b', date: D30, factory: '666', dept: L3, shift: 'Final', srn: 'SRN0620A', floor: 'First', supervisor: 'S', incharge: 'I', rows: R30(25) });
DAILY_MEM_ = {}; cacheDelBig_('daily:' + CFG.TABS.ATT_DAILY);
var a30 = readTab_(CFG.TABS.ATT_DAILY).filter(r => r.date === D30 && r.dept === L3 && r.shift === 'Final'), ops30 = a30.filter(r => r.role === 'Operator');
var kept30 = attSh.data.some(r => r && r[head30.indexOf('id')] === 'keep-me');
check('attendance saved after the cached copy went stale: one copy only (25 operators), the other row untouched', ops30.length === 1 && ops30[0].count === 25 && a30.length === 2 && kept30, [a30.map(r => r.role + ' ' + r.count), kept30]);
// ========== 31. output sent back by the admin: the recorder saves it again with another SRN ==========
var D31 = fmtDate_(new Date(new Date(TODAY + 'T12:00:00').getTime() - 3 * 86400000));
call('rec1', 'att.save', { phone: true, rid: 'a31', date: D31, factory: '666', dept: L1, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 12 }] });
call('rec1', 'm.outSave', { rid: 'o31a', date: D31, factory: '666', dept: L1, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 100, other: 0, floor: 'Ground', allowOver: true, reason: '' });
var ds31 = () => readTab_(CFG.TABS.DAY_SUMMARY).filter(x => x.date === D31 && x.dept === L1 && x.type === 'STITCH');
var hl31 = () => readTab_(CFG.TABS.HOURLY_LOG).filter(x => x.date === D31 && x.dept === L1 && x.type === 'STITCH').map(x => x.srn + ':' + x.qty);
call('admin', 'm.reviewDecide', { ids: [ds31()[0].id], decision: 'reject', remark: 'wrong SRN' });
var out31 = call('rec1', 'm.out', { factory: '666' }), l31 = []; (out31.groups || []).forEach(g => g.lines.forEach(l => { if (g.date === D31 && l.dept === L1) l31.push(l); }));
check('sent-back output shows to the recorder with its SRN', l31.length === 1 && l31[0].status === 'Rejected' && l31[0].entries.length === 1 && l31[0].entries[0].srn === 'SRN0620A' && !l31[0].entries[0].other, l31);
var o31 = call('rec1', 'm.outSave', { rid: 'o31b', date: D31, factory: '666', dept: L1, shift: 'Final', slot: '17-18', srn: 'SRN0621A', oldSrn: 'SRN0620A', qty: 100, other: 0, floor: 'Ground', allowOver: true, reason: '' });
var d31 = ds31();
check('saved again with another SRN: one waiting row of the new SRN, the old SRN output gone', o31.ok && d31.length === 1 && d31[0].srn === 'SRN0621A' && d31[0].status === 'Submitted' && hl31().join() === 'SRN0621A:100', [o31, d31.map(x => x.srn + ' ' + x.status), hl31()]);
var ap31 = call('admin', 'm.reviewDecide', { ids: [d31[0].id], decision: 'approve', remark: 'ok', override: true, reasons: {} });
var o31c = call('rec1', 'm.outSave', { rid: 'o31c', date: D31, factory: '666', dept: L1, shift: 'Final', slot: '17-18', srn: 'SRN0620A', oldSrn: 'SRN0621A', qty: 100, other: 0, floor: 'Ground', allowOver: true, reason: '' });
check('approved output: SRN cannot be changed by the recorder', ap31.ok && !o31c.ok && hl31().join() === 'SRN0621A:100', [o31c, hl31()]);
// ========== 32. plan extension days: "Mon (Ext)" in the plan's Day column -> Ext on the line's card ==========
var PRX = (ts, srn, line, d, day, del) => JSON.stringify([ts, srn, 'X', line, d, day, 0, 0, '', 40, '{}', 40, 10, 1000, del, 0]);
var TODAYdmy = TODAY.split('-').reverse().join('/');
var extRows = [PRX('21/11/2026 16:25:33', 'SRN0620A', L1, TODAYdmy, 'Mon (Ext)', '18/11/2026'), PRX('21/11/2026 16:25:33', 'SRN0620A', L2, TODAYdmy, 'Mon', '18/11/2026')];
extRows.forEach((r, i) => { md.data[60 + i] = md.data[60 + i] || []; md.data[60 + i][10] = r; });
cacheDelBig_('plan_ext');
var em = planExtMap_(TODAY, [L1, L2]);
check('plan extension: "Mon (Ext)" day -> Ext for that line + SRN, a normal day none', em[L1 + '|SRN0620A'] === 1 && !em[L2 + '|SRN0620A'], em);
var ma32 = call('admin', 'm.att', { factory: '666', date: TODAY });
check('m.att carries the extension map', ma32.ok && ma32.ext && ma32.ext[L1 + '|SRN0620A'] === 1, ma32.ext);
// ========== 33. output already in the main sheet is never written twice (auto-send after the status lagged) ==========
var dRows33 = () => ssById(ATTID).getSheetByName('Data').data.slice(1).filter(r => r && str_(r[2]) === L1 && str_(r[3]) === 'SRN0621A' && dateKey_(r[0]) === D31).length;
var n33 = dRows33(), r33 = readTab_(CFG.TABS.DAY_SUMMARY).filter(x => x.date === D31 && x.dept === L1 && x.type === 'STITCH')[0];
setField_(CFG.TABS.DAY_SUMMARY, r33._row, 'status', 'Approved'); invalidateDaily_(CFG.TABS.DAY_SUMMARY);
resendApproved_();
var st33 = readTab_(CFG.TABS.DAY_SUMMARY).filter(x => x.id === r33.id)[0].status;
check('approved output already in the sheet: auto-send does not write it again, marks it Sent', n33 === 1 && dRows33() === 1 && st33 === 'Sent', [n33, dRows33(), st33]);
// the same output typed by hand with another manpower / hours: not written again; other pieces: written
var data33 = ssById(ATTID).getSheetByName('Data'), i33 = data33.data.findIndex((r, i) => i && r && str_(r[2]) === L1 && str_(r[3]) === 'SRN0621A' && dateKey_(r[0]) === D31), keep33 = data33.data[i33].slice();
var again33 = () => { setField_(CFG.TABS.DAY_SUMMARY, r33._row, 'status', 'Approved'); invalidateDaily_(CFG.TABS.DAY_SUMMARY); resendApproved_(); return dRows33() + ' ' + readTab_(CFG.TABS.DAY_SUMMARY).filter(x => x.id === r33.id)[0].status; };
if (DO_MODE) data33.getRange(i33 + 1, 7, 1, 2).setValues([[3, 5]]); else { data33.data[i33][6] = 3; data33.data[i33][7] = 5; }
var h33a = again33();
if (DO_MODE) data33.getRange(i33 + 1, 9).setValue(1); else data33.data[i33][8] = 1;
var h33b = again33();
check('output typed by hand with another manpower: not written again; different pieces: written', h33a === '1 Sent' && h33b === '2 Sent', [h33a, h33b]);
if (DO_MODE) { data33.deleteRow(data33.getLastRow()); data33.getRange(i33 + 1, 1, 1, keep33.length).setValues([keep33.map(v => v === undefined || v === null ? '' : v)]); RT.commit(); RT.store.run("UPDATE outbox SET state = 'done' WHERE state = 'new'"); } else { data33.data.pop(); data33.data[i33] = keep33; }
// ========== 34. auto floor: the phone attendance floor comes from the line number (admin can switch it off) ==========
var D34 = fmtDate_(new Date(new Date(TODAY + 'T12:00:00').getTime() - 5 * 86400000));
var fl34 = () => readTab_(CFG.TABS.ATT_DAILY).filter(r => r.date === D34 && r.dept === L3 && r.shift === 'Final').map(r => r.floor);
var g34 = call('rec1', 'att.get', { date: D34, factory: '666', dept: L3, shift: 'Final' });
var s34 = call('rec1', 'att.save', { phone: true, rid: 'a34', date: D34, factory: '666', dept: L3, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 10 }] });
check('auto floor on: Line 3 -> First in att.get, a Ground sent by the phone is saved as First', g34.autoFloor === 'First' && s34.ok && fl34().join() === 'FAC666-Stitching First', [g34.autoFloor, s34.ok, fl34()]);
check('auto floor: Line 1-2 Ground, 5-6 Second, other lines none', lineAutoFloor_(L1) === 'Ground' && lineAutoFloor_('FAC666-Line 6-SL038') === 'Second' && lineAutoFloor_('FAC666-Line 7-SL040') === '' && lineAutoFloor_('FAC117-Line 1-X') === '', '');
var r34 = call('rec1', 'm.autoFloor', { on: false });
call('admin', 'm.autoFloor', { on: false });
var g34b = call('rec1', 'att.get', { date: D34, factory: '666', dept: L3, shift: 'Final' });
var s34b = call('rec1', 'att.save', { phone: true, rid: 'a34b', date: D34, factory: '666', dept: L3, shift: 'Final', srn: 'SRN0620A', floor: 'Second', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 10 }] });
check('auto floor off (admin only): the recorder picks it', !r34.ok && !g34b.autoFloor && s34b.ok && fl34().join() === 'FAC666-Stitching Second', [r34.ok, g34b.autoFloor, fl34()]);
call('admin', 'm.autoFloor', { on: true });
// ========== 35. output more than the loading: saved + sent for approval, the approver sees the loading alert ==========
var D35 = fmtDate_(new Date(new Date(TODAY + 'T12:00:00').getTime() - 6 * 86400000));
call('rec1', 'att.save', { phone: true, rid: 'a35', date: D35, factory: '666', dept: L2, shift: 'OT', srn: 'SRN0620A', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 2, count: 10 }] });
var o35 = call('rec1', 'm.outSave', { rid: 'o35', date: D35, factory: '666', dept: L2, shift: 'OT', slot: '21-22', srn: 'SRN0620A', qty: 999999, other: 0, floor: '', allowOver: false, reason: '' });
var r35 = readTab_(CFG.TABS.DAY_SUMMARY).filter(x => x.date === D35 && x.dept === L2 && x.type === 'STITCH' && x.shift === 'OT')[0];
var f35 = r35 ? parseJsonArr_(r35.flags).filter(f => f.level === 'block' && /Loading/.test(f.msg)) : [];
check('output over the loading (phone thought it was within): saved, waiting for approval, loading alert for the approver', o35.ok && r35 && r35.status === 'Submitted' && f35.length === 1, [o35, r35 && r35.status, r35 && r35.flags]);
// ========== 36. attendance typed by hand in the main sheets: shows in the app (card, SRN for the hourly target, OT), output pending + save ==========
SHEET_ATT_FROM = '2000-01-01'; cacheDelBig_('sheet_att3');
var D36 = fmtDate_(new Date(new Date(TODAY + 'T12:00:00').getTime() - 8 * 86400000)), SD36 = fmtSheetDate_(D36);
var k666 = ssById(ATTID).getSheetByName(' karigar att_666').data, kOT = ssById(ATTID).getSheetByName('OT att').data;
k666.push(['', '', SD36, 'FAC666', L2, 'Operator', 8, 12, '', 'Inc36', 'Sup36', 'SRN0620A', '', '']);
k666.push(['', '', SD36, 'FAC666', L2, 'Helper', 8, 3, '', 'Inc36', 'Sup36', 'SRN0620A', '', '']);
k666.push(['', '', SD36, 'FAC666', L2, 'Operator', 4, 2, '', 'Inc36', 'Sup36', 'SRN0620A', 'half day', '']);
kOT.push(['', '', SD36, 'FAC666', L2, 'OT', 'Operator', 2, 6, '', 'Inc36', 'Sup36', 'SRN0620A', '', '']);
var D36N = fmtDate_(new Date(new Date(TODAY + 'T12:00:00').getTime() + 86400000));
k666.push(['', '', fmtSheetDate_(D36N), 'FAC666', L1, 'Operator', 8, 9, '', '', '', '', '', '']);   // no SRN / names in the sheet: the line's last app attendance
var it36s = (call('rec1', 'm.att', { factory: '666', date: D36N }).items || []).filter(x => x.dept === L1)[0];
check('hand-typed line without SRN: SRN + supervisor from the line\'s last app attendance', it36s && it36s.fromSheet && it36s.count === 9 && it36s.srn === 'SRN0620A' && !!it36s.supervisor, it36s);
var D36L = fmtDate_(new Date(new Date(TODAY + 'T12:00:00').getTime() - 15 * 86400000));
k666.push(['', '', fmtSheetDate_(D36L), 'FAC666', L3, 'Operator', 8, 7, '', '', '', '', '', '']);   // no app attendance ever before: the SRN loaded on the line
cacheDelBig_('sheet_att3');   // the sheet copy is cached: read the new row
var lastApp36 = lastAppAtt_; lastAppAtt_ = () => ({ srn: '', supervisor: '', incharge: '' });   // as if the line never had app attendance
var it36l = (call('admin', 'm.att', { factory: '666', date: D36L }).items || []).filter(x => x.dept === L3)[0];
lastAppAtt_ = lastApp36;
check('hand-typed line, no SRN anywhere before: the SRN loaded on the line', it36l && it36l.fromSheet && it36l.srn === 'SRN0621A', it36l);
var a36 = call('rec1', 'm.att', { factory: '666', date: D36 }), it36 = (a36.items || []).filter(x => x.dept === L2)[0];
check('hand-typed sheet attendance on the Attendance tab: 17 people, SRN + names from the sheet, OT 6', it36 && it36.fromSheet && it36.count === 17 && it36.srn === 'SRN0620A' && it36.supervisor === 'Sup36' && it36.ot === 6 && it36.rolesNow.Operator === 14, it36);
var o36 = call('rec1', 'm.out', { factory: '666' }), g36 = ((o36.groups || []).filter(g => g.date === D36)[0] || { lines: [] }).lines.filter(l => l.dept === L2);
check('hand-typed sheet attendance: shift + OT output pending, SRN from the sheet', g36.length === 2 && g36.every(l => l.fromSheet && l.attSrn === 'SRN0620A') && g36.filter(l => l.shift === 'Final')[0].mp === 17, g36);
var os36 = call('rec1', 'm.outSave', { rid: 'o36', date: D36, factory: '666', dept: L2, shift: 'Final', slot: '17-18', srn: 'SRN0620A', qty: 150, other: 0, floor: '', reason: '' });
var r36 = readTab_(CFG.TABS.DAY_SUMMARY).filter(x => x.date === D36 && x.dept === L2 && x.type === 'STITCH' && x.shift === 'Final')[0], p36 = r36 ? parseJsonObj_(r36.payload) : {};
check('output of a hand-typed line saved for approval: manpower 17, half day split kept (8 h 15 + 4 h 2)', os36.ok && r36 && r36.status === 'Submitted' && p36.manpower === 17 && (p36.splits || []).map(x => x.hours + ':' + x.manpower).join() === '8:15,4:2', [os36, r36 && r36.status, p36]);
call('rec1', 'att.save', { phone: true, rid: 'a36', date: D36, factory: '666', dept: L2, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 11 }] });
var it36b = (call('rec1', 'm.att', { factory: '666', date: D36 }).items || []).filter(x => x.dept === L2)[0];
check('the recorder fills the line in the app: the app attendance wins at once (not the old sheet copy)', it36b && !it36b.fromSheet && it36b.count === 11 && attSheetRows(L2, D36).length === 1, [it36b, attSheetRows(L2, D36)]);
// ========== 37. switch to Cloudflare: with CF_MASTER set this Apps Script answers reading only, never a save ==========
var wrongKey = JSON.parse(doGet({ parameter: { cfm: 'not-the-key', v: '1' } }).getContent());
check('switch: a wrong key changes nothing', wrongKey.ok === false && !PROPS.CF_MASTER, wrongKey);
var keyFile = require('path').join(__dirname, '../cloudflare/.cfm-key');
if (require('fs').existsSync(keyFile)) {
  var on37 = JSON.parse(doGet({ parameter: { cfm: require('fs').readFileSync(keyFile, 'utf8').trim(), v: '1' } }).getContent());
  check('switch: the right key turns it on', on37.ok && on37.cfMaster === true && PROPS.CF_MASTER === '1', on37);
} else { PropertiesService.getScriptProperties().setProperty('CF_MASTER', '1'); CF_MASTER_MEM_ = null; }
var sv37 = call('rec1', 'att.save', { phone: true, rid: 'cf37', date: TODAY, factory: '666', dept: L2, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 3 }] });
var rd37 = call('rec1', 'm.all', { factory: '666', date: TODAY });
check('switched: a save is refused (MOVED), reading still works', !sv37.ok && sv37.error === 'MOVED' && rd37.ok, [sv37, rd37.ok]);
PropertiesService.getScriptProperties().deleteProperty('CF_MASTER'); CF_MASTER_MEM_ = null;
var sv37b = call('rec1', 'att.save', { phone: true, rid: 'cf37b', date: TODAY, factory: '666', dept: L2, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 3 }] });
check('switched back: saving works again', sv37b.ok, sv37b);
// ========== 38. incharges: Stitching Incharge user (tabs, name), his lines + SRNs with endline / final pass; report codes ==========
var D38 = TODAY;
call('rec1', 'att.save', { phone: true, rid: 'i38', date: D38, factory: '666', dept: L3, shift: 'Final', srn: 'SRN0621A', floor: 'First', supervisor: 'SG02483-Jeetu', incharge: 'SG01698-Sachin Kumar S/O Raja Ram', rows: [{ role: 'Operator', hours: 8, count: 9 }] });
seed(SOURCE_IDS.ENDLINE, 'Quality Final data', [['h'], ['h'],
  ['t', 'FAC666', TODAY.split('-').reverse().join('-'), 'SRN0621A', 'BAG', 'Pappu-Line 3-SL003', 'FAC666-Quality First', 'X', 8, 50, 40, 10],
  ['t', 'FAC666', TODAY.split('-').reverse().join('-'), 'SRN0621A', 'BAG', 'FAC666-Line 1-SL001', 'FAC666-Quality First', 'X', 8, 9, 7, 2]]);
cacheDelBig_('incharge_map'); cacheDelBig_('quality_agg');
var lst38 = call('admin', 'users.list', {});
var inc38 = (lst38.incharges || []).filter(x => x.code === 'SG01698')[0];
check('users.list: incharges from the attendance (code + name without S/O), roles and tabs offered', inc38 && inc38.name === 'SG01698-Sachin Kumar' && lst38.roles.indexOf('Stitching Incharge') >= 0 && lst38.tabs.indexOf('mday') >= 0, [inc38, lst38.roles, lst38.tabs]);
var bad38 = call('admin', 'users.save', { name: 'Sachin', pin: '7788', role: 'Stitching Incharge', factory: '666', depts: [], tabs: ['mpms'], staff: '' });
check('Stitching Incharge without his name: refused', !bad38.ok, bad38);
var sv38 = call('admin', 'users.save', { name: 'Sachin', pin: '7788', role: 'Stitching Incharge', factory: '666', depts: [], tabs: ['mpms', 'mday', 'bogus'], staff: 'SG01698-Sachin Kumar' });
var lg38 = post({ action: 'login', pin: '7788', lang: 'en' });
check('incharge saved without lines; login gives his tabs (unknown ones dropped) and name', sv38.ok && lg38.ok && lg38.user.role === 'Stitching Incharge' && lg38.user.tabs.join() === 'mpms,mday' && lg38.user.staff === 'SG01698-Sachin Kumar', [sv38, lg38.user]);
TOK.inc = lg38.token;
var all38 = call('inc', 'm.all', { factory: '666', date: TODAY });
var pi = all38.pmsIn || {}, l38 = (pi.lines || []).filter(x => x.dept === L3)[0], s38 = l38 && l38.srns.filter(x => x.srn === 'SRN0621A')[0];
check('m.all of the incharge: his line (from the attendance incharge) with the SRN: loading, output, final pass matched by line code (Pappu-Line 3-SL003 = Line 3-SL003)', pi.ok && pi.code === 'SG01698' && l38 && s38 && s38.loading === 500 && s38.finalPass === 40 && l38.supervisor === 'SG02483-Jeetu', [pi.code, pi.lines, s38]);
var ps38 = (pi.srns || []).filter(x => x.srn === 'SRN0621A')[0];
check('...and every unshipped SRN with final pass (packing incharge view): 40 + 7', ps38 && ps38.finalPass === 47 && ps38.loading === 500, ps38);
var adm38 = call('admin', 'm.pmsIn', { factory: '666', code: 'SG01698' });
check('admin: m.pmsIn of any incharge + the incharge list; a recorder gets only his own (none)', adm38.ok && adm38.lines.length === pi.lines.length && adm38.incharges.length >= 1 && call('rec1', 'm.pmsIn', { factory: '666', code: 'SG01698' }).lines.length === 0, [adm38.lines.length, adm38.incharges]);
var pdr38 = call('admin', 'm.pdr', { factory: '666', date: D31 });
var any38 = []; (pdr38.masters || []).forEach(m => m.lines.forEach(l => any38.push(l)));
check('m.pdr lines carry the incharge code field (mcode)', pdr38.ok && any38.length > 0 && any38.every(l => 'mcode' in l), any38.slice(0, 2));
// ========== 39. supervisor tied to an incharge: only the incharge's lines (attendance, output, PMS); moved = new incharge ==========
call('rec1', 'att.save', { phone: true, rid: 'i39', date: TODAY, factory: '666', dept: L1, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'SG02-Sup', incharge: 'SG00393-Surender kumar gupta', rows: ROWS2 });
cacheDelBig_('incharge_map');
var sv39 = call('admin', 'users.save', { name: 'Jeetu Sup', pin: '6611', role: 'Supervisor', factory: '666', depts: [], tabs: [], staff: 'SG01698-Sachin Kumar' });
check('supervisor saved with his incharge and no lines of his own', sv39.ok, sv39);
TOK.sup = post({ action: 'login', pin: '6611', lang: 'en' }).token;
var a39 = call('sup', 'm.all', { factory: '666', date: TODAY });
var pick39 = (a39.att.lines || []).map(x => x.dept), items39 = (a39.att.items || []).map(x => x.dept);
check('supervisor: the attendance line list = his incharge\'s lines only (L3), cards of those lines, PMS of the incharge', pick39.join() === L3 && items39.indexOf(L1) < 0 && items39.indexOf(L3) >= 0 && a39.pmsIn && a39.pmsIn.code === 'SG01698', [pick39, items39, a39.pmsIn && a39.pmsIn.code]);
var ok39 = call('sup', 'att.save', { phone: true, rid: 's39a', date: TODAY, factory: '666', dept: L3, shift: 'Final', srn: 'SRN0621A', floor: 'First', supervisor: 'SG02483-Jeetu', incharge: 'SG01698-Sachin Kumar', rows: [{ role: 'Operator', hours: 8, count: 9 }] });
var no39 = call('sup', 'att.save', { phone: true, rid: 's39b', date: TODAY, factory: '666', dept: L1, shift: 'Final', srn: 'SRN0620A', floor: 'Ground', supervisor: 'S', incharge: 'I', rows: [{ role: 'Operator', hours: 8, count: 9 }] });
check('supervisor: attendance of his incharge\'s line saved, another incharge\'s line refused', ok39.ok && !no39.ok && no39.error === 'PERM', [ok39.ok, no39]);
var uid39 = call('admin', 'users.list', {}).users.filter(u => u.name === 'Jeetu Sup')[0].user_id;
call('admin', 'users.save', { user_id: uid39, name: 'Jeetu Sup', pin: '6611', role: 'Supervisor', factory: '666', depts: [], tabs: [], staff: 'SG00393-Surender kumar gupta' });
var b39 = call('sup', 'm.all', { factory: '666', date: TODAY });
check('moved to another incharge (admin picks the new one): now that incharge\'s lines (L1), not the old ones', (b39.att.lines || []).map(x => x.dept).join() === L1 && b39.pmsIn.code === 'SG00393', [(b39.att.lines || []).map(x => x.dept), b39.pmsIn && b39.pmsIn.code]);
var r39 = call('rec1', 'm.all', { factory: '666', date: TODAY });
check('a recorder (no incharge): his ticked lines in the picker (L1, L2)', (r39.att.lines || []).map(x => x.dept).join() === [L1, L2].join(), (r39.att.lines || []).map(x => x.dept));
// ========== 40. PMS: only SRNs with a blank order status (not shipped / cancelled / on hold) — DO mode (APP SUMMARY worked out from MASTER DATA) ==========
if (DO_MODE) {
  var mdI = APP.getSheetByName('MASTER DATA'), ord = function (srn, st) { var r = []; for (var i = 0; i < 27; i++) r.push(''); r[2] = srn; r[6] = 1000; r[12] = 'BAG'; r[19] = st; return JSON.stringify(r); };
  // SRN0620A (in MASTER DATA loading, so it has an order row) put on hold; SRN0621A stays open
  var hadI = false;
  for (var ri = 3; ri <= mdI.getLastRow(); ri++) { var cv = mdI.getRange(ri, 9).getValue(); if (!cv) continue; var ra = JSON.parse(cv); if (ra[2] === 'SRN0620A') { ra[19] = 'Hold'; mdI.getRange(ri, 9).setValue(JSON.stringify(ra)); hadI = true; } }
  if (!hadI) mdI.getRange(mdI.getLastRow() + 1, 9).setValue(ord('SRN0620A', 'Hold'));
  cacheDelBig_('app_summary'); invalidateDaily_(CFG.TABS.HOURLY_LOG);
  var pm40 = call('rec1', 'm.pms', { factory: '666' });
  check('PMS: an SRN on hold is not listed, an open one is; search still finds it', pm40.ok && !pm40.rows.some(r => r.srn === 'SRN0620A') && pm40.rows.some(r => r.srn === 'SRN0621A') && pm40.names.indexOf('SRN0620A') >= 0, [pm40.rows.map(r => r.srn + ':' + r.status)]);
  var pi40 = call('admin', 'm.pmsIn', { factory: '666', code: 'SG00393' });
  check('incharge PMS: the hold SRN left out of his lines and of the SRN list', pi40.ok && !pi40.srns.some(r => r.srn === 'SRN0620A') && pi40.lines.every(l => !l.srns.some(x => x.srn === 'SRN0620A')) && pi40.srns.some(r => r.srn === 'SRN0621A'), [pi40.srns.map(r => r.srn), pi40.lines]);
}
// ========== 41. packing day report (Packing Incharge Yesterday): plan from the packing bulletin, packed, total till date ==========
var PB = [['Timestamp'], ['h2']];
[['Pressman', 20], ['Checker', 10], ['Helper', 30]].forEach(x => PB.push(['t', '2026-07-09', 'SRN0620A', 'TOTE', '', 'op', x[0], 'Packing Bulletin', 1, x[1]]));
seed(SOURCE_IDS.COST, 'Packing Bulletin Data', PB);
cacheDelBig_('pack_sam');
var pk41 = call('admin', 'm.packDay', { factory: '666', date: TODAY });
var a41 = (pk41.rows || []).filter(r => r.srn === 'SRN0620A')[0], b41 = (pk41.rows || []).filter(r => r.srn === 'SRN0621A')[0];
check('packing day: plan = 3600 × man-hours of the bulletin roles (press 24 + checker 36 + helper 24) ÷ bulletin time 60 = 5040, packed 500', pk41.ok && a41 && a41.plan === 5040 && a41.packed === 500 && a41.floors === 'FAC666-Packing Ground', [pk41.message, a41]);
check('packing day: SRN without a packing bulletin shown without a plan; total till the date = the days up to it', b41 && b41.noSam && b41.plan === '' && b41.packed === 120 && a41.ovPacked === 500 && a41.ovPlan === 5040, [b41, a41]);
check('packing day: bad date refused', !call('admin', 'm.packDay', { factory: '666', date: 'x' }).ok);
// ========== 42. SRN report plan like Production Planning's detail output report: 3600 × man-hours ÷ SAM × learning curve of the plan ==========
var rp42 = call('rec1', 'm.srnReport', { factory: '666', srn: 'SRN0620A', dept: L1 });
var rows42 = (rp42.rows || []).filter(x => x.src !== 'loading' && x.mh > 0), sam42 = samSecOf_('SRN0620A').sec;
var bad42 = rows42.filter(x => x.plan !== Math.round(3600 * x.mh / sam42 * hourlyLcFromPlan_(x.date, L1, 'SRN0620A')));
var t42 = rows42.filter(x => hourlyLcFromPlan_(x.date, L1, 'SRN0620A') === 1 && x.plan > 0)[0];
check('SRN report: every row\'s plan = 3600 × man-hours ÷ SAM × plan learning curve (a day at LC 1: 3600 × man-hours ÷ SAM)', rp42.ok && rows42.length > 0 && !bad42.length && t42 && t42.plan === Math.round(3600 * t42.mh / sam42), [bad42.slice(0, 2), rows42.map(x => [x.date, x.mh, x.plan]), sam42]);
var b42 = rows42.filter(x => x.date < '2026-01-01' || hourlyLcFromPlan_(x.date, L1, 'SRN0620A') === 0)[0];
check('SRN report: a day before the line\'s plan starts has plan 0 (as Production Planning)', !b42 || b42.plan === 0, b42);
// ========== 43. incharge / supervisor: every line of the incharge with its data, whoever entered it ==========
// L1 today: attendance entered by Ravi (rec1) with incharge SG00393 (test 39); the supervisor tied to SG00393 and the incharge himself see it
call('admin', 'users.save', { name: 'Surender', pin: '5544', role: 'Stitching Incharge', factory: '666', depts: [], tabs: ['matt', 'mout', 'mpms', 'mday'], staff: 'SG00393-Surender kumar gupta' });
TOK.inc2 = post({ action: 'login', pin: '5544', lang: 'en' }).token;
var i43 = call('inc2', 'm.all', { factory: '666', date: TODAY }), s43 = call('sup', 'm.all', { factory: '666', date: TODAY });
var card43 = (i43.att.items || []).filter(x => x.dept === L1)[0], scard43 = (s43.att.items || []).filter(x => x.dept === L1)[0];
check('incharge (Attendance tab given): his line\'s attendance entered by a recorder is shown; only his lines', card43 && card43.by === 'Ravi' && (i43.att.items || []).every(x => x.dept === L1) && (i43.att.lines || []).map(x => x.dept).join() === L1, [(i43.att.items || []).map(x => x.dept + ':' + x.by), i43.att.lines]);
check('his supervisor sees the same line card (entered by someone else) too', scard43 && scard43.by === 'Ravi', (s43.att.items || []).map(x => x.dept + ':' + x.by));
var o43 = call('inc2', 'm.out', { factory: '666' }), lines43 = [].concat.apply([], (o43.groups || []).map(g => g.lines)).concat(o43.waiting || []).map(l => l.dept);
check('incharge Output tab: only his lines', lines43.length > 0 && lines43.every(d => d === L1), lines43);
// ========== 44. incharge PMS: each line + SRN carries its supervisors with the output each made ==========
var p44 = call('admin', 'm.pmsIn', { factory: '666', code: 'SG01698' });   // L3, SRN0621A open in both test modes
var l44 = (p44.lines || []).filter(l => l.dept === L3)[0], s44 = l44 && l44.srns.filter(r => (r.sups || []).length)[0];
check('incharge PMS: supervisors per line + SRN with their output (names without the code)', s44 && s44.sups.length > 0 && s44.sups.every(u => u.name && typeof u.out === 'number'), l44 && l44.srns.map(r => [r.srn, r.sups]));
// ========== 45. quality entry from photos (gas/Quality.js): work due, AI JSON -> draft, checks, rows into the QMS sheets ==========
function gasCall(name) {
  var a = [].slice.call(arguments, 1);
  if (!DO_MODE) return globalThis[name].apply(null, a);
  var before = extSnap(), res = RT.run.apply(null, [name].concat(a));
  var ops = RT.store.all("SELECT id, op FROM outbox WHERE state = 'new' ORDER BY id").map(r => JSON.parse(r.op));
  if (ops.length) { RT.store.run("UPDATE outbox SET state = 'done' WHERE state = 'new'"); REPLAY.push({ action: name, before: before, ops: ops, after: extSnap() }); }
  return res;
}
var QD = fmtDate_(new Date(new Date().getTime() - 86400000)), QDdmy = QD.split('-').reverse().join('/');
var K45 = ssById(ATTID).getSheetByName(' karigar att_666');
// line 1: its own attendance (supervisor + SRN) with 2 End Line Checkers; below, quality's separate list (no supervisor /
// SRN): line 1 again (must not double) and line 2 that has no line attendance that day (must not count)
K45.data.push(['', '', QD, '666', L1, 'Operator', 8, 20, '', 'SG01698-Sachin Kumar', 'S1', 'SRN0620A'], ['', '', QD, '666', L1, 'End Line Checker', 8, 2, '', 'SG01698-Sachin Kumar', 'S1', 'SRN0620A'],
  ['', '', QD, '666', 'FAC666-Packing First', 'Checker', 8, 1],
  ['', '', QD, '666', L1, 'End Line Checker', 8, 1, '', 'SG01698-Sachin Kumar'], ['', '', QD, '666', L2, 'End Line Checker', 8, 1, '', 'SG01698-Sachin Kumar']);
seed(SOURCE_IDS.ENDLINE, 'Quality Endline Defects', [['Time Stamp', 'Date', 'SRN', 'Line Code', 'Floor', 'Checker Name', 'Defect', 'Qty']]);
seed(SOURCE_IDS.ENDLINE, 'Quality Final Defects', [['Time Stamp', 'Date', 'SRN', 'Line Code', 'Floor', 'Checker Name', 'Defect', 'Qty']]);
['sheet_att3', 'qa_sum_endline', 'qa_sum_final', 'qa_defh_endline', 'qa_defh_final'].forEach(k => cacheDelBig_(k));
var due45 = gasCall('qaDue_', { factory: '666' }, { factory: '666' });
var dE = due45.items.filter(x => x.module === 'endline' && x.date === QD && x.key === 'SL001')[0], dF = due45.items.filter(x => x.module === 'final' && x.date === QD && x.key === 'First')[0];
check('quality due: only the line\'s own 2 End Line Checkers × 8 h on line 1 = 16 h (quality\'s separate row not doubled); packing First checker 8 h', dE && dE.att === 16 && dE.left === 16 && !dE.isDone && dE.mpF === 2 && dF && dF.att === 8 && !dF.isDone, [dE, dF]);
check('quality due: a line with only quality\'s separate End Line Checker row (no line attendance) is not counted', !due45.items.some(x => x.module === 'endline' && x.date === QD && x.key === 'SL002'), due45.items.filter(x => x.date === QD));
check('quality prompt: the date, the app\'s line list and the mixed-module rule', /SIRF/.test(gasCall('qaPrompt_', 'quality', QD, 'FAC666')) && gasCall('qaPrompt_', 'quality', QD, 'FAC666').indexOf(L1) > 0 && /moduleWhy/.test(gasCall('qaPrompt_', 'quality', QD, 'FAC666')));
var raw45 = gasCall('qaParseJson_', 'Here: ```json\n' + JSON.stringify({ entries: [
  { module: 'endline', moduleWhy: 'heading', sheetCode: '1679', date: QDdmy, factory: 'FAC666', floor: 'FAC666-Quality First', checker: 'Q1 / Rani',
    rows: [{ srn: '620-A', line: 'Line 1', wh: 16, total: 100, pass: 90, fail: 12, unsure: [] }], defects: [{ srn: 'SRN0620A', defect: 'Stitch Open', qty: 9 }] },
  { module: 'final', moduleWhy: 'heading', sheetCode: '2210', date: QDdmy, floor: 'FAC666-Quality First', checker: 'Q9', rows: [{ srn: 'SRN0620A', wh: 8, total: 50, pass: 50, fail: 0 }], defects: [] },
  { module: 'endline', sheetCode: '1680', date: '1/1/2026', checker: 'Q2', rows: [{ srn: 'SRN0620A', wh: 8, total: 10, pass: 10, fail: 0 }] }] }) + '\n```');
var dr45 = gasCall('qaShape_', 'quality', raw45, QD, '666', []), e45 = dr45.parts.endline.rows[0];
check('quality draft: SRN / line / two checkers read, the fail audited (100 - 90 = 10), defects balanced to the fail, other-date sheet left out',
  dr45.parts.endline.rows.length === 1 && e45.srn === 'SRN0620A' && e45.line === L1 && e45.checker === 'Q1' && e45.checker2 === 'Rani' && e45.fail === 10 &&
  dr45.parts.endline.defects[0].qty === 10 && dr45.parts.final.rows.length === 1, dr45);
var ck45 = gasCall('qaCheck_', dr45), mE = (ck45.draft.parts.endline.match || []).filter(m => m.label === 'SL001')[0];
check('quality checks: nothing that stops it; W/H 16 matches the open attendance; unknown checker 2 warned', ck45.musts === 0 && mE && mE.ok && ck45.issues.some(x => /Rani/.test(x.msg)), ck45.issues);
var bad45 = JSON.parse(JSON.stringify(ck45.draft)); bad45.parts.endline.rows[0].srn = ''; bad45.parts.endline.rows[0].checker = '';
var bk45 = gasCall('qaCheck_', bad45);
check('quality checks: a row without SRN / checker cannot go', bk45.musts >= 2 && gasCall('qaWrite_', bad45, { name: 'Admin' }).ok === false, bk45.issues.filter(x => x.must));
var w45 = gasCall('qaWrite_', ck45.draft, { name: 'Admin' });
var qe = ssById(SOURCE_IDS.ENDLINE).getSheetByName('Quality Endline data').data.filter(r => r && r[7] && (r[7] === 'Q1' || r[7] === 'Rani') && dateKey_(r[2]) === QD);
var qd = ssById(SOURCE_IDS.ENDLINE).getSheetByName('Quality Endline Defects').data.filter(r => r && r[6] === 'Stitch Open');
var qf = ssById(SOURCE_IDS.ENDLINE).getSheetByName('Quality Final data').data.filter(r => r && r[7] === 'Q9');
check('quality approve: two checkers 50-50 (check 50/50, pass 45/45, W/H 8/8), defects 5/5 with the line, final row in Quality Final data',
  w45.ok && qe.length === 2 && qe.every(r => r[9] === 50 && r[10] === 45 && r[11] === 5 && r[8] === 8 && r[5] === L1 && r[1] === 'FAC666' && r[3] === 'SRN0620A') &&
  qd.length === 2 && qd.every(r => r[7] === 5 && r[3] === L1) && qf.length === 1 && qf[0][9] === 50, [w45, qe, qd, qf]);
var due45b = gasCall('qaDue_', { factory: '666' }, { factory: '666' }), dE2 = due45b.items.filter(x => x.module === 'endline' && x.date === QD && x.key === 'SL001')[0];
check('quality due after approve: line 1 done (16 of 16 h in)', dE2 && dE2.isDone && dE2.done === 16, dE2);
var dGr = gasCall('qaDue_', { factory: '666' }, { factory: '666', depts: 'FAC666-Quality Ground' });
check('quality floor: a Ground-floor quality user gets line 1 (Ground) endline, not the First packing floor', dGr.items.some(x => x.module === 'endline' && x.key === 'SL001' && x.date === QD) && !dGr.items.some(x => x.module === 'final' && x.key === 'First') && dGr.floors[0] === 'FAC666-Quality Ground', dGr.items.map(x => x.module + ' ' + x.key));
var qmu = call('admin', 'users.save', { name: 'QM Test', pin: '4466', role: 'Quality Manager', factory: '', depts: ['FAC666-Quality First'], tabs: [] });
var ul45 = call('admin', 'users.list');
check('a Quality Manager is added with a quality floor; the user form gets the quality floor list', qmu.ok && ul45.users.some(u => u.name === 'QM Test' && u.role === 'Quality Manager' && u.depts[0] === 'FAC666-Quality First') && ul45.qaFloors.indexOf('FAC117-Quality Ground') >= 0, [qmu, ul45.qaFloors]);
// ========== 46. output restart (OUT_FROM_, user 18 Dec 2026): older days not listed / saved / approved / sent; once closed ==========
var oldSub = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => str_(r.type) !== 'ATT' && str_(r.date) < TODAY && ['Draft', 'Submitted', 'Approved', 'Rejected'].indexOf(str_(r.status)) >= 0);
var sentBefore = readTab_(CFG.TABS.DAY_SUMMARY).filter(r => str_(r.status) === 'Sent').length;
OUT_FROM_ = TODAY; DAILY_MEM_ = {};
var o46 = call('admin', 'm.all', { factory: '666', date: TODAY });
DAILY_MEM_ = {};
var after46 = readTab_(CFG.TABS.DAY_SUMMARY), closed46 = after46.filter(r => str_(r.status) === 'Closed');
check('older days\' open output review rows are Closed once (attendance rows untouched)', oldSub.length > 0 && oldSub.every(o => after46.some(r => str_(r.id) === str_(o.id) && str_(r.status) === 'Closed')) && !closed46.some(r => str_(r.type) === 'ATT' || str_(r.date) >= TODAY), [oldSub.length, closed46.length]);
check('Output tab: nothing pending / waiting from before the restart day', o46.out && o46.out.groups.every(g => g.date >= TODAY) && o46.out.waiting.every(l => l.date >= TODAY), o46.out && o46.out.groups.map(g => g.date));
check('Approve tab: nothing from before the restart day', o46.rev && o46.rev.items.every(i => i.date >= TODAY), o46.rev && o46.rev.items.map(i => i.date));
var yd46 = fmtDate_(new Date(new Date().getTime() - 86400000)), sv46 = call('rec1', 'm.outSave', { date: yd46, factory: '666', dept: L1, shift: 'Final', srn: 'SRN0620A', output: 50, hours: 8, manpower: 10 });
check('an output of an older day is refused (already typed in the sheet)', sv46.ok === false && sv46.error === 'OLD', sv46);
var old46 = oldSub[0], ap46 = old46 ? call('admin', 'm.reviewDecide', { ids: [str_(old46.id)], decision: 'approve' }) : null;
check('an older day cannot be approved again; the resend never writes older days', ap46 && ap46.ok === false && ap46.error === 'OLD' && gasCall('resendApproved_') === 0 && readTab_(CFG.TABS.DAY_SUMMARY).filter(r => str_(r.status) === 'Sent').length === sentBefore, ap46);
check('closed once: a second m.all closes nothing more', gasCall('closeOldOutput_') === 0);
OUT_FROM_ = '2000-01-01';
// ========== 47. packing hourly target: the attendance reply carries the packing bulletin (seconds per role, SRN upper case) ==========
cacheDelBig_('pack_sam');
var at47 = call('admin', 'm.att', { factory: '666', date: TODAY }), pb47 = (at47.packB || {}).SRN0620A || {};
check('packing bulletin with the attendance: Pressman 20 + Checker 10 + Helper 30 s (= 3600 × 7 people ÷ 60 s = 420 pcs/h)', pb47.Pressman === 20 && pb47.Checker === 10 && pb47.Helper === 30, at47.packB);
// ========== 48. MASTER DATA on the server's timer (importTimed_, user 21 Dec 2026): output typed in the Data sheet shows in PMS ==========
var pmOf48 = () => ((call('admin', 'm.pms', { factory: '666' }).rows || []).filter(r => r.srn === 'SRN0621A')[0] || {}).stitched;
var pm48a = pmOf48();
var D48 = ssById(ATTID).getSheetByName('Data'); while (D48.data.length < 120) D48.data.push([]);   // the import reads the Data sheet from row 100 (as live)
D48.data.push(['20-Nov-2026', 'Line 3', L3, 'SRN0621A', 'FAC666-Stitching First', 'Final', 10, 8, 77, 'M', 'S']);
var im48 = gasCall('importTimed_'), pm48b = pmOf48();
// APP SUMMARY is formulas in Apps Script (not worked out by the fakes): the PMS number is checked on the server (DO) only
if (DO_MODE) check('timed import: a row typed in the Data sheet is in PMS after it (+77 on SRN0621A)', typeof im48 === 'string' && pm48a !== undefined && pm48b === pm48a + 77, [pm48a, pm48b, im48]);
// ========== DO mode: what is in SQLite is exactly what the code has in memory (a restarted Durable Object sees the same) ==========
if (DO_MODE) {
  RT.commit();
  var RT2 = require('../cloudflare/src/gas/runtime.js').createRuntime({ sql: SQLD, txn: TXN, sourceIds: {} }), diffs = [], nSheets = 0;
  var norm = rows => JSON.stringify(trimRows(Array.from(rows || [], r => Array.from(r || [], v => v === undefined || v === null ? '' : v))));
  ['APP'].concat(Object.keys(SOURCE_IDS).map(k => SOURCE_IDS[k])).filter((x, i, a) => a.indexOf(x) === i).forEach(id => {
    GG.ssById(id).getSheets().forEach(sh => { nSheets++; var b = RT2.GG.ssById(id).getSheetByName(sh.getName()); if (!b || norm(sh.rows) !== norm(b.rows) || sh.maxRows !== b.maxRows || sh.maxCols !== b.maxCols) { var x = norm(sh.rows), y = b ? norm(b.rows) : ''; var i = 0; while (i < x.length && x[i] === y[i]) i++; diffs.push(id + '/' + sh.getName() + ' @' + i + ' ' + x.slice(Math.max(0, i - 40), i + 40) + ' || ' + y.slice(Math.max(0, i - 40), i + 40)); } });
  });
  check('DO store: a restarted runtime reads back every sheet exactly (' + nSheets + ' sheets)', !diffs.length && nSheets > 10, diffs);
  var sortedJ = o => JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]]));
  check('DO store: script properties kept', sortedJ(RT2.GG.props) === sortedJ(GG.props), [RT2.GG.props, GG.props]);
}
function printResults() { console.log(RESULTS.join('\n')); console.log('\n' + RESULTS.filter(r => r.startsWith('FAIL')).length + ' FAIL / ' + RESULTS.length); }
if (!DO_MODE) printResults();
else (async () => {
  var { createGoogle } = require('../cloudflare/src/gas/google.js'), { createOutbox } = require('../cloudflare/src/sync/outbox.js');
  var bad = [], nOps = 0, kinds = {};
  for (var rec of REPLAY) {
    var G2 = createGoogle({ tz: 'Asia/Kolkata' });
    Object.keys(rec.before).forEach(id => Object.keys(rec.before[id]).forEach(n => { var sh = G2.ssById(id).insertSheet(n); sh.maxRows = rec.before[id][n].maxRows; sh.maxCols = rec.before[id][n].maxCols; sh.data = JSON.parse(JSON.stringify(rec.before[id][n].rows)); }));
    var V = G2.services.Sheets.Spreadsheets;
    var api = {
      meta: async id => ({ sheets: V.get(id).sheets.map(s => ({ title: s.properties.title, sheetId: s.properties.sheetId, rows: s.properties.gridProperties.rowCount, cols: s.properties.gridProperties.columnCount })) }),
      get: async (id, range) => V.Values.get(id, range, {}).values,
      update: async (id, range, values, input) => V.Values.update({ values: values }, id, range, { valueInputOption: input }),
      append: async (id, range, values, input) => V.Values.append({ values: values }, id, range, { valueInputOption: input }),
      batchUpdate: async (id, requests) => V.batchUpdate({ requests: requests }, id),
    };
    var list = rec.ops.map((op, i) => ({ id: i + 1, tries: 0, op: op })), marks = {};
    var mem = { outNext: () => list.filter(x => !marks[x.id]), outMark: (id, st) => { marks[id] = st; } };
    var r = await createOutbox({ store: mem, api: api }).flush(1000);
    nOps += rec.ops.length; rec.ops.forEach(o => { kinds[o.kind] = (kinds[o.kind] || 0) + 1; });
    var notDone = r.sent.filter(x => x.state !== 'done');
    Object.keys(rec.after).forEach(id => Object.keys(rec.after[id]).forEach(n => {
      var want = norm(rec.after[id][n].rows), got = norm(G2.ssById(id).getSheetByName(n).rows);
      if (want !== got) bad.push(rec.action + ' ' + n + ': ' + got.slice(0, 160) + ' || ' + want.slice(0, 160));
    }));
    if (notDone.length) bad.push(rec.action + ' not sent: ' + JSON.stringify(notDone).slice(0, 200));
  }
  check('outbox: every change the app made to a main sheet (' + nOps + ' changes in ' + REPLAY.length + ' calls: ' + JSON.stringify(kinds) + '), sent to the sheet as it was, gives exactly the app\'s sheet', !bad.length && nOps > 20, bad.slice(0, 5));
  printResults();
})();
