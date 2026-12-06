"""Нормализация названий для сопоставления треков из разных источников."""
from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher

_BRACKETS = re.compile(r"[\(\[\{][^)\]\}]*[\)\]\}]")
_NOISE = re.compile(
    r"\b(feat|ft|featuring|prod|official|video|audio|lyrics?|visuali[sz]er|"
    r"remaster(?:ed)?|version|edit)\b",
    re.IGNORECASE,
)
_WORD = re.compile(r"[^\w]+", re.UNICODE)


def normalize(value: str | None) -> str:
    text = unicodedata.normalize("NFKC", value or "").casefold()
    text = _BRACKETS.sub(" ", text)
    text = _NOISE.sub(" ", text)
    text = _WORD.sub(" ", text)
    return " ".join(text.split())


def key(artist: str | None, title: str | None) -> str:
    return f"{normalize(artist)}|{normalize(title)}"


def similarity(left: str | None, right: str | None) -> float:
    a, b = normalize(left), normalize(right)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    # «Song» и «Artist - Song (Official Video)» должны считаться похожими,
    # даже если одна строка целиком входит в другую.
    if len(a) >= 4 and len(b) >= 4 and (a in b or b in a):
        shorter, longer = sorted((a, b), key=len)
        return 0.8 + 0.2 * (len(shorter) / len(longer))
    return SequenceMatcher(None, a, b).ratio()
