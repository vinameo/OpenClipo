"""Unit and integration tests for 2K image verification and normal-image fallback."""
import asyncio
import base64
import io
import json
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from ai_media_kit.gemini.main import app
from ai_media_kit.gemini.services import asset_store as asset_store_mod
from ai_media_kit.gemini.services.bridge_client import get_bridge_client
from ai_media_kit.gemini.services.image_verify import compare_images


def _make_scene_png(
    size: tuple[int, int],
    *,
    variant: str = "cabin",
    fmt: str = "PNG",
    mode: str = "RGB",
) -> bytes:
    """Render deterministic synthetic scenes at arbitrary resolutions for comparison tests."""
    w, h = size
    img = Image.new("RGBA" if mode == "RGBA" else "RGB", (w, h), (245, 240, 230))
    draw = ImageDraw.Draw(img)
    if variant == "cabin":
        # Warm sunset sky gradient band, blue lake, brown cabin, green trees
        draw.rectangle([0, 0, w, int(h * 0.55)], fill=(250, 195, 130))
        draw.rectangle([0, int(h * 0.55), w, h], fill=(65, 115, 165))
        draw.polygon([(int(w * 0.45), int(h * 0.55)), (int(w * 0.72), int(h * 0.14)), (int(w * 0.98), int(h * 0.55))], fill=(210, 225, 245))
        draw.rectangle([int(w * 0.18), int(h * 0.42), int(w * 0.38), int(h * 0.64)], fill=(120, 75, 45))
        draw.polygon([(int(w * 0.16), int(h * 0.42)), (int(w * 0.28), int(h * 0.28)), (int(w * 0.40), int(h * 0.42))], fill=(235, 240, 250))
        draw.rectangle([int(w * 0.24), int(h * 0.48), int(w * 0.31), int(h * 0.56)], fill=(255, 220, 90))
    elif variant == "cabin_swapped_colors":
        # Identical geometry as cabin, inverted/swapped color palette
        draw.rectangle([0, 0, w, int(h * 0.55)], fill=(30, 50, 180))
        draw.rectangle([0, int(h * 0.55), w, h], fill=(220, 90, 40))
        draw.polygon([(int(w * 0.45), int(h * 0.55)), (int(w * 0.72), int(h * 0.14)), (int(w * 0.98), int(h * 0.55))], fill=(40, 20, 60))
        draw.rectangle([int(w * 0.18), int(h * 0.42), int(w * 0.38), int(h * 0.64)], fill=(20, 200, 180))
    else:
        # Completely different night city scene
        draw.rectangle([0, 0, w, h], fill=(15, 18, 35))
        for i in range(6):
            bx = int(w * (0.08 + i * 0.15))
            bh = int(h * (0.3 + (i % 3) * 0.15))
            draw.rectangle([bx, h - bh, bx + int(w * 0.1), h], fill=(40, 45, 70))
            draw.rectangle([bx + int(w * 0.02), h - bh + int(h * 0.05), bx + int(w * 0.05), h - bh + int(h * 0.1)], fill=(255, 240, 120))
        draw.ellipse([int(w * 0.78), int(h * 0.1), int(w * 0.88), int(h * 0.26)], fill=(240, 240, 210))

    buf = io.BytesIO()
    if fmt.upper() == "JPEG":
        img.convert("RGB").save(buf, format="JPEG", quality=82)
    else:
        img.save(buf, format="PNG")
    return buf.getvalue()


