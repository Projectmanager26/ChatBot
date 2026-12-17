# Personal AI Assistant (Vercel + Supabase + Secured WhatsApp)

## Security Architecture
- **Supabase Keys stay in Vercel only** (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`).
- **Strict Row Level Security (RLS):** All 6 Supabase tables block public/anon access.
- **AES-256-GCM Encryption at Rest:** Your LLM API Key, WhatsApp Access Token, and Meta App Secret are encrypted before saving to Supabase and never returned in plain text to the browser.
- **HttpOnly Signed Admin Session + 5-Attempt IP Lockout:** Protects `/admin.html` against brute-force attacks.
- **WhatsApp Protection:** Cryptographic `X-Hub-Signature-256` webhook verification + `Owner Only` / `Whitelist` mode so nobody else can access or trigger your WhatsApp bot.
- **Editable AI Reply Tag:** Automatically tags AI replies below the message (`Reply by personal assistant`, editable from Admin Panel) on both Web and WhatsApp.

## Quick Deploy
1. Run `supabase_schema.sql` in Supabase -> SQL Editor.
2. Push this folder to GitHub and import into Vercel.
3. Add the 5 variables from `.env.example` in Vercel -> Project Settings -> Environment Variables.
4. Redeploy and open `https://your-site.vercel.app/admin.html` to enter your AI & WhatsApp settings.
