const { getSupabase, getSettings } = require('../lib/supabase');
const { processIncomingMessage, getBotStatus } = require('../lib/ai');
const { getDynamicWahaUrl } = require('../lib/whatsapp');
const { normalizePhone, logSecurityEvent, getClientIp } = require('../lib/security');

async function resolvePhoneNumber(payload, wahaUrl, apiKey) {
  const rawFrom = String(payload?.from || '');
  // 1. Check direct alternate JID / senderPn fields from NOWEB payloads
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

  // 2. If already standard @c.us or @s.whatsapp.net
  if (rawFrom && !rawFrom.includes('@lid')) {
    return normalizePhone(rawFrom.split('@')[0]);
  }

  // 3. Query WAHA /api/default/lids/{lid} endpoint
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

async function sendWahaText(wahaUrl, apiKey, chatId, text) {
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
    const body = req.body || {};
    const payload = body.payload || body;
    const rawFrom = String(payload?.from || '');
    const text = String(payload?.body || '').trim();
    const isNonText = !text || Boolean(payload?.hasMedia);
    const mediaType = payload?.hasMedia ? (payload?._data?.messageType || 'media') : 'file';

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

    const wahaUrl = await getDynamicWahaUrl(settings);
    const apiKey = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();

    const phone = await resolvePhoneNumber(payload, wahaUrl, apiKey);
    const pushName = String(payload?._data?.pushName || payload?.notifyName || '').trim();
    const senderName = pushName || (phone ? `+${phone}` : rawFrom);

    const owner = normalizePhone(settings.wp_owner_number);
    const allowedList = (settings.wp_allowed_numbers || '').split(',').map(normalizePhone).filter(Boolean);
    const blockedList = (settings.wp_blocked_numbers || '').split(',').map(normalizePhone).filter(Boolean);

    const isOwner = Boolean(owner && phone === owner);
    const isBlocked = Boolean(phone && blockedList.includes(phone));
    const mode = settings.wp_security_mode || 'public';

    let isPermitted = false;
    if (mode === 'owner_only') {
      isPermitted = isOwner;
    } else if (mode === 'whitelist') {
      isPermitted = isOwner || (phone && allowedList.includes(phone));
    } else {
      isPermitted = !isBlocked;
    }

    if (!isPermitted) {
      await logSecurityEvent('wp_blocked', getClientIp(req), `Blocked WAHA sender: ${senderName} (${phone})`);
      return res.status(200).json({ ignored: 'blocked_sender' });
    }

    // Owner-only WhatsApp control commands
    if (!isNonText && isOwner && text.startsWith('/')) {
      const sb = getSupabase();
      const cmd = text.toLowerCase();
      if (cmd === '/pause') {
        await sb.from('bot_settings').update({ bot_enabled: false }).eq('id', 1);
        await sendWahaText(wahaUrl, apiKey, rawFrom, '⏸️ Assistant paused.');
        return res.status(200).json({ status: 'paused' });
      }
      if (cmd === '/resume') {
        await sb.from('bot_settings').update({ bot_enabled: true }).eq('id', 1);
        await sendWahaText(wahaUrl, apiKey, rawFrom, '▶️ Assistant resumed.');
        return res.status(200).json({ status: 'resumed' });
      }
      if (cmd === '/status') {
        const st = getBotStatus(settings);
        await sendWahaText(
          wahaUrl,
          apiKey,
          rawFrom,
          `📊 Status: ${st.toUpperCase()}\nMode: ${mode}\nModel: ${settings.llm_model}\nHours: ${settings.open_time}–${settings.close_time}`
        );
        return res.status(200).json({ status: 'sent_status' });
      }
    }

    // Generate reply via shared AI / FAQ / Schedule engine and save to chat_messages
    const result = await processIncomingMessage({
      userText: text,
      channel: 'whatsapp',
      senderId: phone || rawFrom,
      senderName,
      isNonText: !text,
      mediaType
    });

    const finalWpText =
      result.isAiReply && result.aiTag
        ? `${result.reply}\n\n_${result.aiTag}_`
        : result.reply;

    await sendWahaText(wahaUrl, apiKey, rawFrom, finalWpText);
    return res.status(200).json({ ok: true, phone, senderName });
  } catch (err) {
    console.error('WAHA Webhook Error:', err.message);
    return res.status(200).json({ error: err.message });
  }
};
