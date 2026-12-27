// Authenticated admin-only JARVIS Custom Voice TTS endpoint (NO ElevenLabs).
// Uses Fish Audio REST API (model: s3-pro, supports English & Urdu with your cloned voice reference).
// If FISH_AUDIO_API_KEY / FISH_AUDIO_VOICE_ID are not set, the browser uses its built-in British male
// speech synthesis seamlessly so JARVIS always speaks without errors.
const { aiEnv, send, readBody, verifyAdmin, checkRateLimit, clientIp, safeError } = require('./_supa');

module.exports = async (req, res) => {
  try {
    await handle(req, res);
  } catch (e) {
    console.error('[api/jarvis-voice]', e && e.message);
    if (!res.writableEnded) {
      send(res, e && e.status ? e.status : 500, { error: safeError(e, 'Custom voice synthesis failed.') });
    }
  }
};

async function handle(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });

  const rl = checkRateLimit('jvoice:' + clientIp(req), 40, 60000);
  if (!rl.ok) return send(res, 429, { error: 'Too many voice requests.' }, { 'Retry-After': String(rl.retryAfterSec) });

  const authRes = await verifyAdmin(req);
  if (!authRes.ok) return send(res, authRes.status, { error: authRes.error });

  const ai = aiEnv();
  if (!ai.customVoiceOk) {
    return send(res, 204, {});
  }

  const body = await readBody(req, 32 * 1024);
  const text = String(body.text || '').trim().slice(0, 2500);
  if (!text) return send(res, 400, { error: 'Text is required for speech synthesis.' });

  const upstream = await fetch('https://api.fish.audio/v1/tts', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + ai.fishKey,
      'Content-Type': 'application/json',
      model: 's3-pro',
    },
    body: JSON.stringify({
      text,
      reference_id: ai.fishVoiceId,
      format: 'mp3',
    }),
  });

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '');
    console.error('[api/jarvis-voice upstream]', upstream.status, errText.slice(0, 200));
    return send(res, 502, { error: 'Custom voice provider returned an error. Falling back to browser voice.' });
  }

  const buf = Buffer.from(await upstream.arrayBuffer());
  res.statusCode = 200;
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(buf.length));
  res.end(buf);
}
