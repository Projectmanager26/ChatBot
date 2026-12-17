const { getSupabase } = require('../lib/supabase');
const { isSuperAdmin, hashPassword, logSecurityEvent, getClientIp } = require('../lib/security');

module.exports = async function handler(req, res) {
  if (!isSuperAdmin(req)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  const supabase = getSupabase();
  const ip = getClientIp(req);

  try {
    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('app_users')
        .select('id, username, display_name, role, is_active, created_at')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return res.status(200).json({ users: data || [] });
    }

    if (req.method === 'POST') {
      const { action, id, username, display_name, password, role, is_active } = req.body || {};

      if (action === 'create') {
        const cleanUser = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
        if (!cleanUser || !password || String(password).length < 4) {
          return res.status(400).json({ error: 'Valid User ID and password (min 4 chars) required.' });
        }
        const safeRole = role === 'admin' ? 'admin' : 'user';
        const { error } = await supabase.from('app_users').insert({
          username: cleanUser,
          display_name: String(display_name || cleanUser).trim(),
          password_hash: hashPassword(password),
          role: safeRole,
          is_active: true
        });
        if (error) {
          if (error.code === '23505') return res.status(400).json({ error: 'User ID already exists.' });
          throw error;
        }
        await logSecurityEvent('USER_CREATED', ip, `Created ${safeRole} account: ${cleanUser}`);
        return res.status(200).json({ ok: true });
      }

      if (action === 'toggle' && id) {
        const { error } = await supabase.from('app_users').update({ is_active: !!is_active }).eq('id', id);
        if (error) throw error;
        return res.status(200).json({ ok: true });
      }

      if (action === 'role' && id) {
        const safeRole = role === 'admin' ? 'admin' : 'user';
        const { error } = await supabase.from('app_users').update({ role: safeRole }).eq('id', id);
        if (error) throw error;
        return res.status(200).json({ ok: true });
      }

      if (action === 'delete' && id) {
        const { error } = await supabase.from('app_users').delete().eq('id', id);
        if (error) throw error;
        await logSecurityEvent('USER_DELETED', ip, `Deleted user ID #${id}`);
        return res.status(200).json({ ok: true });
      }
    }

    return res.status(400).json({ error: 'Invalid request' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
