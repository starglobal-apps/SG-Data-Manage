// Tests the Cloudflare Worker (cloudflare/src/index.js) with a fake D1 (node:sqlite) and a fake Apps Script.
// Run from the repo root: node test/worker.test.mjs   (expects '0 FAIL')
import { DatabaseSync } from 'node:sqlite';
import worker from '../cloudflare/src/index.js';

const RESULTS = [];
const check = (name, ok, info) => RESULTS.push((ok ? 'PASS ' : 'FAIL ') + name + (!ok && info !== undefined ? ' -> ' + JSON.stringify(info) : ''));

// ---------- fake D1 ----------
function makeD1() {
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    q, args,
    bind: (...a) => stmt(q, a),
    first: async () => sql.prepare(q).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => { const r = sql.prepare(q).run(...args); return { meta: { changes: Number(r.changes) } }; },
  });
  return {
    sql,
    prepare: (q) => stmt(q),
    batch: async (list) => {
      sql.exec('BEGIN');
      try {
        const out = list.map((s) => /^\s*select/i.test(s.q) ? { results: sql.prepare(s.q).all(...s.args) } : { meta: { changes: Number(sql.prepare(s.q).run(...s.args).changes) } });
        sql.exec('COMMIT');
        return out;
      } catch (e) { sql.exec('ROLLBACK'); throw e; }
    },
  };
}

// ---------- fake Apps Script ----------
const GAS = { n: 0, calls: [], delay: 0, mode: 'ok', big: false, warmImported: false, data: 1 };
const PUSH = { calls: [], status: 201 };
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://push.test/')) { PUSH.calls.push({ url: String(url), headers: init.headers, body: new Uint8Array(init.body) }); return new Response('', { status: PUSH.status }); }
  const body = JSON.parse(init.body);
  GAS.calls.push(body);
  if (GAS.delay) await new Promise((r) => setTimeout(r, GAS.delay));
  if (GAS.mode === 'html') return new Response('<!DOCTYPE html><html>busy</html>', { status: 200 });
  if (body.action === 'm.all') {
    GAS.n++;
    if (body.token === 'bad') return new Response(JSON.stringify({ ok: false, error: 'AUTH', message: 'Session ended' }));
    if (GAS.mode === 'partfail') return new Response(JSON.stringify({ ok: true, date: body.date, att: { ok: false, message: 'x' }, out: { ok: true }, pms: { ok: true }, rev: null }));
    const pad = GAS.big ? 'x'.repeat(1200000) : '';
    return new Response(JSON.stringify({ ok: true, date: body.date, factory: body.factory, user: body.token, data: GAS.data, build: GAS.n, extra: body.fresh, att: { ok: true, items: [] }, out: { ok: true }, pms: { ok: true }, rev: null, pad }));
  }
  if (body.action === 'push.test') return new Response(JSON.stringify(body.token === 'bad' ? { ok: false, error: 'AUTH' } : { ok: true, user_id: body.token === 'tokA' ? 'u1' : 'u2' }));
  if (body.action === 'push.status') return new Response(JSON.stringify(body.token === 'tokAdmin' ? { ok: true, users: [{ id: 'u1', name: 'Jeetu' }, { id: 'u2', name: 'Shrikant' }] } : { ok: false, error: 'PERM', message: 'Admin only' }));
  if (body.action === 'push.sub' || body.action === 'push.unsub') return new Response(JSON.stringify(body.token === 'bad' ? { ok: false, error: 'AUTH' } : { ok: true, user_id: body.token === 'tokA' ? 'u1' : 'u2' }));
  if (body.action === 'x.save') return new Response(JSON.stringify({ ok: true, saved: 1, notify: GAS.notify }));
  if (body.action === 'm.warm') return new Response(JSON.stringify({ ok: true, ms: 5, imported: GAS.warmImported }));
  if (body.action === 'att.save') { GAS.data++; return new Response(JSON.stringify({ ok: true, saved: 1 })); }
  return new Response(JSON.stringify({ ok: true, action: body.action }));
};

