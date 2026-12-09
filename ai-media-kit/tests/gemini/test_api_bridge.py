"""API endpoint tests for Bridge, Capabilities, Callback auth, and Netlog."""
from fastapi.testclient import TestClient

from ai_media_kit.gemini.api.bridge import _upgrade_lh3_url
from ai_media_kit.gemini.main import app
from ai_media_kit.gemini.services.asset_store import image_dimensions
from ai_media_kit.gemini.services.bridge_client import BridgeClient, get_bridge_client


def test_health_and_capabilities():
    with TestClient(app) as client:
        r = client.get("/health")
        assert r.status_code == 200
        body = r.json()
        assert body["service"] == "openclipo-gemini"
        assert body["engine"] == "python"
        assert body["api_port"] == 8775
        assert body["ws_port"] == 9775

        cap = client.get("/api/capabilities")
        assert cap.status_code == 200
        cdata = cap.json()
        assert cdata["defaults"]["model"] == "hydrogen"
        assert cdata["defaults"]["thinking_level"] == "medium"
        assert cdata["defaults"]["aspect_ratio"] == "16:9"
        assert cdata["defaults"]["image_quality"] == "2k"
        assert "2k" in cdata["image_qualities"]
        assert "1k" in cdata["image_qualities"]
        assert "ephemeral" in cdata["thread_modes"]
        assert "persistent" in cdata["thread_modes"]


def test_callback_requires_valid_secret():
    with TestClient(app) as client:
        bridge = get_bridge_client()

        bad = client.post("/api/ext/callback", json={"id": "x"})
        assert bad.status_code == 401

        wrong = client.post(
            "/api/ext/callback",
            headers={"X-Callback-Secret": "wrong"},
            json={"id": "x"},
        )
        assert wrong.status_code == 401

        ok = client.post(
            "/api/ext/callback",
            headers={"X-Callback-Secret": bridge.callback_secret},
            json={"id": "missing-id", "status": 200},
        )
        assert ok.status_code == 200
        assert ok.json() == {"ok": False}


def test_netlog_and_captures_listing():
    with TestClient(app) as client:
        client.delete("/api/ext/captures")
        resp = client.post("/api/ext/netlog", json={
            "url": "https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=AbCdEf",
            "method": "POST",
            "statusCode": 200,
            "headers": {"Cookie": "secret"},
            "body": "f.req=%5B%5B%5B%22AbCdEf%22%2C%22%5B1%5D%22%2Cnull%2C%22generic%22%5D%5D%5D&at=secret",
        })
        assert resp.status_code == 200
        assert resp.json()["kind"] == "batchexecute"

        listed = client.get("/api/ext/captures")
        assert listed.status_code == 200
        assert listed.json()["count"] >= 1


def test_lh3_upgrade_and_png_dimensions():
    assert _upgrade_lh3_url("https://lh3.googleusercontent.com/gg/abc=s512-rj") == (
        "https://lh3.googleusercontent.com/gg/abc=s0"
    )
    assert _upgrade_lh3_url("https://lh3.googleusercontent.com/gg/abc=w1024") == (
        "https://lh3.googleusercontent.com/gg/abc=s0"
    )
    assert _upgrade_lh3_url("https://lh3.googleusercontent.com/gg/abc") == (
        "https://lh3.googleusercontent.com/gg/abc=s0"
    )
    fake_png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8 + (1376).to_bytes(4, "big") + (768).to_bytes(4, "big")
    assert image_dimensions(fake_png) == (1376, 768)


def test_record_error_cooldown_ignores_200_binary_base64_containing_quota():
    bridge = BridgeClient()
    session = {"profile_id": "p1", "model_cooldowns": {}, "quota_unavailable_until": 0.0, "unavailable_until": 0.0}
    bridge._record_error_cooldown(
        session,
        {"status": 200, "data": {"status": 200, "mimeType": "image/png", "base64": "AAAAquotaBBBBrate_limit"}},
        model=None,
        rate_kind=None,
    )
    assert session["quota_unavailable_until"] == 0.0
    assert session["unavailable_until"] == 0.0
    assert session["model_cooldowns"] == {}
