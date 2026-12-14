package com.example.localplayer.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackTransitionsTest {
    @Test
    fun `radio mixes online queues while ordinary queues still require files`() {
        assertTrue(canCrossfade(2, false, true) { false })
        assertFalse(canCrossfade(2, false, false) { false })
        assertTrue(canCrossfade(2, false, false) { true })
        assertFalse(canCrossfade(2, true, true) { true })
        assertFalse(canCrossfade(1, false, true) { true })
    }

    @Test
    fun `prepare one minute before the end using real playback time`() {
        assertEquals(90_000L, radioPreparationDelayMs(180_000, 30_000, 1f))
        assertEquals(15_000L, radioPreparationDelayMs(180_000, 30_000, 2f))
        assertEquals(0L, radioPreparationDelayMs(180_000, 160_000, 1f))
        assertEquals(0L, radioPreparationDelayMs(Long.MIN_VALUE, 100, 1f))
    }
}