const env = { DB: makeD1(), APPS_SCRIPT_URL: 'https://fake.script/exec', CACHE_MAX_AGE_SEC: '300' };
let pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const settle = async () => { while (pending.length) { const p = pending; pending = []; await Promise.all(p); } };
async function post(body, method = 'POST') {
  const r = await worker.fetch(new Request('https://w.test/', { method, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }), env, ctx);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: r.status, cache: r.headers.get('X-Cache'), age: r.headers.get('X-Cache-Age'), cors: r.headers.get('Access-Control-Allow-Origin'), expose: r.headers.get('Access-Control-Expose-Headers'), json, text };
}
const all = (token, extra) => post({ action: 'm.all', token, date: '2026-10-12', factory: '666', lang: 'en', ...(extra || {}) });
const ver = () => env.DB.sql.prepare("SELECT v FROM meta WHERE k='ver'").get().v;

// 1. CORS + health
{
  const r = await worker.fetch(new Request('https://w.test/', { method: 'OPTIONS' }), env, ctx);
  check('OPTIONS -> 204 + CORS', r.status === 204 && r.headers.get('Access-Control-Allow-Origin') === '*');
  const g = await post(null, 'GET');
  check('GET / -> health', g.json && g.json.ok && g.json.service === 'sg-data-manage-api' && g.cors === '*');
}

// 2. MISS then HIT, per token
{
  const a = await all('tokA'); await settle();
  check('first m.all -> MISS from Apps Script', a.cache === 'MISS' && a.json.ok && a.json.user === 'tokA' && GAS.n === 1, a.cache);
  check('client field "fresh" / extras never reach Apps Script', GAS.calls[GAS.calls.length - 1].fresh === undefined && GAS.calls[GAS.calls.length - 1].lang === 'en');
  const b = await all('tokA'); await settle();
  check('second m.all -> HIT, same text, no Apps Script call', b.cache === 'HIT' && b.text === a.text && GAS.n === 1, b.cache);
  check('X-Cache exposed to the browser (CORS)', /X-Cache/.test(b.expose));
  const c = await all('tokB'); await settle();
  check('other token -> own copy (MISS)', c.cache === 'MISS' && c.json.user === 'tokB' && GAS.n === 2);
  const d = await post({ action: 'm.all', token: 'tokA', date: '2026-10-11', factory: '666', lang: 'en' }); await settle();
  check('other date -> own copy (MISS)', d.cache === 'MISS' && d.json.date === '2026-10-11');
  await all('tokA'); await settle();   // tokA's last view = 12 Oct again
  const raw = JSON.stringify(env.DB.sql.prepare('SELECT * FROM last_view').all()) + JSON.stringify(env.DB.sql.prepare('SELECT k FROM payload_cache').all());
  check('no raw token stored in D1', !/tokA|tokB/.test(raw));
}

// 3. a save: version bumped before the reply, saver refreshed, others STALE then refreshed
{
  const v0 = ver(), n0 = GAS.n;
  const s = await post({ action: 'att.save', token: 'tokA', rid: 'r1', date: '2026-10-12' });
  check('save goes straight to Apps Script (BYPASS)', s.cache === 'BYPASS' && s.json.saved === 1);
  check('version bumped before the reply', ver() === v0 + 1);
  await settle();
  check('saver copy refreshed right away (one m.all build)', GAS.n === n0 + 1, GAS.n - n0);
  const a = await all('tokA'); await settle();
  check('saver then gets HIT with the new data', a.cache === 'HIT' && a.json.data === GAS.data, [a.cache, a.json.data, GAS.data]);
  const b = await all('tokB');
  check('other user after a save: never the old copy (new data at once)', b.cache !== 'STALE' && b.json.data === GAS.data, [b.cache, b.json.data]);
  await settle();
  const b2 = await all('tokB'); await settle();
  check('other user: next ask HIT with new data', b2.cache === 'HIT' && b2.json.data === GAS.data, [b2.cache, b2.json.data]);
}

// 3b. phone saves, then at once asks m.all with fresh (PD.dirty) while the saver refresh is still running
{
  GAS.delay = 800;
  const s = await post({ action: 'att.save', token: 'tokA', rid: 'r9' });   // slow Apps Script; saver refresh starts in background
  const n0 = GAS.n;
  const f = await all('tokA', { fresh: true });
  await settle(); GAS.delay = 0;
  check('right after a save, fresh m.all never returns the old data', s.json.saved === 1 && f.json.data === GAS.data && f.cache !== 'STALE', [f.cache, f.json.data, GAS.data]);
  check('...and no second build for the saver (waited for the running one)', GAS.n - n0 === 1, GAS.n - n0);
}

