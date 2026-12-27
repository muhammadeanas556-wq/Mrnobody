// Server-side AES-256-GCM encryption for sensitive platform credentials.
// Passwords are encrypted at rest before hitting Supabase and are NEVER logged
// or sent to external AI providers.
const crypto = require('crypto');

function getMasterKey() {
  const secret = (
    process.env.CREDENTIALS_ENCRYPTION_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.GEMINI_API_KEY ||
    ''
  ).trim();
  if (!secret) {
    throw new Error('Server encryption key is not configured.');
  }
  // Derive a 32-byte AES-256 key deterministically using scrypt with app salt
  return crypto.scryptSync(secret, 'mrnobody-crm-cred-v1', 32);
}

function encryptSecret(plaintext) {
  const text = String(plaintext || '');
  if (!text) return null;
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decryptSecret(payload) {
  const raw = String(payload || '').trim();
  if (!raw) return null;
  const parts = raw.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported credential cipher format.');
  }
  const key = getMasterKey();
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function maskSecret(hasValue) {
  return hasValue ? '••••••••' : null;
}

module.exports = { encryptSecret, decryptSecret, maskSecret };
