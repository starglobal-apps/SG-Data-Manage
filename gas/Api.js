// Api.js — JSON API for the SG Data mobile app (Apps Script Web App)
//
// Client sends: POST <web app url>, body = JSON { action, token, ...payload }  (Content-Type: text/plain)
// Server replies: JSON { ok: true, ... } or { ok: false, error, message }

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'ping') return json_({ ok: true, app: 'SG Data API', time: nowStr_() });
  // the switch to Cloudflare: ?cfm=<key>&v=1 -> this Apps Script stops saving (the Cloudflare server is the app now);
  // v=0 -> it saves again (going back). Only with the key whose SHA-256 is CF_KEY_SHA_.
  if (p.cfm) {
    if (sha256Hex_(p.cfm) !== CF_KEY_SHA_) return json_({ ok: false });
    if (str_(p.v) === '1') PropertiesService.getScriptProperties().setProperty('CF_MASTER', '1'); else if (str_(p.v) === '0') PropertiesService.getScriptProperties().deleteProperty('CF_MASTER');
    CF_MASTER_MEM_ = null;
    return json_({ ok: true, cfMaster: cfMaster_() });
  }
  return json_({ ok: true, app: 'SG Data API', hint: 'POST JSON { action, token, ... }' });
}

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); }
  catch (err) { return json_(fail_('BAD_JSON', 'Request body JSON nahi hai')); }

  try {
    var action = str_(req.action);
    PHONE_REQ_ = str_(req.lang) === 'en';   // the phone app (it always sends lang=en; the web never does)
    var en = str_(req.lang) === 'en', out_ = function(o) { return json_(en ? enReply_(o) : o); };
    // moved to Cloudflare: here only reading is allowed (a phone that cannot reach Cloudflare), never a save
    if (cfMaster_() && !CF_READ_[action]) return out_(fail_('MOVED', 'Saving works only on the new server — check the internet and try again'));
    if (action === 'login') return out_(login_(req));

    var user = auth_(req.token);
    if (!user) return out_(fail_('AUTH', 'Session khatam — dobara login karo'));

    var handler = routes_()[action];
    if (!handler) return json_(fail_('NO_ACTION', 'Unknown action: ' + action));
    // phone background saves carry a request id (rid): the same save is never applied twice (resend / app reopened)
    if (req.rid && ONCE_ACTIONS_[action]) {
      var rc = CacheService.getScriptCache(), rk = 'rid:' + str_(req.rid), seen = rc.get(rk);
      if (seen === 'running') return out_(fail_('BUSY', 'Still saving — try again in a minute'));
      if (seen) return out_(JSON.parse(seen));
      rc.put(rk, 'running', 300);
      var res;
      try { res = handler(req, user); } catch (e) { rc.remove(rk); throw e; }
      if (res && res.ok) rc.put(rk, JSON.stringify(res), 21600); else rc.remove(rk);
      return out_(withNotify_(action, req, user, res));
    }
    return out_(withNotify_(action, req, user, handler(req, user)));
  } catch (err) {
    return json_(str_(req.lang) === 'en' ? enReply_(fail_('SERVER', String(err && err.message || err))) : fail_('SERVER', String(err && err.message || err)));
  }
}

// Cloudflare switch (see doGet): CF_MASTER property set -> only these actions are answered here
var CF_KEY_SHA_ = 'b9ace0197759c301689d4a0b84b8e5f697c41b89541934c156aa00d6b0ca0402';
var CF_READ_ = { ping: 1, login: 1, me: 1, masters: 1, 'm.all': 1, 'm.att': 1, 'm.out': 1, 'm.pms': 1, 'm.pmsFind': 1, 'm.outDay': 1, 'm.reviewReport': 1,
  'm.srnReport': 1, 'm.pdr': 1, 'm.pmsIn': 1, 'm.packDay': 1, 'm.sentRows': 1, 'att.get': 1, 'att.status': 1, 'att.prev': 1, 'att.today': 1, 'orders.active': 1, 'hourly.get': 1,
  'hourly.day': 1, 'hourly.rows': 1, 'hour.get': 1, 'factory.today': 1, 'line.today': 1, 'review.count': 1, 'review.list': 1, 'users.recorders': 1,
  'users.list': 1, 'staff.list': 1, 'pms.get': 1, 'report.check': 1, 'report.line': 1, 'report.packing': 1, 'report.srn': 1, 'report.endline': 1,
  'target.get': 1, 'defects.list': 1, 'manpower.get': 1, 'audit.recent': 1 };
