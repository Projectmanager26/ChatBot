const http = require('http');

const WAHA_LOCAL_URL = (process.env.WAHA_LOCAL_URL || 'http://waha:3000').replace(/\/$/, '');
const WAHA_API_KEY = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();
const BRIDGE_SECRET = (process.env.BRIDGE_SECRET || WAHA_API_KEY).trim();
const APP_URL = (process.env.APP_URL || 'https://pranav-chatbot.vercel.app').replace(/\/$/, '');
const WEBHOOK_PORT = Number(process.env.WEBHOOK_PORT || 3002);
const POLL_MS = Math.max(2000, Number(process.env.POLL_MS || 3000));
const LOCAL_HOOK_URL = `http://waha-bridge:${WEBHOOK_PORT}/webhook`;

// Live dynamic config synced from Supabase via /api/bridge-sync
let liveConfig = {
  bot_enabled: true,
  wp_enabled: true,
  debounce_seconds: 6,
  reply_delay_min_sec: 4,
  reply_delay_max_sec: 8,
  same_chat_cooldown_sec: 15,
  global_reply_gap_sec: 4,
  typing_indicator_enabled: true,
  mark_seen_enabled: true,
  stale_message_max_age_sec: 120,
  human_takeover_enabled: true,
  human_takeover_minutes: 45,
  media_ai_enabled: false
};

const seenIds = new Set();
const pendingResults = [];
const pendingBatches = new Map(); // chatId -> { texts: [], latestBody, resolvedPhone, pushName, media, timer }
const lastChatReplyAt = new Map(); // chatId -> timestamp ms
const botSentIds = new Map(); // msgId -> timestamp ms
const botSentTexts = []; // { chatId, text, at }
const outgoingQueue = [];

let lastGlobalReplyAt = 0;
let processingQueue = false;
let syncing = false;
let forceFastSync = false;
let lastMinuteKey = '';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function rememberMsgId(id) {
  if (!id) return false;
  if (seenIds.has(id)) return true;
  seenIds.add(id);
  if (seenIds.size > 300) {
    const first = seenIds.values().next().value;
    seenIds.delete(first);
  }
  return false;
}

function recordBotSent(chatId, text, msgId = '') {
  const now = Date.now();
  if (msgId) botSentIds.set(String(msgId), now);
  botSentTexts.push({ chatId: String(chatId), text: String(text || '').trim().slice(0, 120), at: now });
  // Cleanup old entries > 30s
  for (const [k, ts] of botSentIds.entries()) {
    if (now - ts > 30000) botSentIds.delete(k);
  }
  while (botSentTexts.length > 0 && now - botSentTexts[0].at > 30000) {
    botSentTexts.shift();
  }
}

function wasSentByBot(chatId, text, msgId = '') {
  const now = Date.now();
  if (msgId && botSentIds.has(String(msgId))) return true;
  const normText = String(text || '').trim().slice(0, 120);
  if (!normText) return false;
  return botSentTexts.some(
    (item) => now - item.at <= 20000 && item.text === normText && (item.chatId === String(chatId) || !item.chatId)
  );
}

async function wahaRequest(path, options = {}) {
  const headers = { 'X-Api-Key': WAHA_API_KEY, ...(options.headers || {}) };
  return fetch(`${WAHA_LOCAL_URL}${path}`, {
    ...options,
    headers,
    signal: AbortSignal.timeout(12000)
  });
}

