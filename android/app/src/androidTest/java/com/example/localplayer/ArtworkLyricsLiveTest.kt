package com.example.localplayer

import android.graphics.BitmapFactory
import androidx.test.platform.app.InstrumentationRegistry
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.data.local.files.TrackCovers
import com.example.localplayer.data.lyrics.LyricsRepository
import com.example.localplayer.domain.lyrics.LrcParser
import com.example.localplayer.domain.model.SourcePlatform
import com.example.localplayer.domain.model.Track
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

class ArtworkLyricsLiveTest {
    @Test fun coverAndOfflineLyrics() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveMetadata") == "true")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val music = (context.applicationContext as MelodownApp).music
        val dir = java.nio.file.Files.createTempDirectory(context.cacheDir.toPath(), "metadata").toFile()
        try {
            runBlocking {
                val url = "https://www.youtube.com/watch?v=wZ-kJBmc--s"
                val meta = music.tracks(url).single()
                val data = requireNotNull(TrackCovers.fetch(meta.thumbnail))
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
                assertTrue("Cover width ${bounds.outWidth}", bounds.outWidth >= 1000)
                val file = File(dir, "test.m4a").apply { createNewFile() }
                TrackCovers.save(file, data)
                assertArrayEquals(data, TrackCovers.sidecar(file).readBytes())
                val track = Track("yt:wZ-kJBmc--s", "Цветами радуги", "pyrokinesis", 240000, url,
                    SourcePlatform.YOUTUBE, file.path)
                val repo = LyricsRepository(music)
                assertTrue(repo.load(track).found)
                assertEquals("lrc", repo.load(track).source)
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun netEaseTimedLyrics() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveMetadata") == "true")
        val track = Track("test", "Днями-ночами", "pyrokinesis, МУККА", 197381, "", SourcePlatform.LOCAL)
        val lyrics = runBlocking { LyricsRepository(YouTubeMusic()).fetchNetEase(track) }
        assertTrue(LrcParser.parse(lyrics.orEmpty()).lines.size > 10)
    }
}
