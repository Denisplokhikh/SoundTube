"""Shared cover URL selection for online, catalogue and library tracks.

Provider payloads disagree on where they put cover art: yt-dlp returns
``thumbnails`` (and sometimes ``thumbnail``), while ytmusicapi sometimes
returns either a list of image dicts or a single string.  SoundCloud's
yt-dlp extractor marks its ``original`` variant with preference 10, but the
original image can be huge or a PNG; the regular JPEG variants are much more
reliable for the UI and for embedding.
"""
from __future__ import annotations

import re
from urllib.parse import urlsplit

# Same token shape used by yt-dlp's SoundCloud extractor:
# artworks-<id>-<token>-<size>.<ext> -> replace the last "-token.ext".
_SOUNDCLOUD_IMAGE_RE = re.compile(r"-[0-9a-z]+\.(?P<ext>jpg|png)", re.IGNORECASE)
_SOUNDCLOUD_TOKEN_RE = re.compile(
    r"-(?P<token>t500x500|t300x300|t67x67|original|large|crop|small|tiny|badge|mini)"
    r"\.(?:jpe?g|png|webp)(?:$|[?#])",
    re.IGNORECASE,
)
_SOUNDCLOUD_PREFERRED = (
    "t500x500",
    "large",
    "crop",
    "t300x300",
    "t67x67",
    "small",
    "tiny",
    "badge",
    "mini",
)
_SOUNDCLOUD_RANK = {
    variant: index for index, variant in enumerate(_SOUNDCLOUD_PREFERRED)
}
_SOUNDCLOUD_RANK["original"] = 100
_SOUNDCLOUD_UNKNOWN_RANK = 50


def https_url(value: object) -> str:
    """Return a usable HTTPS URL or an empty string."""
    if not isinstance(value, str) or not value or len(value) > 2048:
        return ""
    if not value.startswith("https://"):
        return ""
    if any(ord(char) < 32 or ord(char) == 127 or char.isspace() for char in value):
        return ""
    try:
        parts = urlsplit(value)
    except ValueError:
        return ""
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username
        or parts.password
    ):
        return ""
    return value


def _is_soundcloud(url: str) -> bool:
    host = (urlsplit(url).hostname or "").lower()
    return host == "sndcdn.com" or host.endswith(".sndcdn.com")


def _soundcloud_variant(record: dict) -> str | None:
    identifier = record.get("id")
    if isinstance(identifier, str) and identifier.lower() in _SOUNDCLOUD_RANK:
        return identifier.lower()
    match = _SOUNDCLOUD_TOKEN_RE.search(record["url"])
    return match.group("token").lower() if match else None


def soundcloud_artwork_urls(value: object) -> list[str]:
    """Build normal SoundCloud JPEG variants from one artwork URL.

    ``SoundCloud``'s API returns a single ``artwork_url`` (usually ``-large``)
    or avatar URL; yt-dlp derives the other sizes with this same suffix
    replacement.  The original image is kept last as a fallback only.
    """
    url = https_url(value)
    if not url or not _is_soundcloud(url):
        return []
    match = _SOUNDCLOUD_IMAGE_RE.search(url)
    if not match:
        return [url]
    original_ext = match.group("ext")
    urls: list[str] = []
    for variant in ("t500x500", "large", "original"):
        ext = original_ext if variant == "original" else "jpg"
        candidate = https_url(f"{url[:match.start()]}-{variant}.{ext}{url[match.end():]}")
        if candidate and candidate not in urls:
            urls.append(candidate)
    return urls or [url]


def _number(value: object) -> float:
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return float(value)
    return 0


def _add_record(records: list[dict], raw: object, *, explicit: bool, index: int) -> None:
    if isinstance(raw, str):
        url = https_url(raw)
        if url:
            records.append({
                "url": url,
                "id": None,
                "width": 0.0,
                "height": 0.0,
                "preference": 0.0,
                "explicit": explicit,
                "index": index,
            })
        return
    if not isinstance(raw, dict):
        return
    url = https_url(raw.get("url"))
    if not url:
        return
    identifier = raw.get("id")
    records.append({
        "url": url,
        "id": identifier if isinstance(identifier, str) else None,
        "width": _number(raw.get("width")),
        "height": _number(raw.get("height")),
        "preference": _number(raw.get("preference")),
        "explicit": explicit,
        "index": index,
    })


