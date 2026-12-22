// The whole server (Durable Object + gas code + outbox) for many days of mixed work, against a "Google" that behaves
// badly: people type / delete rows in the same sheets, Google is busy, an answer is lost after Google did the work, the
// server restarts in the middle. At the end every line's attendance and every approved output must be in the main sheets
// exactly once, no blank rows between, nobody else's rows touched. Run: node test/worker-stress.test.mjs  ('0 FAIL')
import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { SOURCE_SHEETS } from '../cloudflare/src/do-core.js';
import { nodeSql } from '../cloudflare/src/gas/store.js';
import { AppDO } from '../cloudflare/src/app-do.js';

const life = new AsyncLocalStorage(); let alive = 0;   // a restarted server's old work is dead: its calls never come back
const RESULTS = [];
const check = (name, ok, info) => RESULTS.push((ok ? 'PASS ' : 'FAIL ') + name + (!ok && info !== undefined ? ' -> ' + JSON.stringify(info).slice(0, 900) : ''));
const RUNS = Number(process.env.RUNS || 6), STEPS = Number(process.env.STEPS || 90), SEED = Number(process.env.SEED || 1);
let rnd; const seeded = (s) => () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)], int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const realSetTimeout = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...a) => realSetTimeout(f, Math.min(ms || 0, 1), ...a);   // waits (Google busy) are not waited for here

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ist = (k) => new Date(Date.now() + 5.5 * 3600000 - k * 86400000);
const dShow = (k) => { const x = ist(k); return x.getUTCDate() + '-' + MON[x.getUTCMonth()] + '-' + x.getUTCFullYear(); };
const dIso = (k) => ist(k).toISOString().slice(0, 10);
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', kp.privateKey)).toString('base64');
const ids = {}; Object.keys(SOURCE_SHEETS).forEach((k, i) => { ids[k] = 'src' + i + 'xxxxxxxxxxxxxxxxxxxx'; });
const env = { GOOGLE_SA_KEY: JSON.stringify({ type: 'service_account', client_email: 'robot@x.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\n' + der + '\n-----END PRIVATE KEY-----\n', token_uri: 'https://oauth2.googleapis.com/token' }), SOURCE_IDS: JSON.stringify(ids) };
const APPID = 'appSheetIdxxxxxxxxxxxxxxxxx';

