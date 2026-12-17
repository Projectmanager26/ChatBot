const PROVIDER_PRESETS = {
  openrouter: {
    url: 'https://openrouter.ai/api/v1',
    models: [
      'openai/gpt-4o-mini',
      'google/gemini-2.0-flash-001',
      'anthropic/claude-3.5-sonnet',
      'deepseek/deepseek-chat',
      'meta-llama/llama-3.3-70b-instruct',
      'openai/gpt-4o'
    ]
  },
  openai: {
    url: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o3-mini']
  },
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-pro']
  },
  groq: {
    url: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768']
  },
  deepseek: {
    url: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner']
  },
  custom: {
    url: '',
    models: []
  }
};

let state = {
  settings: {},
  conversations: [],
  activeThread: null
};

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.display = 'block';
  setTimeout(() => { t.style.display = 'none'; }, 2800);
}

async function api(url, method = 'GET', body = null) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  if (res.status === 401) {
    window.location.replace('/login.html');
    throw new Error('Redirecting to login...');
  }
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`API returned HTTP ${res.status} (not JSON). Check Vercel logs or Env Variables.`);
  }
  if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  return data;
}

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function createWpBubble(msg, isDashboardTest = false) {
  // In WhatsApp Inbox: user message = incoming (left, white), assistant = outgoing (right, green)
  // In Personal Test Chat: user = outgoing (right, green), assistant = incoming (left, white)
  const isOutgoing = isDashboardTest ? msg.role === 'user' : msg.role === 'assistant';
  const wrap = document.createElement('div');
  wrap.className = `wp-bubble-wrap ${isOutgoing ? 'outgoing' : 'incoming'}`;

  const bubble = document.createElement('div');
  bubble.className = 'wp-bubble';

  const textNode = document.createElement('div');
  textNode.textContent = msg.content;
  bubble.appendChild(textNode);

  if (msg.role === 'assistant' && msg.is_ai_reply && msg.ai_tag_used) {
    const tag = document.createElement('div');
    tag.className = 'wp-ai-tag';
    tag.textContent = msg.ai_tag_used;
    bubble.appendChild(tag);
  }

  const meta = document.createElement('div');
  meta.className = 'wp-meta';
  meta.innerHTML = `${formatTime(msg.created_at)}${isOutgoing ? ' <i class="fas fa-check-double wp-ticks"></i>' : ''}`;
  bubble.appendChild(meta);

  wrap.appendChild(bubble);
  return wrap;
}

function switchTab(tabId) {
  document.querySelectorAll('.nav-item').forEach(n => {
    n.classList.toggle('active', n.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === `tab-${tabId}`);
  });
}

document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', () => switchTab(item.dataset.tab));
});
document.querySelectorAll('[data-jump]').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.jump));
});
document.getElementById('goAllChatsBtn').onclick = () => switchTab('conversations');

function populateModelDropdown(provider, currentModel) {
  const sel = document.getElementById('modelPresetSelect');
  sel.innerHTML = '';
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.openrouter;
  preset.models.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    sel.appendChild(opt);
  });
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = 'Custom Model ID (type below)';
  sel.appendChild(customOpt);

  if (preset.models.includes(currentModel)) {
    sel.value = currentModel;
  } else {
    sel.value = '__custom__';
  }
}

document.getElementById('llm_provider').addEventListener('change', (e) => {
  const prov = e.target.value;
  const preset = PROVIDER_PRESETS[prov];
  if (preset?.url) document.getElementById('llm_base_url').value = preset.url;
  populateModelDropdown(prov, preset?.models?.[0] || '');
  if (preset?.models?.[0]) document.getElementById('llm_model').value = preset.models[0];
});

document.getElementById('modelPresetSelect').addEventListener('change', (e) => {
  if (e.target.value !== '__custom__') {
    document.getElementById('llm_model').value = e.target.value;
  }
});

