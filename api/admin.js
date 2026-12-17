const { getSupabase, getSettings } = require('../lib/supabase');
const {
  isAdminAuthenticated,
  encryptSecret,
  decryptSecret,
  maskSecret,
  getClientIp,
  logSecurityEvent,
  normalizePhone
} = require('../lib/security');
const { sendWhatsAppMessage } = require('../lib/whatsapp');
const { getTodayUsage } = require('../lib/ai');

module.exports = async function handler(req, res) {
  if (!isAdminAuthenticated(req)) {
    return res.status(401).json({ error: 'Unauthorized. Please log in.' });
  }

  const sb = getSupabase();
  const ip = getClientIp(req);

  try {
    if (req.method === 'GET') {
      const settings = await getSettings();
      const { count } = await getTodayUsage(settings.timezone || 'Asia/Kolkata');
      const [{ data: faqs }, { data: notifications }, { data: logs }, { data: wpMessages }] =
        await Promise.all([
          sb.from('faqs').select('*').order('id', { ascending: false }),
          sb.from('scheduled_notifications').select('*').order('id', { ascending: false }),
          sb.from('security_logs').select('*').order('id', { ascending: false }).limit(20),
          sb
            .from('chat_messages')
            .select('id, sender_id, role, content, is_ai_reply, ai_tag_used, created_at')
            .eq('channel', 'whatsapp')
            .order('id', { ascending: false })
            .limit(20)
        ]);

      // Never send raw secrets back to the browser — only masked indicators
      const safeSettings = {
        ...settings,
        llm_api_key_enc: undefined,
        wp_access_token_enc: undefined,
        wp_app_secret_enc: undefined,
        llm_api_key_masked: maskSecret(settings.llm_api_key_enc),
        wp_access_token_masked: maskSecret(settings.wp_access_token_enc),
        wp_app_secret_masked: maskSecret(settings.wp_app_secret_enc)
      };

      return res.status(200).json({
        settings: safeSettings,
        usageCount: count,
        faqs: faqs || [],
        notifications: notifications || [],
        logs: logs || [],
        wpMessages: (wpMessages || []).reverse()
      });
    }

    if (req.method === 'POST') {
      const { action, payload } = req.body || {};

      if (action === 'save_settings') {
        const current = await getSettings();
        const p = payload || {};
        const updateData = {
          bot_enabled: Boolean(p.bot_enabled),
          open_hour: Math.min(23, Math.max(0, Number(p.open_hour) || 0)),
          close_hour: Math.min(24, Math.max(1, Number(p.close_hour) || 24)),
          offline_reply: String(p.offline_reply || current.offline_reply),
          system_prompt: String(p.system_prompt || current.system_prompt),
          ai_memory: String(p.ai_memory ?? current.ai_memory),
          ai_reply_tag: String(p.ai_reply_tag || 'Reply by personal assistant'),
          show_ai_tag: Boolean(p.show_ai_tag),
          max_daily_messages: Math.max(1, Number(p.max_daily_messages) || 50),
          max_tokens: Math.max(50, Number(p.max_tokens) || 300),
          history_window: Math.max(1, Number(p.history_window) || 6),
          llm_base_url: String(p.llm_base_url || current.llm_base_url).trim(),
          llm_model: String(p.llm_model || current.llm_model).trim(),
          backup_llm_model: String(p.backup_llm_model ?? '').trim(),
          web_chat_pin: String(p.web_chat_pin ?? '').trim(),

          wp_enabled: Boolean(p.wp_enabled),
          wp_phone_number_id: String(p.wp_phone_number_id ?? '').trim(),
          wp_verify_token: String(p.wp_verify_token ?? '').trim(),
          wp_owner_number: normalizePhone(p.wp_owner_number),
          wp_security_mode: ['owner_only', 'whitelist', 'public'].includes(p.wp_security_mode)
            ? p.wp_security_mode
            : 'owner_only',
          wp_allowed_numbers: String(p.wp_allowed_numbers ?? '').trim(),
          wp_blocked_numbers: String(p.wp_blocked_numbers ?? '').trim(),
          updated_at: new Date().toISOString()
        };

        // Only overwrite encrypted secrets if admin typed a new value
        if (p.llm_api_key && p.llm_api_key.trim()) {
          updateData.llm_api_key_enc = encryptSecret(p.llm_api_key.trim());
        }
        if (p.wp_access_token && p.wp_access_token.trim()) {
          updateData.wp_access_token_enc = encryptSecret(p.wp_access_token.trim());
        }
        if (p.wp_app_secret && p.wp_app_secret.trim()) {
          updateData.wp_app_secret_enc = encryptSecret(p.wp_app_secret.trim());
        }

        const { error } = await sb.from('bot_settings').update(updateData).eq('id', 1);
        if (error) throw error;
        await logSecurityEvent('settings_updated', ip, 'Admin updated bot/WP config');
        return res.status(200).json({ ok: true });
      }

      if (action === 'add_faq') {
        const trigger = String(payload?.trigger || '').trim();
        const answer = String(payload?.answer || '').trim();
        if (!trigger || !answer) return res.status(400).json({ error: 'Trigger and answer required' });
        await sb.from('faqs').insert({ trigger_text: trigger, answer_text: answer });
        return res.status(200).json({ ok: true });
      }

      if (action === 'delete_faq') {
        await sb.from('faqs').delete().eq('id', Number(payload?.id));
        return res.status(200).json({ ok: true });
      }

      if (action === 'add_notification') {
        const time = String(payload?.time || '').trim();
        const message = String(payload?.message || '').trim();
        const sendToWp = Boolean(payload?.send_to_whatsapp);
        if (!time || !message) return res.status(400).json({ error: 'Time and message required' });
        await sb.from('scheduled_notifications').insert({
          time_hhmm: time,
          message_text: message,
          send_to_whatsapp: sendToWp
        });
        return res.status(200).json({ ok: true });
      }

      if (action === 'delete_notification') {
        await sb.from('scheduled_notifications').delete().eq('id', Number(payload?.id));
        return res.status(200).json({ ok: true });
      }

      if (action === 'clear_chat') {
        await sb.from('chat_messages').delete().neq('id', 0);
        await logSecurityEvent('chat_cleared', ip, 'Admin cleared all chat messages');
        return res.status(200).json({ ok: true });
      }

      if (action === 'test_whatsapp') {
        const settings = await getSettings();
        const token = decryptSecret(settings.wp_access_token_enc);
        if (!settings.wp_owner_number) {
          return res.status(400).json({ error: 'Save your Owner WhatsApp Number first.' });
        }
        const tag = settings.show_ai_tag ? `

_${settings.ai_reply_tag}_` : '';
        await sendWhatsAppMessage(
          settings.wp_phone_number_id,
          token,
          settings.wp_owner_number,
          `✅ Your Personal AI Assistant is connected securely!${tag}`
        );
        return res.status(200).json({ ok: true });
      }

      return res.status(400).json({ error: 'Unknown action' });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Admin API Error:', err.message);
    return res.status(500).json({ error: err.message });
  }
};
