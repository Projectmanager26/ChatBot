# ChatFlow v4.0 Pro OS — Full Dynamic Personal AI & Zero-Tunnel WhatsApp Bridge

## Everything Included (Phase 1 + Phase 2 — 100% Dynamic from Admin Panel)
- **Active Hours & Silent Mode:** Choose Completely Silent, Offline Once per cooldown, or Reply Every Time—runs before FAQs & non-text replies.
- **Two-Level Limits + Burst Cap:** Individual daily AI cap, Whole-Bot daily cap, per-contact burst cap, VIP exemptions, Silent Ignore list, and 1-click per-contact count reset.
- **Custom Delays & Human Feel (Live-Synced to `waha-bridge`):** Message Grouping (debounce), random Arrival Delay (min–max), Same-Chat Cooldown, Global Gap queue, WhatsApp `typing...` indicator, Read Receipt toggle, and Stale Startup Message filter.
- **Automatic Human Takeover:** Replying manually from your phone or from **All Chats (WP)** automatically mutes the AI for that contact for your configured duration.
- **Security & Privacy Suite:** Dynamic Brute-Force Login Lockout, Instant Session Revocation ("Log Out All Devices"), Granular User Permissions, Anti-Spam Storm Breaker, PII/OTP Redaction, Prompt-Injection Shield, Blocked Topics, Retention Auto-Purge, and Owner WhatsApp Security Alerts.
- **Pro Assistant OS:** One-Click Dynamic Modes (`Normal`, `Busy`, `Exam`, `Sleep` + custom modes & `/mode <key>`), Contact Tags & Custom Personas, Mini Knowledge Base Cards, Urgent Escalation Alerts, Minute-Level Scheduler + Nightly Digest (via `waha-bridge`), Optional Gemini Vision/Audio Media AI, Auto-Wake on PC Startup, and 1-Click JSON Config Backup/Restore.

## Upgrade Steps (Keep a Backup Copy of v3.5 First!)
1. Run `supabase_schema.sql` in **Supabase -> SQL Editor -> New Query** (safe upgrade; preserves all existing data and sets `service_role` permissions automatically).
2. Replace the files in your `ChatBot` folder with `personal-ai-chatbot-v4.0` (keep `.git` and `.sessions`), then push to GitHub.
3. In `ChatBot\local-whatsapp-bridge`, run `docker compose up -d --force-recreate --remove-orphans`.
4. Open `https://pranav-chatbot.vercel.app`, press `Ctrl + Shift + R`, open **WhatsApp Hub**, and click **Start & Get QR** once so WAHA updates to `message.any`.
