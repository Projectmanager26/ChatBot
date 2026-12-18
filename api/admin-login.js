const { getSupabase } = require('../lib/supabase');
const {
  verifyAdminPassword,
  verifyPasswordHash,
  createSessionToken,
  setSessionCookie,
  getClientIp,
  logSecurityEvent
} = require('../lib/security');
const { sendOwnerAlert } = require('../lib/whatsapp');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const ip = getClientIp(req);
  const { username, password } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase();
  const masterUser = String(process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();

  if (!cleanUser || !password) {
    return res.status(400).json({ error: 'Please enter both User ID and Password.' });
  }

  const sb = getSupabase();
  let settings = { login_max_attempts: 5, login_lockout_minutes: 15, session_version: 1, security_alert_to_owner: true, wp_owner_number: '' };
  try {
    const { data } = await sb
      .from('bot_settings')
      .select('login_max_attempts, login_lockout_minutes, session_version, security_alert_to_owner, wp_owner_number')
      .eq('id', 1)
      .maybeSingle();
    if (data) settings = { ...settings, ...data };
  } catch {}

  const maxAttempts = Math.max(1, Number(settings.login_max_attempts || 5));
  const lockoutMin = Math.max(1, Number(settings.login_lockout_minutes || 15));
  const globalVer = Number(settings.session_version || 1);

  // 1. Check Brute-Force Lockout in Supabase
  let attemptRow = null;
  try {
    const { data } = await sb.from('login_attempts').select('*').eq('ip_address', ip).maybeSingle();
    attemptRow = data;
    if (attemptRow?.locked_until && Date.parse(attemptRow.locked_until) > Date.now()) {
      const minsLeft = Math.ceil((Date.parse(attemptRow.locked_until) - Date.now()) / 60000);
      return res.status(429).json({
        error: `Too many failed login attempts. Try again in ${minsLeft} minute(s).`
      });
    }
  } catch {}

  const clearAttempts = async () => {
    try {
      await sb.from('login_attempts').delete().eq('ip_address', ip);
    } catch {}
  };

  // 2. Master Admin Check
  if (cleanUser === masterUser && verifyAdminPassword(password)) {
    await clearAttempts();
    const token = createSessionToken({
      username: masterUser,
      role: 'admin',
      displayName: 'Master Admin',
      isMaster: true,
      globalSessionVersion: globalVer,
      userSessionVersion: 1
    });
    setSessionCookie(res, token);
    await logSecurityEvent('LOGIN_SUCCESS', ip, `Master admin (${masterUser}) signed in`);
    return res.status(200).json({ ok: true, user: { username: masterUser, role: 'admin', displayName: 'Master Admin' } });
  }

  // 3. Database User Check
  try {
    const { data: user } = await sb
      .from('app_users')
      .select('*')
      .eq('username', cleanUser)
      .maybeSingle();

    if (user && user.is_active && verifyPasswordHash(password, user.password_hash)) {
      await clearAttempts();
      const token = createSessionToken({
        username: user.username,
        role: user.role,
        displayName: user.display_name || user.username,
        isMaster: false,
        globalSessionVersion: globalVer,
        userSessionVersion: Number(user.session_version || 1)
      });
      setSessionCookie(res, token);
      await logSecurityEvent('LOGIN_SUCCESS', ip, `User ${user.username} (${user.role}) signed in`);
      return res.status(200).json({
        ok: true,
        user: { username: user.username, role: user.role, displayName: user.display_name || user.username }
      });
    }
  } catch {}

  // 4. Record Failed Attempt & Lock Out If Threshold Reached
  const nextCount = Number(attemptRow?.failed_count || 0) + 1;
  const shouldLock = nextCount >= maxAttempts;
  const lockedUntil = shouldLock ? new Date(Date.now() + lockoutMin * 60 * 1000).toISOString() : null;
  try {
    await sb.from('login_attempts').upsert({
      ip_address: ip,
      failed_count: nextCount,
      locked_until: lockedUntil,
      updated_at: new Date().toISOString()
    });
  } catch {}

  await logSecurityEvent(
    shouldLock ? 'LOGIN_LOCKED' : 'LOGIN_FAILED',
    ip,
    `Failed login #${nextCount} for ID: ${cleanUser}${shouldLock ? ` (locked ${lockoutMin}m)` : ''}`
  );

  if (shouldLock && settings.security_alert_to_owner) {
    await sendOwnerAlert(
      settings,
      `🔒 *Security Alert*: IP ${ip} was locked out for ${lockoutMin} min after ${nextCount} failed dashboard login attempts (ID: ${cleanUser}).`
    );
  }

  return res.status(shouldLock ? 429 : 401).json({
    error: shouldLock
      ? `Too many failed attempts. Locked for ${lockoutMin} minute(s).`
      : `Invalid User ID or Password. (${maxAttempts - nextCount} attempt(s) left)`
  });
};
