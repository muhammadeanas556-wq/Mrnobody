// Authenticated admin-only endpoint returning persistent JARVIS task & notification history
// from public.ai_action_logs so closing/reopening chat or refreshing never loses task status.
const { userRest, send, verifyAdmin, checkRateLimit, clientIp, safeError } = require('./_supa');

module.exports = async (req, res) => {
  try {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'GET' });
    const rl = checkRateLimit('jtasks:' + clientIp(req), 60, 60000);
    if (!rl.ok) return send(res, 429, { error: 'Too many requests.' }, { 'Retry-After': String(rl.retryAfterSec) });

    const authRes = await verifyAdmin(req);
    if (!authRes.ok) return send(res, authRes.status, { error: authRes.error });

    const r = await userRest(
      'GET',
      '/ai_action_logs?select=id,action,client_id,status,input_json,output_json,error_text,created_at&order=created_at.desc&limit=25',
      authRes.token
    );
    if (!r.ok) {
      return send(res, 200, { tasks: [], note: 'Run migration 005 to enable persistent server task logs.' });
    }
    const rows = Array.isArray(r.data) ? r.data : [];
    const tasks = rows.map(x => ({
      taskId: x.id,
      action: x.action,
      clientId: x.client_id || null,
      status: x.status === 'ok' ? 'COMPLETED' : x.status === 'error' ? 'FAILED' : x.status === 'blocked' ? 'CANCELLED' : 'RUNNING',
      error: x.error_text || null,
      completedAt: x.created_at,
    }));
    send(res, 200, { tasks });
  } catch (e) {
    console.error('[api/jarvis-tasks]', e && e.message);
    if (!res.writableEnded) send(res, 500, { error: safeError(e, 'Could not load task history.') });
  }
};
