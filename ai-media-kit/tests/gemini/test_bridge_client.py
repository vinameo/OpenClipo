"""Unit tests for BridgeClient multi-profile failover and streaming."""
import asyncio
import json

from ai_media_kit.gemini.services.bridge_client import BridgeClient


class FakeWS:
    def __init__(self, handler=None):
        self.sent = []
        self._handler = handler

    async def send(self, raw: str):
        msg = json.loads(raw)
        self.sent.append(msg)
        if self._handler:
            await self._handler(msg, self)


async def test_callback_secret_verification():
    client = BridgeClient()
    assert client.verify_callback_secret(client.callback_secret) is True
    assert client.verify_callback_secret("wrong") is False
    assert client.verify_callback_secret(None) is False


async def test_unary_failover_across_profiles():
    client = BridgeClient()

    async def ws1_handler(msg, ws):
        # Simulate profile 1 missing at token
        asyncio.get_running_loop().call_soon(
            client.resolve_callback,
            {"id": msg["id"], "status": 502, "error": "NO_AT_TOKEN"},
        )

    async def ws2_handler(msg, ws):
        asyncio.get_running_loop().call_soon(
            client.resolve_callback,
            {"id": msg["id"], "status": 200, "data": {"hasAt": True}},
        )

    ws1 = FakeWS(ws1_handler)
    ws2 = FakeWS(ws2_handler)
    client.set_extension(ws1)
    client.set_extension(ws2)
    await client.handle_message({"type": "extension_ready", "profileId": "p1", "hasAtToken": True}, ws1)
    await client.handle_message({"type": "extension_ready", "profileId": "p2", "hasAtToken": True}, ws2)

    res = await client.probe_tab()
    assert res["status"] == 200
    assert res["data"]["hasAt"] is True
    assert len(ws1.sent) == 1
    assert len(ws2.sent) == 1


async def test_streaming_chunks_and_http_callback_completion():
    client = BridgeClient()

    async def ws_handler(msg, ws):
        if msg.get("method") == "stream_generate":
            req_id = msg["id"]
            await client.handle_message(
                {"type": "stream_chunk", "id": req_id, "seq": 1, "chunk": "chunk-1"},
                ws,
            )
            await client.handle_message(
                {"type": "stream_chunk", "id": req_id, "seq": 2, "chunk": "chunk-2"},
                ws,
            )
            client.resolve_callback({"id": req_id, "done": True, "status": 200, "totalChunks": 2})

    ws = FakeWS(ws_handler)
    client.set_extension(ws)
    await client.handle_message({"type": "extension_ready", "profileId": "p1", "hasAtToken": True}, ws)

    items = []
    async for item in client.stream_command({"freq": "[null,\"[]\"]"}, rate_kind="chat"):
        items.append(item)

    assert [i.get("chunk") for i in items if "chunk" in i] == ["chunk-1", "chunk-2"]
    assert items[-1]["done"] is True
    assert items[-1]["status"] == 200