async function readWahaState() {
  try {
    const r = await wahaRequest('/api/sessions/default');
    if (r.status === 404) {
      return { status: 'STOPPED', phone: '', push_name: '', qr_data_url: '', webhook_url: '', last_error: '' };
    }
    if (!r.ok) {
      return { status: 'WAHA_ERROR', phone: '', push_name: '', qr_data_url: '', webhook_url: '', last_error: `WAHA returned HTTP ${r.status}` };
    }
    const data = await r.json();
    const status = data.status || 'STOPPED';
    const rawId = data.me?.id || '';
    const phone = rawId ? String(rawId).split('@')[0].replace(/\D/g, '') : '';
    const pushName = data.me?.pushName || '';
    const webhookUrl = data.config?.webhooks?.[0]?.url || '';
    let qrDataUrl = '';

    if (status === 'SCAN_QR_CODE') {
      try {
        const qrRes = await wahaRequest('/api/default/auth/qr', { headers: { Accept: 'image/png' } });
        if (qrRes.ok && (qrRes.headers.get('content-type') || '').includes('image')) {
          const buf = Buffer.from(await qrRes.arrayBuffer());
          qrDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
        }
      } catch {}
    }

    return { status, phone, push_name: pushName, qr_data_url: qrDataUrl, webhook_url: webhookUrl, last_error: '' };
  } catch (err) {
    return { status: 'WAHA_DOWN', phone: '', push_name: '', qr_data_url: '', webhook_url: '', last_error: `Cannot reach local WAHA container: ${err.message}` };
  }
}

async function resolveLocalLid(rawFrom) {
  if (!rawFrom || !rawFrom.includes('@lid')) return '';
  try {
    const r = await wahaRequest(`/api/default/lids/${encodeURIComponent(rawFrom)}`);
    if (r.ok) {
      const d = await r.json();
      const pn = d?.pn || d?.phoneNumber || '';
      if (pn) return String(pn).split('@')[0].replace(/\D/g, '');
    }
  } catch {}
  return '';
}

async function fetchLocalMedia(mediaObj) {
  if (!mediaObj?.url) return null;
  try {
    const localUrl = String(mediaObj.url).replace(/^https?:\/\/[^/]+/i, WAHA_LOCAL_URL);
    const r = await fetch(localUrl, {
      headers: { 'X-Api-Key': WAHA_API_KEY },
      signal: AbortSignal.timeout(10000)
    });
    if (!r.ok) return null;
    const mime = mediaObj.mimetype || r.headers.get('content-type') || '';
    if (!mime.startsWith('image/') && !mime.startsWith('audio/')) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 3 * 1024 * 1024) return null; // Cap at 3MB
    return { base64: buf.toString('base64'), mime };
  } catch {
    return null;
  }
}

async function sendLocalText(chatId, text, opts = {}) {
  const safeText = String(text || '').slice(0, 4096);
  const { natural = false } = opts;

  if (natural) {
    if (liveConfig.mark_seen_enabled) {
      await wahaRequest('/api/sendSeen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: 'default', chatId })
      }).catch(() => {});
    }

    const minMs = Math.max(0, Number(liveConfig.reply_delay_min_sec || 0)) * 1000;
    const maxMs = Math.max(minMs, Number(liveConfig.reply_delay_max_sec || 0) * 1000);
    const totalDelay = maxMs > minMs ? minMs + Math.floor(Math.random() * (maxMs - minMs)) : minMs;

    if (liveConfig.typing_indicator_enabled && totalDelay >= 1200) {
      const preWait = Math.min(2000, Math.floor(totalDelay * 0.35));
      const typingWait = Math.min(6000, totalDelay - preWait);
      if (preWait > 0) await sleep(preWait);
      await wahaRequest('/api/startTyping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: 'default', chatId })
      }).catch(() => {});
      await sleep(typingWait);
      await wahaRequest('/api/stopTyping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: 'default', chatId })
      }).catch(() => {});
    } else if (totalDelay > 0) {
      await sleep(totalDelay);
    }
  }

  recordBotSent(chatId, safeText);
  const r = await wahaRequest('/api/sendText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session: 'default', chatId, text: safeText })
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    throw new Error(`WAHA sendText HTTP ${r.status}: ${txt.slice(0, 180)}`);
  }
  const resp = await r.json().catch(() => ({}));
  if (resp?.id) recordBotSent(chatId, safeText, resp.id);
}

// Sequential Outgoing Queue: Enforces global gap + per-chat cooldown dynamically!
function enqueueReply(item) {
  outgoingQueue.push(item);
  processOutgoingQueue();
}

