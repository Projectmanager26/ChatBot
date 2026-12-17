# ChatFlow Personal AI & WhatsApp Dashboard (v3.4.1 Fixed)

## Included Features
- **Login Screen (User ID + Password):** Sign in at `/login.html`. Master Admin is `admin` + your Vercel `ADMIN_PASSWORD`.
- **Role-Based Access (`Admin` / `User`):** Manage accounts in **Administration -> Users & Access** (`Admin` gets full access; `User` gets **Dashboard**, **All Chats (WP)**, and **Replies & FAQs**). Enforced on both UI and backend APIs.
- **Grouped Sidebar Navigation:** `Workspace`, `WhatsApp`, `API & Automation`, and `Administration`.
- **Dynamic Cloudflare Tunnel URL in Supabase:** Save your `https://xxxx.trycloudflare.com` URL directly inside **WhatsApp Hub**—no Vercel redeploys needed.
- **Fixed Backend Wiring:** Restored `normalizePhone`, wired `api/waha-webhook.js` to `processIncomingMessage` and the real Supabase columns, and updated `lib/whatsapp.js` to read `waha_url` dynamically from Supabase for manual replies and test messages.
- **IPv4 Cloudflare Tunnel:** `local-whatsapp-bridge/docker-compose.yml` uses `--edge-ip-version 4 --protocol http2` to help reduce flaky IPv6/QUIC dropouts.

## Upgrade Steps
1. Run `supabase_schema.sql` in **Supabase -> SQL Editor -> New Query** (safe on existing databases).
2. Replace files in your `ChatBot` folder with the contents of `personal-ai-chatbot-v3.4.1`, then push to GitHub (`git add .`, `git commit -m "v3.4.1 fixes"`, `git push origin main`).
3. Refresh `local-whatsapp-bridge` container with `docker compose up -d --force-recreate waha-tunnel`.
