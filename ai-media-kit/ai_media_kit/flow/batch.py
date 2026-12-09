"""Flow batchexecute envelope builders (non-captcha polling/lookup) and response parsers."""
from __future__ import annotations

import json
from typing import Any

RPC_OPERATION = "jwpduf"
RPC_PROJECT_MEDIA = "Zzl0ze"
RPC_MEDIA = "as29s"
RPC_UPSCALE_IMAGE = "SPrCad"


def build_envelope(rpcid: str, payload: Any) -> str:
    inner = json.dumps(payload, separators=(",", ":"))
    return json.dumps([[[rpcid, inner, None, "generic"]]], separators=(",", ":"))


def media_request(media_id: str) -> str:
    return build_envelope(RPC_MEDIA, [media_id])


def operation_request(operation_id: str) -> str:
    return build_envelope(RPC_OPERATION, [None, None, [[operation_id]]])


def project_media_request(project_id: str) -> str:
    return build_envelope(RPC_PROJECT_MEDIA, [f"projects/{project_id}", None, None, None, [1]])


def _find_wrb_fr(node: Any, rpcid: str) -> Any | None:
    if not isinstance(node, list):
        return None
    if len(node) >= 3 and node[0] == "wrb.fr" and node[1] == rpcid and isinstance(node[2], str):
        try:
            return json.loads(node[2])
        except json.JSONDecodeError:
            pass
    for child in node:
        hit = _find_wrb_fr(child, rpcid)
        if hit is not None:
            return hit
    return None


def extract_rpc_payload(raw_text: str, rpcid: str) -> Any | None:
    for line in raw_text.splitlines():
        trimmed = line.strip()
        if not trimmed.startswith("["):
            continue
        try:
            outer = json.loads(trimmed)
        except json.JSONDecodeError:
            continue
        hit = _find_wrb_fr(outer, rpcid)
        if hit is not None:
            return hit
    try:
        outer = json.loads(raw_text.strip())
        return _find_wrb_fr(outer, rpcid)
    except json.JSONDecodeError:
        return None


def _walk_strings(node: Any, out: list[str]) -> None:
    if isinstance(node, str):
        out.append(node)
    elif isinstance(node, list):
        for item in node:
            _walk_strings(item, out)
    elif isinstance(node, dict):
        for item in node.values():
            _walk_strings(item, out)


def _matches_flow_cdn(url: str, kind: str) -> str | None:
    if kind == "video":
        prefixes = (
            "https://flow-content.google/video/",
            "https://storage.googleapis.com/",
            "https://flow.google.com/asb/",
        )
    else:
        prefixes = (
            "https://flow-content.google/image/",
            "https://storage.googleapis.com/",
            "https://lh3.googleusercontent.com/asb/",
            "https://flow.google.com/asb/",
            "https://labs.google/asb/",
        )
    if not any(url.startswith(p) for p in prefixes):
        return None

    marker = "flow-content.google/"
    pos = url.find(marker)
    if pos != -1:
        rest = url[pos + len(marker):]
        for pref in ("video/", "image/"):
            if rest.startswith(pref):
                rest = rest[len(pref):]
                break
        mid = rest.split("?", 1)[0].split("/", 1)[0]
        if mid:
            return mid

    path_part = url.split("?", 1)[0]
    tail = path_part.rsplit("/", 1)[-1].split("=", 1)[0]
    if len(tail) >= 8:
        return tail

    h = 0xCBF29CE484222325
    for b in url.encode("utf-8"):
        h = ((h ^ b) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return f"media-{h:x}"


def extract_media_urls(raw_text: str, kind: str) -> list[tuple[str, str]]:
    results: list[tuple[str, str]] = []
    seen: set[str] = set()
    try:
        val = json.loads(raw_text)
    except json.JSONDecodeError:
        val = None

    if val is not None:
        strings: list[str] = []
        _walk_strings(val, strings)
        for s in strings:
            mid = _matches_flow_cdn(s, kind)
            if mid and mid not in seen:
                seen.add(mid)
                results.append((mid, s))
        if results:
            return results

    cleaned = (
        raw_text.replace(r"\\u003d", "=")
        .replace(r"\u003d", "=")
        .replace(r"\\u0026", "&")
        .replace(r"\u0026", "&")
        .replace(r"\\/", "/")
        .replace(r"\/", "/")
    )
    idx = 0
    n = len(cleaned)
    while idx < n:
        pos = cleaned.find("https://", idx)
        if pos == -1:
            break
        end = pos
        while end < n and not (cleaned[end].isspace() or cleaned[end] in ('"', "'", "\\")):
            end += 1
        url = cleaned[pos:end]
        mid = _matches_flow_cdn(url, kind)
        if mid and mid not in seen:
            seen.add(mid)
            results.append((mid, url))
        idx = max(pos + 1, end)
    return results


def extract_media_urls_for_rpc(raw_text: str, rpcid: str, kind: str) -> list[tuple[str, str]]:
    payload = extract_rpc_payload(raw_text, rpcid)
    if payload is not None:
        parsed = extract_media_urls(json.dumps(payload), kind)
        if parsed:
            return parsed
    return extract_media_urls(raw_text, kind)


def find_media_id_in_listing(raw_text: str, operation_id: str) -> str | None:
    start = raw_text.find(operation_id)
    if start == -1:
        return None
    window = raw_text[start : min(start + 900, len(raw_text))]
    for marker in ('null,null,"', 'null,null,\"'):
        pos = window.find(marker)
        if pos != -1:
            after = window[pos + len(marker) :]
            if len(after) >= 36:
                cand = after[:36]
                if all(c in "0123456789abcdefABCDEF-" for c in cand):
                    return cand
    return None


def extract_upscaled_image_base64(raw_text: str) -> str | None:
    payload = extract_rpc_payload(raw_text, RPC_UPSCALE_IMAGE)
    if not isinstance(payload, list) or len(payload) < 2:
        return None
    b64 = payload[1]
    if isinstance(b64, str) and len(b64) >= 100:
        return b64
    return None
