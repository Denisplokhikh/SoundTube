package com.example.localplayer.sound

import kotlin.math.*

/** Essentia TensorflowInputMusiCNN: 16 kHz, Hann, Slaney mel, unit-area triangles. */
internal object MusicnnFeatures {
    private const val N = 512
    private val window = DoubleArray(N) { 0.5 - 0.5 * cos(2 * PI * it / (N - 1)) }
    private val cosine = DoubleArray(N / 2) { cos(2 * PI * it / N) }
    private val sine = DoubleArray(N / 2) { -sin(2 * PI * it / N) }
    private val filters = run {
        val step = ln(6.4) / 27
        val edges = DoubleArray(98) {
            val mel = (15 + ln(8.0) / step) * it / 97
            if (mel < 15) mel * 1000 / 15 else 1000 * exp((mel - 15) * step)
        }
        Array(96) { i ->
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

    fun patch(pcm: ShortArray): FloatArray {
        val real = DoubleArray(N)
        val imag = DoubleArray(N)
        val output = FloatArray(187 * 96)
        for (frame in 0 until 187) {
            for (i in 0 until N) {
                val j = Integer.reverse(i) ushr 23
                real[j] = pcm.getOrElse(frame * 256 + i - 256) { 0 } * window[i] / 32768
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
            for (band in filters.indices) {
                var power = 0.0
                for ((bin, weight) in filters[band]) {
                    power += weight * (real[bin] * real[bin] + imag[bin] * imag[bin])
                }
                output[frame * 96 + band] = log10(1 + 10000 * power).toFloat()
            }
        }
        return output
    }
}
