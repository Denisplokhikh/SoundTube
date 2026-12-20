package com.example.localplayer.data.downloader

import android.net.Uri
import com.example.localplayer.domain.util.TrackIds
import com.metrolist.innertubex.InnerTube
import com.metrolist.innertubex.cipher.PlayerConfigRepository
import com.metrolist.innertubex.cipher.RemotePlayerConfigStore
import com.metrolist.innertubex.cipher.YouTubeCipherService
import com.metrolist.innertubex.extraction.*
import com.metrolist.innertubex.extraction.strategy.PlaybackClientCatalog
import com.metrolist.innertubex.models.YouTubeClient
import com.metrolist.innertubex.models.Runs
import com.metrolist.innertubex.models.response.AccountMenuResponse
import com.metrolist.innertubex.models.response.PlayerResponse
import com.metrolist.innertubex.pages.*
import com.metrolist.innertubex.sabr.ExperimentalSabrApi
import com.metrolist.innertubex.sabr.SabrAudioStream
import com.metrolist.innertubex.sabr.SabrFailureKind
import com.metrolist.innertubex.sabr.findSabrProtocolException
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.catch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import io.ktor.http.isSuccess
import java.io.IOException
import java.util.Locale
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class YouTubeMusic @Inject constructor() {
    private val http by lazy {
        HttpClient(OkHttp) {
            install(HttpTimeout) {
                connectTimeoutMillis = 10_000
                socketTimeoutMillis = 20_000
                requestTimeoutMillis = 45_000
            }
            install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true }) }
        }
    }
    private val api by lazy { InnerTube(http) }
    private val explicit = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    val sessionGeneration get() = api.sessionSnapshot().generation
    val signedIn get() = api.hasSapCookieAuth()

    fun setSession(cookie: String?) {
        api.replaceSession(cookie, null, null, "0", useLoginForBrowse = !cookie.isNullOrBlank())
    }

    data class Profile(val name: String, val handle: String, val photo: String?)

    suspend fun verifySession(cookie: String): Profile? = withContext(Dispatchers.IO) {
        val probe = api.createIsolatedSession(includeAccount = false)
        try {
            probe.cookie = cookie
            if (!probe.hasSapCookieAuth()) return@withContext null
            val menu = probe.accountMenu(YouTubeClient.WEB_REMIX).body<AccountMenuResponse>()
            fun Runs?.label() = this?.runs.orEmpty().joinToString("") { it.text }.trim()
            menu.actions.firstNotNullOfOrNull { action ->
                val popup = action.openPopupAction?.popup
                val renderer = popup?.multiPageMenuRenderer ?: popup?.popupContent?.multiPageMenuRenderer
                renderer?.header?.activeAccountHeaderRenderer?.let {
                    Profile(it.accountName.label(), it.channelHandle.label().ifBlank { it.email.label() },
                        it.accountPhoto?.thumbnails?.lastOrNull()?.url)
                }
            }
        } finally {
            probe.close()
        }
    }

    suspend fun setLiked(video: String, liked: Boolean, generation: Long) {
        require(video.matches(Regex("[\\w-]{11}")))
        val session = api.sessionSnapshot()
        check(session.generation == generation && signedIn)
        val response = if (liked) api.likeVideo(YouTubeClient.WEB_REMIX, video, session)
            else api.unlikeVideo(YouTubeClient.WEB_REMIX, video, session)
        check(response.status.isSuccess())
        val body = response.body<JsonObject>()
        check("error" !in body && "responseContext" in body)
    }

    suspend fun savedPlaylists(): Map<String, String> {
        val result = linkedMapOf<String, String>()
        var page = api.browsePage("FEmusic_liked_playlists", setLogin = true)
        val seen = mutableSetOf<PageContinuation>()
        while (true) {
            for (section in page.sections) {
                libraryItems(section.items, section.continuation) { items ->
                    for (item in items.filterIsInstance<PlaylistItem>()) {
                        val id = item.id.removePrefix("VL")
                        if (id.isNotBlank() && id !in setOf("LM", "SE")) result[id] = item.title
                    }
                }
            }
            val cursor = page.continuation ?: break
            check(seen.add(cursor))
            page = api.moreSections(cursor, setLogin = true)
        }
        return result
    }

    suspend fun savedSongs(id: String, receive: suspend (List<TrackMeta>) -> Unit) {
        val page = api.playlistPage(id, setLogin = true)?.items ?: throw IOException("Playlist unavailable")
        libraryItems(page.items, page.continuation) { items ->
            receive(items.filterIsInstance<SongItem>().map { it.meta() })
        }
    }

    private suspend fun libraryItems(
        first: List<YTItem>,
        next: PageContinuation?,
        setLogin: Boolean = true,
        receive: suspend (List<YTItem>) -> Unit,
    ) {
        receive(first)
        val seen = mutableSetOf<PageContinuation>()
        var cursor = next
        while (cursor != null) {
            check(seen.add(cursor))
            val page = api.moreItems(cursor, setLogin = setLogin)
            receive(page.items)
            cursor = page.continuation
        }
    }
    private val extractor by lazy {
        val config = RemotePlayerConfigStore(http, PlayerConfigRepository.disabled())
        val cipher = YouTubeCipherService(http, config)
        InnerTubeExtractor(YtConfigParserImpl(http, api, config, cipherService = cipher), cipher, api)
    }

    suspend fun search(query: String): List<TrackMeta> {
        val results = api.searchPage(query).items
        val top = results.firstOrNull()
        val featured = optional {
            when (top) {
                is AlbumItem -> api.albumPage(top.id)?.songs.orEmpty()
                is ArtistItem -> api.artistPage(top.id)?.sections.orEmpty().flatMap { it.items }.filterIsInstance<SongItem>()
                else -> emptyList()
            }
        }.orEmpty()
        val songs = featured + results.filterIsInstance<SongItem>()
        val extra = if (songs.size < 10) optional {
            api.searchPage(query, SearchFilter.SONGS).items.filterIsInstance<SongItem>()
        }.orEmpty() else emptyList()
        return (songs + extra)
            .distinctBy { it.id }.take(30).map { song ->
                song.meta((top as? ArtistItem)?.takeIf { song in featured })
            }
    }

    suspend fun artists(query: String): List<ArtistItem> =
        api.searchPage(query, SearchFilter.ARTISTS).items.filterIsInstance<ArtistItem>()
            .distinctBy { it.id }.take(12)

    suspend fun credits(videoId: String): List<ArtistLink> =
        api.watchQueue(videoId = videoId).items.items.firstOrNull { it.id == videoId }?.links().orEmpty()

    suspend fun portrait(id: String): String? = api.artistPage(id)?.artist?.thumbnail

    suspend fun artist(id: String): Pair<ArtistPage, List<TrackMeta>> {
        val page = api.artistPage(id) ?: throw IOException("Artist unavailable")
        // The video shelf often repeats the song shelf with different video IDs.
        val songs = page.sections.flatMap { it.items }.filterIsInstance<SongItem>()
            .distinctBy { it.id }.distinctBy { it.title.trim().lowercase() }.map { it.meta(page.artist) }
        return page to songs
    }

    suspend fun catalog(id: String): List<YTItem> {
        val artist = api.artistPage(id) ?: throw IOException("Artist unavailable")
        return artistItems(artist) { it is AlbumItem || it is PlaylistItem }
    }

    suspend fun popularSongs(id: String): List<TrackMeta> {
        val artist = api.artistPage(id) ?: throw IOException("Artist unavailable")
        return artistItems(artist) { it is SongItem }.filterIsInstance<SongItem>()
            .distinctBy { it.title.trim().lowercase() }.map { it.meta(artist.artist) }
    }

    private suspend fun artistItems(artist: ArtistPage, include: (YTItem) -> Boolean): List<YTItem> {
        val items = mutableListOf<YTItem>()
        suspend fun collect(section: Section) {
            libraryItems(section.items, section.continuation, setLogin = signedIn) { items.addAll(it) }
        }
        for (section in artist.sections) {
            if (section.items.none(include)) continue
            collect(section)
            val more = section.more ?: continue
            var page = api.browsePage(more.id, more.params, setLogin = signedIn)
            val seen = mutableSetOf<PageContinuation>()
            while (true) {
                for (shelf in page.sections) collect(shelf)
                val cursor = page.continuation ?: break
                if (!seen.add(cursor)) break
                page = api.moreSections(cursor, setLogin = signedIn)
            }
        }
        return items.distinctBy { it.id }
    }

    suspend fun artistPlaylist(id: String): Pair<PlaylistItem, List<TrackMeta>> {
        val page = api.playlistPage(id) ?: throw IOException("Playlist unavailable")
        return page.playlist to collectSongs(page.items.items, page.items.continuation)
            .distinctBy { it.id }.map { it.meta() }
    }

    suspend fun album(id: String): Pair<AlbumItem, List<TrackMeta>> {
        val page = api.albumPage(id) ?: throw IOException("Album unavailable")
        val songs = collectSongs(page.songs, page.songsContinuation).distinctBy { it.id }
        return page.album to songs.map { song ->
            val meta = song.meta()
            meta.copy(thumbnail = meta.thumbnail ?: page.album.thumbnail,
                artist = meta.artist?.ifBlank { page.album.artists.joinToString(", ") { it.name } })
        }
    }

    suspend fun radio(id: String): List<TrackMeta> =
        api.watchQueue(videoId = id, playlistId = "RDAMVM$id").items.items
            .filterNot { it.id == id }.distinctBy { it.id }.map { it.meta() }

    suspend fun tracks(url: String): List<TrackMeta> {
        val uri = Uri.parse(url)
        val id = videoId(url)
        val list = uri.getQueryParameter("list")?.takeIf { it.isNotBlank() }
        if (id != null) {
            val song = optional { api.watchQueue(videoId = id).items.items.find { it.id == id } }
            if (song != null) return listOf(song.meta())
            // Ordinary YouTube videos may have no Music queue entry.
            val details = api.player(YouTubeClient.WEB, id).body<PlayerResponse>().videoDetails
                ?.takeIf { it.videoId == id } ?: throw IOException("Video unavailable")
            return listOf(TrackMeta(id, details.title, details.author,
                (details.lengthSeconds?.toLongOrNull() ?: 0L) * 1000L,
                "https://www.youtube.com/watch?v=$id", "https://i.ytimg.com/vi/$id/hqdefault.jpg"))
        }
        val songs = when {
            list != null -> {
                val page = api.playlistPage(list)?.items ?: throw IOException("Playlist unavailable")
                collectSongs(page.items, page.continuation)
            }
            uri.path?.startsWith("/browse/") == true -> {
                val album = api.albumPage(requireNotNull(uri.lastPathSegment)) ?: throw IOException("Album unavailable")
                collectSongs(album.songs, album.songsContinuation)
            }
            else -> throw IOException("Unsupported YouTube link")
        }
        return songs.distinctBy { it.id }.map { it.meta() }.ifEmpty { throw IOException("No playable tracks") }
    }

    private suspend fun collectSongs(first: List<YTItem>, next: PageContinuation?): List<SongItem> {
        val songs = first.filterIsInstance<SongItem>().toMutableList()
        val seen = mutableSetOf<PageContinuation>()
        var cursor = next
        while (cursor != null && seen.add(cursor)) {
            val page = api.moreItems(cursor)
            songs += page.items.filterIsInstance<SongItem>()
            cursor = page.continuation
        }
        return songs
    }

    suspend fun lyrics(id: String): String? {
        val browse = api.watchQueue(videoId = id).lyricsBrowseId ?: return null
        return optional { api.syncedLyrics(browse) }?.lines?.takeIf { it.isNotEmpty() }?.joinToString("\n") {
            val ms = it.startMillis
            String.format(Locale.ROOT, "[%02d:%02d.%03d]%s", ms / 60000, ms / 1000 % 60, ms % 1000, it.text)
        } ?: api.lyrics(browse)?.text
    }

    private suspend fun <T> optional(block: suspend () -> T): T? = try {
        block()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }

    suspend fun stream(id: String, download: Boolean = false): ExtractedStream = withContext(Dispatchers.IO) {
        require(id.matches(Regex("[\\w-]{11}")))
        val quality = if (download) AudioQuality.MP4 else AudioQuality.HIGH
        val hints = ContentHints(isExplicit = if (id in explicit) true else null)
        val direct = hints.withStreamCapabilities(allowHls = !download, allowSabr = false)
        try {
            extractor.extract(id, direct, audioQuality = quality)?.let { return@withContext it }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: StreamResolveException) {
            if (failure.reason == StreamResolveException.Reason.AGE_RESTRICTED) throw failure
        }
        extractor.extract(id, hints.copy(sabrFirst = true).withStreamCapabilities(allowHls = !download),
            audioQuality = quality) ?: throw IOException("No playable YouTube audio")
    }

    @OptIn(ExperimentalSabrApi::class)
    fun sabr(stream: ExtractedStream) = SabrAudioStream(http, requireNotNull(stream.sabrBootstrap)).bytes()

    @OptIn(ExperimentalSabrApi::class)
    internal fun verifiedSabr(stream: ExtractedStream, attestation: YouTubeAttestation) = kotlinx.coroutines.flow.flow {
        val bootstrap = requireNotNull(stream.sabrBootstrap)
        val session = api.sessionSnapshot()
        val profile = PlaybackClientCatalog.findManifest(stream.clientName.substringBefore("__"))
        suspend fun proof(): ByteArray? {
            if (sessionGeneration != session.generation) return null
            val visitor = bootstrap.tokenVisitorData?.takeIf(String::isNotBlank)
                ?: session.visitorData?.takeIf(String::isNotBlank)
                ?: api.fetchFreshVisitorData(session) ?: return null
            val cookie = session.cookie.takeIf { profile?.request?.cookies == true }
            return attestation.proof(stream.videoId, visitor, cookie)
                ?.takeIf { sessionGeneration == session.generation }
        }
        var delivered = 0L
        SabrAudioStream(http, bootstrap, tokenSupplier = ::proof).bytes().catch { failure ->
            val error = failure.findSabrProtocolException()
            if (error?.httpStatusCode != 403 && error?.kind != SabrFailureKind.ATTESTATION_REQUIRED) throw failure
            // A late proof can arrive after the server has rejected the request.
            // Retry once with proof attached from byte zero, preserving the exact same rendition.
            val verified = bootstrap.copy(poToken = proof() ?: throw failure)
            var skip = delivered
            SabrAudioStream(http, verified).bytes().collect { bytes ->
                val offset = minOf(skip, bytes.size.toLong()).toInt()
                skip -= offset
                if (offset < bytes.size) emit(if (offset == 0) bytes else bytes.copyOfRange(offset, bytes.size))
            }
            if (skip > 0) throw failure
        }.collect { bytes ->
            emit(bytes)
            delivered += bytes.size
        }
    }

    private fun SongItem.links() = artists.filterNot { playCount.matches(it.name.trim()) }.mapNotNull { artist ->
        artist.id?.takeIf { it.isNotBlank() }?.let { ArtistLink(it, artist.name) }
    }.distinctBy { it.id }

    private fun SongItem.meta(owner: ArtistItem? = null): TrackMeta {
        if (explicit) {
            if (this@YouTubeMusic.explicit.size >= 1024) this@YouTubeMusic.explicit.clear()
            this@YouTubeMusic.explicit.add(id)
        }
        // On artist shelves the byline can be a play count instead of a credit.
        val names = artists.filterNot { playCount.matches(it.name.trim()) }.joinToString(", ") { it.name }
        val fallback = owner?.takeIf { names.isBlank() }
        val credits = if (fallback == null) links() else listOf(ArtistLink(fallback.id, fallback.title))
        return TrackMeta(id, title, fallback?.title ?: names,
            (durationSeconds ?: 0) * 1000L, "https://www.youtube.com/watch?v=$id", thumbnail, credits)
    }

    companion object {
        private val playCount = Regex(
            """[\d\s.,\u00a0\u202f]+(?:[kmb]|тыс\.?|млн|млрд)?[\s\u00a0\u202f]*(?:plays?|views?|прослушивани[йяе]|просмотр(?:а|ов)?)""",
            RegexOption.IGNORE_CASE,
        )

        fun videoId(url: String): String? = TrackIds.forUrl(url)
            .takeIf { it.startsWith(TrackIds.YOUTUBE_PREFIX) }?.removePrefix(TrackIds.YOUTUBE_PREFIX)
    }
}