function renderContacts(filter = '') {
  const list = document.getElementById('contactList');
  list.innerHTML = '';
  const q = filter.toLowerCase();
  const filtered = state.conversations.filter(
    c =>
      (c.sender_name || '').toLowerCase().includes(q) ||
      (c.sender_id || '').toLowerCase().includes(q) ||
      (c.last_message || '').toLowerCase().includes(q)
  );

  if (!filtered.length) {
    list.innerHTML = '<div style="padding:20px;text-align:center;color:#94a3b8;font-size:13px;">No conversations yet.</div>';
    return;
  }

  filtered.forEach(c => {
    const div = document.createElement('div');
    const isActive =
      state.activeThread &&
      state.activeThread.sender_id === c.sender_id &&
      state.activeThread.channel === c.channel;
    div.className = `wp-contact-item ${isActive ? 'active' : ''}`;

    const isWp = c.channel === 'whatsapp';
    const initials = (c.sender_name || c.sender_id || '?').slice(0, 2).toUpperCase();
    div.innerHTML = `
      <div class="chat-avatar" style="background:${isWp ? '#00a884' : '#4f46e5'};flex-shrink:0;">
        ${isWp ? '<i class="fab fa-whatsapp"></i>' : initials}
      </div>
      <div class="wp-contact-info">
        <div class="wp-contact-top">
          <span class="wp-contact-name">${c.sender_name || c.sender_id}</span>
          <span class="wp-contact-time">${formatTime(c.last_time)}</span>
        </div>
        <div class="wp-contact-preview">${c.last_message}</div>
      </div>
    `;
    div.onclick = () => openThread(c);
    list.appendChild(div);
  });
}

async function openThread(contact) {
  state.activeThread = contact;
  renderContacts(document.getElementById('contactSearch').value);

  const isWp = contact.channel === 'whatsapp';
  document.getElementById('inboxTitle').textContent = contact.sender_name || contact.sender_id;
  document.getElementById('inboxSub').textContent = isWp
    ? `WhatsApp · +${contact.sender_id}`
    : `Web Test Chat · ${contact.sender_id}`;
  document.getElementById('inboxAvatar').style.background = isWp ? '#00a884' : '#4f46e5';
  document.getElementById('inboxAvatar').innerHTML = isWp
    ? '<i class="fab fa-whatsapp"></i>'
    : '<i class="fas fa-globe"></i>';
  document.getElementById('blockContactBtn').style.display = isWp ? 'inline-flex' : 'none';
  document.getElementById('inboxReplyBar').style.display = isWp ? 'flex' : 'none';

  const box = document.getElementById('inboxMessages');
  box.innerHTML = '<div style="margin:auto;color:#667781;">Loading chat...</div>';

  try {
    const data = await api(
      `/api/admin?thread=${encodeURIComponent(contact.sender_id)}&channel=${encodeURIComponent(contact.channel)}`
    );
    box.innerHTML = '';
    (data.messages || []).forEach(m => box.appendChild(createWpBubble(m, false)));
    box.scrollTop = box.scrollHeight;
  } catch (err) {
    box.innerHTML = `<div style="margin:auto;color:#ef4444;">${err.message}</div>`;
  }
}

document.getElementById('contactSearch').addEventListener('input', (e) => {
  renderContacts(e.target.value);
});

document.getElementById('manualWpSendBtn').onclick = async () => {
  if (!state.activeThread || state.activeThread.channel !== 'whatsapp') return;
  const input = document.getElementById('manualWpInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  try {
    await api('/api/admin', 'POST', {
      action: 'send_manual_wp',
      payload: {
        to: state.activeThread.sender_id,
        sender_name: state.activeThread.sender_name,
        message: text
      }
    });
    toast('Sent to WhatsApp!');
    await openThread(state.activeThread);
  } catch (err) {
    toast('WP Error: ' + err.message);
  }
};

document.getElementById('manualWpInput').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') document.getElementById('manualWpSendBtn').click();
});

document.getElementById('blockContactBtn').onclick = async () => {
  if (!state.activeThread) return;
  if (!confirm(`Block ${state.activeThread.sender_id} from messaging your bot?`)) return;
  try {
    await api('/api/admin', 'POST', {
      action: 'block_number',
      payload: { number: state.activeThread.sender_id }
    });
    toast('Number blocked.');
    loadDashboard();
  } catch (err) {
    toast(err.message);
  }
};

