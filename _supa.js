// Shared helpers for the Vercel serverless functions.
// Talks to Supabase REST and Auth APIs with fetch (no npm packages, Node 18+).
// Files starting with "_" inside /api are not deployed as endpoints.
//
// Environment variables (Vercel -> Settings -> Environment Variables):
//   URL            NEXT_PUBLIC_SUPABASE_URL              or SUPABASE_URL
//   public key     NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY  or SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY
//   secret key     SUPABASE_SECRET_KEY                   or SUPABASE_SERVICE_ROLE_KEY   (server only, never NEXT_PUBLIC_)
//   AI             GEMINI_API_KEY, GEMINI_MODEL (optional, default gemini-2.5-flash)
//   Voice          ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID

const enc = encodeURIComponent;

function pick(...names) {
  for (const n of names) {
    const v = (process.env[n] || '').trim();
    if (v) return v;
  }
  return '';
}

function jwtRole(k) {
  if (!/^eyJ/.test(k)) return '';
  try { return JSON.parse(Buffer.from(k.split('.')[1], 'base64url').toString('utf8')).role || ''; } catch (e) { return ''; }
}

// Legacy service_role keys are JWTs whose payload has "role":"service_role".
function isServiceJwt(k) {
  return jwtRole(k) === 'service_role';
}

function env() {
  const url = pick('NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_URL').replace(/\/+$/, '');
  const anon = pick('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_ANON_KEY');
  const service = pick('SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY');
  const urlOk = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url);
  // A secret key must never be used as the public key (it would be sent to every browser).
  const anonOk = Boolean(anon) && !/^sb_secret_/.test(anon) && !isServiceJwt(anon);
  const ok = Boolean(urlOk && anonOk);
  // The secret key variable must hold a real secret key, not the publishable / anon key again.
  const serviceIsPublic = Boolean(service) && (/^sb_publishable_/.test(service) || service === anon || jwtRole(service) === 'anon');
  return { url, anon, service, ok, adminOk: Boolean(ok && service && !serviceIsPublic), serviceIsPublic, anonIsSecret: Boolean(anon) && !anonOk };
}

function aiEnv() {
  const geminiKey = pick('GEMINI_API_KEY');
  const geminiModel = pick('GEMINI_MODEL') || 'gemini-2.5-flash';
  const elevenKey = pick('ELEVENLABS_API_KEY');
  const elevenVoiceId = pick('ELEVENLABS_VOICE_ID');
  return {
    geminiKey,
    geminiModel,
    elevenKey,
    elevenVoiceId,
    aiOk: Boolean(geminiKey),
    ttsOk: Boolean(elevenKey && elevenVoiceId),
    sttOk: Boolean(elevenKey),
  };
}

// New-format keys (sb_publishable_... / sb_secret_...) are not JWTs: Supabase only accepts them on the
// `apikey` header. Legacy anon / service_role keys are JWTs and also go on `Authorization: Bearer`.
function keyHeaders(key, userToken) {
  const h = { apikey: key, 'Content-Type': 'application/json' };
  if (userToken) h.Authorization = 'Bearer ' + userToken;
  else if (!/^sb_/.test(key)) h.Authorization = 'Bearer ' + key;
  return h;
}

