package com.example.localplayer.data.lyrics

import com.example.localplayer.core.AppLog
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.domain.lyrics.LrcParser
import com.example.localplayer.domain.lyrics.Lyrics
import com.example.localplayer.domain.lyrics.LyricsQuery
import com.example.localplayer.domain.model.Track
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Response
import kotlin.coroutines.resume
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

/** Prefer local LRC and timed lyrics. A single provider's instrumental flag is not definitive. */
@Singleton
class LyricsRepository @Inject constructor(private val youtube: YouTubeMusic) {

    @Serializable
    private data class LrclibEntry(
        val trackName: String? = null,
        val artistName: String? = null,
        val duration: Double? = null,
        val syncedLyrics: String? = null,
        val plainLyrics: String? = null,
        val instrumental: Boolean = false,
    )

    @Serializable
    private data class OvhEntry(
        val lyrics: String? = null,
    )

    @Serializable private data class Search(val result: Matches? = null)
    @Serializable private data class Matches(val songs: List<Song> = emptyList())
    @Serializable private data class Song(val id: Long, val name: String, val duration: Long = 0,
                                         val artists: List<Artist> = emptyList())
    @Serializable private data class Artist(val name: String)
    @Serializable private data class SongLyrics(val lrc: Lrc? = null)
    @Serializable private data class Lrc(val lyric: String? = null)

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(REQUEST_TIMEOUT_SEC, TimeUnit.SECONDS)
        .readTimeout(REQUEST_TIMEOUT_SEC, TimeUnit.SECONDS)
        .callTimeout(REQUEST_TIMEOUT_SEC, TimeUnit.SECONDS)
        .build()

    private val json = Json { ignoreUnknownKeys = true }

    /** Кеш неудачных запросов «trackId -> (когда, инструментал)», чтобы не дёргать API повторно. */
    private val missCache = ConcurrentHashMap<String, Pair<Long, Boolean>>()

    suspend fun load(track: Track, refresh: Boolean = false): Lyrics =
        withContext(Dispatchers.IO) {
            val audioFile = track.localFilePath?.let { File(it) }

            if (!refresh) {
                if (audioFile != null) {
                    readSidecar(audioFile)?.let { return@withContext it }
                }
                val cached = missCache[track.id]
                if (cached != null && System.currentTimeMillis() - cached.first < MISS_TTL_MS) {
                    return@withContext Lyrics(
                        found = false,
                        instrumental = cached.second,
                        source = if (cached.second) Lyrics.SOURCE_LRCLIB else null,
                    )
                }
            }

            val lrclib = async { withTimeoutOrNull(6500L) { fetchLrclib(track) } }
            val youtubeText = YouTubeMusic.videoId(track.sourceUrl)?.let { id ->
                try {
                    withTimeoutOrNull(6500L) { youtube.lyrics(id) }
                } catch (cancelled: kotlinx.coroutines.CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    null
                }
            }
            fun found(text: String, source: String): Lyrics {
                missCache.remove(track.id)
                if (audioFile != null) saveSidecar(audioFile, text)
                return buildResult(text, source)
            }
            if (!youtubeText.isNullOrBlank() && LrcParser.parse(youtubeText).lines.any { it.text.isNotBlank() }) {
                lrclib.cancel()
                return@withContext found(youtubeText, "YouTube Music")
            }
            val payload = lrclib.await()
            payload?.syncedLyrics?.takeIf { it.isNotBlank() }?.let {
                return@withContext found(it, Lyrics.SOURCE_LRCLIB)
            }
            if (!youtubeText.isNullOrBlank()) return@withContext found(youtubeText, "YouTube Music")
            payload?.plainLyrics?.takeIf { it.isNotBlank() }?.let {
                return@withContext found(it, Lyrics.SOURCE_LRCLIB)
            }
            withTimeoutOrNull(7500L) { fetchNetEase(track) }?.let { return@withContext found(it, "NetEase Cloud Music") }
            fetchOvh(track)?.let { return@withContext found(it, Lyrics.SOURCE_OVH) }
            if (refresh && audioFile != null) readSidecar(audioFile)?.let { return@withContext it }
            val instrumental = payload?.instrumental == true
            rememberMiss(track.id, instrumental)
            Lyrics(found = false, instrumental = instrumental, source = Lyrics.SOURCE_LRCLIB.takeIf { instrumental })
        }

    // --- источники ---------------------------------------------------------

