"""Tests for same-request image attachments and max 5 files / 10 MB total limits."""
from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest

from ai_media_kit.gemini.config import MAX_ATTACHMENT_FILES, MAX_ATTACHMENT_TOTAL_BYTES
from ai_media_kit.gemini.db.schema import init_db
from ai_media_kit.gemini.main import app
from ai_media_kit.gemini.services import asset_store as asset_store_mod
from ai_media_kit.gemini.services.bridge_client import get_bridge_client
from ai_media_kit.gemini.services.gemini_service import GeminiService


_PNG_HEADER = (
    b"\x89PNG\r\n\x1a\n"
    + b"\x00\x00\x00\rIHDR"
    + (512).to_bytes(4, "big")
    + (512).to_bytes(4, "big")
    + b"\x08\x06\x00\x00\x00"
)
_JPEG_HEADER = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"


def _make_png(total_size: int = 64) -> bytes:
    if total_size <= len(_PNG_HEADER):
        return _PNG_HEADER[:total_size]
    return _PNG_HEADER + b"0" * (total_size - len(_PNG_HEADER))


class _MockTurnBridgeWS:
    def __init__(self):
        self.sent: list[dict] = []
        self.run_turn_params: list[dict] = []

    async def send(self, raw: str):
        msg = json.loads(raw)
        self.sent.append(msg)
        method = msg.get("method")
        req_id = msg.get("id")
        bridge = get_bridge_client()

        if method == "run_turn":
            params = msg.get("params") or {}
            self.run_turn_params.append(params)
            is_img = bool(params.get("createImage"))
            fake_out = (
                b"\x89PNG\r\n\x1a\n"
                + b"\x00" * 8
                + (1376).to_bytes(4, "big")
                + (768).to_bytes(4, "big")
            )
            images = (
                [{
                    "src": "blob:https://gemini.google.com/out1",
                    "mimeType": "image/png",
                    "base64": base64.b64encode(fake_out).decode("ascii"),
                }]
                if is_img
                else []
            )

            async def _drive():
                await bridge.handle_message(
                    {"type": "stream_chunk", "id": req_id, "seq": 1, "chunk": "Done"},
                    self,
                )
                bridge.resolve_callback({
                    "id": req_id,
                    "done": True,
                    "status": 200,
                    "data": {
                        "conversationId": params.get("conversationId") or "c_att123",
                        "text": "Done",
                        "thoughts": None,
                        "images": images,
                    },
                })

            asyncio.get_running_loop().create_task(_drive())

        elif method == "batch_rpc":
            rpcid = (msg.get("params") or {}).get("rpcid")
            if rpcid == "hNvQHb":
                resp_payload = json.dumps([
                    [[["c_att123", "r_1"], None, [["prompt"]], [[["rc_1", ["Done"]]]]]]
                ])
                envelope = f")]}}'\n\n100\n{json.dumps([['wrb.fr', 'hNvQHb', resp_payload]])}"
            else:
                envelope = f")]}}'\n\n50\n{json.dumps([['wrb.fr', rpcid or 'GzXR5e', '[]']])}"
            asyncio.get_running_loop().call_soon(
                bridge.resolve_callback,
                {"id": req_id, "status": 200, "data": envelope},
            )


def _setup_isolated_store(tmp_path: Path, monkeypatch) -> Path:
    assets_dir = tmp_path / "assets"
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=assets_dir))
    return assets_dir


def test_capabilities_exposes_attachment_limits():
    with TestClient(app) as client:
        res = client.get("/api/capabilities")
        assert res.status_code == 200
        body = res.json()
        assert body["limits"]["max_attachment_files"] == MAX_ATTACHMENT_FILES == 5
        assert body["limits"]["max_attachment_total_bytes"] == MAX_ATTACHMENT_TOTAL_BYTES == 10 * 1024 * 1024
        assert body["attachment_policy"]["max_files_per_request"] == 5
        assert body["attachment_policy"]["max_total_bytes_per_request"] == 10 * 1024 * 1024


