package com.example.localplayer.sound

import androidx.media3.exoplayer.ExoPlayer
import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.data.local.db.AppDatabase
import com.example.localplayer.data.local.db.toEntity
import com.example.localplayer.domain.model.SourcePlatform
import com.example.localplayer.domain.model.Track
import com.example.localplayer.media.SoundPlayback
import com.example.localplayer.media.forRadio
import com.example.localplayer.media.localItem
import com.example.localplayer.web.AndroidOnlineMusic
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.coroutines.*
import org.junit.Assert.assertEquals
import org.junit.Test

/** A real Media3 timeline without an Activity, WebView, external files or provider requests. */
class SoundPlaybackTest {
    @Test fun likesPreferLocalCopiesWithoutDownloadingOrDeletingFiles() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        val file = File.createTempFile("liked", ".m4a", context.cacheDir)
        try {
            val music = YouTubeMusic()
            val online = AndroidOnlineMusic(YoutubeDLClient(context), music, context)
            val sound = SoundRepository(context, db, online, YouTubeLibrary(context, music))
            val url = "https://www.youtube.com/watch?v=wZ-kJBmc--s"
            val song = SoundTrack("yt:wZ-kJBmc--s", "online:youtube:wZ-kJBmc--s", "Song", "Artist", 1000, url, null)
            online.restore(song)
            sound.rate(song.mediaId, 1)
            sound.clear(false)
            assertEquals(song.mediaId, sound.liked().single().mediaId)
            assertEquals(0, db.trackDao().findPendingDownloads().size)

            val local = Track(song.key, song.title, song.artist, song.duration, url, SourcePlatform.YOUTUBE, file.path)
            db.trackDao().upsertAll(listOf(local.toEntity()))
            assertEquals(local.id, sound.liked().single().mediaId)
            sound.rate(local.id, 0)
            assertEquals(0, sound.liked().size)
            assertEquals(file.path, sound.local(local.id)?.localFilePath)
            sound.rate(local.id, 1)
            sound.rate(song.mediaId, -1)
            assertEquals(0, sound.liked().size)
        } finally {
            db.close()
            file.delete()
        }
    }

    @Test fun continuesBeyondTheFirstBatch() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        val file = File.createTempFile("silence", ".wav", context.cacheDir)
        val scope = MainScope()
        val music = YouTubeMusic()
        val online = AndroidOnlineMusic(YoutubeDLClient(context), music, context)
        val sound = SoundRepository(context, db, online, YouTubeLibrary(context, music))
        val player = withContext(Dispatchers.Main) { ExoPlayer.Builder(context).build() }
        try {
            // One second of mono PCM. Distinct metadata, same test waveform.
            file.writeBytes(ByteBuffer.allocate(16044).order(ByteOrder.LITTLE_ENDIAN)
                .put("RIFF".toByteArray()).putInt(16036).put("WAVEfmt ".toByteArray())
                .putInt(16).putShort(1).putShort(1).putInt(8000).putInt(16000).putShort(2).putShort(16)
                .put("data".toByteArray()).putInt(16000).array())
            // Offline mixes use downloaded YouTube tracks, not arbitrary local files.
            val tracks = (1..64).map {
                val video = "test${it.toString().padStart(7, '0')}"
                Track("yt:$video", "Track $it", "Artist $it", 1000,
                    "https://www.youtube.com/watch?v=$video", SourcePlatform.YOUTUBE, file.path)
            }
            db.trackDao().upsertAll(tracks.map { it.toEntity() })
            sound.dao.cache(tracks.map { Suggestion(it.id, it.id, Long.MAX_VALUE) })
            withContext(Dispatchers.Main) {
                player.volume = 0f
                player.addListener(SoundPlayback(player, scope, sound, online))
                player.setMediaItem(localItem(tracks.first()).forRadio("test", tracks.first().id))
                player.prepare()
                player.play()
            }
            withTimeout(120_000) {
                while (sound.dao.history().size < 30) delay(500)
            }
            assertEquals(30, sound.dao.history().take(30).map { it.key }.distinct().size)
        } finally {
            withContext(Dispatchers.Main) {
                scope.cancel()
                player.release()
            }
            db.close()
            file.delete()
        }
    }
}
