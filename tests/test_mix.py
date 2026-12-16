from __future__ import annotations

import random

import pytest

from app.core import mix

NOW = 2_000_000_000.0


def make_track(
    track_id: str,
    *,
    title: str | None = None,
    artist: str | None = None,
    duration: float = 200.0,
    source_id: str | None = None,
    **extra,
) -> dict:
    track = {
        "id": track_id,
        "title": title if title is not None else f"Song {track_id}",
        "artist": artist if artist is not None else f"Artist {track_id}",
        "duration": duration,
        "relative_path": None,
        "source": "youtube",
        "source_id": source_id if source_id is not None else track_id,
        "source_url": "",
    }
    track.update(extra)
    return track


def reason_by_id(rows: list[dict]) -> dict[str, str]:
    return {row["id"]: row["reason"] for row in rows}


def test_key_youtube_and_fallback():
    assert (
        mix.key({"id": "x", "source": "youtube", "source_id": "abcdefghijk"})
        == "youtube:abcdefghijk"
    )
    assert (
        mix.key({"id": "x", "source": "youtube", "source_id": "youtube:abcdefghijk"})
        == "youtube:abcdefghijk"
    )
    assert (
        mix.key({"id": "x", "source_url": "https://youtu.be/abcdefghijk?t=10"})
        == "youtube:abcdefghijk"
    )
    assert (
        mix.key(
            {
                "id": "x",
                "source_url": "https://www.youtube.com/watch?v=abcdefghijk&list=RD",
            }
        )
        == "youtube:abcdefghijk"
    )
    assert (
        mix.key({"id": "x", "source_url": "https://www.youtube.com/shorts/abcdefghijk"})
        == "youtube:abcdefghijk"
    )
    assert mix.key({"id": "local:42"}) == "local:42"
    assert mix.key({"id": "youtube:abcdefghijk"}) == "youtube:abcdefghijk"
    assert mix.key({"id": "x", "source": "local", "source_id": "local-id"}) == "x"


def test_key_soundcloud_and_local_copy_url_compatibility():
    assert (
        mix.key({"id": "x", "source": "soundcloud", "source_id": "123"})
        == "soundcloud:123"
    )
    assert (
        mix.key({"id": "x", "source_id": "soundcloud:456"}) == "soundcloud:456"
    )
    online = {
        "id": "online",
        "source": "soundcloud",
        "source_url": "https://soundcloud.com/artist/track?si=abc",
    }
    local = {
        "id": "local",
        "source": "local",
        "relative_path": "music/track.mp3",
        "source_url": "https://soundcloud.com/artist/track/",
    }
    assert mix.key(online) == mix.key(local)
    assert mix.key(online).startswith("soundcloud:")
    assert (
        mix.key(
            {
                "id": "api",
                "source": "local",
                "source_url": "https://api.soundcloud.com/tracks/98765",
            }
        )
        == "soundcloud:98765"
    )
    assert (
        mix.key(
            {
                "id": "api-online",
                "source": "soundcloud",
                "source_id": "98765",
                "source_url": "https://api.soundcloud.com/tracks/98765",
            }
        )
        == "soundcloud:98765"
    )


@pytest.mark.parametrize(
    "played,duration,skipped,repeat,expected",
    [
        (10, 200, True, False, -3),
        (14.9, 200, True, False, -3),
        (5, 200, True, True, -3),
        (15, 200, True, False, 0),
        (29.9, 100, False, False, 0),
        (30, 100, False, False, 1),
        (40, 100, False, False, 1),
        (40, 100, False, True, 3),
        (80, 100, False, False, 3),
        (100, 100, False, True, 5),
        (90, 100, True, False, 3),
        (10, 10, False, False, 3),
        (8, 10, False, True, 5),
    ],
)
def test_listen_weight_rules(played, duration, skipped, repeat, expected):
    assert mix.listen_weight(played, duration, skipped, repeat) == expected


def test_rank_returns_copies_with_reason_and_excludes_hidden_and_excluded():
    visible = make_track("v1")
    hidden = make_track("v2", hidden=True)
    excluded = make_track("v3")
    rows = mix.rank(
        [visible, hidden, excluded],
        [],
        {},
        exclude={mix.key(excluded)},
        now=NOW,
    )
    assert [row["id"] for row in rows] == ["v1"]
    assert rows[0]["reason"] == "discovery"
    assert rows[0] is not visible
    assert "reason" not in visible


