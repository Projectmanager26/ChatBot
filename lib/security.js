const crypto = require('crypto');
const { getSupabase } = require('./supabase');

const COOKIE_NAME = 'admin_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function getDerivedKey() {
  const raw = process.env.ENCRYPTION_KEY || process.env.ADMIN_PASSWORD || '';
  if (!raw) throw new Error('ENCRYPTION_KEY is missing in Vercel Environment Variables.');
  return crypto.createHash('sha256').update(raw).digest();
}

function encryptSecret(plainText) {
  if (!plainText) return '';
  const key = getDerivedKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(payload) {
  if (!payload || !payload.includes(':')) return '';
  try {
    const [ivHex, tagHex, encHex] = payload.split(':');
    const key = getDerivedKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encHex, 'hex')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

function maskSecret(encryptedPayload) {
  const plain = decryptSecret(encryptedPayload);
  if (!plain) return '';
  if (plain.length <= 4) return '••••';
  return '••••••••' + plain.slice(-4);
}

function normalizePhone(val) {
  return String(val || '').replace(/\D/g, '');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPasswordHash(password, stored) {
  if (!password || !stored || !stored.includes(':')) return false;
  try {
    const [salt, keyHex] = stored.split(':');
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(keyHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function verifyAdminPassword(input) {
  const expected = process.env.ADMIN_PASSWORD || '';
  if (!expected || !input) return false;
  const a = Buffer.from(String(input));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function createSessionToken(user = { username: 'admin', role: 'admin', displayName: 'Administrator' }) {
  const payloadObj = {
    u: user.username || 'admin',
    r: user.role === 'user' ? 'user' : 'admin',
    n: user.displayName || user.username || 'Administrator',
    exp: Date.now() + SESSION_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex')
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getDerivedKey()).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const out = {};
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > -1) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  });
  return out;
}

function getSession(req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE_NAME];
  if (!token || !token.includes('.')) return null;
  try {
    const [payloadB64, sig] = token.split('.');
    const expected = crypto.createHmac('sha256', getDerivedKey()).update(payloadB64).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!data.exp || Date.now() > data.exp) return null;
    return { username: data.u, role: data.r || 'admin', displayName: data.n || data.u };
  } catch {
    return null;
  }
}

function isAdminAuthenticated(req) {
  return !!getSession(req);
}

function isSuperAdmin(req) {
  const s = getSession(req);
  return !!s && s.role === 'admin';
}

function setSessionCookie(res, token) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAge}`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`
  );
}

function getClientIp(req) {
  return (req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
}

async function logSecurityEvent(eventType, ip = '', details = '') {
  try {
    const supabase = getSupabase();
    await supabase.from('security_logs').insert({
      event_type: eventType,
      ip_address: String(ip || '').slice(0, 100),
      details: String(details || '').slice(0, 500)
    });
  } catch {
    // non-fatal
  }
}


function verifyBridgeKey(req) {
  const expected = (process.env.BRIDGE_SECRET || process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();
  const provided = String(req.headers?.['x-bridge-key'] || '').trim();
  if (!expected || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  encryptSecret,
  decryptSecret,
  maskSecret,
  normalizePhone,
  hashPassword,
  verifyPasswordHash,
  verifyAdminPassword,
  createSessionToken,
  getSession,
  isAdminAuthenticated,
  isSuperAdmin,
  setSessionCookie,
  clearSessionCookie,
  getClientIp,
  logSecurityEvent,
  verifyBridgeKey
};
