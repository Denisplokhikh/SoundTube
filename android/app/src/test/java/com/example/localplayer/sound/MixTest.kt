package com.example.localplayer.sound

import com.example.localplayer.media.radioTail
import kotlinx.coroutines.runBlocking
import kotlin.random.Random
import org.junit.Assert.*
import org.junit.Test

class MixTest {
    private val now = 100L * 86_400_000
    private fun song(i: Int, online: Boolean = false) = SoundTrack(
        "$i", if (online) "online:youtube:$i" else "$i", "Song $i", "Artist $i", 180000, "", null,
    )

    private fun mix(
        tracks: List<SoundTrack>,
        plays: List<Listen> = emptyList(),
        ratings: List<Feedback> = emptyList(),
    ) = Mix(tracks, plays, ratings, emptyList(), now, Random(5))

    @Test fun similarOpeningSurvivesRerankingAndFiltersUnavailableCopies() = runBlocking {
        val cloud = song(8, true).copy(mediaId = "online:soundcloud:8")
        val remote = song(5, true)
        val page = listOf(cloud, song(1), song(7), remote, song(8), song(4), song(6), song(2))
        val library = (1..40).map { song(it) }
        for (mode in MixMode.values()) {
            val tail = radioTail(page, listOf("1"), setOf("4"), false, mode,
                media = { it.takeUnless { it.key == "7" } }, mix = { mix(library) })
            assertEquals(listOf(cloud, remote, song(6), song(2)), tail.take(4))
            assertTrue(tail.drop(4).isNotEmpty())
            assertFalse(tail.drop(4).any { it.key in setOf("1", "4", "8", "5", "6", "2") })
        }
        val offline = radioTail(page, listOf("1"), setOf("4"), true, MixMode.NEW,
            media = { it }, mix = { mix(emptyList()) })
        assertEquals(listOf(song(7), song(8), song(6), song(2)), offline)
    }

    @Test fun longSimilarPageStaysOrderedUntilRefillAndEmptyPageFallsBack() = runBlocking {
        val page = (1..20).map { song(it, true) }.reversed()
        val tail = radioTail(page, listOf("0"), emptySet(), false, MixMode.NEW,
            media = { it }, mix = { error("Too early for a mix") })
        assertEquals(page, tail)
        val fallback = radioTail(emptyList(), listOf("0"), emptySet(), false, MixMode.BALANCED,
            media = { it }, mix = { mix(page) })
        assertTrue(fallback.isNotEmpty())
    }

    @Test fun repeatedPlaysAndUnheardSongsByKnownArtistsHaveSeparateShelves() {
        val repeated = song(1, true)
        val fresh = song(2, true).copy(artist = repeated.artist)
        val hidden = song(3, true).copy(artist = repeated.artist)
        val plays = listOf(Listen("1", now, 178000, 3), Listen("1", now - 86400000, 175000, 3))
        val sections = mix(listOf(repeated, fresh, hidden, song(4, true)), plays,
            listOf(Feedback("3", -1, now))).sections
        assertEquals(listOf(repeated), sections["onRepeat"])
        assertEquals(listOf(fresh), sections["artists"])
    }

    @Test fun olderLikesContributeToTheProfileAndHiddenTracksStayOut() {
        val tracks = (1..16).map { song(it, online = true) }
        val audio = tracks.associate { it.key to if (it.key.toInt() <= 12)
            floatArrayOf(1f, 0f) else floatArrayOf(0f, 1f) }
        val votes = (1..13).map { Feedback(it.toString(), 1, now) } + Feedback("14", -1, now)
        val mix = Mix(tracks, emptyList(), votes, emptyList(), now, Random(5), audio = audio)
        assertEquals(13, mix.sections.getValue("liked").size)
        assertFalse(mix.sections.getValue("personal").any { it.key == "14" })
        val profile = audio.meanDirection((1..13).map { it.toString() })!!
        assertTrue(profile.dot(audio["15"]) > 0.0)
        assertEquals(1.0, profile.dot(profile), 0.0001)
    }

    @Test fun guestLikeOutweighsThreeRecentPlaysAndRemovingItChangesThePick() {
        val songs = (1..6).map { song(it, online = true) }
        val audio = songs.associate { it.key to if (it.key in setOf("1", "6"))
            floatArrayOf(1f, 0f) else floatArrayOf(0f, 1f) }
        val history = (2..4).map { Listen(it.toString(), now, 170000, 3) }
        fun pick(votes: List<Feedback>): String {
            val mix = Mix(songs, history, votes, emptyList(), now, Random(5), audio = audio)
            return mix.next(1, MixMode.NEW, emptyList(), null, setOf("1"), 1).single().key
        }
        assertEquals("6", pick(listOf(Feedback("1", 1, now))))
        assertEquals("5", pick(emptyList()))
    }