def test_local_copy_preferred_and_duplicates_collapsed():
    online = make_track("v1", source_id="vid00000001")
    local = make_track(
        "v1-local",
        source_id="vid00000001",
        relative_path="Artist/Song.mp3",
        source="local",
    )
    rows = mix.rank([online, local], [], {}, now=NOW)
    assert len(rows) == 1
    assert rows[0]["id"] == "v1-local"
    assert rows[0]["relative_path"] == "Artist/Song.mp3"
    assert rows[0]["reason"] == "local"


def test_reuploads_deduplicated_by_text_and_duration_but_remixes_stay():
    original = make_track(
        "r1",
        title="Song (Official Video)",
        artist="The Band",
        duration=200,
        source_id="reupload001",
    )
    reupload = make_track(
        "r2",
        title="Song",
        artist="the band!",
        duration=203,
        source_id="reupload002",
    )
    remix = make_track(
        "r3",
        title="Song (Remix)",
        artist="The Band",
        duration=200,
        source_id="reupload003",
    )
    other_duration = make_track(
        "r4",
        title="Song",
        artist="The Band",
        duration=204,
        source_id="reupload004",
    )
    rows = mix.rank(
        [original, reupload, remix, other_duration],
        [],
        {},
        count=20,
        now=NOW,
    )
    ids = {row["id"] for row in rows}
    # original/reupload collapsed до одной копии, remix и другой длительности остаются.
    assert len(ids & {"r1", "r2"}) == 1
    assert "r3" in ids
    assert "r4" in ids
    assert len(rows) == 3


def test_small_pool_does_not_multiply_duplicates():
    tracks = [
        make_track("s1", title="Same", artist="A", duration=100, source_id="same0000001"),
        make_track("s2", title="Same", artist="A", duration=101, source_id="same0000002"),
        make_track("s3", title="Different", artist="B", duration=100, source_id="diff0000001"),
    ]
    rows = mix.rank(tracks, [], {}, count=20, now=NOW)
    assert len(rows) == 2


def test_long_term_taste_decays_over_30_days():
    recent = make_track("recent")
    old = make_track("old")
    events = [
        {"key": mix.key(recent), "artist": recent["artist"], "at": NOW - 86400, "weight": 3, "played": 200, "session": "s"},
        {"key": mix.key(old), "artist": old["artist"], "at": NOW - 30 * 86400, "weight": 3, "played": 200, "session": "s"},
    ]
    rows = mix.rank([old, recent], events, {}, count=2, now=NOW)
    assert [row["id"] for row in rows] == ["recent", "old"]


def test_current_session_and_skips_affect_ranking():
    positive_old = make_track("old-positive")
    skipped_now = make_track("current-skip")
    neutral = make_track("neutral")
    events = [
        {
            "key": mix.key(skipped_now),
            "artist": skipped_now["artist"],
            "at": NOW - 60,
            "weight": -3,
            "played": 5,
            "session": "current",
        },
        {
            "key": mix.key(positive_old),
            "artist": positive_old["artist"],
            "at": NOW - 20 * 86400,
            "weight": 3,
            "played": 200,
            "session": "previous",
        },
    ]
    rows = mix.rank(
        [positive_old, skipped_now, neutral],
        events,
        {},
        count=3,
        now=NOW,
    )
    ids = [row["id"] for row in rows]
    assert ids.index("current-skip") > ids.index("neutral")
    assert ids.index("current-skip") > ids.index("old-positive")


def test_ratings_and_likes_override_neutral_and_disliked():
    liked = make_track("liked", liked=True)
    rated_up = make_track("rated-up")
    disliked = make_track("disliked")
    neutral = make_track("neutral")
    ratings = {mix.key(rated_up): 1, mix.key(disliked): -1}
    rows = mix.rank(
        [disliked, neutral, rated_up, liked],
        [],
        ratings,
        count=4,
        now=NOW,
    )
    ids = [row["id"] for row in rows]
    reasons = reason_by_id(rows)
    assert ids.index("liked") < ids.index("neutral")
    assert ids.index("rated-up") < ids.index("neutral")
    assert "disliked" not in ids
    assert reasons["liked"] == "liked"
    assert reasons["rated-up"] == "liked"


