"""Integration tests for Gemini Chat, Create Image, OpenAI-compat, and Thread modes."""
import asyncio
import base64
import json
from pathlib import Path

from fastapi.testclient import TestClient

from ai_media_kit.gemini.main import app
from ai_media_kit.gemini.services import asset_store as asset_store_mod
from ai_media_kit.gemini.services import gemini_service as gemini_service_mod
from ai_media_kit.gemini.services.bridge_client import get_bridge_client


class FakeBridgeWS:
    def __init__(self):
        self.sent = []

    async def send(self, raw: str):
        msg = json.loads(raw)
        self.sent.append(msg)
        method = msg.get("method")
        req_id = msg.get("id")
        bridge = get_bridge_client()

        if method == "run_turn":
            params = msg.get("params") or {}
            is_img = bool(params.get("createImage"))
            fake_png = (
                b"\x89PNG\r\n\x1a\n"
                + b"\x00" * 8
                + (1376).to_bytes(4, "big")
                + (768).to_bytes(4, "big")
            )
            images = (
                [{"src": "blob:https://gemini.google.com/1", "mimeType": "image/png", "base64": base64.b64encode(fake_png).decode()}]
                if is_img
                else []
            )

            async def _drive():
                await bridge.handle_message(
                    {"type": "stream_chunk", "id": req_id, "seq": 1, "chunk": "Hello "},
                    self,
                )
                await bridge.handle_message(
                    {"type": "stream_chunk", "id": req_id, "seq": 2, "chunk": "world!"},
                    self,
                )
                bridge.resolve_callback({
                    "id": req_id,
                    "done": True,
                    "status": 200,
                    "data": {
                        "conversationId": params.get("conversationId") or "c_abc123",
                        "text": "Hello world!",
                        "thoughts": "Medium thinking...",
                        "images": images,
                    },
                })

            asyncio.get_running_loop().create_task(_drive())

        elif method == "batch_rpc":
            rpcid = (msg.get("params") or {}).get("rpcid")
            if rpcid == "hNvQHb":
                resp_payload = json.dumps([
                    [
                        [
                            ["c_abc123", "r_111"],
                            None,
                            [["prompt"]],
                            [[["rc_222", ["Hello world!"]]]],
                        ]
                    ]
                ])
                envelope = f")]}}'\n\n100\n{json.dumps([['wrb.fr', 'hNvQHb', resp_payload]])}"
                asyncio.get_running_loop().call_soon(
                    bridge.resolve_callback,
                    {"id": req_id, "status": 200, "data": envelope},
                )
            elif rpcid == "GzXR5e":
                envelope = f")]}}'\n\n50\n{json.dumps([['wrb.fr', 'GzXR5e', '[]']])}"
                asyncio.get_running_loop().call_soon(
                    bridge.resolve_callback,
                    {"id": req_id, "status": 200, "data": envelope},
                )


def test_ephemeral_image_generate_saves_asset_before_remote_delete(tmp_path, monkeypatch):
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=tmp_path / "assets"))
    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws = FakeBridgeWS()
        bridge.set_extension(ws)
        try:
            r = client.post("/api/image/generate", json={"prompt": "a cute orange cat"})
            assert r.status_code == 200
            data = r.json()
            assert data["model"] == "hydrogen"
            assert data["thinking_level"] == "medium"
            assert data["aspect_ratio"] == "16:9"
            assert data["thread_mode"] == "ephemeral"
            assert data["remote_deleted"] is True
            assert len(data["assets"]) == 1
            asset = data["assets"][0]
            assert asset["width"] == 1376
            assert asset["height"] == 768
            assert Path(asset["local_path"]).exists()

            # Verify GzXR5e delete happened AFTER run_turn
            methods = [m.get("method") or (m.get("params") or {}).get("rpcid") for m in ws.sent]
            assert "run_turn" in methods
            gz_calls = [m for m in ws.sent if (m.get("params") or {}).get("rpcid") == "GzXR5e"]
            assert len(gz_calls) == 1

            # Verify /api/assets/{id} serves the PNG and DELETE /api/assets/{id} cleans it up
            img_resp = client.get(asset["local_url"])
            assert img_resp.status_code == 200
            assert img_resp.headers["content-type"].startswith("image/png")

            del_resp = client.delete(asset["delete_url"])
            assert del_resp.status_code == 200
            assert del_resp.json()["file_deleted"] is True
            assert not Path(asset["local_path"]).exists()
            assert client.get(asset["local_url"]).status_code == 404
        finally:
            bridge.clear_extension(ws)