async function loadTestChat() {
  const data = await api('/api/chat');
  const box = document.getElementById('testMessages');
  box.innerHTML = '';
  if (!data.messages?.length) {
    box.innerHTML = '<div style="margin:auto;color:#667781;font-size:13.5px;">Send a message or click the paperclip to test your Personal AI Assistant!</div>';
    return;
  }
  data.messages.forEach(m => box.appendChild(createWpBubble(m, true)));
  box.scrollTop = box.scrollHeight;
}

async function sendTestMessage(isNonText = false, mediaType = '') {
  const input = document.getElementById('testMsgInput');
  const text = isNonText ? '' : input.value.trim();
  if (!isNonText && !text) return;
  if (!isNonText) input.value = '';

  const box = document.getElementById('testMessages');
  box.appendChild(
    createWpBubble(
      {
        role: 'user',
        content: isNonText ? `[Sent ${mediaType}]` : text,
        created_at: new Date().toISOString()
      },
      true
    )
  );
  box.scrollTop = box.scrollHeight;

  try {
    const data = await api('/api/chat', 'POST', { message: text, isNonText, mediaType });
    box.appendChild(
      createWpBubble(
        {
          role: 'assistant',
          content: data.reply,
          is_ai_reply: data.isAiReply,
          ai_tag_used: data.aiTag,
          created_at: new Date().toISOString()
        },
        true
      )
    );
    box.scrollTop = box.scrollHeight;
    document.getElementById('kpiUsage').textContent = `${data.usageCount} / ${data.maxDailyMessages}`;
  } catch (err) {
    toast(err.message);
  }
}

document.getElementById('testSendBtn').onclick = () => sendTestMessage(false);
document.getElementById('testMsgInput').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') sendTestMessage(false);
});
document.getElementById('testAttachBtn').onclick = () => document.getElementById('testFileInput').click();
document.getElementById('testFileInput').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  e.target.value = '';
  sendTestMessage(true, file.type?.split('/')[0] || 'document');
});

