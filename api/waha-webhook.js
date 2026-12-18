const { getSupabase, getSettings } = require('../lib/supabase');
const { processIncomingMessage, getBotStatus, applyModeByKey, buildDailyDigestText } = require('../lib/ai');
const { getWahaModeAndUrl, sendOwnerAlert } = require('../lib/whatsapp');
const { normalizePhone, logSecurityEvent, getClientIp, verifyBridgeKey } = require('../lib/security');

async function resolvePhoneNumber(payload, wahaUrl, apiKey, bridgeResolvedPhone) {
  if (bridgeResolvedPhone) {
    const d = normalizePhone(String(bridgeResolvedPhone).split('@')[0]);
    if (d) return d;
  }

  const rawFrom = String(payload?.from || '');
  const candidates = [
    payload?._data?.key?.senderPn,
    payload?._data?.key?.remoteJidAlt,
    payload?.senderPn,
    payload?._data?.Info?.SenderAlt,
    payload?._data?.Info?.RecipientAlt
  ].filter(Boolean);

  for (const alt of candidates) {
    const str = String(alt);
    if (!str.includes('@lid')) {
      const digits = normalizePhone(str.split('@')[0]);
      if (digits) return digits;
    }
  }

  if (rawFrom && !rawFrom.includes('@lid')) {
    return normalizePhone(rawFrom.split('@')[0]);
  }

  if (wahaUrl && rawFrom) {
    try {
      const r = await fetch(`${wahaUrl}/api/default/lids/${encodeURIComponent(rawFrom)}`, {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(6000)
      });
      if (r.ok) {
        const d = await r.json();
        const pn = d?.pn || d?.phoneNumber || '';
        if (pn) {
          const digits = normalizePhone(String(pn).split('@')[0]);
          if (digits) return digits;
        }
      }
    } catch {}
  }

  return normalizePhone(rawFrom.split('@')[0]);
}

