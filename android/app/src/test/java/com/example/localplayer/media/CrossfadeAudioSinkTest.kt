package com.example.localplayer.media

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioSink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy
import java.nio.ByteBuffer
import java.nio.ByteOrder

@UnstableApi
class CrossfadeAudioSinkTest {
    @Test
    fun `blends the tail with the head and then plays the next frame exactly once`() {
        val output = RecordingOutput()
        val sink = newSink(output)
        sink.setOutputStreamOffsetUs(0)
        sink.handleBuffer(pcm(10, 20, 30, 40, 50, 60), 0, 1)
        sink.setOutputStreamOffsetUs(6_000)
        sink.handleDiscontinuity()
        sink.handleBuffer(pcm(100, 110), 6_000, 1)
        sink.handleBuffer(pcm(120, 130, 140, 150), 8_000, 1)
        sink.playToEndOfStream()

        assertEquals(listOf(10, 20, 30, 63, 96, 130, 140, 150), output.samples)
        output.positionUs = 5_000
        assertEquals(5_000L, sink.getCurrentPositionUs(false))
        output.positionUs = 6_000
        assertEquals(10_000L, sink.getCurrentPositionUs(false))
    }

    @Test
    fun `seek discards the queued tail and an incompatible format drains it unmixed`() {
        val output = RecordingOutput()
        val sink = newSink(output)
        sink.setOutputStreamOffsetUs(0)
        sink.handleBuffer(pcm(1, 2, 3, 4), 0, 1)
        sink.flush()
        sink.setOutputStreamOffsetUs(0)
        sink.handleBuffer(pcm(5, 6, 7, 8), 0, 1)
        sink.configure(format(2_000), 0, null)
        sink.setOutputStreamOffsetUs(4_000)
        sink.handleBuffer(pcm(9, 10), 4_000, 1)
        sink.playToEndOfStream()

        assertEquals(listOf(5, 6, 7, 8, 9, 10), output.samples)
    }

    @Test
    fun `disabled crossfade drains staged samples without consuming a retried input`() {
        val output = RecordingOutput()
        var transition = 4L
        val sink = CrossfadeAudioSink(output.sink) { transition }.apply { configure(format(1_000), 0, null) }
        sink.handleBuffer(pcm(1, 2, 3, 4), 0, 1)

        transition = 0
        output.blocked = true
        val next = pcm(5, 6)
        assertFalse(sink.handleBuffer(next, 4_000, 1))
        assertEquals(0, next.position())
        output.blocked = false
        assertTrue(sink.handleBuffer(next, 4_000, 1))

        assertEquals(listOf(1, 2, 3, 4, 5, 6), output.samples)
    }

    @Test
    fun `end of a short incoming stream releases the rest of the outgoing tail`() {
        val output = RecordingOutput()
        val sink = newSink(output)
        sink.setOutputStreamOffsetUs(0)
        sink.handleBuffer(pcm(10, 20, 30, 40, 50, 60), 0, 1)
        sink.setOutputStreamOffsetUs(6_000)
        sink.handleBuffer(pcm(100, 110), 6_000, 1)
        sink.playToEndOfStream()

        assertEquals(listOf(10, 20, 30, 63, 50, 60), output.samples)
        output.positionUs = 6_000
        assertEquals(8_000L, sink.getCurrentPositionUs(true))
    }

    @Test
    fun `buffers the continuation while the output is still playing the mix`() {
        val output = RecordingOutput()
        val sink = newSink(output)
        sink.setOutputStreamOffsetUs(0)
        sink.handleBuffer(pcm(10, 20, 30, 40, 50, 60), 0, 1)
        sink.setOutputStreamOffsetUs(6_000)
        output.blocked = true
        assertTrue(sink.handleBuffer(pcm(100, 110), 6_000, 1))
        assertTrue(sink.handleBuffer(pcm(120, 130, 140, 150, 160, 170), 8_000, 1))

        output.blocked = false
        sink.handleBuffer(pcm(180), 14_000, 1)
        // A's tail and B's head are followed immediately by B's next frame.
        assertEquals(listOf(10, 20, 30, 63, 96, 130, 140), output.samples)
    }

    private fun newSink(output: RecordingOutput) = CrossfadeAudioSink(output.sink) { 4L }.apply {
        configure(format(1_000), 0, null)
    }

    private fun format(rate: Int) = Format.Builder()
        .setSampleMimeType(MimeTypes.AUDIO_RAW)
        .setPcmEncoding(C.ENCODING_PCM_16BIT)
        .setSampleRate(rate)
        .setChannelCount(1)
        .build()

    private fun pcm(vararg values: Int): ByteBuffer =
        ByteBuffer.allocateDirect(values.size * 2).order(ByteOrder.LITTLE_ENDIAN).apply {
            values.forEach { putShort(it.toShort()) }
            flip()
        }

    private class RecordingOutput {
        val samples = mutableListOf<Int>()
        var positionUs = 0L
        var blocked = false
        val sink = Proxy.newProxyInstance(
            AudioSink::class.java.classLoader,
            arrayOf(AudioSink::class.java),
        ) { _, method, args ->
            when (method.name) {
                "handleBuffer" -> if (blocked) {
                    false
                } else {
                    val buffer = args[0] as ByteBuffer
                    while (buffer.hasRemaining()) samples.add(buffer.short.toInt())
                    true
                }
                "getCurrentPositionUs" -> positionUs
                else -> null
            }
        } as AudioSink
    }
}
