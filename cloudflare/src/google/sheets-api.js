// sheets-api.js — Google Sheets REST API with the service account in the Worker secret GOOGLE_SA_KEY (JSON key file).
// The access token (1 h) is kept in memory and refreshed 5 min before it ends. Every call is async (fetch).
//   const g = createSheetsApi(env.GOOGLE_SA_KEY);
//   await g.meta(id)                                   -> { title, locale, timeZone, sheets: [{ title, sheetId, rows, cols }] }
//   await g.get(id, range, { render, dates })          -> rows (array of arrays; trailing blanks trimmed by Google)
//   await g.batchGet(id, ranges, opts)                 -> [rows, ...]
//   await g.update(id, range, values, input)           -> values.update (null cells are left as they are)
//   await g.append(id, range, values, input)           -> values.append (INSERT_ROWS)
//   await g.batchUpdate(id, requests)                  -> spreadsheets.batchUpdate (deleteDimension, appendDimension ...)
const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
const enc = new TextEncoder();
const b64u = (bytes) => { let s = ''; const u = bytes instanceof Uint8Array ? bytes : enc.encode(bytes); for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };

function pemToDer(pem) {
  const b = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function createSheetsApi(keyJson, opts = {}) {
  const doFetch = opts.fetch || ((...a) => fetch(...a));
  let key = null, tok = null, tokUntil = 0;
  function k() {
    if (!key) {
      if (!keyJson) throw new Error('GOOGLE_SA_KEY secret is missing in the Worker settings');
      key = typeof keyJson === 'string' ? JSON.parse(keyJson) : keyJson;
      if (!key.client_email || !key.private_key) throw new Error('GOOGLE_SA_KEY is not a service account JSON key');
    }
    return key;
  }
  async function token() {
    if (tok && Date.now() < tokUntil) return tok;
    const sa = k(), now = Math.floor(Date.now() / 1000);
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64u(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const pk = await crypto.subtle.importKey('pkcs8', pemToDer(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pk, enc.encode(head + '.' + claims)));
    const r = await doFetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + head + '.' + claims + '.' + b64u(sig),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('Google login failed: ' + (j.error_description || j.error || r.status));
    tok = j.access_token; tokUntil = Date.now() + ((j.expires_in || 3600) - 300) * 1000;
    return tok;
  }
  async function call(method, url, body, tries) {
    const t = await token();
    const r = await doFetch(url, { method, headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if ((r.status === 429 || r.status >= 500) && (tries || 0) < 3) {   // quota / Google busy: wait and try again
      await new Promise((res) => setTimeout(res, 1500 * ((tries || 0) + 1)));
      return call(method, url, body, (tries || 0) + 1);
    }
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch (e) {}
    if (!r.ok) throw new Error('Google Sheets ' + r.status + ': ' + ((j && j.error && j.error.message) || text.slice(0, 200)));
    return j || {};
  }
  const q = (o) => Object.keys(o).filter((x) => o[x] !== undefined && o[x] !== null).map((x) => encodeURIComponent(x) + '=' + encodeURIComponent(o[x])).join('&');
  const renderOf = (o) => ({ valueRenderOption: (o && o.render) || 'UNFORMATTED_VALUE', dateTimeRenderOption: (o && o.render) === 'FORMATTED_VALUE' || (o && o.render) === 'FORMULA' ? undefined : ((o && o.dates) || 'FORMATTED_STRING') });

  return {
    email: () => k().client_email,
    token,
    async meta(id) {
      const j = await call('GET', API + id + '?' + q({ fields: 'properties(title,locale,timeZone),sheets(properties(title,sheetId,index,gridProperties(rowCount,columnCount)))' }));
      return { title: j.properties && j.properties.title, locale: j.properties && j.properties.locale, timeZone: j.properties && j.properties.timeZone,
        sheets: (j.sheets || []).map((s) => ({ title: s.properties.title, sheetId: s.properties.sheetId, index: s.properties.index, rows: s.properties.gridProperties.rowCount, cols: s.properties.gridProperties.columnCount })) };
    },
    async get(id, range, o) {
      const j = await call('GET', API + id + '/values/' + encodeURIComponent(range) + '?' + q(Object.assign({ majorDimension: 'ROWS' }, renderOf(o))));
      return j.values || [];
    },
    async batchGet(id, ranges, o) {
      const j = await call('GET', API + id + '/values:batchGet?' + ranges.map((r) => 'ranges=' + encodeURIComponent(r)).join('&') + '&' + q(Object.assign({ majorDimension: 'ROWS' }, renderOf(o))));
      return (j.valueRanges || []).map((v) => v.values || []);
    },
    async update(id, range, values, input) {
      return call('PUT', API + id + '/values/' + encodeURIComponent(range) + '?' + q({ valueInputOption: input || 'RAW' }), { range, majorDimension: 'ROWS', values });
    },
    async append(id, range, values, input) {
      return call('POST', API + id + '/values/' + encodeURIComponent(range) + ':append?' + q({ valueInputOption: input || 'RAW', insertDataOption: 'INSERT_ROWS' }), { range, majorDimension: 'ROWS', values });
    },
    async batchUpdate(id, requests) { return call('POST', API + id + ':batchUpdate', { requests }); },
  };
}

// A1 helpers
export function colLetter(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
export function a1(sheet, r1, c1, r2, c2) { return "'" + String(sheet).replace(/'/g, "''") + "'!" + colLetter(c1) + r1 + ':' + colLetter(c2) + (r2 || ''); }