async function loadDashboard() {
  const data = await api('/api/admin');
  const ov = document.getElementById('bootOverlay'); if (ov) ov.classList.add('hidden');

  const s = data.settings;
  state.settings = s;
  state.conversations = data.conversations || [];

  // Header & Status
  document.getElementById('headerBotName').textContent = s.bot_name || 'Personal Assistant';
  document.getElementById('chatHeaderTitle').textContent = `${s.bot_name || 'Personal Assistant'} (Test Chat)`;
  const st = data.status || 'online';
  document.getElementById('statusDot').className = `status-dot ${st === 'online' ? '' : st}`;
  document.getElementById('chatSubDot').className = `status-dot ${st === 'online' ? '' : st}`;
  document.getElementById('statusText').textContent = `Bot ${st.charAt(0).toUpperCase() + st.slice(1)}`;
  document.getElementById('chatSubText').textContent = `${st.toUpperCase()} · WhatsApp Style Preview`;
  document.getElementById('quickStatusNote').textContent =
    st === 'online'
      ? 'Bot is active and replying to messages.'
      : st === 'paused'
      ? 'Bot is paused manually.'
      : 'Bot is currently outside scheduled hours.';

  // KPIs
  document.getElementById('kpiTotalMsgs').textContent = data.kpis.totalMessages;
  document.getElementById('kpiUsage').textContent = `${data.kpis.todayUsage} / ${data.kpis.maxDailyMessages}`;
  document.getElementById('kpiContacts').textContent = data.kpis.activeContacts;
  document.getElementById('kpiModel').textContent = data.kpis.currentModel || 'Not set';

  // Quick controls
  document.getElementById('quickBotToggle').classList.toggle('active', Boolean(s.bot_enabled));
  document.getElementById('quickSchedToggle').classList.toggle('active', s.schedule_enabled !== false);
  document.getElementById('quickOpenTime').value = s.open_time || '09:00';
  document.getElementById('quickCloseTime').value = s.close_time || '22:00';

  // AI & Models Tab
  document.getElementById('llm_provider').value = s.llm_provider || 'openrouter';
  document.getElementById('llm_base_url').value = s.llm_base_url || '';
  document.getElementById('llm_model').value = s.llm_model || '';
  document.getElementById('backup_llm_model').value = s.backup_llm_model || '';
  populateModelDropdown(s.llm_provider || 'openrouter', s.llm_model || '');
  document.getElementById('llmKeyStatus').textContent = s.llm_api_key_masked ? `(Saved: ${s.llm_api_key_masked})` : '(Not set)';
  document.getElementById('llm_api_key').value = '';
  document.getElementById('system_prompt').value = s.system_prompt || '';
  document.getElementById('ai_memory').value = s.ai_memory || '';
  document.getElementById('max_daily_messages').value = s.max_daily_messages;
  document.getElementById('max_tokens').value = s.max_tokens;
  document.getElementById('history_window').value = s.history_window;

  // Replies & Tags Tab
  document.getElementById('bot_name').value = s.bot_name || 'Personal Assistant';
  document.getElementById('showAiTagToggle').classList.toggle('active', Boolean(s.show_ai_tag));
  document.getElementById('ai_reply_tag').value = s.ai_reply_tag || 'Reply by personal assistant';
  document.getElementById('non_text_reply').value = s.non_text_reply || '';
  document.getElementById('offline_reply').value = s.offline_reply || '';

  // WhatsApp Tab
  document.getElementById('wpEnabledToggle').classList.toggle('active', Boolean(s.wp_enabled));
  document.getElementById('wp_security_mode').value = s.wp_security_mode || 'public';
  document.getElementById('wp_owner_number').value = s.wp_owner_number || '';
  document.getElementById('wp_blocked_numbers').value = s.wp_blocked_numbers || '';
  document.getElementById('wp_allowed_numbers').value = s.wp_allowed_numbers || '';
  document.getElementById('wp_phone_number_id').value = s.wp_phone_number_id || '';
  document.getElementById('wp_verify_token').value = s.wp_verify_token || '';
  document.getElementById('wpTokenStatus').textContent = s.wp_access_token_masked ? `(Saved: ${s.wp_access_token_masked})` : '(Not set)';
  document.getElementById('wpSecretStatus').textContent = s.wp_app_secret_masked ? `(Saved: ${s.wp_app_secret_masked})` : '(Not set)';
  document.getElementById('wp_access_token').value = '';
  document.getElementById('wp_app_secret').value = '';
  document.getElementById('webhookUrl').textContent = `${window.location.origin}/api/whatsapp-webhook`;

  // FAQs
  const faqList = document.getElementById('faqList');
  faqList.innerHTML = '';
  (data.faqs || []).forEach(f => {
    const div = document.createElement('div');
    div.className = 'list-item';
    div.innerHTML = `<span><strong>"${f.trigger_text}"</strong> → ${f.answer_text}</span>`;
    const btn = document.createElement('button');
    btn.className = 'btn btn-danger';
    btn.style.padding = '5px 10px';
    btn.textContent = 'Delete';
    btn.onclick = async () => {
      await api('/api/admin', 'POST', { action: 'delete_faq', payload: { id: f.id } });
      loadDashboard();
    };
    div.appendChild(btn);
    faqList.appendChild(div);
  });

  // Notifications
  const notifList = document.getElementById('notifList');
  notifList.innerHTML = '';
  (data.notifications || []).forEach(n => {
    const div = document.createElement('div');
    div.className = 'list-item';
    div.innerHTML = `<span><strong>${n.time_hhmm}</strong> — ${n.message_text} ${n.send_to_whatsapp ? '📱(WP)' : ''}</span>`;
    const btn = document.createElement('button');
    btn.className = 'btn btn-danger';
    btn.style.padding = '5px 10px';
    btn.textContent = 'Delete';
    btn.onclick = async () => {
      await api('/api/admin', 'POST', { action: 'delete_notification', payload: { id: n.id } });
      loadDashboard();
    };
    div.appendChild(btn);
    notifList.appendChild(div);
  });

  // Security Logs
  const logList = document.getElementById('logList');
  logList.innerHTML = '';
  (data.logs || []).slice(0, 12).forEach(l => {
    const div = document.createElement('div');
    div.className = 'list-item';
    div.innerHTML = `<span><strong>${l.event_type}</strong> (${l.ip_address}) — ${l.details}</span><span class="text-muted">${new Date(l.created_at).toLocaleString()}</span>`;
    logList.appendChild(div);
  });

  renderContacts(document.getElementById('contactSearch').value);
}