def test_generate_image_multipart_up_to_5_files_and_exact_10mb_boundary(tmp_path, monkeypatch):
    _setup_isolated_store(tmp_path, monkeypatch)
    exact_chunk = 2 * 1024 * 1024  # 5 * 2 MB == exact 10 MB
    png_bytes = _make_png(exact_chunk)
    files = [("files", (f"ref_{i}.png", png_bytes, "image/png")) for i in range(5)]

    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws = _MockTurnBridgeWS()
        bridge.set_extension(ws)
        try:
            res = client.post(
                "/api/image/generate",
                data={"prompt": "Merge these 5 character sheets", "aspect_ratio": "9:16", "thread_mode": "ephemeral"},
                files=files,
            )
            assert res.status_code == 200, res.text
            data = res.json()
            assert data["aspect_ratio"] == "9:16"
            assert len(ws.run_turn_params) == 1
            sent_atts = ws.run_turn_params[0]["attachments"]
            assert len(sent_atts) == 5
            assert sum(len(base64.b64decode(a["base64"])) for a in sent_atts) == MAX_ATTACHMENT_TOTAL_BYTES
        finally:
            bridge.clear_extension(ws)


def test_generate_image_rejects_over_limits_and_invalid_types_without_saving_files(tmp_path, monkeypatch):
    assets_dir = _setup_isolated_store(tmp_path, monkeypatch)
    small_png = _make_png(128)

    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws = _MockTurnBridgeWS()
        bridge.set_extension(ws)
        try:
            # 1) 6 multipart files -> HTTP 400, zero files staged on disk
            six_files = [("files", (f"img_{i}.png", small_png, "image/png")) for i in range(6)]
            r_six = client.post("/api/image/generate", data={"prompt": "too many"}, files=six_files)
            assert r_six.status_code == 400
            assert "maximum 5 files" in r_six.json()["detail"].lower()
            assert not assets_dir.exists() or list(assets_dir.iterdir()) == []

            # 2) 10 MB + 1 byte total -> HTTP 413, zero files staged on disk
            half_plus = _make_png(5 * 1024 * 1024 + 1)
            half = _make_png(5 * 1024 * 1024)
            r_big = client.post(
                "/api/image/generate",
                data={"prompt": "too large"},
                files=[
                    ("files", ("a.png", half_plus, "image/png")),
                    ("files", ("b.png", half, "image/png")),
                ],
            )
            assert r_big.status_code == 413
            assert "10 mb" in r_big.json()["detail"].lower()
            assert not assets_dir.exists() or list(assets_dir.iterdir()) == []

            # 3) Non-image file -> HTTP 400, zero files staged on disk
            r_pdf = client.post(
                "/api/image/generate",
                data={"prompt": "bad mime"},
                files=[("files", ("doc.pdf", b"%PDF-1.4\n", "application/pdf"))],
            )
            assert r_pdf.status_code == 400
            assert "only image" in r_pdf.json()["detail"].lower()
            assert not assets_dir.exists() or list(assets_dir.iterdir()) == []

            # 4) Empty file -> HTTP 400
            r_empty = client.post(
                "/api/image/generate",
                data={"prompt": "empty"},
                files=[("files", ("empty.png", b"", "image/png"))],
            )
            assert r_empty.status_code == 400

            # 5) Invalid base64 inline attachment -> HTTP 400
            r_bad_b64 = client.post(
                "/api/image/generate",
                json={"prompt": "bad b64", "attachments": [{"image_base64": "!!!not_base64!!!"}]},
            )
            assert r_bad_b64.status_code == 400

            # 6) Combined existing asset (8 MB) + multipart file (3 MB) > 10 MB -> 413 & no 2nd file saved!
            existing = client.post(
                "/api/upload",
                files={"file": ("big_ref.png", _make_png(8 * 1024 * 1024), "image/png")},
            )
            assert existing.status_code == 200
            existing_id = existing.json()["id"]
            before_files = set(assets_dir.iterdir())

            r_combined = client.post(
                "/api/image/generate",
                data={"prompt": "exceeds combined", "attachment_asset_ids": existing_id},
                files=[("files", ("extra.png", _make_png(3 * 1024 * 1024), "image/png"))],
            )
            assert r_combined.status_code == 413
            assert set(assets_dir.iterdir()) == before_files
            assert len(ws.run_turn_params) == 0
        finally:
            bridge.clear_extension(ws)