async function processOutgoingQueue() {
  if (processingQueue) return;
  processingQueue = true;
  try {
    while (outgoingQueue.length > 0) {
      const item = outgoingQueue.shift();
      const now = Date.now();

      if (!item.skipDelay) {
        const globalGapMs = Math.max(0, Number(liveConfig.global_reply_gap_sec || 0)) * 1000;
        const waitGlobal = lastGlobalReplyAt ? Math.max(0, globalGapMs - (now - lastGlobalReplyAt)) : 0;

        const sameChatGapMs = Math.max(0, Number(liveConfig.same_chat_cooldown_sec || 0)) * 1000;
        const lastSame = lastChatReplyAt.get(item.chatId) || 0;
        const waitSame = lastSame ? Math.max(0, sameChatGapMs - (now - lastSame)) : 0;

        const neededWait = Math.max(waitGlobal, waitSame);
        if (neededWait > 0) {
          console.log(`[bridge] Spacing reply to ${item.label} by ${Math.round(neededWait / 1000)}s`);
          await sleep(neededWait);
        }
      }

      try {
        await sendLocalText(item.chatId, item.text, { natural: !item.skipDelay });
        const sentAt = Date.now();
        lastGlobalReplyAt = sentAt;
        if (!item.skipDelay) lastChatReplyAt.set(item.chatId, sentAt);
        console.log(`[bridge] Replied to ${item.label}`);
      } catch (err) {
        console.error(`[bridge] Send failed for ${item.label}:`, err.message);
      }
    }
  } finally {
    processingQueue = false;
  }
}

async function startOrRepairWahaSession() {
  const configBody = {
    name: 'default',
    config: {
      webhooks: [{ url: LOCAL_HOOK_URL, events: ['message.any', 'session.status'] }]
    }
  };

  try {
    await wahaRequest('/api/sessions/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'default' })
    });
  } catch {}
  await sleep(1200);

  try {
    await wahaRequest('/api/sessions/default', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(configBody)
    });
  } catch {}

  const startRes = await wahaRequest('/api/sessions/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(configBody)
  });

  if (!startRes.ok && startRes.status !== 422) {
    const txt = await startRes.text().catch(() => '');
    throw new Error(`Start HTTP ${startRes.status}: ${txt.slice(0, 180)}`);
  }
  await sleep(2500);
}

async function executeCommand(cmd) {
  console.log(`[bridge] Executing command #${cmd.id}: ${cmd.command}`);
  if (cmd.command === 'start') {
    await startOrRepairWahaSession();
    forceFastSync = true;
    return;
  }
  if (cmd.command === 'logout') {
    const r = await wahaRequest('/api/sessions/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'default' })
    });
    if (!r.ok && r.status !== 404) {
      const txt = await r.text().catch(() => '');
      throw new Error(`Logout HTTP ${r.status}: ${txt.slice(0, 180)}`);
    }
    forceFastSync = true;
    return;
  }
  if (cmd.command === 'refresh') {
    forceFastSync = true;
    return;
  }
  if (cmd.command === 'send_text') {
    const p = cmd.payload || {};
    const chatId = p.chatId || (p.phone ? `${String(p.phone).replace(/\D/g, '')}@c.us` : '');
    if (!chatId || !p.text) throw new Error('Missing chatId or text');
    await sendLocalText(chatId, p.text, { natural: false });
    return;
  }
  throw new Error(`Unknown command: ${cmd.command}`);
}