var CF_MASTER_MEM_ = null;
function cfMaster_() { if (CF_MASTER_MEM_ === null) { try { CF_MASTER_MEM_ = PropertiesService.getScriptProperties().getProperty('CF_MASTER') === '1'; } catch (e) { CF_MASTER_MEM_ = false; } } return CF_MASTER_MEM_; }
function sha256Hex_(s) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8).map(function(b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }

var ONCE_ACTIONS_ = { 'att.save': 1, 'm.attUpd': 1, 'm.attSync': 1, 'm.outSave': 1, 'm.trCreate': 1, 'm.trDecide': 1 };
// phone notifications for this save (gas/Notify.js) ride on the reply; a failure there never fails the save
function withNotify_(action, req, user, res) {
  try { var n = notifyFor_(action, req, user, res); if (n) res.notify = n; } catch (e) {}
  return res;
}

function routes_() {
  return {
    'me':         function(req, user) { var nt = renewIfOld_(str_(req.token), user.user_id); return { ok: true, user: user, token: nt || undefined, exp: tokenExp_(nt || str_(req.token)) }; },
    'masters':    getMasters_,
    'att.get':    attGetAuto_,
    'att.save':   attSave_,
    'att.status': attStatus_,
    'orders.active':  ordersActive_,
    'orders.refresh': ordersRefresh_,
    'hourly.get':     hourlyGet_,
    'hourly.save':    hourlySave_,
    'hourly.day':     hourlyDay_,
    'hourly.slot':    hourlySlot_,
    'hour.get':       hourGet_,
    'hour.save':      hourSave_,
    'line.save':      lineSave_,
    'audit.recent':   function(req, user) { if (!isAdmin_(user)) return fail_('PERM', 'Sirf admin'); return { ok: true, rows: readRecent_(CFG.TABS.AUDIT_LOG, num_(req.n) || 40) }; },
    'hourly.rows':    function(req, user) { if (!isAdmin_(user)) return fail_('PERM', 'Sirf admin'); return { ok: true, last: tab_(CFG.TABS.HOURLY_LOG, true).getLastRow(), rows: readRecent_(CFG.TABS.HOURLY_LOG, num_(req.n) || 60) }; },
    'factory.today':  factoryToday_,
    'line.today':     lineToday_,
    'review.count':   reviewCount_,
    'transfer.create': transferCreate_,
    'users.recorders': usersRecorders_,
    'transfer.decide': transferDecide_,
    'cache.clear':    cacheClear_,
    'pms.get':        pmsGet_,
    'report.check':   reportCheck_,
    'staff.list':     staffList_,
    'att.prev':       attPrev_,
    'm.att':          mAtt_,
    'm.out':          mOut_,
    'm.pms':          mPms_,
    'm.pmsFind':      mPmsFind_,
    'm.attUpd':       mAttUpd_,
    'm.attSync':      mAttSync_,
    'm.outSave':      mOutSave_,
    'm.reviewDecide': mReviewDecide_,
    'm.setFloor':     mSetFloor_,
    'm.autoFloor':    mAutoFloor_,
    'm.reviewEdit':   mReviewEdit_,
    'm.outDay':       mOutDay_,
    'm.outReopen':    mOutReopen_,
    'm.reviewReport': mReviewReport_,
    'm.srnReport':    mSrnReport_,
    'm.pdr':          mPdr_,
    'm.pmsIn':        mPmsIn_,
    'm.packDay':      mPackDay_,
    'm.sentRows':     mSentRows_,
    'm.outFix':       mOutFix_,
    'm.outRedo':      mOutRedo_,
    'm.trCreate':     mTrCreate_,
    'm.warm':         mWarm_,
    'm.all':          mAll_,
    'm.trDecide':     mTrDecide_,
    'push.sub':       pushSub_,
    'push.unsub':     pushUnsub_,
    'push.status':    pushStatus_,
    'push.test':      pushTest_,
    'target.get':     targetGet_,
    'target.sam':     targetSamSave_,
    'defects.list':   defectsList_,
    'defects.add':    defectsAdd_,
    'staff.save':     staffSave_,
    'staff.remove':   staffRemove_,
    'report.line':    reportLine_,
    'report.packing': reportPacking_,
    'report.srn':     reportSrn_,
    'report.endline': reportEndline_,
    'users.list':     usersList_,
    'users.save':     usersSave_,
    'manpower.get':   manpowerGet_,
    'manpower.save':  manpowerSave_,
    'manpower.delete': manpowerDelete_,
    'day.build':      dayBuild_,
    'day.submit':     daySubmit_,
    'review.list':    reviewList_,
    'review.decide':  reviewDecide_,
    'review.send':    reviewSend_,
    'att.today':      attToday_,
    'att.send':       attSend_,
    'admin.importNow': adminImportNow_
  };
}

// ---------- auth ----------

// The web app URL is public, so a 4-digit PIN needs a brute-force brake:
// after LOGIN_MAX_FAILS wrong PINs the whole endpoint pauses logins for LOGIN_LOCK_SEC.
var LOGIN_MAX_FAILS = 8;
var LOGIN_LOCK_SEC = 900;

// USERS rows cached 2 min (invalidated on every users.save)
var USERS_MEM_ = null;
function usersRows_() {
  if (USERS_MEM_) return USERS_MEM_;
  var hit = cacheGetBig_('users_rows');
  if (hit) return (USERS_MEM_ = hit);
  var rows = readTab_(CFG.TABS.USERS);
  cachePutBig_('users_rows', rows, 120);
  return (USERS_MEM_ = rows);
}
function invalidateUsers_() { USERS_MEM_ = null; cacheDelBig_('users_rows'); bumpData_(); }

function login_(req) {
  var pin = str_(req.pin);
  if (!pin) return fail_('PIN', 'PIN daalo');

  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('loginfail') || 0);
  if (fails >= LOGIN_MAX_FAILS) {
    return fail_('LOCKED', 'Bahut galat PIN — ' + Math.round(LOGIN_LOCK_SEC / 60) + ' minute baad try karo');
  }

  var users = usersRows_().filter(function(u) {
    return str_(u.pin) === pin && isTrue_(u.active);
  });
  if (req.user_id) users = users.filter(function(u) { return str_(u.user_id) === str_(req.user_id); });
  if (!users.length) {
    cache.put('loginfail', String(fails + 1), LOGIN_LOCK_SEC);
    Utilities.sleep(1000); // slow guessing down
    audit_(null, 'login.fail', '', { attempt: fails + 1 });
    return fail_('LOGIN', 'Galat PIN');
  }
  if (users.length > 1) return fail_('LOGIN', 'Ye PIN ek se zyada users ka hai — USERS tab me PIN unique karo');
  cache.remove('loginfail');

  var pub = publicUser_(users[0]);
  var token = makeToken_(pub.user_id);
  audit_(pub, 'login', pub.user_id, '');
  return { ok: true, token: token, user: pub, exp: tokenExp_(token) };
}

