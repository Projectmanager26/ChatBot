const { getSupabase, getSettings } = require('./supabase');
const { decryptSecret } = require('./security');

function getTodayDate(tz = 'Asia/Kolkata') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
}

function getCurrentHour(tz = 'Asia/Kolkata') {
  return Number(
    new Intl.DateTimeFormat('en-IN', {
      hour: 'numeric',
      hour12: false,
      timeZone: tz
    }).format(new Date())
  );
}

function getBotStatus(settings) {
  if (!settings.bot_enabled) return 'paused';
  const hour = getCurrentHour(settings.timezone || 'Asia/Kolkata');
  if (hour < settings.open_hour || hour >= settings.close_hour) return 'offline';
  return 'online';
}

async function getTodayUsage(tz) {
  const sb = getSupabase();
  const today = getTodayDate(tz);
  const { data } = await sb.from('daily_usage').select('*').eq('usage_date', today).maybeSingle();
  return { today, count: data?.msg_count || 0 };
}

async function incrementUsage(today, currentCount) {
  const sb = getSupabase();
  await sb.from('daily_usage').upsert({
    usage_date: today,
    msg_count: currentCount + 1
  });
}

async function callLLM(baseUrl, apiKey, model, messages, maxTokens) {
  if (!apiKey) throw new Error('LLM API Key is not configured in Admin Panel.');
  const cleanBase = (baseUrl || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
  const res = await fetch(`${cleanBase}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: maxTokens
    })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `HTTP ${res.status}`);
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error('Empty response from AI model');
  return content;
}

async function processIncomingMessage({ userText, channel = 'web', senderId = 'web-user' }) {
  const sb = getSupabase();
  const settings = await getSettings();
  const tz = settings.timezone || 'Asia/Kolkata';
  const { today, count } = await getTodayUsage(tz);
  const status = getBotStatus(settings);

  // Save incoming user message
  await sb.from('chat_messages').insert({
    channel,
    sender_id: senderId,
    role: 'user',
    content: userText,
    is_ai_reply: false
  });

  let replyText = '';
  let isAiReply = false;
  let newCount = count;

  // 1. Zero-Token FAQ instant check
  const { data: faqs } = await sb.from('faqs').select('*');
  const lower = userText.trim().toLowerCase();
  const matchedFaq = (faqs || []).find(f => f.trigger_text.trim().toLowerCase() === lower);

  if (matchedFaq) {
    replyText = matchedFaq.answer_text;
  } else if (status === 'paused') {
    replyText = 'The assistant is currently paused by the owner. Please check back later.';
  } else if (status === 'offline') {
    replyText = settings.offline_reply;
  } else if (count >= settings.max_daily_messages) {
    replyText = `Daily message limit (${settings.max_daily_messages}) reached to save tokens. Please try again tomorrow!`;
  } else {
    // 2. Fetch rolling history window for this sender (token saving)
    const windowSize = Math.max(1, Number(settings.history_window) || 6);
    const { data: recentRows } = await sb
      .from('chat_messages')
      .select('role, content')
      .eq('channel', channel)
      .eq('sender_id', senderId)
      .order('id', { ascending: false })
      .limit(windowSize);

    const recent = (recentRows || []).reverse().map(r => ({
      role: r.role,
      content: r.content
    }));

    const apiMessages = [
      {
        role: 'system',
        content: `${settings.system_prompt}

[AI Long-Term Memory]:
${settings.ai_memory || ''}`
      },
      ...recent
    ];

    const apiKey = decryptSecret(settings.llm_api_key_enc);
    const maxTokens = Math.max(50, Number(settings.max_tokens) || 300);

    try {
      replyText = await callLLM(settings.llm_base_url, apiKey, settings.llm_model, apiMessages, maxTokens);
      isAiReply = true;
      await incrementUsage(today, count);
      newCount = count + 1;
    } catch (primaryErr) {
      console.error('Primary LLM Error:', primaryErr.message);
      if (settings.backup_llm_model) {
        try {
          replyText = await callLLM(
            settings.llm_base_url,
            apiKey,
            settings.backup_llm_model,
            apiMessages,
            maxTokens
          );
          isAiReply = true;
          await incrementUsage(today, count);
          newCount = count + 1;
        } catch (backupErr) {
          console.error('Backup LLM Error:', backupErr.message);
          replyText = "I received your message, but I'm having trouble connecting to the AI service right now. Please try again shortly.";
        }
      } else {
        replyText = "I received your message, but I'm having trouble connecting to the AI service right now. Please try again shortly.";
      }
    }
  }

  const aiTag = isAiReply && settings.show_ai_tag ? (settings.ai_reply_tag || 'Reply by personal assistant') : '';

  // Save assistant reply
  await sb.from('chat_messages').insert({
    channel,
    sender_id: senderId,
    role: 'assistant',
    content: replyText,
    is_ai_reply: isAiReply,
    ai_tag_used: aiTag
  });

  return {
    reply: replyText,
    isAiReply,
    aiTag,
    usageCount: newCount,
    maxDailyMessages: settings.max_daily_messages,
    status
  };
}

module.exports = {
  getTodayDate,
  getCurrentHour,
  getBotStatus,
  getTodayUsage,
  processIncomingMessage
};
