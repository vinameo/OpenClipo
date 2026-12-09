"""Unit tests for AssetStore and DB CRUD."""
import base64

from ai_media_kit.gemini.db import crud
from ai_media_kit.gemini.db.schema import close_db, init_db
from ai_media_kit.gemini.services.asset_store import AssetStore


async def test_asset_store_and_thread_crud(tmp_path):
    await init_db()
    try:
        await crud.upsert_profile("prof-1", label="main", account_index=0)
        thread = await crud.create_thread(
            profile_id="prof-1",
            mode="persistent",
            model="hydrogen",
            thinking_level="medium",
            aspect_ratio="16:9",
        )
        assert thread["mode"] == "persistent"

        msg = await crud.add_message(thread_id=thread["id"], role="assistant", content="hello")
        assert msg["content"] == "hello"

        fake_png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8 + (1376).to_bytes(4, "big") + (768).to_bytes(4, "big")
        store = AssetStore(assets_dir=tmp_path / "assets")
        saved = await store.save_base64(
            base64.b64encode(fake_png).decode(),
            mime_type="image/png",
            thread_id=thread["id"],
            message_id=msg["id"],
        )
        assert saved["width"] == 1376
        assert saved["height"] == 768
        assert saved["local_url"].startswith("/api/assets/")
        assert saved["delete_url"] == saved["local_url"]
        saved_file = next((tmp_path / "assets").iterdir())
        assert saved_file.exists()

        deleted = await store.delete_asset(saved["id"])
        assert deleted == {"ok": True, "id": saved["id"], "file_deleted": True, "db_deleted": True}
        assert not saved_file.exists()
        assert await store.delete_asset(saved["id"]) is None
    finally:
        await close_db()
