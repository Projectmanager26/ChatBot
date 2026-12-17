const crypto = require('crypto');
const { getSupabase } = require('./supabase');

const COOKIE_NAME = 'admin_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function getDerivedKey() {
  const raw = process.env.ENCRYPTION_KEY || process.env.ADMIN_PASSWORD || '';
  if (!raw) throw new Error('ENCRYPTION_KEY is missing in Vercel Environment Variables.');
  return crypto.createHash('sha256').update(raw).digest();
}

// AES-256-GCM Encryption for secrets stored in Supabase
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

// Timing-safe password check
function verifyAdminPassword(input) {
  const expected = process.env.ADMIN_PASSWORD || '';
  if (!expected || !input) return false;
  const a = Buffer.from(String(input));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Signed HttpOnly Admin Session Cookie
function createSessionToken() {
  const exp = Date.now() + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = `${exp}.${nonce}`;
  const sig = crypto.createHmac('sha256', getDerivedKey()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > -1) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  });
  return out;
}

function isAdminAuthenticated(req) {
  try {
    const cookies = parseCookies(req);
    const token = cookies[COOKIE_NAME];
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [expStr, nonce, sig] = parts;
    const exp = Number(expStr);
    if (!exp || Date.now() > exp) return false;
    const expectedSig = crypto
      .createHmac('sha256', getDerivedKey())
      .update(`${expStr}.${nonce}`)
      .digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function setSessionCookie(res, token) {
  const isProd = process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isProd) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

async function logSecurityEvent(eventType, ipAddress, details = '') {
  try {
    const sb = getSupabase();
    await sb.from('security_logs').insert({
      event_type: eventType,
      ip_address: ipAddress,
      details: String(details).slice(0, 300)
    });
  } catch {
    // Non-blocking audit log
  }
}

async function isIpLockedOut(ipAddress) {
  const sb = getSupabase();
  const fifteenMinsAgo = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const { count } = await sb
    .from('security_logs')
    .select('*', { count: 'exact', head: true })
    .eq('event_type', 'admin_login_fail')
    .eq('ip_address', ipAddress)
    .gte('created_at', fifteenMinsAgo);
  return (count || 0) >= 5;
}

function normalizePhone(num) {
  return String(num || '').replace(/\D/g, '');
}

module.exports = {
  encryptSecret,
  decryptSecret,
  maskSecret,
  verifyAdminPassword,
  createSessionToken,
  isAdminAuthenticated,
  setSessionCookie,
  clearSessionCookie,
  getClientIp,
  logSecurityEvent,
  isIpLockedOut,
  normalizePhone
};