def test_related_seed_followed_playlist_and_artist_reasons():
    seed_key = "youtube:seedvid0001"
    seed_hidden = make_track(
        "seed-hidden",
        artist="Seed Artist",
        source_id="seedvid0001",
        hidden=True,
    )
    related = make_track("related-track", artist="Rel Artist", related=[seed_key])
    followed = make_track("followed-track", artist="Follow Artist", followed=True)
    playlist = make_track("playlist-track", artist="Playlist Artist", playlist=True)
    same_artist = make_track("same-artist", artist="Seed Artist")
    plain = make_track("plain-track", artist="Plain Artist")
    rows = mix.rank(
        [plain, playlist, related, followed, same_artist, seed_hidden],
        [],
        {},
        seed=seed_key,
        count=10,
        now=NOW,
    )
    reasons = reason_by_id(rows)
    assert reasons["related-track"] == "similar"
    assert reasons["followed-track"] == "artist"
    assert reasons["playlist-track"] == "playlist"
    assert reasons["same-artist"] == "artist"
    assert reasons["plain-track"] == "discovery"
    ids = [row["id"] for row in rows]
    assert ids.index("related-track") < ids.index("plain-track")


def test_related_to_liked_track_gets_similar_reason():
    liked = make_track("liked-source", liked=True)
    related = make_track("related", related=[mix.key(liked)])
    rows = mix.rank([liked, related], [], {}, count=2, now=NOW)
    assert reason_by_id(rows)["related"] == "similar"

    # Связь может быть указана и на стороне источника.
    source = make_track("reverse-source", liked=True, related=[mix.key(plain := make_track("reverse-target"))])
    rows = mix.rank([source, plain], [], {}, count=2, now=NOW)
    assert reason_by_id(rows)["reverse-target"] == "similar"


def test_session_replay_and_repeat_reasons():
    session_track = make_track("session-track")
    replay_track = make_track("replay-track")
    events = [
        {
            "key": mix.key(session_track),
            "artist": session_track["artist"],
            "at": NOW - 100,
            "weight": 3,
            "played": 200,
            "session": "s2",
        },
        {
            "key": mix.key(replay_track),
            "artist": replay_track["artist"],
            "at": NOW - 200,
            "weight": 3,
            "played": 200,
            "session": "s2",
        },
        {
            "key": mix.key(replay_track),
            "artist": replay_track["artist"],
            "at": NOW - 300,
            "weight": 3,
            "played": 200,
            "session": "s2",
        },
    ]
    rows = mix.rank([session_track, replay_track], events, {}, count=2, now=NOW)
    reasons = reason_by_id(rows)
    assert reasons["session-track"] == "session"
    assert reasons["replay-track"] == "replay"

    # Явный повтор в одном событии (80% + repeat = 5) тоже даёт replay.
    explicit_repeat = make_track("explicit-repeat")
    events = [
        {
            "key": mix.key(explicit_repeat),
            "artist": explicit_repeat["artist"],
            "at": NOW - 10,
            "weight": mix.listen_weight(200, 200, False, True),
            "played": 200,
            "session": "s",
        }
    ]
    assert reason_by_id(
        mix.rank([explicit_repeat], events, {}, count=1, now=NOW)
    )["explicit-repeat"] == "replay"


@pytest.mark.parametrize(
    "mode,expected_familiar",
    [("familiar", 8), ("balanced", 5), ("new", 2)],
)
def test_mode_familiar_ratio_per_ten(mode, expected_familiar):
    familiar = [
        make_track(f"fam-{i}", artist=f"Fam Artist {i}", liked=True)
        for i in range(30)
    ]
    fresh = [
        make_track(f"new-{i}", artist=f"New Artist {i}", duration=201)
        for i in range(30)
    ]
    familiar_ids = {track["id"] for track in familiar}
    rows = mix.rank(
        familiar + fresh,
        [],
        {},
        mode=mode,
        count=10,
        now=NOW,
    )
    assert len(rows) == 10
    assert sum(1 for row in rows if row["id"] in familiar_ids) == expected_familiar


def test_mode_falls_back_when_not_enough_familiar():
    familiar = make_track("only-familiar", liked=True)
    fresh = [make_track(f"fresh-{i}", artist=f"Fresh {i}") for i in range(9)]
    rows = mix.rank([familiar, *fresh], [], {}, mode="familiar", count=10, now=NOW)
    assert len(rows) == 10
    assert rows[0]["id"] == "only-familiar"
    assert sum(1 for row in rows if row["id"] == "only-familiar") == 1


