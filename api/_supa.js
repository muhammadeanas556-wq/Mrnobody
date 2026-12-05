// Shared helpers for the Vercel serverless functions.
// Talks to Supabase REST and Auth APIs with fetch (no npm packages, Node 18+).
// Files starting with "_" inside /api are not deployed as endpoints.

function env() {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const service = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anon = (process.env.SUPABASE_ANON_KEY || '').trim();
  return { url, service, anon, ok: Boolean(url && service && anon) };
}

async function call(method, url, body, headers) {
  const r = await fetch(url, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  return { ok: r.ok, status: r.status, data };
}

// PostgREST with the service role key (bypasses RLS — server only, never sent to the browser).
function rest(method, path, body, prefer) {
  const e = env();
  return call(method, e.url + '/rest/v1' + path, body, {
    apikey: e.service,
    Authorization: 'Bearer ' + e.service,
    'Content-Type': 'application/json',
    Prefer: prefer || 'return=representation',
  });
}

// GoTrue (Auth). Pass a user's access token to act as / identify that user; otherwise uses the service key (admin API).
function auth(method, path, body, token) {
  const e = env();
  return call(method, e.url + '/auth/v1' + path, body, {
    apikey: e.service,
    Authorization: 'Bearer ' + (token || e.service),
    'Content-Type': 'application/json',
  });
}

function errMsg(r) {
  const d = r && r.data;
  return (d && (d.msg || d.message || d.error_description || d.error)) || 'Request failed (' + (r && r.status) + ')';
}

function send(res, code, obj, headers) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const k in headers || {}) res.setHeader(k, headers[k]);
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { return {}; }
}

module.exports = { env, rest, auth, errMsg, send, readBody };
