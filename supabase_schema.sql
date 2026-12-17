-- ============================================================
-- RUN THIS ONCE IN SUPABASE -> SQL EDITOR -> NEW QUERY
-- Full Row Level Security (RLS) enabled: ZERO public access.
-- Only your Vercel backend (service_role) can access these tables.
-- ============================================================

-- 1. Single-row App, AI & WhatsApp Configuration (secrets stored AES-256 encrypted)
CREATE TABLE IF NOT EXISTS bot_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  bot_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  open_hour INTEGER NOT NULL DEFAULT 9,
  close_hour INTEGER NOT NULL DEFAULT 22,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  offline_reply TEXT NOT NULL DEFAULT 'I am currently offline. My active hours are 9:00 AM to 10:00 PM IST.',
  system_prompt TEXT NOT NULL DEFAULT 'You are a helpful, concise personal AI assistant.',
  ai_memory TEXT NOT NULL DEFAULT 'User prefers clear, practical, step-by-step answers.',
  ai_reply_tag TEXT NOT NULL DEFAULT 'Reply by personal assistant',
  show_ai_tag BOOLEAN NOT NULL DEFAULT TRUE,
  max_daily_messages INTEGER NOT NULL DEFAULT 50,
  max_tokens INTEGER NOT NULL DEFAULT 300,
  history_window INTEGER NOT NULL DEFAULT 6,

  -- LLM Configuration (API key stored encrypted)
  llm_base_url TEXT NOT NULL DEFAULT 'https://openrouter.ai/api/v1',
  llm_model TEXT NOT NULL DEFAULT 'openai/gpt-4o-mini',
  backup_llm_model TEXT NOT NULL DEFAULT 'google/gemini-2.0-flash-001',
  llm_api_key_enc TEXT DEFAULT '',

  -- Web Chat Privacy
  web_chat_pin TEXT DEFAULT '',

  -- WhatsApp Cloud API Configuration (tokens stored encrypted)
  wp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  wp_phone_number_id TEXT DEFAULT '',
  wp_access_token_enc TEXT DEFAULT '',
  wp_verify_token TEXT DEFAULT '',
  wp_app_secret_enc TEXT DEFAULT '',
  wp_owner_number TEXT DEFAULT '',
  wp_security_mode TEXT NOT NULL DEFAULT 'owner_only', -- 'owner_only' | 'whitelist' | 'public'
  wp_allowed_numbers TEXT DEFAULT '',                  -- comma-separated digits e.g. 919876543210,919999999999
  wp_blocked_numbers TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO bot_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 2. Chat Messages (Web + WhatsApp)
CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'web', -- 'web' | 'whatsapp' | 'system'
  sender_id TEXT DEFAULT 'web-user',
  role TEXT NOT NULL,                  -- 'user' | 'assistant'
  content TEXT NOT NULL,
  is_ai_reply BOOLEAN NOT NULL DEFAULT FALSE,
  ai_tag_used TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Zero-Token FAQ Instant Replies
CREATE TABLE IF NOT EXISTS faqs (
  id BIGSERIAL PRIMARY KEY,
  trigger_text TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Scheduled Daily Notifications
CREATE TABLE IF NOT EXISTS scheduled_notifications (
  id BIGSERIAL PRIMARY KEY,
  time_hhmm TEXT NOT NULL,             -- 'HH:MM' in 24h IST
  message_text TEXT NOT NULL,
  send_to_whatsapp BOOLEAN NOT NULL DEFAULT FALSE,
  last_sent_date TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Daily Token/Message Usage Tracker
CREATE TABLE IF NOT EXISTS daily_usage (
  usage_date TEXT PRIMARY KEY,         -- 'YYYY-MM-DD'
  msg_count INTEGER NOT NULL DEFAULT 0
);

-- 6. Security & Audit Logs (also powers brute-force login lockout)
CREATE TABLE IF NOT EXISTS security_logs (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,            -- 'admin_login_ok' | 'admin_login_fail' | 'wp_blocked' | 'settings_updated'
  ip_address TEXT DEFAULT '',
  details TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- ENABLE STRICT ROW LEVEL SECURITY (DENY ALL ANON/PUBLIC)
-- ============================================================
ALTER TABLE bot_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE faqs ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_logs ENABLE ROW LEVEL SECURITY;
