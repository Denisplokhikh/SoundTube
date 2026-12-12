package com.example.localplayer.data.downloader

import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.flow.first
import java.net.HttpURLConnection
import java.net.URL
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class YouTubeMusicNetworkTest {
    @Test fun firstMusicSearchResult() {
        assumeTrue(System.getenv("SOUNDTUBE_LIVE_QUERY") != null)
        runBlocking {
            val music = YouTubeMusic()
            val rows = music.search(requireNotNull(System.getenv("SOUNDTUBE_LIVE_QUERY")))
            val track = rows.first()
            val id = requireNotNull(track.sourceId)
            val stream = music.stream(id)
            checkAudio(music, id, stream)
        }
    }

    @Test fun searchRadioAndResolveAudio() {
        assumeTrue(System.getenv("SOUNDTUBE_LIVE_YOUTUBE") == "true")
        runBlocking {
            withTimeout(100_000) {
                val music = YouTubeMusic()
                val song = music.search("Rick Astley Never Gonna Give You Up").first { it.sourceId == "dQw4w9WgXcQ" }
                val id = requireNotNull(song.sourceId)
                assertEquals(id, YouTubeMusic.videoId(requireNotNull(song.webpageUrl)))
                assertTrue(music.radio(id).any { it.sourceId != id })
                for (download in listOf(false, true)) {
                    val stream = music.stream(id, download)
                    if (download) assertTrue(stream.mimeType in setOf("audio/mp4", "audio/webm"))
                    checkAudio(music, id, stream)
                }
            }
        }
    }

    private suspend fun checkAudio(
        music: YouTubeMusic,
        id: String,
        stream: com.metrolist.innertubex.extraction.ExtractedStream,
    ) {
        assertEquals(id, stream.videoId)
        if (stream.sabrBootstrap != null) {
            assertTrue(music.sabr(stream).first().isNotEmpty())
            return
        }
        val connection = URL(stream.audioUrl).openConnection() as HttpURLConnection
        try {
            stream.headers.forEach(connection::setRequestProperty)
            connection.setRequestProperty("Range", "bytes=0-4095")
            connection.readTimeout = 15000
            assertTrue(connection.responseCode in 200..299)
            connection.inputStream.use { assertEquals(4096, it.readNBytes(4096).size) }
        } finally {
            connection.disconnect()
        }
    }
}
