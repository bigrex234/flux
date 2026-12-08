import json
import os
import secrets
import string
import time

from flask import Flask, jsonify, render_template, request
from flask_socketio import SocketIO, join_room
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
    static_folder=None,
)
app.config["SECRET_KEY"] = os.getenv("FLASK_SECRET_KEY") or secrets.token_hex(32)

# Redis is the shared Socket.IO message bus and durable room/device registry.
# Local development can run without Redis, but production must configure REDIS_URL.
redis_client = Redis.from_url(REDIS_URL, decode_responses=True) if REDIS_URL else None
socketio = SocketIO(
    app,
    async_mode="threading",
    cors_allowed_origins=os.getenv("CORS_ALLOWED_ORIGINS", "*").split(","),
    message_queue=REDIS_URL or None,
    ping_interval=25,
    ping_timeout=20,
)

ROOM_TTL = 30 * 60
ALPHABET = string.ascii_uppercase + string.digits
local_rooms = {}
local_socket_rooms = {}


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


def _room_create(code, sender_sid):
    room = {"sender": sender_sid, "created": str(time.time())}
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
        pipe.expire(_devices_key(code), ROOM_TTL)
        pipe.expire(_room_key(code), ROOM_TTL)
        pipe.setex(_socket_key(sid), ROOM_TTL, code)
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


@socketio.on("create_room")
def create_room():
    if IS_VERCEL and not redis_client:
        socketio.emit("pairing_error", {"message": "Room service is not configured."}, to=request.sid)
        return
    alphabet = ALPHABET
    code = "".join(secrets.choice(alphabet) for _ in range(6))
    while _room_get(code):
        code = "".join(secrets.choice(alphabet) for _ in range(6))
    _room_create(code, request.sid)
    join_room(code)
    socketio.emit("room_created", {"code": code}, to=request.sid)


@socketio.on("join_room")
def join_flux_room(data):
    data = data or {}
    code = str(data.get("code", "")).upper().strip()
    device = str(data.get("device", "Unknown device"))[:50]
    room = _room_get(code)
    if not room or time.time() - float(room.get("created", 0)) > ROOM_TTL:
        socketio.emit(
            "pairing_error",
            {"message": "This pairing code is invalid or expired."},
            to=request.sid,
        )
        return
    if room["sender"] == request.sid:
        return
    _room_add_device(code, request.sid, device)
    join_room(code)
    socketio.emit(
        "paired",
        {"device": device, "role": "receiver", "senderId": room["sender"]},
        to=request.sid,
    )
    socketio.emit(
        "device_joined",
        {"id": request.sid, "device": device},
        to=room["sender"],
    )
    _notify_devices(code)


@socketio.on("webrtc_signal")
def relay_signal(data):
    data = data or {}
    code = str(data.get("code", "")).upper()
    room = _room_get(code)
    target = data.get("target")
    if not room or not target:
        return
    devices = {d["id"] for d in _room_devices(code)}
    allowed = room["sender"] == request.sid and target in devices
    allowed = allowed or (request.sid in devices and target == room["sender"])
    if allowed:
        socketio.emit(
            "webrtc_signal",
            {
                "from": request.sid,
                "kind": data.get("kind"),
                "payload": data.get("payload"),
            },
            to=target,
        )


@socketio.on("disconnect")
def handle_disconnect(reason=None):
    code = _room_code_for_socket(request.sid)
    if not code:
        return
    room = _room_get(code)
    if not room:
        if redis_client:
            redis_client.delete(_socket_key(request.sid))
        else:
            local_socket_rooms.pop(request.sid, None)
        return
    if room["sender"] == request.sid:
        socketio.emit("room_closed", {}, to=code)
        _room_delete(code)
        return
    _room_remove_device(code, request.sid)
    socketio.emit("device_left", {"id": request.sid}, to=room["sender"])
    _notify_devices(code)


if __name__ == "__main__":
    socketio.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "5000")), debug=False)
