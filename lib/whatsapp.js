const crypto = require('crypto');

// Verify Meta X-Hub-Signature-256 so nobody can spoof WhatsApp webhook requests
function verifyWhatsAppSignature(rawBodyBuffer, signatureHeader, appSecret) {
  if (!appSecret) return true; // Enforced automatically as soon as App Secret is set in Admin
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

// Send message via Official WhatsApp Cloud API (Meta Graph API)
async function sendWhatsAppMessage(phoneNumberId, accessToken, toNumber, text) {
  if (!phoneNumberId || !accessToken || !toNumber) {
    throw new Error('WhatsApp Phone Number ID, Access Token, or recipient number is missing.');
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
      to: String(toNumber).replace(/\D/g, ''),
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
