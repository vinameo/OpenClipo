"""Tests for concurrent image queueing, batch APIs, and WorkerController."""
import asyncio
import base64
import json
from pathlib import Path

from fastapi.testclient import TestClient

from ai_media_kit.gemini.db import crud
from ai_media_kit.gemini.db.schema import init_db
from ai_media_kit.gemini.main import app
from ai_media_kit.gemini.services import asset_store as asset_store_mod
from ai_media_kit.gemini.services.bridge_client import BridgeClient, get_bridge_client
from ai_media_kit.gemini.worker.processor import WorkerController


class MultiFakeWS:
    """Fake extension WebSocket tracking concurrency and handling run_turn + RPCs."""

    def __init__(self, bridge: BridgeClient, delay_s: float = 0.05):
        self.bridge = bridge
        self.delay_s = delay_s
        self.sent: list[dict] = []
        self.in_flight = 0
        self.max_in_flight = 0

    async def send(self, raw: str):
        msg = json.loads(raw)
        self.sent.append(msg)
        method = msg.get("method")
        req_id = msg.get("id")

        if method == "run_turn":
            params = msg.get("params") or {}
            self.in_flight += 1
            self.max_in_flight = max(self.max_in_flight, self.in_flight)
            fake_png = (
                b"\x89PNG\r\n\x1a\n"
                + b"\x00" * 8
                + (1376).to_bytes(4, "big")
                + (768).to_bytes(4, "big")
            )

            async def _finish():
                try:
                    await asyncio.sleep(self.delay_s)
                    self.bridge.resolve_callback({
                        "id": req_id,
                        "done": True,
                        "status": 200,
                        "data": {
                            "conversationId": params.get("conversationId") or f"c_{req_id[:8]}",
                            "text": "ok",
                            "images": [{
                                "src": f"blob:https://gemini.google.com/{req_id}",
                                "mimeType": "image/png",
                                "base64": base64.b64encode(fake_png).decode(),
                            }],
                        },
                    })
                finally:
                    self.in_flight -= 1

            asyncio.get_running_loop().create_task(_finish())

        elif method == "batch_rpc":
            rpcid = (msg.get("params") or {}).get("rpcid")
            if rpcid == "hNvQHb":
                resp_payload = json.dumps([[[["c_1", "r_1"], None, [["p"]], [[["rc_1", ["ok"]]]]]]])
                env = f")]}}'\n\n100\n{json.dumps([['wrb.fr', 'hNvQHb', resp_payload]])}"
            else:
                env = f")]}}'\n\n50\n{json.dumps([['wrb.fr', rpcid, '[]']])}"
            asyncio.get_running_loop().call_soon(
                self.bridge.resolve_callback,
                {"id": req_id, "status": 200, "data": env},
            )


async def test_concurrent_image_streams_distribute_and_serialize(monkeypatch):
    monkeypatch.setattr("ai_media_kit.gemini.services.bridge_client.IMAGE_MIN_INTERVAL_S", 0.01)
    client = BridgeClient()
    ws1 = MultiFakeWS(client, delay_s=0.05)
    ws2 = MultiFakeWS(client, delay_s=0.05)
    client.set_extension(ws1)
    client.set_extension(ws2)
    await client.handle_message({"type": "extension_ready", "profileId": "p1", "hasAtToken": True}, ws1)
    await client.handle_message({"type": "extension_ready", "profileId": "p2", "hasAtToken": True}, ws2)

    async def run_one(idx: int):
        res = []
        async for item in client.stream_command({"prompt": f"img {idx}"}, method="run_turn", rate_kind="image"):
            res.append(item)
        return res[-1]

    results = await asyncio.gather(*(run_one(i) for i in range(4)))
    assert all(r["done"] and r["status"] == 200 for r in results)
    assert len(ws1.sent) == 2
    assert len(ws2.sent) == 2
    assert ws1.max_in_flight == 1
    assert ws2.max_in_flight == 1