async function syncOnce() {
  if (syncing) return;
  syncing = true;
  try {
    const state = await readWahaState();
    const resultsBatch = pendingResults.splice(0, pendingResults.length);

    // Send minute tick once per minute for exact-minute scheduler & nightly digest
    const minuteKey = new Date().toISOString().slice(0, 16);
    const tick = minuteKey !== lastMinuteKey;
    if (tick) lastMinuteKey = minuteKey;

    const res = await fetch(`${APP_URL}/api/bridge-sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Key': BRIDGE_SECRET
      },
      body: JSON.stringify({ state, results: resultsBatch, tick }),
      signal: AbortSignal.timeout(12000)
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.error(`[bridge] Sync HTTP ${res.status}: ${txt.slice(0, 200)}`);
      return;
    }

    const data = await res.json();
    if (data.config && typeof data.config === 'object') {
      liveConfig = { ...liveConfig, ...data.config };
    }

    const commands = Array.isArray(data.commands) ? data.commands : [];
    for (const cmd of commands) {
      try {
        await executeCommand(cmd);
        pendingResults.push({ id: cmd.id, status: 'done', error: '' });
      } catch (cmdErr) {
        console.error(`[bridge] Command #${cmd.id} failed:`, cmdErr.message);
        pendingResults.push({ id: cmd.id, status: 'failed', error: cmdErr.message });
      }
    }

    if (commands.length > 0 || forceFastSync) {
      forceFastSync = false;
      const freshState = await readWahaState();
      const freshResults = pendingResults.splice(0, pendingResults.length);
      await fetch(`${APP_URL}/api/bridge-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Bridge-Key': BRIDGE_SECRET },
        body: JSON.stringify({ state: freshState, results: freshResults, tick: false }),
        signal: AbortSignal.timeout(12000)
      }).catch(() => {});
    }
  } catch (err) {
    console.error('[bridge] Sync error:', err.message);
  } finally {
    syncing = false;
  }
}

async function flushContactBatch(chatId) {
  const batch = pendingBatches.get(chatId);
  if (!batch) return;
  pendingBatches.delete(chatId);

  const mergedText = batch.texts.filter(Boolean).join('\n').trim();
  const body = {
    ...batch.latestBody,
    payload: {
      ...(batch.latestBody.payload || {}),
      from: chatId,
      body: mergedText,
      hasMedia: Boolean(batch.hasMedia)
    },
    resolvedPhone: batch.resolvedPhone,
    pushName: batch.pushName,
    mediaType: batch.mediaType || '',
    mediaBase64: batch.media?.base64 || '',
    mediaMime: batch.media?.mime || ''
  };

  const label = batch.resolvedPhone || chatId;
  console.log(`[bridge] Processing ${batch.texts.length} grouped msg(s) from ${label}`);

  try {
    const fwd = await fetch(`${APP_URL}/api/waha-webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Key': BRIDGE_SECRET,
        'X-Bridge-Mode': '1'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(28000)
    });

    const data = await fwd.json().catch(() => ({}));
    if (data.ok && data.replyText && !data.silent) {
      enqueueReply({
        chatId: data.chatId || chatId,
        text: data.replyText,
        label,
        skipDelay: Boolean(data.skipDelay)
      });
    } else if (data.silent) {
      console.log(`[bridge] Silent for ${label} (${data.reason || 'policy'})`);
    } else if (data.error) {
      console.error('[bridge] Webhook app error:', data.error);
    }
  } catch (err) {
    console.error('[bridge] Forward error:', err.message);
  }
}

