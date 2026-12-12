package com.example.localplayer.web

import android.content.Context
import android.net.Uri
import com.example.localplayer.R
import com.example.localplayer.data.downloader.YouTubeMusic
import com.metrolist.innertubex.extraction.ExtractedStream
import com.metrolist.innertubex.extraction.StreamResolveException
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.IOException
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

private val titleNoise = Regex("""\b(official|video|audio|lyrics|visualizer)\b|[^\p{L}\p{N}]+""")
private fun normalizedTitle(value: String) = value.lowercase().replace(titleNoise, "")

@Singleton
internal class AndroidOnlineMusic @Inject constructor(
    private val engine: YoutubeDLClient,
    private val youtube: YouTubeMusic,
    @ApplicationContext private val context: Context,
) {
    private val cache = LruCache<String, List<JSONObject>>(48)
    private val entries = LruCache<String, TrackMeta>(512)
    private val streamScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val streams = OnlineStreamCache(
        streamScope,
        SystemClock::elapsedRealtime,
        resolve = engine::audioStream,
    )
    private val youtubeStreams = OnlineStreamCache<ExtractedStream>(
        streamScope,
        SystemClock::elapsedRealtime,
        lifetimeMs = { stream ->
            stream.expiresAt?.let { it.toEpochMilliseconds() - System.currentTimeMillis() - 30_000L } ?: 120_000L
        },
    ) { id ->
        try {
            youtube.stream(id)
        } catch (failure: StreamResolveException) {
            val loginRequired = failure.diagnostics?.attempts.orEmpty().any { it.outcome == "playability:LOGIN_REQUIRED" }
            if (!loginRequired) throw failure
            val message = if (youtube.signedIn) R.string.youtube_session_rejected else R.string.youtube_sign_in_required
            throw IOException(context.getString(message))
        }
    }
    private val youtubeSession get() = "youtube:${youtube.sessionGeneration}"

    suspend fun search(source: String, query: String): List<JSONObject> {
        require(query.isNotBlank() && query.length <= 200) { "Enter a track name" }
        return when (source) {
            "youtube" -> youtube.search(query)
            "soundcloud" -> engine.getTracks("scsearch20:$query")
            else -> error("Unsupported music source")
        }.mapNotNull { remember(source, it) }
    }

    suspend fun similar(track: Track, refresh: Boolean): List<JSONObject> {
        val source = track.sourcePlatform.key
        if (source == "local") return emptyList()
        val cacheKey = if (source == "youtube") "$youtubeSession:${track.id}" else track.id
        if (!refresh) cache.get(cacheKey)?.let { return it }
        val direct = attempt {
            if (source == "youtube") youtube.radio(requireNotNull(YouTubeMusic.videoId(track.sourceUrl)))
            else engine.getTracks(track.sourceUrl.trimEnd('/') + "/recommended", limit = 20)
        }.orEmpty().mapNotNull { remember(source, it) }
        val suggestions = direct.ifEmpty {
            attempt { search(source, track.artist.take(200)) }.orEmpty()
        }.filter { it.optString("source_url") != track.sourceUrl }
        if (suggestions.isNotEmpty()) cache.put(cacheKey, suggestions)
        return suggestions
    }

    fun restore(item: SoundTrack) {
        val id = item.mediaId.removePrefix("online:")
        entries.put(id, TrackMeta(id.substringAfter(':'), item.title, item.artist, item.duration, item.url, item.artwork))
    }

    /**
     * My Sound is a YouTube Music mix: even a SoundCloud or local seed is matched
     * to the YouTube Music catalogue before asking InnerTubeX for radio tracks.
     */
    suspend fun youtubeMatch(track: Track): Track? {
        if (track.sourcePlatform == SourcePlatform.YOUTUBE &&
            YouTubeMusic.videoId(track.sourceUrl) != null
        ) {
            return track
        }
        val wanted = normalizedTitle(track.title)
        val queries = listOf("${track.artist} ${track.title}".trim().take(200), track.title.trim().take(200))
            .filter { it.isNotEmpty() }.distinct()
        var fallback: Track? = null
        for (query in queries) {
            val found = attempt { search("youtube", query) }.orEmpty().mapNotNull { row ->
                runCatching { track("youtube", row.getString("source_id")) }.getOrNull()
            }
            if (fallback == null) fallback = found.firstOrNull()
            if (wanted.isEmpty()) continue
            found.firstOrNull { candidate ->
                val name = normalizedTitle(candidate.title)
                name == wanted || name.contains(wanted) || wanted.contains(name)
            }?.let { return it }
        }
        return fallback
    }

    suspend fun recommendations(seed: Track): List<Track> {
        val youtubeSeed = youtubeMatch(seed) ?: return emptyList()
        return similar(youtubeSeed, true)
            .filter { it.optString("source") == "youtube" }
            .mapNotNull { row ->
                runCatching { track("youtube", row.getString("source_id")) }.getOrNull()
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
        if (source == "youtube") youtubeStreams.prepare(youtubeSession, id)
        else if (source == "soundcloud") streams.prepare(source, track(source, id).sourceUrl)
    }

    suspend fun youtubeStream(id: String) = youtubeStreams.get(youtubeSession, id)

    fun mediaItem(source: String, id: String): MediaItem {
        val track = track(source, id)
        val uri = Uri.Builder().scheme("soundtube").authority("online").appendPath(source).appendPath(id).build()
        return MediaItem.Builder().setMediaId(track.id).setUri(uri)
            .setRequestMetadata(MediaItem.RequestMetadata.Builder().setMediaUri(Uri.parse(track.sourceUrl)).build())
            .setMediaMetadata(MediaMetadata.Builder().setTitle(track.title).setArtist(track.artist)
                .setDurationMs(track.durationMs.takeIf { it > 0 })
                .setArtworkUri(track.thumbnailPath?.let(Uri::parse)).build()).build()
    }

    suspend fun resolveStream(source: String, id: String, url: String?): YoutubeDLClient.AudioStream {
        require(source == "soundcloud")
        return streams.get(source, url ?: track(source, id).sourceUrl)
    }

    private suspend fun <T> attempt(operation: suspend () -> T): T? = try {
        operation()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
}
