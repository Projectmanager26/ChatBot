-- ============================================================
-- ChatFlow v4.0 Pro OS — Supabase Schema (Safe Upgrade Script)
-- Safe to run on fresh DB OR upgrade from v3.5 without losing data.
-- Includes explicit service_role permissions to prevent 403/500 errors.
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
  llm_provider TEXT NOT NULL DEFAULT 'gemini',
  llm_base_url TEXT NOT NULL DEFAULT 'https://generativelanguage.googleapis.com/v1beta/openai',
  llm_model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  backup_llm_model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  llm_api_key_enc TEXT DEFAULT '',
  wp_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  wp_phone_number_id TEXT DEFAULT '',
  wp_access_token_enc TEXT DEFAULT '',
  wp_verify_token TEXT DEFAULT '',
  wp_app_secret_enc TEXT DEFAULT '',
  wp_owner_number TEXT DEFAULT '',
  wp_security_mode TEXT NOT NULL DEFAULT 'public',
  wp_allowed_numbers TEXT DEFAULT '',
  wp_blocked_numbers TEXT DEFAULT '',
  waha_url TEXT NOT NULL DEFAULT '',
  waha_mode TEXT NOT NULL DEFAULT 'bridge',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO bot_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- v3 -> v4 Dynamic Controls, Limits, Delays, Security & Pro Columns
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS bot_name TEXT NOT NULL DEFAULT 'Personal Assistant';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS schedule_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS open_time TEXT NOT NULL DEFAULT '09:00';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS close_time TEXT NOT NULL DEFAULT '22:00';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS non_text_reply TEXT NOT NULL DEFAULT 'Sorry, I can only read text messages right now. Please type your message instead.';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS llm_provider TEXT NOT NULL DEFAULT 'gemini';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS waha_url TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS waha_mode TEXT NOT NULL DEFAULT 'bridge';

-- Phase 1: Active Hours, Individual + Global Limits, Custom Delays & Takeover
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS off_hours_mode TEXT NOT NULL DEFAULT 'silent';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS off_hours_cooldown_hours INTEGER NOT NULL DEFAULT 12;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS paused_mode TEXT NOT NULL DEFAULT 'silent';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS max_daily_per_user INTEGER NOT NULL DEFAULT 15;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS burst_limit_count INTEGER NOT NULL DEFAULT 3;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS burst_window_minutes INTEGER NOT NULL DEFAULT 5;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS limit_reached_mode TEXT NOT NULL DEFAULT 'silent';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS limit_reached_reply TEXT NOT NULL DEFAULT 'Daily AI chat limit reached for today. I will reply personally soon!';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS faq_counts_toward_limit BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS vip_numbers TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS ignored_numbers TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS debounce_seconds INTEGER NOT NULL DEFAULT 6;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS reply_delay_min_sec INTEGER NOT NULL DEFAULT 4;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS reply_delay_max_sec INTEGER NOT NULL DEFAULT 8;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS same_chat_cooldown_sec INTEGER NOT NULL DEFAULT 15;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS global_reply_gap_sec INTEGER NOT NULL DEFAULT 4;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS typing_indicator_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS mark_seen_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS stale_message_max_age_sec INTEGER NOT NULL DEFAULT 120;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS human_takeover_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS human_takeover_minutes INTEGER NOT NULL DEFAULT 45;

-- Phase 1 & 2: Security, Privacy & Pro OS Columns
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS login_max_attempts INTEGER NOT NULL DEFAULT 5;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS login_lockout_minutes INTEGER NOT NULL DEFAULT 15;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS pii_masking_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS prompt_injection_guard BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS blocked_topics TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS retention_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS storm_breaker_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS storm_max_new_senders INTEGER NOT NULL DEFAULT 10;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS storm_window_minutes INTEGER NOT NULL DEFAULT 10;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS security_alert_to_owner BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS active_mode TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS urgent_keywords TEXT NOT NULL DEFAULT 'urgent, emergency, call me, asap';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS urgent_alerts_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS daily_digest_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS daily_digest_time TEXT NOT NULL DEFAULT '22:00';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS last_digest_date TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS media_ai_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS media_ai_daily_limit INTEGER NOT NULL DEFAULT 10;

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'web',
  sender_id TEXT DEFAULT 'web-user',
  sender_name TEXT DEFAULT '',
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  is_ai_reply BOOLEAN NOT NULL DEFAULT FALSE,
  ai_tag_used TEXT DEFAULT '',
  reply_source TEXT NOT NULL DEFAULT 'ai',
  is_urgent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS sender_name TEXT DEFAULT '';
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_source TEXT NOT NULL DEFAULT 'ai';
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_urgent BOOLEAN NOT NULL DEFAULT FALSE;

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
  msg_count INTEGER NOT NULL DEFAULT 0,
  faq_count INTEGER NOT NULL DEFAULT 0,
  media_count INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE daily_usage ADD COLUMN IF NOT EXISTS faq_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daily_usage ADD COLUMN IF NOT EXISTS media_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_daily_usage (
  usage_date TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  ai_count INTEGER NOT NULL DEFAULT 0,
  faq_count INTEGER NOT NULL DEFAULT 0,
  media_count INTEGER NOT NULL DEFAULT 0,
  last_ai_at TIMESTAMPTZ,
  PRIMARY KEY (usage_date, sender_id)
);

