package com.example.localplayer.web

import android.net.Uri
import android.util.LruCache
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import com.example.localplayer.data.downloader.TrackMeta
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.domain.model.SourcePlatform
import com.example.localplayer.domain.model.Track
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
internal class AndroidOnlineMusic @Inject constructor(private val engine: YoutubeDLClient) {
    private val cache = LruCache<String, List<JSONObject>>(48)
    private val entries = LruCache<String, TrackMeta>(512)
    private val streams = LruCache<String, Pair<Long, YoutubeDLClient.AudioStream>>(32)
    private val streamLock = Mutex()

    suspend fun search(source: String, query: String): List<JSONObject> {
        val prefix = when (source) {
            "youtube" -> "ytsearch20"
            "soundcloud" -> "scsearch20"
            else -> error("Unsupported music source")
        }
        require(query.isNotBlank() && query.length <= 200) { "Enter a track name" }
        return engine.getTracks("$prefix:$query").mapNotNull { remember(source, it) }
    }

    suspend fun similar(track: Track, refresh: Boolean): List<JSONObject> {
        val source = track.sourcePlatform.key
        if (source == "local") return emptyList()
        if (!refresh) cache.get(track.id)?.let { return it }
        val recommendation = when (source) {
            "youtube" -> {
                val uri = Uri.parse(track.sourceUrl)
                val id = uri.getQueryParameter("v") ?: uri.lastPathSegment
                id?.takeIf { it.matches(Regex("[\\w-]{11}")) }
                    ?.let { "https://www.youtube.com/playlist?list=RD$it" }
            }
            else -> track.sourceUrl.trimEnd('/') + "/recommended"
        }
        val direct = recommendation?.let { url -> attempt { engine.getTracks(url, limit = 20) } }
            .orEmpty().mapNotNull { remember(source, it) }
        val suggestions = direct.ifEmpty {
            attempt { search(source, track.artist.take(200)) }.orEmpty()
        }.filter { it.optString("source_url") != track.sourceUrl }
        if (suggestions.isNotEmpty()) cache.put(track.id, suggestions)
        return suggestions
    }

    private fun remember(source: String, metadata: TrackMeta): JSONObject? {
        val url = metadata.webpageUrl ?: return null
        if (!url.startsWith("https://")) return null
        val id = metadata.sourceId?.takeIf(String::isNotBlank) ?: url
        entries.put("$source:$id", metadata)
        return JSONObject().put("id", "online:$source:$id").put("source_id", id)
            .put("source", source).put("title", metadata.displayTitle).put("artist", metadata.displayArtist)
            .put("source_url", url).put("url", url).put("duration", metadata.durationMs / 1000.0)
            .put("thumbnail", metadata.thumbnail)
    }

    fun track(source: String, id: String): Track {
        val metadata = requireNotNull(entries.get("$source:$id")) { "Search for this track again" }
        return Track(
            id = "online:$source:$id",
            title = metadata.displayTitle,
            artist = metadata.displayArtist,
            durationMs = metadata.durationMs,
            sourceUrl = requireNotNull(metadata.webpageUrl),
            sourcePlatform = SourcePlatform.fromKey(source),
            thumbnailPath = metadata.thumbnail,
        )
    }

    suspend fun prepare(source: String, id: String) {
        resolveStream(source, id)
    }

    fun mediaItem(source: String, id: String): MediaItem {
        val track = track(source, id)
        val uri = Uri.Builder().scheme("soundtube").authority("online").appendPath(source).appendPath(id).build()
        return MediaItem.Builder().setMediaId(track.id).setUri(uri)
            .setMediaMetadata(MediaMetadata.Builder().setTitle(track.title).setArtist(track.artist)
                .setDurationMs(track.durationMs.takeIf { it > 0 })
                .setArtworkUri(track.thumbnailPath?.let(Uri::parse)).build()).build()
    }

    suspend fun resolveStream(source: String, id: String): YoutubeDLClient.AudioStream = streamLock.withLock {
        val track = track(source, id)
        streams.get(track.id)?.takeIf { it.first > System.currentTimeMillis() }?.let { return@withLock it.second }
        val stream = engine.audioStream(track.sourceUrl)
        streams.put(track.id, (System.currentTimeMillis() + 120_000L) to stream)
        stream
    }

    private suspend fun <T> attempt(operation: suspend () -> T): T? = try {
        operation()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
}