async function savePartial(payload, msg = 'Saved!') {
  try {
    await api('/api/admin', 'POST', { action: 'save_settings', payload });
    toast(msg);
    await loadDashboard();
  } catch (err) {
    toast('Error: ' + err.message);
  }
}

// Toggle & Save Handlers
document.getElementById('quickBotToggle').onclick = () =>
  savePartial({ bot_enabled: !state.settings.bot_enabled }, 'Bot status updated!');
document.getElementById('quickOpenBtn').onclick = () => savePartial({ bot_enabled: true }, 'Bot Opened!');
document.getElementById('quickCloseBtn').onclick = () => savePartial({ bot_enabled: false }, 'Bot Paused!');
document.getElementById('quickSchedToggle').onclick = () => {
  document.getElementById('quickSchedToggle').classList.toggle('active');
};
document.getElementById('quickSaveSchedBtn').onclick = () =>
  savePartial(
    {
      open_time: document.getElementById('quickOpenTime').value,
      close_time: document.getElementById('quickCloseTime').value,
      schedule_enabled: document.getElementById('quickSchedToggle').classList.contains('active')
    },
    'Schedule saved!'
  );

document.getElementById('showAiTagToggle').onclick = () => {
  document.getElementById('showAiTagToggle').classList.toggle('active');
};
document.getElementById('wpEnabledToggle').onclick = () => {
  document.getElementById('wpEnabledToggle').classList.toggle('active');
};

document.getElementById('saveAiBtn').onclick = () =>
  savePartial(
    {
      llm_provider: document.getElementById('llm_provider').value,
      llm_base_url: document.getElementById('llm_base_url').value,
      llm_api_key: document.getElementById('llm_api_key').value,
      llm_model: document.getElementById('llm_model').value,
      backup_llm_model: document.getElementById('backup_llm_model').value,
      system_prompt: document.getElementById('system_prompt').value,
      ai_memory: document.getElementById('ai_memory').value,
      max_daily_messages: Number(document.getElementById('max_daily_messages').value),
      max_tokens: Number(document.getElementById('max_tokens').value),
      history_window: Number(document.getElementById('history_window').value)
    },
    'AI & Model settings saved & encrypted!'
  );

document.getElementById('saveConfigBtn').onclick = () =>
  savePartial(
    {
      bot_name: document.getElementById('bot_name').value,
      show_ai_tag: document.getElementById('showAiTagToggle').classList.contains('active'),
      ai_reply_tag: document.getElementById('ai_reply_tag').value,
      non_text_reply: document.getElementById('non_text_reply').value,
      offline_reply: document.getElementById('offline_reply').value
    },
    'Reply & Tag settings saved!'
  );

document.getElementById('saveWpBtn').onclick = () =>
  savePartial(
    {
      wp_enabled: document.getElementById('wpEnabledToggle').classList.contains('active'),
      wp_security_mode: document.getElementById('wp_security_mode').value,
      wp_owner_number: document.getElementById('wp_owner_number').value,
      wp_blocked_numbers: document.getElementById('wp_blocked_numbers').value,
      wp_allowed_numbers: document.getElementById('wp_allowed_numbers').value,
      wp_phone_number_id: document.getElementById('wp_phone_number_id').value,
      wp_verify_token: document.getElementById('wp_verify_token').value,
      wp_access_token: document.getElementById('wp_access_token').value,
      wp_app_secret: document.getElementById('wp_app_secret').value
    },
    'WhatsApp config saved & encrypted!'
  );

document.getElementById('testWpBtn').onclick = async () => {
  try {
    await api('/api/admin', 'POST', { action: 'test_whatsapp' });
    toast('Test WhatsApp sent to Owner Number!');
  } catch (err) {
    toast('WP Error: ' + err.message);
  }
};

