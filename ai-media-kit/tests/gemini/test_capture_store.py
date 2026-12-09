"""Unit tests for CaptureStore and payload decoding."""
import json
import urllib.parse

from ai_media_kit.gemini.services.capture_store import CaptureStore, decode_capture_record


def test_decode_stream_generate_redacts_secrets():
    inner = [["hello", 0, None, None], None, ["", "", ""]]
    f_req = json.dumps([None, json.dumps(inner)])
    body = urllib.parse.urlencode({"f.req": f_req, "at": "SECRET_AT_TOKEN"})

    decoded = decode_capture_record({
        "url": "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=boq_1&f.sid=123",
        "method": "POST",
        "statusCode": 200,
        "headers": {
            "Cookie": "SID=secret",
            "Authorization": "Bearer secret",
            "x-goog-ext-525001261-jspb": '[1,null,null,null,"model_x"]',
        },
        "body": body,
    })

    assert decoded["kind"] == "stream_generate"
    assert decoded["form"]["at"] == "[REDACTED]"
    assert "Cookie" not in decoded["headers"]
    assert "Authorization" not in decoded["headers"]
    assert decoded["headers"]["x-goog-ext-525001261-jspb"] == '[1,null,null,null,"model_x"]'
    assert decoded["decoded_f_req"]["inner"] == inner


def test_decode_batchexecute_and_persist(tmp_path):
    inner = ["c_12345"]
    f_req = json.dumps([[["GzXR5e", json.dumps(inner), None, "generic"]]])
    body = urllib.parse.urlencode({"f.req": f_req, "at": "AT_VAL"})

    store = CaptureStore(capture_dir=tmp_path)
    entry = store.record({
        "url": "https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=GzXR5e",
        "method": "POST",
        "statusCode": 200,
        "headers": {},
        "body": body,
    })

    assert entry["kind"] == "batchexecute"
    assert entry["decoded_f_req"]["rpc_calls"] == [{"rpcid": "GzXR5e", "inner": inner}]
    saved = tmp_path / entry["file"]
    assert saved.exists()
    assert len(store.list_recent()) == 1
