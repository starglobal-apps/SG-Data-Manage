// DayClose.js — evening roll-up of hourly rows into final-shaped day rows, manager review, and Send to Final.
//
// DAY_SUMMARY.status: Draft -> Submitted -> Approved -> Sent   (or Rejected -> back to Draft on re-entry)

// the floor saved with the day's attendance of a line (phone picks it every time)
function attFloor_(attRows, dept) { var f = ''; attRows.forEach(function(r) { if (str_(r.dept) === dept && str_(r.floor) && (!f || str_(r.shift) === 'Final')) f = str_(r.floor); }); return f; }
function masterMap_(type) {
  var m = {};
  mastersRows_().forEach(function(r) { if (str_(r.type) === type && isTrue_(r.active)) m[str_(r.key)] = { value: str_(r.value), extra: str_(r.extra) }; });
  return m;
}

function shiftHours_(shift) {
  for (var i = 0; i < CFG.SHIFTS.length; i++) if (CFG.SHIFTS[i].key === shift) return CFG.SHIFTS[i].hours;
  return 8;
}

function sum_(rows, f) { var t = 0; rows.forEach(function(r) { t += num_(r[f]); }); return t; }

// Working hours of a shift as entered in attendance (the largest hours bucket); falls back to the shift default
function attHours_(rows, shift) {
  var h = 0; rows.forEach(function(r) { if (num_(r.count) > 0 && num_(r.hours) > h) h = num_(r.hours); });
  return h || shiftHours_(shift);
}