def test_batch_enqueue_idempotency_priority_and_cancel(tmp_path, monkeypatch):
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=tmp_path / "assets"))
    with TestClient(app) as client:
        # Clean slate for jobs table
        r1 = client.post("/api/jobs/batch", json={
            "idempotency_key": "idem-batch-1",
            "aspect_ratio": "9:16",
            "prompts": ["first prompt", "second prompt"],
        })
        assert r1.status_code == 200
        b1 = r1.json()
        assert b1["created_count"] == 2
        assert b1["deduplicated_count"] == 0
        batch_id = b1["batch_id"]
        ids1 = [j["id"] for j in b1["jobs"]]

        # Idempotent retry returns the exact same job IDs without creating duplicates
        r2 = client.post("/api/jobs/batch", json={
            "batch_id": batch_id,
            "idempotency_key": "idem-batch-1",
            "aspect_ratio": "9:16",
            "prompts": ["first prompt", "second prompt"],
        })
        assert r2.status_code == 200
        b2 = r2.json()
        assert b2["created_count"] == 0
        assert b2["deduplicated_count"] == 2
        assert [j["id"] for j in b2["jobs"]] == ids1

        # Enqueue a higher priority job (priority=1) and verify it takes queue_position=1
        r_hi = client.post("/api/jobs", json={
            "type": "GENERATE_IMAGE",
            "prompt": "urgent prompt",
            "priority": 1,
            "batch_id": batch_id,
        })
        assert r_hi.status_code == 200
        hi_job = r_hi.json()["job"]
        assert hi_job["queue_position"] == 1

        st = client.get(f"/api/jobs/batch-status?batch_id={batch_id}").json()
        assert st["total"] == 3
        assert st["pending"] == 3
        assert st["done"] is False

        # Cancel one job, then cancel remaining in batch
        c1 = client.post(f"/api/jobs/{hi_job['id']}/cancel").json()
        assert c1["ok"] is True
        assert c1["job"]["status"] == "CANCELLED"

        cb = client.post(f"/api/jobs/batch-cancel?batch_id={batch_id}").json()
        assert cb["ok"] is True
        assert cb["cancelled_count"] == 2

        st2 = client.get(f"/api/jobs/batch-status?batch_id={batch_id}").json()
        assert st2["cancelled"] == 3
        assert st2["done"] is True


async def test_worker_processes_batch_respecting_profile_slots(tmp_path, monkeypatch):
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=tmp_path / "assets"))
    monkeypatch.setattr("ai_media_kit.gemini.services.bridge_client.IMAGE_MIN_INTERVAL_S", 0.01)
    monkeypatch.setattr("ai_media_kit.gemini.worker.processor.QUEUE_POLL_INTERVAL_S", 0.05)

    await init_db()
    bridge = get_bridge_client()
    ws = MultiFakeWS(bridge, delay_s=0.05)
    bridge.set_extension(ws)
    await bridge.handle_message({"type": "extension_ready", "profileId": "worker-p1", "hasAtToken": True}, ws)

    try:
        j1, _ = await crud.create_job(
            job_type="GENERATE_IMAGE",
            payload={"prompt": "scene 1", "thread_mode": "ephemeral"},
            batch_id="batch-w1",
        )
        j2, _ = await crud.create_job(
            job_type="GENERATE_IMAGE",
            payload={"prompt": "scene 2", "thread_mode": "ephemeral"},
            batch_id="batch-w1",
        )

        worker = WorkerController()
        # With 1 profile connected (IMAGE_MAX_CONCURRENT=1), dispatch_once claims strictly 1 job
        claimed = await worker.dispatch_once()
        assert claimed == 1
        row1 = await crud.get_job(j1["id"])
        row2 = await crud.get_job(j2["id"])
        assert row1["status"] == "PROCESSING"
        assert row2["status"] == "PENDING"

        await worker.drain(timeout=5.0)
        # Run worker loop briefly to finish j2
        wt = asyncio.create_task(worker.start())
        for _ in range(40):
            r2 = await crud.get_job(j2["id"])
            if r2["status"] == "COMPLETED":
                break
            await asyncio.sleep(0.05)
        worker.request_shutdown()
        await worker.drain(timeout=5.0)
        wt.cancel()
        try:
            await wt
        except asyncio.CancelledError:
            pass

        for jid in (j1["id"], j2["id"]):
            done_row = await crud.get_job(jid)
            assert done_row["status"] == "COMPLETED"
            res = json.loads(done_row["result_json"])
            assert res["remote_deleted"] is True
            assert len(res["assets"]) == 1
            assert Path(res["assets"][0]["local_path"]).exists()
    finally:
        bridge.clear_extension(ws)


async def test_worker_stale_reset_and_quota_fail_fast(monkeypatch):
    await init_db()
    stale, _ = await crud.create_job(
        job_type="GENERATE_IMAGE",
        payload={"prompt": "stale test"},
        batch_id="batch-stale",
    )
    await crud.claim_job_if_pending(stale["id"])
    assert (await crud.get_job(stale["id"]))["status"] == "PROCESSING"

    worker = WorkerController()
    reset_n = await worker._cleanup_stale_processing()
    assert reset_n >= 1
    assert (await crud.get_job(stale["id"]))["status"] == "PENDING"

    # Simulate ALL_PROFILES_QUOTA_EXHAUSTED -> job must fail immediately without retries
    bridge = get_bridge_client()

    class QuotaWS:
        async def send(self, raw: str):
            msg = json.loads(raw)
            if msg.get("method") == "run_turn":
                asyncio.get_running_loop().call_soon(
                    bridge.resolve_callback,
                    {"id": msg["id"], "done": True, "status": 502, "error": "QUOTA_REACHED: limit hit"},
                )

    qws = QuotaWS()
    bridge.set_extension(qws)
    await bridge.handle_message({"type": "extension_ready", "profileId": "qp1", "hasAtToken": True}, qws)
    try:
        qjob, _ = await crud.create_job(
            job_type="GENERATE_IMAGE",
            payload={"prompt": "quota test"},
            batch_id="batch-quota",
        )
        # Cancel stale job so dispatch_once picks qjob cleanly
        await crud.cancel_job(stale["id"])
        assert await worker.dispatch_once() == 1
        await worker.drain(timeout=5.0)
        qrow = await crud.get_job(qjob["id"])
        assert qrow["status"] == "FAILED"
        assert qrow["retry_count"] == 0
    finally:
        bridge.clear_extension(qws)