def test_inline_json_multipart_edit_chat_and_upload_limits(tmp_path, monkeypatch):
    _setup_isolated_store(tmp_path, monkeypatch)
    small_png = _make_png(128)
    small_jpeg = _JPEG_HEADER + b"\x00" * 64
    b64_png = base64.b64encode(small_png).decode("ascii")
    data_uri_jpeg = f"data:image/jpeg;base64,{base64.b64encode(small_jpeg).decode('ascii')}"

    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws = _MockTurnBridgeWS()
        bridge.set_extension(ws)
        try:
            # Inline base64 object + data-URI string in JSON request to /api/image/generate
            r_gen = client.post(
                "/api/image/generate",
                json={
                    "prompt": "Blend character and background",
                    "attachments": [
                        {"image_base64": b64_png, "mime_type": "image/png", "filename": "char.png"},
                        data_uri_jpeg,
                    ],
                },
            )
            assert r_gen.status_code == 200
            assert len(ws.run_turn_params[-1]["attachments"]) == 2
            assert ws.run_turn_params[-1]["attachments"][1]["mimeType"] == "image/jpeg"

            # Direct multipart image upload to /api/image/edit WITHOUT thread_id or source_asset_id
            r_edit = client.post(
                "/api/image/edit",
                data={"prompt": "Turn background into sunset"},
                files=[("file", ("scene.png", small_png, "image/png"))],
            )
            assert r_edit.status_code == 200
            assert len(ws.run_turn_params[-1]["attachments"]) == 1

            # Multipart /api/chat with create_image=true
            r_chat = client.post(
                "/api/chat",
                data={"prompt": "Draw style variant", "create_image": "true", "aspect_ratio": "1:1"},
                files=[("image", ("style.png", small_png, "image/png"))],
            )
            assert r_chat.status_code == 200
            assert len(ws.run_turn_params[-1]["attachments"]) == 1

            # /api/upload & /api/upload-base64 enforce >10MB -> 413 and non-image -> 400
            r_up_big = client.post(
                "/api/upload",
                files={"file": ("too_big.png", _make_png(MAX_ATTACHMENT_TOTAL_BYTES + 1), "image/png")},
            )
            assert r_up_big.status_code == 413

            r_up_txt = client.post(
                "/api/upload-base64",
                json={"image_base64": base64.b64encode(b"hello").decode(), "mime_type": "text/plain", "filename": "a.txt"},
            )
            assert r_up_txt.status_code == 400
        finally:
            bridge.clear_extension(ws)