document.getElementById('addFaqBtn').onclick = async () => {
  const trigger = document.getElementById('faqTrigger').value.trim();
  const answer = document.getElementById('faqAnswer').value.trim();
  if (!trigger || !answer) return toast('Enter trigger & answer');
  await api('/api/admin', 'POST', { action: 'add_faq', payload: { trigger, answer } });
  document.getElementById('faqTrigger').value = '';
  document.getElementById('faqAnswer').value = '';
  toast('FAQ added!');
  loadDashboard();
};

document.getElementById('addNotifBtn').onclick = async () => {
  const time = document.getElementById('notifTime').value;
  const message = document.getElementById('notifMsg').value.trim();
  const send_to_whatsapp = document.getElementById('notifWp').checked;
  if (!time || !message) return toast('Enter time & message');
  await api('/api/admin', 'POST', { action: 'add_notification', payload: { time, message, send_to_whatsapp } });
  document.getElementById('notifMsg').value = '';
  toast('Notification scheduled!');
  loadDashboard();
};

document.getElementById('clearChatBtn').onclick = async () => {
  if (!confirm('Clear all chat history from Supabase?')) return;
  await api('/api/admin', 'POST', { action: 'clear_chat' });
  toast('All chat history cleared.');
  loadDashboard();
  loadTestChat();
};

document.getElementById('refreshAllBtn').onclick = () => {
  loadDashboard();
  loadTestChat();
  toast('Refreshed!');
};

document.getElementById('logoutBtn').onclick = async () => {
  await fetch('/api/admin-logout', { method: 'POST' });
  window.location.replace('/login.html');
};

// Initial Load (never fail silently)
(async function init() {
  try {
    await loadDashboard();
    await loadTestChat().catch(() => {});
    if (data.currentUser) applyRoleUI(data.currentUser);
    refreshWahaUI().catch(() => {});
    loadUsers().catch(() => {});
  } catch (err) {
    if (String(err.message).includes('Redirecting')) return;
    const title = document.getElementById('bootTitle');
    const sub = document.getElementById('bootSub');
    const errEl = document.getElementById('bootErr');
    const actions = document.getElementById('bootActions');
    if (title) title.textContent = 'Unable to Load Dashboard';
    if (sub) sub.textContent = 'Check your Vercel Environment Variables & Supabase SQL schema:';
    if (errEl) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
    }
    if (actions) actions.style.display = 'flex';
  }
})();

// Personal WhatsApp QR Control (inside Dashboard)
async function refreshWahaUI() {
  const badge = document.getElementById('wahaStatusBadge');
  const msgEl = document.getElementById('wahaMsg');
  const qrBox = document.getElementById('wahaQrBox');
  const qrImg = document.getElementById('wahaQrImg');
  if (!badge) return;

  try {
    const st = await api('/api/waha-control?action=status');
    const urlInp = document.getElementById('wahaTunnelUrlInput');
    if (urlInp && st.waha_url && !urlInp.value) urlInp.value = st.waha_url;
    const status = st.status || 'STOPPED';
    badge.textContent = status;
    badge.className = 'badge ' + (status === 'WORKING' ? 'badge-green' : status === 'SCAN_QR_CODE' ? 'badge-blue' : 'badge-amber');

    if (st.error) {
      msgEl.textContent = st.error;
      qrBox.style.display = 'none';
      return;
    }
    if (status === 'WORKING') {
      msgEl.textContent = st.me?.id ? `Connected as +${st.me.id.split('@')[0]}` : 'Personal WhatsApp is connected and active!';
      qrBox.style.display = 'none';
      return;
    }
    if (status === 'SCAN_QR_CODE' || status === 'STARTING') {
      msgEl.textContent = 'Fetching QR code...';
      const qr = await api('/api/waha-control?action=qr');
      if (qr.ok && qr.qrDataUrl) {
        qrImg.src = qr.qrDataUrl;
        qrBox.style.display = 'block';
        msgEl.textContent = 'Scan the QR code below with WhatsApp on your phone.';
      } else {
        qrBox.style.display = 'none';
        msgEl.textContent = qr.error || 'Waiting for QR code... click Refresh in 5 seconds.';
      }
      return;
    }
    msgEl.textContent = st.message || 'Session is stopped. Click "Start & Get QR" to link your WhatsApp.';
    qrBox.style.display = 'none';
  } catch (err) {
    badge.textContent = 'ERROR';
    msgEl.textContent = err.message;
  }
}