// Builds Draft rows for (date, factory[, dept]). Existing Draft/Rejected rows for the same keys are replaced;
// Submitted/Approved/Sent rows are left alone and reported back.
function dayBuild_(req, user) {
  var date = str_(req.date), factory = str_(req.factory), onlyDept = str_(req.dept), onlyType = str_(req.onlyType);
  if (!isDateStr_(date)) return fail_('DATE', 'Date galat');
  if (CFG.FACTORIES.indexOf(factory) < 0) return fail_('FACTORY', 'Factory galat');

  var att = readTab_(CFG.TABS.ATT_DAILY).filter(function(r) { return str_(r.date) === date && str_(r.factory) === factory; });
  var events = readTab_(CFG.TABS.MANPOWER_EVENTS).filter(function(r) { return str_(r.date) === date && str_(r.factory) === factory; });
  var hourly = readTab_(CFG.TABS.HOURLY_LOG).filter(function(r) { return str_(r.date) === date && str_(r.factory) === factory; });
  var lineFloor = masterMap_('LINE_FLOOR'), lineStaff = masterMap_('LINE_STAFF');
  var L = req.lite ? ledgerLite_() : ledger_(), stitchedSrnDB = {};   // lite: phone (APP SUMMARY)
  Object.keys(L.stitched).forEach(function(k) { addTo_(stitchedSrnDB, k.split('|')[1], L.stitched[k]); });
  var pmsBlocks = function(dept, srn, cat, type) { return pmsAlerts_(L, stitchedSrnDB, dept, srn, cat).filter(function(a) { return a.type === type; }).map(function(a) { return { level: 'block', msg: a.msg }; }); };
  var rows = [];

  // ---- ATT: one summary per dept+shift
  var attKeys = {};
  att.forEach(function(r) { attKeys[str_(r.dept) + '|' + str_(r.shift)] = true; });
  Object.keys(attKeys).forEach(function(k) {
    var p = k.split('|'), dept = p[0], shift = p[1];
    if (onlyDept && dept !== onlyDept) return;
    if (onlyType !== 'ATT') return;   // attendance goes straight to the main sheet on save (AttSync.js); only the admin's manual send builds it here
    var eff = effectiveAttendanceDetail_(date, factory, dept, shift, att, events);
    var flags = [];
    if (!eff.length) flags.push({ level: 'warn', msg: 'Attendance khali' });
    var nm = attNames_(att, dept, shift);
    var attSrnRow = att.filter(function(r) { return str_(r.dept) === dept && str_(r.shift) === shift && str_(r.srn); })[0];
    // HR Status column of the main sheet: written blank when attendance is entered / changed; kept when the rows already
    // in the sheet are only updated (Final: absent / half day from "Update attendance"; OT / Night: edited after entry)
    var inSheet = !!sheetAttAgg_()[date + '|' + dept + '|' + shift];
    var keepStatus = inSheet && (shift !== 'Final' || att.some(function(r) { return str_(r.dept) === dept && str_(r.shift) === shift && str_(r.keep_status) === '1'; }));
    rows.push({ date: date, factory: factory, line: lineOf_(dept), dept: dept, type: 'ATT', srn: '', shift: shift,
                payload: { rows: eff, manpower: sum_(eff, 'count'), manhours: eff.reduce(function(t, r) { return t + r.count * r.hours; }, 0), supervisor: nm.supervisor, incharge: nm.incharge, srn: attSrnRow ? str_(attSrnRow.srn) : '',
                           replaceSheet: inSheet, keepStatus: keepStatus }, flags: flags });
    if (sheetAttAgg_()[date + '|' + dept + '|' + shift]) flags.push({ level: 'info', msg: 'Sheet me pehle se bhari attendance — approve hone par wo rows is se badal jayengi' });
  });

  // ---- STITCH: per dept + srn + shift
  var groups = {};
  hourly.filter(function(r) { return str_(r.type) === 'STITCH' && (!onlyType || onlyType === 'STITCH'); }).forEach(function(r) {
    var k = [str_(r.dept), str_(r.srn), str_(r.shift)].join('|');
    (groups[k] = groups[k] || []).push(r);
  });
  Object.keys(groups).forEach(function(k) {
    var p = k.split('|'), dept = p[0], srn = p[1], shift = p[2], g = groups[k];
    if (onlyDept && dept !== onlyDept) return;
    var effAtt = effectiveAttendanceDetail_(date, factory, dept, shift, att, events);
    if (!effAtt.length) {   // attendance only in the main sheet (typed there): take manpower from it
      var sa = sheetAttAgg_()[date + '|' + dept + '|' + shift];
      if (sa) effAtt = Object.keys(sa.rows || {}).map(function(k) { var q = k.split('|'); return { role: q[0], hours: sa.hours ? num_(q[1]) : shiftHours_(shift), count: sa.rows[k], remark: '' }; })
        .filter(function(r) { return r.hours > 0; });   // 0-hour rows in the sheet = absent
    }
    var byRole = {}; effAtt.forEach(function(r) { byRole[r.role] = (byRole[r.role] || 0) + r.count; });
    // one final row per working-hours group: the longest-hours group carries the output, the others output 0
    var byH = {};
    effAtt.forEach(function(r) { var g = byH[r.hours] = byH[r.hours] || { hours: r.hours, manpower: 0, roles: {}, remark: [] }; g.manpower += r.count; g.roles[r.role] = (g.roles[r.role] || 0) + r.count; if (r.remark) g.remark.push(r.role + ': ' + r.remark); });
    var splits = Object.keys(byH).map(function(h) { return byH[h]; }).sort(function(a, b) { return b.hours - a.hours || b.manpower - a.manpower; })
      .map(function(g) { var o = { hours: g.hours, manpower: g.manpower, operators: g.roles.Operator || 0, remark: g.remark.join('; ') }; CFG.STITCH_ROLE_COLS.forEach(function(role, i) { o['r' + (i + 1)] = g.roles[role] || 0; }); return o; });
    var names = attNames_(att, dept, shift === 'Final' ? 'Final' : '');
    var closeS = shift === 'Final' ? lineClose_(events, dept) : null;
    var attHrs = attHours_(effAtt, shift);
    var payload = {
      date: date, line: lineOf_(dept), dept: dept, srn: srn,
      floor: str_(g[0].floor) || attFloor_(att, dept) || (lineFloor[dept] ? lineFloor[dept].value : ''),
      shift: shift, manpower: sum_(effAtt, 'count'), operators: byRole.Operator || 0, hours: closeS ? Math.min(attHrs, closeS.eff) : attHrs, output: sum_(g, 'qty'),
      supervisor: names.supervisor, incharge: names.incharge, slots: g.length, splits: splits
    };
    // plan output = hourly target (manpower × 60 ÷ SAM of the SRN) × working hours — i.e. worked man-minutes ÷ SAM
    // (half-day people count only for the hours they worked). Blank when the SRN has no SAM yet.
    // only the production roles (CFG.TARGET_ROLES) count, like the phone's hourly target
    var samP = samOf_(srn), manHrs = effAtt.reduce(function(t, r) { return CFG.TARGET_ROLES.indexOf(r.role) < 0 ? t : t + num_(r.count) * Math.min(num_(r.hours), payload.hours || num_(r.hours)); }, 0);
    payload.sam = samP ? samP.sam : 0;
    // plan output like the PMS app (the hourly target × hours): man-hours × 3600 ÷ SAM seconds × learning curve factor
    var samS = null; try { samS = samSecOf_(srn); } catch (e) {}
    if (samS && samS.sec > 0) { payload.plan = manHrs > 0 ? Math.round(manHrs * 3600 / samS.sec * hourlyLc_(date, dept, srn)) : 0; payload.planFrom = 'pms'; }
    else {   // no SAM at all: the production plan rate as before
      var planP = null; try { planP = planOf_(date, dept, srn); } catch (e) {}
      if (planP) { payload.plan = Math.round(planP.rate * manHrs); payload.planFrom = 'plan'; }
      else payload.plan = '';
    }
    CFG.STITCH_ROLE_COLS.forEach(function(role, i) { payload['r' + (i + 1)] = byRole[role] || 0; });
    var flags = [];
    if (!payload.manpower) flags.push({ level: 'warn', msg: 'Is dept ki ' + shift + ' attendance nahi hai' });
    if (closeS) flags.push({ level: 'info', msg: 'Line band ' + closeS.time + ' → ' + payload.hours + ' hrs' });
    if (!payload.floor) flags.push({ level: 'warn', msg: 'Floor nahi mila (MASTERS LINE_FLOOR)' });
    flags = flags.concat(pmsBlocks(dept, srn, 'STITCH', 'STITCH'));
    rows.push({ date: date, factory: factory, line: payload.line, dept: dept, type: 'STITCH', srn: srn, shift: shift, payload: payload, flags: flags });
  });

  // ---- ENDLINE: per dept + srn + checker (+ shift)
  groups = {};
  hourly.filter(function(r) { return str_(r.type) === 'ENDLINE' && (!onlyType || onlyType === 'ENDLINE'); }).forEach(function(r) {
    var k = [str_(r.dept), str_(r.srn), str_(r.checker), str_(r.shift)].join('|');
    (groups[k] = groups[k] || []).push(r);
  });
  Object.keys(groups).forEach(function(k) {
    var p = k.split('|'), dept = p[0], srn = p[1], checker = p[2], shift = p[3], g = groups[k];
    if (onlyDept && dept !== onlyDept) return;
    var info = L.srnInfo[srn] || {};
    var floorName = str_(g[0].floor) || (lineFloor[dept] ? lineFloor[dept].value : '');
    var slotMap = {}, slotSet = {}, defects = {};
    g.forEach(function(r) {
      var sk = str_(r.slot); slotSet[sk] = true;
      if (!slotMap[sk]) slotMap[sk] = { pass: 0, reject: 0 };
      slotMap[sk].pass += num_(r.pass); slotMap[sk].reject += num_(r.reject);
      parseJsonArr_(r.defects).forEach(function(x) { if (x && x.d) defects[x.d] = (defects[x.d] || 0) + num_(x.n); });
    });
    var payload = {
      entryDate: date, factoryName: 'FAC' + factory, date: date, srn: srn, item: info.item || '', dept: dept,
      qfloor: floorName.replace(/Stitching/i, 'Quality'), checker: checker, hours: Object.keys(slotSet).length,
      checked: sum_(g, 'checked'), pass: sum_(g, 'pass'), reject: sum_(g, 'reject'), shift: shift, slots: slotMap, defects: defects
    };
    var flags = [];
    if (!checker) flags.push({ level: 'warn', msg: 'Checker ka naam nahi' });
    flags = flags.concat(pmsBlocks(dept, srn, 'STITCH', 'ENDLINE'));
    rows.push({ date: date, factory: factory, line: lineOf_(dept), dept: dept, type: 'ENDLINE', srn: srn, shift: shift, payload: payload, flags: flags });
  });

  // ---- PACKING: per packing dept + srn (+ shift)
  groups = {};
  hourly.filter(function(r) { return str_(r.type) === 'PACKING' && (!onlyType || onlyType === 'PACKING'); }).forEach(function(r) {
    var k = [str_(r.dept), str_(r.srn), str_(r.shift)].join('|');
    (groups[k] = groups[k] || []).push(r);
  });
  Object.keys(groups).forEach(function(k) {
    var p = k.split('|'), dept = p[0], srn = p[1], shift = p[2], g = groups[k];
    if (onlyDept && dept !== onlyDept) return;
    var staff = attNames_(att, dept, shift === 'Final' ? 'Final' : '');
    var cartons = sum_(g, 'cartons'), qty = sum_(g, 'qty');
    var effP = effectiveAttendance_(date, factory, dept, shift, att, events), byRoleP = {};
    effP.forEach(function(r) { byRoleP[r.role] = (byRoleP[r.role] || 0) + r.count; });
    var info = L.srnInfo[srn] || {};
    var closeP = shift === 'Final' ? lineClose_(events, dept) : null;
    var attHrsP = attHours_(effP, shift);
    var payload = { srn: srn, date: date, qty: qty, cartons: cartons, pcs_per_ctn: cartons ? Math.round(qty / cartons) : num_(g[0].pcs_per_ctn),
                    factory: shift === 'Final' ? factory : 'OT-' + factory, supervisor: staff.supervisor || '', hours: closeP ? Math.min(attHrsP, closeP.eff) : attHrsP, floor: dept, shift: shift,
                    item: info.item || '', manpower: sum_(effP, 'count') };
    Object.keys(CFG.PACK_ROLE_COLS).forEach(function(f) { payload[f] = byRoleP[CFG.PACK_ROLE_COLS[f]] || 0; });
    var flags = [];
    if (!payload.manpower) flags.push({ level: 'warn', msg: 'Is packing dept ki ' + shift + ' attendance nahi hai' });
    flags = flags.concat(pmsBlocks(dept, srn, 'PACKING', 'PACKING'));
    rows.push({ date: date, factory: factory, line: '', dept: dept, type: 'PACKING', srn: srn, shift: shift, payload: payload, flags: flags });
  });

  // ---- persist: replace Draft/Rejected rows for these keys
  var stamp = nowStr_();
  var kept = [], written = 0;
  withLock_(function() {
    var existing = readTab_(CFG.TABS.DAY_SUMMARY).filter(function(r) {
      return str_(r.date) === date && str_(r.factory) === factory && (!onlyDept || str_(r.dept) === onlyDept) && (!onlyType || str_(r.type) === onlyType) && str_(r.status) !== 'Synced';
    });
    var del = [];
    existing.forEach(function(r) {
      if (isLocked_(str_(r.status))) kept.push(str_(r.dept) + '|' + str_(r.type) + '|' + str_(r.srn) + '|' + str_(r.shift) + ' = ' + str_(r.status));
      else del.push(r._row);
    });
    var lockedKeys = {};
    existing.forEach(function(r) { if (isLocked_(str_(r.status))) lockedKeys[str_(r.dept) + '|' + str_(r.type) + '|' + str_(r.srn) + '|' + str_(r.shift)] = true; });
    deleteRows_(CFG.TABS.DAY_SUMMARY, del);
    var toWrite = rows.filter(function(r) { return !lockedKeys[r.dept + '|' + r.type + '|' + r.srn + '|' + r.shift]; });
    appendRows_(CFG.TABS.DAY_SUMMARY, toWrite.map(function(r) {
      return { id: uuid_(), date: r.date, factory: r.factory, line: r.line, dept: r.dept, type: r.type, srn: r.srn, shift: r.shift,
               payload: JSON.stringify(r.payload), status: 'Draft', flags: JSON.stringify(r.flags), submitted_by: '', submitted_at: '',
               reviewed_by: '', reviewed_at: '', remark: '', cleaned_at: '' };
    }));
    written = toWrite.length;
  });
  audit_(user, 'day.build', date + '|' + factory + '|' + onlyDept, { written: written, kept: kept.length });
  return { ok: true, rows: rows, written: written, locked: kept };
}

