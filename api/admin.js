const { getSupabase, getSettings } = require('../lib/supabase');
const {
  getSession,
  isSuperAdmin,
  encryptSecret,
  decryptSecret,
  maskSecret,
  getClientIp,
  logSecurityEvent,
  normalizePhone
} = require('../lib/security');
const { sendWhatsAppMessage } = require('../lib/whatsapp');
const { getTodayUsage, getBotStatus } = require('../lib/ai');

module.exports = async function handler(req, res) {
  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Unauthorized. Please log in.' });
  }
  const admin = session.role === 'admin';

  const sb = getSupabase();
  const ip = getClientIp(req);

  try {
    if (req.method === 'GET') {
      // Optional: fetch full message thread for a specific contact
      if (req.query?.thread) {
        const senderId = String(req.query.thread);
        const channel = String(req.query.channel || 'whatsapp');
        const { data: msgs } = await sb
          .from('chat_messages')
          .select('*')
          .eq('sender_id', senderId)
          .eq('channel', channel)
          .order('id', { ascending: true })
          .limit(150);
        return res.status(200).json({ messages: msgs || [] });
      }

      const settings = await getSettings();
      const { count } = await getTodayUsage(settings.timezone || 'Asia/Kolkata');

      const [
        { data: faqs },
        { data: notifications },
        { data: logs },
        { data: recentMsgs },
        { count: totalMsgCount }
      ] = await Promise.all([
        sb.from('faqs').select('*').order('id', { ascending: false }),
        admin ? sb.from('scheduled_notifications').select('*').order('id', { ascending: false }) : Promise.resolve({ data: [] }),
        admin ? sb.from('security_logs').select('*').order('id', { ascending: false }).limit(25) : Promise.resolve({ data: [] }),
        sb.from('chat_messages').select('*').order('id', { ascending: false }).limit(300),
        sb.from('chat_messages').select('*', { count: 'exact', head: true })
      ]);

      // Build WhatsApp-style conversation list
      const convoMap = new Map();
      for (const m of recentMsgs || []) {
        if (m.channel === 'system') continue;
        const key = `${m.channel}::${m.sender_id}`;
        if (!convoMap.has(key)) {
          convoMap.set(key, {
            channel: m.channel,
            sender_id: m.sender_id,
            sender_name: m.sender_name || m.sender_id,
            last_message: m.content,
            last_role: m.role,
            last_time: m.created_at,
            msg_count: 1
          });
        } else {
          convoMap.get(key).msg_count += 1;
        }
      }
      const conversations = Array.from(convoMap.values());

      // Never return raw secrets to browser; limit settings sent to User role
      const safeSettings = admin
        ? {
            ...settings,
            llm_api_key_enc: undefined,
            wp_access_token_enc: undefined,
            wp_app_secret_enc: undefined,
            llm_api_key_masked: maskSecret(settings.llm_api_key_enc),
            wp_access_token_masked: maskSecret(settings.wp_access_token_enc),
            wp_app_secret_masked: maskSecret(settings.wp_app_secret_enc)
          }
        : {
            bot_name: settings.bot_name,
            bot_enabled: settings.bot_enabled,
            schedule_enabled: settings.schedule_enabled,
            open_time: settings.open_time,
            close_time: settings.close_time,
            ai_reply_tag: settings.ai_reply_tag,
            show_ai_tag: settings.show_ai_tag,
            non_text_reply: settings.non_text_reply,
            offline_reply: settings.offline_reply
          };

      return res.status(200).json({
        currentUser: session,
        settings: safeSettings,
        status: getBotStatus(settings),
        kpis: {
          totalMessages: totalMsgCount || 0,
          todayUsage: count,
          maxDailyMessages: settings.max_daily_messages,
          activeContacts: conversations.length,
          currentModel: settings.llm_model
        },
        conversations,
        faqs: faqs || [],
        notifications: notifications || [],
        logs: logs || []
      });
    }

    if (req.method === 'POST') {
      const { action, payload } = req.body || {};

      // Actions allowed for BOTH User and Admin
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

      if (action === 'send_manual_wp') {
        const to = normalizePhone(payload?.to);
        const text = String(payload?.message || '').trim();
        if (!to || !text) return res.status(400).json({ error: 'Recipient and message required' });

        const settings = await getSettings();
        const token = decryptSecret(settings.wp_access_token_enc);
        const sendRes = await sendWhatsAppMessage(settings.wp_phone_number_id, token, to, text, settings);

        await sb.from('chat_messages').insert({
          channel: 'whatsapp',
          sender_id: to,
          sender_name: payload?.sender_name || to,
          role: 'assistant',
          content: text,
          is_ai_reply: false,
          ai_tag_used: ''
        });
        return res.status(200).json({ ok: true, queued: Boolean(sendRes?.queued) });
      }

      // All remaining actions strictly require Admin role
      if (!isSuperAdmin(req)) {
        return res.status(403).json({ error: 'Admin access required for this action.' });
      }

      if (action === 'save_settings') {
        const current = await getSettings();
        const p = payload || {};
        const openTime = String(p.open_time || current.open_time || '09:00');
        const closeTime = String(p.close_time || current.close_time || '22:00');

        const updateData = {
          bot_name: String(p.bot_name ?? current.bot_name ?? 'Personal Assistant').trim(),
          bot_enabled: p.bot_enabled !== undefined ? Boolean(p.bot_enabled) : current.bot_enabled,
          schedule_enabled: p.schedule_enabled !== undefined ? Boolean(p.schedule_enabled) : current.schedule_enabled,
          open_time: openTime,
          close_time: closeTime,
          open_hour: Number(openTime.split(':')[0]) || 9,
          close_hour: Number(closeTime.split(':')[0]) || 22,
          offline_reply: String(p.offline_reply ?? current.offline_reply),
          non_text_reply: String(p.non_text_reply ?? current.non_text_reply),
          system_prompt: String(p.system_prompt ?? current.system_prompt),
          ai_memory: String(p.ai_memory ?? current.ai_memory),
          ai_reply_tag: String(p.ai_reply_tag ?? current.ai_reply_tag ?? 'Reply by personal assistant'),
          show_ai_tag: p.show_ai_tag !== undefined ? Boolean(p.show_ai_tag) : current.show_ai_tag,
          max_daily_messages: Math.max(1, Number(p.max_daily_messages ?? current.max_daily_messages) || 100),
          max_tokens: Math.max(50, Number(p.max_tokens ?? current.max_tokens) || 300),
          history_window: Math.max(1, Number(p.history_window ?? current.history_window) || 6),
          llm_provider: String(p.llm_provider ?? current.llm_provider ?? 'openrouter').trim(),
          llm_base_url: String(p.llm_base_url ?? current.llm_base_url).trim(),
          llm_model: String(p.llm_model ?? current.llm_model).trim(),
          backup_llm_model: String(p.backup_llm_model ?? current.backup_llm_model ?? '').trim(),
          wp_enabled: p.wp_enabled !== undefined ? Boolean(p.wp_enabled) : current.wp_enabled,
          wp_phone_number_id: String(p.wp_phone_number_id ?? current.wp_phone_number_id ?? '').trim(),
          wp_verify_token: String(p.wp_verify_token ?? current.wp_verify_token ?? '').trim(),
          wp_owner_number: p.wp_owner_number !== undefined ? normalizePhone(p.wp_owner_number) : current.wp_owner_number,
          wp_security_mode: ['owner_only', 'whitelist', 'public'].includes(p.wp_security_mode)
            ? p.wp_security_mode
            : current.wp_security_mode || 'public',
          wp_allowed_numbers: String(p.wp_allowed_numbers ?? current.wp_allowed_numbers ?? '').trim(),
          wp_blocked_numbers: String(p.wp_blocked_numbers ?? current.wp_blocked_numbers ?? '').trim(),
          updated_at: new Date().toISOString()
        };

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
        await logSecurityEvent('settings_updated', ip, `${session.username} updated settings`);
        return res.status(200).json({ ok: true });
      }

      if (action === 'block_number') {
        const num = normalizePhone(payload?.number);
        if (!num) return res.status(400).json({ error: 'Invalid phone number' });
        const settings = await getSettings();
        const list = (settings.wp_blocked_numbers || '').split(',').map(normalizePhone).filter(Boolean);
        if (!list.includes(num)) list.push(num);
        await sb.from('bot_settings').update({ wp_blocked_numbers: list.join(', ') }).eq('id', 1);
        await logSecurityEvent('wp_number_blocked', ip, `Blocked number ${num}`);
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
        await logSecurityEvent('chat_cleared', ip, `${session.username} cleared all chat history`);
        return res.status(200).json({ ok: true });
      }

      if (action === 'test_whatsapp') {
        const settings = await getSettings();
        const token = decryptSecret(settings.wp_access_token_enc);
        if (!settings.wp_owner_number) {
          return res.status(400).json({ error: 'Save your Owner WhatsApp Number first.' });
        }
        const tag = settings.show_ai_tag ? `\n\n_${settings.ai_reply_tag}_` : '';
        const testRes = await sendWhatsAppMessage(
          settings.wp_phone_number_id,
          token,
          settings.wp_owner_number,
          `✅ ${settings.bot_name || 'Personal Assistant'} is live and connected!${tag}`,
          settings
        );
        return res.status(200).json({ ok: true, queued: Boolean(testRes?.queued) });
      }

      return res.status(400).json({ error: 'Unknown action' });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Admin API Error:', err.message);
    return res.status(500).json({ error: err.message });
  }
};