def test_compare_images_matches_same_scene_and_rejects_mismatches():
    img_1k = _make_scene_png((1376, 768), variant="cabin")
    img_2k = _make_scene_png((2752, 1536), variant="cabin")
    img_1k_jpg = _make_scene_png((1376, 768), variant="cabin", fmt="JPEG")
    img_1k_rgba = _make_scene_png((1376, 768), variant="cabin", mode="RGBA")

    ok_res = compare_images(img_1k, img_2k)
    assert ok_res.matched is True
    assert ok_res.reason == "matched"
    assert ok_res.dhash_distance is not None and ok_res.dhash_distance <= 4
    assert ok_res.mae is not None and ok_res.mae < 0.03
    assert ok_res.ncc is not None and ok_res.ncc > 0.98

    assert compare_images(img_1k_jpg, img_2k).matched is True
    assert compare_images(img_1k_rgba, img_2k).matched is True

    # Wrong scene at exact 2K dimensions
    wrong_2k = _make_scene_png((2752, 1536), variant="city")
    bad_scene = compare_images(img_1k, wrong_2k)
    assert bad_scene.matched is False
    assert bad_scene.reason == "perceptual_mismatch"

    # Same geometry with swapped palette
    swapped_2k = _make_scene_png((2752, 1536), variant="cabin_swapped_colors")
    bad_colors = compare_images(img_1k, swapped_2k)
    assert bad_colors.matched is False
    assert bad_colors.reason == "perceptual_mismatch"

    # Aspect ratio mismatch (16:9 vs 9:16)
    portrait_2k = _make_scene_png((1536, 2752), variant="cabin")
    bad_ratio = compare_images(img_1k, portrait_2k)
    assert bad_ratio.matched is False
    assert bad_ratio.reason == "aspect_ratio_mismatch"

    # Corrupt candidate bytes when reference is valid
    bad_bytes = compare_images(img_1k, b"not-an-image")
    assert bad_bytes.matched is False
    assert bad_bytes.reason == "candidate_unreadable"

    # Solid flat colors: matching passes, mismatched fails
    buf_a, buf_b, buf_c = io.BytesIO(), io.BytesIO(), io.BytesIO()
    Image.new("RGB", (64, 64), (10, 20, 30)).save(buf_a, format="PNG")
    Image.new("RGB", (128, 128), (10, 20, 30)).save(buf_b, format="PNG")
    Image.new("RGB", (128, 128), (200, 10, 10)).save(buf_c, format="PNG")
    assert compare_images(buf_a.getvalue(), buf_b.getvalue()).matched is True
    assert compare_images(buf_a.getvalue(), buf_c.getvalue()).matched is False


class VerifyFakeBridgeWS:
    """Fake bridge returning real PNG payloads to test 2K verification & 1K fallback."""

    def __init__(self, *, normal_bytes: bytes, upscaled_bytes: bytes):
        self.normal_bytes = normal_bytes
        self.upscaled_bytes = upscaled_bytes

    async def send(self, raw: str):
        msg = json.loads(raw)
        method = msg.get("method")
        req_id = msg.get("id")
        bridge = get_bridge_client()

        if method == "run_turn":
            async def _drive():
                bridge.resolve_callback({
                    "id": req_id,
                    "done": True,
                    "status": 200,
                    "data": {
                        "conversationId": "c_verify1",
                        "text": "Done",
                        "images": [{
                            "src": "blob:https://gemini.google.com/1k",
                            "mimeType": "image/png",
                            "base64": base64.b64encode(self.normal_bytes).decode(),
                        }],
                    },
                })

            asyncio.get_running_loop().create_task(_drive())
        elif method == "batch_rpc":
            rpcid = (msg.get("params") or {}).get("rpcid")
            if rpcid == "hNvQHb":
                meta = [None] * 25
                meta[0] = 23
                meta[18] = "imagen_default.complaintflow"
                meta[22] = [None, 3, "sig.pb", None, None, "$sig"]
                meta[24] = ["16:9", [], "Cabin scene"]
                entry = [
                    [[None, 1, "watermarked_img_1.png", "https://lh3.googleusercontent.com/gg/WM_VERIFY", None, "$wm1"]],
                    ["http://googleusercontent.com/image_generation_content/42"],
                    None,
                    meta,
                    None,
                    None,
                    None,
                    None,
                    "im_verify1",
                ]
                cand = [None] * 13
                cand[0] = "rc_verify1"
                cand[1] = ["Done"]
                cand[12] = [None] * 8
                cand[12][7] = [[entry]]
                resp_payload = json.dumps([[[["c_verify1", "r_verify1"], None, [["draw cabin"]], [[cand]]]]])
                env = f")]}}'\n\n100\n{json.dumps([['wrb.fr', 'hNvQHb', resp_payload]])}"
                asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
            elif rpcid == "c8o8Fe":
                env = f")]}}'\n\n100\n{json.dumps([['wrb.fr', 'c8o8Fe', json.dumps(['https://lh3.googleusercontent.com/gg/UP_VERIFY'])]])}"
                asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
            elif rpcid == "GzXR5e":
                env = f")]}}'\n\n50\n{json.dumps([['wrb.fr', 'GzXR5e', '[]']])}"
                asyncio.get_running_loop().call_soon(bridge.resolve_callback, {"id": req_id, "status": 200, "data": env})
        elif method == "fetch_media":
            url = (msg.get("params") or {}).get("url") or ""
            payload_bytes = self.normal_bytes if "WM_VERIFY" in url else self.upscaled_bytes
            asyncio.get_running_loop().call_soon(
                bridge.resolve_callback,
                {
                    "id": req_id,
                    "status": 200,
                    "data": {
                        "status": 200,
                        "mimeType": "image/png",
                        "base64": base64.b64encode(payload_bytes).decode(),
                    },
                },
            )


