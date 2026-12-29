import json
import os
import secrets
import string
import time

from flask import Flask, jsonify, render_template, request
from flask_socketio import SocketIO, join_room, leave_room
from redis import Redis

APP_ROOT = os.path.dirname(os.path.abspath(__file__))
REDIS_URL = os.getenv("REDIS_URL")
IS_VERCEL = bool(os.getenv("VERCEL"))

if IS_VERCEL and not REDIS_URL:
    raise RuntimeError(
        "REDIS_URL is required on Vercel. Add a Redis integration from the Vercel Marketplace."
    )

app = Flask(
    __name__,
    template_folder=os.path.join(APP_ROOT, "templates"),
    static_folder=os.path.join(APP_ROOT, "public", "static"),
    static_url_path="/static",
)
app.config["SECRET_KEY"] = os.getenv("FLASK_SECRET_KEY") or secrets.token_hex(32)

# Redis is the shared Socket.IO message bus and durable room/device registry.
# Local development can run without Redis, but production must configure REDIS_URL.
redis_client = Redis.from_url(REDIS_URL, decode_responses=True) if REDIS_URL else None
socketio = SocketIO(
    app,
    async_mode="threading",
    cors_allowed_origins=os.getenv("CORS_ALLOWED_ORIGINS", "").split(",") if os.getenv("CORS_ALLOWED_ORIGINS") else None,
    max_http_buffer_size=128 * 1024,
    message_queue=REDIS_URL or None,
    ping_interval=25,
    ping_timeout=20,
)

ROOM_TTL = 30 * 60
ALPHABET = string.ascii_uppercase + string.digits
local_rooms = {}
local_socket_rooms = {}
local_attempts = {}
MAX_DEVICES = 12


def _room_key(code):
    return f"flux:room:{code}"


def _devices_key(code):
    return f"flux:room:{code}:devices"


def _socket_key(sid):
    return f"flux:socket:{sid}"


def _room_get(code):
    if redis_client:
        return redis_client.hgetall(_room_key(code))
    return local_rooms.get(code)


def _room_create(code, sender_sid, sender_name):
    room = {"sender": sender_sid, "sender_name": sender_name, "created": str(time.time())}
    if redis_client:
        pipe = redis_client.pipeline()
        pipe.hset(_room_key(code), mapping=room)
        pipe.expire(_room_key(code), ROOM_TTL)
        pipe.expire(_devices_key(code), ROOM_TTL)
        pipe.setex(_socket_key(sender_sid), ROOM_TTL, code)
        pipe.execute()
    else:
        local_rooms[code] = {**room, "devices": {}}
        local_socket_rooms[sender_sid] = code


def _room_delete(code):
    if redis_client:
        devices = redis_client.hgetall(_devices_key(code))
        room = redis_client.hgetall(_room_key(code))
        pipe = redis_client.pipeline()
        pipe.delete(_room_key(code), _devices_key(code))
        if room.get("sender"):
            pipe.delete(_socket_key(room["sender"]))
        for sid in devices:
            pipe.delete(_socket_key(sid))
        pipe.execute()
    else:
        room = local_rooms.pop(code, None) or {}
        local_socket_rooms.pop(room.get("sender"), None)
        for sid in (room.get("devices") or {}):
            local_socket_rooms.pop(sid, None)


def _room_devices(code):
    if redis_client:
        raw = redis_client.hgetall(_devices_key(code))
        devices = []
        for sid, value in raw.items():
            try:
                info = json.loads(value)
            except (TypeError, ValueError):
                info = {"name": "Connected device"}
            devices.append({"id": sid, "name": info.get("name", "Connected device")})
        return devices
    room = local_rooms.get(code) or {}
    return [{"id": sid, "name": info["name"]} for sid, info in room.get("devices", {}).items()]


def _room_add_device(code, sid, name):
    info = json.dumps({"name": name})
    if redis_client:
        pipe = redis_client.pipeline()
        pipe.hset(_devices_key(code), sid, info)
        remaining = max(1, redis_client.ttl(_room_key(code)))
        pipe.expire(_devices_key(code), remaining)
        pipe.setex(_socket_key(sid), remaining, code)
        pipe.execute()
    else:
        local_rooms[code]["devices"][sid] = {"name": name}
        local_socket_rooms[sid] = code


def _room_remove_device(code, sid):
    if redis_client:
        pipe = redis_client.pipeline()
        pipe.hdel(_devices_key(code), sid)
        pipe.delete(_socket_key(sid))
        pipe.execute()
    else:
        room = local_rooms.get(code)
        if room:
            room["devices"].pop(sid, None)
        local_socket_rooms.pop(sid, None)


def _room_code_for_socket(sid):
    return redis_client.get(_socket_key(sid)) if redis_client else local_socket_rooms.get(sid)


def _notify_devices(code):
    room = _room_get(code)
    if room:
        socketio.emit("device_list", {"devices": _room_devices(code)}, to=room["sender"])


@app.get("/")
def home():
    return render_template("index.html")


@app.get("/space")
def space():
    return render_template("workspace.html")


