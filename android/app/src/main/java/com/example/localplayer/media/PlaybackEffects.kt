package com.example.localplayer.media

import android.content.Context
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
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
    var transitionMs = preferences.getLong("transition", 5_000)
        private set
    var volume = 1f
        private set

    private val _spectrum = MutableStateFlow(IntArray(0))
    val spectrum = _spectrum.asStateFlow()

    fun configureTransition(seconds: Int) {
        transitionMs = if (seconds == 0) 0 else seconds.coerceIn(3, 10) * 1_000L
        preferences.edit().putLong("transition", transitionMs).apply()
    }

    fun setVolume(value: Float) {
        volume = value.coerceIn(0f, 1f)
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

/** The preview overlaps the next item and hands its position back to the session player. */
@UnstableApi
internal class PlaybackCrossfade(
    private val player: ExoPlayer,
    private val preview: ExoPlayer,
    private val settings: PlaybackEffects,
) : Player.Listener {
    private val handler = android.os.Handler(player.applicationLooper)
    private var nextId: String? = null
    private var sourceId: String? = null
    private var mixStart = 0L
    private var handoffPosition: Long? = null
    private var handoffSeekPending = false
    private val tick = object : Runnable {
        override fun run() {
            update()
            handler.postDelayed(this, 80)
        }
    }

    init {
        player.addListener(this)
        handler.post(tick)
    }

    private fun update() {
        val duration = settings.transitionMs
        handoffPosition?.let { position ->
            if (duration == 0L || !player.playWhenReady || player.playbackState == Player.STATE_IDLE ||
                player.playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE || !preview.isPlaying ||
                (player.isPlaying && player.currentPosition > position)
            ) {
                reset()
            } else {
                preview.volume = settings.volume
            }
            return
        }
        val next = player.nextMediaItemIndex
        val remaining = player.duration - player.currentPosition
        if (duration == 0L || !player.isPlaying || player.repeatMode == Player.REPEAT_MODE_ONE ||
            next == C.INDEX_UNSET || player.duration < duration * 2 || remaining > duration + 2_500
        ) {
            reset()
            return
        }
        val current = player.currentMediaItem ?: return
        val upcoming = player.getMediaItemAt(next)
        if (current.mediaId == upcoming.mediaId) {
            reset()
            return
        }
        if (sourceId != current.mediaId || nextId != upcoming.mediaId) {
            reset()
            sourceId = current.mediaId
            nextId = upcoming.mediaId
            preview.setMediaItem(upcoming)
            preview.prepare()
        }
        if (remaining > duration) return
        if (preview.playbackState != Player.STATE_READY ||
            !preview.isCurrentMediaItemSeekable || preview.duration <= remaining
        ) {
            player.volume = settings.volume
            preview.volume = 0f
            return
        }
        if (!preview.playWhenReady) {
            mixStart = remaining.coerceAtLeast(1L)
            preview.play()
        }
        val fraction = if (preview.isPlaying) (1f - remaining.toFloat() / mixStart).coerceIn(0f, 1f) else 0f
        player.volume = settings.volume * (1f - fraction)
        preview.volume = settings.volume * fraction
    }

    override fun onMediaItemTransition(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
        val id = nextId
        val overlap = if (id != null && id == mediaItem?.mediaId && preview.isPlaying &&
            reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO
        ) preview.currentPosition else 0
        if (overlap <= 0) {
            reset()
            return
        }

        // Keep the preview audible while seeking and buffering the same track in the session player.
        handoffPosition = overlap
        preview.volume = settings.volume
        player.volume = 0f
        handler.post {
            if (handoffPosition == overlap && player.currentMediaItem?.mediaId == id) {
                handoffSeekPending = true
                player.seekTo(overlap)
            }
        }
    }

    override fun onPositionDiscontinuity(
        oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int,
    ) {
        if (reason != Player.DISCONTINUITY_REASON_SEEK) return
        if (handoffSeekPending && newPosition.positionMs == handoffPosition) {
            handoffSeekPending = false
            return
        }
        reset()
    }

    private fun reset() {
        handoffPosition = null
        handoffSeekPending = false
        if (player.volume != settings.volume) player.volume = settings.volume
        if (nextId != null) {
            nextId = null
            sourceId = null
            preview.volume = 0f
            preview.pause()
            preview.stop()
            preview.clearMediaItems()
        }
    }

    fun release() {
        handler.removeCallbacksAndMessages(null)
        player.removeListener(this)
        preview.release()
    }
}
