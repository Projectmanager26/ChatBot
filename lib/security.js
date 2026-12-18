const crypto = require('crypto');
const { getSupabase } = require('./supabase');

const COOKIE_NAME = 'admin_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const DEFAULT_USER_PERMS = {
  view_chats: true,
  manual_reply: true,
  edit_faqs: true,
  toggle_bot: false
};

const ALL_ADMIN_PERMS = {
  view_chats: true,
  manual_reply: true,
  edit_faqs: true,
  toggle_bot: true
};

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

function maskSensitiveText(text) {
  if (!text) return '';
  let out = String(text);
  // Mask explicit OTP / verification codes
  out = out.replace(/\b(otp|code|pin|cvv|password|passcode)\b(\s*[:\-=is]{0,4}\s*)([a-z0-9\-]{3,16})/gi, '$1$2[REDACTED]');
  // Mask 12-19 digit sequences (Aadhaar / card numbers, allowing spaces or dashes)
  out = out.replace(/\b(?:\d[ -]?){12,19}\b/g, '[REDACTED-ID]');
  return out;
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

function createSessionToken(user = {}) {
  const payloadObj = {
    u: user.username || 'admin',
    r: user.role === 'user' ? 'user' : 'admin',
    n: user.displayName || user.username || 'Administrator',
    m: Boolean(user.isMaster),
    gv: Number(user.globalSessionVersion || 1),
    uv: Number(user.userSessionVersion || 1),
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
    return {
      username: data.u,
      role: data.r || 'admin',
      displayName: data.n || data.u,
      isMaster: Boolean(data.m),
      globalSessionVersion: Number(data.gv || 1),
      userSessionVersion: Number(data.uv || 1),
      permissions: data.r === 'admin' ? { ...ALL_ADMIN_PERMS } : { ...DEFAULT_USER_PERMS }
    };
  } catch {
    return null;
  }
}

// Live DB-verified session check: supports Instant Log-Out-All, user disable, and fresh granular permissions
async function getValidatedSession(req) {
  const base = getSession(req);
  if (!base) return null;
  try {
    const sb = getSupabase();
    const { data: st } = await sb.from('bot_settings').select('session_version').eq('id', 1).maybeSingle();
    const liveGlobalVer = Number(st?.session_version || 1);
    if (base.globalSessionVersion !== liveGlobalVer) return null;

    if (base.isMaster) {
      return { ...base, role: 'admin', permissions: { ...ALL_ADMIN_PERMS } };
    }

    const { data: user } = await sb
      .from('app_users')
      .select('username, display_name, role, is_active, permissions, session_version')
      .eq('username', base.username)
      .maybeSingle();

    if (!user || !user.is_active) return null;
    if (Number(user.session_version || 1) !== base.userSessionVersion) return null;

    const perms = user.role === 'admin'
      ? { ...ALL_ADMIN_PERMS }
      : { ...DEFAULT_USER_PERMS, ...(user.permissions || {}) };

    return {
      ...base,
      role: user.role,
      displayName: user.display_name || user.username,
      permissions: perms
    };
  } catch {
    // Fallback if v4 SQL columns aren't applied yet
    return base;
  }
}

function isAdminAuthenticated(req) {
  return !!getSession(req);
}

function isSuperAdmin(req) {
  const s = getSession(req);
  return !!s && s.role === 'admin';
}

function hasPermission(session, permKey) {
  if (!session) return false;
  if (session.role === 'admin') return true;
  return Boolean(session.permissions?.[permKey]);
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
  } catch {}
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
  DEFAULT_USER_PERMS,
  ALL_ADMIN_PERMS,
  encryptSecret,
  decryptSecret,
  maskSecret,
  normalizePhone,
  maskSensitiveText,
  hashPassword,
  verifyPasswordHash,
  verifyAdminPassword,
  createSessionToken,
  getSession,
  getValidatedSession,
  isAdminAuthenticated,
  isSuperAdmin,
  hasPermission,
  setSessionCookie,
  clearSessionCookie,
  getClientIp,
  logSecurityEvent,
  verifyBridgeKey
};
