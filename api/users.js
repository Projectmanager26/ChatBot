const { getSupabase } = require('../lib/supabase');
const {
  getValidatedSession,
  DEFAULT_USER_PERMS,
  hashPassword,
  logSecurityEvent,
  getClientIp
} = require('../lib/security');

function sanitizePerms(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  return {
    view_chats: p.view_chats !== undefined ? Boolean(p.view_chats) : DEFAULT_USER_PERMS.view_chats,
    manual_reply: p.manual_reply !== undefined ? Boolean(p.manual_reply) : DEFAULT_USER_PERMS.manual_reply,
    edit_faqs: p.edit_faqs !== undefined ? Boolean(p.edit_faqs) : DEFAULT_USER_PERMS.edit_faqs,
    toggle_bot: p.toggle_bot !== undefined ? Boolean(p.toggle_bot) : DEFAULT_USER_PERMS.toggle_bot
  };
}

module.exports = async function handler(req, res) {
  const session = await getValidatedSession(req);
  if (!session || session.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  const supabase = getSupabase();
  const ip = getClientIp(req);

  try {
    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('app_users')
        .select('id, username, display_name, role, is_active, permissions, created_at')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return res.status(200).json({ users: data || [] });
    }

    if (req.method === 'POST') {
      const { action, id, username, display_name, password, role, is_active, permissions } = req.body || {};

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
          is_active: true,
          permissions: sanitizePerms(permissions),
          session_version: 1
        });
        if (error) {
          if (error.code === '23505') return res.status(400).json({ error: 'User ID already exists.' });
          throw error;
        }
        await logSecurityEvent('USER_CREATED', ip, `${session.username} created ${safeRole}: ${cleanUser}`);
        return res.status(200).json({ ok: true });
      }

      if (action === 'toggle' && id) {
        const { data: u } = await supabase.from('app_users').select('session_version').eq('id', id).maybeSingle();
        const nextVer = Number(u?.session_version || 1) + (!is_active ? 1 : 0);
        const { error } = await supabase
          .from('app_users')
          .update({ is_active: !!is_active, session_version: nextVer })
          .eq('id', id);
        if (error) throw error;
        await logSecurityEvent('USER_UPDATED', ip, `${session.username} ${is_active ? 'enabled' : 'disabled'} user #${id}`);
        return res.status(200).json({ ok: true });
      }

      if (action === 'role' && id) {
        const safeRole = role === 'admin' ? 'admin' : 'user';
        const { data: u } = await supabase.from('app_users').select('session_version').eq('id', id).maybeSingle();
        const { error } = await supabase
          .from('app_users')
          .update({ role: safeRole, session_version: Number(u?.session_version || 1) + 1 })
          .eq('id', id);
        if (error) throw error;
        await logSecurityEvent('USER_ROLE_CHANGED', ip, `${session.username} set user #${id} role to ${safeRole}`);
        return res.status(200).json({ ok: true });
      }

      if (action === 'permissions' && id) {
        const { error } = await supabase
          .from('app_users')
          .update({ permissions: sanitizePerms(permissions) })
          .eq('id', id);
        if (error) throw error;
        return res.status(200).json({ ok: true });
      }

      if (action === 'delete' && id) {
        const { error } = await supabase.from('app_users').delete().eq('id', id);
        if (error) throw error;
        await logSecurityEvent('USER_DELETED', ip, `${session.username} deleted user #${id}`);
        return res.status(200).json({ ok: true });
      }
    }

    return res.status(400).json({ error: 'Invalid request' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
