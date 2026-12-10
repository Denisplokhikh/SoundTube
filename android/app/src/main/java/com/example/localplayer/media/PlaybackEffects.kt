package com.example.localplayer.media

import android.content.Context
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.nio.ByteBuffer
import java.nio.ByteOrder
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.sin
import kotlin.math.sqrt

@Singleton
internal class PlaybackEffects @Inject constructor(@ApplicationContext context: Context) {
    private val preferences = context.getSharedPreferences("playback-effects", Context.MODE_PRIVATE)
    @Volatile var transitionMs = preferences.getLong("transition", 5_000)
        private set
    private val _volume = MutableStateFlow(1f)
    val volume = _volume.asStateFlow()

    private val _spectrum = MutableStateFlow(IntArray(0))
    val spectrum = _spectrum.asStateFlow()

    fun configureTransition(seconds: Int) {
        transitionMs = if (seconds == 0) 0 else seconds.coerceIn(3, 10) * 1_000L
        preferences.edit().putLong("transition", transitionMs).apply()
    }

    fun setVolume(value: Float) {
        _volume.value = value.coerceIn(0f, 1f)
    }

    @UnstableApi
    fun processor(): BaseAudioProcessor = SpectrumProcessor { _spectrum.value = it }
}

@UnstableApi
private class SpectrumProcessor(private val publish: (IntArray) -> Unit) : BaseAudioProcessor() {
    private val size = 1024
    private val real = DoubleArray(size)
    private val imaginary = DoubleArray(size)
    private val window = DoubleArray(size) { 0.5 - 0.5 * cos(2 * PI * it / size) }
    private var nextSample = 0
    private var lastPublished = 0L

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat =
        if (inputAudioFormat.encoding == C.ENCODING_PCM_16BIT) inputAudioFormat else AudioFormat.NOT_SET

    override fun queueInput(inputBuffer: ByteBuffer) {
        if (!inputBuffer.hasRemaining()) return
        val channels = inputAudioFormat.channelCount
        val frames = inputBuffer.duplicate().order(ByteOrder.nativeOrder())
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - lastPublished >= 60) {
            while (frames.remaining() >= channels * 2 && nextSample < size) {
                var sample = 0
                repeat(channels) { sample += frames.short }
                real[nextSample] = sample / (channels * 32768.0) * window[nextSample]
                nextSample++
            }
            if (nextSample == size) {
                lastPublished = now
                publish(spectrum())
                nextSample = 0
            }
        }
        replaceOutputBuffer(inputBuffer.remaining()).put(inputBuffer).flip()
    }

    override fun onFlush() {
        nextSample = 0
    }

    private fun spectrum(): IntArray {
        imaginary.fill(0.0)
        for (index in real.indices) {
            val reversed = Integer.reverse(index) ushr 22
            if (reversed > index) {
                val value = real[index]
                real[index] = real[reversed]
                real[reversed] = value
            }
        }
        var width = 2
        while (width <= size) {
            val half = width / 2
            for (offset in 0 until half) {
                val angle = -2 * PI * offset / width
                val cosine = cos(angle)
                val sine = sin(angle)
                for (left in offset until size step width) {
                    val right = left + half
                    val component = real[right] * cosine - imaginary[right] * sine
                    val quadrature = real[right] * sine + imaginary[right] * cosine
                    real[right] = real[left] - component
                    imaginary[right] = imaginary[left] - quadrature
                    real[left] += component
                    imaginary[left] += quadrature
                }
            }
            width *= 2
        }
        return IntArray(512) { index ->
            val magnitude = sqrt(real[index] * real[index] + imaginary[index] * imaginary[index]) / size
            ((20 * log10(magnitude.coerceAtLeast(0.00001)) + 100) * (255.0 / 80)).toInt().coerceIn(0, 255)
        }
    }
}