async def test_worker_transient_retry_and_two_profile_dispatch(tmp_path, monkeypatch):
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=tmp_path / "assets"))
    monkeypatch.setattr("ai_media_kit.gemini.services.bridge_client.IMAGE_MIN_INTERVAL_S", 0.01)
    await init_db()

    bridge = get_bridge_client()

    class DisconnectWS:
        async def send(self, raw: str):
            msg = json.loads(raw)
            if msg.get("method") == "run_turn":
                asyncio.get_running_loop().call_soon(
                    bridge.resolve_callback,
                    {"id": msg["id"], "done": True, "status": 502, "error": "MODEL_RESPONSE_TIMEOUT"},
                )

    dws = DisconnectWS()
    bridge.set_extension(dws)
    await bridge.handle_message({"type": "extension_ready", "profileId": "retry-p1", "hasAtToken": True}, dws)
    worker = WorkerController()
    try:
        rjob, _ = await crud.create_job(
            job_type="GENERATE_IMAGE",
            payload={"prompt": "transient fail"},
            batch_id="batch-retry",
            priority=0,
        )
        assert await worker.dispatch_once() == 1
        await worker.drain(timeout=5.0)
        rrow = await crud.get_job(rjob["id"])
        assert rrow["status"] == "PENDING"
        assert rrow["retry_count"] == 1
        assert rrow["next_retry_at"] is not None
        await crud.cancel_job(rjob["id"])
    finally:
        bridge.clear_extension(dws)

    # Now connect 2 healthy profiles and verify dispatch_once claims 2 jobs in parallel
    ws1 = MultiFakeWS(bridge, delay_s=0.05)
    ws2 = MultiFakeWS(bridge, delay_s=0.05)
    bridge.set_extension(ws1)
    bridge.set_extension(ws2)
    await bridge.handle_message({"type": "extension_ready", "profileId": "par-p1", "hasAtToken": True}, ws1)
    await bridge.handle_message({"type": "extension_ready", "profileId": "par-p2", "hasAtToken": True}, ws2)
    try:
        j1, _ = await crud.create_job(job_type="GENERATE_IMAGE", payload={"prompt": "p1"}, batch_id="batch-par")
        j2, _ = await crud.create_job(job_type="GENERATE_IMAGE", payload={"prompt": "p2"}, batch_id="batch-par")
        j3, _ = await crud.create_job(job_type="GENERATE_IMAGE", payload={"prompt": "p3"}, batch_id="batch-par")

        claimed = await worker.dispatch_once()
        assert claimed == 2
        assert (await crud.get_job(j1["id"]))["status"] == "PROCESSING"
        assert (await crud.get_job(j2["id"]))["status"] == "PROCESSING"
        assert (await crud.get_job(j3["id"]))["status"] == "PENDING"

        await worker.drain(timeout=5.0)
        assert await worker.dispatch_once() == 1
        await worker.drain(timeout=5.0)
        for jid in (j1["id"], j2["id"], j3["id"]):
            assert (await crud.get_job(jid))["status"] == "COMPLETED"
    finally:
        bridge.clear_extension(ws1)
        bridge.clear_extension(ws2)


async def test_init_db_migrates_legacy_job_table(tmp_path, monkeypatch):
    import aiosqlite
    from ai_media_kit.gemini.db import schema as schema_mod

    legacy_db = tmp_path / "legacy.db"
    async with aiosqlite.connect(str(legacy_db)) as conn:
        await conn.execute(
            """
            CREATE TABLE job (
                id TEXT PRIMARY KEY,
                batch_id TEXT,
                thread_id TEXT,
                profile_id TEXT,
                type TEXT NOT NULL,
                model TEXT DEFAULT 'hydrogen',
                thinking_level TEXT DEFAULT 'medium',
                aspect_ratio TEXT DEFAULT '16:9',
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING',
                result_json TEXT,
                error_message TEXT,
                retry_count INTEGER NOT NULL DEFAULT 0,
                next_retry_at TEXT,
                priority INTEGER NOT NULL DEFAULT 10,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            )
            """
        )
        await conn.commit()

    monkeypatch.setattr(schema_mod, "DB_PATH", legacy_db)
    monkeypatch.setattr(schema_mod, "_db_connection", None)
    await schema_mod.init_db()
    db = await schema_mod.get_db()
    cur = await db.execute("PRAGMA table_info(job)")
    cols = {r["name"] for r in await cur.fetchall()}
    assert "idempotency_key" in cols
    await schema_mod.close_db()
