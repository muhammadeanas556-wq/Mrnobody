// Public configuration for the browser: the Supabase URL and the ANON key are safe to expose
// (Row Level Security protects the data). The service role key is NEVER returned.
const { env, send } = require('./_supa');

module.exports = (req, res) => {
  const e = env();
  if (!e.ok) return send(res, 200, { configured: false });
  send(res, 200, { configured: true, supabaseUrl: e.url, supabaseAnonKey: e.anon });
};