    @Test fun audioNeighborsInfluenceRadioButNeverOverrideDislikes() {
        val audio = mapOf("1" to floatArrayOf(1f, 0f), "2" to floatArrayOf(0f, 1f),
            "3" to floatArrayOf(1f, 0f), "4" to floatArrayOf(1f, 0f))
        val mix = Mix((1..4).map { song(it) }, emptyList(), listOf(Feedback("4", -1, now)),
            emptyList(), now, Random(5), audio = audio)
        assertEquals("3", mix.next(1, MixMode.FAMILIAR, listOf("1"), "1").single().key)
        assertEquals(0.0, audio.similarity("1", "missing"), 0.0)
        assertEquals(0.0, audio.similarity("1", "2"), 0.0)
    }

    @Test fun importedLikesSeedFirstPlayWithoutOverwritingLocalFeedback() {
        val tracks = listOf(song(1, true), song(2, true), song(3, true))
        val library = YouTubeSnapshot(mapOf("LM" to YouTubeList("", tracks.take(2))))
        val ratings = library.ratings(listOf(Feedback("2", -1, now)))
        val mix = Mix(tracks, emptyList(), ratings, emptyList(), now, Random(5))
        assertEquals(listOf(song(1, true)), mix.seeds)
        assertEquals("1", mix.next(1, MixMode.BALANCED, emptyList(), null).single().key)
        assertEquals(listOf(song(1, true)), mix.sections.getValue("liked"))
        assertFalse(mix.sections.getValue("personal").any { it.key == "2" })
    }

    @Test fun offlineHeartsSurviveStaleRefreshAndKeepOtherPlaylistMembership() {
        val one = song(1, true)
        val two = song(2, true)
        val remote = mapOf("LM" to YouTubeList("", listOf(one)), "PL" to YouTubeList("Road", listOf(one)))
        val changed = YouTubeSnapshot(remote).editLike(one, false).editLike(two, true)
            .editLike(two, false).editLike(two, true).merge(remote)
        assertEquals(listOf(two), changed.likes)
        assertEquals(mapOf("1" to false, "2" to true), changed.pending)
        assertEquals(listOf(one), changed.lists["PL"]?.tracks)
        assertEquals(listOf("2", "3"), changed.ratings(listOf(Feedback("2", 1, now), Feedback("3", 1, now))).map { it.key })
        assertEquals(listOf(one), changed.copy(pending = emptyMap()).merge(remote).likes)
    }

    @Test fun cachedLibraryKeepsPlaylistMembershipButOnlyOnePlayableCopy() {
        val one = song(1, true)
        val snapshot = YouTubeSnapshot(linkedMapOf(
            "LM" to YouTubeList("", listOf(one)),
            "PL1" to YouTubeList("Road", listOf(song(2, true), one)),
        ))
        val json = kotlinx.serialization.json.Json
        val restored = json.decodeFromString<YouTubeSnapshot>(json.encodeToString(YouTubeSnapshot.serializer(), snapshot))
        assertEquals(listOf("1", "2"), restored.songs.keys.toList())
        assertEquals(listOf(one), restored.likes)
        assertEquals(listOf(song(2, true), one), restored.lists.getValue("PL1").tracks)
    }

    @Test fun weightUsesListeningTimeOnly() {
        assertEquals(-3, listenWeight(14000, 190000, true, false))
        assertEquals(0, listenWeight(14000, 190000, false, false))
        assertEquals(0, listenWeight(15000, 190000, true, false))
        assertEquals(1, listenWeight(30000, 190000, false, false))
        assertEquals(3, listenWeight(80000, 100000, false, false))
        assertEquals(5, listenWeight(80000, 100000, false, true))
        assertEquals(3, listenWeight(10000, 11000, false, false))
    }

    @Test fun allRatiosAndFiftySongWindow() {
        val mix = mix((1..220).map { song(it, it % 2 == 0) })
        for (mode in MixMode.entries) {
            val previous = (1..50).map { it.toString() }
            val songs = mix.next(20, mode, previous, null)
            assertEquals(20, songs.size)
            assertEquals(2 * mode.familiar, songs.count { !it.online })
            assertEquals(20, songs.distinct().size)
            assertFalse(songs.any { it.key in previous })
        }
    }