def test_recent_50_penalty_and_no_immediate_repeat():
    first = make_track("first")
    second = make_track("second")
    # Последний в previous не должен идти первым.
    rows = mix.rank([first, second], [], {}, previous=[mix.key(second)], count=2, now=NOW)
    assert rows[0]["id"] == "first"

    # Единственный трек, совпадающий с предыдущим, не повторяется подряд.
    assert mix.rank([first], [], {}, previous=[mix.key(first)], now=NOW) == []
    assert mix.rank([first], [], {}, seed=mix.key(first), now=NOW) == []

    # Ключ старше последних 50 в previous уже не штрафуется.
    filler = [f"youtube:filler{i:04d}" for i in range(50)]
    old_previous = [mix.key(first), *filler]
    rows = mix.rank([first, second], [], {}, previous=old_previous, count=1, now=NOW, rng=random.Random(3))
    assert rows == mix.rank([first, second], [], {}, previous=filler, count=1, now=NOW, rng=random.Random(3))


def test_previous_penalty_orders_recent_below_unseen():
    recent = make_track("recent")
    unseen = make_track("unseen")
    rows = mix.rank(
        [recent, unseen],
        [],
        {},
        previous=[mix.key(recent)],
        count=2,
        now=NOW,
    )
    ids = [row["id"] for row in rows]
    assert ids.index("unseen") < ids.index("recent")


def test_artist_diversity_avoids_adjacent_same_artist():
    same_artist = [
        make_track(f"same-{i}", artist="Same Artist", liked=True)
        for i in range(5)
    ]
    others = [make_track(f"other-{i}", artist=f"Other {i}") for i in range(5)]
    rows = mix.rank([*same_artist, *others], [], {}, count=6, now=NOW)
    artists = [row["artist"] for row in rows]
    assert all(left != right for left, right in zip(artists, artists[1:]))


def test_seed_not_first_but_can_appear_later():
    seed_track = make_track("seed-track")
    other = make_track("other-track", artist="Other Artist")
    rows = mix.rank(
        [seed_track, other],
        [],
        {},
        seed=mix.key(seed_track),
        count=2,
        now=NOW,
    )
    assert rows[0]["id"] == "other-track"
    assert len(rows) == 2


def test_continuation_uses_offset_for_mode_not_for_slicing():
    songs = [make_track(str(i), liked=i < 20) for i in range(40)]
    rows = mix.rank(songs, [], {}, previous=["youtube:0"], offset=100, count=20)
    assert len(rows) == 20
    assert rows[0]["id"] != "0"
    for start in (0, 10):
        assert sum(t.get("liked", False) for t in rows[start:start+10]) == 5


def test_hidden_reupload_cannot_return_as_a_download():
    tracks = [make_track("remote"), make_track("download", relative_path="a.mp3",
              title="Song remote", artist="Artist remote")]
    assert not mix.rank(tracks, [], {"youtube:remote": -1}, exclude=["youtube:remote"])


def test_deterministic_rng_and_offset_pagination():
    # Одинаковые по скору треки проверяют детерминизм jitter'а.
    tracks = [
        make_track(f"t{i}", artist=f"Artist {i}", duration=200)
        for i in range(24)
    ]
    full = mix.rank(
        tracks,
        [],
        {},
        mode="balanced",
        count=10,
        now=NOW,
        rng=random.Random(42),
    )
    again = mix.rank(
        tracks,
        [],
        {},
        mode="balanced",
        count=10,
        now=NOW,
        rng=random.Random(42),
    )
    assert [row["id"] for row in full] == [row["id"] for row in again]

    page = mix.rank(
        tracks,
        [],
        {},
        mode="balanced",
        offset=5,
        count=5,
        now=NOW,
        rng=random.Random(42),
    )
    assert [row["id"] for row in page] == [row["id"] for row in full[5:]]


def test_many_events_are_capped_without_crashing_and_newest_win():
    target = make_track("target")
    other = make_track("other")
    events = [
        {
            "key": mix.key(other),
            "artist": other["artist"],
            "at": NOW - 1000 - i,
            "weight": -1,
            "played": 5,
            "session": "s",
        }
        for i in range(6000)
    ]
    events.append(
        {
            "key": mix.key(target),
            "artist": target["artist"],
            "at": NOW - 10,
            "weight": 3,
            "played": 200,
            "session": "s",
        }
    )
    rows = mix.rank([other, target], events, {}, count=2, now=NOW)
    assert [row["id"] for row in rows] == ["target", "other"]
