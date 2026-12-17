const {
  verifyAdminPassword,
  createSessionToken,
  setSessionCookie,
  getClientIp,
  logSecurityEvent,
  isIpLockedOut
} = require('../lib/security');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const ip = getClientIp(req);
  try {
    if (await isIpLockedOut(ip)) {
      return res.status(429).json({
        error: 'Too many failed attempts. Your IP is locked for 15 minutes.'
      });
    }

    const password = String(req.body?.password || '');
    if (!verifyAdminPassword(password)) {
      await logSecurityEvent('admin_login_fail', ip, 'Wrong admin password');
      return res.status(401).json({ error: 'Invalid password' });
    }

    const token = createSessionToken();
    setSessionCookie(res, token);
    await logSecurityEvent('admin_login_ok', ip, 'Owner logged into dashboard');
    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
