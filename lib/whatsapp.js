const crypto = require('crypto');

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

async function sendWhatsAppMessage(phoneNumberId, accessToken, toNumber, text) {
  const cleanTo = String(toNumber || '').replace(/\D/g, '');
  if (!cleanTo) throw new Error('Recipient WhatsApp number is missing.');

  // If WAHA_URL is configured in Vercel, send via your personal WAHA bridge
  if (process.env.WAHA_URL) {
    const baseUrl = process.env.WAHA_URL.replace(/\/$/, '');
    const apiKey = process.env.WAHA_API_KEY || '';
    const res = await fetch(`${baseUrl}/api/sendText`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey
      },
      body: JSON.stringify({
        session: 'default',
        chatId: `${cleanTo}@c.us`,
        text: String(text).slice(0, 4096)
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`WAHA sendText error (${res.status}): ${errText}`);
    }
    return await res.json();
  }

  // Otherwise fall back to Official Meta Cloud API
  if (!phoneNumberId || !accessToken) {
    throw new Error('Set WAHA_URL in Vercel or configure Meta Phone Number ID & Access Token in Admin.');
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

module.exports = { verifyWhatsAppSignature, sendWhatsAppMessage };
