const http = require('http');

const WAHA_LOCAL_URL = (process.env.WAHA_LOCAL_URL || 'http://waha:3000').replace(/\/$/, '');
const WAHA_API_KEY = (process.env.WAHA_API_KEY || 'mywahaapikey2026').trim();
const APP_URL = (process.env.APP_URL || 'https://pranav-chatbot.vercel.app').replace(/\/$/, '');
const WEBHOOK_PORT = Number(process.env.WEBHOOK_PORT || 3002);
const POLL_MS = Math.max(2000, Number(process.env.POLL_MS || 3000));
const LOCAL_HOOK_URL = `http://waha-bridge:${WEBHOOK_PORT}/webhook`;

const seenIds = new Set();
const pendingResults = [];
let syncing = false;
let forceFastSync = false;

function rememberMsgId(id) {
  if (!id) return false;
  if (seenIds.has(id)) return true;
  seenIds.add(id);
  if (seenIds.size > 250) {
    const first = seenIds.values().next().value;
    seenIds.delete(first);
  }
  return false;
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
      } catch (qrErr) {
        console.log('[bridge] QR fetch wait:', qrErr.message);
      }
    }

    return {
      status,
      phone,
      push_name: pushName,
      qr_data_url: qrDataUrl,
      webhook_url: webhookUrl,
      last_error: ''
    };
  } catch (err) {
    return {
      status: 'WAHA_DOWN',
      phone: '',
      push_name: '',
      qr_data_url: '',
      webhook_url: '',
      last_error: `Cannot reach local WAHA container: ${err.message}`
    };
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

async function sendLocalText(chatId, text) {
  const r = await wahaRequest('/api/sendText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session: 'default',
      chatId,
      text: String(text || '').slice(0, 4096)
    })
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    throw new Error(`WAHA sendText HTTP ${r.status}: ${txt.slice(0, 180)}`);
  }
}

async function startOrRepairWahaSession() {
  const configBody = {
    name: 'default',
    config: {
      webhooks: [{ url: LOCAL_HOOK_URL, events: ['message', 'session.status'] }]
    }
  };

  // Stop cleanly first if stuck in FAILED/WORKING with an old webhook URL
  try {
    await wahaRequest('/api/sessions/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'default' })
    });
  } catch {}

  await new Promise((res) => setTimeout(res, 1200));

  // Update session config if it already exists
  try {
    await wahaRequest('/api/sessions/default', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(configBody)
    });
  } catch {}

  // Start session
  const startRes = await wahaRequest('/api/sessions/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(configBody)
  });

  if (!startRes.ok && startRes.status !== 422) {
    const txt = await startRes.text().catch(() => '');
    throw new Error(`Start HTTP ${startRes.status}: ${txt.slice(0, 180)}`);
  }

  // Wait briefly so WAHA transitions to SCAN_QR_CODE or WORKING right away
  await new Promise((res) => setTimeout(res, 2500));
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
    await sendLocalText(chatId, p.text);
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

    const res = await fetch(`${APP_URL}/api/bridge-sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Key': WAHA_API_KEY
      },
      body: JSON.stringify({ state, results: resultsBatch }),
      signal: AbortSignal.timeout(12000)
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.error(`[bridge] Sync HTTP ${res.status}: ${txt.slice(0, 200)}`);
      return;
    }

    const data = await res.json();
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

    // Immediately push updated state/QR after executing a command
    if (commands.length > 0 || forceFastSync) {
      forceFastSync = false;
      const freshState = await readWahaState();
      const freshResults = pendingResults.splice(0, pendingResults.length);
      await fetch(`${APP_URL}/api/bridge-sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bridge-Key': WAHA_API_KEY
        },
        body: JSON.stringify({ state: freshState, results: freshResults }),
        signal: AbortSignal.timeout(12000)
      }).catch(() => {});
    }
  } catch (err) {
    console.error('[bridge] Sync error:', err.message);
  } finally {
    syncing = false;
  }
}

async function handleIncomingWebhook(body) {
  const event = body?.event || '';
  if (event === 'session.status') {
    console.log('[bridge] Session status event:', body?.payload?.status || '');
    syncOnce().catch(() => {});
    return;
  }

  const payload = body?.payload || body;
  const rawFrom = String(payload?.from || '');
  if (
    !rawFrom ||
    payload.fromMe ||
    rawFrom.includes('@g.us') ||
    rawFrom.includes('status@broadcast') ||
    rawFrom.includes('@newsletter')
  ) {
    return;
  }

  if (rememberMsgId(payload.id)) {
    return;
  }

  const resolvedPhone = await resolveLocalLid(rawFrom);
  console.log(`[bridge] Incoming WP message from ${resolvedPhone || rawFrom}`);

  const fwd = await fetch(`${APP_URL}/api/waha-webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Bridge-Key': WAHA_API_KEY,
      'X-Bridge-Mode': '1'
    },
    body: JSON.stringify({
      ...body,
      resolvedPhone,
      pushName: payload?._data?.pushName || payload?.notifyName || ''
    }),
    signal: AbortSignal.timeout(25000)
  });

  const data = await fwd.json().catch(() => ({}));
  if (data.ok && data.replyText) {
    await sendLocalText(data.chatId || rawFrom, data.replyText);
    console.log(`[bridge] Replied to ${resolvedPhone || rawFrom}`);
  } else if (data.error) {
    console.error('[bridge] Webhook app error:', data.error);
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
          console.error('[bridge] Forward error:', err.message);
        });
      } catch {}
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, service: 'waha-bridge', app: APP_URL }));
});

server.listen(WEBHOOK_PORT, '0.0.0.0', () => {
  console.log(`[bridge] Zero-Tunnel Supabase Bridge ready!`);
  console.log(`[bridge] App: ${APP_URL} | WAHA: ${WAHA_LOCAL_URL} | Hook: ${LOCAL_HOOK_URL}`);
  syncOnce();
  setInterval(syncOnce, POLL_MS);
});