async function call(method, url, body, headers) {
  const r = await fetch(url, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  return { ok: r.ok, status: r.status, data };
}

// PostgREST with the secret / service role key (bypasses RLS — server only, never sent to the browser).
function rest(method, path, body, prefer) {
  const e = env();
  return call(method, e.url + '/rest/v1' + path, body, { ...keyHeaders(e.service), Prefer: prefer || 'return=representation' });
}

// PostgREST with the public key (RLS applies, like an anonymous visitor). Used for public reads.
function publicRest(method, path) {
  const e = env();
  return call(method, e.url + '/rest/v1' + path, null, keyHeaders(e.anon));
}

// PostgREST as the signed-in user (public key + their access token, RLS applies).
function userRest(method, path, token, body, prefer) {
  const e = env();
  const h = keyHeaders(e.anon, token);
  if (prefer || (method !== 'GET' && method !== 'HEAD')) h.Prefer = prefer || 'return=representation';
  return call(method, e.url + '/rest/v1' + path, body == null ? null : body, h);
}

// GoTrue (Auth). With a user's access token: identifies that user (public key is enough).
// Without: the admin API, which needs the secret key.
function auth(method, path, body, token) {
  const e = env();
  return call(method, e.url + '/auth/v1' + path, body, token ? keyHeaders(e.anon, token) : keyHeaders(e.service));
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

async function readBody(req, maxBytes = 256 * 1024) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body, 'utf8') > maxBytes) { const e = new Error('Request payload too large.'); e.status = 413; throw e; }
    try { return JSON.parse(req.body); } catch (e) { return {}; }
  }
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > maxBytes) { const e = new Error('Request payload too large.'); e.status = 413; throw e; }
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { return {}; }
}

// In-memory sliding-window rate limiter per serverless instance.
const RATE_BUCKETS = new Map();
function checkRateLimit(key, limit = 60, windowMs = 60000) {
  const now = Date.now();
  const cutoff = now - windowMs;
  let arr = RATE_BUCKETS.get(key);
  if (!arr) { arr = []; RATE_BUCKETS.set(key, arr); }
  while (arr.length && arr[0] <= cutoff) arr.shift();
  if (arr.length >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
    return { ok: false, retryAfterSec };
  }
  arr.push(now);
  if (RATE_BUCKETS.size > 2000) {
    for (const [k, v] of RATE_BUCKETS) { if (!v.length || v[v.length - 1] <= cutoff) RATE_BUCKETS.delete(k); }
  }
  return { ok: true, retryAfterSec: 0 };
}

function clientIp(req) {
  const fwd = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
  return fwd || (req.socket && req.socket.remoteAddress) || 'unknown';
}

// Verifies Bearer token against Supabase Auth and confirms profiles.role === 'admin' under RLS.
async function verifyAdmin(req) {
  const e = env();
  if (!e.ok) return { ok: false, status: 500, error: 'Server is missing Supabase configuration.' };
  const token = String((req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { ok: false, status: 401, error: 'Not signed in.' };
  const me = await auth('GET', '/user', null, token);
  if (!me.ok || !me.data || !me.data.id) {
    return { ok: false, status: 401, error: 'Your session has expired. Please sign in again.' };
  }
  const own = await userRest('GET', `/profiles?id=eq.${enc(me.data.id)}&select=id,role,name`, token);
  if (!own.ok) return { ok: false, status: 502, error: 'Could not verify your account permissions.' };
  const profile = Array.isArray(own.data) ? own.data[0] : null;
  if (!profile || profile.role !== 'admin') {
    return { ok: false, status: 403, error: 'Only the admin can do this.' };
  }
  return { ok: true, user: { id: me.data.id, email: me.data.email || '', name: profile.name || 'Admin', role: 'admin' }, token };
}

// Pakistan Standard Time (Asia/Karachi, UTC+05:00) date helpers
function pktToday(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(nowMs));
  const y = parts.find(p => p.type === 'year').value;
  const m = parts.find(p => p.type === 'month').value;
  const d = parts.find(p => p.type === 'day').value;
  return `${y}-${m}-${d}`;
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function safeError(e, fallback = 'An unexpected server error occurred.') {
  if (e && e.expected && e.message) return e.message;
  if (e && e.status === 413) return 'Request payload too large.';
  return fallback;
}

module.exports = {
  env, aiEnv, rest, publicRest, userRest, auth, errMsg, send, readBody, keyHeaders,
  verifyAdmin, checkRateLimit, clientIp, pktToday, isValidDate, addDays, safeError,
};