// ---------- "Google": grids with a real size; a formula column shows 0 on every empty row down to the end (OT att, J) ----------
const colN = (l) => { let n = 0; for (const ch of l) n = n * 26 + ch.charCodeAt(0) - 64; return n; };
function makeGoogle() {
  let lastSid = 100; const SS = {}, trouble = { on: false, n: { busy: 0, lost: 0 } };
  const add = (id, name, rows, o) => { SS[id] = SS[id] || {}; SS[id][name] = Object.assign({ rows: rows.map((r) => r.slice()), max: rows.length + 40, cols: 40, sid: ++lastSid }, o || {}); return SS[id][name]; };
  const cell = (sh, r, c) => { const v = (sh.rows[r - 1] || [])[c - 1]; if (sh.formula && sh.formula.col === c && r > 1 && r <= sh.max) return sh.formula.f(sh.rows[r - 1] || []); return v === undefined || v === null ? '' : v; };
  const read = (id, range) => {
    const m = range.match(/^'((?:[^']|'')*)'!([A-Z]+)(\d*):([A-Z]+)(\d*)$/); if (!m) throw new Error('range ' + range);
    const sh = SS[id][m[1].replace(/''/g, "'")]; if (!sh) throw new Error('no sheet ' + m[1]);
    const c1 = colN(m[2]), c2 = Math.min(sh.cols, colN(m[4])), r1 = +m[3] || 1, r2 = Math.min(sh.max, +m[5] || sh.max), out = [];
    for (let r = r1; r <= r2; r++) { const row = []; for (let c = c1; c <= c2; c++) row.push(cell(sh, r, c)); while (row.length && row[row.length - 1] === '') row.pop(); out.push(row); }
    while (out.length && !out[out.length - 1].length) out.pop();
    return out;
  };
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200 });
  async function fetchImpl(url, init) {
    await null; if (life.getStore() !== undefined && life.getStore() !== alive) return new Promise(() => {});
    const u = new URL(url); if (u.hostname === 'oauth2.googleapis.com') return J({ access_token: 'tok', expires_in: 3600 });
    const m = u.pathname.match(/^\/v4\/spreadsheets\/([^/:]+)(.*)$/), id = m[1], rest = decodeURIComponent(m[2]), write = init && init.method !== 'GET' && init.method;
    if (!SS[id]) return J({ error: { message: 'no permission' } }, 403);
    if (trouble.on && rnd() < 0.05) { trouble.n.busy++; return J({ error: { message: 'Quota exceeded' } }, 429); }
    let res;
    if (rest === ':batchUpdate') {
      const reqs = JSON.parse(init.body).requests;
      reqs.forEach((q) => {
        const d = q.deleteDimension || q.appendDimension, sid = q.deleteDimension ? d.range.sheetId : d.sheetId, sh = Object.values(SS[id]).find((s) => s.sid === sid);
        if (!sh) throw new Error('no sheet id ' + sid);
        if (q.appendDimension) { sh.max += d.length; return; }
        const n = d.range.endIndex - d.range.startIndex; if (d.range.endIndex > sh.max) throw new Error('delete past the end');
        sh.rows.splice(d.range.startIndex, n); sh.max -= n;
      });
      res = J({});
    } else if (rest.startsWith('/values:batchGet')) res = J({ valueRanges: u.searchParams.getAll('ranges').map((r) => ({ values: read(id, r) })) });
    else if (rest.startsWith('/values/') && write === 'PUT') {
      const range = rest.slice(8), mm = range.match(/^'((?:[^']|'')*)'!([A-Z]+)(\d+)/), sh = SS[id][mm[1].replace(/''/g, "'")], vals = JSON.parse(init.body).values, r0 = +mm[3], c0 = colN(mm[2]);
      if (r0 + vals.length - 1 > sh.max) return J({ error: { message: "Range (" + range + ") exceeds grid limits. Max rows: " + sh.max } }, 400);
      vals.forEach((row, i) => { const t = sh.rows[r0 - 1 + i] = sh.rows[r0 - 1 + i] || []; row.forEach((v, j) => { if (v === null) return; if (sh.formula && sh.formula.col === c0 + j) throw new Error('formula column overwritten in ' + mm[1]); t[c0 - 1 + j] = v; }); });
      res = J({});
    } else if (rest.startsWith('/values/')) res = J({ values: read(id, rest.slice(8)) });
    else if (!rest) return J({ properties: { title: id, locale: 'en_IN', timeZone: 'Asia/Kolkata' }, sheets: Object.keys(SS[id]).map((n, i) => ({ properties: { title: n, sheetId: SS[id][n].sid, index: i, gridProperties: { rowCount: SS[id][n].max, columnCount: SS[id][n].cols } } })) });
    else throw new Error('unknown call ' + rest);
    // Google did the work, the answer never came
    if (trouble.on && write && rnd() < 0.06) { trouble.n.lost++; throw new Error('Network connection lost'); }
    return res;
  }
  return { SS, add, trouble, fetchImpl };
}