document.getElementById('wahaStartBtn')?.addEventListener('click', async () => {
  toast('Starting WhatsApp session...');
  await api('/api/waha-control', 'POST', { action: 'start' });
  setTimeout(refreshWahaUI, 3500);
});

document.getElementById('wahaRefreshQrBtn')?.addEventListener('click', () => {
  refreshWahaUI();
  toast('Refreshing WhatsApp status...');
});

document.getElementById('wahaLogoutBtn')?.addEventListener('click', async () => {
  if (!confirm('Disconnect your personal WhatsApp session?')) return;
  await api('/api/waha-control', 'POST', { action: 'logout' });
  toast('Disconnected.');
  refreshWahaUI();
});

// v3.4: Role-Based UI + Dynamic Tunnel URL + Users Management
function applyRoleUI(user) {
  if (!user) return;
  if (user.role !== 'admin') {
    document.querySelectorAll('.admin-only').forEach((el) => { el.style.display = 'none'; });
  }
}

document.getElementById('saveWahaUrlBtn')?.addEventListener('click', async () => {
  const url = document.getElementById('wahaTunnelUrlInput')?.value.trim() || '';
  toast('Saving Tunnel URL to Supabase...');
  const res = await api('/api/waha-control', 'POST', { action: 'save_url', waha_url: url });
  if (res.ok) {
    toast('Tunnel URL saved! Refreshing status...');
    refreshWahaUI();
  }
});

async function loadUsers() {
  const box = document.getElementById('usersList');
  if (!box) return;
  try {
    const data = await api('/api/users');
    const users = data.users || [];
    if (!users.length) {
      box.innerHTML = '<div class="text-muted">No additional users assigned yet. Master Admin is always active.</div>';
      return;
    }
    box.innerHTML = users.map((u) => `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px solid #e2e8f0;">
        <div>
          <strong>${u.display_name || u.username}</strong> <span class="text-muted">(@${u.username})</span>
          <span class="badge ${u.role === 'admin' ? 'badge-blue' : 'badge-green'}" style="margin-left:6px;">${u.role.toUpperCase()}</span>
          <span class="badge ${u.is_active ? 'badge-green' : 'badge-amber'}" style="margin-left:4px;">${u.is_active ? 'ACTIVE' : 'DISABLED'}</span>
        </div>
        <div class="flex-row" style="gap:6px;">
          <button class="btn btn-outline" onclick="toggleUser(${u.id}, ${!u.is_active})">${u.is_active ? 'Disable' : 'Enable'}</button>
          <button class="btn btn-danger" onclick="deleteUser(${u.id})">Delete</button>
        </div>
      </div>
    `).join('');
  } catch (err) {
    box.textContent = err.message;
  }
}

window.toggleUser = async (id, is_active) => {
  await api('/api/users', 'POST', { action: 'toggle', id, is_active });
  toast('User updated.');
  loadUsers();
};

window.deleteUser = async (id) => {
  if (!confirm('Delete this user account?')) return;
  await api('/api/users', 'POST', { action: 'delete', id });
  toast('User deleted.');
  loadUsers();
};

document.getElementById('createUserBtn')?.addEventListener('click', async () => {
  const username = document.getElementById('newUsername').value.trim();
  const display_name = document.getElementById('newDisplayName').value.trim();
  const password = document.getElementById('newUserPassword').value;
  const role = document.getElementById('newUserRole').value;
  try {
    await api('/api/users', 'POST', { action: 'create', username, display_name, password, role });
    toast('Account created!');
    document.getElementById('newUsername').value = '';
    document.getElementById('newDisplayName').value = '';
    document.getElementById('newUserPassword').value = '';
    loadUsers();
  } catch (err) {
    toast(err.message);
  }
});
