// Authenticated admin-only bilingual audio transcription endpoint (English, Urdu, Roman Urdu, mixed).
// Uses the existing server-side GEMINI_API_KEY (zero ElevenLabs, zero extra paid services).
// Accepts single or ordered audio chunks (base64) and returns clean English / Roman Urdu text.
const {
  aiEnv, send, readBody, verifyAdmin, checkRateLimit, clientIp, safeError,
} = require('./_supa');

const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024; // 4 MB per chunk (fits safely under Vercel 4.5 MB body limit)
const PER_ATTEMPT_TIMEOUT_MS = 9500; // Fail over fast so fallback model runs well inside Vercel 30s limit
const TOTAL_TRANSCRIBE_BUDGET_MS = 24000;
let CACHED_ENDPOINT_TYPE = null;
let CACHED_MODEL = null;

function makeEndpoint(type, model, apiKey) {
  const m = encodeURIComponent(model);
  const k = encodeURIComponent(apiKey);
  return type === 'vertex'
    ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${k}`
    : `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`;
}

function redact(msg, apiKey) {
  let out = String(msg || '');
  if (apiKey) out = out.split(apiKey).join('[REDACTED]');
  return out.replace(/key=[^&\s]+/gi, 'key=[REDACTED]').slice(0, 240);
}

async function callTranscribeOnce(endpoint, payload, apiKey, timeoutMs) {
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
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!r.ok) {
      const err = new Error(redact((data && data.error && data.error.message) || `HTTP ${r.status}`, apiKey));
      err.status = r.status;
      err.isUpstream = true;
      throw err;
    }
    return data;
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw Object.assign(new Error('Audio transcription timed out.'), { status: 504, isUpstream: true });
    }
    if (e && e.isUpstream) throw e;
    throw Object.assign(new Error('Network error during transcription: ' + redact(e && e.message, apiKey)), { status: 502, isUpstream: true });
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async (req, res) => {
  try {
    await handle(req, res);
  } catch (e) {
    console.error('[api/jarvis-transcribe]', e && e.status, e && e.message);
    if (!res.writableEnded) {
      const code = e && e.status ? e.status : 500;
      const friendly = code === 401 || code === 403
        ? 'Transcription authentication failed. Check GEMINI_API_KEY on the server.'
        : code === 404
          ? 'Transcription AI model unavailable (404).'
          : code === 429
            ? 'Transcription rate limit reached. Please retry in a moment.'
            : code === 504
              ? 'Audio transcription timed out. Please retry.'
              : (e && e.isUpstream ? 'Could not transcribe audio right now. Please retry.' : safeError(e, 'Audio transcription failed.'));
      send(res, code, { error: friendly });
    }
  }
};

async function handle(req, res) {
  const t0 = Date.now();
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });

  const rl = checkRateLimit('jtrans:' + clientIp(req), 30, 60000);
  if (!rl.ok) return send(res, 429, { error: 'Too many transcription requests.' }, { 'Retry-After': String(rl.retryAfterSec) });

  const authRes = await verifyAdmin(req);
  if (!authRes.ok) return send(res, authRes.status, { error: authRes.error });

  const ai = aiEnv();
  if (!ai.aiOk) return send(res, 503, { error: 'GEMINI_API_KEY is not configured on the server.' });

  const body = await readBody(req, MAX_PAYLOAD_BYTES);
  const b64 = String(body.audioBase64 || '').trim();
  const mime = String(body.mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  const prevContext = String(body.previousContext || '').trim().slice(-240);
  const activeClientName = String(body.activeClientName || '').trim().slice(0, 120);
  const knownClients = Array.isArray(body.knownClients)
    ? body.knownClients.map(c => String(c || '').trim()).filter(Boolean).slice(0, 50)
    : [];

  if (!b64) return send(res, 400, { error: 'Audio data is required.' });
  if (!/^audio\/(webm|mp4|mpeg|ogg|wav|x-m4a|mp3|aac)$/i.test(mime)) {
    return send(res, 400, { error: 'Unsupported audio format: ' + mime });
  }

  const promptText = [
    'Transcribe the complete audio recording accurately for a Social Media CRM assistant named JARVIS.',
    'The speaker may speak English, spoken Urdu, Roman Urdu, or a natural code-switched mix of English and Urdu.',
    'CRITICAL TRANSCRIPTION RULES:',
    '1. Transcribe EVERY SINGLE SENTENCE from start to finish in exact order. Do NOT summarize, do NOT skip middle or final sentences, and do NOT drop final words.',
    '2. Write English speech in standard English.',
    '3. Write ALL spoken Urdu speech in clean, natural ROMAN URDU using English alphabet letters (for example: "Mentors Global Institution ke followers check karo aur aaj ki report update kar do.", "Maine aaj ek post publish ki hai, isko daily activity mein add kar do."). NEVER translate Urdu words into unrelated English homophones, and NEVER write Urdu/Arabic script in the "transcript" field.',
    '4. For mixed English and Urdu speech, preserve English words in English and Urdu words in Roman Urdu naturally.',
    '5. Preserve exact client names, numbers (e.g., 68, 100, 25000), dates, platform names (Instagram, Facebook, TikTok, YouTube, LinkedIn, X), and CRM terms (Reel, Post, Story, Daily Activity, Followers, Views, Reach).',
    '6. Do NOT silently guess unclear words. If a word is genuinely unintelligible, write [unclear].',
    activeClientName ? `Currently selected CRM client: "${activeClientName}".` : '',
    knownClients.length ? `Known CRM client names for spelling reference: ${knownClients.join(', ')}.` : '',
    prevContext ? `Previous audio segment ended with: "${prevContext}" (continue smoothly without repeating words already in the previous segment).` : '',
    'Return STRICT JSON ONLY with keys: {"language":"english|urdu|mixed","transcript":"full English / Roman Urdu transcript","urdu_script":"optional original Urdu script if Urdu was spoken, else empty string"}.',
  ].filter(Boolean).join('\n');

  const payload = {
    contents: [{
      role: 'user',
      parts: [
        { text: promptText },
        { inlineData: { mimeType: mime, data: b64 } },
      ],
    }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 4096,
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'LOW' },
    },
  };

  const models = [...new Set([CACHED_MODEL, ai.geminiModel, ai.geminiFallbackModel, 'gemini-3.8-flash', 'gemini-3.5-flash-lite'].filter(Boolean))];
  const types = CACHED_ENDPOINT_TYPE
    ? [CACHED_ENDPOINT_TYPE, CACHED_ENDPOINT_TYPE === 'vertex' ? 'studio' : 'vertex']
    : (ai.geminiKey.startsWith('AQ.') ? ['vertex', 'studio'] : ['studio', 'vertex']);

  const deadlineAt = t0 + TOTAL_TRANSCRIBE_BUDGET_MS;
  let data = null;
  let lastErr = null;
  outer: for (const mdl of models) {
    if (Date.now() >= deadlineAt - 1000) break;
    for (const type of types) {
      const remaining = deadlineAt - Date.now();
      if (remaining < 1500) break;
      try {
        data = await callTranscribeOnce(makeEndpoint(type, mdl, ai.geminiKey), payload, ai.geminiKey, remaining);
        CACHED_ENDPOINT_TYPE = type;
        CACHED_MODEL = mdl;
        break outer;
      } catch (e) {
        lastErr = e;
        if (e.status === 400 && !/model|thinking|generationConfig/i.test(e.message || '')) throw e;
        if (e.status === 504 || e.status === 503 || e.status === 429) break; // Fail over immediately to next model
      }
    }
  }
  if (!data) throw lastErr || Object.assign(new Error('Could not transcribe audio.'), { status: 502, isUpstream: true });

  const rawText = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts || [])
    .map(p => p.text || '').join('').trim();

  let parsed = null;
  try { parsed = JSON.parse(rawText); } catch (e) {
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) { try { parsed = JSON.parse(m[0]); } catch (x) {} }
  }

  const transcript = String((parsed && parsed.transcript) || rawText || '').trim();
  const language = String((parsed && parsed.language) || 'mixed').toLowerCase();
  const urduScript = String((parsed && parsed.urdu_script) || '').trim();

  send(res, 200, {
    transcript,
    language,
    urduScript,
    durationMs: Date.now() - t0,
  });
}
