package com.example.localplayer

import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.data.downloader.SoundcloudMetadata
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.sound.soundTrack
import com.example.localplayer.web.AndroidOnlineMusic
import com.example.localplayer.media.YouTubeAudio
import com.example.localplayer.media.playbackUri
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Opt in with -Pandroid.testInstrumentationRunnerArguments.liveYouTube=true */
@RunWith(AndroidJUnit4::class)
@UnstableApi
class YouTubeMusicLiveTest {
    @Test fun fullAudioDownloads() {
        val ids = InstrumentationRegistry.getArguments().getString("downloadIds")
        assumeTrue(!ids.isNullOrBlank())
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val music = (context.applicationContext as MelodownApp).music
        val dir = java.nio.file.Files.createTempDirectory(context.cacheDir.toPath(), "audio-test").toFile()
        val isolated = object : android.content.ContextWrapper(context) {
            override fun getCacheDir() = dir
        }
        val audio = YouTubeAudio(isolated, music)
        try {
            runBlocking {
                withTimeout(180_000) {
                    for (id in requireNotNull(ids).split(',')) {
                        val result = audio.download(id, dir, { false }) { _, _ -> }
                        assertTrue(result.file.length() > 0)
                    }
                }
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun mySoundRestoresYouTubeRecommendations() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveYouTube") == "true")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val music = YouTubeMusic()
        fun online() = AndroidOnlineMusic(YoutubeDLClient(context), SoundcloudMetadata(context), music, context)
        runBlocking {
            withTimeout(120_000) {
                val provider = online()
                val id = "dQw4w9WgXcQ"
                provider.search("youtube", "Rick Astley Never Gonna Give You Up")
                val seed = provider.track("youtube", id)
                val next = provider.recommendations(seed).first { it.id != seed.id }.soundTrack()
                assertTrue(next.mediaId.startsWith("online:youtube:"))
                val restored = online()
                restored.restore(next)
                val item = restored.mediaItem("youtube", next.mediaId.removePrefix("online:youtube:"))
                assertEquals(next.mediaId, item.mediaId)
                assertEquals(next.url, item.requestMetadata.mediaUri.toString())
            }
        }
    }

    @Test fun searchRadioAndSeek() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveYouTube") == "true")
        val music = YouTubeMusic()
        val audio = YouTubeAudio(InstrumentationRegistry.getInstrumentation().targetContext, music)
        runBlocking {
            withTimeout(120_000) {
                val song = music.search("Rick Astley Never Gonna Give You Up").first { it.sourceId == "dQw4w9WgXcQ" }
                val id = requireNotNull(song.sourceId)
                assertEquals(id, music.tracks(requireNotNull(song.webpageUrl)).single().sourceId)
                assertTrue(music.radio(id).any { it.sourceId != id })
                val stream = music.stream(id, download = true)
                fun read(position: Long): ByteArray {
                    val source = audio.factory(stream).createDataSource()
                    val bytes = ByteArray(4096)
                    try {
                        source.open(DataSpec.Builder().setUri(stream.playbackUri).setPosition(position).build())
                        var offset = 0
                        while (offset < bytes.size) {
                            val count = source.read(bytes, offset, bytes.size - offset)
                            assertTrue(count > 0)
                            offset += count
                        }
                    } finally {
                        source.close()
                    }
                    return bytes
                }
                val intro = read(0)
                assertFalse(intro.contentEquals(read(262144)))
                assertArrayEquals(intro, read(0))
            }
        }
    }
}
