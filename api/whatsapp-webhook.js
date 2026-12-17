const { getSupabase, getSettings } = require('../lib/supabase');
const { decryptSecret, normalizePhone, logSecurityEvent, getClientIp } = require('../lib/security');
const { verifyWhatsAppSignature, sendWhatsAppMessage } = require('../lib/whatsapp');
const { processIncomingMessage, getBotStatus } = require('../lib/ai');

module.exports.config = {
  api: {
    bodyParser: false
  }
};

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

module.exports = async function handler(req, res) {
  try {
    const settings = await getSettings();

    // 1. Meta Webhook Verification (GET)
    if (req.method === 'GET') {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      const challenge = req.query['hub.challenge'];

      if (mode === 'subscribe' && settings.wp_verify_token && token === settings.wp_verify_token) {
        return res.status(200).send(challenge);
      }
      return res.status(403).send('Forbidden: Verify token mismatch');
    }

    // 2. Incoming WhatsApp Message (POST)
    if (req.method === 'POST') {
      const rawBody = await readRawBody(req);
      const appSecret = decryptSecret(settings.wp_app_secret_enc);
      const signature = req.headers['x-hub-signature-256'];

      if (!verifyWhatsAppSignature(rawBody, signature, appSecret)) {
        await logSecurityEvent('wp_invalid_sig', getClientIp(req), 'Rejected spoofed webhook signature');
        return res.status(403).json({ error: 'Invalid signature' });
      }

      if (!settings.wp_enabled) {
        return res.status(200).json({ status: 'wp_disabled' });
      }

      const body = JSON.parse(rawBody.toString('utf8'));
      const value = body.entry?.[0]?.changes?.[0]?.value;
      const msg = value?.messages?.[0];
      if (!msg) return res.status(200).json({ status: 'no_message' });

      const sender = normalizePhone(msg.from);
      const senderName = value?.contacts?.[0]?.profile?.name || sender;
      const owner = normalizePhone(settings.wp_owner_number);
      const allowedList = (settings.wp_allowed_numbers || '')
        .split(',')
        .map(normalizePhone)
        .filter(Boolean);
      const blockedList = (settings.wp_blocked_numbers || '')
        .split(',')
        .map(normalizePhone)
        .filter(Boolean);

      // 3. Access Control (Public by default so anyone can message, with blocklist/whitelist/owner-only options)
      const isOwner = owner && sender === owner;
      const isBlocked = blockedList.includes(sender);
      const mode = settings.wp_security_mode || 'public';
      let isPermitted = false;

      if (mode === 'owner_only') {
        isPermitted = isOwner;
      } else if (mode === 'whitelist') {
        isPermitted = isOwner || allowedList.includes(sender);
      } else {
        isPermitted = !isBlocked;
      }

      if (!isPermitted) {
        await logSecurityEvent('wp_blocked', sender, `Blocked WP sender: ${senderName} (${sender})`);
        return res.status(200).json({ status: 'blocked_sender' });
      }

      const accessToken = decryptSecret(settings.wp_access_token_enc);
      const phoneId = settings.wp_phone_number_id;

      // 4. Detect text vs non-text (image, video, audio, document, sticker, location, etc.)
      const isNonText = msg.type !== 'text';
      const userText = isNonText
        ? String(msg[msg.type]?.caption || '').trim()
        : String(msg.text?.body || '').trim();

      // 5. Owner-Only Secret WhatsApp Commands (/pause, /resume, /status)
      if (!isNonText && isOwner && userText.startsWith('/')) {
        const sb = getSupabase();
        const cmd = userText.toLowerCase();
        if (cmd === '/pause') {
          await sb.from('bot_settings').update({ bot_enabled: false }).eq('id', 1);
          await sendWhatsAppMessage(phoneId, accessToken, sender, '⏸️ Assistant paused.');
          return res.status(200).json({ status: 'paused' });
        }
        if (cmd === '/resume') {
          await sb.from('bot_settings').update({ bot_enabled: true }).eq('id', 1);
          await sendWhatsAppMessage(phoneId, accessToken, sender, '▶️ Assistant resumed.');
          return res.status(200).json({ status: 'resumed' });
        }
        if (cmd === '/status') {
          const st = getBotStatus(settings);
          await sendWhatsAppMessage(
            phoneId,
            accessToken,
            sender,
            `📊 Status: ${st.toUpperCase()}
Mode: ${mode}
Model: ${settings.llm_model}
Hours: ${settings.open_time}–${settings.close_time}`
          );
          return res.status(200).json({ status: 'sent_status' });
        }
      }

      // 6. Generate AI / FAQ / Schedule / Non-Text Reply
      const result = await processIncomingMessage({
        userText,
        channel: 'whatsapp',
        senderId: sender,
        senderName,
        isNonText,
        mediaType: msg.type
      });

      const finalWpText =
        result.isAiReply && result.aiTag
          ? `${result.reply}

_${result.aiTag}_`
          : result.reply;

      await sendWhatsAppMessage(phoneId, accessToken, sender, finalWpText);
      return res.status(200).json({ status: 'replied' });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('WhatsApp Webhook Error:', err.message);
    return res.status(200).json({ error: err.message });
  }
};
