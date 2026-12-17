const chatEl = document.getElementById('chat');
const usageEl = document.getElementById('usage');
const badgeEl = document.getElementById('statusBadge');
const formEl = document.getElementById('chatForm');
const inputEl = document.getElementById('msgInput');
const sendBtn = document.getElementById('sendBtn');

let chatPin = sessionStorage.getItem('chat_pin') || '';
let lastRenderKey = '';

function getHeaders() {
  const h = { 'Content-Type': 'application/json' };
  if (chatPin) h['x-chat-pin'] = chatPin;
  return h;
}

function updateHeader(data) {
  if (typeof data.usageCount === 'number') {
    usageEl.textContent = `${data.usageCount}/${data.maxDailyMessages} msgs today`;
  }
  if (data.status) {
    badgeEl.textContent = data.status;
    badgeEl.className = `badge ${data.status}`;
  }
}

function createMessageElement(role, text, aiTag) {
  const wrap = document.createElement('div');
  wrap.className = `msg-wrap ${role}`;

  const bubble = document.createElement('div');
  bubble.className = `msg ${role}`;
  bubble.textContent = text;
  wrap.appendChild(bubble);

  if (role === 'assistant' && aiTag) {
    const tag = document.createElement('div');
    tag.className = 'ai-tag';
    tag.textContent = aiTag;
    wrap.appendChild(tag);
  }
  return wrap;
}

function renderMessages(messages) {
  const key = messages.map(m => m.id).join(',');
  if (key === lastRenderKey) return;
  lastRenderKey = key;

  chatEl.innerHTML = '';
  for (const m of messages) {
    chatEl.appendChild(
      createMessageElement(m.role, m.content, m.is_ai_reply ? m.ai_tag_used : '')
    );
  }
  chatEl.scrollTop = chatEl.scrollHeight;
}

async function loadChat() {
  try {
    const res = await fetch('/api/chat', { headers: getHeaders() });
    if (res.status === 401) {
      const entered = prompt('This chat is protected. Enter Chat PIN:');
      if (entered) {
        chatPin = entered;
        sessionStorage.setItem('chat_pin', chatPin);
        return loadChat();
      }
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    updateHeader(data);
    renderMessages(data.messages || []);
  } catch (err) {
    console.error('Load error:', err);
  }
}

formEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = inputEl.value.trim();
  if (!text) return;

  inputEl.value = '';
  sendBtn.disabled = true;
  chatEl.appendChild(createMessageElement('user', text, ''));
  chatEl.scrollTop = chatEl.scrollHeight;

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ message: text })
    });
    const data = await res.json();
    chatEl.appendChild(
      createMessageElement('assistant', data.reply || 'No reply.', data.isAiReply ? data.aiTag : '')
    );
    chatEl.scrollTop = chatEl.scrollHeight;
    updateHeader(data);
    lastRenderKey = '';
  } catch {
    chatEl.appendChild(createMessageElement('assistant', 'Network error. Please retry.', ''));
  } finally {
    sendBtn.disabled = false;
    inputEl.focus();
  }
});

// Idle-friendly polling (only when tab is visible)
setInterval(() => {
  if (!document.hidden) loadChat();
}, 25000);

loadChat();