// ---- signed tokens (no server-side session store): base64url(user_id|iat|exp|nonce) + '.' + HMAC-SHA256 ----
function tokenSecret_() {
  var p = PropertiesService.getScriptProperties(), s = p.getProperty('TOKEN_SECRET');
  if (!s) { s = uuid_() + uuid_(); p.setProperty('TOKEN_SECRET', s); }
  return s;
}
function b64u_(bytesOrStr) { return Utilities.base64EncodeWebSafe(bytesOrStr).replace(/=+$/, ''); }
function makeToken_(userId) {
  var now = Math.floor(Date.now() / 1000);
  var body = b64u_(Utilities.newBlob([userId, now, now + CFG.TOKEN_TTL_SEC, uuid_().slice(0, 8)].join('|')).getBytes());
  var sig = b64u_(Utilities.computeHmacSha256Signature(body, tokenSecret_()));
  return body + '.' + sig;
}
function parseToken_(token) {
  try {
    var p = token.split('.'); if (p.length !== 2) return null;
    var sig = b64u_(Utilities.computeHmacSha256Signature(p[0], tokenSecret_()));
    if (sig !== p[1]) return null;
    var padded = p[0] + '==='.slice(0, (4 - p[0].length % 4) % 4);
    var parts = Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString().split('|');
    if (parts.length < 3) return null;
    var o = { user_id: parts[0], iat: num_(parts[1]), exp: num_(parts[2]) };
    if (o.exp < Math.floor(Date.now() / 1000)) return null;
    return o;
  } catch (e) { return null; }
}

