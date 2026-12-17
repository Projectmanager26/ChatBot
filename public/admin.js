async function adminFetch(url, method = 'GET', body = null) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' }
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function showPanel(loggedIn) {
  document.getElementById('loginCard').classList.toggle('hidden', loggedIn);
  document.getElementById('panel').classList.toggle('hidden', !loggedIn);
  document.getElementById('logoutBtn').classList.toggle('hidden', !loggedIn);
}

async function loadAdmin() {
  const data = await adminFetch('/api/admin');
  const s = data.settings;

  document.getElementById('bot_enabled').checked = s.bot_enabled;
  document.getElementById('open_hour').value = s.open_hour;
  document.getElementById('close_hour').value = s.close_hour;
  document.getElementById('web_chat_pin').value = s.web_chat_pin || '';
  document.getElementById('offline_reply').value = s.offline_reply;
  document.getElementById('max_daily_messages').value = s.max_daily_messages;
  document.getElementById('max_tokens').value = s.max_tokens;
  document.getElementById('history_window').value = s.history_window;
  document.getElementById('show_ai_tag').checked = s.show_ai_tag;
  document.getElementById('ai_reply_tag').value = s.ai_reply_tag || 'Reply by personal assistant';

  document.getElementById('llm_base_url').value = s.llm_base_url || '';
  document.getElementById('llm_model').value = s.llm_model || '';
  document.getElementById('backup_llm_model').value = s.backup_llm_model || '';
  document.getElementById('system_prompt').value = s.system_prompt || '';
  document.getElementById('ai_memory').value = s.ai_memory || '';

  document.getElementById('wp_enabled').checked = s.wp_enabled;
  document.getElementById('wp_security_mode').value = s.wp_security_mode || 'owner_only';
  document.getElementById('wp_owner_number').value = s.wp_owner_number || '';
  document.getElementById('wp_allowed_numbers').value = s.wp_allowed_numbers || '';
  document.getElementById('wp_blocked_numbers').value = s.wp_blocked_numbers || '';
  document.getElementById('wp_phone_number_id').value = s.wp_phone_number_id || '';
  document.getElementById('wp_verify_token').value = s.wp_verify_token || '';

  document.getElementById('llmKeyStatus').textContent = s.llm_api_key_masked ? `(Saved: ${s.llm_api_key_masked})` : '(Not set)';
  document.getElementById('wpTokenStatus').textContent = s.wp_access_token_masked ? `(Saved: ${s.wp_access_token_masked})` : '(Not set)';
  document.getElementById('wpSecretStatus').textContent = s.wp_app_secret_masked ? `(Saved: ${s.wp_app_secret_masked})` : '(Not set)';
  document.getElementById('webhookUrl').textContent = `${window.location.origin}/api/whatsapp-webhook`;

  // Clear password inputs after save
  document.getElementById('llm_api_key').value = '';
  document.getElementById('wp_access_token').value = '';
  document.getElementById('wp_app_secret').value = '';

  // Render FAQs
  const faqList = document.getElementById('faqList');
  faqList.innerHTML = '';
  (data.faqs || []).forEach(f => {
    const div = document.createElement('div');
    div.className = 'list-item';
    div.innerHTML = `<span><strong>"${f.trigger_text}"</strong> → ${f.answer_text}</span>`;
    const btn = document.createElement('button');
    btn.className = 'danger small';
    btn.textContent = 'Delete';
    btn.onclick = async () => {
      await adminFetch('/api/admin', 'POST', { action: 'delete_faq', payload: { id: f.id } });
      loadAdmin();
    };
    div.appendChild(btn);
    faqList.appendChild(div);
  });

  // Render Notifications
  const notifList = document.getElementById('notifList');
  notifList.innerHTML = '';
  (data.notifications || []).forEach(n => {
    const div = document.createElement('div');
    div.className = 'list-item';
    div.innerHTML = `<span><strong>${n.time_hhmm}</strong> — ${n.message_text} ${n.send_to_whatsapp ? '📱(WP)' : ''}</span>`;
    const btn = document.createElement('button');
    btn.className = 'danger small';
    btn.textContent = 'Delete';
    btn.onclick = async () => {
      await adminFetch('/api/admin', 'POST', { action: 'delete_notification', payload: { id: n.id } });
      loadAdmin();
    };
    div.appendChild(btn);
    notifList.appendChild(div);
  });

  // Render Security Logs
  const logList = document.getElementById('logList');
  logList.innerHTML = '';
  (data.logs || []).slice(0, 10).forEach(l => {
    const div = document.createElement('div');
    div.className = 'list-item';
    div.innerHTML = `<span><strong>${l.event_type}</strong> (${l.ip_address}) — ${l.details}</span><span class="meta">${new Date(l.created_at).toLocaleString()}</span>`;
    logList.appendChild(div);
  });
}

