// app-do.js — the Durable Object that will hold the app's data and run the gas code (one instance, name 'main').
// SQLite-backed (Workers Free). For now only admin routes (copy from Google, status); the phone still uses Apps Script.
// A plain class (state, env) so node tests can import the Worker without Cloudflare-only modules.
import { createCore } from './do-core.js';

const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export class AppDO {
  constructor(state, env) {
    this.state = state; this.env = env;
    this.core = createCore({ sql: state.storage.sql, txn: (fn) => state.storage.transactionSync(fn), env });
  }
  async fetch(request) {
    const u = new URL(request.url), p = u.pathname.replace(/^\/admin\//, '');
    try {
      if (p === 'status') return json(this.core.status());
      if (p === 'check') return json(await this.core.check());
      if (p === 'app') return json(this.core.setApp(u.searchParams.get('id')));
      if (p === 'copy') return json(await this.core.copy(String(u.searchParams.get('src') || '')));
      return json({ ok: false, error: 'unknown admin route' }, 404);
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e) }, 500);
    }
  }
}
