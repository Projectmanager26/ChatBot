const crypto = require('crypto');
const { getSupabase } = require('./supabase');

function verifyWhatsAppSignature(rawBodyBuffer, signatureHeader, appSecret) {
  if (!appSecret) return true;
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const receivedHex = signatureHeader.slice(7);
  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(rawBodyBuffer)
    .digest('hex');
  const a = Buffer.from(receivedHex, 'utf8');
  const b = Buffer.from(expectedHex, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cleanTunnelUrl(raw) {
  let u = String(raw || '').trim();
  u = u.replace(/^\|+\s*|\s*\|+$/g, '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  u = u.replace(/\/(dashboard|api).*$/i, '').replace(/\/+$/, '');
  return u;
}

async function getDynamicWahaUrl(settingsOverride = null) {
  let raw = settingsOverride?.waha_url || '';
  if (!raw) {
    try {
      const sb = getSupabase();
      const { data } = await sb.from('bot_settings').select('waha_url').eq('id', 1).maybeSingle();
      if (data?.waha_url) raw = data.waha_url;
    } catch {}
  }
  if (!raw) raw = process.env.WAHA_URL || '';
  return cleanTunnelUrl(raw);
}

async function sendWhatsAppMessage(phoneNumberId, accessToken, toNumber, text, settingsOverride = null) {
  const cleanTo = String(toNumber || '').replace(/\D/g, '');
  if (!cleanTo) throw new Error('Recipient WhatsApp number is missing.');

  const wahaBase = await getDynamicWahaUrl(settingsOverride);
  if (wahaBase) {
    const apiKey = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();
    const res = await fetch(`${wahaBase}/api/sendText`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey
      },
      body: JSON.stringify({
        session: 'default',
        chatId: `${cleanTo}@c.us`,
        text: String(text).slice(0, 4096)
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`WAHA sendText error (${res.status}): ${errText}`);
    }
    return await res.json();
  }

  // Fallback to Official Meta Cloud API
  if (!phoneNumberId || !accessToken) {
    throw new Error('Save your Cloudflare Tunnel URL in WhatsApp Hub (or set Meta Cloud API keys).');
  }

  const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: cleanTo,
      type: 'text',
      text: { body: String(text).slice(0, 4096) }
    })
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error?.message || `WhatsApp API error HTTP ${response.status}`);
  }
  return data;
}

module.exports = {
  verifyWhatsAppSignature,
  cleanTunnelUrl,
  getDynamicWahaUrl,
  sendWhatsAppMessage
};