def test_openai_compat_and_jobs_queue_enforce_attachment_limits(tmp_path, monkeypatch):
    _setup_isolated_store(tmp_path, monkeypatch)
    small_png = _make_png(128)
    data_uri = f"data:image/png;base64,{base64.b64encode(small_png).decode('ascii')}"

    with TestClient(app) as client:
        bridge = get_bridge_client()
        ws = _MockTurnBridgeWS()
        bridge.set_extension(ws)
        try:
            # OpenAI /v1/chat/completions accepts 5 images <= 10MB
            r_ok = client.post(
                "/v1/chat/completions",
                json={
                    "model": "hydrogen",
                    "create_image": True,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {"type": "text", "text": "Combine these references"},
                            *[{"type": "image_url", "image_url": {"url": data_uri}} for _ in range(5)],
                        ],
                    }],
                },
            )
            assert r_ok.status_code == 200
            assert len(ws.run_turn_params[-1]["attachments"]) == 5

            # OpenAI /v1/chat/completions rejects 6 images
            r_six = client.post(
                "/v1/chat/completions",
                json={
                    "model": "hydrogen",
                    "messages": [{
                        "role": "user",
                        "content": [
                            {"type": "text", "text": "Too many"},
                            *[{"type": "image_url", "image_url": {"url": data_uri}} for _ in range(6)],
                        ],
                    }],
                },
            )
            assert r_six.status_code == 400

            # /api/jobs accepts multipart direct upload (2 files)
            r_job_mp = client.post(
                "/api/jobs",
                data={"type": "GENERATE_IMAGE", "prompt": "Queued multipart job"},
                files=[
                    ("files", ("ref1.png", small_png, "image/png")),
                    ("files", ("ref2.png", small_png, "image/png")),
                ],
            )
            assert r_job_mp.status_code == 200
            job = r_job_mp.json()["job"]
            job_payload = job["payload"]
            assert len(job_payload["attachment_asset_ids"]) == 2
            assert client.post(f"/api/jobs/{job['id']}/cancel").status_code == 200

            # /api/jobs rejects 6 inline attachments (400) and >10MB (413)
            r_job_six = client.post(
                "/api/jobs",
                json={"type": "GENERATE_IMAGE", "prompt": "too many", "attachments": [data_uri] * 6},
            )
            assert r_job_six.status_code == 400

            oversized_b64 = base64.b64encode(_make_png(MAX_ATTACHMENT_TOTAL_BYTES + 1)).decode("ascii")
            r_job_big = client.post(
                "/api/jobs",
                json={"type": "GENERATE_IMAGE", "prompt": "too big", "attachments": [{"image_base64": oversized_b64, "mime_type": "image/png"}]},
            )
            assert r_job_big.status_code == 413

            # /api/jobs/batch validates all items before inserting any row into SQLite
            batch_id = "atomic-reject-batch"
            r_batch_bad = client.post(
                "/api/jobs/batch",
                json={
                    "batch_id": batch_id,
                    "items": [
                        {"prompt": "valid item 1", "attachments": [data_uri]},
                        {"prompt": "invalid item 2", "attachments": [data_uri] * 6},
                    ],
                },
            )
            assert r_batch_bad.status_code == 400
            assert client.get(f"/api/jobs/batch-status?batch_id={batch_id}").status_code == 404

            # /api/jobs/batch accepts EDIT_IMAGE item with inline attachment (no source_asset_id needed)
            r_batch_ok = client.post(
                "/api/jobs/batch",
                json={
                    "batch_id": "edit-inline-batch",
                    "items": [
                        {"type": "EDIT_IMAGE", "prompt": "Recolor jacket blue", "attachments": [data_uri]},
                    ],
                },
            )
            assert r_batch_ok.status_code == 200
            assert len(r_batch_ok.json()["jobs"][0]["payload"]["attachment_asset_ids"]) == 1
            assert client.post("/api/jobs/batch-cancel?batch_id=edit-inline-batch").status_code == 200
        finally:
            bridge.clear_extension(ws)


async def test_gemini_service_load_attachments_enforces_limits(tmp_path, monkeypatch):
    _setup_isolated_store(tmp_path, monkeypatch)
    await init_db()
    store = asset_store_mod.get_asset_store()
    svc = GeminiService()

    ids: list[str] = []
    for i in range(6):
        saved = await store.save_bytes(_make_png(128), kind="input_file", mime_type="image/png", filename=f"f{i}.png")
        ids.append(saved["id"])

    # 5 valid files pass
    loaded = await svc._load_attachments(ids[:5])
    assert len(loaded) == 5

    # 6 files fail with 400
    with pytest.raises(HTTPException) as exc_many:
        await svc._load_attachments(ids)
    assert exc_many.value.status_code == 400

    # 2 files > 10 MB fail with 413
    big1 = await store.save_bytes(_make_png(6 * 1024 * 1024), kind="input_file", mime_type="image/png", filename="b1.png")
    big2 = await store.save_bytes(_make_png(5 * 1024 * 1024), kind="input_file", mime_type="image/png", filename="b2.png")
    with pytest.raises(HTTPException) as exc_big:
        await svc._load_attachments([big1["id"], big2["id"]])
    assert exc_big.value.status_code == 413
