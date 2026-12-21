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
const KEEP_CACHE = /./;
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
  const cache = {
    get(k) {
      const e = mem.get(k);
      if (e) { if (e.gone) return null; if (e.t && e.t < Date.now()) { mem.delete(k); return null; } return e.v; }
      if (KEEP_CACHE.test(k)) { const v = store.kvGet('c:' + k); if (v !== null) { mem.set(k, { v, t: Date.now() + 60000 }); return v; } }
      return null;
    },
    put(k, v, ttl) { mem.set(k, { v, t: ttl ? Date.now() + ttl * 1000 : 0 }); if (KEEP_CACHE.test(k)) pending.push(() => store.kvPut('c:' + k, v, ttl)); },
    // removed: remembered as gone (the SQLite copy is deleted only when the call ends)
    remove(k) { if (KEEP_CACHE.test(k)) { mem.set(k, { gone: true }); pending.push(() => store.kvDel('c:' + k)); } else mem.delete(k); },
  };
  let pending = [];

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
    const d = [...dirty.values()], e = ext, p = pending;
    dirty.clear(); ext = []; pending = [];
    if (!d.length && !e.length && !p.length) return { sheets: 0, ops: 0 };
    let chunks = 0;
    tx(() => {
      d.forEach((x) => { chunks += store.save(x.ss, x.sh, x.from); });
      p.forEach((f) => f());
      e.forEach((op) => store.outAdd(op));
    });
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

  return { handle, run, commit, trim, store, GG, GAS, memBytes: () => { let t = 0; GG.loadedSheets().forEach((s) => { t += sizes.get(s) || 0; }); return t; } };
}