// Draft -> Submitted for (date, factory[, dept]). Blocks if any row has a 'block' flag.
function daySubmit_(req, user) {
  var date = str_(req.date), factory = str_(req.factory), onlyDept = str_(req.dept);
  var built = dayBuild_(req, user);
  if (!built.ok) return built;
  var blocks = [];
  built.rows.forEach(function(r) { r.flags.forEach(function(f) { if (f.level === 'block') blocks.push(r.dept + ' ' + r.srn + ': ' + f.msg); }); });
  // mismatches do not stop the recorder any more: the rows carry the flags and the admin decides in Review
  var n = 0, stamp = nowStr_();
  withLock_(function() {
    var sh = tab_(CFG.TABS.DAY_SUMMARY, true), head = physHeadOf_(CFG.TABS.DAY_SUMMARY);
    var ci = { status: head.indexOf('status') + 1, by: head.indexOf('submitted_by') + 1, at: head.indexOf('submitted_at') + 1 };
    readTab_(CFG.TABS.DAY_SUMMARY).forEach(function(r) {
      if (str_(r.date) !== date || str_(r.factory) !== factory || (onlyDept && str_(r.dept) !== onlyDept)) return;
      if (str_(r.status) !== 'Draft' || (req.onlyType && str_(r.type) !== str_(req.onlyType))) return;
      sh.getRange(r._row, ci.status).setValue('Submitted');
      sh.getRange(r._row, ci.by).setValue(userName_(user));
      sh.getRange(r._row, ci.at).setValue(stamp);
      n++;
    });
  });
  invalidateDaily_(CFG.TABS.DAY_SUMMARY);
  audit_(user, 'day.submit', date + '|' + factory + '|' + onlyDept, { rows: n, blocks: blocks.length });
  return { ok: true, submitted: n, rows: built.rows, blocks: blocks };
}

