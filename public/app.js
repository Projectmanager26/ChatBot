const PROVIDER_PRESETS = {
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-2.5-pro']
  },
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
  groq: {
    url: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768']
  },
  deepseek: {
    url: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner']
  },
  custom: { url: '', models: [] }
};

let state = {
  currentUser: null,
  settings: {},
  conversations: [],
  modes: [],
  activeThread: null
};

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => { t.style.display = 'none'; }, 3500);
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

function applyRoleUI(user) {
  if (!user) return;
  state.currentUser = user;
  const isAdmin = user.role === 'admin';
  const perms = user.permissions || {};

  const badge = document.getElementById('currentUserBadge');
  if (badge) {
    badge.style.display = 'inline-flex';
    badge.className = 'badge ' + (isAdmin ? 'badge-blue' : 'badge-green');
    badge.textContent = `${user.displayName || user.username} · ${String(user.role || 'user').toUpperCase()}`;
  }

  if (!isAdmin) {
    document.querySelectorAll('.admin-only').forEach((el) => { el.style.display = 'none'; });
    if (!perms.view_chats) document.querySelectorAll('.perm-view-chats').forEach((el) => { el.style.display = 'none'; });
    if (!perms.manual_reply) document.querySelectorAll('.perm-manual-reply').forEach((el) => { el.style.display = 'none'; });
    if (!perms.edit_faqs) document.querySelectorAll('.perm-edit-faqs').forEach((el) => { el.style.display = 'none'; });
    if (!perms.toggle_bot) document.querySelectorAll('.perm-toggle-bot').forEach((el) => { el.style.display = 'none'; });
  }
}

function createWpBubble(msg, isDashboardTest = false) {
  const isOutgoing = isDashboardTest ? msg.role === 'user' : msg.role === 'assistant';
  const wrap = document.createElement('div');
  wrap.className = `wp-bubble-wrap ${isOutgoing ? 'outgoing' : 'incoming'}`;

  const bubble = document.createElement('div');
  bubble.className = 'wp-bubble';
  if (msg.is_urgent) bubble.style.border = '1.5px solid #ef4444';

  const textNode = document.createElement('div');
  textNode.textContent = msg.content;
  bubble.appendChild(textNode);

  if (msg.role === 'assistant' && msg.is_ai_reply && msg.ai_tag_used) {
    const tag = document.createElement('div');
    tag.className = 'wp-ai-tag';
    tag.textContent = msg.ai_tag_used;
    bubble.appendChild(tag);
  } else if (msg.reply_source === 'faq') {
    const tag = document.createElement('div');
    tag.className = 'wp-ai-tag';
    tag.textContent = 'Instant FAQ (0 tokens)';
    bubble.appendChild(tag);
  } else if (msg.reply_source === 'manual') {
    const tag = document.createElement('div');
    tag.className = 'wp-ai-tag';
    tag.textContent = 'Manual Reply';
    bubble.appendChild(tag);
  }

  const meta = document.createElement('div');
  meta.className = 'wp-meta';
  meta.innerHTML = `${msg.is_urgent ? '<span style="color:#dc2626;font-weight:700;margin-right:6px;">URGENT</span>' : ''}${escHtml(formatTime(msg.created_at))}${isOutgoing ? ' <i class="fas fa-check-double wp-ticks"></i>' : ''}`;
  bubble.appendChild(meta);

  wrap.appendChild(bubble);
  return wrap;
}

function switchTab(tabId) {
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.tab === tabId));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));
}

document.querySelectorAll('.nav-item').forEach((item) => {
  item.addEventListener('click', () => switchTab(item.dataset.tab));
});
document.getElementById('goAllChatsBtn')?.addEventListener('click', () => switchTab('conversations'));

function populateModelDropdown(provider, currentModel) {
  const sel = document.getElementById('modelPresetSelect');
  if (!sel) return;
  sel.innerHTML = '';
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.gemini;
  preset.models.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    sel.appendChild(opt);
  });
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = 'Custom Model ID (type below)';
  sel.appendChild(customOpt);
  sel.value = preset.models.includes(currentModel) ? currentModel : '__custom__';
}

document.getElementById('llm_provider')?.addEventListener('change', (e) => {
  const prov = e.target.value;
  const preset = PROVIDER_PRESETS[prov];
  if (preset?.url) document.getElementById('llm_base_url').value = preset.url;
  populateModelDropdown(prov, preset?.models?.[0] || '');
  if (preset?.models?.[0]) document.getElementById('llm_model').value = preset.models[0];
});

document.getElementById('modelPresetSelect')?.addEventListener('change', (e) => {
  if (e.target.value !== '__custom__') document.getElementById('llm_model').value = e.target.value;
});

function renderModes(modes, activeKey) {
  const pills = document.getElementById('quickModePills');
  if (pills) {
    pills.innerHTML = '';
    (modes || []).forEach((m) => {
      const btn = document.createElement('button');
      btn.className = `mode-pill ${m.mode_key === activeKey ? 'active' : ''}`;
      btn.title = m.description || m.mode_key;
      btn.innerHTML = `<i class="fas fa-circle" style="font-size:7px;"></i> ${escHtml(m.label)}`;
      btn.onclick = async () => {
        try {
          await api('/api/admin', 'POST', { action: 'activate_mode', payload: { mode_key: m.mode_key } });
          toast(`Switched to mode: ${m.label}`);
          await loadDashboard();
        } catch (err) {
          toast(err.message);
        }
      };
      pills.appendChild(btn);
    });
  }

  const manage = document.getElementById('modesManageList');
  if (manage) {
    manage.innerHTML = '';
    (modes || []).forEach((m) => {
      const div = document.createElement('div');
      div.className = 'list-item';
      const isAct = m.mode_key === activeKey;
      div.innerHTML = `
        <span>
          <strong>${escHtml(m.label)}</strong> <span class="text-muted">(/mode ${escHtml(m.mode_key)})</span>
          ${isAct ? '<span class="badge badge-green" style="margin-left:6px;">ACTIVE</span>' : ''}
          <div class="text-muted">${escHtml(m.description || m.config?.system_prompt_addon || 'Custom profile')}</div>
        </span>
      `;
      const actions = document.createElement('div');
      actions.className = 'flex-row';
      actions.style.gap = '6px';
      const actBtn = document.createElement('button');
      actBtn.className = 'btn btn-outline';
      actBtn.style.padding = '5px 10px';
      actBtn.textContent = isAct ? 'Active' : 'Activate';
      actBtn.onclick = async () => {
        await api('/api/admin', 'POST', { action: 'activate_mode', payload: { mode_key: m.mode_key } });
        toast(`Mode activated: ${m.label}`);
        loadDashboard();
      };
      actions.appendChild(actBtn);
      if (m.mode_key !== 'normal') {
        const delBtn = document.createElement('button');
        delBtn.className = 'btn btn-danger';
        delBtn.style.padding = '5px 10px';
        delBtn.textContent = 'Delete';
        delBtn.onclick = async () => {
          if (!confirm(`Delete mode "${m.label}"?`)) return;
          await api('/api/admin', 'POST', { action: 'delete_mode', payload: { mode_key: m.mode_key } });
          toast('Mode deleted.');
          loadDashboard();
        };
        actions.appendChild(delBtn);
      }
      div.appendChild(actions);
      manage.appendChild(div);
    });
  }
}

