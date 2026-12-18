const { getSupabase, getSettings } = require('../lib/supabase');
const { verifyBridgeKey } = require('../lib/security');
const { getTodayDate, getCurrentHHMM, buildDailyDigestText } = require('../lib/ai');
const { sendOwnerAlert } = require('../lib/whatsapp');

const HEARTBEAT_WRITE_INTERVAL_MS = 12000;

async function runMinuteTasks(sb, settings) {
  const tz = settings.timezone || 'Asia/Kolkata';
  const today = getTodayDate(tz);
  const hhmm = getCurrentHHMM(tz);

  // 1. Minute-level Scheduled Notifications (bypasses Vercel Hobby 1x/day cron cap)
  try {
    const { data: notifs } = await sb.from('scheduled_notifications').select('*');
    for (const n of notifs || []) {
      if (n.time_hhmm === hhmm && n.last_sent_date !== today) {
        const noticeText = `🔔 Scheduled Notice: ${n.message_text}`;
        await sb.from('chat_messages').insert({
          channel: 'system',
          sender_id: 'scheduler',
          sender_name: 'Scheduler',
          role: 'assistant',
          content: noticeText,
          is_ai_reply: false,
          reply_source: 'system'
        });
        if (n.send_to_whatsapp && settings.wp_owner_number) {
          await sendOwnerAlert(settings, noticeText);
        }
        await sb.from('scheduled_notifications').update({ last_sent_date: today }).eq('id', n.id);
      }
    }
  } catch {}

  // 2. Daily Nightly Digest to Owner WhatsApp
  try {
    if (
      settings.daily_digest_enabled &&
      settings.daily_digest_time === hhmm &&
      settings.last_digest_date !== today &&
      settings.wp_owner_number
    ) {
      const digest = await buildDailyDigestText(settings);
      await sendOwnerAlert(settings, digest);
      await sb.from('bot_settings').update({ last_digest_date: today }).eq('id', 1);
    }
  } catch {}

  // 3. Auto-Purge Retention Policy (runs once at 03:30 IST if configured)
  try {
    const days = Number(settings.retention_days || 0);
    if (days > 0 && hhmm === '03:30') {
      const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();
      await sb.from('chat_messages').delete().lt('created_at', cutoff);
    }
  } catch {}
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!verifyBridgeKey(req)) {
    return res.status(401).json({ error: 'Unauthorized bridge key.' });
  }

  const sb = getSupabase();

  try {
    const { state, results, tick } = req.body || {};

    // 1. Record completed command results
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

    // 2. Update waha_bridge_state on change or heartbeat interval
    if (state && typeof state === 'object') {
      const { data: existing, error: readErr } = await sb
        .from('waha_bridge_state')
        .select('status, phone, push_name, qr_data_url, webhook_url, last_error, last_seen_at')
        .eq('id', 1)
        .maybeSingle();

      if (readErr) {
        return res.status(500).json({ error: 'Run v4.0 SQL in Supabase first: ' + readErr.message });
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

    // 3. Load live dynamic bridge config from bot_settings
    const settings = await getSettings();

    // 4. Execute minute-level scheduler / nightly digest / retention purge when tick=true
    if (tick) {
      await runMinuteTasks(sb, settings);
    }

    // 5. Fetch pending commands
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

    // Return live dynamic timing & behavior settings to waha-bridge
    const bridgeConfig = {
      bot_enabled: Boolean(settings.bot_enabled),
      wp_enabled: Boolean(settings.wp_enabled),
      debounce_seconds: Math.max(0, Number(settings.debounce_seconds ?? 6)),
      reply_delay_min_sec: Math.max(0, Number(settings.reply_delay_min_sec ?? 4)),
      reply_delay_max_sec: Math.max(0, Number(settings.reply_delay_max_sec ?? 8)),
      same_chat_cooldown_sec: Math.max(0, Number(settings.same_chat_cooldown_sec ?? 15)),
      global_reply_gap_sec: Math.max(0, Number(settings.global_reply_gap_sec ?? 4)),
      typing_indicator_enabled: settings.typing_indicator_enabled !== false,
      mark_seen_enabled: settings.mark_seen_enabled !== false,
      stale_message_max_age_sec: Math.max(0, Number(settings.stale_message_max_age_sec ?? 120)),
      human_takeover_enabled: settings.human_takeover_enabled !== false,
      human_takeover_minutes: Math.max(1, Number(settings.human_takeover_minutes ?? 45)),
      media_ai_enabled: Boolean(settings.media_ai_enabled)
    };

    return res.status(200).json({ ok: true, commands: cmds, config: bridgeConfig });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