// shift (optional): only that shift's rows (phone)
function setDayStatus_(date, factory, dept, type, status, user, remark, shift) {
  var sh = tab_(CFG.TABS.DAY_SUMMARY, true), head = physHeadOf_(CFG.TABS.DAY_SUMMARY);
  var cs = head.indexOf('status') + 1, cr = head.indexOf('remark') + 1;
  readTab_(CFG.TABS.DAY_SUMMARY).forEach(function(r) {
    if (str_(r.date) === date && str_(r.factory) === factory && str_(r.dept) === dept && str_(r.type) === type && (!shift || (str_(r.shift) || 'Final') === shift)) {
      sh.getRange(r._row, cs).setValue(status);
      if (remark !== undefined) sh.getRange(r._row, cr).setValue(remark);
    }
  });
  invalidateDaily_(CFG.TABS.DAY_SUMMARY);
}

// ---------- manager review ----------

function isAdmin_(user) { return user.role === 'Admin'; }

function reviewList_(req, user) {
  if (!isAdmin_(user)) return fail_('PERM', 'Sirf admin');
  var L = ledger_(), stitchedSrn = {};
  Object.keys(L.stitched).forEach(function(k) { addTo_(stitchedSrn, k.split('|')[1], L.stitched[k]); });
  var date = str_(req.date), factory = str_(req.factory), status = str_(req.status);
  var since = str_(req.since) || fmtDate_(new Date(new Date().getTime() - 14 * 86400000));
  var out = readTab_(CFG.TABS.DAY_SUMMARY).filter(function(r) {
    if (date && str_(r.date) !== date) return false;
    if (!date && str_(r.date) < since) return false;
    if (factory && str_(r.factory) !== factory) return false;
    if (status && str_(r.status) !== status) return false;
    return str_(r.status) !== 'Draft' && str_(r.status) !== 'Synced';
  }).map(function(r) {
    var payload = parseJsonObj_(r.payload), flags = parseJsonArr_(r.flags);
    var fin = finalRow_(r, payload);
    var pms = str_(r.srn) ? pmsRow_(L, stitchedSrn, str_(r.dept), str_(r.srn)) : null;
    return { id: str_(r.id), date: str_(r.date), factory: str_(r.factory), line: str_(r.line), dept: str_(r.dept), type: str_(r.type), pms: pms,
             srn: str_(r.srn), shift: str_(r.shift), status: str_(r.status), payload: payload, flags: flags,
             submitted_by: str_(r.submitted_by), submitted_at: str_(r.submitted_at), reviewed_by: str_(r.reviewed_by), remark: str_(r.remark),
             target: fin ? fin.target : '', finalRows: fin ? fin.rows : [] };
  });
  out.sort(function(a, b) { return (b.date + b.dept).localeCompare(a.date + a.dept); });
  return { ok: true, items: out };
}

function parseJsonObj_(v) { try { var o = JSON.parse(v); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } }
function parseJsonArr_(v) { try { var a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; } }