    private suspend fun fetchLrclib(track: Track): LyricsQuery.Candidate? {
        val variants = LyricsQuery.buildQueryVariants(track.title, track.artist)
        if (variants.isEmpty()) return null
        val durationSec = track.durationMs.takeIf { it > 0L }?.div(1000.0)

        for ((variantTitle, variantArtist) in variants) {
            lookupVariant(variantTitle, variantArtist, durationSec)?.let { return it }
        }

        // Свободный поиск по `q` — принимаем только близкие по длительности версии.
        val attempts = mutableListOf<Triple<String, String, String?>>()
        for ((variantTitle, variantArtist) in variants.take(2)) {
            val query = listOfNotNull(variantTitle, variantArtist)
                .joinToString(" ")
                .trim()
            if (query.isNotEmpty() && attempts.none { it.first == query }) {
                attempts.add(Triple(query, variantTitle, variantArtist))
            }
        }
        val (firstTitle, firstArtist) = variants.first()
        if (attempts.none { it.first == firstTitle }) {
            attempts.add(Triple(firstTitle, firstTitle, firstArtist))
        }

        for ((query, targetTitle, targetArtist) in attempts.take(3)) {
            val builder = LRCLIB_SEARCH.newBuilder().addQueryParameter("q", query)
            val items = parseEntryList(get(builder.build())) ?: continue
            LyricsQuery.pickBestCandidate(
                items,
                durationSec,
                targetArtist = targetArtist,
                targetTitle = targetTitle,
                toleranceSec = 10.0,
            )?.let { return it }
        }
        return null
    }

    /** Пробует точный `/api/get` и затем `/api/search` для одного варианта. */
    private suspend fun lookupVariant(
        title: String,
        artist: String?,
        durationSec: Double?,
    ): LyricsQuery.Candidate? {
        if (!artist.isNullOrEmpty()) {
            val builder = LRCLIB_GET.newBuilder()
                .addQueryParameter("track_name", title)
                .addQueryParameter("artist_name", artist)
            val entry = parseEntry(get(builder.build()))
            if (entry != null && entry.hasLyrics && (durationSec == null || entry.durationSec == null ||
                    kotlin.math.abs(durationSec - entry.durationSec) <= 15)) {
                return entry
            }
        }

        val builder = LRCLIB_SEARCH.newBuilder().addQueryParameter("track_name", title)
        if (!artist.isNullOrEmpty()) {
            builder.addQueryParameter("artist_name", artist)
        } else {
            builder.addQueryParameter("q", title)
        }
        val items = parseEntryList(get(builder.build())) ?: return null
        return LyricsQuery.pickBestCandidate(
            items,
            durationSec,
            targetArtist = artist,
            targetTitle = title,
        )
    }

    internal suspend fun fetchNetEase(track: Track): String? {
        val (title, artist) = LyricsQuery.cleanQueryMetadata(track.title, track.artist)
        val lead = LyricsQuery.leadArtist(artist)
        val key = LyricsQuery.normalize(lead)
        if (title.isBlank() || key.isEmpty()) return null
        val search = "https://music.163.com/api/search/get".toHttpUrl().newBuilder()
            .addQueryParameter("s", "$lead $title").addQueryParameter("type", "1")
            .addQueryParameter("limit", "10").addQueryParameter("offset", "0").build()
        val body = get(search) ?: return null
        val songs = runCatching { json.decodeFromString<Search>(body) }.getOrNull()?.result?.songs ?: return null
        val matches = songs.filter { song ->
            song.id > 0 && LyricsQuery.normalize(song.name) == LyricsQuery.normalize(title) &&
                song.artists.any { LyricsQuery.normalize(it.name) == key } &&
                (track.durationMs <= 0 || kotlin.math.abs(song.duration - track.durationMs) <= 6000)
        }.sortedBy { kotlin.math.abs(it.duration - track.durationMs) }
        for (song in matches.take(2)) {
            val raw = get("https://music.163.com/api/song/lyric?id=${song.id}&lv=-1&kv=-1&tv=-1".toHttpUrl()) ?: continue
            val text = runCatching { json.decodeFromString<SongLyrics>(raw) }.getOrNull()?.lrc?.lyric ?: continue
            val clean = text.lineSequence().filterNot { CREDIT.containsMatchIn(it) }.joinToString("\n").trim()
            if (LrcParser.parse(clean).lines.count { it.text.isNotBlank() } >= 2) return clean
        }
        return null
    }

