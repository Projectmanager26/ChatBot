const { getSupabase, getSettings } = require('./supabase');
const { decryptSecret } = require('./security');

function getTodayDate(tz = 'Asia/Kolkata') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
}

function getCurrentMinutes(tz = 'Asia/Kolkata') {
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: tz
  }).formatToParts(new Date());
  const h = Number(parts.find(p => p.type === 'hour')?.value || 0);
  const m = Number(parts.find(p => p.type === 'minute')?.value || 0);
  return h * 60 + m;
}

function parseTimeToMinutes(hhmm, fallbackHour) {
  if (hhmm && hhmm.includes(':')) {
    const [h, m] = hhmm.split(':').map(Number);
    if (!Number.isNaN(h) && !Number.isNaN(m)) return h * 60 + m;
  }
  return (Number(fallbackHour) || 0) * 60;
}

function getBotStatus(settings) {
  if (!settings.bot_enabled) return 'paused';
  if (settings.schedule_enabled === false) return 'online';

  const tz = settings.timezone || 'Asia/Kolkata';
  const nowMin = getCurrentMinutes(tz);
  const openMin = parseTimeToMinutes(settings.open_time, settings.open_hour ?? 9);
  const closeMin = parseTimeToMinutes(settings.close_time, settings.close_hour ?? 22);

  if (openMin <= closeMin) {
    return nowMin >= openMin && nowMin < closeMin ? 'online' : 'offline';
  }
  // Overnight schedule support (e.g., 20:00 to 06:00)
  return nowMin >= openMin || nowMin < closeMin ? 'online' : 'offline';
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
  if (!apiKey) throw new Error('AI API Key is not set. Add it in AI & Models tab.');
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

async function processIncomingMessage({
  userText,
  channel = 'web',
  senderId = 'web-user',
  senderName = '',
  isNonText = false,
  mediaType = ''
}) {
  const sb = getSupabase();
  const settings = await getSettings();
  const tz = settings.timezone || 'Asia/Kolkata';
  const { today, count } = await getTodayUsage(tz);
  const status = getBotStatus(settings);

  const storedUserContent = isNonText
    ? `[Sent ${mediaType || 'file'}]${userText ? ' ' + userText : ''}`
    : userText;

  await sb.from('chat_messages').insert({
    channel,
    sender_id: senderId,
    sender_name: senderName || senderId,
    role: 'user',
    content: storedUserContent,
    is_ai_reply: false
  });

  let replyText = '';
  let isAiReply = false;
  let newCount = count;

  // 1. Handle Non-Text Files (Image, Audio, Video, PDF, Sticker, etc.)
  if (isNonText) {
    replyText =
      settings.non_text_reply ||
      'Sorry, I can only read text messages right now. Please type your message instead.';
  } else {
    // 2. Check Zero-Token FAQ Instant Replies
    const { data: faqs } = await sb.from('faqs').select('*');
    const lower = userText.trim().toLowerCase();
    const matchedFaq = (faqs || []).find(f => f.trigger_text.trim().toLowerCase() === lower);

    if (matchedFaq) {
      replyText = matchedFaq.answer_text;
    } else if (status === 'paused') {
      replyText = 'The assistant is currently paused by the owner. Please try again later.';
    } else if (status === 'offline') {
      replyText = settings.offline_reply;
    } else if (count >= settings.max_daily_messages) {
      replyText = `Daily message limit (${settings.max_daily_messages}) reached to save tokens. Try again tomorrow!`;
    } else {
      // 3. Call AI with rolling memory window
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
        replyText = await callLLM(
          settings.llm_base_url,
          apiKey,
          settings.llm_model,
          apiMessages,
          maxTokens
        );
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
            replyText =
              "I received your message, but I'm having trouble connecting to the AI service right now. Please try again shortly.";
          }
        } else {
          replyText =
            "I received your message, but I'm having trouble connecting to the AI service right now. Please try again shortly.";
        }
      }
    }
  }

  const aiTag =
    isAiReply && settings.show_ai_tag
      ? settings.ai_reply_tag || 'Reply by personal assistant'
      : '';

  await sb.from('chat_messages').insert({
    channel,
    sender_id: senderId,
    sender_name: senderName || senderId,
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
  getBotStatus,
  getTodayUsage,
  processIncomingMessage
};