// { ids: [], decision: 'approve'|'reject', remark, override }
// (the field was 'action', which the app overwrites with the call's name — a missing decision must never reject)
function reviewDecide_(req, user) {
  if (!isAdmin_(user)) return fail_('PERM', 'Sirf admin');
  var ids = Array.isArray(req.ids) ? req.ids.map(str_) : [], action = str_(req.decision || req.action), remark = str_(req.remark), override = !!req.override;
  if (action !== 'approve' && action !== 'reject') return fail_('VAL', 'Approve ya reject?');
  if (!ids.length) return fail_('IDS', 'Kuch select karo');
  if (action === 'reject' && !remark) return fail_('REMARK', 'Reject ka reason likho');
  var sh = tab_(CFG.TABS.DAY_SUMMARY, true), head = physHeadOf_(CFG.TABS.DAY_SUMMARY);
  var ci = { status: head.indexOf('status') + 1, by: head.indexOf('reviewed_by') + 1, at: head.indexOf('reviewed_at') + 1, remark: head.indexOf('remark') + 1 };
  var stamp = nowStr_(), done = 0, skipped = [];
  withLock_(function() {
    readTab_(CFG.TABS.DAY_SUMMARY).forEach(function(r) {
      if (ids.indexOf(str_(r.id)) < 0) return;
      var st = str_(r.status);
      if (st === 'Sent') { skipped.push(str_(r.dept) + ' ' + str_(r.srn) + ': already Sent'); return; }
      if (action === 'approve') {
        var blocks = parseJsonArr_(r.flags).filter(function(f) { return f.level === 'block'; });
        if (blocks.length && !override) { skipped.push(str_(r.dept) + ' ' + str_(r.srn) + ': ' + blocks[0].msg); return; }
        if (blocks.length && !remark) { skipped.push(str_(r.dept) + ' ' + str_(r.srn) + ': override ka reason likho'); return; }
        sh.getRange(r._row, ci.status).setValue('Approved');
      } else {
        sh.getRange(r._row, ci.status).setValue('Rejected');
      }
      sh.getRange(r._row, ci.by).setValue(userName_(user));
      sh.getRange(r._row, ci.at).setValue(stamp);
      sh.getRange(r._row, ci.remark).setValue(remark);
      done++;
    });
  });
  invalidateDaily_(CFG.TABS.DAY_SUMMARY);
  audit_(user, 'review.' + action, ids.join(','), { done: done, skipped: skipped, override: override, remark: remark });
  return { ok: true, done: done, skipped: skipped };
}

// ---------- Send to Final ----------

function fmtSheetDate_(iso, style) {
  var d = parseDate_(iso); if (!d) return iso;
  if (style === 'us') return Utilities.formatDate(d, tz_(), 'M/d/yyyy');
  if (style === 'dd') return Utilities.formatDate(d, tz_(), 'dd-MMM-yyyy');
  return Utilities.formatDate(d, tz_(), 'd-MMM-yyyy');
}

// Maps one DAY_SUMMARY row to { target, rows: [ {field: value} ] } (ATT produces one row per role)
function finalRow_(r, p) {
  var type = str_(r.type), factory = str_(r.factory), shift = str_(r.shift);
  if (type === 'STITCH') {
    var t = factory === '117' ? 'STITCH_117' : 'STITCH_666';
    var base = { date: fmtSheetDate_(p.date, factory === '117' ? 'us' : ''), line: p.line, dept: p.dept, srn: p.srn, floor: p.floor,
                 shift: shift === 'Final' ? 'Final' : 'OT', master: p.incharge, supervisor: p.supervisor };
    var sp = p.splits || [];
    if (sp.length > 1) {
      return { target: t, rows: sp.map(function(g, i) {
        return Object.assign({}, base, { manpower: g.operators !== undefined ? g.operators : g.manpower, hours: i === 0 ? p.hours : g.hours, output: i === 0 ? p.output : 0, plan: i === 0 ? (p.plan === undefined ? '' : p.plan) : '', reason: i === 0 ? (p.reason || '') : '', r1: g.r1, r2: g.r2, r3: g.r3, r4: g.r4, r5: g.r5, remark: g.remark || '' });
      }) };
    }
    // manpower column = operators (helper, paster, thread cutter, endline QC, hand needle have their own columns)
    return { target: t, rows: [Object.assign({}, base, { manpower: p.operators !== undefined ? p.operators : p.manpower, hours: p.hours, output: p.output, plan: p.plan === undefined ? '' : p.plan, reason: p.reason || '', r1: p.r1, r2: p.r2, r3: p.r3, r4: p.r4, r5: p.r5 })] };
  }
  if (type === 'ENDLINE') {
    var row2 = { entryDate: fmtSheetDate_(todayStr_()), factoryName: p.factoryName, date: fmtSheetDate_(p.date),
             srn: p.srn, item: p.item, dept: p.dept, qfloor: p.qfloor, checker: p.checker, hours: p.hours, checked: p.checked, pass: p.pass, reject: p.reject };
    Object.keys(CFG.ENDLINE_SLOT_COLS).forEach(function(sk) {
      var sv = (p.slots || {})[sk], tag = sk.replace('-', '');
      row2['p' + tag] = sv ? sv.pass : ''; row2['f' + tag] = sv ? sv.reject : '';
    });
    return { target: 'ENDLINE', rows: [row2] };
  }
  if (type === 'PACKING') {
    return { target: 'PACKING', rows: [{ entryTs: nowStr_(), srn: p.srn, date: p.date, qty: p.qty, cartons: p.cartons, pcs_per_ctn: p.pcs_per_ctn,
             factory: p.factory, pressman: p.pressman, supervisor: p.supervisor, checker: p.checker, threadcutter: p.threadcutter, helper: p.helper,
             hours: p.hours, floor: p.floor, item: p.item }] };
  }
  if (type === 'ATT') {
    var t2 = shift !== 'Final' ? 'ATT_OT' : (factory === '117' ? 'ATT_117' : 'ATT_666');
    var staffA = lineStaffOf_(r.dept);
    var rows = (p.rows || []).map(function(x) {
      return { date: fmtSheetDate_(r.date, 'dd'), factory: Number(factory), dept: r.dept, role: x.role, hours: x.hours, count: x.count,
               manhours: x.hours * x.count, incharge: p.incharge || staffA.incharge || '', supervisor: p.supervisor || staffA.supervisor || '',
               srn: p.srn || '', remark: x.remark || '', otType: shift === 'Night' ? 'Night' : 'OT' };
    });
    return { target: t2, rows: rows };
  }
  return null;
}

