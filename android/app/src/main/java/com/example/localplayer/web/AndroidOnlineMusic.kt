package com.example.localplayer.web

import android.content.Context
import android.net.Uri
import com.example.localplayer.R
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.data.downloader.SoundcloudMetadata
import com.metrolist.innertubex.pages.PlaylistItem
import com.metrolist.innertubex.pages.YTItem
import com.metrolist.innertubex.pages.AlbumItem
import com.metrolist.innertubex.pages.ArtistItem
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
import com.example.localplayer.domain.util.TrackIds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.json.JSONArray
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

private val titleNoise = Regex("""\b(official|video|audio|lyrics|visualizer)\b|[^\p{L}\p{N}]+""")
private fun normalizedTitle(value: String) = value.lowercase().replace(titleNoise, "")

@Singleton
internal class AndroidOnlineMusic @Inject constructor(
    private val engine: YoutubeDLClient,
    private val soundcloud: SoundcloudMetadata,
    private val youtube: YouTubeMusic,
    @ApplicationContext private val context: Context,
) {
    private val cache = LruCache<String, List<JSONObject>>(48)
    private val entries = LruCache<String, TrackMeta>(512)
    private val portraits = LruCache<String, String>(128)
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
    val sessionGeneration get() = youtube.sessionGeneration
    private val youtubeSession get() = "youtube:${youtube.sessionGeneration}"

    private suspend fun cloudTracks(url: String): List<TrackMeta> {
        val tracks = engine.getTracks(url, limit = 20)
        val missing = tracks.filter { it.thumbnail.isNullOrBlank() }.mapNotNull { it.soundcloudId }
        val details = soundcloud.fetchTracks(missing)
        return tracks.map { track ->
            val info = details[track.soundcloudId] ?: return@map track
            track.copy(thumbnail = info.thumbnail, title = info.title, artist = info.artist ?: track.artist,
                durationMs = info.durationMs.takeIf { it > 0 } ?: track.durationMs)
        }
    }

    suspend fun search(source: String, query: String): List<JSONObject> {
        require(query.isNotBlank() && query.length <= 200) { "Enter a track name" }
        return when (source) {
            "youtube" -> youtube.search(query)
            "soundcloud" -> cloudTracks("scsearch20:$query")
            else -> error("Unsupported music source")
        }.mapNotNull { remember(source, it) }
    }

    private fun artistCard(item: ArtistItem) = JSONObject().put("id", item.id)
        .put("name", item.title).put("thumbnail", item.thumbnail).put("subtitle", item.subtitle)
        .also { item.thumbnail?.let { url -> portraits.put(item.id, url) } }

    suspend fun portrait(id: String): String? = portraits.get(id)
        ?: youtube.portrait(id)?.also { portraits.put(id, it) }

    private fun albumCard(item: AlbumItem) = JSONObject().put("id", item.id)
        .put("name", item.title).put("thumbnail", item.thumbnail).put("year", item.year)

    suspend fun artists(query: String, video: String?): JSONObject {
        require(query.length <= 200)
        if (!video.isNullOrBlank()) {
            require(video.matches(Regex("[A-Za-z0-9_-]{11}")))
            val credits = entries.get("youtube:$video")?.artists?.takeIf { it.isNotEmpty() }
                ?: attempt { youtube.credits(video) }.orEmpty()
            if (credits.isNotEmpty()) return JSONObject().put("exact", true)
                .put("items", JSONArray(credits.map { JSONObject().put("id", it.id).put("name", it.name) }))
        }
        val results = if (query.isBlank()) emptyList() else youtube.artists(query).map(::artistCard)
        return JSONObject().put("exact", false).put("items", JSONArray(results))
    }

    private fun releases(items: List<YTItem>) = JSONArray(items.mapNotNull { item ->
        when (item) {
            is AlbumItem -> albumCard(item)
            is PlaylistItem -> JSONObject().put("id", item.id.removePrefix("VL")).put("playlist", true)
                .put("name", item.title).put("thumbnail", item.thumbnail)
            else -> null
        }
    })

    suspend fun popularSongs(id: String) = JSONArray(youtube.popularSongs(id).mapNotNull { remember("youtube", it) })

    suspend fun catalog(id: String) = releases(youtube.catalog(id))

    suspend fun artistPlaylist(id: String): JSONObject {
        val (playlist, songs) = youtube.artistPlaylist(id)
        return JSONObject().put("name", playlist.title).put("thumbnail", playlist.thumbnail)
            .put("tracks", JSONArray(songs.mapNotNull { remember("youtube", it) }))
    }

    suspend fun artist(id: String): JSONObject {
        val (page, songs) = youtube.artist(id)
        val items = page.sections.flatMap { it.items }.distinctBy { it.id }
        return artistCard(page.artist).put("id", id).put("description", page.description)
            .put("subscribers", page.subscriberCountText)
            .put("tracks", JSONArray(songs.mapNotNull { remember("youtube", it) }))
            .put("albums", releases(items))
            .put("related", JSONArray(items.filterIsInstance<ArtistItem>().filter { it.id != id }.map(::artistCard)))
    }

    suspend fun album(id: String): JSONObject {
        val (album, songs) = youtube.album(id)
        return albumCard(album).put("tracks", JSONArray(songs.mapNotNull { remember("youtube", it) }))
    }

    suspend fun similar(track: Track, refresh: Boolean): List<JSONObject> {
        val source = track.sourcePlatform.key
        if (source == "local") return emptyList()
        val cacheKey = if (source == "youtube") "$youtubeSession:${track.id}" else track.id
        if (!refresh) cache.get(cacheKey)?.let { return it }
        val direct = attempt {
            if (source == "youtube") youtube.radio(requireNotNull(YouTubeMusic.videoId(track.sourceUrl)))
            else cloudTracks(track.sourceUrl.trimEnd('/') + "/recommended")
        }.orEmpty().mapNotNull { remember(source, it) }
        val suggestions = direct.ifEmpty {
            attempt { search(source, track.artist.take(200)) }.orEmpty()
        }.filter { it.optString("source_url") != track.sourceUrl }
        if (suggestions.isNotEmpty()) cache.put(cacheKey, suggestions)
        return suggestions
    }

    fun restore(item: SoundTrack) {
        val id = item.mediaId.removePrefix("online:")
        // A live search result also carries artist IDs that the playback snapshot omits.
        if (entries.get(id) != null) return
        entries.put(id, TrackMeta(id.substringAfter(':'), item.title, item.artist, item.duration, item.url, item.artwork))
    }

    /** Match local seeds against the YouTube Music catalogue. */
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
        val source = if (seed.sourcePlatform == SourcePlatform.SOUNDCLOUD) seed
            else youtubeMatch(seed) ?: return emptyList()
        val platform = source.sourcePlatform.key
        return similar(source, true)
            .filter { it.optString("source") == platform }
            .mapNotNull { row ->
                runCatching { track(platform, row.getString("source_id")) }.getOrNull()
            }
    }

    private fun remember(source: String, metadata: TrackMeta): JSONObject? {
        val url = metadata.webpageUrl ?: return null
        if (!url.startsWith("https://")) return null
        val id = metadata.sourceId?.takeIf(String::isNotBlank) ?: url
        entries.put("$source:$id", metadata)
        return JSONObject().put("id", "online:$source:$id").put("source_id", id)
            .put("soundKey", if (source == "youtube") TrackIds.youtube(id) else TrackIds.forUrl(url))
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

    fun prepareRadio(item: MediaItem) {
        // The search entry may have been evicted while the radio queue was playing.
        val uri = item.localConfiguration?.uri ?: return
        when (uri.pathSegments.firstOrNull()) {
            "youtube" -> uri.lastPathSegment?.let { prepare("youtube", it) }
            "soundcloud" -> item.requestMetadata.mediaUri?.let { streams.prepare("soundcloud", it.toString()) }
        }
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
