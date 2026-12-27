// Shared checkpointed Gemini tool-execution runner for JARVIS.
// Used by both /api/ai-chat (initial request) and /api/jarvis-jobs (background continuation).
const crypto = require('crypto');
const { aiEnv, userRest } = require('./_supa');
const { TOOL_DECLARATIONS, executeTool } = require('./_ai_tools');

const MAX_TOOL_ROUNDS = 10;
const PER_ATTEMPT_TIMEOUT_MS = 9500;
const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRIES_PER_MODEL = 1;

let CACHED_ENDPOINT_TYPE = null;
let CACHED_MODEL = null;
const CIRCUIT = new Map();

function circuitIsOpen(model) {
  const c = CIRCUIT.get(model);
  if (!c) return false;
  if (c.openUntil && Date.now() < c.openUntil) return true;
  if (c.openUntil && Date.now() >= c.openUntil) { c.openUntil = 0; c.fails = 1; }
  return false;
}
function recordCircuitFailure(model) {
  const c = CIRCUIT.get(model) || { fails: 0, openUntil: 0 };
  c.fails++;
  if (c.fails >= 2) c.openUntil = Date.now() + 45000;
  CIRCUIT.set(model, c);
}
function recordCircuitSuccess(model) {
  CIRCUIT.set(model, { fails: 0, openUntil: 0 });
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function backoffMs(attempt, retryAfterHeader) {
  const ra = Number(retryAfterHeader);
  if (Number.isFinite(ra) && ra > 0 && ra <= 2) return Math.round(ra * 1000);
  return Math.min(900, 250 * Math.pow(2, attempt) + Math.floor(Math.random() * 150));
}
function redactSecrets(msg, apiKey) {
  let out = String(msg || '');
  if (apiKey) out = out.split(apiKey).join('[REDACTED]');
  return out.replace(/key=[^&\s]+/gi, 'key=[REDACTED]').slice(0, 260);
}
function makeEndpoint(type, model, apiKey) {
  const m = encodeURIComponent(model);
  const k = encodeURIComponent(apiKey);
  return type === 'vertex'
    ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${k}`
    : `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`;
}

async function callGeminiOnce(endpoint, payload, apiKey, timeoutMs) {
  const ac = new AbortController();
  const ms = Math.max(1500, Math.min(PER_ATTEMPT_TIMEOUT_MS, timeoutMs || PER_ATTEMPT_TIMEOUT_MS));
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ac.signal,
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = { raw: text }; }
    if (!r.ok) {
      const rawMsg = (data && data.error && data.error.message) || `HTTP ${r.status}`;
      const err = new Error(redactSecrets(rawMsg, apiKey));
      err.status = r.status;
      err.retryAfter = r.headers && r.headers.get ? r.headers.get('retry-after') : null;
      err.isUpstream = true;
      throw err;
    }
    return data;
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw Object.assign(new Error('AI provider timed out.'), { status: 504, isUpstream: true });
    }
    if (e && e.isUpstream) throw e;
    throw Object.assign(new Error('Network error reaching AI provider: ' + redactSecrets(e && e.message, apiKey)), { status: 502, isUpstream: true });
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiWithReliability(apiKey, primaryModel, fallbackModel, payload, deadlineAt) {
  const candidateModels = [...new Set([CACHED_MODEL, primaryModel, fallbackModel, 'gemini-3.8-flash', 'gemini-3.5-flash-lite'].filter(Boolean))];
  const healthyModels = candidateModels.filter(m => !circuitIsOpen(m));
  const modelsToRun = healthyModels.length ? healthyModels : candidateModels;
  const orderedTypes = CACHED_ENDPOINT_TYPE
    ? [CACHED_ENDPOINT_TYPE, CACHED_ENDPOINT_TYPE === 'vertex' ? 'studio' : 'vertex']
    : (apiKey.startsWith('AQ.') ? ['vertex', 'studio'] : ['studio', 'vertex']);

  let lastErr = null;
  let retriesUsed = 0;

  for (const model of modelsToRun) {
    if (Date.now() >= deadlineAt - 1000) break;
    for (let tIdx = 0; tIdx < orderedTypes.length; tIdx++) {
      const type = orderedTypes[tIdx];
      let attempt = 0;
      while (attempt <= MAX_RETRIES_PER_MODEL) {
        const remaining = deadlineAt - Date.now();
        if (remaining < 1500) break;
        try {
          const data = await callGeminiOnce(makeEndpoint(type, model, apiKey), payload, apiKey, remaining);
          CACHED_ENDPOINT_TYPE = type;
          CACHED_MODEL = model;
          recordCircuitSuccess(model);
          return { data, modelUsed: model, retriesUsed, usedFallback: model !== primaryModel };
        } catch (e) {
          lastErr = e;
          const status = e && e.status ? e.status : 502;
          if (status === 400) throw e;
          if (status === 401 || status === 403 || status === 404) break;
          if (TRANSIENT_STATUSES.has(status)) {
            recordCircuitFailure(model);
            if (status === 504) { tIdx = orderedTypes.length; break; }
            const wait = backoffMs(attempt, e.retryAfter);
            if (attempt < MAX_RETRIES_PER_MODEL && (deadlineAt - Date.now()) > wait + 1500) {
              retriesUsed++;
              await sleep(wait);
              attempt++;
              continue;
            }
            tIdx = orderedTypes.length;
            break;
          }
          throw e;
        }
      }
    }
  }
  throw lastErr || Object.assign(new Error('AI request exceeded server slice deadline.'), { status: 504, isUpstream: true });
}

function stripMarkdownForSpeech(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>|]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function stageForTool(name) {
  if (/create_client|onboard|add_platform|update_platform|create_task|create_daily|update_daily/.test(name)) return 'Executing the requested operation';
  if (/get_|list_|retrieve_|compare_|calculate_/.test(name)) return 'Retrieving CRM records';
  return 'Processing information';
}

// Execute up to `budgetMs` of the Gemini tool loop, returning either { done: true, response }
// or { done: false, state } so a checkpointed background job can resume cleanly.
async function runJarvisStep(state, ctx, systemInstructionText, budgetMs = 20000) {
  const ai = aiEnv();
  if (!ai.aiOk) throw Object.assign(new Error('GEMINI_API_KEY is not configured in Vercel Environment Variables.'), { status: 503, isUpstream: true });

  const t0 = Date.now();
  const deadlineAt = t0 + budgetMs;
  const systemInstruction = { parts: [{ text: systemInstructionText }] };
  const tools = [{ functionDeclarations: TOOL_DECLARATIONS }];

  state.contents = state.contents || [];
  state.executedTools = state.executedTools || [];
  state.uiActions = state.uiActions || [];
  state.savedRecords = state.savedRecords || [];
  state.credentialsCards = state.credentialsCards || [];
  state.planSteps = state.planSteps || [];
  state.round = state.round || 0;
  state.totalRetries = state.totalRetries || 0;
  state.stage = state.stage || 'Understanding the request';

  while (state.round < MAX_TOOL_ROUNDS) {
    // If <4s left in this HTTP slice and at least 1 tool already ran, checkpoint and yield!
    if (state.round > 0 && (deadlineAt - Date.now()) < 4000) {
      return { done: false, state };
    }

    let out;
    try {
      out = await callGeminiWithReliability(ai.geminiKey, ai.geminiModel, ai.geminiFallbackModel, {
        systemInstruction,
        contents: state.contents,
        tools,
        toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1200,
          thinkingConfig: { thinkingLevel: 'LOW' },
        },
      }, deadlineAt);
    } catch (e) {
      // If we already made progress and hit a transient 504/503/429, checkpoint so background job retries safely!
      if ((e.status === 504 || e.status === 503 || e.status === 429) && state.round > 0) {
        return { done: false, state };
      }
      throw e;
    }

    state.modelUsed = out.modelUsed;
    state.totalRetries += out.retriesUsed;
    const resp = out.data;

    const candidate = resp && resp.candidates && resp.candidates[0];
    const parts = (candidate && candidate.content && candidate.content.parts) || [];
    const fnCalls = parts.filter(p => p && p.functionCall);
    const textParts = parts.filter(p => p && typeof p.text === 'string' && p.text.trim()).map(p => p.text.trim());

    if (!fnCalls.length) {
      const finalReply = textParts.join('\n').trim() || 'I completed the requested checks, Sir, but could not format a summary.';
      const failedTools = state.executedTools.filter(t => !t.ok);
      const taskRecord = state.executedTools.length ? {
        taskId: crypto.randomUUID(),
        description: state.executedTools.map(t => t.name).join(' → '),
        status: failedTools.length && !state.mutating ? 'FAILED' : 'COMPLETED',
        recordsAffected: state.savedRecords.length,
        error: failedTools.length ? failedTools.map(t => t.error).join('; ') : null,
        completedAt: new Date().toISOString(),
      } : null;

      const notification = taskRecord && taskRecord.status === 'FAILED'
        ? { title: 'There was a problem processing this task, Sir.', kind: 'bad' }
        : state.mutating
          ? { title: 'Task completed, Sir.', kind: 'ok' }
          : (state.latestReport ? { title: 'Report generated, Sir.', kind: 'ok' } : null);

      return {
        done: true,
        response: {
          reply: finalReply,
          spokenReply: stripMarkdownForSpeech(finalReply),
          toolCalls: state.executedTools,
          uiActions: state.uiActions,
          savedRecords: state.savedRecords,
          credentialsCards: state.credentialsCards,
          report: state.latestReport || null,
          planSteps: state.planSteps,
          activeClient: state.resolvedClient || null,
          mutating: Boolean(state.mutating),
          task: taskRecord,
          notification,
          meta: {
            path: 'gemini',
            model: state.modelUsed || ai.geminiModel,
            durationMs: Date.now() - t0,
            retries: state.totalRetries,
            toolCount: state.executedTools.length,
          },
        },
      };
    }

    state.contents.push({ role: 'model', parts });
    const responseParts = [];

    for (const part of fnCalls) {
      const { name, args } = part.functionCall;
      state.stage = stageForTool(name);
      let toolResult;
      try {
        toolResult = await executeTool(name, args || {}, ctx);
        state.executedTools.push({ name, ok: true });
        if (toolResult && toolResult.client && toolResult.client.id) {
          state.resolvedClient = toolResult.client;
          ctx.activeClientId = toolResult.client.id;
          ctx.activeClientName = toolResult.client.name || ctx.activeClientName;
        }
        if (toolResult && toolResult.saved) {
          state.mutating = true;
          state.savedRecords.push(toolResult);
        }
        if (Array.isArray(toolResult && toolResult.breakdown)) {
          for (const b of toolResult.breakdown) {
            state.planSteps.push({ step: state.planSteps.length + 1, action: b.operation, status: b.status, error: b.error || null });
          }
        }
        if (toolResult && toolResult.ui_action) state.uiActions.push(toolResult.ui_action);
        if (toolResult && toolResult.ui_report) state.latestReport = toolResult;
        // Never send decrypted passwords to Gemini! Strip _credential_payload and attach directly for admin UI.
        if (toolResult && toolResult._credential_payload) {
          state.credentialsCards.push(...toolResult._credential_payload);
          const { _credential_payload, ...safeForAi } = toolResult;
          toolResult = safeForAi;
        }
      } catch (err) {
        const errMessage = err && err.expected ? err.message : 'CRM operation failed.';
        console.error('[jarvis-runner tool error]', name, errMessage);
        state.executedTools.push({ name, ok: false, error: errMessage });
        toolResult = { error: errMessage };
      }
      responseParts.push({ functionResponse: { name, response: { result: toolResult || { ok: true } } } });
    }

    state.contents.push({ role: 'user', parts: responseParts });
    state.round++;
    state.stage = 'Verifying the result';
  }

  return {
    done: true,
    response: {
      reply: 'I completed the requested CRM operations, Sir.',
      spokenReply: 'I completed the requested CRM operations, Sir.',
      toolCalls: state.executedTools,
      uiActions: state.uiActions,
      savedRecords: state.savedRecords,
      credentialsCards: state.credentialsCards,
      report: state.latestReport || null,
      planSteps: state.planSteps,
      activeClient: state.resolvedClient || null,
      mutating: Boolean(state.mutating),
      meta: { path: 'gemini', model: state.modelUsed, durationMs: Date.now() - t0, retries: state.totalRetries, toolCount: state.executedTools.length },
    },
  };
}

async function saveJobCheckpoint(token, userId, jobId, fields) {
  try {
    if (jobId) {
      await userRest('PATCH', `/jarvis_jobs?id=eq.${encodeURIComponent(jobId)}`, token, {
        ...fields,
        updated_at: new Date().toISOString(),
      });
      return jobId;
    }
    const ins = await userRest('POST', '/jarvis_jobs', token, {
      user_id: userId,
      ...fields,
    });
    return (ins.ok && Array.isArray(ins.data) && ins.data[0] && ins.data[0].id) || null;
  } catch (e) {
    return jobId || null;
  }
}

module.exports = {
  runJarvisStep,
  saveJobCheckpoint,
  stripMarkdownForSpeech,
  callGeminiWithReliability,
};
