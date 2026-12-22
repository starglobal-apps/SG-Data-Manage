// app-do.js — the Durable Object that will hold the app's data and run the gas code (one instance, name 'main').
// SQLite-backed (Workers Free). For now only admin routes (copy from Google, status); the phone still uses Apps Script.
// A plain class (state, env) so node tests can import the Worker without Cloudflare-only modules.
import { createCore, PRE_SYNC, exportDue } from './do-core.js';
import { createQa, claudeReader, QA_ACTIONS } from './qa.js';

const SYNC_MIN = 2;     // Google -> here (user 21 Dec 2026: the phone shows new numbers every minute)
const IMPORT_MIN = 10;  // MASTER DATA built again from the main sheets (PMS, reports)
const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export class AppDO {
  constructor(state, env) {
    this.state = state; this.env = env;
    this.core = createCore({ sql: state.storage.sql, txn: (fn) => state.storage.transactionSync(fn), env });
    // quality entry from photos (qa.js): its own tables; the AI reads in the background
    this.qa = createQa({ sql: state.storage.sql, runtime: () => this.core.runtime(), read: (env && env.QA_READER) || claudeReader(env || {}) });
    this.busy = null;    // the refresh from Google running now (a reply waits for it: never half-new data)
    this.again = null;   // another refresh asked for while one runs (after-save: with MASTER DATA or not)
  }
  // one refresh at a time; asked again while running -> one more right after
  refresh(kind) {
    if (this.busy) { this.again = this.again === 'all' || kind === 'all' ? 'all' : (this.again === 'master' || kind === 'master' ? 'master' : 'save'); return this.busy; }
    // after-save refreshes at most every 10 s (saves close together are read in one go; Google read quota)
    const run = async (k) => {
      const gap = 10000 - (Date.now() - (this.lastRun || 0));
      if (k !== 'all' && gap > 0) await new Promise((r) => setTimeout(r, gap));
      this.lastRun = Date.now();
      if (k === 'all') await this.core.refreshAll(); else await this.core.refreshAfterSave(k === 'master');
    };
    this.busy = (async () => {
      let k = kind;
      while (k) { this.again = null; this.busyKind = k; try { await run(k); } catch (e) {} k = this.again; }
    })().finally(() => { this.busy = null; this.busyKind = null; });
    return this.busy;
  }
  // MASTER DATA from the main sheets every IMPORT_MIN (gas importTimed_); what happened is kept for /admin/status
  importTimed() {
    const st = this.core.store, last = +(st.kvGet('import:at') || 0);
    if (Date.now() - last < IMPORT_MIN * 60000) return;
    st.kvPut('import:at', String(Date.now()));
    let res;
    try { res = { at: new Date().toISOString(), log: this.core.runtime().run('importTimed_') }; }
    catch (e) { res = { at: new Date().toISOString(), error: String((e && e.message) || e).slice(0, 300) }; }
    st.kvPut('import:last', JSON.stringify(res));
  }
  // write mode: what the saves changed goes to Google right after the reply; one send at a time, again if asked meanwhile
  flushSoon() {
    if (this.flushing) { this.flushAgain = true; return this.flushing; }
    this.flushing = (async () => {
      do { this.flushAgain = false; try { await this.core.flushAll(); } catch (e) {} } while (this.flushAgain);
    })().finally(() => { this.flushing = null; });
    return this.flushing;
  }
  async alarm() {
    if (this.core.store.kvGet('cfg:autosync') !== 'on') return;
    try {
      if (this.core.isWrite()) await this.flushSoon();   // changes that could not be sent yet (Google busy)
      try { this.core.store.kvPurge(); } catch (e) {}   // cache entries past their time
      await this.refresh('all');
      if (this.core.isWrite()) { this.core.drainChanged(); this.importTimed(); }
    } finally { await this.state.storage.setAlarm(Date.now() + SYNC_MIN * 60000); }
    // quality photos the AI has not read yet (the object slept, or a reading got stuck) — after the sync, not before it
    try { this.qa.purge(); await this.qa.work(); } catch (e) {}
  }
  async fetch(request) {
    const u = new URL(request.url), p = u.pathname.replace(/^\/admin\//, '');
    try {
      if (p === 'status') return json(this.core.status());
      if (p === 'check') return json(await this.core.check());
      // what the app saved against the main sheets (gas health_, reads only): ?days=3; &fresh=1 reads Google first
      if (p === 'health') { if (u.searchParams.get('fresh')) await this.core.copy('ATT'); this.core.drainChanged(); return json(this.core.runtime().run('health_', Number(u.searchParams.get('days') || 3))); }
      if (p === 'app') return json(this.core.setApp(u.searchParams.get('id')));
      if (p === 'copy') return json(await this.core.copy(String(u.searchParams.get('src') || '')));
      if (p === 'refresh') { await this.refresh('all'); return json(this.core.status()); }
      if (p === 'shadow') return json(this.core.shadowReport());
      if (p === 'mode') return json(this.core.setMode(String(u.searchParams.get('m') || '')));
      if (p === 'flush') { await this.flushSoon(); return json(this.core.status()); }
      // the tabs of a source spreadsheet, with the header rows of one of them (to find where data is kept)
      if (p === 'sheets') {
        const ids = JSON.parse(this.env.SOURCE_IDS || '{}'), id = ids[String(u.searchParams.get('src') || '')];
        if (!id) return json({ ok: false, error: 'unknown source' }, 400);
        const g = this.core.sheetsApi(), m = await g.meta(id), one = u.searchParams.get('sheet');
        const head = one ? await g.get(id, "'" + one.replace(/'/g, "''") + "'!A1:AZ4", { render: 'FORMATTED_VALUE' }) : null;
        return json({ ok: true, title: m.title, sheets: m.sheets.map((x) => x.title + ' (' + x.rows + 'x' + x.cols + ')'), head });
      }
      // waiting changes, 50 at a time (?from=<id>: after that id); ?sum=1: how many per sheet and state
      if (p === 'outbox') {
        if (u.searchParams.get('sum')) { const c = {}; this.core.store.all("SELECT state, op FROM outbox WHERE state NOT IN ('done', 'skipped')").forEach((r) => { let s = '?'; try { s = JSON.parse(r.op).sheet; } catch (e) {} const k = s + ' | ' + r.state; c[k] = (c[k] || 0) + 1; }); return json(c); }
        return json(this.core.store.all("SELECT id, at, state, tries, err, substr(op, 1, 160) AS op FROM outbox WHERE state != 'done' AND id > ? ORDER BY id LIMIT 50", Number(u.searchParams.get('from') || 0)));
      }
      // stuck changes of one main sheet that people already typed by hand (19 Dec 2026: OT att 11-18 Dec, the grid was
      // full): marked skipped so they are never sent (no double rows); the sheet is then read again from Google.
      // ?sheet=<name>&before=<ms> — only changes queued before that time
      if (p === 'outbox-skip') {
        const sheet = String(u.searchParams.get('sheet') || ''), before = Number(u.searchParams.get('before') || 0);
        if (!sheet || !before) return json({ ok: false, error: 'sheet and before needed' }, 400);
        const rows = this.core.store.all("SELECT id, op FROM outbox WHERE state IN ('new', 'retry', 'failed', 'conflict') AND at < ?", before)
          .filter((r) => { try { return JSON.parse(r.op).sheet === sheet; } catch (e) { return false; } });
        rows.forEach((r) => this.core.store.run("UPDATE outbox SET state = 'skipped', err = ? WHERE id = ?", 'skipped by admin: already typed in the sheet by hand', r.id));
        return json({ ok: true, skipped: rows.length, first: rows.length ? rows[0].id : null, last: rows.length ? rows[rows.length - 1].id : null });
      }
      if (p === 'retry') { this.core.store.run("UPDATE outbox SET state = 'retry' WHERE state IN ('failed', 'conflict')"); await this.flushSoon(); return json(this.core.status()); }
      if (p === 'export') return json({ ok: true, done: await this.core.exportApp() });   // app sheets -> app spreadsheet now
      if (p === 'exportmode') { this.core.store.kvPut('cfg:export', u.searchParams.get('on') === '1' ? 'on' : 'off'); return json({ ok: true, export: this.core.store.kvGet('cfg:export') }); }
      if (p === 'compare') return json(await this.core.compareAll(u.searchParams.get('date') || '', u.searchParams.get('b') || ''));
      if (p === 'try') return json(this.core.tryAll(u.searchParams.get('user') || '', u.searchParams.get('factory') || '666', u.searchParams.get('date') || ''));
      if (p === 'prop' && request.method === 'POST') { const b = await request.json(); return json(this.core.setProp(b.name, b.value)); }
      // from the Worker: answer a phone call from the copy (after any refresh that is running)
      if (u.pathname === '/internal/api' && request.method === 'POST') {
        const body = await request.text();
        if (this.core.isWrite()) {
          // the app lives here: a save runs here; the main sheets it may write are read again first, sent to Google after
          const action = (/"action"\s*:\s*"([A-Za-z0-9_.]+)"/.exec(body) || [])[1] || '';
          if (PRE_SYNC[action]) await this.core.preSync(action);
          if (QA_ACTIONS.has(action)) {   // quality photos: handled here (images + the AI), the rules in gas/Quality.js
            let req = null; try { req = JSON.parse(body); } catch (e) {}
            const out = req ? await this.qa.handle(req) : { ok: false, error: 'BAD_JSON', message: 'Bad request' };
            if (out && out.kick) { delete out.kick; this.qa.work(); }   // reads in the background; the phone asks again
            const ob2 = this.core.store.outCount();
            if (ob2.new || ob2.retry) this.state.waitUntil ? this.state.waitUntil(this.flushSoon()) : this.flushSoon();
            return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
          }
          const text = this.core.runtime().handle(body);
          const ob = this.core.store.outCount();
          if (ob.new || ob.retry || exportDue(this.core.store)) this.state.waitUntil ? this.state.waitUntil(this.flushSoon()) : this.flushSoon();
          return new Response(text, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
        }
        if (this.busy && this.busyKind !== 'all') await this.busy;   // after a save: wait for it; the 5-min refresh: no wait
        return new Response(this.core.runtime().handle(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      }
      // from the Worker: a save went to Apps Script -> read the sheets it can change again (in the background)
      if (u.pathname === '/internal/saved' && request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        this.state.waitUntil ? this.state.waitUntil(this.refresh(b.master ? 'master' : 'save')) : this.refresh(b.master ? 'master' : 'save');
        return json({ ok: true });
      }
      // from the Worker itself (not /admin): an m.all request + what Apps Script answered
      if (u.pathname === '/internal/shadow' && request.method === 'POST') { const b = await request.json(); return json(this.core.shadow(b.body, b.reply)); }
      if (p === 'autosync') {   // ?on=1: Google -> Durable Object every SYNC_MIN minutes (alarm); ?on=0 stops it
        const on = u.searchParams.get('on') === '1';
        this.core.store.kvPut('cfg:autosync', on ? 'on' : 'off');
        if (on) await this.state.storage.setAlarm(Date.now() + 5000); else await this.state.storage.deleteAlarm();
        return json({ ok: true, autosync: on });
      }
      return json({ ok: false, error: 'unknown admin route' }, 404);
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e) }, 500);
    }
  }
}
