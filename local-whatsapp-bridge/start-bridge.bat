@echo off
title Personal WhatsApp Bridge (WAHA + Cloudflare Tunnel)
echo Stopping any old WAHA containers...
docker rm -f waha waha-tunnel >nul 2>&1

echo Starting WAHA (NOWEB engine) + Cloudflare Tunnel (HTTP/2)...
docker compose up -d

echo Waiting 6 seconds for your public Tunnel URL...
timeout /t 6 /nobreak >nul

echo.
echo ============================================================
echo COPY THIS trycloudflare.com URL INTO VERCEL -> WAHA_URL :
echo ============================================================
docker logs waha-tunnel 2>&1 | findstr "trycloudflare.com"
echo ============================================================
echo.
echo Next: Open https://pranav-chatbot.vercel.app -> WhatsApp Config -> Click "Start & Get QR"
pause
