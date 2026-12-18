const { getSupabase, getSettings } = require('../lib/supabase');
const {
  getValidatedSession,
  hasPermission,
  encryptSecret,
  decryptSecret,
  maskSecret,
  getClientIp,
  logSecurityEvent,
  normalizePhone
} = require('../lib/security');
const { sendWhatsAppMessage, sendOwnerAlert } = require('../lib/whatsapp');
const { getTodayUsage, getBotStatus, applyModeByKey, buildDailyDigestText } = require('../lib/ai');

module.exports = async function handler(req, res) {
  const session = await getValidatedSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Unauthorized. Please log in.' });
  }
  const admin = session.role === 'admin';
  const sb = getSupabase();
  const ip = getClientIp(req);

  try {
    if (req.method === 'GET') {
      // Optional: Export full JSON config backup (Admin only, excludes encrypted secrets)
      if (req.query?.action === 'export_backup') {
        if (!admin) return res.status(403).json({ error: 'Admin access required.' });
        const settings = await getSettings();
        const [{ data: faqs }, { data: kbCards }, { data: modes }, { data: profiles }, { data: notifs }] = await Promise.all([
          sb.from('faqs').select('trigger_text, answer_text'),
          sb.from('knowledge_cards').select('title, keywords, content, is_active'),
          sb.from('bot_modes').select('mode_key, label, description, config'),
          sb.from('contact_profiles').select('sender_id, display_name, tag, custom_prompt, daily_limit_override, is_muted_forever, notes'),
          sb.from('scheduled_notifications').select('time_hhmm, message_text, send_to_whatsapp')
        ]);
        const cleanSettings = { ...settings };
        delete cleanSettings.llm_api_key_enc;
        delete cleanSettings.wp_access_token_enc;
        delete cleanSettings.wp_app_secret_enc;
        return res.status(200).json({
          version: '4.0',
          exportedAt: new Date().toISOString(),
          settings: cleanSettings,
          faqs: faqs || [],
          knowledge_cards: kbCards || [],
          bot_modes: modes || [],
          contact_profiles: profiles || [],
          scheduled_notifications: notifs || []
        });
      }

      // Optional: fetch full message thread for a specific contact
      if (req.query?.thread) {
        if (!hasPermission(session, 'view_chats')) {
          return res.status(403).json({ error: 'You do not have permission to view chats.' });
        }
        const senderId = String(req.query.thread);
        const channel = String(req.query.channel || 'whatsapp');
        const settings = await getSettings();
        const usage = await getTodayUsage(settings.timezone || 'Asia/Kolkata');
        const [{ data: msgs }, { data: profile }, { data: uUsage }] = await Promise.all([
          sb.from('chat_messages').select('*').eq('sender_id', senderId).eq('channel', channel).order('id', { ascending: true }).limit(150),
          sb.from('contact_profiles').select('*').eq('sender_id', senderId).maybeSingle(),
          sb.from('user_daily_usage').select('*').eq('usage_date', usage.today).eq('sender_id', senderId).maybeSingle()
        ]);
        return res.status(200).json({
          messages: msgs || [],
          profile: profile || null,
          todayUserUsage: uUsage || { ai_count: 0, faq_count: 0, media_count: 0 }
        });
      }

      const settings = await getSettings();
      const usage = await getTodayUsage(settings.timezone || 'Asia/Kolkata');

      const [
        { data: faqs },
        { data: kbCards },
        { data: modes },
        { data: notifications },
        { data: logs },
        { data: recentMsgs },
        { data: profiles },
        { data: userUsages },
        { count: totalMsgCount }
      ] = await Promise.all([
        sb.from('faqs').select('*').order('id', { ascending: false }),
        sb.from('knowledge_cards').select('*').order('id', { ascending: false }),
        sb.from('bot_modes').select('*').order('mode_key', { ascending: true }),
        admin ? sb.from('scheduled_notifications').select('*').order('id', { ascending: false }) : Promise.resolve({ data: [] }),
        admin ? sb.from('security_logs').select('*').order('id', { ascending: false }).limit(30) : Promise.resolve({ data: [] }),
        hasPermission(session, 'view_chats')
          ? sb.from('chat_messages').select('*').order('id', { ascending: false }).limit(350)
          : Promise.resolve({ data: [] }),
        sb.from('contact_profiles').select('*'),
        sb.from('user_daily_usage').select('*').eq('usage_date', usage.today),
        sb.from('chat_messages').select('*', { count: 'exact', head: true })
      ]);

      const profileMap = new Map((profiles || []).map(p => [p.sender_id, p]));
      const userUsageMap = new Map((userUsages || []).map(u => [u.sender_id, u]));

      const convoMap = new Map();
      for (const m of recentMsgs || []) {
        if (m.channel === 'system') continue;
        const key = `${m.channel}::${m.sender_id}`;
        const prof = profileMap.get(m.sender_id);
        const uu = userUsageMap.get(m.sender_id);
        if (!convoMap.has(key)) {
          convoMap.set(key, {
            channel: m.channel,
            sender_id: m.sender_id,
            sender_name: prof?.display_name || m.sender_name || m.sender_id,
            last_message: m.content,
            last_role: m.role,
            last_time: m.created_at,
            msg_count: 1,
            tag: prof?.tag || 'default',
            is_urgent: Boolean(prof?.is_urgent),
            is_muted_forever: Boolean(prof?.is_muted_forever),
            ai_muted_until: prof?.ai_muted_until || null,
            today_ai_count: Number(uu?.ai_count || 0),
            today_faq_count: Number(uu?.faq_count || 0),
            daily_limit_override: prof?.daily_limit_override ?? null,
            custom_prompt: prof?.custom_prompt || ''
          });
        } else {
          convoMap.get(key).msg_count += 1;
        }
      }
      const conversations = Array.from(convoMap.values());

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
            active_mode: settings.active_mode || 'normal',
            schedule_enabled: settings.schedule_enabled,
            open_time: settings.open_time,
            close_time: settings.close_time,
            max_daily_per_user: settings.max_daily_per_user ?? 15,
            ai_reply_tag: settings.ai_reply_tag,
            show_ai_tag: settings.show_ai_tag
          };

      return res.status(200).json({
        currentUser: session,
        settings: safeSettings,
        status: getBotStatus(settings),
        kpis: {
          totalMessages: totalMsgCount || 0,
          todayUsage: usage.count,
          todayFaqSaved: usage.faqCount,
          todayMediaUsed: usage.mediaCount,
          maxDailyMessages: settings.max_daily_messages,
          maxDailyPerUser: settings.max_daily_per_user ?? 15,
          activeContacts: conversations.length,
          urgentContacts: conversations.filter(c => c.is_urgent).length,
          currentModel: settings.llm_model,
          activeMode: settings.active_mode || 'normal'
        },
        conversations,
        faqs: faqs || [],
        knowledge_cards: kbCards || [],
        modes: modes || [],
        notifications: notifications || [],
        logs: logs || []
      });
    }

    if (req.method === 'POST') {
      const { action, payload } = req.body || {};

      // ---- Actions gated by Granular Permissions ----
      if (action === 'add_faq') {
        if (!hasPermission(session, 'edit_faqs')) return res.status(403).json({ error: 'Permission denied: edit_faqs required.' });
        const trigger = String(payload?.trigger || '').trim();
        const answer = String(payload?.answer || '').trim();
        if (!trigger || !answer) return res.status(400).json({ error: 'Trigger and answer required' });
        await sb.from('faqs').insert({ trigger_text: trigger, answer_text: answer });
        return res.status(200).json({ ok: true });
      }

      if (action === 'delete_faq') {
        if (!hasPermission(session, 'edit_faqs')) return res.status(403).json({ error: 'Permission denied: edit_faqs required.' });
        await sb.from('faqs').delete().eq('id', Number(payload?.id));
        return res.status(200).json({ ok: true });
      }

      if (action === 'send_manual_wp') {
        if (!hasPermission(session, 'manual_reply')) return res.status(403).json({ error: 'Permission denied: manual_reply required.' });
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
          ai_tag_used: '',
          reply_source: 'manual'
        });

        // Also trigger Human Takeover auto-mute when manually replying from dashboard
        if (settings.human_takeover_enabled) {
          const mins = Math.max(1, Number(settings.human_takeover_minutes || 45));
          const untilIso = new Date(Date.now() + mins * 60 * 1000).toISOString();
          await sb.from('contact_profiles').upsert({
            sender_id: to,
            display_name: payload?.sender_name || to,
            ai_muted_until: untilIso,
            is_urgent: false,
            updated_at: new Date().toISOString()
          });
        }
        return res.status(200).json({ ok: true, queued: Boolean(sendRes?.queued) });
      }

      if (action === 'toggle_bot_quick') {
        if (!hasPermission(session, 'toggle_bot')) return res.status(403).json({ error: 'Permission denied: toggle_bot required.' });
        await sb.from('bot_settings').update({ bot_enabled: Boolean(payload?.bot_enabled), updated_at: new Date().toISOString() }).eq('id', 1);
        await logSecurityEvent('bot_toggled', ip, `${session.username} set bot_enabled=${Boolean(payload?.bot_enabled)}`);
        return res.status(200).json({ ok: true });
      }

      // ---- Strictly Admin-Only Actions Below ----
      if (!admin) {
        return res.status(403).json({ error: 'Admin access required for this action.' });
      }

      if (action === 'save_settings') {
        const current = await getSettings();
        const p = payload || {};
        const openTime = String(p.open_time ?? current.open_time ?? '09:00');
        const closeTime = String(p.close_time ?? current.close_time ?? '22:00');
        const clampInt = (v, fb, min, max) => {
          const n = Number(v ?? fb);
          if (Number.isNaN(n)) return fb;
          return Math.min(max, Math.max(min, Math.round(n)));
        };

        const delayMin = clampInt(p.reply_delay_min_sec, current.reply_delay_min_sec ?? 4, 0, 120);
        const delayMax = Math.max(delayMin, clampInt(p.reply_delay_max_sec, current.reply_delay_max_sec ?? 8, 0, 180));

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
          max_daily_messages: clampInt(p.max_daily_messages, current.max_daily_messages ?? 100, 1, 10000),
          max_tokens: clampInt(p.max_tokens, current.max_tokens ?? 300, 50, 4096),
          history_window: clampInt(p.history_window, current.history_window ?? 6, 1, 30),
          llm_provider: String(p.llm_provider ?? current.llm_provider ?? 'gemini').trim(),
          llm_base_url: String(p.llm_base_url ?? current.llm_base_url).trim(),
          llm_model: String(p.llm_model ?? current.llm_model).trim(),
          backup_llm_model: String(p.backup_llm_model ?? current.backup_llm_model ?? '').trim(),

          wp_enabled: p.wp_enabled !== undefined ? Boolean(p.wp_enabled) : current.wp_enabled,
          wp_phone_number_id: String(p.wp_phone_number_id ?? current.wp_phone_number_id ?? '').trim(),
          wp_verify_token: String(p.wp_verify_token ?? current.wp_verify_token ?? '').trim(),
          wp_owner_number: p.wp_owner_number !== undefined ? normalizePhone(p.wp_owner_number) : current.wp_owner_number,
          wp_security_mode: ['owner_only', 'whitelist', 'known_only', 'public'].includes(p.wp_security_mode)
            ? p.wp_security_mode
            : current.wp_security_mode || 'public',
          wp_allowed_numbers: String(p.wp_allowed_numbers ?? current.wp_allowed_numbers ?? '').trim(),
          wp_blocked_numbers: String(p.wp_blocked_numbers ?? current.wp_blocked_numbers ?? '').trim(),

          // Phase 1 Dynamic Limits, Silent Mode, Delays & Human Takeover
          off_hours_mode: ['silent', 'once', 'always'].includes(p.off_hours_mode) ? p.off_hours_mode : (current.off_hours_mode || 'silent'),
          off_hours_cooldown_hours: clampInt(p.off_hours_cooldown_hours, current.off_hours_cooldown_hours ?? 12, 1, 168),
          paused_mode: ['silent', 'reply'].includes(p.paused_mode) ? p.paused_mode : (current.paused_mode || 'silent'),
          max_daily_per_user: clampInt(p.max_daily_per_user, current.max_daily_per_user ?? 15, 0, 5000),
          burst_limit_count: clampInt(p.burst_limit_count, current.burst_limit_count ?? 3, 0, 100),
          burst_window_minutes: clampInt(p.burst_window_minutes, current.burst_window_minutes ?? 5, 1, 120),
          limit_reached_mode: ['silent', 'once', 'always'].includes(p.limit_reached_mode) ? p.limit_reached_mode : (current.limit_reached_mode || 'silent'),
          limit_reached_reply: String(p.limit_reached_reply ?? current.limit_reached_reply ?? 'Daily AI chat limit reached for today.'),
          faq_counts_toward_limit: p.faq_counts_toward_limit !== undefined ? Boolean(p.faq_counts_toward_limit) : Boolean(current.faq_counts_toward_limit),
          vip_numbers: String(p.vip_numbers ?? current.vip_numbers ?? '').trim(),
          ignored_numbers: String(p.ignored_numbers ?? current.ignored_numbers ?? '').trim(),
          debounce_seconds: clampInt(p.debounce_seconds, current.debounce_seconds ?? 6, 0, 60),
          reply_delay_min_sec: delayMin,
          reply_delay_max_sec: delayMax,
          same_chat_cooldown_sec: clampInt(p.same_chat_cooldown_sec, current.same_chat_cooldown_sec ?? 15, 0, 600),
          global_reply_gap_sec: clampInt(p.global_reply_gap_sec, current.global_reply_gap_sec ?? 4, 0, 120),
          typing_indicator_enabled: p.typing_indicator_enabled !== undefined ? Boolean(p.typing_indicator_enabled) : (current.typing_indicator_enabled !== false),
          mark_seen_enabled: p.mark_seen_enabled !== undefined ? Boolean(p.mark_seen_enabled) : (current.mark_seen_enabled !== false),
          stale_message_max_age_sec: clampInt(p.stale_message_max_age_sec, current.stale_message_max_age_sec ?? 120, 0, 3600),
          human_takeover_enabled: p.human_takeover_enabled !== undefined ? Boolean(p.human_takeover_enabled) : (current.human_takeover_enabled !== false),
          human_takeover_minutes: clampInt(p.human_takeover_minutes, current.human_takeover_minutes ?? 45, 1, 1440),

          // Phase 1 & 2 Security, Privacy & Pro Controls
          login_max_attempts: clampInt(p.login_max_attempts, current.login_max_attempts ?? 5, 2, 20),
          login_lockout_minutes: clampInt(p.login_lockout_minutes, current.login_lockout_minutes ?? 15, 1, 1440),
          pii_masking_enabled: p.pii_masking_enabled !== undefined ? Boolean(p.pii_masking_enabled) : (current.pii_masking_enabled !== false),
          prompt_injection_guard: p.prompt_injection_guard !== undefined ? Boolean(p.prompt_injection_guard) : (current.prompt_injection_guard !== false),
          blocked_topics: String(p.blocked_topics ?? current.blocked_topics ?? '').trim(),
          retention_days: clampInt(p.retention_days, current.retention_days ?? 0, 0, 3650),
          storm_breaker_enabled: p.storm_breaker_enabled !== undefined ? Boolean(p.storm_breaker_enabled) : (current.storm_breaker_enabled !== false),
          storm_max_new_senders: clampInt(p.storm_max_new_senders, current.storm_max_new_senders ?? 10, 3, 200),
          storm_window_minutes: clampInt(p.storm_window_minutes, current.storm_window_minutes ?? 10, 1, 120),
          security_alert_to_owner: p.security_alert_to_owner !== undefined ? Boolean(p.security_alert_to_owner) : (current.security_alert_to_owner !== false),
          urgent_keywords: String(p.urgent_keywords ?? current.urgent_keywords ?? 'urgent, emergency, call me, asap').trim(),
          urgent_alerts_enabled: p.urgent_alerts_enabled !== undefined ? Boolean(p.urgent_alerts_enabled) : (current.urgent_alerts_enabled !== false),
          daily_digest_enabled: p.daily_digest_enabled !== undefined ? Boolean(p.daily_digest_enabled) : Boolean(current.daily_digest_enabled),
          daily_digest_time: String(p.daily_digest_time ?? current.daily_digest_time ?? '22:00').trim(),
          media_ai_enabled: p.media_ai_enabled !== undefined ? Boolean(p.media_ai_enabled) : Boolean(current.media_ai_enabled),
          media_ai_daily_limit: clampInt(p.media_ai_daily_limit, current.media_ai_daily_limit ?? 10, 1, 500),
          updated_at: new Date().toISOString()
        };

        if (p.llm_api_key && p.llm_api_key.trim()) updateData.llm_api_key_enc = encryptSecret(p.llm_api_key.trim());
        if (p.wp_access_token && p.wp_access_token.trim()) updateData.wp_access_token_enc = encryptSecret(p.wp_access_token.trim());
        if (p.wp_app_secret && p.wp_app_secret.trim()) updateData.wp_app_secret_enc = encryptSecret(p.wp_app_secret.trim());

        const { error } = await sb.from('bot_settings').update(updateData).eq('id', 1);
        if (error) throw error;
        const changedKeys = Object.keys(p).filter(k => !k.includes('key') && !k.includes('token') && !k.includes('secret')).slice(0, 6).join(', ');
        await logSecurityEvent('settings_updated', ip, `${session.username} updated: ${changedKeys || 'settings'}`);
        return res.status(200).json({ ok: true });
      }

      // ---- Contact Profile Management (Tags, Mute, Takeover Resume, Custom Limit, Urgent Clear) ----
      if (action === 'update_contact') {
        const senderId = String(payload?.sender_id || '').trim();
        if (!senderId) return res.status(400).json({ error: 'sender_id required' });
        const patch = {
          sender_id: senderId,
          updated_at: new Date().toISOString()
        };
        if (payload.display_name !== undefined) patch.display_name = String(payload.display_name).trim();
        if (payload.tag !== undefined) patch.tag = String(payload.tag || 'default');
        if (payload.custom_prompt !== undefined) patch.custom_prompt = String(payload.custom_prompt || '');
        if (payload.daily_limit_override !== undefined) {
          patch.daily_limit_override = payload.daily_limit_override === '' || payload.daily_limit_override === null
            ? null
            : Number(payload.daily_limit_override);
        }
        if (payload.is_muted_forever !== undefined) patch.is_muted_forever = Boolean(payload.is_muted_forever);
        if (payload.is_urgent !== undefined) patch.is_urgent = Boolean(payload.is_urgent);
        if (payload.mute_minutes !== undefined) {
          const mins = Number(payload.mute_minutes);
          patch.ai_muted_until = mins > 0 ? new Date(Date.now() + mins * 60 * 1000).toISOString() : null;
        }
        await sb.from('contact_profiles').upsert(patch);
        return res.status(200).json({ ok: true });
      }

      if (action === 'reset_user_usage') {
        const senderId = String(payload?.sender_id || '').trim();
        if (!senderId) return res.status(400).json({ error: 'sender_id required' });
        const settings = await getSettings();
        const usage = await getTodayUsage(settings.timezone || 'Asia/Kolkata');
        await sb.from('user_daily_usage').delete().eq('usage_date', usage.today).eq('sender_id', senderId);
        await sb.from('contact_profiles').update({ last_limit_notice_date: '' }).eq('sender_id', senderId);
        return res.status(200).json({ ok: true });
      }

      // ---- Knowledge Base Cards ----
      if (action === 'add_kb') {
        const title = String(payload?.title || '').trim();
        const keywords = String(payload?.keywords || '').trim();
        const content = String(payload?.content || '').trim();
        if (!title || !keywords || !content) return res.status(400).json({ error: 'Title, keywords, and content are required.' });
        await sb.from('knowledge_cards').insert({ title, keywords, content, is_active: true });
        return res.status(200).json({ ok: true });
      }

      if (action === 'toggle_kb') {
        await sb.from('knowledge_cards').update({ is_active: Boolean(payload?.is_active) }).eq('id', Number(payload?.id));
        return res.status(200).json({ ok: true });
      }

      if (action === 'delete_kb') {
        await sb.from('knowledge_cards').delete().eq('id', Number(payload?.id));
        return res.status(200).json({ ok: true });
      }

      // ---- One-Click Dynamic Modes ----
      if (action === 'activate_mode') {
        const key = String(payload?.mode_key || '').trim();
        const applied = await applyModeByKey(key);
        if (!applied) return res.status(404).json({ error: 'Mode not found.' });
        await logSecurityEvent('mode_switched', ip, `${session.username} switched mode to ${applied.label}`);
        return res.status(200).json({ ok: true, mode: applied });
      }

      if (action === 'save_mode') {
        const key = String(payload?.mode_key || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        const label = String(payload?.label || '').trim();
        if (!key || !label) return res.status(400).json({ error: 'Mode key and label are required.' });
        await sb.from('bot_modes').upsert({
          mode_key: key,
          label,
          description: String(payload?.description || '').trim(),
          config: payload?.config && typeof payload.config === 'object' ? payload.config : {},
          updated_at: new Date().toISOString()
        });
        return res.status(200).json({ ok: true });
      }

      if (action === 'delete_mode') {
        const key = String(payload?.mode_key || '').trim();
        if (key === 'normal') return res.status(400).json({ error: 'Cannot delete the default normal mode.' });
        await sb.from('bot_modes').delete().eq('mode_key', key);
        return res.status(200).json({ ok: true });
      }

      // ---- Security Actions: Log Out All Devices, Clear Lockouts, Send Digest Now, Import Backup ----
      if (action === 'revoke_all_sessions') {
        const current = await getSettings();
        const nextVer = Number(current.session_version || 1) + 1;
        await sb.from('bot_settings').update({ session_version: nextVer }).eq('id', 1);
        await logSecurityEvent('SESSIONS_REVOKED', ip, `${session.username} logged out all devices (v${nextVer})`);
        return res.status(200).json({ ok: true });
      }

      if (action === 'send_digest_now') {
        const settings = await getSettings();
        if (!settings.wp_owner_number) return res.status(400).json({ error: 'Save your Owner WhatsApp Number first.' });
        const digest = await buildDailyDigestText(settings);
        await sendOwnerAlert(settings, digest);
        return res.status(200).json({ ok: true, digest });
      }

      if (action === 'import_backup') {
        const b = payload || {};
        if (b.settings && typeof b.settings === 'object') {
          const safe = { ...b.settings };
          delete safe.id;
          delete safe.llm_api_key_enc;
          delete safe.wp_access_token_enc;
          delete safe.wp_app_secret_enc;
          delete safe.session_version;
          safe.updated_at = new Date().toISOString();
          await sb.from('bot_settings').update(safe).eq('id', 1);
        }
        if (Array.isArray(b.faqs) && b.faqs.length) {
          await sb.from('faqs').delete().neq('id', 0);
          await sb.from('faqs').insert(b.faqs.map(f => ({ trigger_text: f.trigger_text, answer_text: f.answer_text })));
        }
        if (Array.isArray(b.knowledge_cards) && b.knowledge_cards.length) {
          await sb.from('knowledge_cards').delete().neq('id', 0);
          await sb.from('knowledge_cards').insert(b.knowledge_cards.map(c => ({ title: c.title, keywords: c.keywords, content: c.content, is_active: c.is_active !== false })));
        }
        if (Array.isArray(b.bot_modes) && b.bot_modes.length) {
          for (const m of b.bot_modes) {
            if (m.mode_key && m.label) {
              await sb.from('bot_modes').upsert({ mode_key: m.mode_key, label: m.label, description: m.description || '', config: m.config || {} });
            }
          }
        }
        await logSecurityEvent('BACKUP_IMPORTED', ip, `${session.username} imported configuration backup`);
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
        await sb.from('scheduled_notifications').insert({ time_hhmm: time, message_text: message, send_to_whatsapp: sendToWp });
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
        if (!settings.wp_owner_number) return res.status(400).json({ error: 'Save your Owner WhatsApp Number first.' });
        const tag = settings.show_ai_tag ? `\n\n_${settings.ai_reply_tag}_` : '';
        const testRes = await sendWhatsAppMessage(
          settings.wp_phone_number_id,
          token,
          settings.wp_owner_number,
          `✅ ${settings.bot_name || 'Personal Assistant'} v4.0 is live and connected!${tag}`,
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
