const { getSupabase } = require('../lib/supabase');
const { verifyBridgeKey } = require('../lib/security');

const HEARTBEAT_WRITE_INTERVAL_MS = 12000;

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!verifyBridgeKey(req)) {
    return res.status(401).json({ error: 'Unauthorized bridge key.' });
  }

  const sb = getSupabase();

  try {
    const { state, results } = req.body || {};

    // 1. Mark executed command results
    if (Array.isArray(results) && results.length > 0) {
      const nowIso = new Date().toISOString();
      for (const item of results) {
        if (!item?.id) continue;
        const ok = item.status === 'done';
        await sb
          .from('waha_commands')
          .update({
            status: ok ? 'done' : 'failed',
            error: ok ? '' : String(item.error || 'Command failed').slice(0, 500),
            processed_at: nowIso
          })
          .eq('id', Number(item.id));
      }
    }

    // 2. Update waha_bridge_state only if changed or >12s since last write (saves free-tier DB writes)
    if (state && typeof state === 'object') {
      const { data: existing, error: readErr } = await sb
        .from('waha_bridge_state')
        .select('status, phone, push_name, qr_data_url, webhook_url, last_error, last_seen_at')
        .eq('id', 1)
        .maybeSingle();

      if (readErr) {
        return res.status(500).json({ error: 'Run v3.5 SQL in Supabase first: ' + readErr.message });
      }

      const nextStatus = String(state.status || 'OFFLINE').slice(0, 40);
      const nextPhone = String(state.phone || '').slice(0, 40);
      const nextPushName = String(state.push_name || '').slice(0, 120);
      const nextQr = nextStatus === 'SCAN_QR_CODE' ? String(state.qr_data_url || '') : '';
      const nextWebhook = String(state.webhook_url || '').slice(0, 300);
      const nextErr = String(state.last_error || '').slice(0, 500);

      const changed =
        !existing ||
        existing.status !== nextStatus ||
        existing.phone !== nextPhone ||
        existing.push_name !== nextPushName ||
        existing.qr_data_url !== nextQr ||
        existing.webhook_url !== nextWebhook ||
        existing.last_error !== nextErr;

      const lastSeenMs = existing?.last_seen_at ? Date.parse(existing.last_seen_at) : 0;
      const stale = Date.now() - lastSeenMs >= HEARTBEAT_WRITE_INTERVAL_MS;

      if (changed || stale) {
        const nowIso = new Date().toISOString();
        await sb.from('waha_bridge_state').upsert({
          id: 1,
          status: nextStatus,
          phone: nextPhone,
          push_name: nextPushName,
          qr_data_url: nextQr,
          webhook_url: nextWebhook,
          last_error: nextErr,
          last_seen_at: nowIso,
          updated_at: nowIso
        });
      }
    }

    // 3. Fetch up to 10 pending commands and mark them processing
    const { data: pending, error: cmdErr } = await sb
      .from('waha_commands')
      .select('id, command, payload')
      .eq('status', 'pending')
      .order('id', { ascending: true })
      .limit(10);

    if (cmdErr) {
      return res.status(500).json({ error: cmdErr.message });
    }

    const cmds = pending || [];
    if (cmds.length > 0) {
      const ids = cmds.map((c) => c.id);
      await sb.from('waha_commands').update({ status: 'processing' }).in('id', ids);
    }

    return res.status(200).json({ ok: true, commands: cmds });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
