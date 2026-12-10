// app-do.js — the Durable Object that will hold the app's data and run the gas code (one instance, name 'main').
// SQLite-backed (Workers Free). For now only admin routes (copy from Google, status); the phone still uses Apps Script.
// A plain class (state, env) so node tests can import the Worker without Cloudflare-only modules.
import { createCore } from './do-core.js';

const SYNC_MIN = 5;
const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export class AppDO {
  constructor(state, env) {
    this.state = state; this.env = env;
    this.core = createCore({ sql: state.storage.sql, txn: (fn) => state.storage.transactionSync(fn), env });
  }
  async alarm() {
    if (this.core.store.kvGet('cfg:autosync') !== 'on') return;
    try { await this.core.refreshAll(); } finally { await this.state.storage.setAlarm(Date.now() + SYNC_MIN * 60000); }
  }
  async fetch(request) {
    const u = new URL(request.url), p = u.pathname.replace(/^\/admin\//, '');
    try {
      if (p === 'status') return json(this.core.status());
      if (p === 'check') return json(await this.core.check());
      if (p === 'app') return json(this.core.setApp(u.searchParams.get('id')));
      if (p === 'copy') return json(await this.core.copy(String(u.searchParams.get('src') || '')));
      if (p === 'refresh') return json(await this.core.refreshAll());
      if (p === 'shadow') return json(this.core.shadowReport());
      if (p === 'compare') return json(await this.core.compareAll(u.searchParams.get('date') || '', u.searchParams.get('b') || ''));
      if (p === 'try') return json(this.core.tryAll(u.searchParams.get('user') || '', u.searchParams.get('factory') || '666', u.searchParams.get('date') || ''));
      if (p === 'prop' && request.method === 'POST') { const b = await request.json(); return json(this.core.setProp(b.name, b.value)); }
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
