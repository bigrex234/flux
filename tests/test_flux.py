"""Single-process regression checks. Redis and browser-to-browser tests are separate."""
import unittest
import time
from app import app, socketio, local_rooms, local_socket_rooms, local_attempts, ROOM_TTL


class FluxTest(unittest.TestCase):
    def setUp(self):
        self.clients = []
        local_rooms.clear()
        local_socket_rooms.clear()
        local_attempts.clear()

    def tearDown(self):
        for client in self.clients:
            if client.is_connected():
                client.disconnect()

    def client(self):
        c = socketio.test_client(app)
        self.clients.append(c)
        return c

    @staticmethod
    def event(client, name):
        return [e["args"][0] for e in client.get_received() if e["name"] == name]

    def pair(self):
        a, b = self.client(), self.client()
        a.emit("create_room", {"device": "Laptop"})
        code = self.event(a, "room_created")[0]["code"]
        b.emit("join_room", {"code": code, "device": "Phone"})
        paired = self.event(b, "paired")[0]
        events = a.get_received()
        b_id = next(e["args"][0]["id"] for e in events if e["name"] == "device_joined")
        self.assertEqual(paired["senderName"], "Laptop")
        self.assertEqual(paired["code"], code)
        return a, b, code, paired["senderId"], b_id

    def test_pages_and_assets(self):
        c = app.test_client()
        for path in ["/", "/space", "/static/style.css", "/static/space.js", "/static/main.js", "/api/health"]:
            with c.get(path) as response:
                self.assertEqual(response.status_code, 200, path)

    def test_pair_and_close(self):
        a, b, code, _, _ = self.pair()
        self.assertIn(code, local_rooms)
        a.emit("leave_room")
        self.assertTrue(self.event(b, "room_closed"))
        self.assertNotIn(code, local_rooms)

    def test_relay_only_between_room_members(self):
        a, b, code, sender_id, receiver_id = self.pair()
        outsider = self.client()
        payload = {"type": "offer", "sdp": "test"}
        outsider.emit("webrtc_signal", {"code": code, "target": receiver_id, "kind": "offer", "payload": payload})
        self.assertFalse(self.event(b, "webrtc_signal"))
        a.emit("webrtc_signal", {"code": code, "target": receiver_id, "kind": "offer", "payload": payload})
        self.assertEqual(self.event(b, "webrtc_signal")[0]["payload"], payload)
        b.emit("webrtc_signal", {"code": code, "target": sender_id, "kind": "answer", "payload": {"type": "answer", "sdp": "test"}})
        self.assertTrue(self.event(a, "webrtc_signal"))

    def test_bad_codes_and_rate_limit(self):
        b = self.client()
        for _ in range(13):
            b.emit("join_room", {"code": "wrong"})
        errors = self.event(b, "pairing_error")
        self.assertEqual(len(errors), 13)
        self.assertIn("Too many", errors[-1]["message"])

    def test_recreating_room_closes_old_room(self):
        a, b, code, _, _ = self.pair()
        a.emit("create_room", {"device": "New"})
        new_code = self.event(a, "room_created")[0]["code"]
        self.assertNotEqual(new_code, code)
        self.assertTrue(self.event(b, "room_closed"))
        self.assertNotIn(code, local_rooms)

    def test_expired_room_cannot_be_joined(self):
        a = self.client()
        a.emit("create_room", {"device": "Laptop"})
        code = self.event(a, "room_created")[0]["code"]
        local_rooms[code]["created"] = str(time.time() - ROOM_TTL - 1)
        b = self.client()
        b.emit("join_room", {"code": code, "device": "Phone"})
        self.assertIn("expired", self.event(b, "pairing_error")[0]["message"])
        self.assertNotIn(code, local_rooms)

    def test_receiver_leaves(self):
        a, b, _, _, receiver_id = self.pair()
        b.emit("leave_room")
        self.assertEqual(self.event(a, "device_left")[0]["id"], receiver_id)


if __name__ == "__main__":
    unittest.main()