CREATE TABLE IF NOT EXISTS contact_profiles (
  sender_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  tag TEXT NOT NULL DEFAULT 'default',
  custom_prompt TEXT NOT NULL DEFAULT '',
  daily_limit_override INTEGER,
  ai_muted_until TIMESTAMPTZ,
  is_muted_forever BOOLEAN NOT NULL DEFAULT FALSE,
  is_urgent BOOLEAN NOT NULL DEFAULT FALSE,
  last_offline_notice_at TIMESTAMPTZ,
  last_limit_notice_date TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS knowledge_cards (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  keywords TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bot_modes (
  mode_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO bot_modes (mode_key, label, description, config) VALUES
  ('normal', 'Balanced Personal', 'Active hours 09:00–22:00, silent off-hours, natural 4–8s reply delay, 15/user limit.', '{"bot_enabled":true,"schedule_enabled":true,"open_time":"09:00","close_time":"22:00","off_hours_mode":"silent","max_daily_per_user":15,"debounce_seconds":6,"reply_delay_min_sec":4,"reply_delay_max_sec":8,"same_chat_cooldown_sec":15,"global_reply_gap_sec":4,"system_prompt_addon":""}'::jsonb),
  ('busy', 'Busy / In Class', 'Short concise replies letting people know you are busy and will follow up soon.', '{"bot_enabled":true,"schedule_enabled":true,"open_time":"09:00","close_time":"22:00","off_hours_mode":"silent","max_daily_per_user":6,"debounce_seconds":8,"reply_delay_min_sec":6,"reply_delay_max_sec":12,"same_chat_cooldown_sec":25,"global_reply_gap_sec":6,"system_prompt_addon":"The owner is currently busy in class or a meeting. Keep replies very short (1-2 lines), polite, and offer to pass the message along."}'::jsonb),
  ('exam', 'Exam Focus', 'Strict silent protection: very low per-person cap and brief academic-friendly responses.', '{"bot_enabled":true,"schedule_enabled":true,"open_time":"10:00","close_time":"20:00","off_hours_mode":"silent","max_daily_per_user":4,"debounce_seconds":10,"reply_delay_min_sec":8,"reply_delay_max_sec":14,"same_chat_cooldown_sec":30,"global_reply_gap_sec":8,"system_prompt_addon":"The owner is studying for exams. Reply in 1 short sentence saying they will respond personally after study hours unless urgent."}'::jsonb),
  ('sleep', 'Night Silent', 'Completely silent on WhatsApp until you switch back to another mode.', '{"bot_enabled":false,"paused_mode":"silent","off_hours_mode":"silent","system_prompt_addon":""}'::jsonb)
ON CONFLICT (mode_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS security_logs (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  ip_address TEXT DEFAULT '',
  details TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS login_attempts (
  ip_address TEXT PRIMARY KEY,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  permissions JSONB NOT NULL DEFAULT '{"view_chats":true,"manual_reply":true,"edit_faqs":true,"toggle_bot":false}'::jsonb,
  session_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE app_users ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{"view_chats":true,"manual_reply":true,"edit_faqs":true,"toggle_bot":false}'::jsonb;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1;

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
CREATE INDEX IF NOT EXISTS idx_chat_messages_sender ON chat_messages (channel, sender_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages (created_at DESC);

-- Strict Row Level Security (Deny all public/anon access)
ALTER TABLE bot_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE faqs ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_daily_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_modes ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE waha_bridge_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE waha_commands ENABLE ROW LEVEL SECURITY;

-- Ensure backend service_role always has full access
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
