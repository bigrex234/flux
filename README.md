# FLUX

FLUX is a Flask + Flask-SocketIO file-sharing experience. The browser uses WebRTC DataChannels to transfer file bytes directly between devices; the server is used for room pairing and WebRTC signaling only.

## Vercel deployment architecture

- **Vercel Python Function:** serves the Flask pages and Socket.IO endpoint.
- **Vercel Marketplace Redis integration:** shared room/device registry and Socket.IO cross-instance message queue.
- **WebRTC DataChannels:** direct peer-to-peer file transfer. File contents do not pass through the Flask function or Redis.
- **STUN:** helps peers discover network routes. Some networks still require a TURN relay; configure one in `public/static/space.js` for reliable connectivity across restrictive NATs.

Vercel supports WebSocket connections on Functions. Connections are pinned to the function instance that accepted them, but a reconnect can land on a different instance. Therefore FLUX stores room state in Redis and uses the Socket.IO Redis message queue rather than process-local state.

## Deploy to Vercel

1. Push this folder to a GitHub repository.
2. In Vercel, choose **Add New → Project** and import the repository.
3. In the Vercel Marketplace, provision a Redis integration (for example, Upstash Redis) and connect it to this Vercel project.
4. Ensure the integration provides a standard Redis connection URL. Add it as `REDIS_URL` in Project → Settings → Environment Variables if it is not injected under that exact name.
5. Add `FLASK_SECRET_KEY` with a long random value.
6. Set `CORS_ALLOWED_ORIGINS` to your production origin (for example `https://your-project.vercel.app`). Add preview origins separately if you intend to test previews.
7. Deploy. Enable Fluid Compute if it is not already enabled for the project.
8. Verify `https://your-project.vercel.app/api/health` returns `status: ok` and `realtime: redis-backed`.

The app uses the root `app.py` entrypoint. Vercel serves static files from `public/`; Flask templates are included in the function bundle.

## Local development

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
```

Set `REDIS_URL` to a local Redis or Vercel Marketplace Redis connection string, then run:

```bash
python app.py
```

Local mode can run without Redis for a single-process smoke test, but multi-instance behavior requires Redis.

## Important limits and caveats

- Vercel WebSocket connections close when the Function reaches its maximum duration. On Hobby, the documented default/maximum is 300 seconds. Socket.IO reconnects, but the client may need to re-pair after a reconnect.
- A reconnect can land on a different Function instance. Redis is required for shared room state and cross-instance signaling.
- WebRTC may fail on restrictive networks without a TURN server. STUN alone is not sufficient for every network.
- Browsers have memory limits for assembled downloads. The current receiver buffers each incoming file in memory before creating a Blob, so very large files may exhaust memory.
- The current transfer protocol is a prototype. Test with multiple browsers/devices and small files first; do not treat it as production-hardened.
- Pairing codes are short-lived but are not user authentication. Add stronger authorization, rate limiting, abuse controls, and room ownership checks before public launch.
- Use HTTPS in production. WebRTC and clipboard/browser APIs require secure contexts in most browsers.

## Project structure

```text
app.py
templates/
  index.html
  workspace.html
public/
  static/
    main.js
    space.js
    style.css
requirements.txt
vercel.json
```