@app.get("/api/health")
def health():
    return jsonify({
        "status": "ok",
        "service": "flux",
        "realtime": "redis-backed" if redis_client else "local-only",
    })


def _error(message):
    socketio.emit("pairing_error", {"message": message}, to=request.sid)


def _active_room(code):
    room = _room_get(code)
    if not room:
        return None
    if time.time() - float(room["created"]) >= ROOM_TTL:
        socketio.emit("room_closed", {}, to=code)
        _room_delete(code)
        return None
    return room


def _rate_allowed(action, maximum=12):
    """Bound pairing attempts per socket and remote address in fixed one-minute windows."""
    now = int(time.time())
    window = now // 60
    keys = [f"flux:limit:{action}:sid:{request.sid}:{window}",
            f"flux:limit:{action}:ip:{request.remote_addr}:{window}"]
    if redis_client:
        pipe = redis_client.pipeline()
        for key in keys:
            pipe.incr(key)
            pipe.expire(key, 65)
        counts = pipe.execute()[::2]
    else:
        # Remove expired counters to bound local memory.
        for key, (_, expiry) in list(local_attempts.items()):
            if expiry <= now:
                local_attempts.pop(key, None)
        counts = []
        for key in keys:
            count, _ = local_attempts.get(key, (0, now + 65))
            local_attempts[key] = (count + 1, now + 65)
            counts.append(count + 1)
    return counts[0] <= maximum and counts[1] <= maximum * 4


def _leave_current():
    code = _room_code_for_socket(request.sid)
    if not code:
        return
    room = _active_room(code)
    if room:
        if room["sender"] == request.sid:
            socketio.emit("room_closed", {}, to=code, skip_sid=request.sid)
            _room_delete(code)
        else:
            _room_remove_device(code, request.sid)
            socketio.emit("device_left", {"id": request.sid}, to=room["sender"])
            _notify_devices(code)
    elif redis_client:
        redis_client.delete(_socket_key(request.sid))
    else:
        local_socket_rooms.pop(request.sid, None)
    leave_room(code)


@socketio.on("create_room")
def create_room(data=None):
    if not _rate_allowed("create", 6):
        return _error("Too many room requests. Try again in a minute.")
    data = data if isinstance(data, dict) else {}
    sender_name = str(data.get("device") or "Sender")[:50]
    _leave_current()
    # Clean expired in-memory rooms, including those with no active participants.
    if not redis_client:
        for existing in list(local_rooms):
            _active_room(existing)
    code = "".join(secrets.choice(ALPHABET) for _ in range(6))
    while _room_get(code):
        code = "".join(secrets.choice(ALPHABET) for _ in range(6))
    _room_create(code, request.sid, sender_name)
    join_room(code)
    socketio.emit("room_created", {"code": code, "ttl": ROOM_TTL}, to=request.sid)


@socketio.on("join_room")
def join_flux_room(data):
    if not _rate_allowed("join"):
        return _error("Too many pairing attempts. Try again in a minute.")
    data = data if isinstance(data, dict) else {}
    code = str(data.get("code", "")).upper().strip()
    if len(code) != 6 or any(c not in ALPHABET for c in code):
        return _error("Enter a valid six-character pairing code.")
    device = str(data.get("device") or "Unknown device")[:50]
    room = _active_room(code)
    if not room:
        return _error("This pairing code is invalid or expired.")
    if room["sender"] == request.sid:
        return _error("Open the code on a different device.")
    devices = _room_devices(code)
    if any(d["id"] == request.sid for d in devices):
        return _error("You are already connected to this room.")
    if len(devices) >= MAX_DEVICES:
        return _error("This room has reached its device limit.")
    _leave_current()
    _room_add_device(code, request.sid, device)
    join_room(code)
    socketio.emit("paired", {
        "device": device, "role": "receiver", "senderId": room["sender"],
        "senderName": room.get("sender_name", "Sender"), "code": code,
    }, to=request.sid)
    socketio.emit("device_joined", {"id": request.sid, "device": device}, to=room["sender"])
    _notify_devices(code)


@socketio.on("webrtc_signal")
def relay_signal(data):
    if not isinstance(data, dict):
        return
    code = str(data.get("code", "")).upper()
    target = data.get("target")
    kind = data.get("kind")
    payload = data.get("payload")
    if not isinstance(target, str) or kind not in ("offer", "answer", "ice") or not isinstance(payload, dict):
        return
    if len(json.dumps(payload)) > 65536 or _room_code_for_socket(request.sid) != code:
        return
    room = _active_room(code)
    if not room:
        return
    devices = {d["id"] for d in _room_devices(code)}
    allowed = room["sender"] == request.sid and target in devices and kind != "answer"
    allowed = allowed or (request.sid in devices and target == room["sender"] and kind != "offer")
    if allowed:
        socketio.emit("webrtc_signal", {"from": request.sid, "kind": kind, "payload": payload}, to=target)


@socketio.on("leave_room")
def handle_leave(data=None):
    _leave_current()


@socketio.on("disconnect")
def handle_disconnect(reason=None):
    _leave_current()


if __name__ == "__main__":
    socketio.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "5000")), debug=False, allow_unsafe_werkzeug=True)
