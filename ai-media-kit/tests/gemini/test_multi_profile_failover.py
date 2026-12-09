"""Tests for multi-profile quota detection, stream failover, and ALL_PROFILES_QUOTA_EXHAUSTED."""
import asyncio
import json

from fastapi.testclient import TestClient

from ai_media_kit.gemini.main import app
from ai_media_kit.gemini.services.bridge_client import BridgeClient, _parse_quota_reset_until, get_bridge_client


class QuotaFakeWS:
    def __init__(self, *, quota_models: set[str] | None = None, text: str = "OK"):
        self.quota_models = quota_models or set()
        self.text = text
        self.sent: list[dict] = []

    async def send(self, raw: str):
        msg = json.loads(raw)
        self.sent.append(msg)
        method = msg.get("method")
        req_id = msg["id"]
        bridge = get_bridge_client()

        if method == "batch_rpc":
            rpcid = (msg.get("params") or {}).get("rpcid")
            if rpcid == "hNvQHb":
                resp_payload = json.dumps([[[["c_ok123", "r_1"], None, [["Hello"]], [[["rc_1", [self.text]]]]]]])
                env = f")]}}'\n\n100\n{json.dumps([['wrb.fr', 'hNvQHb', resp_payload]])}"
                asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
            else:
                env = f")]}}'\n\n50\n{json.dumps([['wrb.fr', rpcid or 'MaZiqc', '[]']])}"
                asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
            return

        if method != "run_turn":
            return

        params = msg.get("params") or {}
        model_key = params.get("modelKey") or "hydrogen"

        async def _drive():
            if model_key in self.quota_models:
                bridge.resolve_callback({
                    "id": req_id,
                    "done": True,
                    "status": 429,
                    "error": "QUOTA_REACHED: Bạn đã đạt đến giới hạn sử dụng.",
                })
                return
            await bridge.handle_message(
                {"type": "stream_chunk", "id": req_id, "seq": 1, "chunk": self.text},
                self,
            )
            bridge.resolve_callback({
                "id": req_id,
                "done": True,
                "status": 200,
                "data": {"conversationId": "c_ok123", "text": self.text, "images": []},
            })

        asyncio.get_running_loop().create_task(_drive())


async def test_profile_deduplication_on_reconnect():
    client = BridgeClient()
    ws1 = QuotaFakeWS()
    ws2 = QuotaFakeWS()
    client.set_extension(ws1)
    await client.handle_message({"type": "extension_ready", "profileId": "same-prof", "userHint": "a@b.com"}, ws1)
    assert len(client.list_profiles()) == 1

    client.set_extension(ws2)
    await client.handle_message({"type": "extension_ready", "profileId": "same-prof", "userHint": "a@b.com"}, ws2)
    profiles = client.list_profiles()
    assert len(profiles) == 1
    assert profiles[0]["user_hint"] == "a@b.com"


def test_stream_failover_switches_to_healthy_profile():
    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws1 = QuotaFakeWS(quota_models={"hydrogen"})
        ws2 = QuotaFakeWS(quota_models=set(), text="From profile 2")
        bridge.set_extension(ws1)
        bridge.set_extension(ws2)
        try:
            asyncio.run(bridge.handle_message({"type": "extension_ready", "profileId": "prof-1", "hasAtToken": True}, ws1))
            asyncio.run(bridge.handle_message({"type": "extension_ready", "profileId": "prof-2", "hasAtToken": True}, ws2))

            resp = client.post("/api/chat", json={"prompt": "Hello", "model": "hydrogen"})
            assert resp.status_code == 200
            body = resp.json()
            assert body["profile_id"] == "prof-2"
            assert body["text"] == "From profile 2"

            # Profile 1 is in cooldown for hydrogen, still healthy for pro
            p1 = next(p for p in bridge.list_profiles() if p["profile_id"] == "prof-1")
            assert "hydrogen" in p1["model_cooldowns"]
            assert "pro" not in p1["model_cooldowns"]
        finally:
            bridge.clear_extension(ws1)
            bridge.clear_extension(ws2)


def test_all_profiles_exhausted_returns_429_stop_signal():
    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws1 = QuotaFakeWS(quota_models={"hydrogen"})
        ws2 = QuotaFakeWS(quota_models={"hydrogen"})
        bridge.set_extension(ws1)
        bridge.set_extension(ws2)
        try:
            asyncio.run(bridge.handle_message({"type": "extension_ready", "profileId": "prof-1", "hasAtToken": True}, ws1))
            asyncio.run(bridge.handle_message({"type": "extension_ready", "profileId": "prof-2", "hasAtToken": True}, ws2))

            # First call tries both profiles, both fail -> 429 ALL_PROFILES_QUOTA_EXHAUSTED
            resp = client.post("/api/chat", json={"prompt": "Hello", "model": "hydrogen"})
            assert resp.status_code == 429
            detail = resp.json()["detail"]
            assert detail["error_code"] == "ALL_PROFILES_QUOTA_EXHAUSTED"
            assert detail["stop_recommended"] is True
            assert detail["profiles_checked"] == 2
            assert len(ws1.sent) == 1
            assert len(ws2.sent) == 1

            # Subsequent call fails fast without hitting either Chrome profile again
            resp2 = client.post("/api/chat", json={"prompt": "Hello again", "model": "hydrogen"})
            assert resp2.status_code == 429
            assert resp2.json()["detail"]["error_code"] == "ALL_PROFILES_QUOTA_EXHAUSTED"
            assert len(ws1.sent) == 1
            assert len(ws2.sent) == 1

            # Streaming endpoint also carries stop_recommended=true
            sse = client.post("/v1/chat/completions", json={
                "messages": [{"role": "user", "content": "Hi"}],
                "model": "hydrogen",
                "stream": True,
            })
            assert sse.status_code == 200
            assert "ALL_PROFILES_QUOTA_EXHAUSTED" in sse.text
            assert '"stop_recommended": true' in sse.text
        finally:
            bridge.clear_extension(ws1)
            bridge.clear_extension(ws2)


