const { getSupabase } = require('../lib/supabase');
const { isSuperAdmin } = require('../lib/security');

async function getWahaConfig() {
  let baseUrl = '';
  try {
    const supabase = getSupabase();
    const { data } = await supabase.from('bot_settings').select('waha_url').eq('id', 1).maybeSingle();
    if (data && data.waha_url) baseUrl = data.waha_url.trim();
  } catch {}
  if (!baseUrl) baseUrl = (process.env.WAHA_URL || '').trim();
  baseUrl = baseUrl.replace(/\/$/, '');
  const apiKey = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();
  return { baseUrl, apiKey };
}

async function wahaFetch(path, options = {}) {
  const { baseUrl, apiKey } = await getWahaConfig();
  if (!baseUrl) throw new Error('Tunnel URL is not set yet. Paste your trycloudflare.com URL above and click Save.');
  const headers = { 'X-Api-Key': apiKey, ...(options.headers || {}) };
  return fetch(`${baseUrl}${path}`, { ...options, headers });
}

module.exports = async function handler(req, res) {
  if (!isSuperAdmin(req)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  try {
    if (req.method === 'POST' && req.body?.action === 'save_url') {
      const cleanUrl = String(req.body.waha_url || '').trim().replace(/\/$/, '');
      const supabase = getSupabase();
      const { error } = await supabase.from('bot_settings').update({ waha_url: cleanUrl }).eq('id', 1);
      if (error) throw error;
      return res.status(200).json({ ok: true, waha_url: cleanUrl });
    }

    const { baseUrl } = await getWahaConfig();
    if (!baseUrl) {
      return res.status(200).json({
        configured: false,
        waha_url: '',
        status: 'NOT_CONFIGURED',
        message: 'Paste your trycloudflare.com URL above and click Save Tunnel URL.'
      });
    }

    if (req.method === 'GET') {
      const action = req.query?.action || 'status';
      if (action === 'status') {
        const r = await wahaFetch('/api/sessions/default');
        if (r.status === 404) {
          return res.status(200).json({ configured: true, waha_url: baseUrl, status: 'STOPPED', me: null });
        }
        const data = await r.json();
        return res.status(200).json({ configured: true, waha_url: baseUrl, status: data.status || 'STOPPED', me: data.me || null });
      }
      if (action === 'qr') {
        const r = await wahaFetch('/api/default/auth/qr', { headers: { Accept: 'image/png' } });
        if (!r.ok) {
          return res.status(200).json({ ok: false, error: `QR not ready yet (HTTP ${r.status}). Click Start & Get QR, wait 5s, then Refresh.` });
        }
        const b64 = Buffer.from(await r.arrayBuffer()).toString('base64');
        return res.status(200).json({ ok: true, qrDataUrl: `data:image/png;base64,${b64}` });
      }
    }

    if (req.method === 'POST') {
      const { action } = req.body || {};
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const webhookUrl = `${proto}://${host}/api/waha-webhook`;

      if (action === 'start') {
        const r = await wahaFetch('/api/sessions/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'default', config: { webhooks: [{ url: webhookUrl, events: ['message'] }] } })
        });
        const data = await r.json().catch(() => ({}));
        return res.status(200).json({ ok: r.ok, status: data.status || 'STARTING', data });
      }
      if (action === 'logout') {
        await wahaFetch('/api/sessions/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'default' })
        });
        return res.status(200).json({ ok: true, status: 'STOPPED' });
      }
    }

    return res.status(400).json({ error: 'Invalid action' });
  } catch (err) {
    return res.status(200).json({
      configured: true,
      status: 'UNREACHABLE',
      error: `Cannot reach WAHA tunnel (${err.message}). Check Docker and update the Tunnel URL above.`
    });
  }
};
