// Authenticated admin-only ElevenLabs Text-to-Speech endpoint.
// Uses ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID from server environment variables only.
const { aiEnv, send, readBody, verifyAdmin, checkRateLimit, clientIp, safeError } = require('./_supa');

const enc = encodeURIComponent;

module.exports = async (req, res) => {
  try {
    await handle(req, res);
  } catch (e) {
    console.error('[api/voice-tts]', e && e.message);
    if (!res.writableEnded) {
      send(res, e && e.status ? e.status : 500, { error: safeError(e, 'Voice synthesis failed.') });
    }
  }
};

async function handle(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });

  const rl = checkRateLimit('tts:' + clientIp(req), 40, 60000);
  if (!rl.ok) return send(res, 429, { error: 'Too many voice requests. Please wait a moment.' }, { 'Retry-After': String(rl.retryAfterSec) });

  const authRes = await verifyAdmin(req);
  if (!authRes.ok) return send(res, authRes.status, { error: authRes.error });

  const ai = aiEnv();
  if (!ai.ttsOk) {
    return send(res, 503, {
      error: 'ElevenLabs voice is not configured yet. Add ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID in Vercel Environment Variables and redeploy.',
    });
  }

  const body = await readBody(req, 32 * 1024);
  const text = String(body.text || '').trim().slice(0, 1000);
  if (!text) return send(res, 400, { error: 'Text is required for speech synthesis.' });

  const url = `https://api.elevenlabs.io/v1/text-to-speech/${enc(ai.elevenVoiceId)}?output_format=mp3_44100_128`;
  const upstream = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': ai.elevenKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      text,
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.5, similarity_boost: 0.75 },
    }),
  });

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '');
    console.error('[api/voice-tts upstream]', upstream.status, errText.slice(0, 200));
    return send(res, 502, { error: 'Voice service is temporarily unavailable. Text response is still shown.' });
  }

  const buf = Buffer.from(await upstream.arrayBuffer());
  res.statusCode = 200;
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(buf.length));
  res.end(buf);
}
