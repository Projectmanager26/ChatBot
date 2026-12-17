const { getSupabase, getSettings } = require('../lib/supabase');
const { getBotStatus, getTodayUsage, processIncomingMessage } = require('../lib/ai');

module.exports = async function handler(req, res) {
  try {
    const settings = await getSettings();

    // Optional Web Chat PIN Lock (if configured in Admin Panel)
    if (settings.web_chat_pin) {
      const providedPin = String(req.headers['x-chat-pin'] || '');
      if (providedPin !== settings.web_chat_pin) {
        return res.status(401).json({ error: 'PIN_REQUIRED' });
      }
    }

    if (req.method === 'GET') {
      const sb = getSupabase();
      const { count } = await getTodayUsage(settings.timezone || 'Asia/Kolkata');
      const { data: messages } = await sb
        .from('chat_messages')
        .select('id, role, content, is_ai_reply, ai_tag_used, channel, created_at')
        .in('channel', ['web', 'system'])
        .order('id', { ascending: false })
        .limit(50);

      return res.status(200).json({
        messages: (messages || []).reverse(),
        usageCount: count,
        maxDailyMessages: settings.max_daily_messages,
        status: getBotStatus(settings)
      });
    }

    if (req.method === 'POST') {
      const userText = String(req.body?.message || '').trim();
      if (!userText) {
        return res.status(200).json({
          reply: 'Please type a message so I can help!',
          isAiReply: false,
          aiTag: ''
        });
      }
      if (userText.length > 2000) {
        return res.status(400).json({ reply: 'Message is too long (max 2000 characters).' });
      }

      const result = await processIncomingMessage({
        userText,
        channel: 'web',
        senderId: 'web-user'
      });

      return res.status(200).json(result);
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Chat API Error:', err.message);
    return res.status(500).json({
      reply: 'Server error: ' + err.message,
      isAiReply: false,
      aiTag: ''
    });
  }
};
