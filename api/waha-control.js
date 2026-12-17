const { isAdminAuthenticated } = require('../lib/security');

function getWahaConfig() {
  const baseUrl = (process.env.WAHA_URL || '').replace(/\/$/, '');
  const apiKey = process.env.WAHA_API_KEY || '';
  return { baseUrl, apiKey };
}

async function wahaFetch(path, options = {}) {
  const { baseUrl, apiKey } = getWahaConfig();
  if (!baseUrl) {
    throw new Error('WAHA_URL is not set in Vercel Environment Variables.');
  }
  const headers = {
    'X-Api-Key': apiKey,
    ...(options.headers || {})
  };
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  return res;
}

module.exports = async function handler(req, res) {
  if (!isAdminAuthenticated(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { baseUrl } = getWahaConfig();
  if (!baseUrl) {
    return res.status(200).json({
      configured: false,
      status: 'NOT_CONFIGURED',
      message: 'Add WAHA_URL and WAHA_API_KEY in Vercel Environment Variables first.'
    });
  }

  try {
    if (req.method === 'GET') {
      const action = req.query?.action || 'status';

      if (action === 'status') {
        const r = await wahaFetch('/api/sessions/default');
        if (r.status === 404) {
          return res.status(200).json({ configured: true, status: 'STOPPED', me: null });
        }
        const data = await r.json();
        return res.status(200).json({
          configured: true,
          status: data.status || 'STOPPED',
          me: data.me || null
        });
      }

      if (action === 'qr') {
        const r = await wahaFetch('/api/default/auth/qr', {
          headers: { Accept: 'image/png' }
        });
        if (!r.ok) {
          const txt = await r.text();
          return res.status(200).json({
            ok: false,
            error: `QR not ready yet (HTTP ${r.status}). Click Start & Get QR, wait 5 seconds, then Refresh QR.`,
            details: txt.slice(0, 150)
          });
        }
        const arrBuf = await r.arrayBuffer();
        const b64 = Buffer.from(arrBuf).toString('base64');
        return res.status(200).json({
          ok: true,
          qrDataUrl: `data:image/png;base64,${b64}`
        });
      }
    }

    if (req.method === 'POST') {
      const { action } = req.body || {};
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const webhookUrl = `${proto}://${host}/api/waha-webhook`;

      if (action === 'start') {
        // Create or start the default session with webhook auto-configured
        const r = await wahaFetch('/api/sessions/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'default',
            config: {
              webhooks: [
                {
                  url: webhookUrl,
                  events: ['message']
                }
              ]
            }
          })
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
      error: `Cannot reach your local WAHA tunnel (${err.message}). Make sure start-bridge.bat is running and WAHA_URL in Vercel is updated.`
    });
  }
};
