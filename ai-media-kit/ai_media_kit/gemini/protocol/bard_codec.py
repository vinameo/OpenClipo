"""Pure batchexecute codec and config resolvers for gemini.google.com.

No network or asyncio imports — builds `f.req` envelopes and parses `wrb.fr`
responses from captured Gemini Web RPCs (`MaZiqc`, `hNvQHb`, `GzXR5e`, `L5adhe`).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Optional

from ai_media_kit.gemini.config import (
    DEFAULT_IMAGE_ASPECT_RATIO,
    DEFAULT_IMAGE_QUALITY,
    DEFAULT_MODEL,
    DEFAULT_THINKING_LEVEL,
    MODELS_CONFIG,
)

RPC_LIST_CONVERSATIONS = "MaZiqc"
RPC_GET_CONVERSATION = "hNvQHb"
RPC_DELETE_CONVERSATION = "GzXR5e"
RPC_SYNC_THINKING = "L5adhe"
RPC_UPSAMPLE_IMAGE = "c8o8Fe"


class BardRpcError(RuntimeError):
    """A batchexecute envelope returned an error slot instead of payload data."""

    def __init__(self, rpcid: str, detail: Any) -> None:
        super().__init__(f"{rpcid} failed: {detail!r}")
        self.rpcid = rpcid
        self.detail = detail


class BardParseError(RuntimeError):
    """A batchexecute response did not contain the expected RPC envelope."""


@dataclass(frozen=True)
class RpcResult:
    rpcid: str
    data: Any
    error: Any = None

    @property
    def ok(self) -> bool:
        return self.error is None


@dataclass(frozen=True)
class ConversationSummary:
    conversation_id: str
    title: str
    last_choice_id: Optional[str] = None
    updated_ts: Optional[int] = None


@dataclass(frozen=True)
class ImageUpsampleTarget:
    conversation_id: str
    response_id: str
    choice_id: str
    image_id: str
    content_uri: str
    image_token: str
    thought_signature: Any = None
    revised_prompt: Optional[str] = None
    complaint_flow: str = "imagen_default.complaintflow"
    upsampled_url: Optional[str] = None
    watermarked_url: Optional[str] = None


@dataclass(frozen=True)
class ConversationTurn:
    conversation_id: str
    response_id: Optional[str]
    choice_id: Optional[str]
    prompt: Optional[str]
    text: str
    model_wire_id: Optional[str] = None
    aspect_pair: Optional[list[int]] = None
    image_urls: list[str] = field(default_factory=list)
    revised_prompts: list[str] = field(default_factory=list)
    upsample_targets: list[ImageUpsampleTarget] = field(default_factory=list)


# ── Model / Thinking / Aspect Resolvers ───────────────────────────────────────

def _lookup_alias(table: dict[str, dict[str, Any]], raw: Optional[str], default_key: str) -> tuple[str, dict[str, Any]]:
    if isinstance(raw, str) and raw.strip():
        needle = raw.strip().lower()
        if needle in table:
            return needle, table[needle]
        for key, entry in table.items():
            aliases = [str(a).lower() for a in entry.get("aliases", [])]
            if needle in aliases or needle == str(entry.get("wire_id", "")).lower():
                return key, entry
    return default_key, table[default_key]


def resolve_model(model: Optional[str]) -> dict[str, Any]:
    key, entry = _lookup_alias(MODELS_CONFIG.get("models", {}), model, DEFAULT_MODEL)
    return {"key": key, **entry}


def resolve_thinking_level(level: Optional[str]) -> dict[str, Any]:
    key, entry = _lookup_alias(MODELS_CONFIG.get("thinking_levels", {}), level, DEFAULT_THINKING_LEVEL)
    return {"key": key, **entry}


def resolve_aspect_ratio(aspect: Optional[str]) -> str:
    ratios = MODELS_CONFIG.get("aspect_ratios", {})
    if isinstance(aspect, str) and aspect.strip() in ratios:
        return aspect.strip()
    return DEFAULT_IMAGE_ASPECT_RATIO


def resolve_image_quality(quality: Optional[str]) -> dict[str, Any]:
    qualities = MODELS_CONFIG.get("image_qualities", {})
    default_key = DEFAULT_IMAGE_QUALITY if DEFAULT_IMAGE_QUALITY in qualities else "2k"
    key, entry = _lookup_alias(qualities, quality, default_key)
    return {"key": key, **entry}


def upgrade_lh3_url(url: str, *, suffix: str = "=s0") -> str:
    """Ensure Google lh3 / gg URLs carry the requested resolution/download suffix."""
    if "googleusercontent.com/" not in url and "fife.usercontent.google.com/" not in url:
        return url
    base, sep, query = url.partition("?")
    if re.search(r"=([swh]\d+[^/?]*)$", base):
        upgraded = re.sub(r"=([swh]\d+[^/?]*)$", suffix, base)
    elif ("/gg/" in base or "/gg-dl/" in base or "/rd-gg-dl/" in base) and not re.search(r"=[a-zA-Z0-9_-]+$", base):
        upgraded = f"{base}{suffix}"
    else:
        upgraded = base
    return f"{upgraded}{sep}{query}" if sep else upgraded


def normalize_conversation_id(conversation_id: str) -> str:
    cid = str(conversation_id or "").strip()
    if not cid:
        raise ValueError("conversation_id must not be empty")
    return cid if cid.startswith("c_") else f"c_{cid}"


def bare_conversation_id(conversation_id: str) -> str:
    cid = str(conversation_id or "").strip()
    return cid[2:] if cid.startswith("c_") else cid


# ── Envelope Codec ────────────────────────────────────────────────────────────

def build_envelope(rpcid: str, inner: Any) -> str:
    """Wrap an inner payload as the `f.req` string batchexecute expects."""
    return json.dumps(
        [[[rpcid, json.dumps(inner, separators=(",", ":"), ensure_ascii=False), None, "generic"]]],
        separators=(",", ":"),
        ensure_ascii=False,
    )


def parse_envelope(text: str) -> list[RpcResult]:
    """Strip `)]}'` sentinel and scan `wrb.fr` envelopes using raw_decode."""
    if not text:
        return []
    body = text.split("\n", 1)[1] if text.startswith(")]}'") else text
    decoder = json.JSONDecoder()
    results: list[RpcResult] = []
    index = 0
    while index < len(body):
        start = body.find("[", index)
        if start == -1:
            break
        try:
            chunk, consumed = decoder.raw_decode(body[start:])
        except json.JSONDecodeError:
            index = start + 1
            continue
        index = start + consumed
        for entry in chunk if isinstance(chunk, list) else []:
            if not isinstance(entry, list) or not entry or entry[0] != "wrb.fr":
                continue
            rpcid = entry[1] if len(entry) > 1 else "?"
            payload = entry[2] if len(entry) > 2 else None
            if payload is None:
                results.append(RpcResult(rpcid, None, entry[5] if len(entry) > 5 else True))
                continue
            results.append(
                RpcResult(rpcid, json.loads(payload) if isinstance(payload, str) else payload)
            )
    return results


def first_payload(text: str, rpcid: str) -> Any:
    """Extract the first matching `wrb.fr` payload for `rpcid` or raise."""
    results = parse_envelope(text)
    for res in results:
        if res.rpcid != rpcid:
            continue
        if not res.ok:
            raise BardRpcError(rpcid, res.error)
        return res.data
    raise BardParseError(f"No {rpcid} envelope in response ({len(results)} others)")


# ── Captured Gemini Web RPC Builders ──────────────────────────────────────────

def list_conversations_request(limit: int = 25) -> str:
    """Build `MaZiqc` envelope (live-captured)."""
    return build_envelope(
        RPC_LIST_CONVERSATIONS,
        [limit, None, [None, None, 1, None, None, None, None, None, None, 1]],
    )


def get_conversation_request(conversation_id: str, limit: int = 10) -> str:
    """Build `hNvQHb` envelope (live-captured)."""
    cid = normalize_conversation_id(conversation_id)
    return build_envelope(
        RPC_GET_CONVERSATION,
        [cid, limit, None, 1, [0], [4, 12], None, 1],
    )


def delete_conversation_request(conversation_id: str) -> str:
    """Build `GzXR5e` envelope (live-captured)."""
    cid = normalize_conversation_id(conversation_id)
    return build_envelope(RPC_DELETE_CONVERSATION, [cid])


def upsample_image_request(target: ImageUpsampleTarget, *, client_tag: Optional[str] = None) -> str:
    """Build `c8o8Fe` envelope to fetch/generate the 2K full-res image URL (live-captured)."""
    import secrets as _secrets

    cid = normalize_conversation_id(target.conversation_id)
    tag = client_tag or _secrets.token_hex(8)
    image_meta = [
        23,
        target.revised_prompt,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        1,
        None,
        target.complaint_flow,
        None,
        None,
        None,
        target.thought_signature,
    ]
    inner = [
        [
            [None, None, None, [None, None, None, None, None, target.image_token]],
            [target.content_uri, 0],
            None,
            image_meta,
            None,
            None,
            None,
            None,
            target.image_id,
            tag,
        ],
        [target.response_id, target.choice_id, cid, None, tag],
        1,
        0,
        1,
    ]
    return build_envelope(RPC_UPSAMPLE_IMAGE, inner)


def parse_upsample_image_url(payload: Any) -> Optional[str]:
    """Parse `c8o8Fe` response payload and return the high-res `lh3.googleusercontent.com` URL."""
    if isinstance(payload, list):
        for item in payload:
            if isinstance(item, str) and "googleusercontent.com/" in item:
                return item
    for s in _walk_strings(payload):
        if "googleusercontent.com/" in s:
            return s
    return None


# ── Captured Gemini Web RPC Parsers ───────────────────────────────────────────

def _walk_strings(node: Any):
    if isinstance(node, str):
        yield node
    elif isinstance(node, list):
        for item in node:
            yield from _walk_strings(item)


def parse_conversations(payload: Any) -> list[ConversationSummary]:
    """Parse `MaZiqc` payload into a list of ConversationSummary items."""
    if not isinstance(payload, list) or len(payload) < 3 or not isinstance(payload[2], list):
        return []
    out: list[ConversationSummary] = []
    for row in payload[2]:
        if not isinstance(row, list) or len(row) < 2 or not isinstance(row[0], str):
            continue
        ts = None
        if len(row) > 5 and isinstance(row[5], list) and row[5] and isinstance(row[5][0], int):
            ts = row[5][0]
        choice_id = row[21] if len(row) > 21 and isinstance(row[21], str) else None
        out.append(
            ConversationSummary(
                conversation_id=row[0],
                title=str(row[1] or ""),
                last_choice_id=choice_id,
                updated_ts=ts,
            )
        )
    return out


def parse_conversation_turns(payload: Any) -> list[ConversationTurn]:
    """Parse `hNvQHb` payload into ordered ConversationTurn objects."""
    if not isinstance(payload, list) or not payload or not isinstance(payload[0], list):
        return []

    turns: list[ConversationTurn] = []
    for raw_turn in payload[0]:
        if not isinstance(raw_turn, list) or len(raw_turn) < 4:
            continue
        ids_block = raw_turn[0] if isinstance(raw_turn[0], list) else []
        conv_id = ids_block[0] if len(ids_block) > 0 and isinstance(ids_block[0], str) else ""
        resp_id = ids_block[1] if len(ids_block) > 1 and isinstance(ids_block[1], str) else None

        prompt_block = raw_turn[2] if isinstance(raw_turn[2], list) else []
        prompt_text: Optional[str] = None
        if prompt_block and isinstance(prompt_block[0], list) and prompt_block[0]:
            if isinstance(prompt_block[0][0], str):
                prompt_text = prompt_block[0][0]
        model_wire_id = (
            prompt_block[4] if len(prompt_block) > 4 and isinstance(prompt_block[4], str) else None
        )
        aspect_pair = (
            prompt_block[7] if len(prompt_block) > 7 and isinstance(prompt_block[7], list) else None
        )

        cand_outer = raw_turn[3] if isinstance(raw_turn[3], list) else []
        cand_list = cand_outer[0] if cand_outer and isinstance(cand_outer[0], list) else []
        # In hNvQHb, candidates live at raw_turn[3][0][0] (list of candidates inside raw_turn[3][0]).
        if cand_list and isinstance(cand_list[0], list):
            cand = cand_list[0]
        else:
            cand = cand_list
        choice_id = cand[0] if len(cand) > 0 and isinstance(cand[0], str) else None
        text_parts = cand[1] if len(cand) > 1 and isinstance(cand[1], list) else []
        text = "\n".join(str(p) for p in text_parts if isinstance(p, str))

        image_urls: list[str] = []
        seen_urls: set[str] = set()
        for s in _walk_strings(cand):
            if s.startswith("https://lh3.googleusercontent.com/gg/") and s not in seen_urls:
                seen_urls.add(s)
                image_urls.append(s)

        revised_prompts: list[str] = []
        upsample_targets: list[ImageUpsampleTarget] = []
        if len(cand) > 12 and isinstance(cand[12], list):
            for s in _walk_strings(cand[12]):
                if len(s) > 25 and not s.startswith("http") and not s.startswith("$") and not s.startswith("watermarked_") and not s.startswith("upsampled_"):
                    if "thought_signature" not in s and "imagen_" not in s and "im_" not in s and "application/" not in s:
                        if s not in revised_prompts:
                            revised_prompts.append(s)

            # Extract structured generated-image descriptors from cand[12][7][0] for `c8o8Fe` 2K export
            img_entries = (
                cand[12][7][0]
                if len(cand[12]) > 7 and isinstance(cand[12][7], list) and cand[12][7] and isinstance(cand[12][7][0], list)
                else []
            )
            for entry in img_entries:
                if not isinstance(entry, list) or len(entry) < 9:
                    continue
                media_items = entry[0] if isinstance(entry[0], list) else []
                content_block = entry[1] if len(entry) > 1 and isinstance(entry[1], list) else []
                meta_block = entry[3] if len(entry) > 3 and isinstance(entry[3], list) else []
                image_id = entry[8] if isinstance(entry[8], str) else None
                content_uri = content_block[0] if content_block and isinstance(content_block[0], str) else None
                if not (conv_id and resp_id and choice_id and image_id and content_uri):
                    continue

                watermarked_token: Optional[str] = None
                watermarked_url: Optional[str] = None
                upsampled_url: Optional[str] = None
                for m_item in media_items:
                    if not isinstance(m_item, list):
                        continue
                    fname = m_item[2] if len(m_item) > 2 and isinstance(m_item[2], str) else ""
                    murl = m_item[3] if len(m_item) > 3 and isinstance(m_item[3], str) else None
                    mtok = m_item[5] if len(m_item) > 5 and isinstance(m_item[5], str) else None
                    if fname.startswith("upsampled_") and murl:
                        upsampled_url = murl
                    else:
                        if watermarked_url is None and murl:
                            watermarked_url = murl
                        if watermarked_token is None and mtok:
                            watermarked_token = mtok

                if not watermarked_token:
                    continue

                thought_sig = meta_block[22] if len(meta_block) > 22 else None
                complaint_flow = (
                    meta_block[18]
                    if len(meta_block) > 18 and isinstance(meta_block[18], str)
                    else "imagen_default.complaintflow"
                )
                prompt_from_meta: Optional[str] = None
                if len(meta_block) > 24 and isinstance(meta_block[24], list) and len(meta_block[24]) > 2:
                    if isinstance(meta_block[24][2], str):
                        prompt_from_meta = meta_block[24][2]
                if not prompt_from_meta and len(meta_block) > 1 and isinstance(meta_block[1], str):
                    prompt_from_meta = meta_block[1]

                upsample_targets.append(
                    ImageUpsampleTarget(
                        conversation_id=conv_id,
                        response_id=resp_id,
                        choice_id=choice_id,
                        image_id=image_id,
                        content_uri=content_uri,
                        image_token=watermarked_token,
                        thought_signature=thought_sig,
                        revised_prompt=prompt_from_meta,
                        complaint_flow=complaint_flow,
                        upsampled_url=upsampled_url,
                        watermarked_url=watermarked_url,
                    )
                )

        turns.append(
            ConversationTurn(
                conversation_id=conv_id,
                response_id=resp_id,
                choice_id=choice_id,
                prompt=prompt_text,
                text=text,
                model_wire_id=model_wire_id,
                aspect_pair=aspect_pair,
                image_urls=image_urls,
                revised_prompts=revised_prompts,
                upsample_targets=upsample_targets,
            )
        )
    return turns
