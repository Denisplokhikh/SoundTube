package com.example.localplayer.sound

import java.nio.ByteBuffer

internal suspend fun SoundDao.audioIndex() = vectors().associate { row ->
    val buffer = ByteBuffer.wrap(row.data).asFloatBuffer()
    row.id to FloatArray(buffer.remaining()).also { buffer.get(it) }
}

// Vectors are normalized once when indexed.
internal fun Map<String, FloatArray>.similarity(seed: String, candidate: String): Double {
    if (seed == candidate) return 0.0
    val a = get(seed) ?: return 0.0
    val b = get(candidate) ?: return 0.0
    if (a.size != b.size) return 0.0
    var dot = 0.0
    for (i in a.indices) dot += a[i] * b[i]
    return dot.coerceIn(0.0, 1.0)
}
