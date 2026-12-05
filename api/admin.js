// Admin-only actions that need the Supabase secret (service role) key:
// creating / changing / deleting client logins and changing the admin's own login email.
// Every request is checked: valid session + profiles.role = 'admin'.
const { env, rest, auth, errMsg, send, readBody } = require('./_supa');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PLATFORMS = ['facebook', 'instagram', 'tiktok', 'youtube', 'linkedin', 'x', 'other'];
const enc = encodeURIComponent;

function fail(msg) { const e = new Error(msg); e.expected = true; throw e; }

async function getClient(clientId) {
  const r = await rest('GET', `/clients?id=eq.${enc(clientId)}&select=id,name,platforms`);
  if (!r.ok) fail(errMsg(r));
  if (!r.data[0]) fail('Client not found.');
  return r.data[0];
}
async function getAccess(clientId) {
  const r = await rest('GET', `/client_access?client_id=eq.${enc(clientId)}&select=*`);
  if (!r.ok) fail(errMsg(r));
  return r.data[0] || null;
}
function checkPlatforms(list, client) {
  if (!Array.isArray(list) || !list.length) fail('Enable at least one platform.');
  for (const p of list) if (!PLATFORMS.includes(p) || !client.platforms.includes(p)) fail('Invalid platform: ' + p);
}
function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 8) fail('Password must be at least 8 characters.');
}
const BAN_FOREVER = '876000h';

async function createClientLogin(b) {
  const client = await getClient(b.clientId);
  const email = String(b.email || '').trim().toLowerCase();
  if (!EMAIL.test(email)) fail('Enter a valid email address.');
  checkPassword(b.password);
  checkPlatforms(b.platforms, client);
  if (await getAccess(client.id)) fail('This client already has a login. Edit it instead.');
  const active = b.active !== false;

  const u = await auth('POST', '/admin/users', {
    email, password: b.password, email_confirm: true,
    app_metadata: { role: 'client' }, user_metadata: { client_id: client.id },
    ...(active ? {} : { ban_duration: BAN_FOREVER }),
  });
  if (!u.ok) fail(/already/i.test(errMsg(u)) ? 'That email is already registered.' : errMsg(u));
  const userId = u.data.id;

  const p = await rest('POST', '/profiles', { id: userId, role: 'client', name: client.name });
  const a = p.ok ? await rest('POST', '/client_access', {
    client_id: client.id, user_id: userId, username: email, platforms: b.platforms, active, created_at: Date.now(),
  }) : p;
  if (!p.ok || !a.ok) {
    await auth('DELETE', '/admin/users/' + userId); // roll back
    fail(errMsg(a));
  }
  return { access: a.data[0] };
}

async function updateClientLogin(b) {
  const client = await getClient(b.clientId);
  const row = await getAccess(client.id);
  if (!row) fail('This client has no login yet.');
  const email = String(b.email || row.username).trim().toLowerCase();
  if (!EMAIL.test(email)) fail('Enter a valid email address.');
  if (b.password) checkPassword(b.password);
  checkPlatforms(b.platforms, client);
  const active = b.active !== false;

  if (row.user_id) {
    const attrs = { ban_duration: active ? 'none' : BAN_FOREVER };
    if (email !== row.username) { attrs.email = email; attrs.email_confirm = true; }
    if (b.password) attrs.password = b.password;
    const u = await auth('PUT', '/admin/users/' + row.user_id, attrs);
    if (!u.ok) fail(/already/i.test(errMsg(u)) ? 'That email is already registered.' : errMsg(u));
  }
  const a = await rest('PATCH', `/client_access?client_id=eq.${enc(client.id)}`, { username: email, platforms: b.platforms, active });
  if (!a.ok) fail(errMsg(a));
  return { access: a.data[0] };
}

async function deleteClientLogin(b) {
  const row = await getAccess(b.clientId);
  if (!row) return { ok: true };
  if (row.user_id) {
    const u = await auth('DELETE', '/admin/users/' + row.user_id);
    if (!u.ok && u.status !== 404) fail(errMsg(u));
  }
  const d = await rest('DELETE', `/client_access?client_id=eq.${enc(b.clientId)}`);
  if (!d.ok) fail(errMsg(d));
  return { ok: true };
}

async function updateSelf(b, me) {
  const email = String(b.email || '').trim().toLowerCase();
  if (!EMAIL.test(email)) fail('Enter a valid email address.');
  const taken = await rest('GET', `/client_access?username=eq.${enc(email)}&select=client_id`);
  if (taken.ok && taken.data.length) fail('That email is already used by a client login.');
  const u = await auth('PUT', '/admin/users/' + me.id, { email, email_confirm: true });
  if (!u.ok) fail(/already/i.test(errMsg(u)) ? 'That email is already registered.' : errMsg(u));
  return { ok: true, email };
}

const ACTIONS = { createClientLogin, updateClientLogin, deleteClientLogin, updateSelf };

module.exports = async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });
  const e = env();
  if (!e.ok) return send(res, 500, { error: 'Server is missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.' });
  if (!e.adminOk) return send(res, 503, { error: 'Client logins can only be managed after SUPABASE_SECRET_KEY is added in Vercel → Settings → Environment Variables (then redeploy).' });

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return send(res, 401, { error: 'Not signed in.' });
  const me = await auth('GET', '/user', null, token);
  if (!me.ok || !me.data || !me.data.id) return send(res, 401, { error: 'Your session has expired. Please sign in again.' });
  const prof = await rest('GET', `/profiles?id=eq.${enc(me.data.id)}&select=role`);
  if (!prof.ok || !prof.data[0] || prof.data[0].role !== 'admin') return send(res, 403, { error: 'Only the admin can do this.' });

  const body = await readBody(req);
  const fn = ACTIONS[body.action];
  if (!fn) return send(res, 400, { error: 'Unknown action.' });
  try {
    send(res, 200, await fn(body, me.data));
  } catch (e) {
    if (!e.expected) console.error(e);
    send(res, e.expected ? 400 : 500, { error: e.expected ? e.message : 'Server error. Please try again.' });
  }
};