def _collect_records(item: object) -> list[dict]:
    if not isinstance(item, dict):
        return []
    records: list[dict] = []
    pictures = item.get("thumbnails")
    index = 0
    if isinstance(pictures, list):
        for raw in pictures:
            _add_record(records, raw, explicit=False, index=index)
            index += 1
    elif isinstance(pictures, dict):
        _add_record(records, pictures, explicit=False, index=index)
        index += 1

    thumbnail = item.get("thumbnail")
    if isinstance(thumbnail, str):
        _add_record(records, thumbnail, explicit=True, index=index)
    elif isinstance(thumbnail, list):
        for raw in thumbnail:
            _add_record(records, raw, explicit=False, index=index)
            index += 1
    elif isinstance(thumbnail, dict):
        _add_record(records, thumbnail, explicit=False, index=index)

    # Preserve the richest metadata when the same URL appears in both keys.
    merged: dict[str, dict] = {}
    order: list[str] = []
    for record in records:
        url = record["url"]
        existing = merged.get(url)
        if existing is None:
            merged[url] = record
            order.append(url)
            continue
        for key in ("id", "width", "height", "preference"):
            if not existing.get(key) and record.get(key):
                existing[key] = record[key]
        existing["explicit"] = bool(existing["explicit"] or record["explicit"])
        if record.get("index", 0) > existing.get("index", 0):
            existing["index"] = record["index"]
    return [merged[url] for url in order]


def thumbnail_urls(item: object) -> list[str]:
    """Return valid HTTPS cover URLs ordered from best to worst fallback."""
    records = _collect_records(item)
    if not records:
        return []

    cloud_records = [record for record in records if _is_soundcloud(record["url"])]
    if cloud_records:
        if not any(
            _soundcloud_variant(record) in ("t500x500", "large")
            for record in cloud_records
        ):
            expanded: list[dict] | None = None
            for record in cloud_records:
                variants = soundcloud_artwork_urls(record["url"])
                if len(variants) > 1:
                    expanded = []
                    for index, variant_url in enumerate(variants):
                        variant_record = dict(record)
                        variant_record["url"] = variant_url
                        variant_record["id"] = None
                        variant_record["index"] = index
                        expanded.append(variant_record)
                    break
            if expanded:
                records = expanded + [
                    record for record in records if not _is_soundcloud(record["url"])
                ]
        deduped: dict[str, dict] = {}
        for record in records:
            deduped.setdefault(record["url"], record)
        records = list(deduped.values())
        if any(_soundcloud_variant(record) != "original" for record in records):
            records = [record for record in records if _soundcloud_variant(record) != "original"]
        records.sort(key=lambda record: (
            _SOUNDCLOUD_RANK.get(_soundcloud_variant(record), _SOUNDCLOUD_UNKNOWN_RANK),
            -record["index"],
        ))
    else:
        explicit = [record for record in records if record["explicit"]]
        rest = [record for record in records if not record["explicit"]]

        def quality(record: dict) -> tuple:
            return (
                record["width"] * record["height"],
                record["preference"],
                record["width"],
                record["height"],
                record["index"],
            )

        records = explicit[:1] + sorted(rest + explicit[1:], key=quality, reverse=True)

    urls: list[str] = []
    for record in records:
        if record["url"] not in urls:
            urls.append(record["url"])
    return urls


def thumbnail_for(item: object) -> str:
    urls = thumbnail_urls(item)
    return urls[0] if urls else ""


def thumbnail_fields(item: object, fallback: object = None) -> tuple[str, list[str]]:
    urls = thumbnail_urls(item)
    if not urls and fallback is not None:
        if isinstance(fallback, list):
            urls = thumbnail_urls({"thumbnails": fallback})
        else:
            urls = thumbnail_urls(fallback)
    return (urls[0] if urls else ""), urls
