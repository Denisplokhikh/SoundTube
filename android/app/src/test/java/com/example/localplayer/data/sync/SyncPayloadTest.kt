package com.example.localplayer.data.sync

import com.example.localplayer.domain.util.TrackIds
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/** Контракт с десктопным экспортом: ссылки и плейлисты, без идентификаторов. */
class SyncPayloadTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `parses desktop export and derives track ids from urls`() {
        val text = """
            {
              "version": 1,
              "exportedAt": "2026-11-02T12:00:00+00:00",
              "tracks": [
                {"url": "https://youtu.be/dQw4w9WgXcQ", "title": "One", "artist": "Artist", "platform": "youtube"},
                {"url": "https://soundcloud.com/artist/two", "title": "Two", "artist": "Artist", "platform": "soundcloud"}
              ],
              "playlists": [
                {"name": "Любимое", "tracks": ["https://youtu.be/dQw4w9WgXcQ"]}
              ]
            }
        """.trimIndent()

        val payload = json.decodeFromString<SyncPayload>(text)

        assertEquals(1, payload.version)
        assertEquals(2, payload.tracks.size)
        assertEquals("yt:dQw4w9WgXcQ", TrackIds.forUrl(payload.tracks[0].url))
        assertEquals("sc:artist/two", TrackIds.forUrl(payload.tracks[1].url))
        assertEquals("Любимое", payload.playlists.single().name)
    }

    @Test
    fun `lan manifest gives source-less files and alternate copies distinct stable ids`() {
        val payload = json.decodeFromString<SyncPayload>(
            """
            {
              "version": 2,
              "tracks": [
                {"url": "https://youtu.be/dQw4w9WgXcQ", "relative_path": "one.m4a"},
                {"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "relative_path": "copy.flac"},
                {"url": "", "relative_path": "Артист/Локальный трек.mp3"}
              ],
              "playlists": [{"name": "Mix", "tracks": ["copy.flac", "Артист/Локальный трек.mp3"]}]
            }
            """.trimIndent(),
        )
        val server = "http://192.168.1.10:8765"
        val ids = payload.lanTrackIds(server)

        assertEquals("yt:dQw4w9WgXcQ", ids["one.m4a"])
        assertEquals(3, ids.values.toSet().size)
        assertEquals(2, payload.playlists.single().tracks.count { it in ids })
        assertEquals(ids, payload.lanTrackIds(server))
        assertNotEquals(ids["copy.flac"], payload.lanTrackIds("http://192.168.1.20:8765")["copy.flac"])
    }

    @Test
    fun `optional fields have defaults`() {
        val payload = json.decodeFromString<SyncPayload>(
            """{"version":1,"tracks":[{"url":"https://youtu.be/dQw4w9WgXcQ"}]}""",
        )

        assertEquals("", payload.tracks.single().title)
        assertEquals("", payload.tracks.single().artist)
        assertEquals(null, payload.tracks.single().platform)
        assertEquals(emptyList<SyncPlaylist>(), payload.playlists)
    }

    @Test
    fun `duration from the export becomes milliseconds`() {
        val payload = json.decodeFromString<SyncPayload>(
            """{"tracks":[{"url":"https://youtu.be/dQw4w9WgXcQ","duration":187.4}]}""",
        )

        assertEquals(187_400L, payload.tracks.single().durationMs)
    }

    @Test
    fun `missing duration is unknown rather than zero seconds`() {
        val withoutDuration = json.decodeFromString<SyncPayload>(
            """{"tracks":[{"url":"https://youtu.be/dQw4w9WgXcQ"}]}""",
        )
        val zeroDuration = json.decodeFromString<SyncPayload>(
            """{"tracks":[{"url":"https://youtu.be/dQw4w9WgXcQ","duration":0}]}""",
        )

        assertEquals(0L, withoutDuration.tracks.single().durationMs)
        assertEquals(0L, zeroDuration.tracks.single().durationMs)
    }
}
