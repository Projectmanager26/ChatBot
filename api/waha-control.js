const { getSupabase } = require('../lib/supabase');
const { getValidatedSession } = require('../lib/security');
const { cleanTunnelUrl, getWahaModeAndUrl, queueWahaCommand } = require('../lib/whatsapp');

function explainFetchError(err) {
  const code = err?.cause?.code || err?.code || '';
  const msg = String(err?.message || '');
  if (code === 'ENOTFOUND' || msg.includes('ENOTFOUND')) {
    return 'Direct URL not found (DNS error). Switch back to Zero-Tunnel Supabase Bridge mode or check the URL.';
  }
  if (err?.name === 'TimeoutError' || code === 'ETIMEDOUT' || msg.includes('timeout')) {
    return 'Direct URL timed out.';
  }
  return `Cannot reach direct URL (${code || msg}).`;
}

module.exports = async function handler(req, res) {
  const session = await getValidatedSession(req);
  if (!session || session.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  const sb = getSupabase();

  try {
    // Save mode / optional direct URL
    if (req.method === 'POST' && req.body?.action === 'save_mode') {
      const nextMode = req.body.waha_mode === 'direct' ? 'direct' : 'bridge';
      const cleanUrl = cleanTunnelUrl(req.body.waha_url || '');
      if (nextMode === 'direct' && cleanUrl && !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(cleanUrl)) {
        return res.status(400).json({ error: 'Enter a valid base URL like https://my-waha.onrender.com' });
      }
      const { error } = await sb
        .from('bot_settings')
        .update({ waha_mode: nextMode, waha_url: cleanUrl })
        .eq('id', 1);
      if (error) {
        return res.status(500).json({ error: 'Run the v3.5 SQL in Supabase first. (' + error.message + ')' });
      }
      return res.status(200).json({ ok: true, waha_mode: nextMode, waha_url: cleanUrl });
    }

    // Backwards-compatible save_url action
    if (req.method === 'POST' && req.body?.action === 'save_url') {
      const cleanUrl = cleanTunnelUrl(req.body.waha_url || '');
      const nextMode = cleanUrl ? 'direct' : 'bridge';
      const { error } = await sb
        .from('bot_settings')
        .update({ waha_mode: nextMode, waha_url: cleanUrl })
        .eq('id', 1);
      if (error) throw error;
      return res.status(200).json({ ok: true, waha_mode: nextMode, waha_url: cleanUrl });
    }

    const { mode, url: directUrl } = await getWahaModeAndUrl();

    // =================================================================
    // MODE A: ZERO-TUNNEL SUPABASE BRIDGE (DEFAULT — NO CLOUDFLARE URL)
    // =================================================================
    if (mode !== 'direct') {
      if (req.method === 'GET') {
        const action = req.query?.action || 'status';
        const { data: st, error: stErr } = await sb
          .from('waha_bridge_state')
          .select('*')
          .eq('id', 1)
          .maybeSingle();

        if (stErr) {
          return res.status(200).json({
            mode: 'bridge',
            bridgeOnline: false,
            status: 'SQL_NEEDED',
            error: 'Run the v3.5 SQL block in Supabase → SQL Editor to enable Zero-Tunnel Bridge mode.'
          });
        }

        const lastSeenMs = st?.last_seen_at ? Date.parse(st.last_seen_at) : 0;
        const ageSec = lastSeenMs ? Math.max(0, Math.round((Date.now() - lastSeenMs) / 1000)) : null;
        const online = lastSeenMs > 0 && ageSec <= 45;

        if (action === 'qr') {
          if (online && st?.qr_data_url) {
            return res.status(200).json({ ok: true, qrDataUrl: st.qr_data_url });
          }
          return res.status(200).json({
            ok: false,
            error: online
              ? 'QR not ready yet. Click Start & Get QR and wait ~5–10 seconds.'
              : 'Laptop Docker bridge is offline. Start Docker Desktop & run docker compose up -d --remove-orphans.'
          });
        }

        const { count: pendingCount } = await sb
          .from('waha_commands')
          .select('*', { count: 'exact', head: true })
          .in('status', ['pending', 'processing']);

        if (!online) {
          return res.status(200).json({
            mode: 'bridge',
            waha_url: directUrl,
            bridgeOnline: false,
            status: 'BRIDGE_OFFLINE',
            lastSeenAgoSec: ageSec,
            pendingCommands: pendingCount || 0,
            message: lastSeenMs
              ? `Laptop Docker bridge last checked in ${ageSec}s ago. Make sure Docker Desktop & waha-bridge are running.`
              : 'Waiting for your laptop Docker bridge (waha-bridge) to check in. Run docker compose up -d --remove-orphans.'
          });
        }

        const webhookOk = Boolean(st.webhook_url && st.webhook_url.includes('waha-bridge:3002'));
        return res.status(200).json({
          mode: 'bridge',
          waha_url: directUrl,
          bridgeOnline: true,
          status: st.status || 'STOPPED',
          me: st.phone ? { id: `${st.phone}@c.us`, pushName: st.push_name || '' } : null,
          webhookUrl: st.webhook_url || '',
          webhookOk,
          qrDataUrl: st.qr_data_url || '',
          error: st.last_error || '',
          lastSeenAgoSec: ageSec,
          pendingCommands: pendingCount || 0
        });
      }

      if (req.method === 'POST') {
        const { action } = req.body || {};
        if (action === 'start' || action === 'logout' || action === 'refresh') {
          await queueWahaCommand(action, {});
          return res.status(200).json({
            ok: true,
            mode: 'bridge',
            queued: true,
            status: action === 'start' ? 'STARTING' : action === 'logout' ? 'STOPPING' : 'REFRESHING'
          });
        }
        return res.status(400).json({ error: 'Invalid action' });
      }
    }

    // =================================================================
    // MODE B: OPTIONAL DIRECT URL (FOR RENDER / NAMED TUNNEL LATER)
    // =================================================================
    if (!directUrl) {
      return res.status(200).json({
        mode: 'direct',
        bridgeOnline: false,
        status: 'NOT_CONFIGURED',
        error: 'Direct URL is blank. Enter a permanent URL (e.g. Render) or switch back to Zero-Tunnel Supabase Bridge mode.'
      });
    }

    const apiKey = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();
    const wahaFetch = (path, options = {}) =>
      fetch(`${directUrl}${path}`, {
        ...options,
        headers: { 'X-Api-Key': apiKey, ...(options.headers || {}) },
        signal: AbortSignal.timeout(9000)
      });

    if (req.method === 'GET') {
      const action = req.query?.action || 'status';
      if (action === 'status') {
        const r = await wahaFetch('/api/sessions/default');
        if (r.status === 401) {
          return res.status(200).json({ mode: 'direct', waha_url: directUrl, status: 'AUTH_ERROR', error: 'WAHA rejected API key (HTTP 401).' });
        }
        if (r.status === 404) {
          return res.status(200).json({ mode: 'direct', waha_url: directUrl, status: 'STOPPED', me: null });
        }
        if (!r.ok) {
          return res.status(200).json({ mode: 'direct', waha_url: directUrl, status: 'UNREACHABLE', error: `Direct URL returned HTTP ${r.status}.` });
        }
        const data = await r.json();
        return res.status(200).json({ mode: 'direct', waha_url: directUrl, status: data.status || 'STOPPED', me: data.me || null });
      }
      if (action === 'qr') {
        const r = await wahaFetch('/api/default/auth/qr', { headers: { Accept: 'image/png' } });
        if (!r.ok) return res.status(200).json({ ok: false, error: `QR not ready yet (HTTP ${r.status}).` });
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
        return res.status(200).json({ ok: r.ok, mode: 'direct', status: data.status || 'STARTING' });
      }
      if (action === 'logout') {
        await wahaFetch('/api/sessions/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'default' })
        });
        return res.status(200).json({ ok: true, mode: 'direct', status: 'STOPPED' });
      }
    }

    return res.status(400).json({ error: 'Invalid action' });
  } catch (err) {
    return res.status(200).json({
      status: 'UNREACHABLE',
      error: explainFetchError(err)
    });
  }
};
