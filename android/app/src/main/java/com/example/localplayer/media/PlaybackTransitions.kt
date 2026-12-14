package com.example.localplayer.media

internal inline fun canCrossfade(
    count: Int,
    repeatOne: Boolean,
    radio: Boolean,
    allLocal: () -> Boolean,
): Boolean = count > 1 && !repeatOne && (radio || allLocal())

// Stream URLs are cached for at most two minutes. Resolve just before Media3's
// normal 50 s playlist buffer reaches the next item, even at faster playback.
internal fun radioPreparationDelayMs(durationMs: Long, positionMs: Long, speed: Float): Long {
    if (durationMs <= 0) return 0
    val remainingMs = (durationMs - positionMs).coerceAtLeast(0)
    return ((remainingMs / speed.toDouble()).toLong() - 60_000L).coerceAtLeast(0)
}
