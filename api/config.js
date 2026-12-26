// Public configuration for the browser: the Supabase URL and publishable (anon) key are safe to expose
// (Row Level Security protects the data). Secret keys are NEVER returned to the browser.
const { env, aiEnv, send } = require('./_supa');

module.exports = (req, res) => {
  const e = env();
  const ai = aiEnv();
  if (e.anonIsSecret) console.error('The public Supabase key variable contains a SECRET key. Use the publishable key instead.');
  if (!e.ok) return send(res, 200, { configured: false, jarvisReady: ai.aiOk, customVoiceReady: ai.customVoiceOk });
  send(res, 200, {
    configured: true,
    supabaseUrl: e.url,
    supabaseAnonKey: e.anon,
    adminApi: e.adminOk,
    jarvisReady: ai.aiOk,
    customVoiceReady: ai.customVoiceOk,
  });
};