async function handleIncomingWebhook(body) {
  const event = body?.event || '';
  if (event === 'session.status') {
    console.log('[bridge] Session status:', body?.payload?.status || '');
    syncOnce().catch(() => {});
    return;
  }

  const payload = body?.payload || body;
  const rawFrom = String(payload?.from || '');
  const rawTo = String(payload?.to || '');

  // Ignore groups, status broadcasts, newsletters
  const targetChat = payload.fromMe ? (rawTo || rawFrom) : rawFrom;
  if (
    !targetChat ||
    targetChat.includes('@g.us') ||
    targetChat.includes('status@broadcast') ||
    targetChat.includes('@newsletter')
  ) {
    return;
  }

  if (rememberMsgId(payload.id)) return;

  // Detect Manual Human Reply from Owner's Phone -> Activate Human Takeover!
  if (payload.fromMe) {
    if (!liveConfig.human_takeover_enabled) return;
    if (wasSentByBot(targetChat, payload.body, payload.id)) return;

    // Cancel any queued debounce batch for this contact so bot doesn't talk over you
    const existingBatch = pendingBatches.get(targetChat);
    if (existingBatch) {
      clearTimeout(existingBatch.timer);
      pendingBatches.delete(targetChat);
    }

    const resolvedPhone = await resolveLocalLid(targetChat);
    console.log(`[bridge] Manual phone reply detected for ${resolvedPhone || targetChat} -> Human Takeover (${liveConfig.human_takeover_minutes}m)`);
    fetch(`${APP_URL}/api/waha-webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Key': BRIDGE_SECRET,
        'X-Bridge-Mode': '1'
      },
      body: JSON.stringify({ event: 'human_takeover', chatId: targetChat, resolvedPhone }),
      signal: AbortSignal.timeout(10000)
    }).catch(() => {});
    return;
  }

  // Stale Message Startup Filter (ignore old queued texts after laptop wakes up)
  const maxAgeSec = Number(liveConfig.stale_message_max_age_sec || 0);
  if (maxAgeSec > 0 && payload.timestamp) {
    const msgMs = Number(payload.timestamp) > 1e12 ? Number(payload.timestamp) : Number(payload.timestamp) * 1000;
    const ageSec = (Date.now() - msgMs) / 1000;
    if (ageSec > maxAgeSec) {
      console.log(`[bridge] Skipped stale message (${Math.round(ageSec)}s old > ${maxAgeSec}s)`);
      return;
    }
  }

  const resolvedPhone = await resolveLocalLid(rawFrom);
  const pushName = String(payload?._data?.pushName || payload?.notifyName || '').trim();
  const text = String(payload?.body || '').trim();

  let media = null;
  if (payload.hasMedia && liveConfig.media_ai_enabled) {
    media = await fetchLocalMedia(payload.media);
  }

  // Group rapid messages per chat using dynamic debounce_seconds
  let batch = pendingBatches.get(rawFrom);
  if (!batch) {
    batch = {
      texts: [],
      latestBody: body,
      resolvedPhone,
      pushName,
      hasMedia: false,
      mediaType: '',
      media: null,
      timer: null
    };
    pendingBatches.set(rawFrom, batch);
  }

  if (text) batch.texts.push(text);
  batch.latestBody = body;
  if (resolvedPhone) batch.resolvedPhone = resolvedPhone;
  if (pushName) batch.pushName = pushName;
  if (payload.hasMedia) {
    batch.hasMedia = true;
    batch.mediaType = payload?._data?.messageType || 'media';
    if (media) batch.media = media;
  }

  if (batch.timer) clearTimeout(batch.timer);

  // Skip debounce for owner slash commands like /pause or /mode
  const isSlashCmd = text.startsWith('/') && batch.texts.length === 1;
  const debounceMs = isSlashCmd ? 0 : Math.max(0, Number(liveConfig.debounce_seconds ?? 6)) * 1000;

  if (debounceMs <= 0) {
    flushContactBatch(rawFrom);
  } else {
    batch.timer = setTimeout(() => flushContactBatch(rawFrom), debounceMs);
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/webhook') {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      try {
        const parsed = JSON.parse(raw || '{}');
        handleIncomingWebhook(parsed).catch((err) => {
          console.error('[bridge] Webhook handler error:', err.message);
        });
      } catch {}
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, service: 'waha-bridge-v4', app: APP_URL, config: liveConfig }));
});

server.listen(WEBHOOK_PORT, '0.0.0.0', () => {
  console.log(`[bridge] ChatFlow v4.0 Dynamic Zero-Tunnel Bridge ready!`);
  console.log(`[bridge] App: ${APP_URL} | WAHA: ${WAHA_LOCAL_URL} | Hook: ${LOCAL_HOOK_URL}`);
  syncOnce();
  setInterval(syncOnce, POLL_MS);
});
