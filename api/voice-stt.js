// Authenticated admin-only ElevenLabs Speech-to-Text endpoint (Scribe v1).
// Uses ELEVENLABS_API_KEY from server environment variables only.
const { aiEnv, send, readBody, verifyAdmin, checkRateLimit, clientIp, safeError } = require('./_supa');

const MAX_AUDIO_BYTES = 5 * 1024 * 1024; // 5 MB base64 JSON payload

module.exports = async (req, res) => {
  try {
    await handle(req, res);
  } catch (e) {
    console.error('[api/voice-stt]', e && e.message);
    if (!res.writableEnded) {
      send(res, e && e.status ? e.status : 500, { error: safeError(e, 'Voice transcription failed.') });
    }
  }
};

async function handle(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });

  const rl = checkRateLimit('stt:' + clientIp(req), 30, 60000);
  if (!rl.ok) return send(res, 429, { error: 'Too many transcription requests. Please wait a moment.' }, { 'Retry-After': String(rl.retryAfterSec) });

  const authRes = await verifyAdmin(req);
  if (!authRes.ok) return send(res, authRes.status, { error: authRes.error });

  const ai = aiEnv();
  if (!ai.sttOk) {
    return send(res, 503, { error: 'ElevenLabs transcription is not configured. Add ELEVENLABS_API_KEY in Vercel Environment Variables.' });
  }

  const body = await readBody(req, MAX_AUDIO_BYTES);
  const b64 = String(body.audioBase64 || '').trim();
  const mime = String(body.mimeType || 'audio/webm').split(';')[0].trim();
  if (!b64) return send(res, 400, { error: 'Audio data is required.' });
  if (!/^audio\/(webm|mp4|mpeg|ogg|wav|x-m4a|mp3)$/i.test(mime)) {
    return send(res, 400, { error: 'Unsupported audio format.' });
  }

  const audioBuf = Buffer.from(b64, 'base64');
  if (!audioBuf.length) return send(res, 400, { error: 'Empty audio recording.' });

  const ext = mime.includes('mp4') || mime.includes('m4a') ? 'm4a' : mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : 'webm';
  const form = new FormData();
  form.append('model_id', 'scribe_v1');
  form.append('file', new Blob([audioBuf], { type: mime }), `voice.${ext}`);

  const upstream = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST',
    headers: { 'xi-api-key': ai.elevenKey },
    body: form,
  });

  const text = await upstream.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }

  if (!upstream.ok) {
    console.error('[api/voice-stt upstream]', upstream.status, text.slice(0, 200));
    return send(res, 502, { error: 'Could not transcribe audio right now. Try speaking again or typing your command.' });
  }

  const transcript = String((data && data.text) || '').trim();
  if (!transcript) return send(res, 200, { text: '', empty: true });
  send(res, 200, { text: transcript, language: (data && data.language_code) || null });
}