// { ids: [] } -> appends Approved rows to their source sheets, marks them Sent
function reviewSend_(req, user) {
  if (!isAdmin_(user)) return fail_('PERM', 'Sirf admin');
  var ids = Array.isArray(req.ids) ? req.ids.map(str_) : [];
  if (!ids.length) return fail_('IDS', 'Kuch select karo');
  var items = readTab_(CFG.TABS.DAY_SUMMARY).filter(function(r) { return ids.indexOf(str_(r.id)) >= 0; });
  // days before OUT_FROM_ were typed into the main sheets by hand: never written again from the app (no double rows)
  var ready = items.filter(function(r) { return str_(r.status) === 'Approved' && !(typeof OUT_FROM_ !== 'undefined' && str_(r.date) < OUT_FROM_); });
  var skipped = items.filter(function(r) { return str_(r.status) !== 'Approved'; }).map(function(r) { return str_(r.dept) + ' ' + str_(r.srn) + ': ' + str_(r.status); });
  if (!ready.length) return { ok: false, error: 'NONE', message: 'Koi Approved row nahi', skipped: skipped };

  var byTarget = {}, log = [], sentIds = [], rowOf = {};
  withLock_(function() {
    // fresh status inside the lock: an approval and the background resend never both write the same row
    var now = {}; readTab_(CFG.TABS.DAY_SUMMARY).forEach(function(r) { now[str_(r.id)] = r; });
    ready = ready.filter(function(r) { var f = now[str_(r.id)]; if (f) rowOf[str_(r.id)] = f._row; return f && str_(f.status) === 'Approved'; });
    ready.forEach(function(r) {
      var fin = finalRow_(r, parseJsonObj_(r.payload));
      if (!fin) return;
      (byTarget[fin.target] = byTarget[fin.target] || []).push({ r: r, rows: fin.rows });
    });
    // attendance edited in the app that was first typed into the sheet: remove those old rows, then append the new ones
    ready.forEach(function(r) {
      if (str_(r.type) !== 'ATT') return;
      var p = parseJsonObj_(r.payload);   // always replace: the line's rows of that date may already be in the sheet
      var fin = finalRow_(r, p); if (!fin) return;
      try {
        var old = {}, n = deleteSheetAttRows_(CFG.FINAL_TARGETS[fin.target], str_(r.date), str_(r.dept), old, str_(r.shift));
        log.push(fin.target + ': purani ' + n + ' rows hataayi (' + str_(r.dept) + ' ' + str_(r.date) + ')');
        // only an update: the HR status of the old rows goes onto the new rows (same role, else the line's status)
        if (p.keepStatus) (byTarget[fin.target] || []).forEach(function(x) {
          if (str_(x.r.id) !== str_(r.id)) return;
          x.rows.forEach(function(row) { row.status = old.byRole[str_(row.role)] || old.any || ''; });
        });
      }
      catch (e) { log.push(fin.target + ': purani rows nahi hati — ' + (e && e.message || e)); }
    });
    // stitching output already in the main sheet (same date, line, SRN, shift, manpower, hours, pieces): not written again,
    // only marked Sent (SL033 OT 25 Nov 2026 went in twice)
    ['STITCH_666', 'STITCH_117'].forEach(function(tk) {
      if (!byTarget[tk]) return;
      var have = {}, by = {};
      try { have = stitchSheetSigs_(CFG.FINAL_TARGETS[tk], by); } catch (e) { return; }
      // the same pieces of that date / line / SRN typed by hand with another manpower or hours are the same output too
      // (22 Dec 2026, user: no double submit); rows the app sent itself (OT and Night with equal pieces) do not count
      var mine = {}; Object.keys(now).forEach(function(id) {
        var f = now[id]; if (str_(f.type) !== 'STITCH' || str_(f.status) !== 'Sent') return;
        var fin = finalRow_(f, parseJsonObj_(f.payload)); if (fin && fin.target === tk) { var q = stitchQty_(fin.rows[0]); mine[q] = (mine[q] || 0) + 1; }
      });
      byTarget[tk] = byTarget[tk].filter(function(x) {
        var q = stitchQty_(x.rows[0]);
        if (!have[stitchSig_(x.rows[0])] && !(num_(x.rows[0].output) > 0 && (by[q] || 0) > (mine[q] || 0))) return true;
        if (by[q]) by[q]--;   // that row in the sheet stands for this output only
        sentIds.push(str_(x.r.id)); log.push(tk + ': ' + str_(x.r.dept) + ' ' + str_(x.r.srn) + ' ' + str_(x.r.shift) + ' already in the sheet — not written again');
        return false;
      });
      if (!byTarget[tk].length) delete byTarget[tk];
    });
    Object.keys(byTarget).forEach(function(tk) {
      var T = CFG.FINAL_TARGETS[tk];
      var flat = [];
      byTarget[tk].forEach(function(x) { x.rows.forEach(function(row) { flat.push(row); }); });
      var res = appendFinal_(T, flat);
      log.push(tk + ': ' + flat.length + ' rows at row ' + res.startRow);
      byTarget[tk].forEach(function(x) { sentIds.push(str_(x.r.id)); });
    });
    var sh = tab_(CFG.TABS.DAY_SUMMARY, true), head = physHeadOf_(CFG.TABS.DAY_SUMMARY);
    var cs = head.indexOf('status') + 1, cb = head.indexOf('reviewed_by') + 1, ca = head.indexOf('reviewed_at') + 1, stamp = nowStr_();
    ready.forEach(function(r) {
      if (sentIds.indexOf(str_(r.id)) < 0) return;
      var row = rowOf[str_(r.id)] || r._row;
      sh.getRange(row, cs).setValue('Sent'); sh.getRange(row, cb).setValue(userName_(user)); sh.getRange(row, ca).setValue(stamp);
    });
  });
  cacheDelBig_('hist_agg'); cacheDelBig_('hist_agg2'); cacheDelBig_('app_agg'); invalidateDaily_(CFG.TABS.DAY_SUMMARY);
  var scheduled = sentIds.length ? scheduleAfterSend_() : false;
  audit_(user, 'review.send', sentIds.join(','), log.concat(['import trigger: ' + scheduled]));
  return { ok: true, sent: sentIds.length, log: log, skipped: skipped, importScheduled: scheduled };
}