const LINES = ['FAC666-Line 1-SL001', 'FAC666-Line 2-SL002', 'FAC666-Line 3-SL003', 'FAC666-Line 4-SL004'], ROLES = ['Operator', 'Helper', 'Thread cutter', 'Feeder', 'End Line Checker'];
const LAST = { oneTime: '' };
async function oneRun(no) {
  rnd = seeded(SEED * 1000 + no);
  const g = makeGoogle(); globalThis.fetch = g.fetchImpl;
  Object.keys(SOURCE_SHEETS).forEach((k) => SOURCE_SHEETS[k].forEach((n) => g.add(ids[k], n, [['h1', 'h2', 'h3']])));
  // main sheets with older data; HR's own rows marked in the remark (HR<n>)
  let hrNo = 0; const attHead = ['', '', 'Date', 'location', 'department', 'designation', 'working hour', 'manpower', 'Blank', 'Incharge', 'Supervisor', 'SRN', 'Remark', 'Status'];
  const hrRow = (k, dept, role) => ['', '', dShow(k), '666', dept, role || pick(ROLES), 8, int(1, 9), '', 'HR', 'HR', 'SRN0620A', 'HR' + (++hrNo), 'Approved'];
  const K = g.add(ids.ATT, ' karigar att_666', [attHead].concat(Array.from({ length: 350 }, (_, i) => hrRow(9 - Math.floor(i / 40), 'FAC666-Cutting', 'Helper'))));
  const hrOt = (k, dept) => ['', '', dShow(k), '666', dept, 'OT', pick(ROLES), 2, int(1, 9), '', 'HR', 'HR', 'SRN0620A', 'HR' + (++hrNo), 'Approved'];
  const OT = g.add(ids.ATT, 'OT att', [['', '', 'Date', 'Location', 'Line', 'OT', 'Degination', 'OT hours', 'Manpower', 'total', 'Incharge', 'Supervisor', 'SRN', 'Remark', 'Status']].concat(Array.from({ length: 330 }, (_, i) => hrOt(9 - Math.floor(i / 40), 'FAC666-Cutting'))), { max: 331 + int(5, 500), formula: { col: 10, f: (r) => (Number(r[7]) || 0) * (Number(r[8]) || 0) } });
  const D = g.add(ids.ATT, 'Data', [['Date', 'LINE NO', 'Code', 'SRN', 'FLOOR', 'OT', 'Actual Manpower', 'hours', 'OUTPUT', 'MASTER', 'SUPERVISOR', 'Remark', 'Plan', 'variance', 'Reason']].concat(Array.from({ length: 30 }, (_, i) => [dShow(9 - Math.floor(i / 5)), 'x', LINES[i % 4], 'SRN0620A', 'First', 'Final', 20, 8, 100 + i, '', 'HR', 'HR' + (++hrNo)])), { max: 60, formula: { col: 14, f: (r) => (r[8] === undefined || r[8] === '' ? '' : (Number(r[8]) || 0) - (Number(r[12]) || 0)) } });
  g.add(ids.LOADING, 'loading_chalaan', Array.from({ length: 9 }, () => ['h']).concat(LINES.map((l, i) => ['01/12/2026 10:00:00', '1-Dec-2026', String(7001 + i), 'FAC666', 'SRN0620A -5 Below - TOTE(73500pcs)', 'SRN0620A', 'Line ' + (i + 1), 90000, '', 'Star-Line', l, l.slice(-5)])));
  g.add(APPID, 'USERS', [['user_id', 'name', 'pin', 'role', 'factory', 'depts', 'active', 'created_at'], ['admin', 'Admin', '1111', 'Admin', '', '', 'TRUE', ''], ['rec1', 'Ravi', '2222', 'Data Collector', '666', LINES.join(','), 'TRUE', '']]);
  const SET = [['type', 'key', 'value', 'factory', 'extra', 'active']]; LINES.forEach((d) => SET.push(['DEPT', d, d, '666', 'STITCH', 'TRUE']));
  g.add(APPID, 'SETTINGS', SET); g.add(APPID, 'ATTENDANCE', [['table']]); g.add(APPID, 'OUTPUT', [['table']]); g.add(APPID, 'MASTER DATA', [['FAC666-Final Attendance'], []]); g.add(APPID, 'APP SUMMARY', [['x']]);

  const sql = nodeSql(DatabaseSync), txn = (fn) => { sql.db.exec('BEGIN'); try { fn(); if (LAST.failCommit) { LAST.failCommit = false; throw new Error('SQLITE_FULL'); } sql.db.exec('COMMIT'); } catch (e) { sql.db.exec('ROLLBACK'); throw e; } };
  let dobj, waits = [];
  const start = () => {   // a new life of the server: only what is stored is left
    alive++; life.enterWith(alive);
    dobj = new AppDO({ storage: { sql, transactionSync: txn, setAlarm: async () => {}, deleteAlarm: async () => {} }, waitUntil: (p) => waits.push(p.catch(() => {})) }, env);
    const rt0 = dobj.core.runtime; dobj.core.runtime(); void rt0;
  };
  const gas = () => { const G = dobj.core.runtime().GAS; G.set('nowHm_', () => '23:30'); G.set('OUT_FROM_', '2000-01-01'); return G; };
  start();
  dobj.core.setApp(APPID);
  for (const k of Object.keys(SOURCE_SHEETS).concat(['APP'])) await dobj.core.copy(k);
  await dobj.fetch(new Request('https://do/admin/mode?m=write')); dobj.core.store.kvPut('cfg:autosync', 'on');
  const tok = { admin: gas().get('makeToken_')('admin'), rec1: gas().get('makeToken_')('rec1') };
  const once = async (who, action, p) => {
    gas();
    const r = await dobj.fetch(new Request('https://do/internal/api', { method: 'POST', body: JSON.stringify(Object.assign({}, p, { action, token: tok[who], lang: 'en' })) }));
    try { return JSON.parse(await r.text()); } catch (e) { return { ok: false, error: 'BUSY' }; }
  };
  let rid = 0; const refused = [];
  // like the phone: a save has a request id and goes again until the server answered (also when the answer got lost)
  const save = async (who, action, p) => {
    const q = Object.assign({}, p, { rid: no + '-' + (++rid) }); let r;
    for (let i = 0; i < 8; i++) {
      if (rnd() < 0.03) LAST.failCommit = true;
      r = await once(who, action, q); LAST.failCommit = false;
      if (r.ok === false && r.error === undefined) continue;   // 500: { ok:false, error text } has error; kept for safety
      if (r.ok || !/^(BUSY|SERVER)$|SQLITE/.test(String(r.error))) { if (r.ok && rnd() < 0.1) r = await once(who, action, q); break; }
    }
    if (!r.ok) refused.push([action, r.error, r.message]);
    return r;
  };
  const want = {};          // date|dept|shift -> { role: count } the last attendance saved (null: cancelled)
  const outs = {};          // date|dept|shift -> qty approved
  const hrGone = {};        // HR rows that HR deleted
  const attSheet = (shift) => (shift === 'Final' ? K : OT);
  const settle = async () => { while (waits.length) { const w = waits; waits = []; await Promise.all(w); } };
  g.trouble.on = true;
  for (let s = 0; s < STEPS; s++) {
    const x = rnd(), dept = pick(LINES), day = pick([0, 0, 0, 1, 2]), date = dIso(day), shift = pick(['Final', 'Final', 'Final', 'OT', 'Night']), key = date + '|' + dept + '|' + shift;
    if (x < 0.34) {
      const roles = ROLES.slice(0, int(1, 5)).map((r) => ({ role: r, hours: shift === 'Final' ? 8 : 2, count: int(1, 25) })), cancel = want[key] && !outs[key] && rnd() < 0.12;
      const r = await save('rec1', 'att.save', { phone: true, date, factory: '666', dept, shift, srn: 'SRN0620A', floor: 'Ground', supervisor: 'SG02-Sup', incharge: 'SG01-Inch', rows: cancel ? [] : roles });
      if (r.ok) want[key] = cancel ? null : roles.reduce((o, y) => { o[y.role] = y.count; return o; }, {});
    } else if (x < 0.44 && want[date + '|' + dept + '|Final']) {
      await save('rec1', 'm.attUpd', { date, factory: '666', dept, role: 'Operator', halfDay: 1, hours: 4, absent: int(0, 1) }); const k = date + '|' + dept + '|Final'; want[k] = 'changed';
    } else if (x < 0.56 && want[key]) {
      if (!outs[key]) { const q = int(50, 400); const r = await save('rec1', 'm.outSave', { date, factory: '666', dept, shift, slot: shift === 'Final' ? '17-18' : '21-22', srn: 'SRN0620A', qty: q, other: 0, floor: 'FAC666-Stitching Ground', allowOver: true, reason: 'x' }); if (r.ok) outs[key] = { q, sent: false }; }
    } else if (x < 0.64) {
      const rows = gas().get('readTab_')('DAY_SUMMARY').filter((r) => r.type === 'STITCH' && r.status === 'Submitted');
      if (rows.length) { const y = pick(rows); await once('admin', 'm.reviewDecide', { ids: [y.id], decision: 'approve', remark: 'ok', override: true, reasons: {} }); }
    } else if (x < 0.80) {   // HR types rows at the bottom, straight in Google (not in the split second between reading and writing)
      await settle();
      const kind = rnd(), sh = kind < 0.45 ? K : kind < 0.8 ? OT : D, f = sh === K ? () => hrRow(0, 'FAC666-Cutting', 'Helper') : sh === OT ? () => hrOt(0, 'FAC666-Cutting') : () => [dShow(0), 'x', 'FAC666-Line 9-SL009', 'SRN0999A', 'First', 'Final', 20, 8, int(1, 99), '', 'HR', 'HR' + (++hrNo)];
      let e = sh.rows.length; while (e > 0 && !(sh.rows[e - 1] || []).some((v) => v !== '' && v !== undefined && v !== null)) e--;
      for (let i = int(1, 6); i > 0; i--) { if (e + 1 > sh.max) sh.max++; sh.rows[e++] = f(); }
    } else if (x < 0.86) {   // HR deletes one of its rows (rows below move up)
      await settle();
      const sh = rnd() < 0.5 ? K : OT, c = [], rc = sh === K ? 12 : 13; sh.rows.forEach((r, i) => { if (r && /^HR\d+$/.test(r[rc] || '')) c.push(i); });
      if (c.length) { const i = pick(c.slice(-60)); hrGone[sh.rows[i][rc]] = 1; sh.rows.splice(i, 1); sh.max--; }
    } else if (x < 0.90) {   // HR fills the Status of a line's rows
      const r = K.rows.filter((y) => y && y[4] === dept && y[13] === ''); r.forEach((y) => { y[13] = 'Approved'; });
    } else if (x < 0.95) { await dobj.alarm(); } else { waits = []; start(); }   // the server restarts, also while it is sending
    if (rnd() < 0.5) await settle();
  }
  g.trouble.on = false; await settle(); await dobj.core.store.run("UPDATE outbox SET done_at = 0 WHERE state = 'retry'");
  for (let i = 0; i < 12; i++) { const o = dobj.core.store.outCount(); if (!o.new && !o.retry) break; await dobj.flushSoon(); dobj.core.store.run("UPDATE outbox SET done_at = 0 WHERE state = 'retry'"); }
  // ---------- what must be true now ----------
  const bad = [], left = dobj.core.store.outCount(); if (left.new || left.retry || left.conflict || left.failed) bad.push(['not sent', left, dobj.core.store.all("SELECT state, err, substr(op,1,200) AS op FROM outbox WHERE state NOT IN ('done','skipped') LIMIT 3")]);
  gas();
  const eff = (date, dept, shift) => { const G = gas(), a = G.get('readTab_')('ATT_DAILY').filter((r) => r.date === date && r.factory === '666'), ev = shift === 'Final' ? G.get('readTab_')('MANPOWER_EVENTS').filter((r) => r.date === date) : []; const o = {}; G.get('effectiveAttendanceDetail_')(date, '666', dept, shift, a, ev).forEach((r) => { if (r.count > 0) o[r.role + '|' + Number(r.hours)] = (o[r.role + '|' + Number(r.hours)] || 0) + Number(r.count); }); return o; };
  const dayIso = (v) => gas().get('dateKey_')(v);
  Object.keys(want).forEach((k) => {
    const [date, dept, shift] = k.split('|'), ot = shift !== 'Final', sh = attSheet(shift), got = {}; let n = 0;
    sh.rows.forEach((r) => { if (!r || r[4] !== dept || dayIso(r[2]) !== date || (ot && (/night/i.test(r[5]) !== (shift === 'Night')))) return; n++; const kk = (ot ? r[6] : r[5]) + '|' + Number(ot ? r[7] : r[6]); got[kk] = (got[kk] || 0) + Number(ot ? r[8] : r[7]); });
    const e = eff(date, dept, shift), S = (o) => JSON.stringify(Object.keys(o).sort().map((y) => [y, o[y]]));
    if (S(e) !== S(got)) bad.push(['attendance', k, 'app', e, 'sheet', got]);
    if (want[k] && want[k] !== 'changed' && Object.keys(want[k]).some((r) => (e[r + '|' + (ot ? 2 : 8)] || 0) !== want[k][r]) && !ot === false) bad.push(['saved', k, want[k], e]);
    if (want[k] === null && n) bad.push(['cancelled but there', k, n]);
  });
  const seen = {}; [K, OT, D].forEach((sh, i) => sh.rows.forEach((r) => { const t = (r || [])[i === 0 ? 12 : i === 1 ? 13 : 11]; if (/^HR\d+$/.test(t || '')) seen[t] = (seen[t] || 0) + 1; }));
  for (let i = 1; i <= hrNo; i++) if ((seen['HR' + i] || 0) !== (hrGone['HR' + i] ? 0 : 1)) bad.push(['HR row', i, seen['HR' + i] || 0, !!hrGone['HR' + i]]);
  [K, OT, D].forEach((sh, i) => { let e = sh.rows.length; const full = (r) => r && r.some((v) => v !== '' && v !== undefined && v !== null); while (e > 0 && !full(sh.rows[e - 1])) e--; let gaps = 0; for (let r = 0; r < e; r++) if (!full(sh.rows[r])) gaps++; if (gaps) bad.push(['blank rows', ['karigar', 'OT', 'Data'][i], gaps]); });
  let nOut = 0;
  gas().get('readTab_')('DAY_SUMMARY').filter((r) => r.type === 'STITCH' && r.status === 'Sent').forEach((r) => { nOut++; const p = JSON.parse(r.payload), m = D.rows.filter((y) => y && y[2] === r.dept && dayIso(y[0]) === r.date && y[3] === r.srn && !/^HR/.test(y[11] || '') && (y[5] === 'Final') === ((r.shift || 'Final') === 'Final')); if (m.length < 1 || m.reduce((t, y) => t + Number(y[8]), 0) !== Number(p.output)) bad.push(['output', r.date, r.dept, r.shift, p.output, m.map((y) => y[8])]); });
  // the server's own check of itself says the same
  await dobj.core.copy('ATT'); const h = await dobj.fetch(new Request('https://do/admin/health?days=4')).then((r) => r.json());
  if (!h.att || h.att.some((x) => x[3] !== 'ok') || h.out.some((x) => /MISSING/.test(x[4]))) bad.push(['health', h.error || h.att.filter((x) => x[3] !== 'ok').slice(0, 3), (h.out || []).filter((x) => /MISSING/.test(x[4])).slice(0, 3)]);
  return { bad, saves: rid, outs: nOut, lines: Object.keys(want).length, trouble: g.trouble.n, refused };
}
const tot = { saves: 0, outs: 0, busy: 0, lost: 0, lines: 0 }, fails = [], ref = {};
for (let i = 1; i <= RUNS; i++) {
  let r; try { r = await oneRun(i); } catch (e) { fails.push([i, String(e.stack || e).slice(0, 700)]); continue; }
  tot.saves += r.saves; tot.outs += r.outs; tot.lines += r.lines; tot.busy += r.trouble.busy; tot.lost += r.trouble.lost;
  r.refused.forEach((x) => { const k = x.join(' '); ref[k] = (ref[k] || 0) + 1; });
  if (r.bad.length) fails.push([i, r.bad.slice(0, 4)]);
}
check(RUNS + ' runs of mixed work (' + JSON.stringify(tot) + '): every attendance and approved output once in the main sheets, no gaps, HR rows untouched', !fails.length && tot.saves > 0 && tot.outs > 0, fails.slice(0, 3));
if (process.env.SHOW) console.log('refused', ref, 'failed runs', fails.length);
console.log(RESULTS.join('\n'));
console.log('\n' + RESULTS.filter((r) => r.startsWith('FAIL')).length + ' FAIL / ' + RESULTS.length);