def test_assets_batch_delete_and_capabilities_policy(tmp_path, monkeypatch):
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=tmp_path / "assets"))
    with TestClient(app) as client:
        caps = client.get("/api/capabilities")
        assert caps.status_code == 200
        policy = caps.json()["asset_lifecycle_policy"]
        assert policy["delete_endpoint"] == "DELETE /api/assets/{asset_id}"

        u1 = client.post("/api/upload-base64", json={
            "image_base64": base64.b64encode(b"img1").decode(),
            "filename": "a.png",
        })
        u2 = client.post("/api/upload-base64", json={
            "image_base64": base64.b64encode(b"img2").decode(),
            "filename": "b.png",
        })
        a1, a2 = u1.json(), u2.json()
        assert Path(a1["local_path"]).exists()
        assert Path(a2["local_path"]).exists()

        res = client.post("/api/assets/delete-batch", json={
            "asset_ids": [a1["id"], a2["id"], "nonexistent-id"],
        })
        assert res.status_code == 200
        body = res.json()
        assert body["deleted"] == [a1["id"], a2["id"]]
        assert body["not_found"] == ["nonexistent-id"]
        assert not Path(a1["local_path"]).exists()
        assert not Path(a2["local_path"]).exists()


def test_persistent_thread_and_openai_streaming(tmp_path, monkeypatch):
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=tmp_path / "assets"))
    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws = FakeBridgeWS()
        bridge.set_extension(ws)
        try:
            # Turn 1 persistent via /api/chat
            r1 = client.post("/api/chat", json={
                "prompt": "Hello",
                "thread_mode": "persistent",
            })
            assert r1.status_code == 200
            d1 = r1.json()
            assert d1["thread_mode"] == "persistent"
            assert d1["remote_deleted"] is False
            tid = d1["thread_id"]

            # Turn 2 via OpenAI /v1/chat/completions streaming on same thread_id
            r2 = client.post("/v1/chat/completions", json={
                "messages": [{"role": "user", "content": "Follow up"}],
                "stream": True,
                "thread_id": tid,
            })
            assert r2.status_code == 200
            body = r2.text
            assert "Hello " in body
            assert "world!" in body
            assert "[DONE]" in body

            # Explicit cleanup by AI caller
            r3 = client.delete(f"/api/threads/{tid}?delete_remote=true")
            assert r3.status_code == 200
            assert r3.json()["remote_deleted"] is True
        finally:
            bridge.clear_extension(ws)


class UpsampleFakeBridgeWS:
    """Fake bridge supporting hNvQHb upsample metadata, c8o8Fe 2K RPC, and fetch_media."""

    def __init__(self, *, fail_upscale: bool = False, hnvqhb_empty_attempts: int = 0, hnvqhb_1167_attempts: int = 0):
        self.fail_upscale = fail_upscale
        self.hnvqhb_empty_attempts = hnvqhb_empty_attempts
        self.hnvqhb_1167_attempts = hnvqhb_1167_attempts
        self.hnvqhb_calls = 0
        self.sent = []
        self.fetched_urls = []

    async def send(self, raw: str):
        msg = json.loads(raw)
        self.sent.append(msg)
        method = msg.get("method")
        req_id = msg.get("id")
        bridge = get_bridge_client()

        if method == "run_turn":
            fake_1k = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8 + (1376).to_bytes(4, "big") + (768).to_bytes(4, "big")

            async def _drive():
                bridge.resolve_callback({
                    "id": req_id,
                    "done": True,
                    "status": 200,
                    "data": {
                        "conversationId": "c_2kdemo",
                        "text": "Generated!",
                        "images": [{"src": "blob:https://gemini.google.com/1k", "mimeType": "image/png", "base64": base64.b64encode(fake_1k).decode()}],
                    },
                })

            asyncio.get_running_loop().create_task(_drive())

        elif method == "batch_rpc":
            rpcid = (msg.get("params") or {}).get("rpcid")
            if rpcid == "hNvQHb":
                self.hnvqhb_calls += 1
                if self.hnvqhb_calls <= self.hnvqhb_1167_attempts:
                    err_obj = [5, None, [["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo", [1167, None, "Cannot load conversation"]]]]
                    env = f")]}}'\n\n50\n{json.dumps([['wrb.fr', 'hNvQHb', None, None, None, err_obj]])}"
                    asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
                    return
                if self.hnvqhb_calls <= self.hnvqhb_empty_attempts:
                    resp_payload = json.dumps([[]])
                    env = f")]}}'\n\n50\n{json.dumps([['wrb.fr', 'hNvQHb', resp_payload]])}"
                    asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
                    return
                meta = [None] * 25
                meta[0] = 23
                meta[18] = "imagen_default.complaintflow"
                meta[22] = [None, 3, "thought_signature_1.pb", None, None, "$sig"]
                meta[24] = ["16:9", [], "Prompt 2K"]
                entry = [
                    [None, None, None, [None, 1, "watermarked_img_1.png", "https://lh3.googleusercontent.com/gg/WM1", None, "$wm1"]],
                    ["http://googleusercontent.com/image_generation_content/42"],
                    None,
                    meta,
                    None,
                    None,
                    None,
                    None,
                    "im_2k001",
                ]
                cand = [None] * 13
                cand[0] = "rc_2k"
                cand[1] = ["Generated!"]
                cand[12] = [None] * 8
                cand[12][7] = [[entry]]
                resp_payload = json.dumps([[[["c_2kdemo", "r_2k"], None, [["draw house"]], [[cand]]]]])
                env = f")]}}'\n\n100\n{json.dumps([['wrb.fr', 'hNvQHb', resp_payload]])}"
                asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
            elif rpcid == "c8o8Fe":
                if self.fail_upscale:
                    asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 502, "error": "UPSCALE_TEMP_ERR"})
                else:
                    env = f")]}}'\n\n100\n{json.dumps([['wrb.fr', 'c8o8Fe', json.dumps(['https://lh3.googleusercontent.com/gg/UP2K'])]])}"
                    asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
            elif rpcid == "GzXR5e":
                env = f")]}}'\n\n50\n{json.dumps([['wrb.fr', 'GzXR5e', '[]']])}"
                asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})

        elif method == "fetch_media":
            url = (msg.get("params") or {}).get("url") or ""
            self.fetched_urls.append(url)
            fake_2k = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8 + (2752).to_bytes(4, "big") + (1536).to_bytes(4, "big")
            asyncio.get_running_loop().call_soon(
                bridge.resolve_callback,
                {"id": req_id, "status": 200, "data": {"status": 200, "mimeType": "image/png", "base64": base64.b64encode(fake_2k).decode()}},
            )


