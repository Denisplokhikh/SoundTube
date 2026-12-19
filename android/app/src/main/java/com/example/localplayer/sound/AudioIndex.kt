package com.example.localplayer.sound

import java.nio.ByteBuffer

internal suspend fun SoundDao.audioIndex() = vectors().associate { row ->
    val buffer = ByteBuffer.wrap(row.data).asFloatBuffer()
    row.id to FloatArray(buffer.remaining()).also { buffer.get(it) }
}

// Vectors are normalized once when indexed.
internal fun Map<String, FloatArray>.similarity(seed: String, candidate: String): Double {
    if (seed == candidate) return 0.0
    return get(seed)?.dot(get(candidate)) ?: 0.0
}

// Keep older likes in the profile without comparing every candidate to the entire library.
internal fun Map<String, FloatArray>.meanDirection(keys: List<String>): FloatArray? {
    val first = keys.firstOrNull() ?: return null
    val sum = FloatArray(getValue(first).size)
    for (key in keys) {
        val vector = getValue(key)
        for (i in sum.indices) sum[i] += vector[i]
    }
    val norm = kotlin.math.sqrt(sum.sumOf { it.toDouble() * it }).toFloat()
    if (!norm.isFinite() || norm == 0f) return null
    for (i in sum.indices) sum[i] /= norm
    return sum
}

internal fun FloatArray.dot(other: FloatArray?): Double {
    if (other == null || size != other.size) return 0.0
    var dot = 0.0
    for (i in indices) dot += this[i] * other[i]
    return dot.coerceIn(0.0, 1.0)
}
