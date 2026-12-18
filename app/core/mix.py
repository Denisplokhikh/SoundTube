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
_COLLAB = re.compile(
    r"\s*(?:,|;|/|&|\+|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*|\s+x\s+",
    re.IGNORECASE,
)


def _normalize(value, title=False):
    text = unicodedata.normalize("NFKC", value or "").casefold().replace("ё", "е")
    tokens = re.findall(r"[^\W_]+", text)
    return " ".join(t for t in tokens if not title or t not in _NOISE)


def _artist_parts(value) -> list[str]:
    text = str(value or "")
    parts: list[str] = []
    for piece in _COLLAB.split(text):
        normalized = _normalize(piece)
        if normalized and normalized not in parts:
            parts.append(normalized)
    if not parts:
        normalized = _normalize(text)
        if normalized:
            parts.append(normalized)
    return parts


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

    artists: dict[str, str] = {}
    artist_parts: dict[str, list[str]] = {}
    for track in tracks:
        k = key(track)
        if not k:
            continue
        parts = _artist_parts(track.get("artist"))
        artist = _normalize(track.get("artist")) or (parts[0] if parts else "")
        if artist or parts:
            artists[k] = artist
            artist_parts[k] = parts or ([artist] if artist else [])

    hidden_keys = {key(t) for t in tracks if t.get("hidden")}
    events = sorted(events, key=lambda e: e["at"], reverse=True)[:5000]
    if session is None:
        session = next((e["session"] for e in events if e.get("session")), "")

    taste, live, plays = Counter(), Counter(), Counter()
    finished, skipped_pen = Counter(), Counter()
    affinity = Counter()
    last_weight: dict[str, int] = {}
    for event in events:
        k = event.get("key")
        if not k:
            continue
        raw = event.get("weight") or 0
        at = event.get("at") or 0
        weight = raw * 0.5 ** (max(0, now - at) / (30 * 86400))
        if k not in last_weight:
            last_weight[k] = raw
        taste[k] += weight
        if raw < 0:
            skipped_pen[k] -= weight
        event_parts = _artist_parts(event.get("artist")) or artist_parts.get(k) or []
        if event_parts and k not in blocked:
            for part in event_parts:
                affinity[part] += weight
        if session and event.get("session") == session:
            live[k] += weight
        if raw > 0:
            plays[k] += 2 if raw >= 5 else 1
            if raw >= 3:
                finished[k] += weight
    skipped_only = {k for k, weight in last_weight.items() if weight < 0}

    liked_keys = liked - blocked
    liked_artists: set[str] = set()
    for k in liked_keys:
        liked_artists.update(artist_parts.get(k) or ([artists[k]] if artists.get(k) else []))

    followed_keys, local_keys, playlist_keys = set(), set(), set()
    followed_artists, local_artists = set(), set()
    for track in tracks:
        k = key(track)
        if not k:
            continue
        parts = artist_parts.get(k) or []
        if track.get("followed"):
            followed_keys.add(k)
            followed_artists.update(parts)
        if track.get("relative_path"):
            local_keys.add(k)
            local_artists.update(parts)
        if track.get("playlist"):
            playlist_keys.add(k)

    history_artists: set[str] = set()
    for event in events:
        if (event.get("weight") or 0) <= 0:
            continue
        k = event.get("key")
        if not k or k in blocked or k in skipped_only:
            continue
        history_artists.update(_artist_parts(event.get("artist")) or artist_parts.get(k) or [])

    current_keys = {k for k in (seed, boundary) if k}
    current_artists: set[str] = set()
    for k in current_keys:
        current_artists.update(artist_parts.get(k) or ([artists[k]] if artists.get(k) else []))
    known_artists = current_artists | liked_artists | followed_artists | local_artists | history_artists
    unavailable = (blocked | hidden_keys | skipped_only) - current_keys

    # Undirected link graph; links from hidden/skipped/disliked sources are ignored.
    links = defaultdict(set)
    for track in tracks:
        k = key(track)
        if not k or k in unavailable:
            continue
        for other in track.get("related") or ():
            if not other or other == k or other in unavailable:
                continue
            links[k].add(other)
            links[other].add(k)

    def source_weight(k: str) -> float:
        if not k or k in blocked or k in skipped_only:
            return 0.0
        weight = 0.0
        if k in current_keys:
            weight += 5.5
        if k in liked_keys:
            weight += 4.2
        if k in followed_keys:
            weight += 3.5
        if taste.get(k, 0) > 0:
            weight += 3.0 * math.tanh(taste[k] / 4.0)
        if finished.get(k, 0) > 0:
            weight += 1.2 * math.tanh(finished[k] / 2.5)
        if live.get(k, 0) > 0:
            weight += 2.0 * math.tanh(live[k] / 2.5)
        if k in playlist_keys:
            weight += 0.7
        if k in local_keys:
            weight += 0.6
        return min(weight, 8.0)

    ages = {k: i for i, k in enumerate(recent)}
    pool = []
    for copies in _recordings(tracks):
        keys = {key(t) for t in copies}
        if keys & blocked or any(t.get("hidden") or t["id"] in blocked for t in copies):
            continue
        track = next((t for t in copies if t.get("relative_path")), copies[0])
        artist = artists.get(key(track)) or _normalize(track.get("artist"))
        parts_list: list[str] = []
        for k in dict.fromkeys(key(t) for t in copies):
            for part in artist_parts.get(k) or []:
                if part not in parts_list:
                    parts_list.append(part)
        if not parts_list:
            parts_list = _artist_parts(track.get("artist"))
        parts_set = set(parts_list)
        group_artist = parts_list[0] if parts_list else artist
        local = any(t.get("relative_path") for t in copies)
        favorite = bool(keys & liked)
        followed = any(t.get("followed") for t in copies)
        playlist = any(t.get("playlist") for t in copies)
        neighbors = set()
        for k in keys:
            neighbors.update(links.get(k, ()))
        neighbors -= keys
        link_sum, link_count = 0.0, 0
        for other in sorted(neighbors):
            weight = source_weight(other)
            if weight > 0:
                link_sum += weight
                link_count += 1
        link_score = (
            min(9.0, 2.2 * math.log1p(link_sum) + 1.2 * max(0, link_count - 1))
            if link_count else 0.0
        )
        history = sum(taste.get(k, 0.0) for k in keys)
        live_total = sum(live.get(k, 0.0) for k in keys)
        replay = sum(plays[k] for k in keys)
        full = sum(finished.get(k, 0.0) for k in keys)
        skipped = sum(skipped_pen.get(k, 0.0) for k in keys)
        affinity_score = sum(affinity.get(part, 0.0) for part in parts_set)
        same_artist = bool(parts_set & current_artists)
        familiar = local or favorite or not keys.isdisjoint(last_weight)
        liked_artist = bool(parts_set & liked_artists)
        local_artist = bool(parts_set & local_artists)
        followed_artist = bool(parts_set & followed_artists)
        history_artist = bool(parts_set & history_artists)
        signals = sum(bool(flag) for flag in (
            favorite, followed, playlist, local, link_count > 0,
            history > 0, live_total > 0, full > 0, replay > 0, same_artist,
            liked_artist, local_artist, followed_artist, history_artist,
        ))
        history_pos, history_neg = max(0.0, history), max(0.0, -history)
        score = (
            4.5 * math.tanh(history_pos / 4.0)
            - 4.5 * math.tanh(history_neg / 3.0)
            + 3.2 * math.tanh(max(0.0, live_total) / 2.5)
            + 1.4 * math.tanh(full / 3.0)
            + 1.2 * math.tanh(affinity_score / 5.0)
            + 5.5 * favorite
            + 3.8 * followed
            + 1.4 * playlist
            + 1.5 * math.tanh(replay / 3.0)
            + link_score
            + 0.6 * same_artist
            + 0.35 * local
            + 0.45 * liked_artist
            + 0.55 * local_artist
            + 0.60 * history_artist
            + 0.75 * followed_artist
            + 0.55 * max(0, signals - 1)
            - 1.2 * math.tanh(skipped / 2.0)
            + 0.25 * rng.random()
        )
        reason = next(name for flag, name in (
            (favorite, "liked"), (replay >= 2, "replay"), (live_total > 0, "session"),
            (history > 0, "replay"), (link_count > 0, "similar"),
            (followed or same_artist or any(affinity.get(part, 0.0) > 0.4 for part in parts_set),
             "artist"),
            (playlist, "playlist"), (local, "local"), (True, "discovery")) if flag)
        seen = max((ages.get(k, -1) for k in keys), default=-1)
        # A new artist needs a recommendation link, not just an unfamiliar name.
        linked = link_count > 0 and keys.isdisjoint(skipped_only)
        discovery = linked and bool(parts_set) and parts_set.isdisjoint(known_artists)
        pool.append((track, reason, group_artist, familiar, score, seen, boundary in keys, linked, discovery))

    # Offset is the position in a continuous wave, not a growing slice into a finite pool.
    skip = 0 if previous else offset
    quota = {"familiar": 8, "balanced": 5, "new": 2}[mode]
    counts = Counter()
    recent_artists = [artist_parts[k][0] for k in (recent or [seed])[-3:] if artist_parts.get(k)]
    result = []
    for i in range(min(len(pool), count + skip)):
        position = i + offset - skip
        known = (position * quota) % 10 < quota
        choices = [item for item in pool if i or not item[6]]
        if not choices:
            break

        def priority(item):
            _, _, group, familiar, score, seen, _, linked, discovery = item
            repeat = counts[group] if group else 0
            explore = mode == "new" and not known and not familiar
            return (-seen, score >= -2, not group or group not in recent_artists[-1:],
                    count < 5 or familiar == known, explore and linked,
                    not group or group not in recent_artists[-3:], explore and discovery,
                    score - 2.0 * repeat - 0.5 * repeat * repeat)

        chosen = max(choices, key=priority)
        pool.remove(chosen)
        track, reason, group_artist = chosen[:3]
        if group_artist:
            counts[group_artist] += 1
            recent_artists.append(group_artist)
            if len(recent_artists) > 4:
                recent_artists.pop(0)
        if i >= skip:
            result.append(dict(track, reason=reason))
    return result
