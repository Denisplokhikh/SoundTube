"""Local ranking for My Sound. All times are in seconds."""
from __future__ import annotations

import math
import random
import re
import time
import unicodedata
from collections import Counter, defaultdict
from urllib.parse import urlsplit

from app.core.similar import youtube_video_id


def key(track: dict) -> str:
    source = track.get("source")
    identifier = track.get("source_id") or ""
    if identifier.startswith(("youtube:", "soundcloud:")):
        return identifier
    if identifier and source in ("youtube", "soundcloud"):
        return f"{source}:{identifier}"
    if re.fullmatch(r"[\w-]{11}", identifier, re.ASCII):
        return f"youtube:{identifier}"
    url = track.get("source_url") or ""
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").removeprefix("www.")
        if host == "soundcloud.com" or host.endswith(".soundcloud.com"):
            path = parts.path.rstrip("/").casefold()
            match = re.fullmatch(r"/tracks/(\d+)", path)
            return "soundcloud:" + (match[1] if match else host + path)
        if host in ("youtu.be", "youtube.com") or host.endswith(".youtube.com"):
            if video := youtube_video_id(url):
                return f"youtube:{video}"
    except ValueError:
        pass
    return track.get("id") or ""


def listen_weight(played: float, duration: float | None, skipped: bool, repeat: bool) -> int:
    if duration and duration > 0 and played >= duration * 0.8:
        weight = 3
    elif skipped and played < 15:
        return -3
    elif played >= 30:
        weight = 1
    else:
        return 0
    return weight + (2 if repeat else 0)


_NOISE = {"official", "video", "audio", "lyrics", "lyric", "visualizer", "visualiser", "hd", "hq", "4k", "mv"}


def _normalize(value, title=False):
    text = unicodedata.normalize("NFKC", value or "").casefold().replace("ё", "е")
    tokens = re.findall(r"[^\W_]+", text)
    return " ".join(t for t in tokens if not title or t not in _NOISE)


def _recordings(tracks):
    # Keys join exact copies. Metadata only joins known, close durations.
    groups = defaultdict(list)
    for track in tracks:
        if k := key(track):
            groups[k].append(track)
    buckets = defaultdict(list)
    for copies in groups.values():
        track = copies[0]
        artist = _normalize(track.get("artist"))
        title = _normalize(track.get("title"), title=True)
        duration = track.get("duration") or 0
        if not artist or not title or duration <= 0:
            yield copies
            continue
        buckets[artist, title].append((duration, copies))
    for bucket in buckets.values():
        # Group by distance to the first version, not by transitive proximity.
        ordered = sorted(bucket, key=lambda pair: pair[0])
        start, merged = ordered[0]
        for duration, copies in ordered[1:]:
            if duration > start + 3:
                yield merged
                start, merged = duration, copies
            else:
                merged.extend(copies)
        yield merged


def rank(tracks, events, ratings, *, mode="balanced", previous=(), seed="", exclude=(),
         offset=0, count=20, now=None, rng=None, session=None):
    """Select a varied continuation. A history-free request can also page a fixed pool."""
    if count <= 0:
        return []
    now = time.time() if now is None else now
    rng = rng or random
    aliases = {t["id"]: key(t) for t in tracks}
    seed = aliases.get(seed, seed)
    recent = [aliases.get(k, k) for k in previous[-50:]]
    boundary = recent[-1] if recent else seed
    blocked = set(exclude) | {k for k, value in ratings.items() if value < 0}
    liked = {key(t) for t in tracks if t.get("liked")} | {k for k, v in ratings.items() if v > 0}
    artists = {key(t): _normalize(t.get("artist")) for t in tracks}
    taste, affinity, current, plays = Counter(), Counter(), Counter(), Counter()
    events = sorted(events, key=lambda e: e["at"], reverse=True)[:5000]
    if session is None:
        session = next((e["session"] for e in events if e.get("session")), "")
    for event in events:
        k = event["key"]
        weight = event["weight"] * 0.5 ** (max(0, now - event["at"]) / (30 * 86400))
        taste[k] += weight
        artist = _normalize(event.get("artist")) or artists.get(k)
        if artist and k not in blocked:
            affinity[artist] += weight
        if session and event.get("session") == session:
            current[k] += weight
        if weight > 0:
            plays[k] += 2 if event["weight"] >= 5 else 1
    for k in liked - blocked:
        if artists.get(k):
            affinity[artists[k]] += 2

    related = defaultdict(set)
    for track in tracks:
        k = key(track)
        for other in track.get("related") or ():
            if k not in blocked and other not in blocked:
                related[k].add(other)
                related[other].add(k)

    ages = {k: i for i, k in enumerate(recent)}
    pool = []
    for copies in _recordings(tracks):
        keys = {key(t) for t in copies}
        if keys & blocked or any(t.get("hidden") or t["id"] in blocked for t in copies):
            continue
        track = next((t for t in copies if t.get("relative_path")), copies[0])
        artist = artists[key(track)]
        local = bool(track.get("relative_path"))
        favorite = bool(keys & liked)
        familiar = local or favorite or any(k in taste for k in keys)
        followed = any(t.get("followed") for t in copies)
        playlist = any(t.get("playlist") for t in copies)
        neighbors = set().union(*(related.get(k, ()) for k in keys)) - keys
        similarity = max((5 if k == seed else 4 if k in liked else 2.5 if taste[k] > 0 else 0
                          for k in neighbors), default=0)
        history = sum(taste[k] for k in keys)
        live = sum(current[k] for k in keys)
        replay = sum(plays[k] for k in keys)
        same_artist = bool(artist and artist == artists.get(seed))
        score = (5 * math.tanh(history / 4) + 4 * math.tanh(live / 2.5)
                 + 3 * math.tanh(affinity[artist] / 5) + 5.5 * favorite
                 + 4 * followed + 1.5 * playlist + 1.5 * same_artist
                 + similarity + 0.4 * local + 0.25 * rng.random())
        reason = next(name for flag, name in (
            (favorite, "liked"), (replay >= 2, "replay"), (live > 0, "session"),
            (history > 0, "replay"), (similarity, "similar"),
            (followed or same_artist or affinity[artist] > 0.4, "artist"),
            (playlist, "playlist"), (local, "local"), (True, "discovery")) if flag)
        seen = max((ages.get(k, -1) for k in keys), default=-1)
        pool.append((track, reason, artist, familiar, score, seen, boundary in keys))

    # Offset is the position in a continuous wave, not a growing slice into a finite pool.
    skip = 0 if previous else offset
    quota = {"familiar": 8, "balanced": 5, "new": 2}[mode]
    last_artist = artists.get(boundary)
    counts = Counter()
    result = []
    for i in range(min(len(pool), count + skip)):
        position = i + offset - skip
        known = (position * quota) % 10 < quota
        choices = [item for item in pool if i or not item[6]]
        if not choices:
            break

        def priority(item):
            _, _, artist, familiar, score, seen, _ = item
            return (-seen, not artist or artist != last_artist, score >= -2,
                    count < 5 or familiar == known, score - 1.2 * counts[artist])

        chosen = max(choices, key=priority)
        pool.remove(chosen)
        track, reason, last_artist = chosen[:3]
        if last_artist:
            counts[last_artist] += 1
        if i >= skip:
            result.append(dict(track, reason=reason))
    return result