def test_generate_and_upscale_discard_mismatched_2k_and_use_normal(tmp_path, monkeypatch):
    assets_dir = tmp_path / "assets"
    monkeypatch.setattr(asset_store_mod, "_asset_store", asset_store_mod.AssetStore(assets_dir=assets_dir))

    normal_1k = _make_scene_png((1376, 768), variant="cabin")
    matching_2k = _make_scene_png((2752, 1536), variant="cabin")
    wrong_2k = _make_scene_png((2752, 1536), variant="city")

    with TestClient(app) as client:
        bridge = get_bridge_client()

        # 1. Matching 2K image passes verification and saves 2752x1536
        ws_ok = VerifyFakeBridgeWS(normal_bytes=normal_1k, upscaled_bytes=matching_2k)
        bridge.set_extension(ws_ok)
        try:
            r_ok = client.post("/api/image/generate", json={"prompt": "draw cabin", "image_quality": "2k"})
            assert r_ok.status_code == 200
            ok_body = r_ok.json()
            assert ok_body["image_quality"] == "2k"
            assert ok_body["quality_fallback_reason"] is None
            assert ok_body["assets"][0]["width"] == 2752
            assert ok_body["assets"][0]["height"] == 1536
            assert ok_body["assets"][0]["verification"]["matched"] is True
        finally:
            bridge.clear_extension(ws_ok)

        # Clean assets dir before mismatch tests
        for f in assets_dir.iterdir():
            f.unlink()

        # 2. Mismatched 2K in generate() is discarded (not saved on disk) and falls back to 1K normal image
        ws_bad = VerifyFakeBridgeWS(normal_bytes=normal_1k, upscaled_bytes=wrong_2k)
        bridge.set_extension(ws_bad)
        try:
            r_bad = client.post("/api/image/generate", json={"prompt": "draw cabin", "image_quality": "2k"})
            assert r_bad.status_code == 200
            bad_body = r_bad.json()
            assert bad_body["image_quality"] == "1k"
            assert bad_body["requested_image_quality"] == "2k"
            assert bad_body["quality_fallback_reason"] == "2k_mismatch:perceptual_mismatch"
            assert len(bad_body["assets"]) == 1
            assert bad_body["assets"][0]["width"] == 1376
            assert bad_body["assets"][0]["height"] == 768
            assert bad_body["assets"][0]["fallback_reason"] == "2k_mismatch:perceptual_mismatch"
            # Verify only the 1K file exists on disk (no mismatched 2K file saved)
            disk_files = list(assets_dir.iterdir())
            assert len(disk_files) == 1
            assert disk_files[0].read_bytes() == normal_1k

            # 3. Persistent 1K followed by mismatched upscale() keeps existing 1K and never saves wrong 2K
            r_pers = client.post(
                "/api/image/generate",
                json={"prompt": "draw cabin", "thread_mode": "persistent", "image_quality": "1k"},
            )
            assert r_pers.status_code == 200
            pers_body = r_pers.json()
            pers_asset_id = pers_body["assets"][0]["id"]
            assert len(list(assets_dir.iterdir())) == 2

            r_up = client.post("/api/image/upscale", json={"thread_id": pers_body["thread_id"]})
            assert r_up.status_code == 200
            up_body = r_up.json()
            assert up_body["id"] == pers_asset_id
            assert up_body["fallback_to_normal"] is True
            assert up_body["image_quality"] == "1k"
            assert up_body["requested_image_quality"] == "2k"
            assert up_body["fallback_reason"] == "2k_mismatch:perceptual_mismatch"
            assert up_body["width"] == 1376
            assert up_body["height"] == 768
            # Still only 2 files on disk (none added for mismatched 2K)
            assert len(list(assets_dir.iterdir())) == 2

            # 4. Upscale by conversation_id only compares against watermarked_url and saves normal 1K on mismatch
            r_conv = client.post("/api/image/upscale", json={"conversation_id": "c_verify1"})
            assert r_conv.status_code == 200
            conv_body = r_conv.json()
            assert conv_body["fallback_to_normal"] is True
            assert conv_body["image_quality"] == "1k"
            assert conv_body["width"] == 1376
            assert conv_body["height"] == 768
            assert Path(conv_body["local_path"]).read_bytes() == normal_1k
        finally:
            bridge.clear_extension(ws_bad)
