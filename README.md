# ChatFlow Personal AI & WhatsApp Dashboard (v3 - Vercel + Supabase)

## Key Features
- **Dedicated Login Page (`/login.html`):** Full dashboard and all chats are locked behind your Admin Password with HttpOnly signed sessions and 5-attempt IP lockout.
- **ChatFlow Dashboard UI + WhatsApp-Style Chat Interface:** Live KPIs, WhatsApp-style chat bubbles with double-ticks, timestamps, and editable AI Reply Tag (`Reply by personal assistant`).
- **All Chats Inbox (`All Chats (WP)`):** View every WhatsApp & Web conversation in a WhatsApp-Web-style split screen, block spammers, and send manual WhatsApp replies directly from the dashboard.
- **Anyone Can Message Your WhatsApp:** Defaults to Public mode (with Blocklist, Whitelist, or Owner-Only toggle) while keeping your dashboard & API keys 100% private.
- **Customizable Non-Text File Auto-Reply:** Automatically replies with your custom message when anyone sends images, voice notes, videos, PDFs, or stickers.
- **AI Provider, Encrypted API Key & Model Selector:** Configure OpenRouter, OpenAI, Google Gemini, Groq, DeepSeek, or Custom endpoints and choose your reply model right from the **AI & Models** tab.

## Upgrade Steps (from v2)
1. Run the updated `supabase_schema.sql` in Supabase -> SQL Editor (safe upgrade; preserves existing data).
2. Replace your GitHub repo files with this folder and push to `main` (your 5 Vercel Environment Variables stay exactly the same!).
3. Open your Vercel URL -> sign in at `/login.html`.
