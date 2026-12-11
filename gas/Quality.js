// Quality.js — quality data entry from photos (user, 11 Dec 2026): the DEO dashboard's AI entry for Endline / Final QC
// (FTR master + DHU sheets), in this app. Work due = man-hours of the End Line Checkers of each line and of the packing
// Checkers (final), from the main attendance sheets, minus the hours already in the quality sheets. A Quality Incharge /
// Supervisor uploads the photos; the AI reads them on Cloudflare (cloudflare/src/qa.js) with the prompt made here
// (qaPrompt_); its JSON is shaped (qaShape_) and checked (qaCheck_) here; the admin corrects and approves; qaWrite_ then
// appends the same rows the DEO dashboard writes to 'Quality Endline data' / 'Quality Final data' + their defect sheets.
// Rules ported from the DEO dashboard (AiEntry.js / Quality.js there): check / pass / fail audit, defects balanced to
// the fail count (1-3 pcs), two checkers on one sheet = 50-50, W/H against attendance, shipped SRN blocked.

var QA_MODS = ['endline', 'final'];
var QA_LBL = { endline: 'Endline', final: 'Final' };
var QA_WINDOW_DAYS = 20;
var QA_DEF_FIX = 3;
var QA_FLOOR_FALLBACK = ['FAC666-Quality Ground', 'FAC666-Quality First', 'FAC666-Quality Second', 'FAC117-Quality Ground'];
// QMS spreadsheet (ENDLINE source) — the DEO dashboard's row layout
var QA_T = {
  endline: { srcKey: 'ENDLINE', sheet: 'Quality Endline data', keyCol: 1, minRow: 3,
    cols: { 1: 'stamp', 2: 'factory', 3: 'date', 4: 'srn', 5: 'style', 6: 'line', 7: 'floor', 8: 'checker', 9: 'wh', 10: 'total', 11: 'pass', 12: 'fail' } },
  final: { srcKey: 'ENDLINE', sheet: 'Quality Final data', keyCol: 1, minRow: 3,
    cols: { 1: 'stamp', 2: 'factory', 3: 'date', 4: 'srn', 5: 'style', 6: 'line', 7: 'floor', 8: 'checker', 9: 'wh', 10: 'total', 11: 'pass', 12: 'fail' } },
  endlineDef: { srcKey: 'ENDLINE', sheet: 'Quality Endline Defects', keyCol: 1, minRow: 2,
    cols: { 1: 'stamp', 2: 'date', 3: 'srn', 4: 'line', 5: 'floor', 6: 'checker', 7: 'defect', 8: 'qty' } },
  finalDef: { srcKey: 'ENDLINE', sheet: 'Quality Final Defects', keyCol: 1, minRow: 2,
    cols: { 1: 'stamp', 2: 'date', 3: 'srn', 4: 'line', 5: 'floor', 6: 'checker', 7: 'defect', 8: 'qty' } }
};
var QA_UPLOAD_ROLES = ['Quality Manager', 'Quality Incharge', 'Quality Supervisor', 'Admin', 'Manager'];
function qaCanUpload_(user) { return QA_UPLOAD_ROLES.indexOf(str_(user && user.role)) >= 0; }

