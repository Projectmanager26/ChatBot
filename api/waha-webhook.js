const { getSupabase, getSettings } = require('../lib/supabase');
const { processIncomingMessage, getBotStatus } = require('../lib/ai');
const { getWahaModeAndUrl } = require('../lib/whatsapp');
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

    let isPermitted = false;
    if (secMode === 'owner_only') {
      isPermitted = isOwner;
    } else if (secMode === 'whitelist') {
      isPermitted = isOwner || (phone && allowedList.includes(phone));
    } else {
      isPermitted = !isBlocked;
    }

    if (!isPermitted) {
      await logSecurityEvent('wp_blocked', getClientIp(req), `Blocked WAHA sender: ${senderName} (${phone})`);
      return res.status(200).json({ ignored: 'blocked_sender' });
    }

    async function deliver(replyText) {
      if (isBridgeCall) {
        return res.status(200).json({ ok: true, chatId: rawFrom, replyText, phone, senderName });
      }
      if (wahaMode === 'direct' && directWahaUrl) {
        await sendWahaTextDirect(directWahaUrl, apiKey, rawFrom, replyText);
      }
      return res.status(200).json({ ok: true, phone, senderName });
    }

    // Owner-only WhatsApp control commands
    if (!isNonText && isOwner && text.startsWith('/')) {
      const sb = getSupabase();
      const cmd = text.toLowerCase();
      if (cmd === '/pause') {
        await sb.from('bot_settings').update({ bot_enabled: false }).eq('id', 1);
        return await deliver('⏸️ Assistant paused.');
      }
      if (cmd === '/resume') {
        await sb.from('bot_settings').update({ bot_enabled: true }).eq('id', 1);
        return await deliver('▶️ Assistant resumed.');
      }
      if (cmd === '/status') {
        const st = getBotStatus(settings);
        return await deliver(
          `📊 Status: ${st.toUpperCase()}\nMode: ${secMode}\nModel: ${settings.llm_model}\nHours: ${settings.open_time}–${settings.close_time}`
        );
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

    return await deliver(finalWpText);
  } catch (err) {
    console.error('WAHA Webhook Error:', err.message);
    return res.status(200).json({ error: err.message });
  }
};
