-- ============================================================
-- RUN THIS IN SUPABASE -> SQL EDITOR -> NEW QUERY
-- Safe to run on a fresh DB OR to upgrade from v2 without losing data.
-- Full Row Level Security (RLS) enabled: ZERO public access.
-- ============================================================

CREATE TABLE IF NOT EXISTS bot_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  bot_name TEXT NOT NULL DEFAULT 'Personal Assistant',
  bot_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  schedule_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  open_time TEXT NOT NULL DEFAULT '09:00',
  close_time TEXT NOT NULL DEFAULT '22:00',
  open_hour INTEGER NOT NULL DEFAULT 9,
  close_hour INTEGER NOT NULL DEFAULT 22,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  offline_reply TEXT NOT NULL DEFAULT 'I am currently offline. My active hours are 9:00 AM to 10:00 PM IST.',
  non_text_reply TEXT NOT NULL DEFAULT 'Sorry, I can only read text messages right now. Please type your message instead.',
  system_prompt TEXT NOT NULL DEFAULT 'You are a helpful, friendly, and concise personal AI assistant.',
  ai_memory TEXT NOT NULL DEFAULT 'User prefers clear, practical, step-by-step answers.',
  ai_reply_tag TEXT NOT NULL DEFAULT 'Reply by personal assistant',
  show_ai_tag BOOLEAN NOT NULL DEFAULT TRUE,
  max_daily_messages INTEGER NOT NULL DEFAULT 100,
  max_tokens INTEGER NOT NULL DEFAULT 300,
  history_window INTEGER NOT NULL DEFAULT 6,

  -- AI Provider & Model Configuration (API key stored AES-256 encrypted)
  llm_provider TEXT NOT NULL DEFAULT 'openrouter',
  llm_base_url TEXT NOT NULL DEFAULT 'https://openrouter.ai/api/v1',
  llm_model TEXT NOT NULL DEFAULT 'openai/gpt-4o-mini',
  backup_llm_model TEXT NOT NULL DEFAULT 'google/gemini-2.0-flash-001',
  llm_api_key_enc TEXT DEFAULT '',

  -- WhatsApp Cloud API Configuration (tokens stored AES-256 encrypted)
  wp_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  wp_phone_number_id TEXT DEFAULT '',
  wp_access_token_enc TEXT DEFAULT '',
  wp_verify_token TEXT DEFAULT '',
  wp_app_secret_enc TEXT DEFAULT '',
  wp_owner_number TEXT DEFAULT '',
  wp_security_mode TEXT NOT NULL DEFAULT 'public', -- 'public' | 'whitelist' | 'owner_only'
  wp_allowed_numbers TEXT DEFAULT '',
  wp_blocked_numbers TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Safe v2 -> v3 upgrade columns (ignored if already present)
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS bot_name TEXT NOT NULL DEFAULT 'Personal Assistant';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS schedule_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS open_time TEXT NOT NULL DEFAULT '09:00';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS close_time TEXT NOT NULL DEFAULT '22:00';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS non_text_reply TEXT NOT NULL DEFAULT 'Sorry, I can only read text messages right now. Please type your message instead.';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS llm_provider TEXT NOT NULL DEFAULT 'openrouter';

INSERT INTO bot_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'web', -- 'web' | 'whatsapp' | 'system'
  sender_id TEXT DEFAULT 'web-user',
  sender_name TEXT DEFAULT '',
  role TEXT NOT NULL,                  -- 'user' | 'assistant'
  content TEXT NOT NULL,
  is_ai_reply BOOLEAN NOT NULL DEFAULT FALSE,
  ai_tag_used TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS sender_name TEXT DEFAULT '';

CREATE TABLE IF NOT EXISTS faqs (
  id BIGSERIAL PRIMARY KEY,
  trigger_text TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scheduled_notifications (
  id BIGSERIAL PRIMARY KEY,
  time_hhmm TEXT NOT NULL,
  message_text TEXT NOT NULL,
  send_to_whatsapp BOOLEAN NOT NULL DEFAULT FALSE,
  last_sent_date TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS daily_usage (
  usage_date TEXT PRIMARY KEY,
  msg_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS security_logs (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  ip_address TEXT DEFAULT '',
  details TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Strict Row Level Security (Deny all public/anon access)
ALTER TABLE bot_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE faqs ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_logs ENABLE ROW LEVEL SECURITY;

-- v3.4 Additions: Dynamic WAHA URL & Role-Based Users (Admin / User)
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS waha_url TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS app_users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE app_users ENABLE ROW LEVEL SECURITY;

-- v3.5 Additions: Zero-Tunnel Supabase Bridge (Replaces flaky trycloudflare.com)
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS waha_mode TEXT NOT NULL DEFAULT 'bridge';

CREATE TABLE IF NOT EXISTS waha_bridge_state (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  status TEXT NOT NULL DEFAULT 'OFFLINE',
  phone TEXT NOT NULL DEFAULT '',
  push_name TEXT NOT NULL DEFAULT '',
  qr_data_url TEXT NOT NULL DEFAULT '',
  webhook_url TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  last_seen_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO waha_bridge_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS waha_commands (
  id BIGSERIAL PRIMARY KEY,
  command TEXT NOT NULL CHECK (command IN ('start', 'logout', 'send_text', 'refresh')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_waha_commands_status ON waha_commands (status, id);

ALTER TABLE waha_bridge_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE waha_commands ENABLE ROW LEVEL SECURITY;
