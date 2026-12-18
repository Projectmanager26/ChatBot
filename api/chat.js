const { getValidatedSession } = require('../lib/security');
const { getSupabase, getSettings } = require('../lib/supabase');
const { getBotStatus, getTodayUsage, processIncomingMessage } = require('../lib/ai');

module.exports = async function handler(req, res) {
  // Dashboard & personal test chat require owner login
  const session = await getValidatedSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const settings = await getSettings();

    if (req.method === 'GET') {
      const sb = getSupabase();
      const { count } = await getTodayUsage(settings.timezone || 'Asia/Kolkata');
      const { data: messages } = await sb
        .from('chat_messages')
        .select('id, role, content, is_ai_reply, ai_tag_used, channel, created_at')
        .in('channel', ['web', 'system'])
        .order('id', { ascending: false })
        .limit(60);

      return res.status(200).json({
        messages: (messages || []).reverse(),
        usageCount: count,
        maxDailyMessages: settings.max_daily_messages,
        status: getBotStatus(settings)
      });
    }

    if (req.method === 'POST') {
      const isNonText = Boolean(req.body?.isNonText);
      const mediaType = String(req.body?.mediaType || 'file');
      const userText = String(req.body?.message || '').trim();

      if (!isNonText && !userText) {
        return res.status(200).json({ reply: 'Please type a message!', isAiReply: false, aiTag: '' });
      }

      const result = await processIncomingMessage({
        userText,
        channel: 'web',
        senderId: 'personal-web',
        senderName: 'Personal Test Chat',
        isNonText,
        mediaType
      });

      return res.status(200).json(result);
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Chat API Error:', err.message);
    return res.status(500).json({ reply: 'Server error: ' + err.message });
  }
};