function renderContacts(filter = '') {
  const list = document.getElementById('contactList');
  if (!list) return;
  list.innerHTML = '';
  const q = filter.toLowerCase();
  const filtered = state.conversations.filter(
    (c) =>
      (c.sender_name || '').toLowerCase().includes(q) ||
      (c.sender_id || '').toLowerCase().includes(q) ||
      (c.tag || '').toLowerCase().includes(q) ||
      (c.last_message || '').toLowerCase().includes(q)
  );

  if (!filtered.length) {
    list.innerHTML = '<div style="padding:20px;text-align:center;color:#94a3b8;font-size:13px;">No conversations yet.</div>';
    return;
  }

  filtered.forEach((c) => {
    const div = document.createElement('div');
    const isActive =
      state.activeThread &&
      state.activeThread.sender_id === c.sender_id &&
      state.activeThread.channel === c.channel;
    div.className = `wp-contact-item ${isActive ? 'active' : ''}`;

    const isWp = c.channel === 'whatsapp';
    const isMuted = c.is_muted_forever || c.tag === 'muted' || (c.ai_muted_until && Date.parse(c.ai_muted_until) > Date.now());
    const badges = [
      c.is_urgent ? '<span class="badge badge-red" style="font-size:10px;padding:1px 6px;">URGENT</span>' : '',
      c.tag && c.tag !== 'default' ? `<span class="badge badge-blue" style="font-size:10px;padding:1px 6px;">${escHtml(c.tag.toUpperCase())}</span>` : '',
      isMuted ? '<span class="badge badge-amber" style="font-size:10px;padding:1px 6px;">AI MUTED</span>' : ''
    ].filter(Boolean).join(' ');

    const initials = (c.sender_name || c.sender_id || '?').slice(0, 2).toUpperCase();
    div.innerHTML = `
      <div class="chat-avatar" style="background:${isWp ? '#00a884' : '#4f46e5'};flex-shrink:0;">
        ${isWp ? '<i class="fab fa-whatsapp"></i>' : escHtml(initials)}
      </div>
      <div class="wp-contact-info">
        <div class="wp-contact-top">
          <span class="wp-contact-name">${escHtml(c.sender_name || c.sender_id)}</span>
          <span class="wp-contact-time">${escHtml(formatTime(c.last_time))}</span>
        </div>
        ${badges ? `<div style="margin:2px 0;display:flex;gap:4px;flex-wrap:wrap;">${badges}</div>` : ''}
        <div class="wp-contact-preview">${escHtml(c.last_message)}</div>
      </div>
    `;
    div.onclick = () => openThread(c);
    list.appendChild(div);
  });
}

async function openThread(contact) {
  state.activeThread = contact;
  renderContacts(document.getElementById('contactSearch')?.value || '');

  const isWp = contact.channel === 'whatsapp';
  const isAdmin = state.currentUser?.role === 'admin';
  const canReply = isAdmin || Boolean(state.currentUser?.permissions?.manual_reply);

  document.getElementById('inboxTitle').textContent = contact.sender_name || contact.sender_id;
  document.getElementById('inboxSub').textContent = isWp
    ? `WhatsApp · +${contact.sender_id}`
    : `Web Test Chat · ${contact.sender_id}`;
  document.getElementById('inboxAvatar').style.background = isWp ? '#00a884' : '#4f46e5';
  document.getElementById('inboxAvatar').innerHTML = isWp
    ? '<i class="fab fa-whatsapp"></i>'
    : '<i class="fas fa-globe"></i>';

  const blockBtn = document.getElementById('blockContactBtn');
  if (blockBtn) blockBtn.style.display = isWp && isAdmin ? 'inline-flex' : 'none';
  const clearUrgBtn = document.getElementById('clearUrgentBtn');
  if (clearUrgBtn) clearUrgBtn.style.display = isWp && isAdmin && contact.is_urgent ? 'inline-flex' : 'none';
  const replyBar = document.getElementById('inboxReplyBar');
  if (replyBar) replyBar.style.display = isWp && canReply ? 'flex' : 'none';
  const ctrlBar = document.getElementById('contactControlsBar');
  if (ctrlBar) ctrlBar.style.display = isWp && isAdmin ? 'flex' : 'none';

  const box = document.getElementById('inboxMessages');
  box.innerHTML = '<div style="margin:auto;color:#667781;">Loading chat...</div>';

  try {
    const data = await api(
      `/api/admin?thread=${encodeURIComponent(contact.sender_id)}&channel=${encodeURIComponent(contact.channel)}`
    );
    box.innerHTML = '';
    (data.messages || []).forEach((m) => box.appendChild(createWpBubble(m, false)));
    box.scrollTop = box.scrollHeight;

    if (isWp && isAdmin) {
      const prof = data.profile || {};
      const used = Number(data.todayUserUsage?.ai_count || 0);
      const cap = prof.daily_limit_override !== null && prof.daily_limit_override !== undefined
        ? (prof.daily_limit_override === -1 ? '∞' : prof.daily_limit_override)
        : (state.settings.max_daily_per_user || '∞');
      document.getElementById('contactUsageBadge').textContent = `${used} / ${cap} AI today`;
      document.getElementById('contactTagSelect').value = prof.tag || 'default';
      document.getElementById('contactLimitOverride').value = prof.daily_limit_override ?? '';
      document.getElementById('contactCustomPrompt').value = prof.custom_prompt || '';

      const mutedNow = prof.ai_muted_until && Date.parse(prof.ai_muted_until) > Date.now();
      const muteBtn = document.getElementById('toggleContactMuteBtn');
      const minsLeft = mutedNow ? Math.ceil((Date.parse(prof.ai_muted_until) - Date.now()) / 60000) : 0;
      muteBtn.textContent = mutedNow ? `Resume AI (${minsLeft}m left)` : `Mute AI ${state.settings.human_takeover_minutes || 45}m`;
      muteBtn.dataset.muted = mutedNow ? '1' : '0';
    }
  } catch (err) {
    box.innerHTML = `<div style="margin:auto;color:#ef4444;">${escHtml(err.message)}</div>`;
  }
}

