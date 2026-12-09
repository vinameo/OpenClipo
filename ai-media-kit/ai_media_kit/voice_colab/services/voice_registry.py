"""Voice registry: discovers reference audio & transcripts in voices/."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from ai_media_kit.voice_colab import config

AUDIO_EXTENSIONS = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac"}
TRANSCRIPT_PRIORITY = ("transcript.txt", "transciprt.txt")


@dataclass(frozen=True)
class VoiceProfile:
    """Resolved reference voice asset."""

    name: str
    directory: Path
    audio_path: Path
    transcript_path: Path | None
    ref_text: str | None

    def to_dict(self) -> dict[str, str | None]:
        return {
            "voice_name": self.name,
            "audio_file": self.audio_path.name,
            "transcript_file": self.transcript_path.name if self.transcript_path else None,
            "ref_text": self.ref_text,
        }


def _normalize_key(value: str) -> str:
    return re.sub(r"[\s_\-]+", " ", value.strip().lower())


def _find_audio_file(voice_dir: Path) -> Path | None:
    candidates = sorted(
        (
            p
            for p in voice_dir.iterdir()
            if p.is_file() and not p.name.startswith(".") and p.suffix.lower() in AUDIO_EXTENSIONS
        ),
        key=lambda p: p.name.lower(),
    )
    return candidates[0] if candidates else None


def _find_transcript_file(voice_dir: Path) -> Path | None:
    txt_files = sorted(
        (
            p
            for p in voice_dir.iterdir()
            if p.is_file() and not p.name.startswith(".") and p.suffix.lower() == ".txt"
        ),
        key=lambda p: p.name.lower(),
    )
    if not txt_files:
        return None
    for preferred in TRANSCRIPT_PRIORITY:
        for p in txt_files:
            if p.name.lower() == preferred:
                return p
    return txt_files[0]


def _read_transcript(transcript_path: Path | None) -> str | None:
    if transcript_path is None:
        return None
    raw = transcript_path.read_text(encoding="utf-8", errors="replace")
    cleaned = raw.replace("\u00a0", " ").strip()
    return cleaned or None


def list_voices(voices_dir: Path | None = None) -> list[VoiceProfile]:
    """List all valid voice profiles under voices/."""
    root = voices_dir or config.VOICES_DIR
    if not root.exists() or not root.is_dir():
        return []

    profiles: list[VoiceProfile] = []
    for entry in sorted(root.iterdir(), key=lambda p: p.name.lower()):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        audio_path = _find_audio_file(entry)
        if audio_path is None:
            continue
        transcript_path = _find_transcript_file(entry)
        ref_text = _read_transcript(transcript_path)
        profiles.append(
            VoiceProfile(
                name=entry.name,
                directory=entry,
                audio_path=audio_path,
                transcript_path=transcript_path,
                ref_text=ref_text,
            )
        )
    return profiles


def resolve_voice(voice_name: str, voices_dir: Path | None = None) -> VoiceProfile | None:
    """Resolve a voice_name safely by exact, case-insensitive, or normalized match."""
    cleaned = voice_name.strip()
    if not cleaned or "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        return None

    voices = list_voices(voices_dir=voices_dir)
    for v in voices:
        if v.name == cleaned:
            return v
    lowered = cleaned.lower()
    for v in voices:
        if v.name.lower() == lowered:
            return v
    norm = _normalize_key(cleaned)
    for v in voices:
        if _normalize_key(v.name) == norm:
            return v
    return None