async function sendWahaTextDirect(wahaUrl, apiKey, chatId, text) {
  if (!wahaUrl || !chatId) return;
  await fetch(`${wahaUrl}/api/sendText`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey },
    body: JSON.stringify({
      session: 'default',
      chatId,
      text: String(text).slice(0, 4096)
    }),
    signal: AbortSignal.timeout(10000)
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const isBridgeCall = req.headers?.['x-bridge-mode'] === '1';
    if (isBridgeCall && !verifyBridgeKey(req)) {
      return res.status(401).json({ error: 'Unauthorized bridge key.' });
    }

    const body = req.body || {};
    const sb = getSupabase();

    // 1. Human Takeover event reported by waha-bridge (when owner manually types from phone)
    if (body.event === 'human_takeover') {
      const settings = await getSettings();
      if (!settings.human_takeover_enabled) {
        return res.status(200).json({ ok: true, ignored: 'takeover_disabled' });
      }
      const targetPhone = normalizePhone(body.resolvedPhone || String(body.chatId || '').split('@')[0]);
      if (!targetPhone) return res.status(200).json({ ignored: true });
      const mins = Math.max(1, Number(settings.human_takeover_minutes || 45));
      const untilIso = new Date(Date.now() + mins * 60 * 1000).toISOString();
      await sb.from('contact_profiles').upsert({
        sender_id: targetPhone,
        ai_muted_until: untilIso,
        updated_at: new Date().toISOString()
      });
      return res.status(200).json({ ok: true, mutedUntil: untilIso, senderId: targetPhone });
    }

    const payload = body.payload || body;
    const rawFrom = String(payload?.from || '');
    const text = String(payload?.body || '').trim();
    const hasMedia = Boolean(payload?.hasMedia || body.mediaBase64);
    const isNonText = !text || hasMedia;
    const mediaType = hasMedia ? (body.mediaType || payload?._data?.messageType || 'media') : 'file';

    // Ignore own messages, groups, status broadcasts, newsletters
    if (
      !rawFrom ||
      payload.fromMe ||
      rawFrom.includes('@g.us') ||
      rawFrom.includes('status@broadcast') ||
      rawFrom.includes('@newsletter')
    ) {
      return res.status(200).json({ ignored: true });
    }

    const settings = await getSettings();
    if (!settings.wp_enabled) {
      return res.status(200).json({ ignored: 'wp_disabled' });
    }

    const { mode: wahaMode, url: directWahaUrl } = await getWahaModeAndUrl(settings);
    const apiKey = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();

    const phone = await resolvePhoneNumber(
      payload,
      wahaMode === 'direct' ? directWahaUrl : '',
      apiKey,
      body.resolvedPhone || payload.resolvedPhone || ''
    );
    const pushName = String(payload?._data?.pushName || payload?.notifyName || body.pushName || '').trim();
    const senderName = pushName || (phone ? `+${phone}` : rawFrom);

    const owner = normalizePhone(settings.wp_owner_number);
    const allowedList = (settings.wp_allowed_numbers || '').split(',').map(normalizePhone).filter(Boolean);
    const blockedList = (settings.wp_blocked_numbers || '').split(',').map(normalizePhone).filter(Boolean);

    const isOwner = Boolean(owner && phone === owner);
    const isBlocked = Boolean(phone && blockedList.includes(phone));
    const secMode = settings.wp_security_mode || 'public';

    // Check if known contact (for 'known_only' mode & Storm Breaker)
    const { data: existingProfile } = await sb
      .from('contact_profiles')
      .select('sender_id')
      .eq('sender_id', phone || rawFrom)
      .maybeSingle();
    const isNewSender = !existingProfile;

    let isPermitted = false;
    if (secMode === 'owner_only') {
      isPermitted = isOwner;
    } else if (secMode === 'whitelist') {
      isPermitted = isOwner || (phone && allowedList.includes(phone));
    } else if (secMode === 'known_only') {
      isPermitted = isOwner || !isNewSender || (phone && allowedList.includes(phone));
    } else {
      isPermitted = !isBlocked;
    }

    if (!isPermitted) {
      await logSecurityEvent('wp_blocked', getClientIp(req), `Ignored WP sender (${secMode}): ${senderName} (${phone})`);
      return res.status(200).json({ ignored: 'blocked_sender' });
    }

    // Anti-Spam Storm Breaker (auto-pause if too many brand-new senders arrive in window)
    if (settings.storm_breaker_enabled && isNewSender && !isOwner) {
      const winMin = Math.max(1, Number(settings.storm_window_minutes || 10));
      const maxNew = Math.max(3, Number(settings.storm_max_new_senders || 10));
      const sinceIso = new Date(Date.now() - winMin * 60 * 1000).toISOString();
      const { count: recentNewCount } = await sb
        .from('contact_profiles')
        .select('*', { count: 'exact', head: true })
        .gte('updated_at', sinceIso);

      if ((recentNewCount || 0) >= maxNew) {
        await sb.from('bot_settings').update({ bot_enabled: false, updated_at: new Date().toISOString() }).eq('id', 1);
        await logSecurityEvent('STORM_BREAKER', getClientIp(req), `Auto-paused bot: ${recentNewCount} new senders in ${winMin}m`);
        if (settings.security_alert_to_owner) {
          await sendOwnerAlert(
            settings,
            `🛡️ *Anti-Spam Storm Breaker Triggered*: ${recentNewCount} new unknown numbers messaged within ${winMin} min. Bot auto-replies have been PAUSED to protect your WhatsApp account. Send /resume when ready.`
          );
        }
        return res.status(200).json({ ignored: 'storm_breaker_paused' });
      }
    }

    async function deliver(replyText, extra = {}) {
      if (!replyText) {
        return res.status(200).json({ ok: true, silent: true, phone, senderName, ...extra });
      }
      if (isBridgeCall) {
        return res.status(200).json({ ok: true, chatId: rawFrom, replyText, phone, senderName, ...extra });
      }
      if (wahaMode === 'direct' && directWahaUrl) {
        await sendWahaTextDirect(directWahaUrl, apiKey, rawFrom, replyText);
      }
      return res.status(200).json({ ok: true, phone, senderName, ...extra });
    }

    // Owner-Only Quick WhatsApp Commands (/pause, /resume, /status, /mode <key>, /digest)
    if (!hasMedia && isOwner && text.startsWith('/')) {
      const cmd = text.trim().toLowerCase();
      if (cmd === '/pause') {
        await sb.from('bot_settings').update({ bot_enabled: false }).eq('id', 1);
        return await deliver('⏸️ Assistant paused.', { skipDelay: true });
      }
      if (cmd === '/resume') {
        await sb.from('bot_settings').update({ bot_enabled: true }).eq('id', 1);
        return await deliver('▶️ Assistant resumed.', { skipDelay: true });
      }
      if (cmd === '/status') {
        const st = getBotStatus(settings);
        return await deliver(
          `📊 *Status*: ${st.toUpperCase()}\nMode: ${String(settings.active_mode || 'normal').toUpperCase()}\nAccess: ${secMode}\nModel: ${settings.llm_model}\nHours: ${settings.open_time}–${settings.close_time} (${settings.off_hours_mode || 'silent'})`,
          { skipDelay: true }
        );
      }
      if (cmd === '/digest') {
        const digest = await buildDailyDigestText(settings);
        return await deliver(digest, { skipDelay: true });
      }
      if (cmd.startsWith('/mode ')) {
        const targetKey = cmd.replace('/mode ', '').trim();
        const applied = await applyModeByKey(targetKey);
        if (applied) {
          return await deliver(`🎛️ Switched to mode *${applied.label}* (\`${applied.mode_key}\`).`, { skipDelay: true });
        }
        const { data: allModes } = await sb.from('bot_modes').select('mode_key');
        const list = (allModes || []).map(m => m.mode_key).join(', ');
        return await deliver(`❓ Unknown mode "${targetKey}". Available: ${list || 'normal, busy, exam, sleep'}`, { skipDelay: true });
      }
    }

    // Generate AI / FAQ / Guardrail reply
    const result = await processIncomingMessage({
      userText: text,
      channel: 'whatsapp',
      senderId: phone || rawFrom,
      senderName,
      isNonText,
      mediaType,
      mediaBase64: body.mediaBase64 || '',
      mediaMime: body.mediaMime || ''
    });

    // Urgent Keyword Alert to Owner WhatsApp
    if (result.isUrgent && settings.urgent_alerts_enabled && !isOwner) {
      await sendOwnerAlert(
        settings,
        `🚨 *Urgent WhatsApp Message*\nFrom: ${senderName} (+${phone})\nMessage: "${text.slice(0, 220)}"`
      );
    }

    if (result.silent || !result.reply) {
      return await deliver('', { reason: result.reason || 'silent' });
    }

    const finalWpText =
      result.isAiReply && result.aiTag
        ? `${result.reply}\n\n_${result.aiTag}_`
        : result.reply;

    return await deliver(finalWpText, { replySource: result.replySource || 'ai' });
  } catch (err) {
    console.error('WAHA Webhook Error:', err.message);
    return res.status(200).json({ error: err.message });
  }
};
