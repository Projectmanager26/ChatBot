const { getSupabase } = require('../lib/supabase');
const { isSuperAdmin } = require('../lib/security');
const { cleanTunnelUrl, getDynamicWahaUrl } = require('../lib/whatsapp');

function explainFetchError(err) {
  const code = err?.cause?.code || err?.code || '';
  const msg = String(err?.message || '');
  if (code === 'ENOTFOUND' || msg.includes('ENOTFOUND')) {
    return 'Tunnel link not found (DNS expired or wrong URL). Restart waha-tunnel in Docker, wait 20 seconds, and paste the new URL.';
  }
  if (code === 'ECONNREFUSED') {
    return 'Connection refused by tunnel. Make sure the waha Docker container is running.';
  }
  if (err?.name === 'TimeoutError' || code === 'ETIMEDOUT' || msg.includes('timeout')) {
    return 'Tunnel timed out. Check your laptop internet and restart waha-tunnel.';
  }
  return `Cannot reach WAHA tunnel (${code || msg}). Check Docker and update the Tunnel URL above.`;
}

async function getWahaConfig() {
  const baseUrl = await getDynamicWahaUrl();
  const apiKey = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();
  return { baseUrl, apiKey };
}

async function wahaFetch(path, options = {}, overrideUrl = '') {
  const { baseUrl, apiKey } = await getWahaConfig();
  const targetBase = overrideUrl ? cleanTunnelUrl(overrideUrl) : baseUrl;
  if (!targetBase) {
    throw new Error('Tunnel URL is not set yet. Paste your trycloudflare.com URL above and click Save URL.');
  }
  const headers = { 'X-Api-Key': apiKey, ...(options.headers || {}) };
  return fetch(`${targetBase}${path}`, {
    ...options,
    headers,
    signal: AbortSignal.timeout(9000)
  });
}

module.exports = async function handler(req, res) {
  if (!isSuperAdmin(req)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  try {
    if (req.method === 'POST' && req.body?.action === 'save_url') {
      const cleanUrl = cleanTunnelUrl(req.body.waha_url || '');
      if (cleanUrl && !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(cleanUrl)) {
        return res.status(400).json({ error: 'Enter a valid base URL like https://abc-xyz.trycloudflare.com (no spaces or | symbols).' });
      }
      const supabase = getSupabase();
      const { error } = await supabase.from('bot_settings').update({ waha_url: cleanUrl }).eq('id', 1);
      if (error) {
        return res.status(500).json({
          error: 'Could not save waha_url in Supabase. Run supabase_schema.sql in Supabase SQL Editor first. (' + error.message + ')'
        });
      }
      return res.status(200).json({ ok: true, waha_url: cleanUrl });
    }

    const { baseUrl } = await getWahaConfig();
    if (!baseUrl) {
      return res.status(200).json({
        configured: false,
        waha_url: '',
        status: 'NOT_CONFIGURED',
        message: 'Paste your trycloudflare.com URL above and click Save URL.'
      });
    }

    if (req.method === 'GET') {
      const action = req.query?.action || 'status';
      if (action === 'status') {
        const r = await wahaFetch('/api/sessions/default');
        if (r.status === 401) {
          return res.status(200).json({
            configured: true,
            waha_url: baseUrl,
            status: 'AUTH_ERROR',
            error: 'WAHA rejected API key (HTTP 401). Check that WAHA_API_KEY matches docker-compose.yml.'
          });
        }
        if (r.status === 404) {
          return res.status(200).json({ configured: true, waha_url: baseUrl, status: 'STOPPED', me: null });
        }
        if (!r.ok) {
          return res.status(200).json({
            configured: true,
            waha_url: baseUrl,
            status: 'UNREACHABLE',
            error: `Tunnel returned HTTP ${r.status}. Wait 10 seconds or restart waha-tunnel.`
          });
        }
        const data = await r.json();
        return res.status(200).json({
          configured: true,
          waha_url: baseUrl,
          status: data.status || 'STOPPED',
          me: data.me || null
        });
      }

      if (action === 'qr') {
        const r = await wahaFetch('/api/default/auth/qr', { headers: { Accept: 'image/png' } });
        if (!r.ok) {
          return res.status(200).json({
            ok: false,
            error: `QR not ready yet (HTTP ${r.status}). Click Start & Get QR, wait 5s, then Refresh.`
          });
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
          body: JSON.stringify({
            name: 'default',
            config: { webhooks: [{ url: webhookUrl, events: ['message'] }] }
          })
        });
        const data = await r.json().catch(() => ({}));
        return res.status(200).json({ ok: r.ok, status: data.status || 'STARTING', webhookUrl, data });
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
      waha_url: await getDynamicWahaUrl().catch(() => ''),
      status: 'UNREACHABLE',
      error: explainFetchError(err)
    });
  }
};