// one stitching output row -> 'date|line|SRN|Final/OT|manpower|hours|pieces' (a row from finalRow_ or from the sheet)
function stitchSig_(o) {
  return [dateKey_(o.date), str_(o.dept), str_(o.srn).toUpperCase(), /^final$/i.test(str_(o.shift)) ? 'Final' : 'OT', num_(o.manpower), num_(o.hours), num_(o.output)].join('|');
}
// the same without manpower and hours
function stitchQty_(o) { return [dateKey_(o.date), str_(o.dept), str_(o.srn).toUpperCase(), /^final$/i.test(str_(o.shift)) ? 'Final' : 'OT', num_(o.output)].join('|'); }
// every stitching row of the main sheet as { sig: 1 }; by (optional) gets { stitchQty_: number of rows }
function stitchSheetSigs_(T, by) {
  var col = {}; Object.keys(T.cols).forEach(function(c) { col[T.cols[c]] = +c; });
  var maxC = Math.max(col.date, col.dept, col.srn, col.shift, col.manpower, col.hours, col.output);
  var v = Sheets.Spreadsheets.Values.get(srcId_(T.srcKey), a1_(T.sheet, T.minRow, 1, maxC), { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' }).values || [];
  var out = {};
  v.forEach(function(r) {
    var g = function(f) { return r[col[f] - 1]; };
    if (!str_(g('dept'))) return;
    var o = { date: g('date'), dept: g('dept'), srn: g('srn'), shift: g('shift'), manpower: g('manpower'), hours: g('hours'), output: g('output') };
    out[stitchSig_(o)] = 1;
    if (by) { var q = stitchQty_(o); by[q] = (by[q] || 0) + 1; }
  });
  return out;
}

// Deletes the rows of one line/date from an attendance target sheet (matched on its date and dept columns).
// old (optional) receives the HR status of the removed rows: { byRole: {role: status}, any: first non-blank status }.
// shift (optional): on the OT sheet only that shift's rows go (col F 'Night' = Night, anything else = OT).
function deleteSheetAttRows_(T, dateIso, dept, old, shift) {
  var dateCol = 0, deptCol = 0, roleCol = 0, stCol = 0, otCol = 0;
  Object.keys(T.cols).forEach(function(c) { if (T.cols[c] === 'date') dateCol = +c; if (T.cols[c] === 'dept') deptCol = +c; if (T.cols[c] === 'role') roleCol = +c; if (T.cols[c] === 'status') stCol = +c; if (T.cols[c] === 'otType') otCol = +c; });
  if (old) { old.byRole = {}; old.any = ''; }
  if (!dateCol || !deptCol) return 0;
  var id = srcId_(T.srcKey);
  var meta = Sheets.Spreadsheets.get(id, { fields: 'sheets.properties' });
  var sh = (meta.sheets || []).filter(function(s) { return s.properties.title === T.sheet; })[0];
  if (!sh) return 0;
  var c1 = Math.min(dateCol, deptCol), c2 = Math.max(dateCol, deptCol, roleCol, stCol, otCol);
  var got = Sheets.Spreadsheets.Values.get(id, a1_(T.sheet, 1, c1, c2 - c1 + 1), { valueRenderOption: 'FORMATTED_VALUE' });
  var rows = [];
  (got.values || []).forEach(function(v, i) {
    if (dateKey_(v[dateCol - c1]) !== dateIso || str_(v[deptCol - c1]) !== dept) return;
    if (otCol && shift && (/night/i.test(str_(v[otCol - c1])) !== (shift === 'Night'))) return;
    rows.push(i);   // 0-based sheet row index
    var st = stCol ? str_(v[stCol - c1]) : '';
    if (old && st) { if (roleCol && !old.byRole[str_(v[roleCol - c1])]) old.byRole[str_(v[roleCol - c1])] = st; if (!old.any) old.any = st; }
  });
  if (!rows.length) return 0;
  var reqs = rows.sort(function(a, b) { return b - a; }).map(function(i) {
    return { deleteDimension: { range: { sheetId: sh.properties.sheetId, dimension: 'ROWS', startIndex: i, endIndex: i + 1 } } };
  });
  Sheets.Spreadsheets.batchUpdate({ requests: reqs }, id);
  return rows.length;
}

// Writes rows into the target sheet, only the mapped columns, starting at the first empty row of keyCol.
function appendFinal_(T, rows) {
  var id = srcId_(T.srcKey);
  var keyLetter = colLetter_(T.keyCol);
  var got = Sheets.Spreadsheets.Values.get(id, "'" + String(T.sheet).replace(/'/g, "''") + "'!" + keyLetter + T.minRow + ':' + keyLetter);
  var used = (got.values || []).length;
  // trim trailing blanks
  var vals = got.values || [];
  while (used > 0 && (!vals[used - 1] || vals[used - 1][0] === '' || vals[used - 1][0] === null)) used--;
  var startRow = T.minRow + used;
  // the sheet has no empty rows left (a write past its last row fails): add rows first, with some spare
  try {
    var meta = Sheets.Spreadsheets.get(id, { fields: 'sheets(properties(title,sheetId,gridProperties(rowCount)))' });
    var sp = (meta.sheets || []).filter(function(s) { return s.properties && s.properties.title === T.sheet; })[0];
    var have = sp && sp.properties.gridProperties ? num_(sp.properties.gridProperties.rowCount) : 0, need = startRow + rows.length - 1;
    if (have && have < need) Sheets.Spreadsheets.batchUpdate({ requests: [{ appendDimension: { sheetId: sp.properties.sheetId, dimension: 'ROWS', length: need - have + 200 } }] }, id);
  } catch (e) {}

  var colNums = Object.keys(T.cols).map(Number).sort(function(a, b) { return a - b; });
  var minC = colNums[0], maxC = colNums[colNums.length - 1];
  var data = rows.map(function(row) {
    var out = [];
    for (var c = minC; c <= maxC; c++) {
      var f = T.cols[c];
      out.push(f === undefined ? null : (row[f] === undefined || row[f] === null ? '' : row[f]));
    }
    return out;
  });
  // null cells are skipped by the API (existing formulas/values untouched)
  Sheets.Spreadsheets.Values.update(
    { values: data },
    id,
    a1_(T.sheet, startRow, minC, maxC - minC + 1, startRow + data.length - 1),
    { valueInputOption: 'USER_ENTERED' }
  );
  return { startRow: startRow, rows: data.length };
}

// Logs the header rows + last data row of every final target so the column mapping can be verified.
function diagFinalTargets(onlyKey) {
  var lines = [];
  Object.keys(CFG.FINAL_TARGETS).forEach(function(tk) {
    if (onlyKey && tk !== onlyKey) return;
    var T = CFG.FINAL_TARGETS[tk];
    Utilities.sleep(1500); // Sheets read quota is per minute
    try {
      var id = srcId_(T.srcKey);
      var colNums = Object.keys(T.cols).map(Number);
      var maxC = Math.max.apply(null, colNums.concat([27]));
      var head = Sheets.Spreadsheets.Values.get(id, a1_(T.sheet, 1, 1, maxC, Math.max(2, T.minRow - 1)), { valueRenderOption: 'FORMATTED_VALUE' });
      var keyLetter = colLetter_(T.keyCol);
      var col = Sheets.Spreadsheets.Values.get(id, "'" + String(T.sheet).replace(/'/g, "''") + "'!" + keyLetter + T.minRow + ':' + keyLetter);
      var n = (col.values || []).length, lastRow = T.minRow + n - 1;
      var last = n ? Sheets.Spreadsheets.Values.get(id, a1_(T.sheet, lastRow, 1, maxC, lastRow), { valueRenderOption: 'FORMATTED_VALUE' }) : { values: [] };
      var formulas = n ? Sheets.Spreadsheets.Values.get(id, a1_(T.sheet, lastRow, 1, maxC, lastRow), { valueRenderOption: 'FORMULA' }) : { values: [] };
      lines.push('=== ' + tk + '  (' + T.sheet + ')  lastRow=' + lastRow);
      (head.values || []).forEach(function(h, i) { lines.push('  header' + (i + 1) + ': ' + JSON.stringify(h)); });
      lines.push('  last   : ' + JSON.stringify((last.values || [[]])[0]));
      lines.push('  formula: ' + JSON.stringify((formulas.values || [[]])[0]));
      lines.push('  mapping: ' + JSON.stringify(T.cols));
    } catch (e) { lines.push('=== ' + tk + ' FAIL: ' + e); }
  });
  var out = lines.join('\n');
  Logger.log(out);
  return out;
}

function diagAttOT() { return diagFinalTargets('ATT_OT'); }

// Approved rows that did not reach the main sheet (e.g. the sheet had no empty rows at that moment) are sent again in
// the background (m.warm). reviewSend_ re-checks every status under the lock, so nothing is written twice.
function resendApproved_() {
  var ids = readTab_(CFG.TABS.DAY_SUMMARY).filter(function(r) { return str_(r.status) === 'Approved' && str_(r.date) >= OUT_FROM_; }).map(function(r) { return str_(r.id); });
  if (!ids.length) return 0;
  var s = reviewSend_({ ids: ids }, { user_id: 'auto', name: 'auto-send', role: 'Admin' });
  return s && s.ok ? s.sent || 0 : 0;
}
