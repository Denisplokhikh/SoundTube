package com.example.localplayer.sound

import androidx.media3.exoplayer.ExoPlayer
import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import com.example.localplayer.data.downloader.SoundcloudMetadata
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
    @Test fun continuesBeyondTheFirstBatch() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        val file = File.createTempFile("silence", ".wav", context.cacheDir)
        val scope = MainScope()
        val online = AndroidOnlineMusic(YoutubeDLClient(context), SoundcloudMetadata(context), YouTubeMusic(), context)
        val sound = SoundRepository(context, db, online)
        val player = withContext(Dispatchers.Main) { ExoPlayer.Builder(context).build() }
        try {
            // One second of mono PCM. Distinct metadata, same test waveform.
            file.writeBytes(ByteBuffer.allocate(16044).order(ByteOrder.LITTLE_ENDIAN)
                .put("RIFF".toByteArray()).putInt(16036).put("WAVEfmt ".toByteArray())
                .putInt(16).putShort(1).putShort(1).putInt(8000).putInt(16000).putShort(2).putShort(16)
                .put("data".toByteArray()).putInt(16000).array())
            val tracks = (1..64).map {
                Track("file-$it", "Track $it", "Artist $it", 1000, "", SourcePlatform.LOCAL, file.path)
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