def test_image_quota_status_excludes_profile_from_image_pool_but_allows_chat():
    import time
    reset_ts = _parse_quota_reset_until("Hạn mức sẽ được đặt lại vào lúc 12:06")
    assert reset_ts > time.time() + 30.0

    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws1 = QuotaFakeWS(quota_models=set(), text="Chat OK from P1")
        ws2 = QuotaFakeWS(quota_models=set(), text="From P2")
        bridge.set_extension(ws1)
        bridge.set_extension(ws2)
        try:
            asyncio.run(bridge.handle_message({
                "type": "extension_ready",
                "profileId": "img-limited-1",
                "hasAtToken": True,
                "composerReady": True,
                "imageQuotaExhausted": True,
                "imageQuotaReason": "Đã đạt đến hạn mức · Đặt lại vào 12:06",
            }, ws1))
            asyncio.run(bridge.handle_message({
                "type": "extension_ready",
                "profileId": "img-healthy-2",
                "hasAtToken": True,
                "composerReady": True,
                "imageQuotaExhausted": False,
            }, ws2))

            profs = client.get("/api/profiles").json()["profiles"]
            p1 = next(p for p in profs if p["profile_id"] == "img-limited-1")
            p2 = next(p for p in profs if p["profile_id"] == "img-healthy-2")
            assert p1["image_available"] is False
            assert p1["chat_available"] is True
            assert p1["image_quota_remaining_s"] > 0
            assert "12:06" in (p1["image_quota_reason"] or "")
            assert p2["image_available"] is True

            # Queue status counts only healthy image profiles (1 instead of 2)
            assert bridge.available_slots_for("image", "hydrogen") == 1
            assert bridge.available_slots_for("chat", "hydrogen") == 4

            # Image generation routes straight to healthy P2 without touching P1
            r_img = client.post("/api/image/generate", json={"prompt": "draw a cat"})
            assert r_img.status_code == 200, r_img.text
            assert r_img.json()["profile_id"] == "img-healthy-2"
            assert len([m for m in ws1.sent if m.get("method") == "run_turn"]) == 0

            # Plain text chat pinned to P1 still works when only image quota is limited
            r_chat = client.post("/api/chat", json={"prompt": "Hello chat", "create_image": False})
            assert r_chat.status_code == 200
        finally:
            bridge.clear_extension(ws1)
            bridge.clear_extension(ws2)


def test_runtime_image_quota_error_fails_over_and_excludes_profile():
    class ImageQuotaWS(QuotaFakeWS):
        def __init__(self, fail_image: bool, text: str = "OK"):
            super().__init__(text=text)
            self.fail_image = fail_image

        async def send(self, raw: str):
            msg = json.loads(raw)
            if msg.get("method") == "run_turn" and self.fail_image:
                self.sent.append(msg)
                bridge = get_bridge_client()
                asyncio.get_running_loop().call_soon(
                    bridge.resolve_callback,
                    {
                        "id": msg["id"],
                        "done": True,
                        "status": 502,
                        "error": "IMAGE_QUOTA_REACHED: Hạn mức sẽ được đặt lại vào lúc 12:06",
                    },
                )
                return
            await super().send(raw)

    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws1 = ImageQuotaWS(fail_image=True)
        ws2 = ImageQuotaWS(fail_image=False, text="Healthy P2")
        bridge.set_extension(ws1)
        bridge.set_extension(ws2)
        try:
            asyncio.run(bridge.handle_message({"type": "extension_ready", "profileId": "rt-p1", "hasAtToken": True}, ws1))
            asyncio.run(bridge.handle_message({"type": "extension_ready", "profileId": "rt-p2", "hasAtToken": True}, ws2))

            # First image call hits rt-p1, fails over cleanly to rt-p2, and excludes rt-p1 for future images
            r1 = client.post("/api/image/generate", json={"prompt": "scene 1"})
            assert r1.status_code == 200
            assert r1.json()["profile_id"] == "rt-p2"
            assert bridge.available_slots_for("image", "hydrogen") == 1

            # Second image call skips rt-p1 completely
            before_ws1_turns = len([m for m in ws1.sent if m.get("method") == "run_turn"])
            r2 = client.post("/api/image/generate", json={"prompt": "scene 2"})
            assert r2.status_code == 200
            assert r2.json()["profile_id"] == "rt-p2"
            after_ws1_turns = len([m for m in ws1.sent if m.get("method") == "run_turn"])
            assert after_ws1_turns == before_ws1_turns

            # Now exhaust rt-p2 too -> next call fails fast with 429 ALL_PROFILES_QUOTA_EXHAUSTED
            ws2.fail_image = True
            r3 = client.post("/api/image/generate", json={"prompt": "scene 3"})
            assert r3.status_code == 429
            assert r3.json()["detail"]["error_code"] == "ALL_PROFILES_QUOTA_EXHAUSTED"
            assert bridge.available_slots_for("image", "hydrogen") == 0
        finally:
            bridge.clear_extension(ws1)
            bridge.clear_extension(ws2)
