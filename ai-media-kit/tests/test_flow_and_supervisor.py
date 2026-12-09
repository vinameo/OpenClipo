"""Tests for the unified ai-media-kit Flow UI server, batch parser, FIFO queue, and CLI supervisor."""
from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from ai_media_kit.flow.batch import (
    extract_media_urls,
    extract_upscaled_image_base64,
    find_media_id_in_listing,
)
from ai_media_kit.flow.bridge import ConnectedFlowClient, FlowBridge
from ai_media_kit.flow.db import FlowDb, utc_now_iso
from ai_media_kit.flow.main import app as flow_app, reset_runtime
from ai_media_kit.main import build_parser, configure_env_from_args


def test_sprcad_upscaled_image_extraction() -> None:
    fake_b64 = "A" * 140
    inner = json.dumps([["media-123"], fake_b64])
    envelope = ")]}'\n\n" + json.dumps([["wrb.fr", "SPrCad", inner, None, None, None, "generic"]]) + "\n"
    assert extract_upscaled_image_base64(envelope) == fake_b64


def test_extract_media_urls_and_listing() -> None:
    raw = '{"url": "https://flow-content.google/video/vid-abc12345?token=xyz"}'
    urls = extract_media_urls(raw, "video")
    assert urls == [("vid-abc12345", "https://flow-content.google/video/vid-abc12345?token=xyz")]

    uid = "12345678-1234-1234-1234-123456789abc"
    listing = f'["op-999",null,null,"{uid}"]'
    assert find_media_id_in_listing(listing, "op-999") == uid


@pytest.mark.asyncio
async def test_flow_bridge_fifo_queue_serializes_turns() -> None:
    db = FlowDb(":memory:")
    bridge = FlowBridge(db, max_concurrent=1, min_interval_ms=40)
    inflight = 0
    max_seen = 0
    counter = 0

    async def fake_send(raw: str) -> None:
        nonlocal inflight, max_seen, counter
        counter += 1
        order = counter
        inflight += 1
        max_seen = max(max_seen, inflight)
        msg = json.loads(raw)

        async def _reply() -> None:
            nonlocal inflight
            await asyncio.sleep(0.03)
            inflight -= 1
            bridge.resolve_callback({"id": msg["id"], "status": 200, "order": order})

        asyncio.create_task(_reply())

    bridge.register_client(
        ConnectedFlowClient(
            conn_id="c1",
            profile_id="test-prof",
            extension_version="0.1.047",
            sub_extension="flow",
            connected_at=utc_now_iso(),
            send_fn=fake_send,
        )
    )

    r1, r2, r3 = await asyncio.gather(
        bridge.call_rpc("run_flow_turn", {"prompt": "1"}, serialize_turn=True, timeout_s=5.0),
        bridge.call_rpc("run_flow_turn", {"prompt": "2"}, serialize_turn=True, timeout_s=5.0),
        bridge.call_rpc("run_flow_turn", {"prompt": "3"}, serialize_turn=True, timeout_s=5.0),
    )
    assert [r1["order"], r2["order"], r3["order"]] == [1, 2, 3]
    assert max_seen == 1
    qs = bridge.queue_status()
    assert qs["total_enqueued"] == 3
    assert qs["total_completed"] == 3
    db.close()


@pytest.mark.asyncio
async def test_flow_http_endpoints_and_export(tmp_path: Path) -> None:
    rt = reset_runtime(data_dir=tmp_path / "flow-data")

    async with AsyncClient(transport=ASGITransport(app=flow_app), base_url="http://test") as client:
        h = await client.get("/health")
        assert h.status_code == 200
        assert h.json()["service"] == "openclipo-flow"
        assert h.json()["engine"] == "python"
        assert h.json()["connected"] is False

        # Connect fake extension client
        png_1x1 = base64.b64encode(
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
        ).decode("ascii")

        async def fake_send(raw: str) -> None:
            msg = json.loads(raw)
            method = msg["method"]
            if method == "run_flow_turn":
                payload = {
                    "id": msg["id"],
                    "data": {
                        "projectId": "proj-1",
                        "imageUrls": ["https://flow-content.google/image/img-001"],
                    },
                }
            elif method == "export_flow_image":
                payload = {
                    "id": msg["id"],
                    "data": {"mediaId": "img-001", "projectId": "proj-1", "encodedImage": png_1x1, "mimeType": "image/png"},
                }
            else:
                payload = {"id": msg["id"], "data": {"status": "active", "usable": True, "signedIn": True}}
            asyncio.get_running_loop().call_soon(rt.bridge.resolve_callback, payload)

        rt.bridge.register_client(
            ConnectedFlowClient("c1", "prof-1", "0.1.047", "flow", utc_now_iso(), fake_send)
        )

        gen = await client.post("/api/flow/generate-image", json={"prompt": "A cute fox", "count": 1})
        assert gen.status_code == 200
        assert gen.json()["images"][0]["fifeUrl"] == "https://flow-content.google/image/img-001"

        exp = await client.post("/api/flow/export-image", json={"media_id": "img-001", "quality": "2K"})
        assert exp.status_code == 200
        export_id = exp.json()["export_id"]

        dl = await client.get(f"/api/flow/exports/{export_id}?delete=true")
        assert dl.status_code == 200
        assert dl.headers["content-type"] == "image/png"

        gone = await client.get(f"/api/flow/exports/{export_id}")
        assert gone.status_code == 404


def test_supervisor_cli_parser_and_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    args = build_parser().parse_args(
        [
            "--data-dir",
            str(tmp_path / "runtime"),
            "--gemini-port",
            "18775",
            "--flow-port",
            "18776",
            "--voice-port",
            "18777",
        ]
    )
    root = configure_env_from_args(args)
    assert root == (tmp_path / "runtime").resolve()
    assert (root / "gemini").is_dir()
    assert (root / "flow").is_dir()
    assert (root / "voice-colab").is_dir()
