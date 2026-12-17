const { getSupabase, getSettings } = require('../lib/supabase');
const { decryptSecret } = require('../lib/security');
const { sendWhatsAppMessage } = require('../lib/whatsapp');
const { getTodayDate } = require('../lib/ai');

module.exports = async function handler(req, res) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = req.headers.authorization || '';
    const querySecret = req.query?.secret || '';
    const isValid =
      cronSecret && (authHeader === `Bearer ${cronSecret}` || querySecret === cronSecret);

    if (!isValid) {
      return res.status(401).json({ error: 'Unauthorized cron trigger' });
    }

    const sb = getSupabase();
    const settings = await getSettings();
    const tz = settings.timezone || 'Asia/Kolkata';
    const today = getTodayDate(tz);
    const hhmm = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: tz
    }).format(new Date());

    const { data: notifs } = await sb.from('scheduled_notifications').select('*');
    let sentCount = 0;

    for (const n of notifs || []) {
      if (n.time_hhmm === hhmm && n.last_sent_date !== today) {
        const noticeText = `🔔 Scheduled Notice: ${n.message_text}`;
        await sb.from('chat_messages').insert({
          channel: 'system',
          sender_id: 'cron',
          sender_name: 'Scheduler',
          role: 'assistant',
          content: noticeText,
          is_ai_reply: false
        });

        if (n.send_to_whatsapp && settings.wp_enabled && settings.wp_owner_number) {
          const token = decryptSecret(settings.wp_access_token_enc);
          if (token && settings.wp_phone_number_id) {
            try {
              await sendWhatsAppMessage(
                settings.wp_phone_number_id,
                token,
                settings.wp_owner_number,
                noticeText
              );
            } catch (wpErr) {
              console.error('Cron WP error:', wpErr.message);
            }
          }
        }

        await sb
          .from('scheduled_notifications')
          .update({ last_sent_date: today })
          .eq('id', n.id);
        sentCount++;
      }
    }

    return res.status(200).json({ ok: true, checkedAt: hhmm, sentCount });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
