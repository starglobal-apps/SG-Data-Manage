// runtime.js — the gas server code (bundle.js) on the Google services of google.js, with every sheet kept in the store
// (store.js). One runtime lives in the Durable Object; requests run one at a time, start to end without waiting, so a
// request is exactly like one Apps Script execution holding the script lock.
//   handle(bodyText) -> reply text           (what doPost answered)
//   run(name, ...args) -> result             (any gas function, e.g. a background job)
// After each call the changed sheets are written to the store (only the changed chunks) and the source-sheet changes are
// queued in the outbox, in one transaction. Sheets not used lately are dropped from memory when it gets full.
import { createGoogle } from './google.js';
import { createGas } from './bundle.js';
import { createStore } from './store.js';

// cache entries kept in SQLite too: all of them. A Durable Object is put to sleep after a minute or two without calls;
// without this the next screen built every total again from the raw sheets (~15 s). (rid: = a save applied only once)
// not the ready-made phone replies (mall: / mpms: — made again in milliseconds from the others): each new data version is
// a new key, so they only filled SQLite (rows written a day are limited on the free plan) and memory
const REPLY_CACHE = /^(mall|mpms\d*):/;
const KEEP_CACHE = { test: (k) => !REPLY_CACHE.test(k) };
const MEM_BUDGET = 40 * 1024 * 1024;       // ~bytes of sheet JSON kept in memory (Durable Object: 128 MB in all)

