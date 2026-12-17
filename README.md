# ChatFlow Personal AI & WhatsApp Dashboard (v3.5 Zero-Tunnel Supabase Bridge)

## Why v3.5?
Free Cloudflare Quick Tunnels (`trycloudflare.com`) can expire or return `Non-existent domain` even on `1.1.1.1`.
v3.5 removes the tunnel completely: your laptop runs a lightweight `waha-bridge` container that communicates outbound with **Supabase** + **Vercel**. Zero public URLs, zero port forwarding, zero ngrok, zero credit cards.

## Upgrade Steps (No New Vercel Env Vars Needed!)
1. Run the v3.5 SQL block in **Supabase -> SQL Editor -> New Query**.
2. Replace your `ChatBot` folder contents with `personal-ai-chatbot-v3.5`, then run `git add .`, `git commit -m "v3.5 Zero-Tunnel Supabase Bridge"`, `git push origin main`.
3. In `ChatBot\local-whatsapp-bridge`, run:
   `docker compose up -d --remove-orphans`
   (This automatically stops/removes the old `waha-tunnel` container and starts `waha-bridge`.)
4. Open `https://pranav-chatbot.vercel.app` -> **WhatsApp Hub** -> verify **Bridge: ONLINE**, flip **Enable WhatsApp Auto-Replies** ON, click **Start & Get QR** once to bind the internal webhook, and scan the QR code if asked.
