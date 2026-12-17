const { getSupabase } = require('../lib/supabase');
const {
  verifyAdminPassword,
  verifyPasswordHash,
  createSessionToken,
  setSessionCookie,
  getClientIp,
  logSecurityEvent
} = require('../lib/security');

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

  // 1. Master Admin check (env var fallback so owner is never locked out)
  if (cleanUser === masterUser && verifyAdminPassword(password)) {
    const token = createSessionToken({ username: masterUser, role: 'admin', displayName: 'Master Admin' });
    setSessionCookie(res, token);
    await logSecurityEvent('LOGIN_SUCCESS', `Master admin (${masterUser}) signed in`, ip);
    return res.status(200).json({ ok: true, user: { username: masterUser, role: 'admin', displayName: 'Master Admin' } });
  }

  // 2. Database user check (app_users table)
  try {
    const supabase = getSupabase();
    const { data: user } = await supabase
      .from('app_users')
      .select('*')
      .eq('username', cleanUser)
      .maybeSingle();

    if (user && user.is_active && verifyPasswordHash(password, user.password_hash)) {
      const token = createSessionToken({
        username: user.username,
        role: user.role,
        displayName: user.display_name || user.username
      });
      setSessionCookie(res, token);
      await logSecurityEvent('LOGIN_SUCCESS', `User ${user.username} (${user.role}) signed in`, ip);
      return res.status(200).json({
        ok: true,
        user: { username: user.username, role: user.role, displayName: user.display_name || user.username }
      });
    }
  } catch (err) {
    // If app_users table isn't created yet, fall through to invalid credentials
  }

  await logSecurityEvent('LOGIN_FAILED', `Failed login attempt for ID: ${cleanUser}`, ip);
  return res.status(401).json({ error: 'Invalid User ID or Password.' });
};
