package com.example.localplayer.sound

import kotlin.math.*

/** Mono 16 kHz PCM, 32 ms Hann windows, 16 ms hop, Slaney mel filters. */
internal object AcousticFeatures {
    private const val N = 512
    private val window = DoubleArray(N) { 0.5 - 0.5 * cos(2 * PI * it / (N - 1)) }
    private val cosine = DoubleArray(N / 2) { cos(2 * PI * it / N) }
    private val sine = DoubleArray(N / 2) { -sin(2 * PI * it / N) }
    private val filters = run {
        val step = ln(6.4) / 27
        val edges = DoubleArray(42) {
            val mel = (15 + ln(8.0) / step) * it / 41
            if (mel < 15) mel * 1000 / 15 else 1000 * exp((mel - 15) * step)
        }
        Array(40) { i ->
            val a = edges[i]
            val b = edges[i + 1]
            val c = edges[i + 2]
            (0..N / 2).mapNotNull { bin ->
                val hz = bin * 16000.0 / N
                val weight = min((hz - a) / (b - a), (c - hz) / (c - b))
                if (weight > 0) bin to (2 * weight / (c - a)) else null
            }
        }
    }

    private const val HOP = 256
    private const val COEFFS = 13
    private const val BANDS = 2 * COEFFS
    private const val CHROMA = BANDS + 3
    private const val RHYTHM = CHROMA + 12
    private const val MIN_LAG = 19 // 197 BPM
    private const val MAX_LAG = 68 // 55 BPM
    const val SIZE = RHYTHM + MAX_LAG - MIN_LAG + 1

    // DCT-II, skipping coefficient zero to reduce sensitivity to recording gain.
    private val dct = Array(COEFFS) { k ->
        DoubleArray(filters.size) { cos(PI * (it + 0.5) * (k + 1) / filters.size) }
    }
    private val pitch = IntArray(N / 2 + 1) { bin ->
        if (bin in 4..128) (69 + 12 * log2(bin * 16000.0 / N / 440)).roundToInt() % 12 else -1
    }

    fun extract(pcm: ShortArray): FloatArray? {
        if (pcm.size < 16000) return null
        val real = DoubleArray(N)
        val imag = DoubleArray(N)
        val power = DoubleArray(N / 2 + 1)
        val mel = DoubleArray(filters.size)
        val features = DoubleArray(SIZE)
        val onset = DoubleArray(1 + (pcm.size - N) / HOP)
        var active = 0
        for (frame in onset.indices) {
            for (i in 0 until N) {
                val j = Integer.reverse(i) ushr 23
                real[j] = pcm[frame * HOP + i] * window[i] / 32768
                imag[j] = 0.0
            }
            // Radix-2 FFT in bit-reversed input order.
            var half = 1
            while (half < N) {
                for (start in 0 until N step 2 * half) for (j in 0 until half) {
                    val a = start + j
                    val b = a + half
                    val k = j * N / (2 * half)
                    val re = real[b] * cosine[k] - imag[b] * sine[k]
                    val im = real[b] * sine[k] + imag[b] * cosine[k]
                    real[b] = real[a] - re
                    imag[b] = imag[a] - im
                    real[a] += re
                    imag[a] += im
                }
                half *= 2
            }
            var total = 0.0
            for (bin in 1 until power.size) {
                val energy = real[bin] * real[bin] + imag[bin] * imag[bin]
                power[bin] = energy
                total += energy
                val band = when {
                    bin < 8 -> 0 // below 250 Hz
                    bin < 64 -> 1 // below 2 kHz
                    else -> 2
                }
                features[BANDS + band] += energy
                val note = pitch[bin]
                if (note >= 0) features[CHROMA + note] += energy
            }
            // Positive spectral flux tracks attacks even when overall volume is steady.
            for (band in filters.indices) {
                var energy = 0.0
                for ((bin, weight) in filters[band]) energy += weight * power[bin]
                val value = ln(1e-8 + energy)
                if (frame > 0) onset[frame] += max(0.0, value - mel[band])
                mel[band] = value
            }
            if (total < 1e-5) continue
            active++
            for (k in dct.indices) {
                var c = 0.0
                for (band in mel.indices) c += dct[k][band] * mel[band]
                features[k] += c
                features[COEFFS + k] += c * c
            }
        }
        if (active == 0) return null
        for (k in dct.indices) {
            val mean = features[k] / active
            features[k] = mean
            features[COEFFS + k] = sqrt(max(0.0, features[COEFFS + k] / active - mean * mean))
        }

        // Keep a tempo distribution instead of choosing between a beat and its double.
        val meanFlux = onset.average()
        for (i in onset.indices) onset[i] -= meanFlux
        val variance = onset.sumOf { it * it }
        if (variance > 1e-6) for (lag in MIN_LAG..MAX_LAG) {
            var corr = 0.0
            for (i in lag until onset.size) corr += onset[i] * onset[i - lag]
            features[RHYTHM + lag - MIN_LAG] = max(0.0, corr / variance - 0.12)
        }

        // Bound each group's contribution to cosine similarity independently.
        fun scale(start: Int, end: Int, weight: Double, floor: Double = 1e-9) {
            var squared = 0.0
            for (i in start until end) squared += features[i] * features[i]
            val factor = sqrt(weight) / max(floor, sqrt(squared))
            for (i in start until end) features[i] *= factor
        }
        scale(0, COEFFS, 0.35)
        scale(COEFFS, BANDS, 0.10, 5.0)
        scale(BANDS, CHROMA, 0.20)
        scale(CHROMA, RHYTHM, 0.15)
        scale(RHYTHM, SIZE, 0.20, 0.25)
        scale(0, SIZE, 1.0)
        return FloatArray(SIZE) { features[it].toFloat() }
    }
}
