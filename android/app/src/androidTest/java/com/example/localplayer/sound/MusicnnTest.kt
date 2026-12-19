package com.example.localplayer.sound

import androidx.test.platform.app.InstrumentationRegistry
import com.example.localplayer.MelodownApp
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*

class MusicnnTest {
    @Test fun bundledDecoderAndModelProduceNormalizedVectors() = runBlocking {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as MelodownApp
        app.youtubeDL.ensureInitialized().getOrThrow()
        val file = File.createTempFile("musicnn", ".wav", app.cacheDir)
        try {
            val wav = ByteBuffer.allocate(96044).order(ByteOrder.LITTLE_ENDIAN)
            wav.put("RIFF".toByteArray()).putInt(96036).put("WAVEfmt ".toByteArray()).putInt(16)
            wav.putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
            wav.put("data".toByteArray()).putInt(96000)
            repeat(48000) { wav.putShort((sin(2 * PI * 440 * it / 16000) * 12000).toInt().toShort()) }
            file.writeBytes(wav.array())
            val data = Musicnn(app).use { it.analyze(file, 3000) }
            assertEquals(800, data.size)
            val floats = ByteBuffer.wrap(data).asFloatBuffer()
            assertEquals(1.0, (0 until 200).sumOf { floats[it].toDouble().pow(2) }, 0.0001)
        } finally {
            file.delete()
        }
    }
}