document.getElementById('contactSearch')?.addEventListener('input', (e) => renderContacts(e.target.value));

document.getElementById('saveContactProfileBtn')?.addEventListener('click', async () => {
  if (!state.activeThread) return;
  try {
    await api('/api/admin', 'POST', {
      action: 'update_contact',
      payload: {
        sender_id: state.activeThread.sender_id,
        display_name: state.activeThread.sender_name,
        tag: document.getElementById('contactTagSelect').value,
        daily_limit_override: document.getElementById('contactLimitOverride').value,
        custom_prompt: document.getElementById('contactCustomPrompt').value.trim()
      }
    });
    toast('Contact profile saved!');
    await loadDashboard();
    await openThread(state.activeThread);
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('toggleContactMuteBtn')?.addEventListener('click', async (e) => {
  if (!state.activeThread) return;
  const isMuted = e.currentTarget.dataset.muted === '1';
  const mins = isMuted ? 0 : (Number(state.settings.human_takeover_minutes) || 45);
  try {
    await api('/api/admin', 'POST', {
      action: 'update_contact',
      payload: { sender_id: state.activeThread.sender_id, mute_minutes: mins }
    });
    toast(isMuted ? 'AI resumed for this contact.' : `AI muted for ${mins} minutes.`);
    await loadDashboard();
    await openThread(state.activeThread);
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('resetContactUsageBtn')?.addEventListener('click', async () => {
  if (!state.activeThread) return;
  try {
    await api('/api/admin', 'POST', {
      action: 'reset_user_usage',
      payload: { sender_id: state.activeThread.sender_id }
    });
    toast("Contact's daily AI count reset to 0.");
    await loadDashboard();
    await openThread(state.activeThread);
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('clearUrgentBtn')?.addEventListener('click', async () => {
  if (!state.activeThread) return;
  try {
    await api('/api/admin', 'POST', {
      action: 'update_contact',
      payload: { sender_id: state.activeThread.sender_id, is_urgent: false }
    });
    state.activeThread.is_urgent = false;
    toast('Urgent flag cleared.');
    await loadDashboard();
    await openThread(state.activeThread);
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('manualWpSendBtn')?.addEventListener('click', async () => {
  if (!state.activeThread || state.activeThread.channel !== 'whatsapp') return;
  const input = document.getElementById('manualWpInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  try {
    const sendRes = await api('/api/admin', 'POST', {
      action: 'send_manual_wp',
      payload: {
        to: state.activeThread.sender_id,
        sender_name: state.activeThread.sender_name,
        message: text
      }
    });
    toast(sendRes?.queued ? 'Queued! Sending via laptop bridge (~3s) & AI auto-muted for Human Takeover.' : 'Sent to WhatsApp!');
    await openThread(state.activeThread);
  } catch (err) {
    toast('WP Error: ' + err.message);
  }
});

document.getElementById('manualWpInput')?.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') document.getElementById('manualWpSendBtn')?.click();
});

document.getElementById('blockContactBtn')?.addEventListener('click', async () => {
  if (!state.activeThread) return;
  if (!confirm(`Block ${state.activeThread.sender_id} from messaging your bot?`)) return;
  try {
    await api('/api/admin', 'POST', { action: 'block_number', payload: { number: state.activeThread.sender_id } });
    toast('Number blocked.');
    loadDashboard();
  } catch (err) {
    toast(err.message);
  }
});

async function loadTestChat() {
  const data = await api('/api/chat');
  const box = document.getElementById('testMessages');
  if (!box) return;
  box.innerHTML = '';
  if (!data.messages?.length) {
    box.innerHTML = '<div style="margin:auto;color:#667781;font-size:13.5px;">Send a message or click the paperclip to test your AI! (Test Chat stays available 24/7.)</div>';
    return;
  }
  data.messages.forEach((m) => box.appendChild(createWpBubble(m, true)));
  box.scrollTop = box.scrollHeight;
}

async function sendTestMessage(isNonText = false, mediaType = '') {
  const input = document.getElementById('testMsgInput');
  const text = isNonText ? '' : input.value.trim();
  if (!isNonText && !text) return;
  if (!isNonText) input.value = '';

  const box = document.getElementById('testMessages');
  box.appendChild(createWpBubble({ role: 'user', content: isNonText ? `[Sent ${mediaType}]` : text, created_at: new Date().toISOString() }, true));
  box.scrollTop = box.scrollHeight;

  try {
    const data = await api('/api/chat', 'POST', { message: text, isNonText, mediaType });
    box.appendChild(createWpBubble({
      role: 'assistant',
      content: data.reply || '(Silent)',
      is_ai_reply: data.isAiReply,
      ai_tag_used: data.aiTag,
      reply_source: data.replySource,
      created_at: new Date().toISOString()
    }, true));
    box.scrollTop = box.scrollHeight;
    document.getElementById('kpiUsage').textContent = `${data.usageCount} / ${data.maxDailyMessages}`;
  } catch (err) {
    toast(err.message);
  }
}

document.getElementById('testSendBtn')?.addEventListener('click', () => sendTestMessage(false));
document.getElementById('testMsgInput')?.addEventListener('keypress', (e) => { if (e.key === 'Enter') sendTestMessage(false); });
document.getElementById('testAttachBtn')?.addEventListener('click', () => document.getElementById('testFileInput')?.click());
document.getElementById('testFileInput')?.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  e.target.value = '';
  sendTestMessage(true, file.type?.split('/')[0] || 'document');
});

async function loadDashboard() {
  const data = await api('/api/admin');
  const ov = document.getElementById('bootOverlay');
  if (ov) ov.classList.add('hidden');

  if (data.currentUser) applyRoleUI(data.currentUser);
  const isAdmin = (data.currentUser?.role || 'user') === 'admin';

  const s = data.settings || {};
  state.settings = s;
  state.conversations = data.conversations || [];
  state.modes = data.modes || [];

  // Header & Status
  document.getElementById('headerBotName').textContent = s.bot_name || 'Personal Assistant';
  document.getElementById('headerModeBadge').textContent = String(s.active_mode || 'normal').toUpperCase();
  document.getElementById('chatHeaderTitle').textContent = `${s.bot_name || 'Personal Assistant'} (Test Chat)`;
  const st = data.status || 'online';
  document.getElementById('statusDot').className = `status-dot ${st === 'online' ? '' : st}`;
  document.getElementById('chatSubDot').className = `status-dot ${st === 'online' ? '' : st}`;
  document.getElementById('statusText').textContent = `Bot ${st.charAt(0).toUpperCase() + st.slice(1)}`;
  document.getElementById('chatSubText').textContent = `WhatsApp: ${st.toUpperCase()} · Test Chat 24/7`;
  const note = document.getElementById('quickStatusNote');
  if (note) {
    note.textContent =
      st === 'online'
        ? 'WhatsApp bot is active and responding within active hours.'
        : st === 'paused'
        ? `Bot is paused (${s.paused_mode === 'reply' ? 'sends pause notice' : 'completely silent'}).`
        : `Outside active hours (${s.off_hours_mode === 'silent' ? 'completely silent' : s.off_hours_mode}).`;
  }

  // KPIs
  document.getElementById('kpiTotalMsgs').textContent = data.kpis.totalMessages;
  document.getElementById('kpiUrgentTrend').textContent = data.kpis.urgentContacts > 0 ? `🚨 ${data.kpis.urgentContacts} urgent chat(s)` : 'Saved in Supabase';
  document.getElementById('kpiUsage').textContent = `${data.kpis.todayUsage} / ${data.kpis.maxDailyMessages}`;
  document.getElementById('kpiPerUserHint').textContent = `Per-person cap: ${data.kpis.maxDailyPerUser || '∞'}/day`;
  document.getElementById('kpiFaqSaved').textContent = data.kpis.todayFaqSaved || 0;
  document.getElementById('kpiContactsTrend').textContent = `${data.kpis.activeContacts} active chats`;
  document.getElementById('kpiModel').textContent = data.kpis.currentModel || 'Not set';

  // Quick bot toggle (also visible to User if toggle_bot permission enabled)
  document.getElementById('quickBotToggle')?.classList.toggle('active', Boolean(s.bot_enabled));

  if (isAdmin) {
    renderModes(state.modes, s.active_mode || 'normal');

    // Quick schedule
    document.getElementById('quickSchedToggle').classList.toggle('active', s.schedule_enabled !== false);
    document.getElementById('quickOpenTime').value = s.open_time || '09:00';
    document.getElementById('quickCloseTime').value = s.close_time || '22:00';

    // Limits & Timing tab
    document.getElementById('lim_open_time').value = s.open_time || '09:00';
    document.getElementById('lim_close_time').value = s.close_time || '22:00';
    document.getElementById('limSchedToggle').classList.toggle('active', s.schedule_enabled !== false);
    document.getElementById('off_hours_mode').value = s.off_hours_mode || 'silent';
    document.getElementById('off_hours_cooldown_hours').value = s.off_hours_cooldown_hours ?? 12;
    document.getElementById('paused_mode').value = s.paused_mode || 'silent';
    document.getElementById('lim_max_daily_messages').value = s.max_daily_messages ?? 100;
    document.getElementById('max_daily_per_user').value = s.max_daily_per_user ?? 15;
    document.getElementById('burst_limit_count').value = s.burst_limit_count ?? 3;
    document.getElementById('burst_window_minutes').value = s.burst_window_minutes ?? 5;
    document.getElementById('limit_reached_mode').value = s.limit_reached_mode || 'silent';
    document.getElementById('limit_reached_reply').value = s.limit_reached_reply || '';
    document.getElementById('faqCountsToggle').classList.toggle('active', Boolean(s.faq_counts_toward_limit));
    document.getElementById('debounce_seconds').value = s.debounce_seconds ?? 6;
    document.getElementById('reply_delay_min_sec').value = s.reply_delay_min_sec ?? 4;
    document.getElementById('reply_delay_max_sec').value = s.reply_delay_max_sec ?? 8;
    document.getElementById('same_chat_cooldown_sec').value = s.same_chat_cooldown_sec ?? 15;
    document.getElementById('global_reply_gap_sec').value = s.global_reply_gap_sec ?? 4;
    document.getElementById('stale_message_max_age_sec').value = s.stale_message_max_age_sec ?? 120;
    document.getElementById('typingIndicatorToggle').classList.toggle('active', s.typing_indicator_enabled !== false);
    document.getElementById('markSeenToggle').classList.toggle('active', s.mark_seen_enabled !== false);
    document.getElementById('humanTakeoverToggle').classList.toggle('active', s.human_takeover_enabled !== false);
    document.getElementById('human_takeover_minutes').value = s.human_takeover_minutes ?? 45;

    // AI & Models Tab
    document.getElementById('llm_provider').value = s.llm_provider || 'gemini';
    document.getElementById('llm_base_url').value = s.llm_base_url || '';
    document.getElementById('llm_model').value = s.llm_model || '';
    document.getElementById('backup_llm_model').value = s.backup_llm_model || '';
    populateModelDropdown(s.llm_provider || 'gemini', s.llm_model || '');
    document.getElementById('llmKeyStatus').textContent = s.llm_api_key_masked ? `(Saved: ${s.llm_api_key_masked})` : '(Not set)';
    document.getElementById('llm_api_key').value = '';
    document.getElementById('system_prompt').value = s.system_prompt || '';
    document.getElementById('ai_memory').value = s.ai_memory || '';
    document.getElementById('max_daily_messages').value = s.max_daily_messages ?? 100;
    document.getElementById('max_tokens').value = s.max_tokens ?? 300;
    document.getElementById('history_window').value = s.history_window ?? 6;

    // Replies & Media Tab
    document.getElementById('bot_name').value = s.bot_name || 'Personal Assistant';
    document.getElementById('showAiTagToggle').classList.toggle('active', Boolean(s.show_ai_tag));
    document.getElementById('ai_reply_tag').value = s.ai_reply_tag || 'Reply by personal assistant';
    document.getElementById('non_text_reply').value = s.non_text_reply || '';
    document.getElementById('offline_reply').value = s.offline_reply || '';
    document.getElementById('mediaAiToggle').classList.toggle('active', Boolean(s.media_ai_enabled));
    document.getElementById('media_ai_daily_limit').value = s.media_ai_daily_limit ?? 10;

    // WhatsApp Hub Tab
    document.getElementById('wpEnabledToggle').classList.toggle('active', Boolean(s.wp_enabled));
    document.getElementById('wp_security_mode').value = s.wp_security_mode || 'public';
    document.getElementById('wp_owner_number').value = s.wp_owner_number || '';
    document.getElementById('ignored_numbers').value = s.ignored_numbers || '';
    document.getElementById('vip_numbers').value = s.vip_numbers || '';
    document.getElementById('wp_blocked_numbers').value = s.wp_blocked_numbers || '';
    document.getElementById('wp_allowed_numbers').value = s.wp_allowed_numbers || '';
    document.getElementById('wp_phone_number_id').value = s.wp_phone_number_id || '';
    document.getElementById('wp_verify_token').value = s.wp_verify_token || '';
    document.getElementById('wpTokenStatus').textContent = s.wp_access_token_masked ? `(Saved: ${s.wp_access_token_masked})` : '(Not set)';
    document.getElementById('wpSecretStatus').textContent = s.wp_app_secret_masked ? `(Saved: ${s.wp_app_secret_masked})` : '(Not set)';
    document.getElementById('wp_access_token').value = '';
    document.getElementById('wp_app_secret').value = '';
    document.getElementById('webhookUrl').textContent = `${window.location.origin}/api/whatsapp-webhook`;
    document.getElementById('wahaModeSelect').value = s.waha_mode || 'bridge';
    if (!document.getElementById('wahaTunnelUrlInput').value) {
      document.getElementById('wahaTunnelUrlInput').value = s.waha_url || '';
    }

    // Schedule & Digest Tab
    document.getElementById('dailyDigestToggle').classList.toggle('active', Boolean(s.daily_digest_enabled));
    document.getElementById('daily_digest_time').value = s.daily_digest_time || '22:00';
    document.getElementById('urgentAlertsToggle').classList.toggle('active', s.urgent_alerts_enabled !== false);
    document.getElementById('urgent_keywords').value = s.urgent_keywords || '';

    // Security & Privacy Tab
    document.getElementById('login_max_attempts').value = s.login_max_attempts ?? 5;
    document.getElementById('login_lockout_minutes').value = s.login_lockout_minutes ?? 15;
    document.getElementById('stormBreakerToggle').classList.toggle('active', s.storm_breaker_enabled !== false);
    document.getElementById('storm_max_new_senders').value = s.storm_max_new_senders ?? 10;
    document.getElementById('storm_window_minutes').value = s.storm_window_minutes ?? 10;
    document.getElementById('securityAlertToggle').classList.toggle('active', s.security_alert_to_owner !== false);
    document.getElementById('piiMaskingToggle').classList.toggle('active', s.pii_masking_enabled !== false);
    document.getElementById('promptGuardToggle').classList.toggle('active', s.prompt_injection_guard !== false);
    document.getElementById('blocked_topics').value = s.blocked_topics || '';
    document.getElementById('retention_days').value = String(s.retention_days ?? 0);

    // Knowledge Cards
    const kbList = document.getElementById('kbList');
    if (kbList) {
      kbList.innerHTML = '';
      (data.knowledge_cards || []).forEach((c) => {
        const div = document.createElement('div');
        div.className = 'list-item';
        div.innerHTML = `<span><strong>${escHtml(c.title)}</strong> <span class="badge ${c.is_active ? 'badge-green' : 'badge-amber'}">${c.is_active ? 'ON' : 'OFF'}</span><div class="text-muted">Keywords: ${escHtml(c.keywords)}</div><div>${escHtml(c.content)}</div></span>`;
        const btns = document.createElement('div');
        btns.className = 'flex-row';
        btns.style.gap = '6px';
        const tog = document.createElement('button');
        tog.className = 'btn btn-outline';
        tog.style.padding = '5px 8px';
        tog.textContent = c.is_active ? 'Disable' : 'Enable';
        tog.onclick = async () => {
          await api('/api/admin', 'POST', { action: 'toggle_kb', payload: { id: c.id, is_active: !c.is_active } });
          loadDashboard();
        };
        const del = document.createElement('button');
        del.className = 'btn btn-danger';
        del.style.padding = '5px 8px';
        del.textContent = 'Delete';
        del.onclick = async () => {
          await api('/api/admin', 'POST', { action: 'delete_kb', payload: { id: c.id } });
          loadDashboard();
        };
        btns.appendChild(tog);
        btns.appendChild(del);
        div.appendChild(btns);
        kbList.appendChild(div);
      });
    }

    // Scheduled Notifications
    const notifList = document.getElementById('notifList');
    if (notifList) {
      notifList.innerHTML = '';
      (data.notifications || []).forEach((n) => {
        const div = document.createElement('div');
        div.className = 'list-item';
        div.innerHTML = `<span><strong>${escHtml(n.time_hhmm)}</strong> — ${escHtml(n.message_text)} ${n.send_to_whatsapp ? '📱(WP)' : ''}</span>`;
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
    }

    // Security Logs
    const logList = document.getElementById('logList');
    if (logList) {
      logList.innerHTML = '';
      (data.logs || []).slice(0, 25).forEach((l) => {
        const div = document.createElement('div');
        div.className = 'list-item';
        div.innerHTML = `<span><strong>${escHtml(l.event_type)}</strong> (${escHtml(l.ip_address)}) — ${escHtml(l.details)}</span><span class="text-muted">${escHtml(new Date(l.created_at).toLocaleString())}</span>`;
        logList.appendChild(div);
      });
    }
  }

  // FAQs (available to Admin & Users with edit_faqs permission)
  const faqList = document.getElementById('faqList');
  if (faqList) {
    faqList.innerHTML = '';
    (data.faqs || []).forEach((f) => {
      const div = document.createElement('div');
      div.className = 'list-item';
      div.innerHTML = `<span><strong>"${escHtml(f.trigger_text)}"</strong> → ${escHtml(f.answer_text)}</span>`;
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
  }

  renderContacts(document.getElementById('contactSearch')?.value || '');
  return data;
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

async function quickToggleBot(nextVal, msg) {
  try {
    if (state.currentUser?.role === 'admin') {
      await savePartial({ bot_enabled: nextVal }, msg);
    } else {
      await api('/api/admin', 'POST', { action: 'toggle_bot_quick', payload: { bot_enabled: nextVal } });
      toast(msg);
      await loadDashboard();
    }
  } catch (err) {
    toast(err.message);
  }
}

// Toggle Switches
[
  'quickSchedToggle', 'limSchedToggle', 'faqCountsToggle', 'typingIndicatorToggle',
  'markSeenToggle', 'humanTakeoverToggle', 'showAiTagToggle', 'mediaAiToggle',
  'wpEnabledToggle', 'dailyDigestToggle', 'urgentAlertsToggle',
  'stormBreakerToggle', 'securityAlertToggle', 'piiMaskingToggle', 'promptGuardToggle'
].forEach((id) => {
  document.getElementById(id)?.addEventListener('click', (e) => e.currentTarget.classList.toggle('active'));
});

document.getElementById('quickBotToggle')?.addEventListener('click', () => quickToggleBot(!state.settings.bot_enabled, 'Bot status updated!'));
document.getElementById('quickOpenBtn')?.addEventListener('click', () => quickToggleBot(true, 'Bot Opened!'));
document.getElementById('quickCloseBtn')?.addEventListener('click', () => quickToggleBot(false, 'Bot Paused!'));

document.getElementById('quickSaveSchedBtn')?.addEventListener('click', () =>
  savePartial({
    open_time: document.getElementById('quickOpenTime').value,
    close_time: document.getElementById('quickCloseTime').value,
    schedule_enabled: document.getElementById('quickSchedToggle').classList.contains('active')
  }, 'Active hours saved!')
);

document.getElementById('saveLimitsTimingBtn')?.addEventListener('click', () =>
  savePartial({
    open_time: document.getElementById('lim_open_time').value,
    close_time: document.getElementById('lim_close_time').value,
    schedule_enabled: document.getElementById('limSchedToggle').classList.contains('active'),
    off_hours_mode: document.getElementById('off_hours_mode').value,
    off_hours_cooldown_hours: Number(document.getElementById('off_hours_cooldown_hours').value),
    paused_mode: document.getElementById('paused_mode').value,
    max_daily_messages: Number(document.getElementById('lim_max_daily_messages').value),
    max_daily_per_user: Number(document.getElementById('max_daily_per_user').value),
    burst_limit_count: Number(document.getElementById('burst_limit_count').value),
    burst_window_minutes: Number(document.getElementById('burst_window_minutes').value),
    limit_reached_mode: document.getElementById('limit_reached_mode').value,
    limit_reached_reply: document.getElementById('limit_reached_reply').value,
    faq_counts_toward_limit: document.getElementById('faqCountsToggle').classList.contains('active'),
    debounce_seconds: Number(document.getElementById('debounce_seconds').value),
    reply_delay_min_sec: Number(document.getElementById('reply_delay_min_sec').value),
    reply_delay_max_sec: Number(document.getElementById('reply_delay_max_sec').value),
    same_chat_cooldown_sec: Number(document.getElementById('same_chat_cooldown_sec').value),
    global_reply_gap_sec: Number(document.getElementById('global_reply_gap_sec').value),
    stale_message_max_age_sec: Number(document.getElementById('stale_message_max_age_sec').value),
    typing_indicator_enabled: document.getElementById('typingIndicatorToggle').classList.contains('active'),
    mark_seen_enabled: document.getElementById('markSeenToggle').classList.contains('active'),
    human_takeover_enabled: document.getElementById('humanTakeoverToggle').classList.contains('active'),
    human_takeover_minutes: Number(document.getElementById('human_takeover_minutes').value)
  }, 'Limits & timing rules saved! Syncing to laptop bridge in ~3s.')
);

document.getElementById('saveAiBtn')?.addEventListener('click', () =>
  savePartial({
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
  }, 'AI & Model settings saved & encrypted!')
);

document.getElementById('saveCustomModeBtn')?.addEventListener('click', async () => {
  const mode_key = document.getElementById('modeKeyInput').value.trim().toLowerCase();
  const label = document.getElementById('modeLabelInput').value.trim();
  const perUser = Number(document.getElementById('modePerUserLimit').value || 10);
  const addon = document.getElementById('modePromptAddon').value.trim();
  const enabled = document.getElementById('modeBotEnabled').value === 'true';
  if (!mode_key || !label) return toast('Enter Mode Key and Display Label.');
  try {
    await api('/api/admin', 'POST', {
      action: 'save_mode',
      payload: {
        mode_key,
        label,
        description: addon || (enabled ? `Per-user limit ${perUser}/day` : 'Silent mode'),
        config: {
          bot_enabled: enabled,
          max_daily_per_user: perUser,
          off_hours_mode: 'silent',
          paused_mode: 'silent',
          system_prompt_addon: addon
        }
      }
    });
    toast(`Mode "${label}" saved!`);
    document.getElementById('modeKeyInput').value = '';
    document.getElementById('modeLabelInput').value = '';
    document.getElementById('modePromptAddon').value = '';
    loadDashboard();
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('saveConfigBtn')?.addEventListener('click', () =>
  savePartial({
    bot_name: document.getElementById('bot_name').value,
    show_ai_tag: document.getElementById('showAiTagToggle').classList.contains('active'),
    ai_reply_tag: document.getElementById('ai_reply_tag').value,
    media_ai_enabled: document.getElementById('mediaAiToggle').classList.contains('active'),
    media_ai_daily_limit: Number(document.getElementById('media_ai_daily_limit').value),
    non_text_reply: document.getElementById('non_text_reply').value,
    offline_reply: document.getElementById('offline_reply').value
  }, 'Reply & Media settings saved!')
);

document.getElementById('saveWpBtn')?.addEventListener('click', () =>
  savePartial({
    wp_enabled: document.getElementById('wpEnabledToggle').classList.contains('active'),
    wp_security_mode: document.getElementById('wp_security_mode').value,
    wp_owner_number: document.getElementById('wp_owner_number').value,
    ignored_numbers: document.getElementById('ignored_numbers').value,
    vip_numbers: document.getElementById('vip_numbers').value,
    wp_blocked_numbers: document.getElementById('wp_blocked_numbers').value,
    wp_allowed_numbers: document.getElementById('wp_allowed_numbers').value,
    wp_phone_number_id: document.getElementById('wp_phone_number_id').value,
    wp_verify_token: document.getElementById('wp_verify_token').value,
    wp_access_token: document.getElementById('wp_access_token').value,
    wp_app_secret: document.getElementById('wp_app_secret').value
  }, 'WhatsApp config saved & encrypted!')
);

document.getElementById('saveDigestUrgentBtn')?.addEventListener('click', () =>
  savePartial({
    daily_digest_enabled: document.getElementById('dailyDigestToggle').classList.contains('active'),
    daily_digest_time: document.getElementById('daily_digest_time').value,
    urgent_alerts_enabled: document.getElementById('urgentAlertsToggle').classList.contains('active'),
    urgent_keywords: document.getElementById('urgent_keywords').value
  }, 'Digest & Urgent Alert settings saved!')
);

document.getElementById('sendDigestNowBtn')?.addEventListener('click', async () => {
  try {
    await api('/api/admin', 'POST', { action: 'send_digest_now' });
    toast('Daily Digest queued! Sending to your Owner WhatsApp in ~3s.');
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('saveSecurityBtn')?.addEventListener('click', () =>
  savePartial({
    login_max_attempts: Number(document.getElementById('login_max_attempts').value),
    login_lockout_minutes: Number(document.getElementById('login_lockout_minutes').value),
    storm_breaker_enabled: document.getElementById('stormBreakerToggle').classList.contains('active'),
    storm_max_new_senders: Number(document.getElementById('storm_max_new_senders').value),
    storm_window_minutes: Number(document.getElementById('storm_window_minutes').value),
    security_alert_to_owner: document.getElementById('securityAlertToggle').classList.contains('active'),
    pii_masking_enabled: document.getElementById('piiMaskingToggle').classList.contains('active'),
    prompt_injection_guard: document.getElementById('promptGuardToggle').classList.contains('active'),
    blocked_topics: document.getElementById('blocked_topics').value,
    retention_days: Number(document.getElementById('retention_days').value)
  }, 'Security & privacy rules saved!')
);

document.getElementById('revokeSessionsBtn')?.addEventListener('click', async () => {
  if (!confirm('Log out ALL devices and browsers immediately (including this one)?')) return;
  try {
    await api('/api/admin', 'POST', { action: 'revoke_all_sessions' });
    window.location.replace('/login.html');
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('exportBackupBtn')?.addEventListener('click', async () => {
  try {
    const data = await api('/api/admin?action=export_backup');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `chatflow-v4-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    toast('Backup JSON downloaded (API keys excluded for safety).');
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('importBackupBtn')?.addEventListener('click', () => document.getElementById('importBackupFile')?.click());
document.getElementById('importBackupFile')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  e.target.value = '';
  try {
    const parsed = JSON.parse(await file.text());
    if (!confirm('Import settings, FAQs, Knowledge Cards, and Modes from this backup?')) return;
    await api('/api/admin', 'POST', { action: 'import_backup', payload: parsed });
    toast('Configuration backup imported!');
    loadDashboard();
  } catch (err) {
    toast('Import error: ' + err.message);
  }
});

document.getElementById('testWpBtn')?.addEventListener('click', async () => {
  try {
    const testRes = await api('/api/admin', 'POST', { action: 'test_whatsapp' });
    toast(testRes?.queued ? 'Queued! Sending test message via laptop bridge in ~3s...' : 'Test WhatsApp sent!');
  } catch (err) {
    toast('WP Error: ' + err.message);
  }
});

document.getElementById('addFaqBtn')?.addEventListener('click', async () => {
  const trigger = document.getElementById('faqTrigger').value.trim();
  const answer = document.getElementById('faqAnswer').value.trim();
  if (!trigger || !answer) return toast('Enter trigger & answer');
  try {
    await api('/api/admin', 'POST', { action: 'add_faq', payload: { trigger, answer } });
    document.getElementById('faqTrigger').value = '';
    document.getElementById('faqAnswer').value = '';
    toast('FAQ added!');
    loadDashboard();
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('addKbBtn')?.addEventListener('click', async () => {
  const title = document.getElementById('kbTitle').value.trim();
  const keywords = document.getElementById('kbKeywords').value.trim();
  const content = document.getElementById('kbContent').value.trim();
  if (!title || !keywords || !content) return toast('Fill title, keywords, and content');
  try {
    await api('/api/admin', 'POST', { action: 'add_kb', payload: { title, keywords, content } });
    document.getElementById('kbTitle').value = '';
    document.getElementById('kbKeywords').value = '';
    document.getElementById('kbContent').value = '';
    toast('Knowledge card added!');
    loadDashboard();
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('addNotifBtn')?.addEventListener('click', async () => {
  const time = document.getElementById('notifTime').value;
  const message = document.getElementById('notifMsg').value.trim();
  const send_to_whatsapp = document.getElementById('notifWp').checked;
  if (!time || !message) return toast('Enter time & message');
  try {
    await api('/api/admin', 'POST', { action: 'add_notification', payload: { time, message, send_to_whatsapp } });
    document.getElementById('notifMsg').value = '';
    toast('Notification scheduled!');
    loadDashboard();
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('clearChatBtn')?.addEventListener('click', async () => {
  if (!confirm('Clear all chat history from Supabase?')) return;
  try {
    await api('/api/admin', 'POST', { action: 'clear_chat' });
    toast('All chat history cleared.');
    loadDashboard();
    loadTestChat();
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('refreshAllBtn')?.addEventListener('click', () => {
  loadDashboard();
  loadTestChat();
  if (state.currentUser?.role === 'admin') {
    refreshWahaUI().catch(() => {});
    loadUsers().catch(() => {});
  }
  toast('Refreshed!');
});

document.getElementById('logoutBtn')?.addEventListener('click', async () => {
  await fetch('/api/admin-logout', { method: 'POST' });
  window.location.replace('/login.html');
});

// WAHA Zero-Tunnel Bridge UI
async function refreshWahaUI() {
  const badge = document.getElementById('wahaStatusBadge');
  const bridgeBadge = document.getElementById('bridgeOnlineBadge');
  const msgEl = document.getElementById('wahaMsg');
  const hookNote = document.getElementById('wahaWebhookNote');
  const qrBox = document.getElementById('wahaQrBox');
  const qrImg = document.getElementById('wahaQrImg');
  if (!badge) return;

  try {
    const st = await api('/api/waha-control?action=status');
    const isBridge = (st.mode || 'bridge') !== 'direct';

    if (bridgeBadge) {
      bridgeBadge.style.display = 'inline-flex';
      bridgeBadge.textContent = isBridge ? (st.bridgeOnline ? 'Bridge: ONLINE' : 'Bridge: OFFLINE') : 'Direct URL Mode';
      bridgeBadge.className = 'badge ' + (isBridge ? (st.bridgeOnline ? 'badge-green' : 'badge-red') : 'badge-blue');
    }

    const status = st.status || 'STOPPED';
    badge.textContent = status;
    badge.className = 'badge ' + (
      status === 'WORKING' ? 'badge-green'
        : status === 'SCAN_QR_CODE' ? 'badge-blue'
        : ['UNREACHABLE', 'AUTH_ERROR', 'FAILED', 'BRIDGE_OFFLINE', 'WAHA_DOWN', 'SQL_NEEDED'].includes(status) ? 'badge-red'
        : 'badge-amber'
    );

    if (hookNote) hookNote.style.display = (isBridge && st.bridgeOnline && status === 'WORKING' && st.webhookOk === false) ? 'flex' : 'none';

    if (st.error) {
      msgEl.textContent = st.error;
      qrBox.style.display = 'none';
      return;
    }
    if (status === 'WORKING') {
      const namePart = st.me?.pushName ? ` (${st.me.pushName})` : '';
      msgEl.textContent = st.me?.id
        ? `Connected as +${st.me.id.split('@')[0]}${namePart}${isBridge ? ` · Synced ${st.lastSeenAgoSec ?? 0}s ago` : ''}`
        : 'Personal WhatsApp is connected and active!';
      qrBox.style.display = 'none';
      return;
    }
    if (status === 'SCAN_QR_CODE') {
      let qrDataUrl = st.qrDataUrl || '';
      if (!qrDataUrl) {
        const qr = await api('/api/waha-control?action=qr');
        if (qr.ok && qr.qrDataUrl) qrDataUrl = qr.qrDataUrl;
      }
      if (qrDataUrl) {
        qrImg.src = qrDataUrl;
        qrBox.style.display = 'block';
        msgEl.textContent = 'Scan the QR code below with WhatsApp on your phone.';
      } else {
        qrBox.style.display = 'none';
        msgEl.textContent = 'QR is loading from your laptop... wait 5 seconds and click Refresh.';
      }
      return;
    }
    msgEl.textContent = st.message || 'Session is stopped. Click "Start & Get QR" to connect.';
    qrBox.style.display = 'none';
  } catch (err) {
    badge.textContent = 'ERROR';
    badge.className = 'badge badge-red';
    msgEl.textContent = err.message;
  }
}

document.getElementById('saveWahaUrlBtn')?.addEventListener('click', async () => {
  const mode = document.getElementById('wahaModeSelect')?.value || 'bridge';
  const url = document.getElementById('wahaTunnelUrlInput')?.value.trim() || '';
  try {
    await api('/api/waha-control', 'POST', { action: 'save_mode', waha_mode: mode, waha_url: url });
    toast('Connection mode saved!');
    refreshWahaUI();
  } catch (err) {
    toast('Save error: ' + err.message);
  }
});

document.getElementById('wahaStartBtn')?.addEventListener('click', async () => {
  toast('Sending Start & Get QR command via Supabase...');
  try {
    await api('/api/waha-control', 'POST', { action: 'start' });
    setTimeout(refreshWahaUI, 4500);
    setTimeout(refreshWahaUI, 9500);
  } catch (err) {
    toast('Start error: ' + err.message);
  }
});

document.getElementById('wahaRefreshQrBtn')?.addEventListener('click', () => {
  api('/api/waha-control', 'POST', { action: 'refresh' }).catch(() => {});
  refreshWahaUI();
  setTimeout(refreshWahaUI, 3500);
  toast('Refreshing WhatsApp status...');
});

document.getElementById('wahaLogoutBtn')?.addEventListener('click', async () => {
  if (!confirm('Disconnect your personal WhatsApp session?')) return;
  try {
    await api('/api/waha-control', 'POST', { action: 'logout' });
    toast('Disconnect queued! Clearing session...');
    setTimeout(refreshWahaUI, 4500);
  } catch (err) {
    toast(err.message);
  }
});

// Users & Granular Permissions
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
    box.innerHTML = users.map((u) => {
      const p = u.permissions || {};
      const permBadges = u.role === 'admin'
        ? '<span class="badge badge-purple">FULL ACCESS</span>'
        : [
            p.view_chats ? 'Chats' : '',
            p.manual_reply ? 'Manual Reply' : '',
            p.edit_faqs ? 'FAQs' : '',
            p.toggle_bot ? 'Toggle Bot' : ''
          ].filter(Boolean).map(x => `<span class="badge badge-blue" style="font-size:10.5px;">${x}</span>`).join(' ');
      return `
        <div class="list-item" style="flex-wrap:wrap;">
          <div>
            <strong>${escHtml(u.display_name || u.username)}</strong> <span class="text-muted">(@${escHtml(u.username)})</span>
            <span class="badge ${u.role === 'admin' ? 'badge-blue' : 'badge-green'}" style="margin-left:6px;">${escHtml(String(u.role || 'user').toUpperCase())}</span>
            <span class="badge ${u.is_active ? 'badge-green' : 'badge-amber'}" style="margin-left:4px;">${u.is_active ? 'ACTIVE' : 'DISABLED'}</span>
            <div style="margin-top:5px;display:flex;gap:4px;flex-wrap:wrap;">${permBadges}</div>
          </div>
          <div class="flex-row" style="gap:6px;">
            <button class="btn btn-outline" style="padding:5px 10px;" onclick="switchUserRole(${Number(u.id)}, '${u.role === 'admin' ? 'user' : 'admin'}')">Make ${u.role === 'admin' ? 'User' : 'Admin'}</button>
            <button class="btn btn-outline" style="padding:5px 10px;" onclick="toggleUser(${Number(u.id)}, ${!u.is_active})">${u.is_active ? 'Disable' : 'Enable'}</button>
            <button class="btn btn-danger" style="padding:5px 10px;" onclick="deleteUser(${Number(u.id)})">Delete</button>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    box.textContent = err.message;
  }
}

window.toggleUser = async (id, is_active) => {
  try {
    await api('/api/users', 'POST', { action: 'toggle', id, is_active });
    toast(is_active ? 'User enabled.' : 'User disabled & active sessions revoked.');
    loadUsers();
  } catch (err) { toast(err.message); }
};

window.switchUserRole = async (id, role) => {
  try {
    await api('/api/users', 'POST', { action: 'role', id, role });
    toast(`Role changed to ${role.toUpperCase()}.`);
    loadUsers();
  } catch (err) { toast(err.message); }
};

window.deleteUser = async (id) => {
  if (!confirm('Delete this user account?')) return;
  try {
    await api('/api/users', 'POST', { action: 'delete', id });
    toast('User deleted.');
    loadUsers();
  } catch (err) { toast(err.message); }
};

document.getElementById('createUserBtn')?.addEventListener('click', async () => {
  const username = document.getElementById('newUsername').value.trim();
  const display_name = document.getElementById('newDisplayName').value.trim();
  const password = document.getElementById('newUserPassword').value;
  const role = document.getElementById('newUserRole').value;
  const permissions = {
    view_chats: document.getElementById('permViewChats').checked,
    manual_reply: document.getElementById('permManualReply').checked,
    edit_faqs: document.getElementById('permEditFaqs').checked,
    toggle_bot: document.getElementById('permToggleBot').checked
  };
  try {
    await api('/api/users', 'POST', { action: 'create', username, display_name, password, role, permissions });
    toast('Account created!');
    document.getElementById('newUsername').value = '';
    document.getElementById('newDisplayName').value = '';
    document.getElementById('newUserPassword').value = '';
    loadUsers();
  } catch (err) {
    toast(err.message);
  }
});

// Initial Boot
(async function init() {
  try {
    const data = await loadDashboard();
    await loadTestChat().catch(() => {});
    if (data?.currentUser?.role === 'admin') {
      refreshWahaUI().catch(() => {});
      loadUsers().catch(() => {});
    }
  } catch (err) {
    if (String(err.message).includes('Redirecting')) return;
    const title = document.getElementById('bootTitle');
    const sub = document.getElementById('bootSub');
    const errEl = document.getElementById('bootErr');
    const actions = document.getElementById('bootActions');
    if (title) title.textContent = 'Unable to Load Dashboard';
    if (sub) sub.textContent = 'Check your Vercel Environment Variables & run v4.0 SQL in Supabase:';
    if (errEl) { errEl.textContent = err.message; errEl.style.display = 'block'; }
    if (actions) actions.style.display = 'flex';
  }
})();