document.getElementById('loginBtn').onclick = async () => {
  try {
    await adminFetch('/api/admin-login', 'POST', { password: document.getElementById('pw').value });
    document.getElementById('pw').value = '';
    showPanel(true);
    await loadAdmin();
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('logoutBtn').onclick = async () => {
  await adminFetch('/api/admin-logout', 'POST');
  showPanel(false);
};

document.getElementById('saveSettingsBtn').onclick = async () => {
  try {
    await adminFetch('/api/admin', 'POST', {
      action: 'save_settings',
      payload: {
        bot_enabled: document.getElementById('bot_enabled').checked,
        open_hour: Number(document.getElementById('open_hour').value),
        close_hour: Number(document.getElementById('close_hour').value),
        web_chat_pin: document.getElementById('web_chat_pin').value,
        offline_reply: document.getElementById('offline_reply').value,
        max_daily_messages: Number(document.getElementById('max_daily_messages').value),
        max_tokens: Number(document.getElementById('max_tokens').value),
        history_window: Number(document.getElementById('history_window').value),
        show_ai_tag: document.getElementById('show_ai_tag').checked,
        ai_reply_tag: document.getElementById('ai_reply_tag').value,
        llm_base_url: document.getElementById('llm_base_url').value,
        llm_model: document.getElementById('llm_model').value,
        backup_llm_model: document.getElementById('backup_llm_model').value,
        llm_api_key: document.getElementById('llm_api_key').value,
        system_prompt: document.getElementById('system_prompt').value,
        ai_memory: document.getElementById('ai_memory').value,
        wp_enabled: document.getElementById('wp_enabled').checked,
        wp_security_mode: document.getElementById('wp_security_mode').value,
        wp_owner_number: document.getElementById('wp_owner_number').value,
        wp_allowed_numbers: document.getElementById('wp_allowed_numbers').value,
        wp_blocked_numbers: document.getElementById('wp_blocked_numbers').value,
        wp_phone_number_id: document.getElementById('wp_phone_number_id').value,
        wp_verify_token: document.getElementById('wp_verify_token').value,
        wp_access_token: document.getElementById('wp_access_token').value,
        wp_app_secret: document.getElementById('wp_app_secret').value
      }
    });
    alert('All settings saved & encrypted securely!');
    await loadAdmin();
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('testWpBtn').onclick = async () => {
  try {
    await adminFetch('/api/admin', 'POST', { action: 'test_whatsapp' });
    alert('Test WhatsApp message sent to your Owner Number!');
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('addFaqBtn').onclick = async () => {
  const trigger = document.getElementById('faqTrigger').value;
  const answer = document.getElementById('faqAnswer').value;
  if (!trigger || !answer) return alert('Enter both trigger and answer');
  try {
    await adminFetch('/api/admin', 'POST', { action: 'add_faq', payload: { trigger, answer } });
    document.getElementById('faqTrigger').value = '';
    document.getElementById('faqAnswer').value = '';
    loadAdmin();
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('addNotifBtn').onclick = async () => {
  const time = document.getElementById('notifTime').value;
  const message = document.getElementById('notifMsg').value;
  const send_to_whatsapp = document.getElementById('notifWp').checked;
  if (!time || !message) return alert('Enter both time and message');
  try {
    await adminFetch('/api/admin', 'POST', {
      action: 'add_notification',
      payload: { time, message, send_to_whatsapp }
    });
    document.getElementById('notifMsg').value = '';
    loadAdmin();
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('clearChatBtn').onclick = async () => {
  if (!confirm('Clear all chat history from Supabase?')) return;
  try {
    await adminFetch('/api/admin', 'POST', { action: 'clear_chat' });
    alert('Chat history cleared.');
  } catch (err) {
    alert(err.message);
  }
};

// Auto-check if session cookie is already valid
loadAdmin().then(() => showPanel(true)).catch(() => showPanel(false));
