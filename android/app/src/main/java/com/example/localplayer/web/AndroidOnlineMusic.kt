package com.example.localplayer.web

import android.net.Uri
import com.example.localplayer.data.downloader.SoundcloudMetadata
import com.example.localplayer.sound.SoundTrack
import android.os.SystemClock
import android.util.LruCache
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import com.example.localplayer.data.downloader.TrackMeta
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.domain.model.SourcePlatform
import com.example.localplayer.domain.model.Track
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
internal class AndroidOnlineMusic @Inject constructor(
    private val engine: YoutubeDLClient,
    private val soundcloud: SoundcloudMetadata,
) {
    private val cache = LruCache<String, List<JSONObject>>(48)
    private val entries = LruCache<String, TrackMeta>(512)
    private val streams = OnlineStreamCache(
        CoroutineScope(SupervisorJob() + Dispatchers.IO),
        SystemClock::elapsedRealtime,
        engine::audioStream,
    )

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

    fun restore(item: SoundTrack) {
        val id = item.mediaId.removePrefix("online:")
        entries.put(id, TrackMeta(id.substringAfter(':'), item.title, item.artist, item.duration, item.url, item.artwork))
    }

    /** Fill missing names in flat SoundCloud results in one batch. */
    suspend fun recommendations(seed: Track): List<Track> {
        val candidates = if (seed.sourcePlatform == SourcePlatform.LOCAL) {
            val query = "${seed.artist} ${seed.title}".trim().take(200)
            val hit = search("youtube", query).firstOrNull() ?: return emptyList()
            similar(track("youtube", hit.getString("source_id")), true)
        } else similar(seed, true)
        val missing = candidates.mapNotNull {
            if (it.optString("source") != "soundcloud") return@mapNotNull null
            entries.get("soundcloud:" + it.getString("source_id"))
                ?.takeIf { meta -> meta.needsSoundcloudMetadata }?.soundcloudId
        }
        if (missing.isNotEmpty()) {
            val names = soundcloud.fetchTracks(missing)
            for (row in candidates) {
                val key = "soundcloud:" + row.getString("source_id")
                val meta = entries.get(key) ?: continue
                val extra = names[meta.soundcloudId] ?: continue
                entries.put(key, meta.copy(title = extra.title, artist = extra.artist ?: meta.artist,
                    durationMs = extra.durationMs, thumbnail = extra.thumbnail ?: meta.thumbnail))
            }
        }
        return candidates.mapNotNull {
            runCatching { track(it.getString("source"), it.getString("source_id")) }.getOrNull()
        }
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

    fun prepare(source: String, id: String) {
        streams.prepare(source, track(source, id).sourceUrl)
    }

    fun mediaItem(source: String, id: String): MediaItem {
        val track = track(source, id)
        val uri = Uri.Builder().scheme("soundtube").authority("online").appendPath(source).appendPath(id).build()
        return MediaItem.Builder().setMediaId(track.id).setUri(uri)
            .setRequestMetadata(MediaItem.RequestMetadata.Builder().setMediaUri(Uri.parse(track.sourceUrl)).build())
            .setMediaMetadata(MediaMetadata.Builder().setTitle(track.title).setArtist(track.artist)
                .setDurationMs(track.durationMs.takeIf { it > 0 })
                .setArtworkUri(track.thumbnailPath?.let(Uri::parse)).build()).build()
    }

    suspend fun resolveStream(source: String, id: String, url: String?): YoutubeDLClient.AudioStream =
        streams.get(source, url ?: track(source, id).sourceUrl)

    private suspend fun <T> attempt(operation: suspend () -> T): T? = try {
        operation()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
}
