"""BridgeClient — WebSocket & HTTP-callback bridge to Chrome MV3 extensions.

Supports:
- Multi-profile extension pool with sticky-profile or automatic failover routing
- Unary RPCs (batch_rpc, probe_tab, fetch_media) via WS command + HTTP callback
- Streaming RPCs (stream_generate) delivering incremental chunks via WS
- Per-profile concurrency & interval guards (separate limits for chat vs image)
- Global unusual-activity & per-(profile, model) cooldowns
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
import json
import logging
import re
import secrets
import time
import uuid
from typing import Any, AsyncIterator, Optional

from ai_media_kit.gemini.config import (
    CHAT_MAX_CONCURRENT,
    CHAT_MIN_INTERVAL_S,
    GEMINI_CAPTURE_MODE,
    IMAGE_MAX_CONCURRENT,
    IMAGE_MIN_INTERVAL_S,
    QUOTA_COOLDOWN_S,
    UNUSUAL_ACTIVITY_COOLDOWN_S,
)
from ai_media_kit.gemini.services.event_bus import event_bus

logger = logging.getLogger(__name__)

_FAILOVER_MARKERS = (
    "no_gemini_tab",
    "no_at_token",
    "tab_discarded",
    "no current window",
    "no tab with id",
    "receiving end does not exist",
    "extension not connected",
    "extension disconnected",
    "quota_reached",
    "rate_limit",
    "composer_input_not_found",
    "send_button_not_ready",
    "new_chat_button_not_found",
    "new_chat_navigation_timeout",
    "model_response_timeout",
    "image_quota_reached",
    "đã đạt đến hạn mức",
    "hạn mức sẽ được đặt lại",
    "limit will reset",
    "limit resets at",
)

_RESET_TIME_RE = re.compile(
    r"(?:đặt lại(?:\s+vào)?(?:\s+lúc)?|resets?(?:\s+at)?)\s*(\d{1,2})\s*[:h]\s*(\d{2})(?:\s*(am|pm|sa|ch|sáng|trưa|chiều|tối))?",
    re.IGNORECASE,
)


def _parse_quota_reset_until(blob: str) -> float:
    """Parse clock reset time like 'Đặt lại vào 12:06' into a Unix timestamp, or fallback to QUOTA_COOLDOWN_S."""
    now_dt = datetime.now()
    m = _RESET_TIME_RE.search(blob or "")
    if m:
        hour = int(m.group(1))
        minute = int(m.group(2))
        ampm = (m.group(3) or "").lower()
        if ampm in ("pm", "ch", "chiều", "tối") and hour < 12:
            hour += 12
        elif ampm in ("am", "sa", "sáng") and hour == 12:
            hour = 0
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            target = now_dt.replace(hour=hour, minute=minute, second=0, microsecond=0)
            if target <= now_dt:
                target += timedelta(days=1)
            delta_s = (target - now_dt).total_seconds() + 60.0
            delta_s = max(60.0, min(delta_s, 24.0 * 3600.0))
            return time.time() + delta_s
    return time.time() + QUOTA_COOLDOWN_S


def _is_image_quota_message(blob: str, rate_kind: str | None) -> bool:
    low = (blob or "").lower()
    if "image_quota_reached" in low or "hạn mức tạo hình ảnh" in low or "image generation limit" in low:
        return True
    if rate_kind == "image" and any(
        k in low for k in ("đã đạt đến hạn mức", "hạn mức sẽ được đặt lại", "xem mức sử dụng", "limit will reset", "limit resets at")
    ):
        return True
    return False


class _ProfileRateGuard:
    """Enforces max concurrency and min submit interval for one operation kind."""

    def __init__(self, max_concurrent: int, min_interval_s: float) -> None:
        self._max_concurrent = max_concurrent
        self._sem = asyncio.Semaphore(max_concurrent)
        self._min_interval_s = min_interval_s
        self._gate = asyncio.Lock()
        self._last_submit_at = 0.0
        self._reserved = 0
        self._active = 0

    @property
    def max_concurrent(self) -> int:
        return self._max_concurrent

    @property
    def pending_load(self) -> int:
        return max(self._reserved, self._active)

    @property
    def active_count(self) -> int:
        return self._active

    def reserve(self) -> None:
        self._reserved += 1

    def unreserve(self) -> None:
        self._reserved = max(0, self._reserved - 1)

    async def acquire(self) -> None:
        await self._sem.acquire()
        try:
            async with self._gate:
                now = time.monotonic()
                wait = self._min_interval_s - (now - self._last_submit_at)
                if wait > 0:
                    await asyncio.sleep(wait)
                self._last_submit_at = time.monotonic()
        except BaseException:
            self._sem.release()
            raise
        self._active += 1

    def release(self) -> None:
        self._active = max(0, self._active - 1)
        self._sem.release()


class BridgeClient:
    """Manages Chrome extension connections and routes RPC/stream requests."""

    def __init__(self) -> None:
        self.callback_secret: str = secrets.token_urlsafe(32)
        self._extensions: dict[object, dict[str, Any]] = {}
        self._pending: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._pending_ws: dict[str, object] = {}
        self._streams: dict[str, asyncio.Queue[dict[str, Any] | None]] = {}
        self._stream_ws: dict[str, object] = {}
        self._chat_guards: dict[str, _ProfileRateGuard] = {}
        self._image_guards: dict[str, _ProfileRateGuard] = {}
        self._capture_mode: bool = GEMINI_CAPTURE_MODE
        self._capture_mode_explicit: bool = GEMINI_CAPTURE_MODE
        self._ws_connect_count = 0
        self._ws_disconnect_count = 0
        self._global_unusual_until = 0.0

    @property
    def connected(self) -> bool:
        return bool(self._extensions)

    @property
    def capture_mode(self) -> bool:
        return self._capture_mode

    @property
    def capture_mode_explicit(self) -> bool:
        return self._capture_mode_explicit

    def verify_callback_secret(self, secret: str | None) -> bool:
        if not secret:
            return False
        return secrets.compare_digest(secret, self.callback_secret)

    def _guard_for(self, profile_id: str, kind: str) -> _ProfileRateGuard:
        if kind == "image":
            guard = self._image_guards.get(profile_id)
            if guard is None:
                guard = _ProfileRateGuard(IMAGE_MAX_CONCURRENT, IMAGE_MIN_INTERVAL_S)
                self._image_guards[profile_id] = guard
            return guard
        guard = self._chat_guards.get(profile_id)
        if guard is None:
            guard = _ProfileRateGuard(CHAT_MAX_CONCURRENT, CHAT_MIN_INTERVAL_S)
            self._chat_guards[profile_id] = guard
        return guard

    def set_extension(self, ws: object) -> None:
        now = time.time()
        self._extensions[ws] = {
            "profile_id": f"ws-{id(ws)}",
            "label": "default",
            "user_hint": None,
            "connected_at": now,
            "last_seen_at": now,
            "extension_version": None,
            "capture_mode": self._capture_mode,
            "tabs": [],
            "has_at_token": None,
            "unavailable_until": 0.0,
            "quota_unavailable_until": 0.0,
            "image_quota_until": 0.0,
            "image_quota_reason": None,
            "model_cooldowns": {},
            "request_count": 0,
        }
        self._ws_connect_count += 1
        logger.info("Extension connected #%d (%d active)", self._ws_connect_count, len(self._extensions))

    def clear_extension(self, ws: object) -> None:
        session = self._extensions.pop(ws, None)
        if session is None:
            return
        self._ws_disconnect_count += 1

        # Fail unary futures owned by this socket
        for req_id, owner in list(self._pending_ws.items()):
            if owner is ws:
                fut = self._pending.get(req_id)
                if fut is not None and not fut.done():
                    fut.set_exception(ConnectionError("Extension disconnected"))
                self._pending_ws.pop(req_id, None)

        # Terminate active streams owned by this socket
        for req_id, owner in list(self._stream_ws.items()):
            if owner is ws:
                q = self._streams.get(req_id)
                if q is not None:
                    q.put_nowait({"error": "Extension disconnected"})
                    q.put_nowait(None)
                self._stream_ws.pop(req_id, None)

        logger.warning(
            "Extension disconnected (profile=%s); %d remain",
            session.get("profile_id"),
            len(self._extensions),
        )

    def list_profiles(self) -> list[dict[str, Any]]:
        now = time.time()
        out = []
        for s in self._extensions.values():
            cooldowns = {
                m: round(max(0.0, until - now), 1)
                for m, until in s.get("model_cooldowns", {}).items()
                if until > now
            }
            img_rem = round(max(0.0, s.get("image_quota_until", 0.0) - now), 1)
            has_at_ok = s.get("has_at_token") is not False
            out.append({
                "profile_id": s.get("profile_id"),
                "label": s.get("label"),
                "user_hint": s.get("user_hint"),
                "extension_version": s.get("extension_version"),
                "capture_mode": s.get("capture_mode"),
                "has_at_token": s.get("has_at_token"),
                "tabs": s.get("tabs", []),
                "unavailable_remaining_s": round(
                    max(0.0, max(s.get("unavailable_until", 0.0), s.get("quota_unavailable_until", 0.0)) - now),
                    1,
                ),
                "image_quota_remaining_s": img_rem,
                "image_quota_reason": s.get("image_quota_reason") if img_rem > 0 else None,
                "image_available": self._is_profile_healthy(s, None, now, rate_kind="image") and has_at_ok,
                "chat_available": self._is_profile_healthy(s, None, now, rate_kind="chat") and has_at_ok,
                "model_cooldowns": cooldowns,
                "request_count": s.get("request_count", 0),
                "connected_at": s.get("connected_at"),
                "last_seen_at": s.get("last_seen_at"),
            })
        return out

    @property
    def stats(self) -> dict[str, Any]:
        return {
            "connected": self.connected,
            "active_profiles": len(self._extensions),
            "capture_mode": self._capture_mode,
            "global_cooldown_remaining_s": round(
                max(0.0, self._global_unusual_until - time.monotonic()), 1
            ),
            "connects": self._ws_connect_count,
            "disconnects": self._ws_disconnect_count,
        }

    async def set_capture_mode(self, enabled: bool) -> dict[str, Any]:
        self._capture_mode = bool(enabled)
        self._capture_mode_explicit = True
        msg = json.dumps({"type": "set_capture_mode", "enabled": self._capture_mode})
        pushed = 0
        for ws, session in list(self._extensions.items()):
            session["capture_mode"] = self._capture_mode
            try:
                await ws.send(msg)
                pushed += 1
            except Exception as e:
                logger.warning("Failed to push capture_mode to %s: %s", session.get("profile_id"), e)
        await event_bus.emit("capture_mode_changed", {"enabled": self._capture_mode})
        return {"capture_mode": self._capture_mode, "notified_extensions": pushed}

    def _apply_tab_quota_state(self, session: dict[str, Any], data: dict[str, Any]) -> None:
        if data.get("imageQuotaExhausted") is True:
            reason = str(data.get("imageQuotaReason") or "Image generation quota exhausted").strip()[:240]
            until = _parse_quota_reset_until(reason)
            prev_until = session.get("image_quota_until", 0.0)
            session["image_quota_until"] = max(prev_until, until)
            session["image_quota_reason"] = reason
            if until > prev_until + 5.0 or prev_until <= time.time():
                logger.warning(
                    "Profile %s (%s) marked image-quota exhausted for %.0fs: %s",
                    session.get("profile_id"),
                    session.get("user_hint"),
                    max(0.0, session["image_quota_until"] - time.time()),
                    reason,
                )
        elif data.get("imageQuotaExhausted") is False and data.get("composerReady"):
            if session.get("image_quota_until", 0.0) > 0:
                session["image_quota_until"] = 0.0
                session["image_quota_reason"] = None

    async def handle_message(self, data: dict[str, Any], websocket: object) -> None:
        session = self._extensions.get(websocket)
        if session is not None:
            session["last_seen_at"] = time.time()

        msg_type = data.get("type")
        if msg_type == "ping":
            await websocket.send(json.dumps({"type": "pong"}))
            return

        if msg_type == "pong":
            return

        if msg_type == "extension_ready":
            if session is not None:
                if data.get("profileId"):
                    new_pid = str(data["profileId"])
                    session["profile_id"] = new_pid
                    # Deduplicate any stale zombie socket sharing the same profileId
                    for old_ws, old_sess in list(self._extensions.items()):
                        if old_ws is not websocket and old_sess.get("profile_id") == new_pid:
                            self.clear_extension(old_ws)
                if data.get("label"):
                    session["label"] = str(data["label"])
                if data.get("userHint"):
                    session["user_hint"] = str(data["userHint"])
                session["extension_version"] = data.get("extensionVersion")
                if "hasAtToken" in data:
                    session["has_at_token"] = data.get("hasAtToken")
                if isinstance(data.get("tabs"), list):
                    session["tabs"] = data["tabs"]
                self._apply_tab_quota_state(session, data)
                # Sync server-side capture_mode down on connect only if explicitly set
                if self._capture_mode_explicit and self._capture_mode != bool(data.get("captureMode")):
                    await websocket.send(json.dumps({"type": "set_capture_mode", "enabled": self._capture_mode}))
                    session["capture_mode"] = self._capture_mode
                else:
                    session["capture_mode"] = bool(data.get("captureMode", False))
            await event_bus.emit("profiles_updated", {"profiles": self.list_profiles()})
            logger.info(
                "Extension ready profile=%s user=%s version=%s tabs=%d",
                session.get("profile_id") if session else "?",
                session.get("user_hint") if session else None,
                data.get("extensionVersion"),
                len(data.get("tabs") or []),
            )
            return

        if msg_type == "tab_status":
            if session is not None:
                if "hasAtToken" in data:
                    session["has_at_token"] = data.get("hasAtToken")
                if data.get("userHint"):
                    session["user_hint"] = str(data["userHint"])
                if isinstance(data.get("tabs"), list):
                    session["tabs"] = data["tabs"]
                self._apply_tab_quota_state(session, data)
            await event_bus.emit("profiles_updated", {"profiles": self.list_profiles()})
            return

        if msg_type == "stream_chunk":
            req_id = data.get("id")
            q = self._streams.get(req_id) if req_id else None
            if q is not None:
                await q.put({"seq": data.get("seq", 0), "chunk": data.get("chunk", "")})
            return

        # Fallback delivery for unary or stream completion over WS
        req_id = data.get("id")
        if req_id:
            self.resolve_callback(data)

    def resolve_callback(self, data: dict[str, Any]) -> bool:
        """Resolve a pending unary Future or finalize a pending stream."""
        req_id = data.get("id")
        if not req_id:
            return False

        matched = False
        if req_id in self._pending:
            fut = self._pending[req_id]
            if not fut.done():
                fut.set_result(data)
            matched = True

        if req_id in self._streams:
            q = self._streams[req_id]
            q.put_nowait({
                "done": bool(data.get("done", True)),
                "status": data.get("status"),
                "error": data.get("error"),
                "data": data.get("data"),
            })
            q.put_nowait(None)
            matched = True

        return matched

    @staticmethod
    def _is_profile_healthy(
        session: dict[str, Any],
        model: str | None,
        now: float,
        *,
        rate_kind: str | None = None,
    ) -> bool:
        if session.get("unavailable_until", 0.0) > now:
            return False
        if session.get("quota_unavailable_until", 0.0) > now:
            return False
        if rate_kind == "image" and session.get("image_quota_until", 0.0) > now:
            return False
        if model and session.get("model_cooldowns", {}).get(model, 0.0) > now:
            return False
        return True

    @staticmethod
    def _is_profile_quota_exhausted(
        session: dict[str, Any],
        model: str | None,
        now: float,
        *,
        rate_kind: str | None = None,
    ) -> bool:
        if session.get("quota_unavailable_until", 0.0) > now:
            return True
        if rate_kind == "image" and session.get("image_quota_until", 0.0) > now:
            return True
        if model and session.get("model_cooldowns", {}).get(model, 0.0) > now:
            return True
        return False

    def _all_profiles_exhausted(self, model: str | None, *, rate_kind: str | None = None) -> bool:
        if not self._extensions:
            return False
        now = time.time()
        return all(
            self._is_profile_quota_exhausted(s, model, now, rate_kind=rate_kind)
            for s in self._extensions.values()
        )

    def _exhausted_error(self, model: str | None, *, pinned_profile_id: str | None = None) -> dict[str, Any]:
        if pinned_profile_id:
            return {
                "status": 429,
                "error_code": "PINNED_PROFILE_QUOTA_EXHAUSTED",
                "stop_recommended": True,
                "model": model,
                "profile_id": pinned_profile_id,
                "error": (
                    f"PINNED_PROFILE_QUOTA_EXHAUSTED: Pinned profile '{pinned_profile_id}' "
                    f"has reached quota/cooldown for model '{model or 'default'}'. "
                    "Stop this thread or start a new thread on another profile."
                ),
            }
        return {
            "status": 429,
            "error_code": "ALL_PROFILES_QUOTA_EXHAUSTED",
            "stop_recommended": True,
            "model": model,
            "profiles_checked": len(self._extensions),
            "error": (
                f"ALL_PROFILES_QUOTA_EXHAUSTED: All {len(self._extensions)} connected Chrome profile(s) "
                f"have reached quota/cooldown for model '{model or 'default'}'. "
                "Stop the process and wait for quota reset or connect another Chrome profile."
            ),
        }

    def _profile_load(self, profile_id: str) -> int:
        img = self._image_guards.get(profile_id)
        chat = self._chat_guards.get(profile_id)
        return (img.pending_load if img else 0) + (chat.pending_load if chat else 0)

    def available_slots_for(self, rate_kind: str = "image", model: str | None = None) -> int:
        """Count free execution slots across connected healthy profiles."""
        if not self._extensions:
            return 0
        if time.monotonic() < self._global_unusual_until:
            return 0
        now = time.time()
        max_per_profile = IMAGE_MAX_CONCURRENT if rate_kind == "image" else CHAT_MAX_CONCURRENT
        guards = self._image_guards if rate_kind == "image" else self._chat_guards
        free = 0
        for s in self._extensions.values():
            if not self._is_profile_healthy(s, model, now, rate_kind=rate_kind):
                continue
            g = guards.get(s["profile_id"])
            used = g.pending_load if g is not None else 0
            free += max(0, max_per_profile - used)
        return free

    def _select_candidates(
        self,
        *,
        pinned_profile_id: str | None = None,
        model: str | None = None,
        rate_kind: str | None = None,
    ) -> list[tuple[object, dict[str, Any]]]:
        now = time.time()
        items: list[tuple[object, dict[str, Any]]] = []
        for ws, s in self._extensions.items():
            if pinned_profile_id and s.get("profile_id") != pinned_profile_id:
                continue
            items.append((ws, s))

        if pinned_profile_id:
            return items

        healthy = [pair for pair in items if self._is_profile_healthy(pair[1], model, now, rate_kind=rate_kind)]
        if not healthy:
            return []

        def rank(pair: tuple[object, dict[str, Any]]) -> tuple:
            _, s = pair
            pid = s.get("profile_id", "")
            has_at = s.get("has_at_token") is not False
            return (has_at, -self._profile_load(pid), -s.get("request_count", 0))

        healthy.sort(key=rank, reverse=True)
        return healthy

    @staticmethod
    def _error_text_blob(result: dict[str, Any]) -> str:
        parts: list[str] = []
        if result.get("error"):
            parts.append(str(result["error"]))
        data = result.get("data")
        if isinstance(data, str):
            parts.append(data[:4096])
        elif isinstance(data, dict):
            # Never scan binary/base64 image payloads for error keywords like "quota".
            filtered = {k: v for k, v in data.items() if k != "base64"}
            if filtered:
                parts.append(str(filtered)[:4096])
        return " ".join(parts).lower()

    @classmethod
    def _should_failover(cls, result: dict[str, Any]) -> bool:
        if not result.get("error") and (result.get("status") is None or int(result["status"]) < 400):
            return False
        blob = cls._error_text_blob(result)
        return any(m in blob for m in _FAILOVER_MARKERS)

    def _record_error_cooldown(
        self,
        session: dict[str, Any],
        result: dict[str, Any],
        model: str | None,
        *,
        rate_kind: str | None = None,
    ) -> None:
        if not result.get("error") and (result.get("status") is None or int(result["status"]) < 400):
            return
        blob = self._error_text_blob(result)
        pid = session.get("profile_id")
        if "unusual activity" in blob or "unusual_activity" in blob:
            session["quota_unavailable_until"] = max(
                session.get("quota_unavailable_until", 0.0),
                time.time() + UNUSUAL_ACTIVITY_COOLDOWN_S,
            )
            logger.warning("Profile %s unusual-activity cooldown for %.0fs", pid, UNUSUAL_ACTIVITY_COOLDOWN_S)
            # Trigger global cooldown only if every connected profile is now unavailable
            if len(self._extensions) == 1 or self._all_profiles_exhausted(model, rate_kind=rate_kind):
                self._global_unusual_until = max(
                    self._global_unusual_until,
                    time.monotonic() + UNUSUAL_ACTIVITY_COOLDOWN_S,
                )
        elif _is_image_quota_message(blob, rate_kind):
            until = _parse_quota_reset_until(str(result.get("error") or blob))
            reason = str(result.get("error") or "Image generation quota exhausted").strip()[:240]
            session["image_quota_until"] = max(session.get("image_quota_until", 0.0), until)
            session["image_quota_reason"] = reason
            logger.warning(
                "Profile %s (%s) excluded from image generation for %.0fs (%s)",
                pid,
                session.get("user_hint"),
                max(0.0, session["image_quota_until"] - time.time()),
                reason,
            )
        elif "quota_reached" in blob or "quota" in blob or "rate_limit" in blob or "đạt đến giới hạn" in blob or "đạt đến hạn mức" in blob:
            until = _parse_quota_reset_until(str(result.get("error") or blob))
            if model:
                session.setdefault("model_cooldowns", {})[model] = max(
                    session.get("model_cooldowns", {}).get(model, 0.0),
                    until,
                )
                logger.warning("Profile %s hit quota for model=%s; cooldown %.0fs", pid, model, max(0.0, until - time.time()))
            else:
                session["quota_unavailable_until"] = max(session.get("quota_unavailable_until", 0.0), until)
        elif self._should_failover(result):
            session["unavailable_until"] = max(session.get("unavailable_until", 0.0), time.time() + 60.0)

    async def send_command(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        *,
        timeout: float = 120.0,
        pinned_profile_id: str | None = None,
        rate_kind: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        """Send a unary RPC to an available extension and await its response."""
        if not self.connected:
            return {"error": "Extension not connected"}

        if rate_kind in ("chat", "image"):
            remaining = self._global_unusual_until - time.monotonic()
            if remaining > 0:
                return {"status": 429, "error": f"GLOBAL_COOLDOWN_ACTIVE ({int(remaining)}s)"}

        candidates = self._select_candidates(pinned_profile_id=pinned_profile_id, model=model, rate_kind=rate_kind)
        if not candidates:
            if pinned_profile_id:
                return {"error": f"Pinned profile {pinned_profile_id} is offline"}
            if self._extensions and self._all_profiles_exhausted(model, rate_kind=rate_kind):
                return self._exhausted_error(model)
            return {"error": "Extension not connected"}

        last_result: dict[str, Any] = {"error": "Extension not connected"}
        for idx, (ws, session) in enumerate(candidates):
            if ws not in self._extensions:
                continue

            profile_id = session["profile_id"]
            guard = self._guard_for(profile_id, rate_kind) if rate_kind in ("chat", "image") else None
            acquired = False
            if guard is not None:
                guard.reserve()

            req_id = str(uuid.uuid4())
            fut: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
            self._pending[req_id] = fut
            self._pending_ws[req_id] = ws
            try:
                if guard is not None:
                    await guard.acquire()
                    acquired = True
                session["request_count"] = session.get("request_count", 0) + 1
                await ws.send(json.dumps({
                    "id": req_id,
                    "method": method,
                    "params": params or {},
                }))
                last_result = await asyncio.wait_for(fut, timeout=timeout)
            except asyncio.TimeoutError:
                last_result = {"error": f"Timeout ({timeout}s) waiting for {method}"}
            except Exception as e:
                last_result = {"error": str(e)}
            finally:
                self._pending.pop(req_id, None)
                self._pending_ws.pop(req_id, None)
                if guard is not None:
                    if acquired:
                        guard.release()
                    guard.unreserve()

            self._record_error_cooldown(session, last_result, model, rate_kind=rate_kind)
            if method == "probe_tab" and isinstance(last_result.get("data"), dict):
                self._apply_tab_quota_state(session, last_result["data"])
            has_next = (idx + 1) < len(candidates)
            if not pinned_profile_id and has_next and self._should_failover(last_result):
                session["unavailable_until"] = max(session.get("unavailable_until", 0.0), time.time() + 60.0)
                logger.warning("Profile %s failed %s; failing over to next profile", profile_id, method)
                continue

            return last_result

        return last_result

    async def stream_command(
        self,
        params: dict[str, Any],
        *,
        method: str = "stream_generate",
        timeout_per_chunk: float = 90.0,
        pinned_profile_id: str | None = None,
        rate_kind: str = "chat",
        model: str | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """Invoke a streaming command (`stream_generate` or `run_turn`) and yield incremental items."""
        if not self.connected:
            yield {"error": "Extension not connected"}
            return

        remaining = self._global_unusual_until - time.monotonic()
        if remaining > 0:
            yield {"status": 429, "error": f"GLOBAL_COOLDOWN_ACTIVE ({int(remaining)}s)"}
            return

        candidates = self._select_candidates(pinned_profile_id=pinned_profile_id, model=model, rate_kind=rate_kind)
        if not candidates:
            if pinned_profile_id:
                yield {"error": f"Pinned profile {pinned_profile_id} is offline"}
            elif self._extensions and self._all_profiles_exhausted(model, rate_kind=rate_kind):
                yield self._exhausted_error(model)
            else:
                yield {"error": "Extension not connected"}
            return

        if pinned_profile_id:
            now = time.time()
            _, pinned_sess = candidates[0]
            if not self._is_profile_healthy(pinned_sess, model, now, rate_kind=rate_kind):
                yield self._exhausted_error(model, pinned_profile_id=pinned_profile_id)
                return

        last_error_item: dict[str, Any] = {"error": "Extension not connected"}
        tried_profiles: set[str] = set()
        for attempt_idx in range(len(candidates)):
            # Re-rank healthy remaining profiles at each step so concurrent callers spread load
            remaining = [
                (ws, s)
                for ws, s in self._select_candidates(pinned_profile_id=pinned_profile_id, model=model, rate_kind=rate_kind)
                if s.get("profile_id") not in tried_profiles
            ]
            if not remaining:
                break
            ws, session = remaining[0]
            if ws not in self._extensions:
                continue

            profile_id = session["profile_id"]
            tried_profiles.add(profile_id)
            guard = self._guard_for(profile_id, rate_kind)
            guard.reserve()
            acquired = False

            req_id = str(uuid.uuid4())
            q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
            self._streams[req_id] = q
            self._stream_ws[req_id] = ws
            has_emitted_output = False
            failed_before_output = False
            try:
                await guard.acquire()
                acquired = True
                session["request_count"] = session.get("request_count", 0) + 1
                await ws.send(json.dumps({
                    "id": req_id,
                    "method": method,
                    "params": params,
                }))
                while True:
                    item = await asyncio.wait_for(q.get(), timeout=timeout_per_chunk)
                    if item is None:
                        break
                    item.setdefault("profile_id", profile_id)
                    if item.get("chunk"):
                        has_emitted_output = True
                    if item.get("error"):
                        self._record_error_cooldown(session, item, model, rate_kind=rate_kind)
                        last_error_item = item
                        has_next = any(
                            s.get("profile_id") not in tried_profiles
                            for _, s in self._select_candidates(pinned_profile_id=pinned_profile_id, model=model, rate_kind=rate_kind)
                        )
                        if not pinned_profile_id and not has_emitted_output and self._should_failover(item) and has_next:
                            failed_before_output = True
                            logger.warning(
                                "Profile %s failed stream %s (%s); switching to next Chrome profile",
                                profile_id,
                                method,
                                str(item.get("error"))[:120],
                            )
                            await event_bus.emit("profile_failover", {
                                "from_profile_id": profile_id,
                                "model": model,
                                "reason": str(item.get("error"))[:200],
                            })
                            break
                        if not has_emitted_output and self._all_profiles_exhausted(model, rate_kind=rate_kind):
                            yield self._exhausted_error(
                                model,
                                pinned_profile_id=pinned_profile_id,
                            )
                            return
                        yield item
                        return
                    yield item
            except asyncio.TimeoutError:
                err_item = {"error": f"Stream chunk timeout ({timeout_per_chunk}s)", "profile_id": profile_id}
                self._record_error_cooldown(session, err_item, model, rate_kind=rate_kind)
                yield err_item
                return
            finally:
                self._streams.pop(req_id, None)
                self._stream_ws.pop(req_id, None)
                if acquired:
                    guard.release()
                guard.unreserve()

            if not failed_before_output:
                return

        if self._all_profiles_exhausted(model, rate_kind=rate_kind):
            yield self._exhausted_error(model, pinned_profile_id=pinned_profile_id)
        else:
            yield last_error_item

    async def batch_rpc(
        self,
        rpcid: str,
        freq: str,
        *,
        source_path: str | None = None,
        match: str | None = None,
        pinned_profile_id: str | None = None,
        timeout: float = 60.0,
    ) -> dict[str, Any]:
        """Run one `batchexecute` RPC inside the signed-in Gemini tab."""
        params: dict[str, Any] = {"rpcid": rpcid, "freq": freq}
        if source_path:
            params["sourcePath"] = source_path
        if match:
            params["match"] = match
        return await self.send_command(
            "batch_rpc",
            params,
            timeout=timeout,
            pinned_profile_id=pinned_profile_id,
        )

    async def probe_ui(
        self,
        pinned_profile_id: str | None = None,
        *,
        inspect_menus: bool = False,
    ) -> dict[str, Any]:
        """Inspect DOM controls (model selector, thinking level, Create Image, aspect ratio) on the tab."""
        params = {"inspect_menus": True} if inspect_menus else {}
        return await self.send_command("probe_ui", params, timeout=20.0, pinned_profile_id=pinned_profile_id)

    async def probe_tab(self, pinned_profile_id: str | None = None) -> dict[str, Any]:
        """Inspect WIZ_global_data on the active gemini.google.com tab."""
        return await self.send_command("probe_tab", {}, timeout=20.0, pinned_profile_id=pinned_profile_id)

    async def scan_images(self, pinned_profile_id: str | None = None) -> dict[str, Any]:
        """List generated images currently visible in the active gemini.google.com tab."""
        return await self.send_command("scan_images", {}, timeout=20.0, pinned_profile_id=pinned_profile_id)

    async def fetch_media(self, url: str, pinned_profile_id: str | None = None) -> dict[str, Any]:
        """Download an authenticated media URL through the extension and return base64 bytes."""
        return await self.send_command("fetch_media", {"url": url}, timeout=60.0, pinned_profile_id=pinned_profile_id)


_bridge_client: BridgeClient | None = None


def get_bridge_client() -> BridgeClient:
    global _bridge_client
    if _bridge_client is None:
        _bridge_client = BridgeClient()
    return _bridge_client