export function createRuntime({ sql, txn, sourceIds, appId, onCommit }) {
  const store = createStore(sql);
  store.init();
  const tx = txn || ((fn) => fn());
  const dirty = new Map();        // 'ss|name' -> { sh, from }
  let ext = [];                   // source-sheet changes of this call
  const sizes = new Map();        // sheet -> approx bytes when loaded

  // properties: kept in kv as 'prop:<key>'
  const props = {};
  store.kvPrefix('prop:').forEach((r) => { props[r.k.slice(5)] = r.v; });

  // cache: memory, and the KEEP_CACHE keys also in kv
  const mem = new Map();
  const keep = new Map();         // kept cache keys changed by this call: key -> { v, ttl } | null (removed); written once each
  // new data version: replies made for the older one can never be asked for again; and entries past their time go
  function dropReplies() { for (const k of mem.keys()) if (REPLY_CACHE.test(k)) mem.delete(k); }
  function dropExpired() { const now = Date.now(); for (const [k, e] of mem) if (e.gone || (e.t && e.t < now)) mem.delete(k); }
  const cache = {
    get(k) {
      const e = mem.get(k);
      if (e) { if (e.gone) return null; if (e.t && e.t < Date.now()) { mem.delete(k); return null; } return e.v; }
      if (KEEP_CACHE.test(k)) { const v = store.kvGet('c:' + k); if (v !== null) { mem.set(k, { v, t: Date.now() + 60000 }); return v; } }
      return null;
    },
    put(k, v, ttl) { if (k === 'data_ver') dropReplies(); mem.set(k, { v, t: ttl ? Date.now() + ttl * 1000 : 0 }); if (KEEP_CACHE.test(k)) keep.set(k, { v, ttl }); },
    // removed: remembered as gone (the SQLite copy is deleted only when the call ends)
    remove(k) { if (KEEP_CACHE.test(k)) { mem.set(k, { gone: true }); keep.set(k, null); } else mem.delete(k); },
  };
  let pending = [];
  const state = { broken: false };

  const GG = createGoogle({
    tz: 'Asia/Kolkata',
    appId: appId || 'APP',
    props,
    cache,
    names: (ss) => store.names(ss),
    load: (ss, name) => { const got = store.load(ss, name); return got; },
    size: (ss, name) => { const m = store.meta(ss, name); return m ? { maxRows: m.max_rows, maxCols: m.max_cols, id: m.sid } : null; },
    onLoad: (sh) => { sizes.set(sh, estimate(sh._data)); },
    onChange: (ss, sh, from) => {
      const k = ss + '|' + sh.name, cur = dirty.get(k);
      dirty.set(k, { ss, sh, from: cur ? Math.min(cur.from, from) : from });
    },
    onExternal: (op) => { ext.push(op); },
    onDelete: (ss, name) => { pending.push(() => store.drop(ss, name)); },
    onProp: (k, v) => { pending.push(() => (v === null ? store.kvDel('prop:' + k) : store.kvPut('prop:' + k, v))); },
  });
  const hooks = {
    // a source sheet the code has finished with: drop it from memory (it is in the store)
    // one line's attendance rewritten (old rows out, new rows in) is ONE change for Google (sync/outbox.js 'line'): never
    // half sent. The code failing half way: nothing of it is kept here or sent.
    asOne(spec, fn) {
      const from = ext.length, sh = GG.ssById(spec.ssId).getSheetByName(spec.sheet), key = sh ? spec.ssId + '|' + sh.name : '', was = dirty.has(key);
      let r;
      try { r = fn(); } catch (e) {
        ext.length = from;
        if (sh && !was && dirty.has(key)) { dirty.delete(key); GG.unload(sh); sizes.delete(sh); }
        throw e;
      }
      const mine = ext.splice(from), here = (o) => sh && o.ssId === spec.ssId && o.sheet === sh.name;
      mine.filter((o) => !here(o)).forEach((o) => ext.push(o));
      const own = mine.filter(here), v = own.filter((o) => o.kind === 'values');
      if (own.length) ext.push({ kind: 'line', ssId: spec.ssId, sheet: sh.name, match: spec.match, col: v.length ? v[0].col : spec.match.cDate, values: v.reduce((a, o) => a.concat(o.values), []), input: (v[0] && v[0].input) || 'USER_ENTERED' });
      return r;
    },
    release(ssId, name) { const sh = GG.ssById(ssId).getSheetByName(name); if (sh && sh._data && !dirty.has(ssId + '|' + name)) { GG.unload(sh); sizes.delete(sh); } },
  };
  const GAS = createGas({ services: GG.services, SOURCE_IDS: sourceIds || {}, hooks });

  function estimate(rows) {
    let n = 0;
    for (let i = 0; i < rows.length; i += 50) { const r = rows[i]; if (r) n += JSON.stringify(r).length; }
    return n * 50 + 64;
  }

  // writes what the call changed: sheets (changed chunks), properties, kept cache keys, outbox
  function commit() {
    const d = [...dirty.values()], e = ext, p = pending, ks = [...keep];
    dirty.clear(); ext = []; pending = []; keep.clear();
    if (!d.length && !e.length && !p.length && !ks.length) return { sheets: 0, ops: 0 };
    let chunks = 0;
    // not stored: this memory is ahead of the store now — it is thrown away (do-core runtime()), the call fails and the
    // phone sends it again; else the save would look done and be gone after the next restart
    try {
      tx(() => {
        d.forEach((x) => { chunks += store.save(x.ss, x.sh, x.from); });
        p.forEach((f) => f());
        ks.forEach(([k, x]) => { if (x) store.kvPut('c:' + k, x.v, x.ttl); else store.kvDel('c:' + k); });
        e.forEach((op) => store.outAdd(op));
      });
    } catch (err) { state.broken = true; throw err; }
    dropExpired();
    d.forEach((x) => sizes.set(x.sh, estimate(x.sh._data || [])));
    if (onCommit) { try { onCommit(d.map((x) => ({ ss: x.ss, name: x.sh.name, from: x.from })), e.length); } catch (err) {} }
    return { sheets: d.length, chunks, ops: e.length };
  }

  // keep memory under the budget: drop the least recently used clean sheets
  function trim(budget) {
    const loaded = GG.loadedSheets().filter((s) => !dirty.has(s.ss.id + '|' + s.name));
    let total = 0; loaded.forEach((s) => { total += sizes.get(s) || 0; });
    const lim = budget === undefined ? MEM_BUDGET : budget;
    if (total <= lim) return total;
    loaded.sort((a, b) => (a._used || 0) - (b._used || 0));
    for (const s of loaded) { if (total <= lim) break; total -= sizes.get(s) || 0; GG.unload(s); sizes.delete(s); }
    return total;
  }

  function handle(bodyText) {
    let text;
    try {
      const out = GAS.get('doPost')({ postData: { contents: bodyText } });
      text = out && out.getContent ? out.getContent() : JSON.stringify(out);
    } finally { commit(); trim(); }
    return text;
  }
  function run(name, ...args) {
    try { return GAS.get(name)(...args); } finally { commit(); trim(); }
  }

  return { handle, run, commit, trim, store, GG, GAS, state, cacheSize: () => mem.size, memBytes: () => { let t = 0; GG.loadedSheets().forEach((s) => { t += sizes.get(s) || 0; }); return t; } };
}