// 4. fresh:true
{
  const n0 = GAS.n;
  const a = await all('tokA', { fresh: true }); await settle();
  check('fresh + current copy -> HIT, no Apps Script call', a.cache === 'HIT' && GAS.n === n0);
  await post({ action: 'm.setFloor', token: 'tokB', dept: 'x' });   // tokB saves: tokA copy is now out of date
  await settle();
  GAS.delay = 1500;
  const n1 = GAS.n;
  const [s1, f] = await Promise.all([all('tokA'), (async () => { await new Promise((r) => setTimeout(r, 200)); return all('tokA', { fresh: true }); })()]);
  await settle(); GAS.delay = 0;
  check('someone saved: the next ask waits for new data instead of the old copy', s1.cache !== 'STALE' && s1.json.data === GAS.data, [s1.cache, s1.json.data]);
  check('a second ask at the same time waits for that same build', f.json.data === GAS.data && GAS.n - n1 === 1, [f.cache, GAS.n - n1]);
}

// 5. what is never cached
{
  GAS.mode = 'partfail';
  const a = await all('tokC'); await settle();
  const b = await all('tokC'); await settle();
  check('a payload with a failed part is not cached', a.cache === 'MISS' && b.cache === 'MISS');
  GAS.mode = 'ok';
  const c = await all('bad'); await settle();
  const d = await all('bad'); await settle();
  check('login-expired answer passed through, not cached', c.json.error === 'AUTH' && d.cache === 'MISS');
  GAS.mode = 'html';
  const e = await post({ action: 'att.save', token: 'tokA', rid: 'r2' });
  check('Google HTML page -> JSON ok:false BUSY with X-Cache ERROR', e.cache === 'ERROR' && e.json && e.json.ok === false && e.json.error === 'BUSY');
  const e2 = await all('tokZ');
  check('m.all with Google busy and no copy -> ERROR', e2.cache === 'ERROR' && e2.json.ok === false);
  GAS.mode = 'ok';
  const bad = await post('not json');
  check('non-JSON body -> BAD_JSON', bad.json && bad.json.error === 'BAD_JSON');
}

// 6. reads do not bump, m.warm only when it imported
{
  const v0 = ver();
  await post({ action: 'm.out', token: 'tokA' }); await post({ action: 'login', pin: '1234' }); await settle();
  check('read calls do not bump the version', ver() === v0);
  GAS.warmImported = false; await post({ action: 'm.warm', token: 'tokA' }); await settle();
  check('m.warm without import: no bump', ver() === v0);
  GAS.warmImported = true; await post({ action: 'm.warm', token: 'tokA' }); await settle();
  check('m.warm that imported: bump', ver() === v0 + 1);
  const v1 = ver();
  await post({ action: 'm.reviewDecide', token: 'tokA', id: 'x', decision: 'approve' }); await settle();
  check('unknown / write action bumps', ver() === v1 + 1);
}


