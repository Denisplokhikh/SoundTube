package com.example.localplayer.sound

import androidx.test.platform.app.InstrumentationRegistry
import com.example.localplayer.data.downloader.SoundcloudMetadata
import com.example.localplayer.MelodownApp
import com.example.localplayer.media.playbackUri
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*

class AcousticAnalysisTest {
    @Test fun guestYoutubePreview() {
        org.junit.Assume.assumeTrue(InstrumentationRegistry.getArguments().getString("liveYouTube") == "true")
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as MelodownApp
        val music = com.example.localplayer.data.downloader.YouTubeMusic()
        val provider = com.example.localplayer.web.AndroidOnlineMusic(app.youtubeDL, SoundcloudMetadata(app), music, app)
        val audio = com.example.localplayer.media.YouTubeAudio(app, music)
        val file = File.createTempFile("acoustic-live", ".audio", app.cacheDir)
        try {
            runBlocking {
                app.youtubeDL.ensureInitialized().getOrThrow()
                val stream = provider.youtubeStream("dQw4w9WgXcQ")
                writePreview(audio.factory(stream).createDataSource(), android.net.Uri.parse(stream.playbackUri), file)
                assertTrue(file.length() in 1..262144L)
                val data = AcousticAnalyzer(app).analyze(file, 9000, preview = true)
                assertEquals(AcousticFeatures.SIZE * 4, data.size)
            }
        } finally {
            file.delete()
        }
    }

    @Test fun bundledDecoderAndFeaturesProduceNormalizedVectors() = runBlocking {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as MelodownApp
        app.youtubeDL.ensureInitialized().getOrThrow()
        val file = File.createTempFile("acoustic", ".wav", app.cacheDir)
        try {
            val wav = ByteBuffer.allocate(96044).order(ByteOrder.LITTLE_ENDIAN)
            wav.put("RIFF".toByteArray()).putInt(96036).put("WAVEfmt ".toByteArray()).putInt(16)
            wav.putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
            wav.put("data".toByteArray()).putInt(96000)
            repeat(48000) { wav.putShort((sin(2 * PI * 440 * it / 16000) * 12000).toInt().toShort()) }
            val source = androidx.media3.datasource.ByteArrayDataSource(wav.array() + ByteArray(300000))
            writePreview(source, android.net.Uri.parse("memory://song"), file)
            assertEquals(256L * 1024, file.length())
            val preview = AcousticAnalyzer(app).analyze(file, 3000, preview = true)
            val db = androidx.room.Room.inMemoryDatabaseBuilder(app,
                com.example.localplayer.data.local.db.AppDatabase::class.java).build()
            try {
                val dao = db.soundDao()
                dao.storePreview(AudioVector("yt:test", "preview", preview))
                assertTrue(dao.audioIndex().isEmpty())
                dao.clearLegacyVectors()
                dao.storePreview(AudioVector("yt:test", PREVIEW_REVISION, preview))
                dao.pruneVectors()
                assertEquals(AcousticFeatures.SIZE, dao.audioIndex().getValue("yt:test").size)
                assertTrue(db.trackDao().findDownloaded().isEmpty())
                dao.prunePreviews(emptySet())
                assertTrue(dao.audioIndex().isEmpty())
            } finally {
                db.close()
            }
            file.writeBytes(wav.array())
            val data = AcousticAnalyzer(app).analyze(file, 3000)
            assertEquals(AcousticFeatures.SIZE * 4, data.size)
            val floats = ByteBuffer.wrap(data).asFloatBuffer()
            assertEquals(1.0, (0 until AcousticFeatures.SIZE).sumOf { floats[it].toDouble().pow(2) }, 0.0001)
        } finally {
            file.delete()
        }
    }
}