    /** Запасной источник простого (несинхронного) текста — api.lyrics.ovh. */
    private suspend fun fetchOvh(track: Track): String? {
        val (cleanTitle, cleanArtist) = LyricsQuery.cleanQueryMetadata(track.title, track.artist)
        if (cleanTitle.isEmpty() || cleanArtist.isEmpty()) return null

        val url = LYRICS_OVH.newBuilder()
            .addPathSegment(cleanArtist)
            .addPathSegment(cleanTitle)
            .build()
        val body = get(url) ?: return null
        val entry = runCatching { json.decodeFromString<OvhEntry>(body) }
            .onFailure { AppLog.w("lyrics: не удалось разобрать ответ lyrics.ovh") }
            .getOrNull() ?: return null

        val text = entry.lyrics?.replace("\r\n", "\n")?.trim().orEmpty()
        if (text.isEmpty()) return null
        // Иногда вместо текста приходит заглушка «Paroles de la chanson ...».
        if (text.lowercase().startsWith("paroles de la chanson") && '\n' !in text) return null
        return TRIPLE_NEWLINES.replace(text, "\n\n")
    }

    // --- транспорт и парсинг ----------------------------------------------

    private suspend fun get(url: HttpUrl): String? = suspendCancellableCoroutine { result ->
        val request = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("User-Agent", USER_AGENT)
            .build()
        val call = client.newCall(request)
        result.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = result.resume(null)
            override fun onResponse(call: Call, response: Response) {
                val body = try {
                    response.use { if (it.isSuccessful) it.body.string() else null }
                } catch (_: IOException) {
                    null
                }
                result.resume(body)
            }
        })
    }

    private fun parseEntry(body: String?): LyricsQuery.Candidate? {
        if (body == null) return null
        val entry = runCatching { json.decodeFromString<LrclibEntry>(body) }.getOrNull() ?: return null
        return entry.toCandidate()
    }

    private fun parseEntryList(body: String?): List<LyricsQuery.Candidate>? {
        if (body == null) return null
        val items = runCatching { json.decodeFromString<List<LrclibEntry>>(body) }.getOrNull() ?: return null
        return items.map { it.toCandidate() }
    }

    private fun LrclibEntry.toCandidate() = LyricsQuery.Candidate(
        trackName = trackName,
        artistName = artistName,
        durationSec = duration,
        syncedLyrics = syncedLyrics,
        plainLyrics = plainLyrics,
        instrumental = instrumental,
    )

    // --- локальный кеш -----------------------------------------------------

    private fun sidecarFor(audio: File): File =
        File(audio.parentFile, "${audio.nameWithoutExtension}.lrc")

    private fun readSidecar(audio: File): Lyrics? {
        val sidecar = sidecarFor(audio)
        if (!sidecar.isFile) return null
        val content = runCatching { sidecar.readText() }.getOrNull()?.trim().orEmpty()
        if (content.isEmpty()) return null
        return buildResult(content, Lyrics.SOURCE_LRC)
    }

    private fun saveSidecar(audio: File, content: String) {
        val text = content.trim()
        if (text.isEmpty()) return
        runCatching { sidecarFor(audio).writeText(text + "\n") }
            .onFailure { AppLog.w("lyrics: не удалось сохранить ${sidecarFor(audio).name}", it) }
    }

    private fun buildResult(raw: String, source: String): Lyrics {
        val parsed = LrcParser.parse(raw)
        return if (parsed.lines.isNotEmpty()) {
            Lyrics(
                found = true,
                synced = true,
                source = source,
                plain = parsed.plain.ifEmpty { null },
                lines = parsed.lines,
            )
        } else {
            Lyrics(found = true, synced = false, source = source, plain = raw.trim())
        }
    }

    private fun rememberMiss(trackId: String, instrumental: Boolean) {
        missCache[trackId] = System.currentTimeMillis() to instrumental
    }

    private companion object {
        const val REQUEST_TIMEOUT_SEC = 4L
        val CREDIT = Regex("""^\s*(?:\[[^]]+]\s*)*(?:(?:作词|作曲|编曲|制作人|混音)\s*[:：]|纯音乐|暂无歌词)""")
        const val MISS_TTL_MS = 10 * 60 * 1000L
        const val USER_AGENT = "SoundTube (https://github.com/Denisplokhikh/SoundTube)"

        val LRCLIB_GET: HttpUrl = "https://lrclib.net/api/get".toHttpUrl()
        val LRCLIB_SEARCH: HttpUrl = "https://lrclib.net/api/search".toHttpUrl()
        val LYRICS_OVH: HttpUrl = "https://api.lyrics.ovh/v1".toHttpUrl()
        val TRIPLE_NEWLINES = Regex("\n{3,}")
    }
}