function tokenExp_(token) { var t = parseToken_(token); return t ? t.exp : 0; }
// sliding: after a day of use hand out a fresh 7-day token (frontend swaps it in)
function renewIfOld_(token, userId) {
  var t = parseToken_(token);
  if (!t || t.iat > Math.floor(Date.now() / 1000) - 86400) return '';
  return makeToken_(userId);
}

function auth_(token) {
  token = str_(token);
  if (!token) return null;
  var userId = '';
  var t = parseToken_(token);
  if (t) userId = t.user_id;
  else {
    // tokens issued before signed tokens (CacheService, 6 h) keep working until they expire
    var raw = CacheService.getScriptCache().get('tok:' + token);
    if (!raw) return null;
    userId = JSON.parse(raw).user_id;
  }
  // access can be changed by the admin at any time: refresh role/factory/depts from USERS on every call.
  // Deactivating a user (active = FALSE) logs every phone of theirs out at once.
  var fresh = usersRows_().filter(function(u) { return str_(u.user_id) === userId; })[0];
  if (!fresh || !isTrue_(fresh.active)) return null;
  return publicUser_(fresh);
}

// ---------- admin: user management ----------

function usersList_(req, user) {
  if (user.role !== 'Admin') return fail_('PERM', 'Sirf admin');
  return { ok: true, users: usersRows_().map(function(u) {
    return { user_id: str_(u.user_id), name: str_(u.name), pin: str_(u.pin), role: str_(u.role), factory: str_(u.factory),
             depts: csv_(u.depts), active: isTrue_(u.active), created_at: str_(u.created_at), tabs: csv_(u.tabs), staff: str_(u.staff) };
  }), roles: CFG.USER_ROLES, tabs: CFG.PHONE_TABS, incharges: inchargeList_(), qaFloors: (function() { try { return qaFloorList_(); } catch (e) { return []; } })() };
}

// { user_id?, name, pin, role, factory, depts: [], active }  — user_id blank = new user
function usersSave_(req, user) {
  if (user.role !== 'Admin') return fail_('PERM', 'Sirf admin');
  var id = str_(req.user_id), name = str_(req.name), pin = str_(req.pin), role = str_(req.role), factory = str_(req.factory);
  var depts = Array.isArray(req.depts) ? req.depts.map(str_).filter(String) : csv_(req.depts);
  var active = req.active === undefined ? true : isTrue_(req.active);
  // phone tabs this user sees (none = the role's usual tabs) and, for an incharge, his name as the sheets write it
  var tabs = (Array.isArray(req.tabs) ? req.tabs.map(str_) : csv_(req.tabs)).filter(function(t) { return CFG.PHONE_TABS.indexOf(t) >= 0; });
  var staff = str_(req.staff), incharge = /Incharge$/.test(role);
  if (role === 'Stitching Incharge' && !staffCode_(staff)) return fail_('VAL', 'Select the incharge name (with code, e.g. SG01698-Sachin Kumar)');
  if (role === 'Supervisor' && staff && !staffCode_(staff)) return fail_('VAL', 'Select his incharge from the list');
  if (role === 'Supervisor' && staff) incharge = true;   // his lines come from his incharge
  if (!incharge && role !== 'Supervisor') staff = '';
  if (!name) return fail_('VAL', 'Naam likho');
  if (!/^\d{4,8}$/.test(pin)) return fail_('VAL', 'PIN 4 se 8 digit ka number ho');
  if (CFG.USER_ROLES.indexOf(role) < 0) return fail_('VAL', 'Role galat');
  if (factory && CFG.FACTORIES.indexOf(factory) < 0) return fail_('VAL', 'Factory galat');
  if (role !== 'Admin' && role !== 'Manager' && !incharge && !/^Quality /.test(role) && !depts.length) return fail_('VAL', 'Kam se kam ek line / floor chuno');   // quality: every line of his factory

  var rows = readTab_(CFG.TABS.USERS);
  var dup = rows.filter(function(u) { return str_(u.pin) === pin && str_(u.user_id) !== id; })[0];
  if (dup) return fail_('VAL', 'Ye PIN pehle se ' + str_(dup.name) + ' ka hai — dusra PIN do');
  if (id === user.user_id && (role !== 'Admin' || !active)) return fail_('VAL', 'Apna hi admin access nahi hata sakte');

  var sh = tab_(CFG.TABS.USERS, true), head = CFG.HEADERS.USERS;
  var vals = { name: name, pin: pin, role: role, factory: factory, depts: depts.join(','), active: active ? 'TRUE' : 'FALSE', tabs: tabs.join(','), staff: staff };
  if (sh.getLastColumn() < head.length) ensureHeaders_(CFG.TABS.USERS);   // tabs / staff columns added after the sheet was made
  withLock_(function() {
    if (id) {
      var hit = rows.filter(function(u) { return str_(u.user_id) === id; })[0];
      if (!hit) throw new Error('User nahi mila');
      Object.keys(vals).forEach(function(k) { sh.getRange(hit._row, head.indexOf(k) + 1).setValue(vals[k]); });
    } else {
      id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) + '-' + Math.random().toString(36).slice(2, 6);
      appendRows_(CFG.TABS.USERS, [Object.assign({ user_id: id, created_at: nowStr_() }, vals)]);
    }
  });
  invalidateUsers_();
  audit_(user, 'users.save', id, { name: name, role: role, factory: factory, depts: depts.length, active: active, tabs: tabs.join(','), staff: staff });
  return { ok: true, user_id: id };
}


