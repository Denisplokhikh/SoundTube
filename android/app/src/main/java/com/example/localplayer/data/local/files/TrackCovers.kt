package com.example.localplayer.data.local.files

import android.graphics.BitmapFactory
import com.example.localplayer.core.AppLog
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

/** Imported libraries can supply URLs too. Only fetch known artwork CDNs. */
internal object TrackCovers {
    private val client by lazy {
        OkHttpClient.Builder().followRedirects(false).callTimeout(5, TimeUnit.SECONDS).build()
    }
    private val size = Regex("""=w\d+-h\d+""")
    private val soundCloudSize = Regex("""-(?:large|small|t\d+x\d+|crop)(?=\.)""")
    const val MAX_BYTES = 5L * 1024 * 1024

    fun sidecar(audio: File) = File(audio.parentFile, "${audio.name}.soundtube-cover")

    fun candidates(raw: String): List<String> {
        val url = raw.toHttpUrlOrNull() ?: return emptyList()
        if (!url.isHttps || url.port != 443 || url.username.isNotEmpty() || url.password.isNotEmpty()) return emptyList()
        val large = when (url.host) {
            "yt3.googleusercontent.com", "lh3.googleusercontent.com", "yt3.ggpht.com" ->
                size.replace(raw, "=w1200-h1200")
            "i.ytimg.com", "img.youtube.com" -> raw.replace("/hqdefault.jpg", "/maxresdefault.jpg")
            "i1.sndcdn.com", "i2.sndcdn.com" -> soundCloudSize.replace(raw, "-t1080x1080")
            else -> return emptyList()
        }
        return listOf(large, raw).distinct()
    }

    fun fetch(raw: String?): ByteArray? {
        for (url in candidates(raw ?: return null)) {
            val bytes = runCatching {
                client.newCall(Request.Builder().url(url).build()).execute().use { response ->
                    if (!response.isSuccessful) return@use null
                    val data = response.peekBody(MAX_BYTES + 1).bytes()
                    if (data.size > MAX_BYTES) return@use null
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
                    data.takeIf { bounds.outWidth in 96..4096 && bounds.outHeight in 96..4096 }
                }
            }.getOrNull()
            if (bytes != null) return bytes
        }
        return null
    }

    fun save(audio: File, data: ByteArray) {
        runCatching {
            val temp = File.createTempFile("art", ".tmp", audio.parentFile)
            try {
                temp.writeBytes(data)
                if (audio.isFile && !temp.renameTo(sidecar(audio))) AppLog.w("Could not save track cover")
            } finally {
                temp.delete()
            }
        }.onFailure { AppLog.w("Could not write track cover") }
    }
}
