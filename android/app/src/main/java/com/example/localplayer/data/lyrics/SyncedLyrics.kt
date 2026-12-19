package com.example.localplayer.data.lyrics

import com.example.localplayer.domain.lyrics.LyricsQuery
import com.example.localplayer.domain.model.Track
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import org.w3c.dom.Element
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.math.abs
import kotlin.math.roundToLong

private val clock = Regex("""(?:\d{1,3}:){0,2}\d{1,5}(?:\.\d+)?(?:ms|s)?""")
private val spaces = Regex("""\s+""")

internal fun ttmlToLrc(xml: String): String {
    if (xml.isBlank() || "<!DOCTYPE" in xml) return ""
    val factory = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
    val doc = factory.newDocumentBuilder().parse(xml.byteInputStream())
    val body = doc.getElementsByTagNameNS("*", "body").item(0) as? Element ?: return ""
    val rows = body.getElementsByTagNameNS("*", "p")
    return buildString {
        for (i in 0 until rows.length) {
            val row = rows.item(i) as Element
            val start = row.getAttribute("begin").ifBlank {
                (row.getElementsByTagNameNS("*", "span").item(0) as? Element)?.getAttribute("begin").orEmpty()
            }
            val text = row.textContent.trim().replace(spaces, " ")
            if (text.isEmpty() || !clock.matches(start)) continue
            val time = start.trimEnd('s', 'm').split(':').fold(0.0) { acc, part -> acc * 60 + part.toDouble() }
            val ms = (if (start.endsWith("ms")) time else time * 1000).roundToLong()
            if (ms < 60000000) appendLine(String.format(Locale.ROOT, "[%02d:%02d.%03d]%s", ms / 60000, ms / 1000 % 60, ms % 1000, text))
        }
    }.trim()
}

internal class SyncedLyrics(client: OkHttpClient) {
    private val http = client.newBuilder().followRedirects(false).build()

    private fun request(builder: Request.Builder): String {
        val request = builder.header("User-Agent", "SoundTube (https://github.com/Denisplokhikh/SoundTube; Denisplokhikh@users.noreply.github.com)").build()
        return http.newCall(request).execute().use {
            if (it.isSuccessful) it.body?.string().orEmpty() else ""
        }
    }

    fun find(track: Track): String? {
        val (title, artist) = LyricsQuery.cleanQueryMetadata(track.title, track.artist)
        if (title.isBlank() || artist.isBlank()) return null
        val duration = (track.durationMs / 1000.0).roundToLong()
        for (provider in listOf("BetterLyrics", "lrc.red")) {
            val lrc = try {
                if (provider == "BetterLyrics") {
                    val url = "https://lyrics-api.boidu.dev/getLyrics".toHttpUrl().newBuilder()
                        .addQueryParameter("s", title).addQueryParameter("a", artist)
                    if (duration > 0) url.addQueryParameter("d", duration.toString())
                    val body = request(Request.Builder().url(url.build()))
                    ttmlToLrc(JSONObject(body).getString("ttml"))
                } else red(title, artist, duration)
            } catch (_: Exception) {
                continue
            }
            if (lrc.isNotBlank()) return "[by:$provider]\n$lrc"
        }
        return null
    }

    private fun red(title: String, artist: String, duration: Long): String {
        val url = "https://lrc.red/search.json".toHttpUrl().newBuilder()
            .addQueryParameter("q", "$title $artist").build()
        val hits = JSONObject(request(Request.Builder().url(url))).getJSONArray("hits")
        for (i in 0 until hits.length()) {
            val hit = hits.getJSONObject(i)
            val isrc = hit.optString("isrc")
            if (hit.optString("title").equals(title, true) && hit.optString("artist").equals(artist, true) &&
                (duration <= 0 || abs(hit.optDouble("duration") - duration) <= 5) &&
                isrc.matches(Regex("[A-Z0-9]{12}"))
            ) return ttmlToLrc(request(Request.Builder().url("https://lrc.red/s/$isrc.ttml")))
        }
        return ""
    }
}
