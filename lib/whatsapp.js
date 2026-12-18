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

async function getWahaModeAndUrl(settingsOverride = null) {
  let mode = settingsOverride?.waha_mode || '';
  let rawUrl = settingsOverride?.waha_url || '';
  if (!mode || rawUrl === undefined) {
    try {
      const sb = getSupabase();
      const { data } = await sb.from('bot_settings').select('waha_mode, waha_url').eq('id', 1).maybeSingle();
      if (data) {
        if (!mode) mode = data.waha_mode || 'bridge';
        if (!rawUrl) rawUrl = data.waha_url || '';
      }
    } catch {}
  }
  const finalMode = mode === 'direct' ? 'direct' : 'bridge';
  return { mode: finalMode, url: cleanTunnelUrl(rawUrl) };
}

async function getDynamicWahaUrl(settingsOverride = null) {
  const { mode, url } = await getWahaModeAndUrl(settingsOverride);
  if (mode === 'direct' && url) return url;
  return '';
}

async function queueWahaCommand(command, payload = {}) {
  const sb = getSupabase();
  const { error } = await sb.from('waha_commands').insert({
    command,
    payload,
    status: 'pending'
  });
  if (error) {
    throw new Error('Could not queue WhatsApp command in Supabase. Run the v3.5 SQL first. (' + error.message + ')');
  }
  return { ok: true, queued: true };
}

async function sendWhatsAppMessage(phoneNumberId, accessToken, toNumber, text, settingsOverride = null) {
  const cleanTo = String(toNumber || '').replace(/\D/g, '');
  if (!cleanTo) throw new Error('Recipient WhatsApp number is missing.');
  const safeText = String(text).slice(0, 4096);

  const { mode, url } = await getWahaModeAndUrl(settingsOverride);

  // 1. Optional Direct URL Mode (for future Render / Named Tunnel deployments)
  if (mode === 'direct' && url) {
    const apiKey = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();
    const res = await fetch(`${url}/api/sendText`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey
      },
      body: JSON.stringify({
        session: 'default',
        chatId: `${cleanTo}@c.us`,
        text: safeText
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`WAHA sendText error (${res.status}): ${errText}`);
    }
    return await res.json();
  }

  // 2. Default: Zero-Tunnel Supabase Bridge Mode (checks Meta only if Meta keys are explicitly set AND bridge has never connected)
  const sb = getSupabase();
  const { data: bridge } = await sb.from('waha_bridge_state').select('last_seen_at, status').eq('id', 1).maybeSingle();
  const hasMeta = Boolean(phoneNumberId && accessToken);

  if (bridge?.last_seen_at || !hasMeta) {
    const ageMs = bridge?.last_seen_at ? Date.now() - Date.parse(bridge.last_seen_at) : Infinity;
    if (ageMs > 90000 && hasMeta) {
      // Fall through to Meta Cloud API if bridge is offline and Meta is configured
    } else if (ageMs > 90000) {
      throw new Error('Your laptop Docker bridge is offline. Open Docker Desktop and run docker compose up -d in local-whatsapp-bridge.');
    } else {
      await queueWahaCommand('send_text', {
        chatId: `${cleanTo}@c.us`,
        phone: cleanTo,
        text: safeText
      });
      return { ok: true, queued: true, mode: 'bridge' };
    }
  }

  // 3. Fallback: Official Meta Cloud API
  if (!phoneNumberId || !accessToken) {
    throw new Error('Start your local Docker bridge (Zero-Tunnel Supabase mode) or add Meta Cloud API keys.');
  }

  const metaUrl = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`;
  const response = await fetch(metaUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: cleanTo,
      type: 'text',
      text: { body: safeText }
    })
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error?.message || `WhatsApp API error HTTP ${response.status}`);
  }
  return data;
}

async function sendOwnerAlert(settings, text) {
  try {
    if (!settings?.wp_owner_number) return false;
    const owner = String(settings.wp_owner_number).replace(/\D/g, '');
    if (!owner) return false;
    await queueWahaCommand('send_text', {
      chatId: `${owner}@c.us`,
      phone: owner,
      text: String(text).slice(0, 3500)
    });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  verifyWhatsAppSignature,
  cleanTunnelUrl,
  getWahaModeAndUrl,
  getDynamicWahaUrl,
  queueWahaCommand,
  sendWhatsAppMessage,
  sendOwnerAlert
};