// ---------- small helpers (as in the DEO dashboard) ----------
function qaNum_(v) {
  if (v === null || v === undefined) return 0;
  var t = String(v).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return t ? Number(t[0]) : 0;
}
function qaTxt_(v) { return String(v === null || v === undefined ? '' : v).trim(); }
function qaR2_(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function qaNormSrn_(v) {   // "620-A" / "622 B" / "SRN0620A" -> SRN0620A
  var t = qaTxt_(v).toUpperCase().replace(/\s+/g, '');
  if (!t) return '';
  var m = t.match(/(\d{3,4})\s*-?\s*([A-Z])?/);
  if (!m) return t;
  var n = m[1];
  while (n.length < 4) n = '0' + n;
  return 'SRN' + n + (m[2] || '');
}
function qaNormDate_(v) {   // "28/11", "28/11/26", "28-Nov-2026" -> yyyy-MM-dd
  var t = qaTxt_(v);
  if (!t) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  var m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?$/);
  if (m) {
    var y = m[3] ? Number(m[3]) : Number(todayStr_().slice(0, 4));
    if (y < 100) y += 2000;
    return y + '-' + ('0' + Number(m[2])).slice(-2) + '-' + ('0' + Number(m[1])).slice(-2);
  }
  var k = dateKey_(t);
  return k === '9999-12-31' ? '' : k;
}
function qaDMY_(key) { var p = String(key || '').split('-'); return p.length === 3 ? (Number(p[2]) + '/' + Number(p[1]) + '/' + p[0]) : String(key || ''); }
function qaSlug_(s) { return qaTxt_(s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
function qaLev_(a, b) {
  var m = a.length, n = b.length, prev = [], cur = [], i, j;
  if (!m) return n;
  if (!n) return m;
  for (j = 0; j <= n; j++) prev[j] = j;
  for (i = 1; i <= m; i++) {
    cur[0] = i;
    for (j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
    for (j = 0; j <= n; j++) prev[j] = cur[j];
  }
  return prev[n];
}
function qaBestMatch_(want, list) {
  var w = qaSlug_(want);
  if (!w || !list || !list.length) return '';
  var i, s;
  for (i = 0; i < list.length; i++) if (qaSlug_(list[i]) === w) return list[i];
  for (i = 0; i < list.length; i++) { s = qaSlug_(list[i]); if (s && (s.indexOf(w) >= 0 || w.indexOf(s) >= 0)) return list[i]; }
  var bestD = '', bestDist = 99;
  for (i = 0; i < list.length; i++) {
    var sl = qaSlug_(list[i]);
    if (!sl) continue;
    var dist = qaLev_(w, sl);
    if (dist < bestDist) { bestDist = dist; bestD = list[i]; }
  }
  if (bestD && bestDist <= Math.max(1, Math.floor(w.length * 0.25))) return bestD;
  var wt = qaTxt_(want).toLowerCase().split(/[^a-z0-9]+/).filter(function(x) { return x.length > 2; });
  var best = '', bestN = 0;
  for (i = 0; i < list.length; i++) {
    var lt = qaTxt_(list[i]).toLowerCase().split(/[^a-z0-9]+/), n = 0;
    for (var j = 0; j < wt.length; j++) if (lt.indexOf(wt[j]) >= 0) n++;
    if (n > bestN) { bestN = n; best = list[i]; }
  }
  return bestN >= 1 ? best : '';
}
// names: the same sound key for spellings of one name ("Naushad" / "Noshad"); the first name has to match
var QA_NAME_SKIP = { md: 1, mohd: 1, mohammad: 1, mohammed: 1, muhammad: 1, mohamad: 1, sk: 1, shri: 1, mr: 1, ms: 1, smt: 1 };
function qaNameKey_(s) {
  var t = String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  t = t.replace(/ph/g, 'f').replace(/w/g, 'v').replace(/z/g, 'j').replace(/q/g, 'k').replace(/ck/g, 'k');
  t = t.replace(/([bcdgjkpst])h/g, '$1');
  t = t.replace(/y/g, 'i').replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/au|ou/g, 'o');
  return t.replace(/(.)\1+/g, '$1');
}
function qaNameToks_(s) {
  var parts = qaTxt_(s).split(/[^A-Za-z0-9]+/), names = [], raw = [], codes = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!p) continue;
    if (/\d/.test(p)) { codes.push(p.toUpperCase()); continue; }
    var low = p.toLowerCase();
    if (QA_NAME_SKIP[low]) continue;
    var k = qaNameKey_(low);
    if (k.length >= 2) { names.push(k); raw.push(low); }
  }
  return { names: names, raw: raw, codes: codes };
}
function qaNameSim_(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  var len = Math.max(a.length, b.length), tol = len <= 3 ? 0 : (len <= 5 ? 1 : 2), dist = qaLev_(a, b);
  return dist <= tol ? 1 - 0.15 * dist : 0;
}
function qaNameMatch_(want, list) {
  var w = qaNameToks_(want);
  if ((!w.names.length && !w.codes.length) || !list || !list.length) return '';
  var best = '', bestS = 0, tie = false;
  for (var i = 0; i < list.length; i++) {
    var o = qaNameToks_(list[i]), s = 0, c, j, k;
    for (c = 0; c < w.codes.length; c++) if (o.codes.indexOf(w.codes[c]) >= 0) s = 100;
    if (!s) {
      if (!w.names.length || !o.names.length) continue;
      var f = qaNameSim_(w.names[0], o.names[0]);
      if (!f) continue;
      s = 2 * f + (w.raw[0] === o.raw[0] ? 0.01 : 0);
      for (j = 1; j < w.names.length; j++) {
        var bs = 0;
        for (k = 1; k < o.names.length; k++) bs = Math.max(bs, qaNameSim_(w.names[j], o.names[k]) + (w.raw[j] === o.raw[k] ? 0.01 : 0));
        s += bs;
      }
    }
    if (s > bestS + 1e-9) { bestS = s; best = list[i]; tie = false; }
    else if (best && Math.abs(s - bestS) < 1e-9 && qaSlug_(list[i]) !== qaSlug_(best)) tie = true;
  }
  return (best && !tie) ? best : '';
}
function qaIss_(out, lvl, msg, must) { var o = { lvl: lvl, msg: msg }; if (must) o.must = true; out.push(o); }
function qaAddTo_(arr, key) { if (arr.indexOf(key) < 0) arr.push(key); return arr; }
// a name from the photo -> the list's spelling (blue cell + note), else as read (yellow cell + warning)
function qaFixName_(r, key, list, d, out, seen, label) {
  var t = qaTxt_(r[key]);
  if (!t || !list || !list.length) return;
  var s = qaSlug_(t);
  for (var i = 0; i < list.length; i++) if (qaSlug_(list[i]) === s) { r[key] = list[i]; return; }
  var hit = qaNameMatch_(t, list);
  if (hit) {
    r[key] = hit; r.chg = qaAddTo_(r.chg || [], key);
    var note = label + ': "' + t + '" matched to "' + hit + '" of the list';
    d.notes = d.notes || []; if (d.notes.indexOf(note) < 0) d.notes.push(note);
    return;
  }
  r.uns = qaAddTo_(r.uns || [], key);
  if (!seen[key + '|' + s]) { seen[key + '|' + s] = true; qaIss_(out, 'warn', label + ': "' + t + '" is not in the list — pick the list name'); }
}
function qaFacOf_(floor, line) {
  var f = qaTxt_(floor);
  if (/^FAC\d+/i.test(f)) return f.split('-')[0].toUpperCase();
  return /fac117|^117/i.test(qaTxt_(line)) || /fac117/i.test(f) ? 'FAC117' : 'FAC666';
}
function qaFloorWord_(t) { var m = String(t || '').match(/ground|first|second|third/i); return m ? m[0].charAt(0).toUpperCase() + m[0].slice(1).toLowerCase() : 'Other'; }
function qaSrnNum_(s) { var m = String(s).match(/(\d+)/); return m ? Number(m[1]) : -1; }
function qaNextWorkDay_(key) {   // the day after, Sunday skipped (a yyyy-MM-dd key: its weekday does not depend on the time zone)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(key || ''))) return '';
  var d = new Date(key + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// ---------- data ----------
// quality summary sheet rows (5 min): [time, factory, date, SRN, style, line, floor, checker, W/H, check, pass, fail]
function qaSumRows_(module) {
  var key = 'qa_sum_' + module, hit = cacheGetBig_(key);
  if (hit) return hit;
  var T = QA_T[module], v = [];
  try { v = Sheets.Spreadsheets.Values.get(srcId_(T.srcKey), "'" + T.sheet + "'!A" + T.minRow + ':L', { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' }).values || []; } catch (e) { return []; }
  var out = [];
  v.forEach(function(r) {
    var d = dateKey_(r[2]); if (d === '9999-12-31') return;
    var f = qaTxt_(r[1]).toUpperCase(); if (f.indexOf('FAC') !== 0) f = qaFacOf_(r[6], r[5]);
    out.push({ d: d, fac: f, srn: qaTxt_(r[3]).toUpperCase(), style: qaTxt_(r[4]), line: qaTxt_(r[5]), floor: qaTxt_(r[6]), checker: qaTxt_(r[7]), wh: num_(r[8]) });
  });
  cachePutBig_(key, out, 300);
  return out;
}
// defect names used before (the defect sheets), most used first
function qaDefHist_(module) {
  var key = 'qa_defh_' + module, hit = cacheGetBig_(key);
  if (hit) return hit;
  var T = QA_T[module + 'Def'], v = [], n = {};
  try { v = Sheets.Spreadsheets.Values.get(srcId_(T.srcKey), "'" + T.sheet + "'!G" + T.minRow + ':G', { valueRenderOption: 'FORMATTED_VALUE' }).values || []; } catch (e) { return []; }
  v.forEach(function(r) { var x = qaTxt_(r[0]); if (x) n[x] = (n[x] || 0) + 1; });
  var out = Object.keys(n).filter(function(x) { return n[x] >= 2; }).sort(function(a, b) { return n[b] - n[a]; });
  cachePutBig_(key, out, 600);
  return out;
}
// attendance man-hours of the QC: endline = End Line Checker of a stitching line (per line code), final = Checker of a
// packing floor (per floor). { 'date|FAC666|SL031': { date, factory, key, dept, mpF, mpO, mh } }
// Endline only from the line's own attendance (user, 11 Dec 2026): the End Line Checker rows quality types separately
// below the lines (no supervisor / SRN) are not counted (they would double it), and a line with only such a row has
// no line attendance that day
var QA_QC_ROLE = /end\s*line|line\s*qc|final\s*checker/i;
function qaAtt_(module) {
  var A = sheetAttAgg_(), out = {};
  Object.keys(A).forEach(function(k) {
    var p = k.split('|'), d = p[0], dept = p[1], shift = p[2], o = A[k];
    var isPack = /packing|finishing/i.test(dept), isLine = !isPack && /line/i.test(dept);
    if (module === 'endline' ? !isLine : !isPack) return;
    if (module === 'endline' && Object.keys(o.roles || {}).every(function(r) { return QA_QC_ROLE.test(r); })) return;   // no line block
    Object.keys(o.rows || {}).forEach(function(rk) {
      var i = rk.lastIndexOf('|'), role = rk.slice(0, i), hours = num_(rk.slice(i + 1)), n = num_(o.rows[rk]);
      if (module === 'endline' && o.tagged && o.qcLoose) n -= num_(o.qcLoose[rk]);   // quality's separate rows out
      if (module === 'endline' ? !/end\s*line/i.test(role) : role.toLowerCase() !== 'checker') return;
      if (n <= 0) return;
      var fac = 'FAC' + (o.factory || '666'), sub = module === 'endline' ? lineKey_(dept) : qaFloorWord_(dept);
      var key = d + '|' + fac + '|' + sub, x = out[key] = out[key] || { date: d, factory: fac, key: sub, dept: dept, mpF: 0, mpO: 0, mh: 0 };
      x.mh += n * hours;
      if (shift === 'Final') x.mpF += n; else x.mpO += n;
    });
  });
  return out;
}
// stitching lines of a factory: SETTINGS + the attendance (new line codes come there first)
function qaLines_(fac) {
  var seen = {}, out = [], f = String(fac || '').replace(/\D/g, '');
  var add = function(dept, ff) { dept = qaTxt_(dept); if (!dept || seen[dept]) return; if (f && ff && String(ff).replace(/\D/g, '') !== f) return; seen[dept] = 1; out.push({ line: dept, factory: 'FAC' + (String(ff || '').replace(/\D/g, '') || '666') }); };
  try { mastersRows_().forEach(function(r) { if (str_(r.type) === 'DEPT' && str_(r.extra) === 'STITCH' && isTrue_(r.active)) add(r.key, r.factory); }); } catch (e) {}
  try { var A = sheetAttAgg_(); Object.keys(A).forEach(function(k) { var dept = k.split('|')[1]; if (/line/i.test(dept) && !/packing|finishing/i.test(dept)) add(dept, A[k].factory); }); } catch (e) {}
  return out;
}
// the line of a photo row ("2 SL031", "Line 2", "SL031") -> the app's line name; same line number in several = the
// one with QC attendance that day
function qaFindLine_(txt, date, fac, lines, att) {
  var t = qaTxt_(txt), k = qaSlug_(t);
  if (!k) return '';
  for (var i = 0; i < lines.length; i++) if (qaSlug_(lines[i].line) === k) return lines[i].line;
  var sl = (t.toUpperCase().match(/S[LT]\s*0*(\d+)/) || [])[1] || '', n = (t.match(/line\s*[-.:#]?\s*0*(\d+)/i) || t.match(/^\s*0*(\d+)\b/) || [])[1] || '';
  var c = [];
  if (sl) c = lines.filter(function(x) { return ((x.line.toUpperCase().match(/S[LT]\s*0*(\d+)/) || [])[1] || '') === sl; });
  if (!c.length && n) c = lines.filter(function(x) { return ((x.line.match(/line\s*[-.:#]?\s*0*(\d+)/i) || [])[1] || '') === n; });
  if (fac) { var cf = c.filter(function(x) { return x.factory === fac; }); if (cf.length) c = cf; }
  if (!c.length) return '';
  var withAtt = c.filter(function(x) { return att && att[date + '|' + x.factory + '|' + lineKey_(x.line)]; });
  return (withAtt[0] || c[0]).line;
}
// who did endline / final lately (3+ rows, 80% one side = sure)
function qaCheckerHist_() {
  var by = {}, names = [], out = { by: by, names: names, endline: [], final: [] };
  QA_MODS.forEach(function(m) {
    var rows = qaSumRows_(m);
    for (var i = Math.max(0, rows.length - 3000); i < rows.length; i++) {
      var c = rows[i].checker;
      if (!c) continue;
      if (!by[c]) { by[c] = { endline: 0, final: 0 }; names.push(c); }
      by[c][m]++;
    }
  });
  names.forEach(function(n) { var st = qaStrong_(by[n]); if (st) out[st].push(n); });
  return out;
}
function qaStrong_(c) {
  var tot = c ? c.endline + c.final : 0;
  if (tot < 3) return '';
  if (c.endline >= 0.8 * tot) return 'endline';
  if (c.final >= 0.8 * tot) return 'final';
  return '';
}
function qaLists_(fac) {
  var L = ledgerLite_(), srns = [], styleBySrn = {}, floors = {}, shipped = {};
  Object.keys(L.loadedSrn || {}).forEach(function(s) {
    var st = str_((L.pms[s] || {}).status);
    if (/ship|cancel/i.test(st)) { shipped[s] = 1; return; }
    srns.push(s);
  });
  Object.keys(L.pms || {}).forEach(function(s) { if (/ship|cancel/i.test(str_(L.pms[s].status))) shipped[s] = 1; });
  srns.sort(function(a, b) { return qaSrnNum_(b) - qaSrnNum_(a) || (a < b ? -1 : 1); });
  Object.keys(L.srnInfo || {}).forEach(function(s) { if (L.srnInfo[s].item) styleBySrn[s] = L.srnInfo[s].item; });
  QA_MODS.forEach(function(m) { qaSumRows_(m).forEach(function(r) { if (r.floor) floors[r.floor] = 1; if (r.srn && r.style && !styleBySrn[r.srn]) styleBySrn[r.srn] = r.style; }); });
  QA_FLOOR_FALLBACK.forEach(function(f) { floors[f] = 1; });
  var dm = { fixed: [], endline: {}, final: {} }; try { dm = defectsMaster_(); } catch (e) {}
  var hist = qaCheckerHist_();
  return { srns: srns, shipped: shipped, lines: qaLines_(fac), floors: Object.keys(floors).sort(), checkers: hist.names.slice().sort(), hist: hist,
           defects: { endline: dm.fixed.concat(qaDefHist_('endline')), final: dm.fixed.concat(qaDefHist_('final')) },
           defectsBySrn: { endline: dm.endline || {}, final: dm.final || {} }, styleBySrn: styleBySrn };
}

// quality floors a quality user looks after (Main -> Users: FAC666-Quality First …): { 'FAC666|First': 1 }; none = all.
// Endline: the lines of that stitching floor (SETTINGS LINE_FLOOR, else line 1-2 Ground / 3-4 First / 5-6 Second;
// FAC117: Ground); final: the packing floor of the same name (user, 11 Dec 2026)
function qaFloorList_() {
  var seen = {}, out = [];
  QA_FLOOR_FALLBACK.concat(QA_MODS.reduce(function(a, m) { try { qaSumRows_(m).forEach(function(r) { if (/quality/i.test(r.floor) && /^FAC\d+/i.test(r.floor)) a.push(r.floor); }); } catch (e) {} return a; }, []))
    .forEach(function(f) { f = qaTxt_(f); if (f && !seen[f.toLowerCase()]) { seen[f.toLowerCase()] = 1; out.push(f); } });
  return out.sort();
}
function qaUserFloors_(user) {
  var out = {}, n = 0;
  String((user && user.depts) || '').split(',').concat(Array.isArray(user && user.depts) ? user.depts : []).forEach(function(d) {
    d = qaTxt_(d); if (!/quality/i.test(d)) return;
    out[qaFacOf_(d, '') + '|' + qaFloorWord_(d)] = 1; n++;
  });
  return n ? out : null;
}
function qaLineFloor_(dept, lf) {
  var v = lf[dept] ? lf[dept].value : '';
  if (v) return qaFloorWord_(v);
  if (/^FAC117/i.test(dept)) return 'Ground';
  return lineAutoFloor_(dept) || 'Other';
}

// ---------- work due ----------
// { factory } -> per day: endline per line, final per packing floor — attendance man-hours vs hours already entered.
// A line / floor is done when its own hours are in, or when the whole day's hours of that factory are in (a checker
// often checks another line) — the DEO dashboard's rule. Half an hour of slack.
function qaDue_(req, user) {
  var fac = str_(req && req.factory) || str_(user && user.factory);
  fac = fac ? 'FAC' + fac.replace(/\D/g, '') : '';
  var today = todayStr_(), from = fmtDate_(new Date(new Date().getTime() - QA_WINDOW_DAYS * 86400000));
  if (from < SHEET_ATT_FROM) from = SHEET_ATT_FROM;
  var items = [], mineF = qaUserFloors_(user), lf = mineF ? masterMap_('LINE_FLOOR') : {};
  QA_MODS.forEach(function(m) {
    var att = qaAtt_(m), done = {}, dayDone = {}, dayAtt = {};
    qaSumRows_(m).forEach(function(r) {
      if (r.d < from) return;
      var sub = m === 'endline' ? lineKey_(r.line) : qaFloorWord_(r.floor);
      done[r.d + '|' + r.fac + '|' + sub] = (done[r.d + '|' + r.fac + '|' + sub] || 0) + r.wh;
      dayDone[r.d + '|' + r.fac] = (dayDone[r.d + '|' + r.fac] || 0) + r.wh;
    });
    Object.keys(att).forEach(function(k) { var a = att[k]; dayAtt[a.date + '|' + a.factory] = (dayAtt[a.date + '|' + a.factory] || 0) + a.mh; });
    Object.keys(att).forEach(function(k) {
      var a = att[k];
      if (a.date < from || a.date > today || (fac && a.factory !== fac)) return;
      if (mineF && !mineF[a.factory + '|' + (m === 'endline' ? qaLineFloor_(a.dept, lf) : a.key)]) return;   // his quality floors only
      var dn = done[k] || 0, left = qaR2_(a.mh - dn), dk = a.date + '|' + a.factory, dayLeft = qaR2_((dayAtt[dk] || 0) - (dayDone[dk] || 0));
      var due = qaNextWorkDay_(a.date);
      items.push({ module: m, date: a.date, factory: a.factory, key: a.key, label: m === 'endline' ? a.dept : 'Packing ' + a.key,
                   mpF: a.mpF, mpO: a.mpO, att: qaR2_(a.mh), done: qaR2_(dn), left: left, dayLeft: dayLeft,
                   isDone: left <= 0.5 || dayLeft <= 0.5, due: due, late: due && due < today });
    });
  });
  items.sort(function(x, y) { return x.date !== y.date ? (x.date < y.date ? 1 : -1) : (x.module !== y.module ? (x.module < y.module ? -1 : 1) : (x.label < y.label ? -1 : 1)); });
  return { ok: true, today: today, from: from, factory: fac, items: items, floors: mineF ? Object.keys(mineF).map(function(k) { var p = k.split('|'); return p[0] + '-Quality ' + p[1]; }) : [] };
}

// ---------- the AI prompt (the DEO dashboard's words: the model reads Hinglish instructions well) ----------
function qaPrompt_(type, wantDate, fac) {
  var t = String(type || 'quality');
  var only = wantDate ? ('\n\nSIRF ' + qaDMY_(wantDate) + ' (' + wantDate + ') wali rows nikalo. ' +
    'Photo me doosri dates ki rows bhi hain — unhe bilkul chhod do, JSON me mat laao.') : '';
  var common = only + qaContext_(t, wantDate, fac) +
    '\n\nPhotos jis kram me di gayi hain unka number 1, 2, 3 … hai. Har sheet / entry / row me ' +
    '"img": <us photo ka number> do jisse wo data aaya.' +
    '\nHar row me "unsure": [ ] me us row ke wo field ke naam likho (upar wale JSON ke key, jaise ' +
    '"total", "pass", "fail") jo saaf nahi padhe — dhundhla, kata hua, overwrite, 0/5 jaisa shak. ' +
    'Jo saaf padha wo field unsure me mat daalo.' +
    '\nJo photo padhne me mushkil ho (dhundhli, tedhi, kati hui, roshni kam) uska number aur wajah top level ' +
    '"hard": [{"img":3,"why":"neeche ka hissa kata hua"}] me likho; jo theek hai use mat likho.' +
    '\nJo bhi padh sako wo zaroor bharo — sirf shak wale field ko unsure me daalo, row mat chhodo.' +
    '\n\nSirf JSON do — koi explanation nahi, koi markdown fence nahi. ' +
    'Jo cell khaali hai use khaali string ya 0 rakho, apne se number mat banao. ' +
    'Agar photo me kuch saaf na dikhe to us field me "?" likh do.';
  var qBody = "Ye quality checking ki photos hain — 'FTR master' sheet(s) aur 'DHU report' sheet(s). " +
    'FTR master ki har row me Date, SRN, Line, Style, Total check, Pass, Fail, Checker, Working Hour ' +
    'aur aakhri column me Sheet No. (jaise 1679) hota hai. Har DHU sheet ke upar wahi Sheet No. likha ' +
    'hota hai aur andar defect ke naam + ghante-wise ginti.\n' +
    'Har FTR row ko uske Sheet No. wali DHU sheet se jodo aur har Sheet No. ka alag block do ' +
    '(ek checker ke do sheet = do block). Defect ki ginti = us defect ki poori row ka total — ' +
    'ghante-wise number JSON me mat likho. FTR master me jo rows chuni hui date ki nahi hain ' +
    'unhe aur unki DHU sheet ko bilkul chhod do. JSON compact rakho. JSON:\n' +
    '{"entries":[{"sheetCode":"1679","date":"28/11/2026","factory":"FAC666","floor":"FAC666-Quality First",' +
    '"checker":"Seema Singh","rows":[{"srn":"SRN0620A","style":"","line":"Line 3-SL033","wh":10,' +
    '"total":837,"pass":764,"fail":73,"unsure":[]}],"defects":[{"srn":"SRN0620A","defect":"Colour Fault","qty":7}]}]}' +
    '\nTotal check, Pass aur Fail teeno jaise likhe hain waise hi do (apne se jod-ghata kar mat badlo). ' +
    'Kisi row me in teeno me se jo number saaf na padha jaaye uska naam us row ke "unsure" me likho ' +
    '("total" / "pass" / "fail").' +
    ' Kisi sheet par do checker ke naam likhe hon (jaise "Seema / Rani") to pehla "checker" me aur ' +
    'doosra "checker2" me do.';
  if (t === 'quality') qBody += '\n\nIs upload me ENDLINE QC aur FINAL QC dono ki sheet mili-juli ho sakti hain. Har entry ' +
    '(Sheet No. ka block) me "module": "endline" ya "final" do, aur "moduleWhy" me batao kaise pehchana: ' +
    'sheet par likha ho (END LINE / ENDLINE / INLINE, ya FINAL / FINAL INSPECTION / FINAL AUDIT jaisa heading) to ' +
    '"heading"; warna neeche di gayi checker / floor list se andaza ho to "checker" ya "floor"; bilkul pata na ' +
    'chale to "module": "" aur "moduleWhy": "guess". DHU sheet usi module ki hai jiski FTR row se wo judi hai. ' +
    'Shakal: {"entries":[{"module":"final","moduleWhy":"heading","sheetCode":"2210", …baaki wahi…}]}';
  else qBody += '\n\nYe sab ' + (t === 'final' ? 'FINAL QC (packing ki final checking)' : 'ENDLINE QC (line ki end line checking)') + ' ki sheets hain.';
  return qBody + common;
}
function qaContext_(t, wantDate, fac) {
  var lines = [];
  try {
    var Q = qaLists_(fac);
    if (Q.srns.length) lines.push('Chal rahe SRN: ' + Q.srns.slice(0, 40).join(', '));
    if (t !== 'final' && Q.lines.length) lines.push('Line list: ' + Q.lines.map(function(x) { return x.line; }).join(', '));
    if (Q.floors.length) lines.push('Floor list: ' + Q.floors.join(', '));
    if (Q.checkers.length) lines.push('Checker list: ' + Q.checkers.slice(0, 60).join(', '));
    if (t === 'quality') {
      if (Q.hist.endline.length) lines.push('Haal me ENDLINE karne wale checker: ' + Q.hist.endline.slice(0, 40).join(', '));
      if (Q.hist.final.length) lines.push('Haal me FINAL karne wale checker: ' + Q.hist.final.slice(0, 40).join(', '));
    }
    if (t !== 'final' && Q.defects.endline.length) lines.push((t === 'quality' ? 'Endline defect' : 'Defect') + ' ke naam (bilkul aise hi likho): ' + Q.defects.endline.slice(0, 120).join(' | '));
    if (t !== 'endline' && Q.defects.final.length) lines.push((t === 'quality' ? 'Final defect' : 'Defect') + ' ke naam (bilkul aise hi likho): ' + Q.defects.final.slice(0, 120).join(' | '));
  } catch (e) {}
  if (!lines.length) return '';
  return '\n\n--- App ki apni list (naam isi me se chuno) ---\n' + lines.join('\n') +
    '\nPhoto me koi aisi value ho jo is list me nahi hai to **jo likha hai wahi** likho (list ka ' +
    'milta-julta naam zabardasti mat lagao) aur use "unsure" me daal do.';
}
// the second pass: the model checks its first answer against the photos again, digit by digit (0/5, 1/7, 3/8)
function qaVerifyPrompt_(draft) {
  return 'Neeche wahi photo(s) hain aur pehli baar me padha gaya JSON bhi. Ab ek-ek cell photo se ' +
    'dobara milao — khaas kar har number ko digit-by-digit. Handwriting me 0 aur 5, 1 aur 7, 3 aur 8 ' +
    'aksar milte-julte dikhte hain; usi column ki doosri rows se shakal milao.\n' +
    'Poora JSON dobara MAT likho — sirf jo value galat hai uska rasta (path) aur sahi value do:\n' +
    '{"changed":[{"path":"entries.0.rows.1.pass","from":889,"to":880}]}' +
    '\npath = pehle JSON me us value tak ka rasta, dot se, array ka index number (0 se). ' +
    'Kuch galat na ho to {"changed":[]}.\n\nPehla jawab:\n' + JSON.stringify(draft);
}
var QA_SHORT_NOTE = '\n\nDHYAN: pichhli baar jawab bahut lamba ho kar kat gaya tha. Is baar bilkul chhota ' +
  'JSON do — sirf chuni hui date ki rows, defect ka sirf naam + total ginti (ghante-wise number nahi), ' +
  'koi note / explanation / extra field nahi, aur JSON me faltu space ya new line nahi.';
// the verify pass's corrections on the first answer: only existing fields change; a changed field is remembered (_chg)
function qaApplyChanges_(raw, changed) {
  var done = [];
  for (var i = 0; i < (changed || []).length && i < 40; i++) {
    var c = changed[i] || {}, parts = String(c.path || '').split('.');
    if (parts.length < 2) continue;
    var node = raw, ok = true;
    for (var p = 0; p < parts.length - 1; p++) {
      var k = /^\d+$/.test(parts[p]) ? Number(parts[p]) : parts[p];
      if (node === null || typeof node !== 'object' || node[k] === undefined) { ok = false; break; }
      node = node[k];
    }
    var last = /^\d+$/.test(parts[parts.length - 1]) ? Number(parts[parts.length - 1]) : parts[parts.length - 1];
    if (!ok || node === null || typeof node !== 'object' || node[last] === undefined) continue;
    var from = node[last];
    if (String(from) === String(c.to)) continue;
    node[last] = c.to;
    if (typeof last === 'string') { node._chg = node._chg || []; node._chg.push(last); }
    done.push({ path: String(c.path), from: from, to: c.to });
  }
  return done;
}
// the model's answer as text -> the first complete JSON object
function qaParseJson_(txt) {
  var t = String(txt || '').replace(/```(json)?/gi, '').trim(), at = 0, err = null;
  var slice = function(from) {
    var a = t.indexOf('{', from); if (a < 0) return null;
    var depth = 0, inStr = false, esc = false;
    for (var i = a; i < t.length; i++) {
      var ch = t.charAt(i);
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '{') depth++; else if (ch === '}') { depth--; if (depth === 0) return { text: t.slice(a, i + 1), end: i + 1 }; }
    }
    return null;
  };
  while (at < t.length) {
    var got = slice(at); if (!got) break;
    try { return JSON.parse(got.text); } catch (e) { err = e; at = got.end; }
  }
  if (t.indexOf('{') >= 0 && !slice(0)) throw new Error('The AI answer was cut off (too many rows) — send fewer photos at a time');
  throw new Error('The AI did not answer in JSON' + (err ? ': ' + err.message : ''));
}

// ---------- AI JSON -> draft ----------
var QA_FIELD_MAP = { module: 'mod', srn: 'srn', line: 'line', wh: 'wh', total: 'total', pass: 'pass', fail: 'fail', style: 'style',
                     defect: 'defect', qty: 'qty', checker: 'checker', checker2: 'checker2', floor: 'floor' };
function qaMapFields_(list) {
  var out = [];
  (list || []).forEach(function(x) { var k = qaTxt_(x), m = QA_FIELD_MAP[k] || QA_FIELD_MAP[Object.keys(QA_FIELD_MAP).filter(function(mk) { return qaSlug_(mk) === qaSlug_(k); })[0]]; if (m) qaAddTo_(out, m); });
  return out;
}
function qaFlags_(r, parent) { return { img: qaNum_(r.img) || qaNum_(parent && parent.img) || 0, uns: qaMapFields_(r.unsure), chg: qaMapFields_(r._chg) }; }
function qaHard_(raw) {
  var h = (raw && raw.hard) || [], out = [];
  for (var i = 0; i < h.length && i < 20; i++) { var n = qaNum_(h[i] && h[i].img); if (n > 0) out.push({ img: n, why: qaTxt_(h[i].why) || 'not clear' }); }
  return out;
}
function qaUnsure_(raw) { var u = (raw && raw.unsure) || [], out = []; for (var i = 0; i < u.length && i < 15; i++) { var x = qaTxt_(u[i]); if (x) out.push(x); } return out; }
function qaChkSplit_(en) {   // "Seema / Rani" -> two checkers
  if (!en || en.__chk2) return en;
  var c = qaTxt_(en.checker), c2 = qaTxt_(en.checker2);
  var parts = c.split(/\s*(?:\/|&|\+|,|\band\b|\baur\b)\s*/i).filter(function(x) { return qaTxt_(x); });
  if (parts.length >= 2) { c = qaTxt_(parts[0]); if (!c2) c2 = qaTxt_(parts[1]); }
  if (c2 && qaSlug_(c2) === qaSlug_(c)) c2 = '';
  en.checker = c; en.checker2 = c2; en.__chk2 = true;
  return en;
}
// check / pass / fail audit (DEO rule, 1 Dec 2026): pass unclear -> check - fail; check unclear -> pass + fail; else fail
function qaAuditTpf_(total, pass, fail, unsure) {
  var u = (unsure || []).join(',').toLowerCase(), out = { total: total, pass: pass, fail: fail, note: '' };
  if (fail === null) { out.fail = Math.max(0, total - pass); return out; }
  if (total - pass === fail) return out;
  if (u.indexOf('pass') >= 0 && total >= fail) {
    out.pass = total - fail;
    out.note = 'Pass not clear — took Check ' + total + ' - Fail ' + fail + ' = Pass ' + out.pass + ' (photo: ' + pass + ')';
  } else if (u.indexOf('total') >= 0 || u.indexOf('check') >= 0) {
    out.total = pass + fail;
    out.note = 'Check not clear — took Pass ' + pass + ' + Fail ' + fail + ' = Check ' + out.total + ' (photo: ' + total + ')';
  } else {
    out.fail = Math.max(0, total - pass);
    out.note = 'Fail audit: Check ' + total + ' - Pass ' + pass + ' = ' + out.fail + ' (photo: ' + fail + ')';
  }
  return out;
}
// defects should add up to the fail count: a 1-3 pcs difference goes into the biggest defect, more is only warned
function qaBalanceDefects_(rows, defs, notes) {
  var fail = {}, label = {};
  rows.forEach(function(r) { var k = r.sheet + '|' + r.srn; fail[k] = (fail[k] || 0) + (Number(r.fail) || 0); label[k] = (r.checker || '?') + ' ' + r.srn; });
  Object.keys(fail).forEach(function(key) {
    var list = [], sum = 0;
    defs.forEach(function(d) { if (d.sheet + '|' + d.srn === key) { list.push(d); sum += Number(d.qty) || 0; } });
    var diff = fail[key] - sum;
    if (!diff || !list.length || Math.abs(diff) > QA_DEF_FIX) return;
    list.sort(function(a, b) { return (Number(b.qty) || 0) - (Number(a.qty) || 0); });
    var big = list[0];
    if (diff < 0 && (Number(big.qty) || 0) + diff < 0) return;
    big.qty = (Number(big.qty) || 0) + diff; big.chg = qaAddTo_(big.chg || [], 'qty');
    notes.push(label[key] + ': defects added up to ' + sum + ', fail is ' + fail[key] + ' — ' + (diff > 0 ? '+' : '') + diff + ' put in "' + big.defect + '"');
  });
}
function qaShapePart_(module, entries, wantDate, fac, Q, att) {
  var known = (Q.defects[module] || []).slice(), rows = [], defs = [], shots = {}, notes = [];
  entries.forEach(function(en, e) {
    en = en || {};
    var shot = qaNormDate_(en.date), dk = shot || wantDate;
    if (wantDate && shot && shot !== wantDate) return;   // a sheet of another date
    if (shot) shots[shot] = true;
    var floor = qaBestMatch_(en.floor, Q.floors) || qaTxt_(en.floor);
    qaChkSplit_(en);
    var checker = qaTxt_(en.checker), checker2 = qaTxt_(en.checker2);
    var f = qaTxt_(en.factory).toUpperCase(); if (f.indexOf('FAC') !== 0) f = qaFacOf_(floor, '');
    if (fac && !/^FAC/.test(qaTxt_(en.factory).toUpperCase())) f = fac;
    var sheet = qaTxt_(en.sheetCode) || ('#' + (checker || ('S' + (e + 1))));
    (en.rows || []).forEach(function(r) {
      r = r || {}; var srn = qaNormSrn_(r.srn);
      if (!srn) return;
      var line = qaFindLine_(r.line, dk, f, Q.lines, att);
      var aud = qaAuditTpf_(qaNum_(r.total), qaNum_(r.pass), (r.fail === '' || r.fail == null) ? null : qaNum_(r.fail), r.unsure);
      if (aud.note) notes.push((checker || '?') + ' ' + srn + (sheet.charAt(0) !== '#' ? ' [' + sheet + ']' : '') + ': ' + aud.note);
      var fl = qaFlags_(r, en);
      if (aud.note) fl.chg = fl.chg.concat(aud.note.indexOf('Pass ') === 0 ? ['pass'] : (aud.note.indexOf('Check ') === 0 ? ['total'] : ['fail']));
      if (!line && qaTxt_(r.line)) fl.uns = qaAddTo_(fl.uns, 'line');
      rows.push({ img: fl.img, uns: fl.uns, chg: fl.chg, mod: module, sheet: sheet, checker: checker, checker2: checker2, floor: floor, factory: f, date: dk,
                  srn: srn, style: qaTxt_(r.style) || qaTxt_(Q.styleBySrn[srn]), line: line || qaTxt_(r.line),
                  wh: (r.wh === '' || r.wh == null) ? '' : qaNum_(r.wh), total: aud.total, pass: aud.pass, fail: aud.fail });
    });
    (en.defects || []).forEach(function(x) {
      x = x || {}; var nm = qaTxt_(x.defect);
      if (!nm) return;
      var dsrn = qaNormSrn_(x.srn) || (en.rows && en.rows[0] ? qaNormSrn_(en.rows[0].srn) : '');
      var pool = known.concat((Q.defectsBySrn[module] || {})[dsrn] || []), hit = qaBestMatch_(nm, pool), fl2 = qaFlags_(x, en);
      if (!hit) fl2.uns = qaAddTo_(fl2.uns, 'defect');
      defs.push({ img: fl2.img, uns: fl2.uns, chg: fl2.chg, sheet: sheet, srn: dsrn, defect: hit || nm, raw: nm, matched: !!hit, qty: qaNum_(x.qty) });
    });
  });
  qaBalanceDefects_(rows, defs, notes);
  var shotList = Object.keys(shots);
  return { module: module, want: wantDate || '', date: wantDate || (shotList.length === 1 ? shotList[0] : ''), shotDate: shotList.length === 1 ? shotList[0] : '',
           notes: notes, factory: fac || (rows[0] && rows[0].factory) || 'FAC666', rows: rows, defects: defs };
}
// sheet heading > the checker's recent work > the AI's guess (Endline, yellow) — for a mixed upload
function qaModuleOf_(en, hist) {
  var t = qaTxt_(en.module).toLowerCase(), why = qaTxt_(en.moduleWhy).toLowerCase();
  var ai = /final/.test(t) ? 'final' : (/end|inline/.test(t) ? 'endline' : '');
  var who = qaTxt_(en.checker), hit = who ? qaNameMatch_(who, hist.names) : '', h = hit ? qaStrong_(hist.by[hit]) : '';
  if (ai && /head/.test(why)) return { module: ai };
  if (h) {
    if (ai === h) return { module: h };
    return { module: h, why: ai ? ('AI said ' + QA_LBL[ai] + ', but ' + hit + ' does ' + QA_LBL[h] + ' lately') : ('not written on the sheet — ' + hit + ' does ' + QA_LBL[h] + ' lately') };
  }
  if (ai) return { module: ai };
  return { module: 'endline', unknown: true, why: 'Endline or Final — could not tell' };
}
// (type: endline | final | quality = both mixed, raw AI JSON, date, factory, verify-pass changes) -> draft with
// parts.endline / parts.final (one shape for every upload; a part without rows sends nothing)
function qaShape_(type, raw, wantDate, fac, changed) {
  raw = raw || {};
  fac = fac ? 'FAC' + String(fac).replace(/\D/g, '') : '';
  var Q = qaLists_(fac), ents = raw.entries && raw.entries.length ? raw.entries : [raw], by = { endline: [], final: [] }, notes = [];
  ents.forEach(function(en, e) {
    en = qaChkSplit_(en || {});
    if (type === 'endline' || type === 'final') { by[type].push(en); return; }
    var m = qaModuleOf_(en, Q.hist);
    if (m.unknown) (en.rows || []).forEach(function(r) { if (r) r.unsure = (r.unsure || []).concat(['module']); });
    if (m.why) notes.push('Sheet ' + (qaTxt_(en.sheetCode) || qaTxt_(en.checker) || (e + 1)) + ': ' + m.why + ' — kept in ' + QA_LBL[m.module] + ', change the row\'s type if wrong');
    by[m.module].push(en);
  });
  var parts = {};
  QA_MODS.forEach(function(m) { parts[m] = qaShapePart_(m, by[m], wantDate, fac, Q, qaAtt_(m)); });
  (changed || []).forEach(function(c) { notes.push('Read again: ' + c.path + ' ' + c.from + ' -> ' + c.to); });
  return { type: type, want: wantDate || '', date: wantDate || parts.endline.date || parts.final.date || '', factory: fac || 'FAC666',
           unsure: qaUnsure_(raw), hard: qaHard_(raw), notes: notes, parts: parts };
}

// ---------- checks (issues: block = approve only with "anyway", must = cannot go at all, warn, ok) ----------
// rows can change type in the review: a sheet goes where its first row says, its defects with it
function qaRebucket_(d) {
  var P = d.parts || {}, rows = [], defs = [], sheetMod = {};
  QA_MODS.forEach(function(m) { var p = P[m] || {}; (p.rows || []).forEach(function(r) { r.mod = r.mod === 'final' || r.mod === 'endline' ? r.mod : m; rows.push(r); }); (p.defects || []).forEach(function(x) { x._from = m; defs.push(x); }); });
  rows.forEach(function(r) { if (!sheetMod[r.sheet]) sheetMod[r.sheet] = r.mod; else r.mod = sheetMod[r.sheet]; });
  QA_MODS.forEach(function(m) {
    var p = P[m] = P[m] || { module: m };
    p.module = m; p.rows = rows.filter(function(r) { return r.mod === m; });
    p.defects = defs.filter(function(x) { return (sheetMod[x.sheet] || x._from) === m; });
    p.defects.forEach(function(x) { delete x._from; });
    p.want = d.want || d.date; p.date = d.want || d.date; p.factory = d.factory || p.factory || 'FAC666';
  });
  return d;
}
function qaQualDone_(module, dk, fac) {
  var out = {};
  qaSumRows_(module).forEach(function(r) { if (r.d === dk && (!fac || r.fac === fac)) out[qaSlug_(r.checker) + '|' + r.srn] = true; });
  return out;
}
// W/H of this entry against the attendance hours still open — per line (endline) / floor (final) + the day
function qaMatch_(module, p, att) {
  var rows = p.rows || [], isEnd = module !== 'final', date = p.want || p.date, fac = p.factory || 'FAC666';
  if (!date) return [];
  var by = {}, dayAtt = 0, dayDone = 0;
  Object.keys(att).forEach(function(k) { var a = att[k]; if (a.date !== date || a.factory !== fac) return; by[a.key] = { att: a.mh, done: 0, mp: a.mpF + a.mpO }; dayAtt += a.mh; });
  qaSumRows_(module).forEach(function(r) { if (r.d !== date || r.fac !== fac) return; var k = isEnd ? lineKey_(r.line) : qaFloorWord_(r.floor); by[k] = by[k] || { att: 0, done: 0, mp: 0 }; by[k].done += r.wh; dayDone += r.wh; });
  var got = {}, order = [], gotAll = 0;
  rows.forEach(function(r) { var k = (isEnd ? lineKey_(r.line) : qaFloorWord_(r.floor)) || '?'; if (got[k] === undefined) { got[k] = 0; order.push(k); } got[k] += Number(r.wh) || 0; gotAll += Number(r.wh) || 0; });
  Object.keys(by).forEach(function(a) { if (got[a] === undefined && by[a].att > by[a].done + 0.5) { got[a] = 0; order.push(a); } });
  var out = order.map(function(k) {
    var L = by[k] || { att: 0, done: 0, mp: 0 }, left = qaR2_(L.att - L.done), g = qaR2_(got[k]);
    return { label: k, has: L.att > 0, mp: L.mp, att: qaR2_(L.att), done: qaR2_(L.done), left: left, got: g, ok: L.att > 0 && Math.abs(left - g) < 0.5 };
  });
  var dl = qaR2_(dayAtt - dayDone), ga = qaR2_(gotAll);
  out.push({ label: 'Day total', total: true, has: dayAtt > 0, att: qaR2_(dayAtt), done: qaR2_(dayDone), left: dl, got: ga, ok: dayAtt > 0 && Math.abs(dl - ga) < 0.5 });
  return out;
}
function qaCheckPart_(module, p, Q, att) {
  var out = [], rows = p.rows || [];
  if (!p.date) qaIss_(out, 'block', 'No date', !p.want);
  if (p.want && p.shotDate && p.shotDate !== p.want) qaIss_(out, 'warn', 'The photo says ' + qaDMY_(p.shotDate) + ' but ' + qaDMY_(p.want) + ' was chosen');
  var failBy = {}, seenSheet = {}, nameSeen = {};
  rows.forEach(function(r) {
    r.total = qaNum_(r.total); r.pass = qaNum_(r.pass); r.fail = Math.max(0, r.total - r.pass);
    qaFixName_(r, 'checker', Q.checkers, p, out, nameSeen, 'Checker');
    if (qaTxt_(r.checker2)) qaFixName_(r, 'checker2', Q.checkers, p, out, nameSeen, 'Checker 2');
    if (r.checker2 && qaSlug_(r.checker2) === qaSlug_(r.checker)) r.checker2 = '';
    var tag = (r.checker || '?') + (r.checker2 ? ' + ' + r.checker2 : '') + ' ' + (r.srn || '?') + (r.sheet && r.sheet.charAt(0) !== '#' ? ' [' + r.sheet + ']' : '');
    if (r.checker2 && !nameSeen['2chk|' + qaSlug_(r.checker) + '|' + qaSlug_(r.checker2)]) {
      nameSeen['2chk|' + qaSlug_(r.checker) + '|' + qaSlug_(r.checker2)] = true;
      qaIss_(out, 'ok', r.checker + ' + ' + r.checker2 + ': two checkers — check / pass / fail and W/H split 50-50');
    }
    r.srn = qaNormSrn_(r.srn);
    if (!r.srn) qaIss_(out, 'block', tag + ': no SRN', true);
    else if (Q.shipped[r.srn]) { r.uns = qaAddTo_(r.uns || [], 'srn'); qaIss_(out, 'block', tag + ': ' + r.srn + ' is shipped / cancelled — its data does not go, write the right SRN', true); }
    if (!r.checker) qaIss_(out, 'block', tag + ': no checker name', true);
    if (!r.floor) qaIss_(out, 'block', tag + ': no floor', true);
    if (!(r.total > 0)) qaIss_(out, 'block', tag + ': check is 0');
    if (r.pass > r.total) qaIss_(out, 'block', tag + ': pass is more than the check');
    if (module === 'endline' && !r.line) qaIss_(out, 'warn', tag + ': no line');
    var fk = r.sheet + '|' + r.srn;
    failBy[fk] = { tag: tag, fail: ((failBy[fk] || {}).fail || 0) + r.fail };
    seenSheet[r.sheet] = true;
  });
  var defBy = {};
  (p.defects || []).forEach(function(x) {
    x.qty = qaNum_(x.qty); x.srn = qaNormSrn_(x.srn);
    defBy[x.sheet + '|' + x.srn] = (defBy[x.sheet + '|' + x.srn] || 0) + x.qty;
    if (!seenSheet[x.sheet]) qaIss_(out, 'warn', 'Defect "' + x.defect + '" (' + x.sheet + ') has no output row — it will not go');
    if (x.matched === false) qaIss_(out, 'warn', 'Defect "' + (x.raw || x.defect) + '" is not in the list — goes as written');
    else if (x.raw && qaSlug_(x.raw) !== qaSlug_(x.defect)) qaIss_(out, 'warn', '"' + x.raw + '" matched to "' + x.defect + '"');
  });
  Object.keys(failBy).forEach(function(k) { var got = defBy[k] || 0; if (got !== failBy[k].fail) qaIss_(out, 'warn', failBy[k].tag + ': defects add up to ' + got + ' but fail is ' + failBy[k].fail); });
  try {
    var qd = qaQualDone_(module, p.date, p.factory);
    rows.forEach(function(r) { [r.checker, r.checker2].forEach(function(who) { if (who && qd[qaSlug_(who) + '|' + r.srn]) qaIss_(out, 'warn', r.srn + ': ' + who + ' already has data on this date in the sheet — not twice?'); }); });
  } catch (e) {}
  try { p.match = qaMatch_(module, p, att); } catch (e) { p.match = []; }
  (p.match || []).forEach(function(mb) {
    if (!mb.has) { qaIss_(out, 'warn', mb.label + ': no QC attendance on this day'); return; }
    if (mb.ok) { qaIss_(out, 'ok', mb.label + ': W/H matches the attendance (' + mb.got + ')'); return; }
    qaIss_(out, 'warn', mb.label + ': ' + mb.got + ' W/H in this entry, attendance still open ' + mb.left + ' (att ' + mb.att + ', entered ' + mb.done + ')');
  });
  var nU = 0, nC = 0;
  rows.concat(p.defects || []).forEach(function(a) { nU += (a.uns || []).length; nC += (a.chg || []).length; });
  if (nU) qaIss_(out, 'warn', nU + ' cells not clear in the photo — yellow in the table, correct them from the photo');
  if (nC) qaIss_(out, 'warn', nC + ' cells changed by the second reading / audit — blue in the table');
  (p.notes || []).forEach(function(n) { qaIss_(out, 'warn', n); });
  return out;
}
// draft -> { draft (match filled, rows tidied), issues, blocks, musts }
function qaCheck_(d) {
  d = d || {}; d.parts = d.parts || {};
  if (d.want) d.date = d.want;
  qaRebucket_(d);
  var Q = qaLists_(d.factory), out = [], have = [];
  QA_MODS.forEach(function(m) {
    var p = d.parts[m], att = qaAtt_(m);
    if (!(p.rows || []).length && !(p.defects || []).length) { try { p.match = qaMatch_(m, p, att); } catch (e) { p.match = []; } return; }
    have.push(m);
    qaCheckPart_(m, p, Q, att).forEach(function(x) { qaIss_(out, x.lvl, QA_LBL[m] + ': ' + x.msg, x.must); });
  });
  if (!have.length) qaIss_(out, 'block', d.want ? ('No Endline / Final QC row of ' + qaDMY_(d.want) + ' in the photos — right date?') : 'No QC row found', true);
  else if (d.type === 'quality' && have.length === 1) qaIss_(out, 'warn', 'No ' + QA_LBL[have[0] === 'endline' ? 'final' : 'endline'] + ' QC sheet in this upload — only ' + QA_LBL[have[0]] + ' goes');
  (d.hard || []).forEach(function(h) { qaIss_(out, 'warn', 'Photo ' + h.img + ' hard to read: ' + h.why + ' — check its yellow cells yourself'); });
  (d.unsure || []).forEach(function(u) { qaIss_(out, 'warn', 'The AI is not sure: ' + u + ' — check it'); });
  (d.notes || []).forEach(function(n) { qaIss_(out, 'warn', n); });
  var blocks = out.filter(function(x) { return x.lvl === 'block'; }).length, musts = out.filter(function(x) { return x.must; }).length;
  return { draft: d, issues: out, blocks: blocks, musts: musts };
}

// ---------- approve: rows into the QMS sheets ----------
function qaHalf_(n) { n = Math.max(0, Math.round(Number(n) || 0)); var a = Math.ceil(n / 2); return [a, n - a]; }
// (draft, user) -> appends; one job per sheet (checker) as the DEO dashboard: a defect's line comes from its SRN's row
function qaWrite_(d, user) {
  var chk = qaCheck_(d);
  if (chk.musts) return fail_('MUST', chk.issues.filter(function(x) { return x.must; })[0].msg);
  d = chk.draft;
  var stamp = Utilities.formatDate(new Date(), tz_(), 'dd-MMM-yyyy HH:mm:ss'), n = { endline: 0, final: 0, defects: 0 };
  QA_MODS.forEach(function(m) {
    var p = d.parts[m];
    if (!(p.rows || []).length) return;
    var dIn = fmtSheetDate_(d.want || d.date || p.date, 'dd'), grp = {}, order = [], sheetGrp = {};
    p.rows.forEach(function(q) {
      var gk = q.sheet + '|' + q.checker + '|' + (q.checker2 || '') + '|' + q.floor + '|' + (q.factory || p.factory);
      if (!grp[gk]) { grp[gk] = { factory: q.factory || p.factory, floor: q.floor, checker: q.checker, checker2: q.checker2 || '', rows: [], defects: [] }; order.push(gk); }
      grp[gk].rows.push(q); sheetGrp[q.sheet] = gk;
    });
    (p.defects || []).forEach(function(x) { var g = sheetGrp[x.sheet]; if (g) grp[g].defects.push(x); });
    var sum = [], defs = [];
    order.forEach(function(gk) {
      var g = grp[gk], lineOfSrn = {}, c2 = qaSlug_(g.checker2) && qaSlug_(g.checker2) !== qaSlug_(g.checker) ? g.checker2 : '';
      g.rows.forEach(function(r) {
        var srn = qaNormSrn_(r.srn); if (!srn) return;
        var line = qaTxt_(r.line); if (line && !lineOfSrn[srn]) lineOfSrn[srn] = line;
        var total = qaNum_(r.total), pass = Math.min(qaNum_(r.pass), total), wh = (r.wh === '' || r.wh == null) ? '' : qaNum_(r.wh), style = qaTxt_(r.style);
        var base = { stamp: stamp, factory: g.factory, date: dIn, srn: srn, style: style, line: line, floor: g.floor };
        if (!c2) { sum.push(Object.assign({}, base, { checker: g.checker, wh: wh, total: total, pass: pass, fail: Math.max(0, total - pass) })); return; }
        var t = qaHalf_(total), ps = qaHalf_(pass), w1 = wh === '' ? '' : Math.round(wh * 50) / 100, w2 = wh === '' ? '' : Math.round((wh - w1) * 100) / 100;
        sum.push(Object.assign({}, base, { checker: g.checker, wh: w1, total: t[0], pass: ps[0], fail: Math.max(0, t[0] - ps[0]) }));
        sum.push(Object.assign({}, base, { checker: c2, wh: w2, total: t[1], pass: ps[1], fail: Math.max(0, t[1] - ps[1]) }));
      });
      g.defects.forEach(function(x) {
        var srn = qaNormSrn_(x.srn), def = qaTxt_(x.defect), q = qaNum_(x.qty);
        if (!srn || !def) return;
        var base = { stamp: stamp, date: dIn, srn: srn, line: lineOfSrn[srn] || '', floor: g.floor, defect: def };
        if (!c2) { defs.push(Object.assign({}, base, { checker: g.checker, qty: q })); return; }
        var h = qaHalf_(q);
        if (h[0]) defs.push(Object.assign({}, base, { checker: g.checker, qty: h[0] }));
        if (h[1]) defs.push(Object.assign({}, base, { checker: c2, qty: h[1] }));
      });
    });
    if (sum.length) { appendFinal_(QA_T[m], sum); n[m] += sum.length; }
    if (defs.length) { appendFinal_(QA_T[m + 'Def'], defs); n.defects += defs.length; }
  });
  ['qa_sum_endline', 'qa_sum_final', 'qa_defh_endline', 'qa_defh_final', 'quality_agg'].forEach(function(k) { try { cacheDelBig_(k); } catch (e) {} });
  return { ok: true, rows: n };
}
function qaShortNote_() { return QA_SHORT_NOTE; }
function qaVerified_(raw, changed) { var done = qaApplyChanges_(raw, changed); return { raw: raw, changed: done }; }