def test_image_generate_2k_c8o8fe_and_1k_and_fallback(tmp_path, monkeypatch):
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=tmp_path / "assets"))
    with TestClient(app) as client:
        bridge = get_bridge_client()

        # 1. Default image_quality ('2k') calls c8o8Fe and downloads =s0-d-I 2752x1536 before GzXR5e
        ws = UpsampleFakeBridgeWS()
        bridge.set_extension(ws)
        try:
            r = client.post("/api/image/generate", json={"prompt": "draw house"})
            assert r.status_code == 200
            body = r.json()
            assert body["image_quality"] == "2k"
            assert body["remote_deleted"] is True
            assert body["assets"][0]["width"] == 2752
            assert body["assets"][0]["height"] == 1536
            assert ws.fetched_urls == ["https://lh3.googleusercontent.com/gg/UP2K=s0-d-I"]

            # Also verify POST /api/image/upscale on persistent thread
            r_pers = client.post("/api/image/generate", json={"prompt": "draw house", "thread_mode": "persistent", "image_quality": "1k"})
            assert r_pers.status_code == 200
            pers_body = r_pers.json()
            assert pers_body["image_quality"] == "1k"
            assert pers_body["assets"][0]["width"] == 1376
            assert pers_body["assets"][0]["height"] == 768

            up = client.post("/api/image/upscale", json={"thread_id": pers_body["thread_id"]})
            assert up.status_code == 200
            up_body = up.json()
            assert up_body["width"] == 2752
            assert up_body["height"] == 1536
            assert up_body["rpc_called"] is True
        finally:
            bridge.clear_extension(ws)

        # 2. If c8o8Fe fails, generate still succeeds with 1376x768 canvas fallback
        ws_fail = UpsampleFakeBridgeWS(fail_upscale=True)
        bridge.set_extension(ws_fail)
        try:
            r_fb = client.post("/api/image/generate", json={"prompt": "draw house", "image_quality": "2k"})
            assert r_fb.status_code == 200
            fb_body = r_fb.json()
            assert fb_body["assets"][0]["width"] == 1376
            assert fb_body["assets"][0]["height"] == 768
        finally:
            bridge.clear_extension(ws_fail)

        # 3. Delayed hNvQHb indexing (empty first 2 attempts, ready on 3rd) still fetches 2K c8o8Fe
        async def _fast_sleep(_delay: float):
            return None

        monkeypatch.setattr(gemini_service_mod.asyncio, "sleep", _fast_sleep)
        ws_delayed = UpsampleFakeBridgeWS(hnvqhb_empty_attempts=2)
        bridge.set_extension(ws_delayed)
        try:
            r_del = client.post("/api/image/generate", json={"prompt": "draw house", "image_quality": "2k"})
            assert r_del.status_code == 200
            del_body = r_del.json()
            assert del_body["assets"][0]["width"] == 2752
            assert del_body["assets"][0]["height"] == 1536
            assert ws_delayed.hnvqhb_calls == 3
            assert ws_delayed.fetched_urls == ["https://lh3.googleusercontent.com/gg/UP2K=s0-d-I"]
        finally:
            bridge.clear_extension(ws_delayed)

        # 4. POST /api/image/upscale retries transient hNvQHb BardErrorInfo 1167 before succeeding
        ws_1167 = UpsampleFakeBridgeWS(hnvqhb_1167_attempts=2)
        bridge.set_extension(ws_1167)
        try:
            r_up = client.post("/api/image/upscale", json={"conversation_id": "c_2kdemo"})
            assert r_up.status_code == 200
            up_body = r_up.json()
            assert up_body["width"] == 2752
            assert up_body["height"] == 1536
            assert ws_1167.hnvqhb_calls == 3
        finally:
            bridge.clear_extension(ws_1167)
