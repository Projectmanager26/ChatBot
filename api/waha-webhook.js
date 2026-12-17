const { getSettings } = require('../lib/supabase');
const { normalizePhone, logSecurityEvent } = require('../lib/security');
const { processIncomingMessage } = require('../lib/ai');

async function sendWahaText(chatId, text, session = 'default') {
  const baseUrl = (process.env.WAHA_URL || '').replace(/\/$/, '');
  const apiKey = process.env.WAHA_API_KEY || '';
  if (!baseUrl) throw new Error('WAHA_URL is missing in Vercel Environment Variables.');

  const res = await fetch(`${baseUrl}/api/sendText`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': apiKey
    },
    body: JSON.stringify({ session, chatId, text })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`WAHA sendText failed (${res.status}): ${errText}`);
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).json({ ok: true, message: 'WAHA webhook is active.' });
  }

  try {
    const { event, session = 'default', payload } = req.body || {};
    if (event !== 'message' || !payload) {
      return res.status(200).json({ status: 'ignored_event' });
    }

    // Ignore your own outgoing messages, group chats, and status updates
    const chatId = String(payload.from || '');
    if (payload.fromMe || chatId.endsWith('@g.us') || chatId === 'status@broadcast') {
      return res.status(200).json({ status: 'ignored_sender' });
    }

    const settings = await getSettings();
    if (!settings.wp_enabled) {
      return res.status(200).json({ status: 'wp_disabled' });
    }

    const sender = normalizePhone(chatId.split('@')[0]);
    const senderName = payload._data?.notifyName || sender;
    const owner = normalizePhone(settings.wp_owner_number);
    const allowedList = (settings.wp_allowed_numbers || '').split(',').map(normalizePhone).filter(Boolean);
    const blockedList = (settings.wp_blocked_numbers || '').split(',').map(normalizePhone).filter(Boolean);

    // Apply your dashboard's security mode (public / whitelist / owner_only)
    const isOwner = owner && sender === owner;
    const mode = settings.wp_security_mode || 'public';
    const isPermitted =
      mode === 'owner_only'
        ? isOwner
        : mode === 'whitelist'
        ? isOwner || allowedList.includes(sender)
        : !blockedList.includes(sender);

    if (!isPermitted) {
      await logSecurityEvent('wp_blocked', sender, `Blocked WAHA sender: ${senderName} (${sender})`);
      return res.status(200).json({ status: 'blocked_sender' });
    }

    const isNonText = Boolean(payload.hasMedia);
    const userText = String(payload.body || '').trim();

    const result = await processIncomingMessage({
      userText,
      channel: 'whatsapp',
      senderId: sender,
      senderName,
      isNonText,
      mediaType: payload.type || 'file'
    });

    const finalText =
      result.isAiReply && result.aiTag
        ? `${result.reply}\n\n_${result.aiTag}_`
        : result.reply;

    await sendWahaText(chatId, finalText, session);
    return res.status(200).json({ status: 'replied' });
  } catch (err) {
    console.error('WAHA Webhook Error:', err.message);
    return res.status(200).json({ error: err.message });
  }
};
