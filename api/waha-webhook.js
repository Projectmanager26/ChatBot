const { getSupabase } = require('../lib/supabase');
const { generateReply } = require('../lib/ai');
const { logSecurityEvent } = require('../lib/security');

async function getWahaBaseUrl(settings) {
  const url = (settings?.waha_url || process.env.WAHA_URL || '').trim().replace(/\/$/, '');
  return url;
}

async function resolvePhoneNumber(payload, wahaUrl, apiKey) {
  const rawFrom = String(payload?.from || '');
  // 1. Check NOWEB direct senderPn or remoteJidAlt fields first
  const alt = payload?._data?.key?.senderPn || payload?._data?.key?.remoteJidAlt || '';
  if (alt && !alt.includes('@lid')) {
    return alt.split('@')[0].replace(/\D/g, '');
  }
  // 2. If already standard @c.us / @s.whatsapp.net
  if (!rawFrom.includes('@lid')) {
    return rawFrom.split('@')[0].replace(/\D/g, '');
  }
  // 3. Query WAHA /api/default/lids/{lid} endpoint
  if (wahaUrl) {
    try {
      const r = await fetch(`${wahaUrl}/api/default/lids/${encodeURIComponent(rawFrom)}`, {
        headers: { 'X-Api-Key': apiKey }
      });
      if (r.ok) {
        const d = await r.json();
        if (d?.pn) return String(d.pn).split('@')[0].replace(/\D/g, '');
      }
    } catch {}
  }
  return rawFrom.split('@')[0].replace(/\D/g, '');
}

async function sendWahaText(wahaUrl, apiKey, chatId, text) {
  if (!wahaUrl) return;
  await fetch(`${wahaUrl}/api/sendText`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey },
    body: JSON.stringify({ session: 'default', chatId, text })
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const body = req.body || {};
    const payload = body.payload || body;
    const rawFrom = String(payload?.from || '');
    const text = String(payload?.body || '').trim();

    // Ignore own messages, groups, status broadcasts, empty messages
    if (!rawFrom || payload.fromMe || rawFrom.includes('@g.us') || rawFrom.includes('status@broadcast')) {
      return res.status(200).json({ ignored: true });
    }

    const supabase = getSupabase();
    const { data: settings } = await supabase.from('bot_settings').select('*').eq('id', 1).single();
    if (!settings || !settings.whatsapp_enabled) {
      return res.status(200).json({ ignored: 'whatsapp_disabled' });
    }

    const wahaUrl = await getWahaBaseUrl(settings);
    const apiKey = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();

    const phone = await resolvePhoneNumber(payload, wahaUrl, apiKey);
    const contactName = String(payload?._data?.pushName || payload?.notifyName || '').trim();
    const userId = `wp:${phone}`;

    // Blocklist / Whitelist check
    const blocked = (settings.blocked_numbers || '').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);
    if (blocked.includes(phone)) {
      await logSecurityEvent('BLOCKED_WP', `Ignored blocked number ${phone}`);
      return res.status(200).json({ ignored: 'blocked' });
    }
    if (settings.whatsapp_access_mode === 'whitelist') {
      const allowed = (settings.allowed_numbers || '').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);
      if (!allowed.includes(phone)) return res.status(200).json({ ignored: 'not_whitelisted' });
    }

    // Save incoming message with contact name in metadata/user_id
    await supabase.from('chat_messages').insert({
      user_id: userId,
      role: 'user',
      content: text || '[Non-text message]',
      channel: 'whatsapp',
      contact_name: contactName || phone
    }).catch(async () => {
      // Fallback if contact_name column doesn't exist
      await supabase.from('chat_messages').insert({
        user_id: userId,
        role: 'user',
        content: text || '[Non-text message]',
        channel: 'whatsapp'
      });
    });

    if (!text) {
      const nonText = settings.non_text_reply || 'Sorry, I can only read text messages right now.';
      await sendWahaText(wahaUrl, apiKey, rawFrom, nonText);
      return res.status(200).json({ ok: true });
    }

    const reply = await generateReply(userId, text, settings);
    const finalReply = settings.show_ai_tag && settings.ai_reply_tag
      ? `${reply}\n\n_${settings.ai_reply_tag}_`
      : reply;

    await supabase.from('chat_messages').insert({
      user_id: userId,
      role: 'assistant',
      content: finalReply,
      channel: 'whatsapp'
    });

    await sendWahaText(wahaUrl, apiKey, rawFrom, finalReply);
    return res.status(200).json({ ok: true, phone, contactName });
  } catch (err) {
    return res.status(200).json({ error: err.message });
  }
};