// 8. phone notifications (Web Push)
{
  const sc = globalThis.crypto.subtle, te = new TextEncoder();
  const b64u = (b) => Buffer.from(b).toString('base64url'), unb = (t) => new Uint8Array(Buffer.from(t, 'base64url'));
  const hm = async (k, d) => new Uint8Array(await sc.sign('HMAC', await sc.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), d));
  const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
  // a phone: its key pair + auth secret
  const ua = await sc.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPub = new Uint8Array(await sc.exportKey('raw', ua.publicKey)), auth = crypto.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: 'https://push.test/phone1', keys: { p256dh: b64u(uaPub), auth: b64u(auth) } };
  async function decrypt(body) {   // what the phone does (RFC 8291)
    const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
    const asKey = await sc.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const ecdh = new Uint8Array(await sc.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
    const ikm = await hm(await hm(auth, ecdh), cat(te.encode('WebPush: info\0'), uaPub, asPub, new Uint8Array([1])));
    const prk = await hm(salt, ikm);
    const cek = (await hm(prk, cat(te.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
    const nonce = (await hm(prk, cat(te.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
    const pt = new Uint8Array(await sc.decrypt({ name: 'AES-GCM', iv: nonce }, await sc.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
    return JSON.parse(new TextDecoder().decode(pt.slice(0, pt.length - 1)));
  }
  const k1 = await post({ action: 'push.key' }), k2 = await post({ action: 'push.key' });
  check('push.key: public key made once and kept', k1.json.ok && unb(k1.json.key).length === 65 && k1.json.key === k2.json.key);
  const v0 = ver();
  const ps = await post({ action: 'push.sub', token: 'tokA', sub });
  const row = env.DB.sql.prepare('SELECT user_id FROM push_subs WHERE endpoint = ?').get(sub.endpoint);
  check('push.sub: stored for the user Apps Script confirmed, no data version bump', ps.json.ok && row && row.user_id === 'u1' && ver() === v0, row);
  await post({ action: 'push.sub', token: 'bad', sub: { endpoint: 'https://push.test/evil', keys: sub.keys } });
  check('push.sub with a bad login: not stored', !env.DB.sql.prepare('SELECT 1 FROM push_subs WHERE endpoint = ?').get('https://push.test/evil'));
  GAS.notify = [{ to: ['u1'], title: 'Output for approval · Line 1-SL030', body: '650 pcs · by Jeetu', tag: 'out|2026-10-12|L1|Final', url: '#mrev' }, { to: ['nobody'], title: 'x', body: 'y' }];
  PUSH.calls = [];
  const sv = await post({ action: 'x.save', token: 'tokB' }); await settle();
  check('save reply passed through unchanged', sv.json.saved === 1 && sv.cache === 'BYPASS');
  check('one push to the one phone of u1 (none for users without a phone)', PUSH.calls.length === 1 && PUSH.calls[0].url === sub.endpoint, PUSH.calls.length);
  const pc = PUSH.calls[0], h = pc.headers;
  const msg = await decrypt(pc.body);
  check('push payload decrypts on the phone: title, body, url, tag', msg.title === GAS.notify[0].title && msg.body === GAS.notify[0].body && msg.url === '#mrev' && msg.tag === GAS.notify[0].tag, msg);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h.Authorization);
  const claims = m && JSON.parse(Buffer.from(m[2], 'base64url').toString());
  const vk = m && await sc.importKey('raw', unb(m[4]), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const sigOk = m && await sc.verify({ name: 'ECDSA', hash: 'SHA-256' }, vk, unb(m[3]), te.encode(m[1] + '.' + m[2]));
  check('VAPID: signed JWT for the push service origin, key = push.key', !!sigOk && claims.aud === 'https://push.test' && claims.exp > Date.now() / 1000 && m[4] === k1.json.key, claims);
  check('push headers: aes128gcm, TTL, urgency, topic', h['Content-Encoding'] === 'aes128gcm' && h.TTL === '86400' && h.Urgency === 'high' && /^[A-Za-z0-9_-]{1,32}$/.test(h.Topic));
  PUSH.status = 410; PUSH.calls = [];
  await post({ action: 'x.save', token: 'tokB' }); await settle(); PUSH.status = 201;
  check('phone address gone (410) -> removed', PUSH.calls.length === 1 && !env.DB.sql.prepare('SELECT 1 FROM push_subs WHERE endpoint = ?').get(sub.endpoint));
  await post({ action: 'push.sub', token: 'tokA', sub }); await post({ action: 'push.unsub', token: 'tokA', endpoint: sub.endpoint });
  check('push.unsub (logout) removes the phone', !env.DB.sql.prepare('SELECT 1 FROM push_subs WHERE endpoint = ?').get(sub.endpoint));
  PUSH.calls = []; GAS.notify = undefined;
  await post({ action: 'x.save', token: 'tokB' }); await settle();
  check('a save without notify sends nothing', PUSH.calls.length === 0);
}


// 9. app build in the cache key: a new build never gets a copy made for an older one
{
  const a = await post({ action: 'm.all', token: 'tokBld', date: '2026-10-12', factory: '666', lang: 'en', b: 'v80' }); await settle();
  const b = await post({ action: 'm.all', token: 'tokBld', date: '2026-10-12', factory: '666', lang: 'en', b: 'v80' }); await settle();
  const c = await post({ action: 'm.all', token: 'tokBld', date: '2026-10-12', factory: '666', lang: 'en', b: 'v81' }); await settle();
  check('same build -> HIT, new build -> MISS (fresh from Apps Script)', a.cache === 'MISS' && b.cache === 'HIT' && c.cache === 'MISS', [a.cache, b.cache, c.cache]);
  check('the build reaches Apps Script', GAS.calls.filter(x => x.action === 'm.all' && x.token === 'tokBld').map(x => x.b).join() === 'v80,v81');
}


// 10. phone registration confirmed, test notification, admin status + log
{
  const te2 = new TextEncoder();
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey)).toString('base64url');
  const sub2 = { endpoint: 'https://push.test/phone2', keys: { p256dh: pub, auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url') } };
  const ok = await post({ action: 'push.sub', token: 'tokA', sub: sub2 });
  const bad = await post({ action: 'push.sub', token: 'bad', sub: sub2 });
  check('push.sub reply says stored (and not stored for a bad login)', ok.json.stored === true && bad.json.stored === false, [ok.json, bad.json]);
  PUSH.calls = [];
  const t1 = await post({ action: 'push.test', token: 'tokA' });
  check('push.test: sent to my phone, push service answer in the reply', t1.json.ok && PUSH.calls.length === 1 && t1.json.results.length === 1 && t1.json.results[0].status === 201, t1.json);
  const t2 = await post({ action: 'push.test', token: 'tokB' });
  check('push.test without a registered phone: says so', t2.json.results.length === 1 && t2.json.results[0].status === 0 && /no phone/.test(t2.json.results[0].info), t2.json);
  const st = await post({ action: 'push.status', token: 'tokAdmin' });
  const notAdmin = await post({ action: 'push.status', token: 'tokA' });
  check('push.status (admin): phones per user + recent log with "no phone"', st.json.ok && st.json.users.length === 2 && st.json.phones.some(p => p.user_id === 'u1' && p.n >= 1) && st.json.log.some(l => l.user_id === 'u2' && l.status === 0), st.json);
  check('push.status for a non-admin: refused, no data', notAdmin.json.ok === false && !notAdmin.json.phones, notAdmin.json);
  const vb = ver(); await post({ action: 'push.status', token: 'tokAdmin' }); await post({ action: 'push.test', token: 'tokA' }); await settle();
  check('push.status / push.test do not bump the data version', ver() === vb);
}

// 7. big payload in parts, age limit, cron cleanup
{
  GAS.big = true;
  const a = await all('tokBig'); await settle();
  const parts = env.DB.sql.prepare('SELECT COUNT(*) c FROM payload_cache WHERE n > 1').get().c;
  const b = await all('tokBig'); await settle();
  check('1.2 MB payload stored in 3 parts and read back whole', parts === 3 && b.cache === 'HIT' && b.text === a.text, parts);
  GAS.big = false;
  env.DB.sql.prepare('UPDATE payload_cache SET at = at - 400000').run();
  const c = await all('tokBig'); await settle();
  check('copy older than CACHE_MAX_AGE_SEC -> STALE', c.cache === 'STALE' && Number(c.age) >= 400);
  env.DB.sql.prepare('UPDATE payload_cache SET at = at - 8*24*3600*1000').run();
  env.DB.sql.prepare('UPDATE last_view SET at = at - 8*24*3600*1000').run();
  await worker.scheduled({}, env, ctx);
  check('daily cron removes copies older than a week', env.DB.sql.prepare('SELECT COUNT(*) c FROM payload_cache').get().c === 0 && env.DB.sql.prepare('SELECT COUNT(*) c FROM last_view').get().c === 0);
}

// 9. serving m.all from the Durable Object copy (flag serve_do), saves still Apps Script
{
  const DO = { calls: [], fail: false };
  env.APP = { idFromName: () => 'id', get: () => ({ fetch: async (u, init) => {
    DO.calls.push({ path: new URL(u).pathname, body: init && init.body });
    if (new URL(u).pathname === '/internal/api') return DO.fail || (DO.failOnce && !(DO.failOnce = false)) ? new Response('boom', { status: 500 }) : new Response(JSON.stringify({ ok: true, from: 'do', action: JSON.parse(init.body).action, att: { ok: true }, out: { ok: true }, pms: { ok: true }, rev: null }));
    return new Response('{"ok":true}');
  } }) };
  const off = await all('tokA'); await settle();
  check('flag off: m.all not from the Durable Object', off.cache !== 'DO' && !DO.calls.some((c) => c.path === '/internal/api'), off.cache);
  env.DB.sql.prepare("INSERT INTO meta (k, v) VALUES ('serve_do', 1) ON CONFLICT(k) DO UPDATE SET v = 1").run();
  const n0 = GAS.n;
  const on = await all('tokA'); await settle();
  check('flag on: m.all answered by the Durable Object, no Apps Script call', on.cache === 'DO' && on.json.from === 'do' && GAS.n === n0 && JSON.parse(DO.calls.filter((c) => c.path === '/internal/api').pop().body).token === 'tokA', [on.cache, GAS.n - n0]);
  DO.fail = true;
  const fb = await all('tokA'); await settle();
  check('Durable Object fails: the old way (Apps Script / D1 copy) answers', fb.json && fb.json.ok && fb.cache !== 'DO', fb.cache);
  DO.fail = false;
  const before = DO.calls.length, gn = GAS.n;
  const sv = await post({ action: 'att.save', token: 'tokA', rid: 'r77' });
  const saved = DO.calls.slice(before).filter((c) => c.path === '/internal/saved');
  check('save: still to Apps Script, the Durable Object told before the reply (no Apps Script m.all rebuild)', sv.json.saved === 1 && saved.length === 1 && JSON.parse(saved[0].body).master === false, saved);
  await settle();
  check('...and no Apps Script m.all for the saver any more', GAS.n === gn, GAS.n - gn);
  GAS.warmImported = true;
  const b2 = DO.calls.length;
  await post({ action: 'm.warm', token: 'tokA' });
  const sw = DO.calls.slice(b2).filter((c) => c.path === '/internal/saved');
  check('m.warm that imported: the Durable Object reads MASTER DATA again too', sw.length === 1 && JSON.parse(sw[0].body).master === true, sw);
  GAS.warmImported = false;
  // the switch: write_do -> every call (saves too) to the Durable Object; it fails -> a save gets BUSY (never Apps Script)
  env.DB.sql.prepare("INSERT INTO meta (k, v) VALUES ('write_do', 1) ON CONFLICT(k) DO UPDATE SET v = 1").run();
  const c0 = DO.calls.length, g0 = GAS.calls.length;
  const m1 = await all('tokA'); const s1 = await post({ action: 'att.save', token: 'tokA', rid: 'w1' }); await settle();
  const doPaths = DO.calls.slice(c0).map((c) => c.path);
  check('write mode: m.all and the save both go to the Durable Object, none to Apps Script', m1.json.from === 'do' && s1.json && s1.json.from === 'do' && doPaths.filter((p) => p === '/internal/api').length === 2 && !doPaths.includes('/internal/saved') && GAS.calls.length === g0, [doPaths, GAS.calls.length - g0]);
  DO.fail = true;
  const g1 = GAS.calls.length;
  const s2 = await post({ action: 'att.save', token: 'tokA', rid: 'w2' });
  const r2 = await post({ action: 'att.get', token: 'tokA' });
  check('write mode, Durable Object down: save and reading -> BUSY, never old numbers from Apps Script', s2.json.ok === false && s2.json.error === 'BUSY' && r2.json.ok === false && r2.json.error === 'BUSY' && GAS.calls.length === g1, [s2.json, r2.json, GAS.calls.slice(g1).map((c) => c.action)]);
  DO.fail = false;
  // one short failure: a read and a save with a request id are tried again (once applied); a save without an id is not
  const c1 = DO.calls.length; DO.failOnce = true;
  const s3 = await post({ action: 'att.save', token: 'tokA', rid: 'w3' });
  DO.failOnce = true; const r3 = await post({ action: 'att.get', token: 'tokA' });
  DO.failOnce = true; const s4 = await post({ action: 'users.save', token: 'tokA' });
  check('one short failure: read / save with an id answered on the second try, a save without an id says BUSY', s3.json.from === 'do' && r3.json.from === 'do' && s4.json.error === 'BUSY' && DO.calls.length - c1 >= 4, [s3.json, r3.json, s4.json]);
  // D1 not answering: the app stays on the Durable Object (before, every call went to Apps Script: old numbers)
  const prep = env.DB.prepare; env.DB.prepare = () => { throw new Error('D1 down'); };
  const g2 = GAS.calls.length, m5 = await post({ action: 'att.get', token: 'tokA' });
  env.DB.prepare = prep;
  check('D1 down: still answered by the Durable Object', m5.json.from === 'do' && GAS.calls.length === g2, [m5.json, GAS.calls.length - g2]);
  env.DB.sql.prepare("UPDATE meta SET v = 0 WHERE k IN ('serve_do', 'write_do')").run();
  delete env.APP;
}

console.log(RESULTS.join('\n'));
const fails = RESULTS.filter((r) => r.startsWith('FAIL')).length;
console.log('\n' + fails + ' FAIL / ' + RESULTS.length);
process.exit(fails ? 1 : 0);
