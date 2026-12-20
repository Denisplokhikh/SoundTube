package com.example.localplayer.sound

import kotlin.math.*
import org.junit.Assert.*
import org.junit.Test

class AcousticFeaturesTest {
    private fun tone(hz: Int, gain: Int = 12000, beat: Int = 0, shift: Int = 0): FloatArray {
        val pcm = ShortArray(48000) { i ->
            val envelope = if (beat == 0) 1.0 else exp(-((i + shift) % beat) / 1200.0)
            (gain * envelope * sin(2 * PI * hz * i / 16000)).roundToInt().toShort()
        }
        return requireNotNull(AcousticFeatures.extract(pcm))
    }

    private fun similarity(a: FloatArray, b: FloatArray) = a.indices.sumOf { a[it].toDouble() * b[it] }

    @Test fun skipsSilenceAndTruncatedClips() {
        assertNull(AcousticFeatures.extract(ShortArray(48000)))
        assertNull(AcousticFeatures.extract(ShortArray(15999) { 100 }))
    }

    @Test fun normalizedAndRepeatable() {
        val a = tone(440)
        assertEquals(AcousticFeatures.SIZE, a.size)
        assertEquals(1.0, similarity(a, a), 1e-5)
        assertArrayEquals(a, tone(440), 0f)
    }

    @Test fun sameToneAtLowerGainBeatsDifferentRegister() {
        val a = tone(220)
        val quiet = similarity(a, tone(220, 3000))
        assertTrue("gain similarity = $quiet", quiet > 0.95)
        assertTrue(quiet > similarity(a, tone(3100)) + 0.2)
    }

    @Test fun samePulseWithShiftBeatsDifferentTempo() {
        val a = tone(440, beat = 8000)
        val same = similarity(a, tone(440, beat = 8000, shift = 1000))
        val different = similarity(a, tone(440, beat = 11200))
        assertTrue("same = $same, different = $different", same > different + 0.05)
    }
}