    @Test fun thirtyTransitionsRefillWithoutRepeatingOrChoosingSameArtist() {
        val mix = mix((1..100).map { song(it).copy(artist = "Name ${it % 6}") })
        val queue = mutableListOf<SoundTrack>()
        repeat(36) { index ->
            if (queue.size - index <= 5) {
                queue += mix.next(20, MixMode.BALANCED, queue.map { it.key }, null)
            }
            if (index > 0) assertNotEquals(queue[index - 1].artist, queue[index].artist)
        }
        assertEquals(queue.size, queue.distinct().size)
    }

    @Test fun guestRadioDoesNotRecycleItsOnlyFamiliarSong() {
        val songs = (1..23).map { song(it, online = true) }
        val guest = mix(songs, listOf(Listen("1", now, 175000, 3)))
        for (mode in MixMode.entries) {
            val queue = guest.next(20, mode, listOf("1"), "1", offset = 1)
            assertEquals(20, queue.size)
            assertEquals(21, (listOf("1") + queue.map { it.key }).distinct().size)
        }
    }

    @Test fun exhaustedGuestPoolRotatesAllPlayableTracks() {
        val songs = (1..6).map { song(it, online = true) }
        val guest = mix(songs, listOf(Listen("1", now, 175000, 3)))
        val queue = guest.next(20, MixMode.BALANCED, listOf("1"), "1", offset = 1)
        for (window in (listOf("1") + queue.map { it.key }).windowed(6)) {
            assertEquals(6, window.distinct().size)
        }
    }

    @Test fun smallLibraryNeverLoopsOneOrHiddenTrack() {
        val songs = mix(listOf(song(1), song(2), song(3)), ratings = listOf(Feedback("3", -1, now)))
            .next(30, MixMode.NEW, listOf("1"), null)
        assertEquals(List(30) { if (it % 2 == 0) "2" else "1" }, songs.map { it.key })
        assertTrue(mix(listOf(song(1))).next(20, MixMode.NEW, listOf("1"), null).isEmpty())
        assertTrue(mix(emptyList()).next(20, MixMode.NEW, emptyList(), null).isEmpty())
    }

    @Test fun canManuallyRestartTheOnlyTrack() {
        val only = song(1)
        val library = mix(listOf(only), listOf(Listen("1", now, 170000, 3)))
        assertEquals(listOf(only), library.next(1, MixMode.NEW, emptyList(), null))
        assertTrue(library.next(20, MixMode.NEW, listOf("1"), null).isEmpty())
    }

    @Test fun recentSkipOutweighsAnOldPlayButDoesNotDisableExplicitLike() {
        val history = listOf(Listen("1", now, 4000, -3), Listen("1", now - 60L * 86400000, 180000, 3))
        val candidates = listOf(song(1), song(2))
        assertEquals("2", mix(candidates, history).sections.getValue("personal").first().key)
        assertEquals("1", mix(candidates, history, listOf(Feedback("1", 1, now)))
            .sections.getValue("personal").first().key)
    }

    @Test fun downloadedCopyWinsAndDifferentVersionsSurvive() {
        val local = song(1)
        val copy = local.copy(mediaId = "online:youtube:1")
        val upload = copy.copy(key = "2", title = "Song 1 (Official Audio)", mediaId = "online:youtube:2")
        val live = copy.copy(key = "3", duration = 215000, mediaId = "online:youtube:3")
        assertEquals(setOf(local, live), mix(listOf(copy, upload, live, local)).sections.getValue("personal").toSet())
    }

    @Test fun followedRecordingsGetABoostButHiddenSongsStayHidden() {
        val songs = (1..4).map { song(it).copy(artist = "Same name") }
        val result = Mix(songs, emptyList(), listOf(Feedback("3", -1, now), Feedback("4", 1, now)),
            emptyList(), now, Random(5), followedSongs = setOf("2", "3"))
        assertEquals(listOf("4", "2", "1"), result.sections.getValue("personal").map { it.key })
    }

    @Test fun preferenceAndHistoryAffectSections() {
        val items = (1..5).map { song(it, true) }
        val plays = listOf(Listen("2", now, 1200, -3), Listen("3", now - 15L * 86400000, 160000, 3))
        val result = mix(items, plays, listOf(Feedback("3", 1, now), Feedback("4", -1, now))).sections
        assertEquals(listOf("2", "3"), result.getValue("recent").map { it.key })
        assertEquals(listOf("3"), result.getValue("again").map { it.key })
        assertEquals("3", result.getValue("personal").first().key)
        assertEquals("2", result.getValue("personal").last().key)
        assertEquals(setOf("1","5"), result.getValue("discover").map { it.key }.toSet())
    }
}
