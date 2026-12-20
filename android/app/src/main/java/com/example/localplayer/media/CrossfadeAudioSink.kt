package com.example.localplayer.media

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Joins adjacent decoder streams before sending PCM to the single session audio output. */
@UnstableApi
internal class CrossfadeAudioSink(
    sink: AudioSink,
    private val transitionMs: () -> Long,
) : ForwardingAudioSink(sink) {
    private data class Configuration(val format: Format, val bufferSize: Int, val channels: IntArray?) {
        val frameSize: Int get() = format.channelCount * 2
        val canMix: Boolean
            get() = format.sampleMimeType == MimeTypes.AUDIO_RAW &&
                format.pcmEncoding == C.ENCODING_PCM_16BIT && format.sampleRate > 0 &&
                format.channelCount in 1..2 && channels == null &&
                format.encoderDelay == 0 && format.encoderPadding == 0

        fun matches(other: Configuration) = canMix && other.canMix &&
            format.sampleRate == other.format.sampleRate && format.channelCount == other.format.channelCount &&
            bufferSize == other.bufferSize

        fun durationUs(bytes: Int): Long = bytes.toLong() / frameSize * 1_000_000L / format.sampleRate
    }

    private data class Chunk(val pcm: ByteBuffer, var timeUs: Long) {
        val size: Int = pcm.remaining()
    }
    private data class ClockChange(val outputTimeUs: Long, val overlapUs: Long)

    private var configuration: Configuration? = null
    private var pendingConfiguration: Configuration? = null
    private val tail = ArrayDeque<Chunk>()
    private val ready = ArrayDeque<Chunk>()
    private var directWritePending = false
    private var tailBytes = 0
    private var readyBytes = 0
    private var mixFrames = 0
    private var mixedFrames = 0
    private var incomingStartUs = C.TIME_UNSET
    private var streamOffsetUs = C.TIME_UNSET
    private var newStream = false
    private var overlapUs = 0L
    private var clockOverlapUs = 0L
    private val clockChanges = ArrayDeque<ClockChange>()

    override fun configure(inputFormat: Format, specifiedBufferSize: Int, outputChannels: IntArray?) {
        val next = Configuration(inputFormat, specifiedBufferSize, outputChannels?.clone())
        val current = configuration
        if (current == null || (tail.isEmpty() && ready.isEmpty())) {
            applyConfiguration(next)
        } else if (!current.matches(next)) {
            pendingConfiguration = next
            releaseTail()
        }
    }

    override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
        if (outputStreamOffsetUs != streamOffsetUs && (streamOffsetUs != C.TIME_UNSET || tailBytes > 0)) {
            newStream = true
        }
        streamOffsetUs = outputStreamOffsetUs
        super.setOutputStreamOffsetUs(outputStreamOffsetUs)
    }

    override fun handleDiscontinuity() {
        // The delegate still has audio from the old stream. Resync when its new PCM actually arrives.
        if (tail.isEmpty() && ready.isEmpty()) super.handleDiscontinuity()
    }

    override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
        // After a partial direct write Media3 requires the exact decoder buffer again.
        // Queue updates and user settings may enable crossfade between retries.
        if (directWritePending) return writeDirect(buffer, presentationTimeUs, encodedAccessUnitCount)

        val drained = drainReady()
        if (drained) pendingConfiguration?.let { applyConfiguration(it) }
        val config = checkNotNull(configuration)
        val fadeBytes = if (config.canMix) {
            (transitionMs() * config.format.sampleRate / 1_000).toInt() * config.frameSize
        } else {
            0
        }
        if (!drained) {
            // While the output plays a mix, decode the continuation too. Waiting for
            // each mixed chunk to reach the output before reading more can starve
            // the sink while the next track's lookahead buffer fills.
            val mixingOrQueued = mixFrames > 0 || clockChanges.isNotEmpty()
            if (pendingConfiguration != null || !mixingOrQueued || readyBytes >= fadeBytes) return false
        }
        if (newStream) {
            if (fadeBytes > 0 && tailBytes == fadeBytes && mixFrames == 0) {
                mixFrames = tailBytes / config.frameSize
            } else {
                releaseTail()
            }
            newStream = false
        }
        if (fadeBytes == 0 && mixFrames == 0) {
            releaseTail()
            if (!drainReady()) return false
            return writeDirect(buffer, presentationTimeUs, encodedAccessUnitCount)
        }

        var timeUs = presentationTimeUs
        if (mixFrames > 0 && buffer.hasRemaining()) timeUs += mix(buffer, timeUs, config)
        if (buffer.hasRemaining()) {
            val copy = ByteBuffer.allocateDirect(buffer.remaining()).order(ByteOrder.LITTLE_ENDIAN)
            copy.put(buffer).flip()
            tail.addLast(Chunk(copy, timeUs - overlapUs))
            tailBytes += copy.remaining()
            releaseTail((tailBytes - fadeBytes).coerceAtLeast(0))
        }
        drainReady()
        return true
    }

    private fun writeDirect(buffer: ByteBuffer, timeUs: Long, accessUnits: Int): Boolean {
        val consumed = super.handleBuffer(buffer, timeUs - overlapUs, accessUnits)
        directWritePending = !consumed
        return consumed
    }

    private fun mix(incoming: ByteBuffer, incomingTimeUs: Long, config: Configuration): Long {
        if (mixedFrames == 0) incomingStartUs = incomingTimeUs
        val incomingStart = incoming.position()
        while (incoming.hasRemaining() && tail.isNotEmpty()) {
            val old = tail.first()
            val bytes = minOf(old.pcm.remaining(), incoming.remaining())
            val output = ByteBuffer.allocateDirect(bytes).order(ByteOrder.LITTLE_ENDIAN)
            repeat(bytes / config.frameSize) {
                val fadeIn = mixedFrames.toFloat() / (mixFrames - 1).coerceAtLeast(1)
                repeat(config.format.channelCount) {
                    val a = old.pcm.short
                    val b = incoming.short
                    output.putShort((a * (1f - fadeIn) + b * fadeIn).toInt().toShort())
                }
                mixedFrames++
            }
            output.flip()
            enqueue(Chunk(output, old.timeUs))
            old.timeUs += config.durationUs(bytes)
            tailBytes -= bytes
            if (!old.pcm.hasRemaining()) tail.removeFirst()
        }
        val consumedUs = config.durationUs(incoming.position() - incomingStart)
        if (tail.isEmpty()) finishMix(config)
        return consumedUs
    }

    private fun finishMix(config: Configuration) {
        if (mixedFrames > 0) {
            val outputTimeUs = incomingStartUs - overlapUs
            overlapUs += config.durationUs(mixedFrames * config.frameSize)
            // Report the skipped head only after the hardware plays through the splice.
            clockChanges.addLast(ClockChange(outputTimeUs, overlapUs))
        }
        mixFrames = 0
        mixedFrames = 0
        incomingStartUs = C.TIME_UNSET
    }

    private fun releaseTail(bytes: Int = tailBytes) {
        var remaining = bytes
        while (remaining > 0) {
            val chunk = tail.first()
            if (chunk.pcm.remaining() <= remaining) {
                remaining -= chunk.pcm.remaining()
                val pcm = chunk.pcm
                tail.removeFirst()
                enqueue(Chunk(pcm, chunk.timeUs))
            } else {
                val part = chunk.pcm.slice().order(ByteOrder.LITTLE_ENDIAN)
                part.limit(remaining)
                enqueue(Chunk(part, chunk.timeUs))
                chunk.pcm.position(chunk.pcm.position() + remaining)
                chunk.timeUs += checkNotNull(configuration).durationUs(remaining)
                remaining = 0
            }
        }
        tailBytes -= bytes
        if (tailBytes == 0 && mixFrames > 0) finishMix(checkNotNull(configuration))
    }

    private fun enqueue(chunk: Chunk) {
        ready.addLast(chunk)
        readyBytes += chunk.size
    }

    private fun drainReady(): Boolean {
        while (ready.isNotEmpty()) {
            val chunk = ready.first()
            if (!super.handleBuffer(chunk.pcm, chunk.timeUs, 1)) return false
            ready.removeFirst()
            readyBytes -= chunk.size
        }
        return true
    }

    private fun applyConfiguration(next: Configuration) {
        super.configure(next.format, next.bufferSize, next.channels)
        configuration = next
        pendingConfiguration = null
    }

    override fun getCurrentPositionUs(sourceEnded: Boolean): Long {
        val outputPosition = super.getCurrentPositionUs(sourceEnded)
        if (outputPosition == AudioSink.CURRENT_POSITION_NOT_SET) return outputPosition
        while (clockChanges.firstOrNull()?.let { outputPosition >= it.outputTimeUs } == true) {
            clockOverlapUs = clockChanges.removeFirst().overlapUs
        }
        return outputPosition + clockOverlapUs
    }

    override fun playToEndOfStream() {
        releaseTail()
        if (drainReady()) super.playToEndOfStream()
    }

    override fun isEnded(): Boolean = ready.isEmpty() && tail.isEmpty() && super.isEnded()

    override fun hasPendingData(): Boolean = ready.isNotEmpty() || tail.isNotEmpty() || super.hasPendingData()

    override fun flush() {
        directWritePending = false
        tail.clear()
        ready.clear()
        tailBytes = 0
        readyBytes = 0
        mixFrames = 0
        mixedFrames = 0
        incomingStartUs = C.TIME_UNSET
        newStream = false
        overlapUs = 0
        clockOverlapUs = 0
        clockChanges.clear()
        super.flush()
        pendingConfiguration?.let(::applyConfiguration)
    }

    override fun reset() {
        flush()
        super.reset()
        configuration = null
        streamOffsetUs = C.TIME_UNSET
    }
}
