# Flux — move freely.

Flux is a browser-based Flask + Flask-SocketIO file-sharing workspace. Pair a sender and one or more receivers using a six-character code, QR code, or share link. WebRTC DataChannels carry files; the server handles room pairing and connection signaling, not file bytes.

## Workspace

- Responsive translucent glass interface with persistent light and dark appearance.
- Separate Send and Receive modes, manual code entry, QR/link sharing, and customizable local device labels.
- Multiple-file and multiple-recipient queue, selective sending, drag-and-drop, and duplicate filtering.
- Receiver approval before each file transfer; received files require an explicit Save action.
- Live per-file progress, transfer speed, cancellation, delivery confirmation, and locally stored recent transfer outcomes (metadata only).
- Rooms expire after 30 minutes. Senders can close rooms and receivers can leave; pairing requests are rate-limited and signaling is restricted to room participants.

### Local development

```bash
python -m venv .venv
# macOS/Linux: source .venv/bin/activate
# Windows: .venv\\Scripts\\activate
pip install -r requirements.txt
python app.py
```

Open http://localhost:5000, then open a second browser tab and enter the first tab's pairing code. To test on physical devices on the same LAN, access the local server by its LAN address (some browser APIs require HTTPS). The built-in Werkzeug server is **development only**.

Run server regression tests with:

```bash
python -m unittest discover -s tests -v
node --check public/static/space.js
node --check public/static/main.js
```

### Deployment

The existing Vercel Python Function configuration is retained. Redis is required in Vercel mode to provide both the shared room registry and Socket.IO message queue. Set:

- `REDIS_URL`: a Redis connection string that supports Pub/Sub.
- `FLASK_SECRET_KEY`: a long random secret.
- `CORS_ALLOWED_ORIGINS`: optional comma-separated trusted origins, such as your production URL; without it, Socket.IO uses its same-origin default.

Deploy from the GitHub repository and check `/api/health` for `status: ok` and `realtime: redis-backed`. Verify the WebSocket connection and two-device transfers in the deployed environment; hosting runtime support, function lifetimes, and Redis connectivity can affect signaling. If persistent connections are unavailable on your host, use a long-running Python hosting service instead.

### Limits and privacy

- The UI limits individual files to 256 MB and retained/accepted incoming data to 512 MB. Actual device memory limits may be lower. Save then remove received files to release retained data.
- A room supports up to 12 receivers. Use small files and a trusted network to test first.
- WebRTC uses a STUN server. Restrictive NATs/firewalls may need a TURN relay, which is not configured by default. Direct connections cannot be guaranteed.
- Signaling disconnection interrupts the current session; re-pair devices and retry. Transfers do not resume from partial data.
- Received files remain in browser memory until removed or the page closes. Recent transfer history records names, sizes and outcomes in this browser's localStorage; Clear removes it. No file contents are stored in history.
- Pairing codes are short-lived capabilities, not account authentication. Share them only with intended recipients. Request limits are basic abuse protection; this is not a fully hardened public file-sharing service.
- The new transfer protocol requires both devices to use the current version. Reload existing tabs after an update.
- HTTPS is recommended for production and required by some browser APIs. Socket.IO and QR generation use CDN scripts; the pairing code and link work without the QR library.

### Structure

```text
app.py
templates/index.html
templates/workspace.html
public/static/main.js
public/static/space.js
public/static/style.css
tests/test_flux.py
requirements.txt
vercel.json
```
