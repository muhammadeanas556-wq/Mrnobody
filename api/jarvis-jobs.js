// Checkpointed background job continuation & status endpoint for long-running JARVIS tasks.
// Prevents HTTP 504 timeouts on multi-step onboarding or large multi-query reports.
const { userRest, send, readBody, verifyAdmin, checkRateLimit, clientIp, pktToday, safeError } = require('./_supa');
const { runJarvisStep, saveJobCheckpoint } = require('./_jarvis_runner');

function buildSystemInstruction(ctx) {
  const today = pktToday();
  const activeClientLine = ctx.activeClientId
    ? `Currently open client profile: "${ctx.activeClientName || ctx.activeClientId}" (client_id: "${ctx.activeClientId}"${ctx.activePlatform ? `, active platform: "${ctx.activePlatform}"` : ''}). Use this client when the user says "this client" or "this profile".`
    : 'Current CRM view: Main Dashboard. If the user says "this client" without naming one, ask which client they mean.';
  return [
    'You are JARVIS, the personal AI CRM operator for Mr Nobody Media CRM.',
    'Address the user respectfully as "Sir". ALWAYS respond in clear English.',
    `Today in Pakistan Standard Time (Asia/Karachi) is ${today}.`,
    activeClientLine,
    'Complete ALL requested CRM operations (including client onboarding, platform accounts, encrypted credentials, reports, and tasks) and verify every write before confirming.',
  ].join('\n');
}

module.exports = async (req, res) => {
  try {
    const rl = checkRateLimit('jjob:' + clientIp(req), 60, 60000);
    if (!rl.ok) return send(res, 429, { error: 'Too many job requests.' }, { 'Retry-After': String(rl.retryAfterSec) });

    const authRes = await verifyAdmin(req);
    if (!authRes.ok) return send(res, authRes.status, { error: authRes.error });

    if (req.method === 'GET') {
      const url = new URL(req.url, 'http://localhost');
      const jobId = url.searchParams.get('jobId');
      const idemKey = url.searchParams.get('idempotencyKey');
      if (!jobId && !idemKey) return send(res, 400, { error: 'jobId or idempotencyKey is required.' });
      const query = jobId
        ? `/jarvis_jobs?id=eq.${encodeURIComponent(jobId)}&select=id,status,stage,result_json,error_text,updated_at`
        : `/jarvis_jobs?idempotency_key=eq.${encodeURIComponent(idemKey)}&select=id,status,stage,result_json,error_text,updated_at&order=created_at.desc&limit=1`;
      const r = await userRest('GET', query, authRes.token);
      const job = r.ok && Array.isArray(r.data) ? r.data[0] : null;
      if (!job) return send(res, 404, { error: 'Job not found.' });
      return send(res, 200, { jobId: job.id, status: job.status, stage: job.stage, result: job.result_json || null, error: job.error_text || null });
    }

    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, POST' });

    const body = await readBody(req, 128 * 1024);
    const jobId = String(body.jobId || '').trim();
    if (!jobId) return send(res, 400, { error: 'jobId is required.' });

    const r = await userRest('GET', `/jarvis_jobs?id=eq.${encodeURIComponent(jobId)}&select=*`, authRes.token);
    const job = r.ok && Array.isArray(r.data) ? r.data[0] : null;
    if (!job) return send(res, 404, { error: 'Job not found.' });

    if (job.status === 'COMPLETED' && job.result_json) {
      return send(res, 200, { jobId: job.id, status: 'COMPLETED', stage: 'Completed', result: job.result_json });
    }
    if (job.status === 'FAILED') {
      return send(res, 200, { jobId: job.id, status: 'FAILED', stage: job.stage, error: job.error_text || 'Job failed.' });
    }

    const uiCtx = job.context_json || {};
    const ctx = {
      user: authRes.user,
      token: authRes.token,
      activeClientId: uiCtx.activeClientId || '',
      activeClientName: uiCtx.activeClientName || '',
      activePlatform: uiCtx.activePlatform || '',
      route: uiCtx.route || '',
    };

    const state = job.state_json || {};
    try {
      const stepRes = await runJarvisStep(state, ctx, buildSystemInstruction(ctx), 22000);
      if (stepRes.done) {
        await saveJobCheckpoint(authRes.token, authRes.user.id, job.id, {
          status: 'COMPLETED',
          stage: 'Preparing the final response',
          state_json: state,
          result_json: stepRes.response,
        });
        return send(res, 200, { jobId: job.id, status: 'COMPLETED', stage: 'Completed', result: stepRes.response });
      }
      await saveJobCheckpoint(authRes.token, authRes.user.id, job.id, {
        status: 'RUNNING',
        stage: stepRes.state.stage || 'Processing information',
        state_json: stepRes.state,
      });
      return send(res, 202, { jobId: job.id, status: 'RUNNING', stage: stepRes.state.stage || 'Processing information' });
    } catch (e) {
      await saveJobCheckpoint(authRes.token, authRes.user.id, job.id, {
        status: 'FAILED',
        stage: state.stage || 'Failed',
        state_json: state,
        error_text: e && e.message ? e.message : 'Background task failed.',
      });
      return send(res, 200, { jobId: job.id, status: 'FAILED', stage: state.stage, error: e && e.message ? e.message : 'Background task failed.' });
    }
  } catch (e) {
    console.error('[api/jarvis-jobs]', e && e.message);
    if (!res.writableEnded) send(res, 500, { error: safeError(e, 'Background job error.') });
  }
};