function publicUser_(u) {
  return {
    user_id: str_(u.user_id),
    name: str_(u.name),
    role: str_(u.role),
    factory: str_(u.factory),     // '' = all factories
    depts: csv_(u.depts),         // [] = all depts
    tabs: csv_(u.tabs),           // phone tabs ([] = the role's usual ones)
    staff: str_(u.staff)          // incharge: his name as the sheets write it (code first, e.g. SG01698-Sachin Kumar)
  };
}

function isTrue_(v) {
  if (v === true) return true;
  var s = str_(v).toUpperCase();
  return s === 'TRUE' || s === 'YES' || s === '1' || s === 'Y';
}

function isManager_(user) { return user.role === 'Manager' || user.role === 'Admin'; }

// Data Collector / Supervisor can only write to their own factory/depts
// Phone (user, 2026-10-12): any line of the user's factory may be filled; who sees a filled line is decided by the
// recorder named on its attendance (Mobile.js lineVisible_). The web keeps the user's line list.
var PHONE_REQ_ = false;
function canWrite_(user, factory, dept) {
  if (isManager_(user)) return true;
  if (user.factory && user.factory !== str_(factory)) return false;
  // a supervisor tied to an incharge (Main -> Users): only that incharge's lines (+ lines ticked for him), phone and web
  var sl = supLines_(user); if (sl) return sl.indexOf(str_(dept)) >= 0;
  if (PHONE_REQ_) return true;
  if (user.depts.length && user.depts.indexOf(str_(dept)) < 0) return false;
  return true;
}
// a Supervisor whose incharge is set: the incharge's lines (main stitching sheet / attendance, inchargeMap_) + his own
// ticked lines; null = not tied to an incharge (the usual rules)
function supLines_(user) {
  // a Supervisor with his incharge set, or a Stitching Incharge himself: the incharge's lines — every line's data of
  // those lines is theirs to see, whoever entered it (user, 11 Dec 2026)
  if (!user || (str_(user.role) !== 'Supervisor' && str_(user.role) !== 'Stitching Incharge')) return null;
  var code = staffCode_(user.staff); if (!code) return null;
  var m = {}; try { m = inchargeMap_(); } catch (e) {}
  var own = Array.isArray(user.depts) ? user.depts : csv_(user.depts);
  return Object.keys((m[code] || {}).depts || {}).concat(own);
}

// ---------- masters ----------

function getMasters_(req, user) {
  var rows = mastersRows_().filter(function(r) { return isTrue_(r.active); });
  var m = {};
  rows.forEach(function(r) {
    var t = str_(r.type);
    if (t === 'DEPT' && CFG.ACTIVE_CATS.indexOf(str_(r.extra)) < 0) return;
    if (!m[t]) m[t] = [];
    m[t].push({ key: str_(r.key), value: str_(r.value), factory: str_(r.factory), extra: str_(r.extra) });
  });
  return {
    ok: true,
    factories: CFG.FACTORIES,
    shifts: CFG.SHIFTS,
    slots: CFG.SLOTS,
    floors: CFG.FLOORS,
    categories: CFG.DEPT_CATEGORIES.map(function(c) { return { key: c.key, label: c.label }; }),
    hourlyTypes: CFG.HOURLY_TYPES,
    mpEvents: CFG.MP_EVENTS,
    appStart: CFG.APP_START_DATE,
    masters: m
  };
}

