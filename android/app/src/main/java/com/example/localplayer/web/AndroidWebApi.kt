package com.example.localplayer.web

import android.media.MediaMetadataRetriever
import com.example.localplayer.sound.*
import com.example.localplayer.media.forRadio
import com.example.localplayer.media.media
import java.util.UUID
import android.net.Uri
import androidx.room.withTransaction
import com.example.localplayer.core.i18n.LanguageMode
import com.example.localplayer.core.i18n.LanguagePreferences
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.data.downloader.EngineState
import com.example.localplayer.data.downloader.TrackMeta
import com.example.localplayer.data.local.db.AppDatabase
import com.example.localplayer.data.local.db.dao.PlaylistDao
import com.example.localplayer.data.local.db.dao.TrackDao
import com.example.localplayer.data.local.db.entity.TrackEntity
import com.example.localplayer.data.local.db.toDomain
import com.example.localplayer.data.local.files.AudioFileManager
import com.example.localplayer.data.local.files.TrackCovers
import com.example.localplayer.data.lyrics.LyricsRepository
import com.example.localplayer.data.repository.DownloadRepository
import com.example.localplayer.data.repository.LibraryRepository
import com.example.localplayer.data.repository.SubmitResult
import com.example.localplayer.data.sync.ImportOutcome
import com.example.localplayer.data.sync.SyncImporter
import com.example.localplayer.data.sync.lan.LanSyncRepository
import com.example.localplayer.data.sync.lan.LanSyncState
import com.example.localplayer.domain.lyrics.Lyrics
import com.example.localplayer.domain.model.DownloadState
import com.example.localplayer.domain.model.DownloadTask
import com.example.localplayer.domain.model.Track
import com.example.localplayer.media.PlayerController
import com.example.localplayer.media.PlaybackEffects
import com.example.localplayer.ui.theme.ThemeMode
import com.example.localplayer.ui.theme.ThemePreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject

internal class AndroidWebApi @Inject constructor(
    private val database: AppDatabase,
    private val sound: SoundRepository,
    private val tracks: TrackDao,
    private val playlists: PlaylistDao,
    private val library: LibraryRepository,
    private val downloads: DownloadRepository,
    private val files: AudioFileManager,
    private val engine: YoutubeDLClient,
    private val lyrics: LyricsRepository,
    private val importer: SyncImporter,
    private val lan: LanSyncRepository,
    private val player: PlayerController,
    private val effects: PlaybackEffects,
    private val language: LanguagePreferences,
    private val theme: ThemePreferences,
    private val online: AndroidOnlineMusic,
) {
    private data class CoverSource(val thumbnail: File?, val audio: File?, val remote: String?)
    private val covers = ConcurrentHashMap<String, CoverSource>()
    val soundChanges = sound.changes
    private var playRequest = 0L
    val tasks = downloads.observeTasks()
    val playerState = player.state
    val playerPosition = player.positionMs
    val spectrum = effects.spectrum
    val lanState = lan.state

    fun preferences(): JSONObject = JSONObject()
        .put("mix", sound.mode.name)
        .put("wifiOnly", sound.wifiOnly)
        .put("startPage", sound.startPage)
        .put("language", language.mode.value.tag)
        .put("theme", when (theme.mode.value) {
            ThemeMode.LIGHT -> "paper"
            ThemeMode.DARK -> "midnight"
            ThemeMode.SYSTEM -> null
        })

    fun lanSnapshot(state: LanSyncState): JSONObject = when (state) {
        LanSyncState.Idle -> JSONObject().put("state", "idle")
        LanSyncState.Connecting -> JSONObject().put("state", "connecting")
        is LanSyncState.Syncing -> JSONObject().put("state", "syncing").put("done", state.done).put("total", state.total)
        is LanSyncState.Completed -> JSONObject().put("state", "completed").put("failed", state.failed)
        is LanSyncState.Failed -> JSONObject().put("state", "failed").put("message", state.message)
    }

    fun cover(id: String): ByteArray? {
        val source = covers[id] ?: return null
        source.thumbnail?.takeIf(File::isFile)?.let { return it.readBytes() }
        val audio = source.audio?.takeIf(File::isFile) ?: return null
        val saved = TrackCovers.sidecar(audio)
        if (saved.isFile && saved.length() in 1L..TrackCovers.MAX_BYTES) return saved.readBytes()
        TrackCovers.fetch(source.remote)?.let {
            TrackCovers.save(audio, it)
            return it
        }
        val metadata = MediaMetadataRetriever()
        return try {
            metadata.setDataSource(audio.absolutePath)
            metadata.embeddedPicture
        } finally {
            metadata.release()
        }
    }

    suspend fun trackFile(id: String): File = withContext(Dispatchers.IO) {
        tracks.findById(id)?.localFilePath?.let(::File)?.takeIf(File::isFile)
            ?: error("Audio file is unavailable")
    }

    suspend fun request(request: JSONObject): Any? {
        val uri = Uri.parse(request.getString("path"))
        val parts = uri.pathSegments
        require(parts.firstOrNull() == "api" && uri.scheme == null && uri.authority == null)
        val method = request.optString("method", "GET")
        val body = request.optJSONObject("body") ?: JSONObject()
        val id = parts.getOrNull(2)
        return when (parts.getOrNull(1)) {
            "health" -> JSONObject().put("ok", true)
            "auth" -> JSONObject().put("authenticated", true).put("local", true)
            "settings" -> JSONObject().put("audio_format", "m4a").put("music_dir", "SoundTube")
                .put("is_default_music_dir", true)
            "home" -> home()
            "subscriptions" -> withContext(Dispatchers.IO) {
                when (method) {
                    "GET" -> Unit
                    "POST" -> sound.subscriptions.follow(body)
                    "DELETE" -> sound.subscriptions.unfollow(requireNotNull(id))
                    else -> error("Unknown subscription operation")
                }
                if (method != "GET") sound.changes.emit(Change.RERANK)
                JSONArray(sound.subscriptions.all())
            }
            "artists" -> withContext(Dispatchers.IO) {
                if (id == null) online.artists(uri.getQueryParameter("q").orEmpty(), uri.getQueryParameter("video"))
                else if (parts.getOrNull(3) == "portrait") online.portrait(id)
                else if (parts.getOrNull(3) == "songs") online.popularSongs(id)
                else online.artist(id)
            }
            "catalogs" -> withContext(Dispatchers.IO) { online.catalog(requireNotNull(id)) }
            "sets" -> withContext(Dispatchers.IO) { online.artistPlaylist(requireNotNull(id)) }
            "albums" -> withContext(Dispatchers.IO) { online.album(requireNotNull(id)) }
            "history" -> {
                require(method == "DELETE")
                sound.clear(false)
                null
            }
            "recommendations" -> when (id) {
                "feedback" -> {
                    if (method == "DELETE") sound.clear(true)
                    else sound.rate(body.getString("id"), body.getInt("rating"), body.optBoolean("heart"))
                    null
                }
                "hidden" -> hidden()
                "refresh" -> {
                    if (sound.allowed) {
                        sound.mix().seeds.distinctBy { it.artist }.take(2).forEach { sound.discover(it) }
                    }
                    null
                }
                else -> error("Unknown recommendation operation")
            }
            "preferences" -> {
                if (body.has("mix") || body.has("wifiOnly") || body.has("startPage")) {
                    sound.configure(body.optString("mix", sound.mode.name),
                        body.optBoolean("wifiOnly", sound.wifiOnly), body.optString("startPage", sound.startPage))
                }
                if (body.has("language")) {
                    language.setMode(if (body.getString("language") == "ru") LanguageMode.RUSSIAN else LanguageMode.ENGLISH)
                }
                if (body.has("theme")) {
                    theme.setMode(if (body.getString("theme") == "paper") ThemeMode.LIGHT else ThemeMode.DARK)
                }
                preferences()
            }
            "engine" -> {
                if (method == "POST") engine.updateBinaries().getOrThrow()
                JSONObject().put("version", (engine.state.value as? EngineState.Ready)?.version)
            }
            "lan-sync" -> lan.sync(body.getString("url"), body.getString("pin"))
            "library" -> if (method == "DELETE") {
                val trackId = uri.getQueryParameter("path").orEmpty()
                player.stopIfCurrent(trackId)
                check(library.deleteTrack(trackId)) { "Track not found" }
                covers.remove(trackId)
                null
            } else libraryResponse()
            "playlists" -> playlistRequest(method, id, parts.getOrNull(3), uri, body)
            "jobs" -> jobRequest(method, id, parts.getOrNull(3))
            "import" -> submit(body.getString("url"))
            "lyrics" -> lyricResponse(
                lyrics.load(track(uri.getQueryParameter("path").orEmpty()), uri.getQueryParameter("refresh") == "true"),
            )
            "search" -> JSONArray(online.search(uri.getQueryParameter("source").orEmpty(),
                uri.getQueryParameter("q").orEmpty()))
            "similar" -> similar(uri.getQueryParameter("path").orEmpty(), uri.getQueryParameter("refresh") == "true")
            "online" -> {
                val source = id.orEmpty()
                val identifier = parts.getOrNull(3).orEmpty()
                when (parts.getOrNull(4)) {
                    "prepare" -> { online.prepare(source, identifier); null }
                    "lyrics" -> {
                        sound.lookup("online:$source:$identifier")
                        lyricResponse(lyrics.load(online.track(source, identifier), uri.getQueryParameter("refresh") == "true"))
                    }
                    else -> error("Unknown online operation")
                }
            }
            "player" -> playerRequest(id, body)
            "sync" -> if (id == "export") exportLibrary() else importLibrary(body)
            else -> error("Unknown Android operation")
        }
    }

    suspend fun submit(url: String): JSONObject = when (val result = downloads.submit(url.trim())) {
        is SubmitResult.Queued -> JSONObject().put("id", result.trackId).put("title", result.title)
        is SubmitResult.QueuedPlaylist -> JSONObject().put("total", result.count)
        is SubmitResult.AlreadyDownloaded -> JSONObject().put("title", result.title).put("already_downloaded", true)
        is SubmitResult.Failed -> error(result.message)
        SubmitResult.InvalidUrl -> error("Enter a YouTube or SoundCloud link")
    }

    private suspend fun libraryResponse() = withContext(Dispatchers.IO) {
        val imported = sound.youtubeLibrary.snapshot.songs
        val local = tracks.findDownloaded().associateBy { it.id }
        val entries = local.values.map { libraryEntry(it).put("inYoutube", it.id in imported) } +
            imported.values.filterNot { it.key in local }.map { soundRow(it).put("inYoutube", true).put("size", 0) }
        JSONObject().put("root", "SoundTube").put("total", entries.size)
            .put("total_size", files.librarySize()).put("entries", JSONArray(entries))
    }

    private fun libraryEntry(row: TrackEntity): JSONObject {
        val file = row.localFilePath?.let(::File)
        val thumbnail = row.thumbnailPath?.let { path ->
            val uri = Uri.parse(path)
            when (uri.scheme) {
                null -> File(path)
                "file" -> uri.path?.let(::File)
                else -> null
            }
        }
        covers[row.id] = CoverSource(thumbnail, file, row.thumbnailPath?.takeIf { it.startsWith("https://") })
        return JSONObject().put("id", row.id).put("relative_path", row.id)
            .put("title", row.title).put("artist", row.artist).put("source_url", row.sourceUrl)
            .put("duration", row.durationMs / 1000.0).put("size", file?.length() ?: 0)
            .put("modified", Instant.ofEpochMilli(row.updatedAt).toString())
            .put("extension", file?.extension ?: "m4a")
    }

    private fun youtubePlaylist(key: String, list: com.example.localplayer.sound.YouTubeList): JSONObject {
        return JSONObject().put("id", "sys:yt:$key").put("name", list.name)
            .put("covers", JSONArray(list.tracks.mapNotNull { it.artwork }.distinct().take(4)))
            .put("system", true).put("track_count", list.tracks.size).put("missing", 0)
    }

    private suspend fun playlistRequest(
        method: String, id: String?, section: String?, uri: Uri, body: JSONObject,
    ): Any? = withContext(Dispatchers.IO) {
        if (id == null) {
            if (method == "POST") {
                val created = requireNotNull(library.createPlaylist(body.getString("name"), null))
                return@withContext playlistDetail(created.id)
            }
            val result = JSONArray().put(likedPlaylist(false))
            for ((key, list) in sound.youtubeLibrary.snapshot.lists) if (key != "LM") result.put(youtubePlaylist(key, list))
            for (playlist in playlists.findAll()) result.put(playlistDetail(playlist.id, false))
            return@withContext result
        }
        if (id.startsWith("sys:yt:")) {
            require(method == "GET" && section == null)
            val key = id.removePrefix("sys:yt:")
            val list = requireNotNull(sound.youtubeLibrary.snapshot.lists[key])
            val local = tracks.findDownloaded().associateBy { it.id }
            val entries = list.tracks.map { local[it.key]?.let(::libraryEntry) ?: soundRow(it) }
            return@withContext youtubePlaylist(key, list).put("entries", JSONArray(entries))
        }
        if (id == "sys:liked") {
            if (method == "POST" && section == "download") {
                val keys = body.getJSONArray("keys")
                val selected = (0 until keys.length()).mapTo(hashSetOf()) { keys.getString(it) }
                val items = sound.liked().filter { it.online && it.key in selected }.associate {
                    it.key to TrackMeta(it.mediaId.substringAfterLast(':'), it.title, it.artist, it.duration, it.url, it.artwork)
                }
                return@withContext JSONObject().put("queued", downloads.enqueueLiked(items))
            }
            require(method == "GET" && section == null) { "This playlist is managed by likes" }
            return@withContext likedPlaylist(uri.getQueryParameter("summary") != "true")
        }
        val playlist = requireNotNull(playlists.findById(id)) { "Playlist not found" }
        if (method != "GET") {
            require(!id.startsWith("sys:")) { "This playlist is managed automatically" }
            database.withTransaction {
                val now = System.currentTimeMillis()
                when {
                    section == "tracks" && method == "POST" -> {
                        val paths = body.getJSONArray("paths")
                        for (index in 0 until paths.length()) {
                            val path = paths.getString(index)
                            val remote = if (path.startsWith("online:")) requireNotNull(sound.lookup(path)) else null
                            val key = remote?.key ?: path
                            if (remote != null) sound.dao.save(listOf(remote))
                            val added = playlists.findCrossRef(id, key)?.isDeleted != false
                            check(library.addToPlaylist(id, key)) { "Track not found" }
                            if (added) {
                                sound.dao.log(Listen(key, now, 0, 2))
                            }
                        }
                    }
                    section == "tracks" && method == "DELETE" -> {
                        playlists.markCrossRefDeleted(id, uri.getQueryParameter("path").orEmpty())
                        playlists.touch(id, now)
                    }
                    method == "PATCH" -> {
                        val name = body.getString("name").trim()
                        require(name.isNotEmpty())
                        playlists.upsertPlaylist(playlist.copy(name = name, updatedAt = now))
                    }
                    method == "DELETE" -> {
                        playlists.markDeleted(id, now)
                        playlists.markCrossRefsDeleted(id)
                    }
                    else -> error("Unknown playlist operation")
                }
            }
        }
        if (section == null && method == "DELETE") null else playlistDetail(id)
    }

    private suspend fun likedPlaylist(includeTracks: Boolean): JSONObject {
        val liked = sound.liked()
        val name = if (language.mode.value == LanguageMode.RUSSIAN) "Понравившиеся" else "Liked songs"
        return JSONObject().put("id", "sys:liked").put("name", name).put("system", true)
            .put("track_count", liked.size).put("missing", 0).apply {
                if (includeTracks) put("entries", JSONArray(liked.map(::soundRow)))
            }
    }

    private suspend fun playlistDetail(id: String, includeTracks: Boolean = true): JSONObject {
        val playlist = requireNotNull(playlists.findById(id))
        // Playlist links use the same key before and after download. Never queue a file just to save a song.
        val local = playlists.findEntries(id).associate { it.track.id to it.track }
        val remote = sound.dao.playlistTracks(id).associateBy { it.key }
        val keys = playlists.findTrackIds(id).filter { it in local || it in remote }
        val covers = keys.asSequence().mapNotNull { key ->
            if (local[key]?.localFilePath != null) "/api/artwork?path=${Uri.encode(key)}&v=2"
            else remote[key]?.artwork
        }.take(4).toList()
        return JSONObject().put("id", id).put("name", playlist.name).put("track_count", keys.size)
            .put("system", id.startsWith("sys:")).put("track_keys", JSONArray(keys))
            .put("covers", JSONArray(covers)).apply {
                if (includeTracks) {
                    val entries = keys.mapNotNull { key ->
                        local[key]?.takeIf { it.localFilePath != null }?.let(::libraryEntry)
                            ?: remote[key]?.let(::soundRow)
                    }
                    put("entries", JSONArray(entries)).put("missing", keys.size - entries.size)
                }
            }
    }

    private suspend fun jobRequest(method: String, id: String?, section: String?): Any? {
        if (id == null) return JSONArray(tasks.first().take(50).map(::job))
        if (method == "DELETE") {
            downloads.cancel(id)
            return null
        }
        if (section == "retry") check(downloads.retry(id)) { "This download cannot be retried" }
        val task = requireNotNull(tasks.first().firstOrNull { it.trackId == id }) { "Download not found" }
        return job(task).put("tracks", JSONArray().put(JSONObject().put("position", 0)
            .put("title", task.title).put("artist", task.artist).put("status", status(task.state))
            .put("source_url", task.sourceUrl).put("error", (task.state as? DownloadState.Failed)?.message)))
    }

    private fun status(state: DownloadState) = when (state) {
        is DownloadState.Downloading -> "running"
        is DownloadState.FetchingMetadata -> "running"
        is DownloadState.Completed -> "done"
        is DownloadState.Failed -> "failed"
        is DownloadState.Cancelled -> "cancelled"
        DownloadState.Idle -> "pending"
    }

    private fun job(task: DownloadTask): JSONObject {
        val progress = (task.state as? DownloadState.Downloading)?.progress
        return JSONObject().put("id", task.trackId).put("url", task.sourceUrl)
            .put("platform", if ("soundcloud.com" in task.sourceUrl) "soundcloud" else "youtube")
            .put("kind", "track").put("title", task.title).put("audio_format", "m4a")
            .put("status", status(task.state)).put("total", 1)
            .put("completed", if (task.state is DownloadState.Completed) 1 else 0)
            .put("failed", if (task.state is DownloadState.Failed) 1 else 0)
            .put("progress", progress?.times(100)?.toInt())
            .put("error", (task.state as? DownloadState.Failed)?.message)
    }

    private suspend fun track(id: String): Track =
        requireNotNull(tracks.findById(id)) { "Track not found" }.toDomain()

    private fun lyricResponse(result: Lyrics) = JSONObject().put("found", result.found)
        .put("synced", result.synced).put("instrumental", result.instrumental)
        .put("source", result.source).put("plain", result.plain)
        .put("lines", JSONArray(result.lines.map { JSONObject().put("time", it.timeMs / 1000.0).put("text", it.text) }))

    private suspend fun similar(id: String, refresh: Boolean): JSONObject = withContext(Dispatchers.IO) {
        val original = requireNotNull(sound.lookup(id))
        val page = sound.similar(original, refresh)
        val local = tracks.findByIds(page.filterNot { it.online }.map { it.key }).associateBy { it.id }
        val items = page.mapNotNull { item ->
            val row = if (item.online) soundRow(item).put("url", item.url)
                else libraryEntry(local[item.key] ?: return@mapNotNull null)
            JSONObject().put("title", item.title).put("artist", item.artist)
                .put("in_library", !item.online).put("path", row.opt("relative_path")).put("track", row)
        }
        JSONObject().put("title", original.title).put("artist", original.artist)
            .put("items", JSONArray(items)).put("online_status", "complete")
    }

    private fun soundRow(item: SoundTrack): JSONObject {
        val row = JSONObject().put("id", item.mediaId).put("title", item.title)
            .put("artist", item.artist).put("duration", item.duration / 1000.0)
            .put("source_url", item.url).put("soundKey", item.key)
        if (!item.online) return row.put("relative_path", item.mediaId)
        val parts = item.mediaId.split(':', limit = 3)
        return row.put("source", parts[1]).put("source_id", parts[2]).put("thumbnail", item.artwork)
    }

    private suspend fun home() = withContext(Dispatchers.IO) {
        val mix = sound.mix()
        val ratings = sound.ratings()
        val votes = JSONObject()
        for (vote in ratings) votes.put(vote.key, vote.rating)
        for (track in sound.youtubeLibrary.snapshot.likes) votes.put(track.mediaId, votes.optInt(track.key))
        for (track in sound.dao.online()) if (votes.has(track.key)) {
            votes.put(track.mediaId, votes.getInt(track.key))
        }
        val sections = JSONObject()
        for ((key, list) in mix.sections) sections.put(key, JSONArray(list.map(::soundRow)))
        JSONObject().put("sections", sections).put("ratings", votes)
            .put("allowed", sound.allowed).put("preferences", preferences())
    }

    private suspend fun hidden() = withContext(Dispatchers.IO) {
        val known = sound.dao.online().associateBy { it.key }
        JSONArray(sound.dao.ratings().filter { it.rating == -1 }.map { vote ->
            val track = sound.local(vote.key)?.soundTrack() ?: known[vote.key]
            track?.let(::soundRow) ?: JSONObject().put("id", vote.key).put("title", vote.key)
        })
    }

    private suspend fun playerRequest(operation: String?, body: JSONObject): Any? {
        when (operation) {
            "radio" -> {
                val request = ++playRequest
                val selection = body.optString("id")
                val first = withContext(Dispatchers.IO) {
                    val seed = if (selection.isNotBlank()) sound.lookup(selection)
                        else sound.mix().next(1, sound.mode, emptyList(), null).firstOrNull()
                    if (seed == null) return@withContext null
                    val playable = if (seed.online) sound.local(seed.key)?.soundTrack() ?: seed else seed
                    sound.media(playable, online)?.forRadio(
                        UUID.randomUUID().toString(), playable.key,
                        similarSeed = selection.isNotBlank() && body.optBoolean("similar"),
                    )
                } ?: return false
                if (request != playRequest) return false
                player.playMediaItems(listOf(first))
                return true
            }
            "start" -> {
                val request = ++playRequest
                val id = body.optString("id")
                val source = body.optString("source")
                val queue = body.optJSONArray("queue")
                val entries = if (queue == null) listOf(body) else (0 until queue.length()).map(queue::getJSONObject)
                val ids = entries.filter { it.optString("source").isEmpty() }.map { it.getString("id") }
                val rows = ids.chunked(500).flatMap { tracks.findByIds(it) }.associateBy { it.id }
                val playable = entries.mapNotNull { entry ->
                    val entryId = entry.getString("id")
                    val entrySource = entry.optString("source")
                    if (entrySource.isNotEmpty()) {
                        val stored = sound.lookup("online:$entrySource:$entryId") ?: return@mapNotNull null
                        online.restore(stored)
                        online.mediaItem(entrySource, entryId)
                    }
                    else rows[entryId]?.takeIf { it.localFilePath != null }?.toDomain()?.let(player::mediaItem)
                }
                val currentId = if (source.isEmpty()) id else "online:$source:$id"
                val index = playable.indexOfFirst { it.mediaId == currentId }
                require(index >= 0) { "Audio file is unavailable" }
                if (request == playRequest) player.playMediaItems(playable, index)
            }
            "play" -> player.setPlaying(true)
            "pause" -> player.setPlaying(false)
            "stop" -> { playRequest++; player.stop() }
            "next" -> player.next()
            "previous" -> player.previous()
            "queue-item" -> {
                val index = body.getInt("index")
                require(player.state.value.queue.getOrNull(index)?.trackId == body.getString("id")) {
                    "Queue changed"
                }
                player.seekToIndex(index)
                player.setPlaying(true)
            }
            "seek" -> player.seekTo(body.getLong("position"))
            "volume" -> effects.setVolume(body.getDouble("value").toFloat())
            "crossfade" -> effects.configureTransition(body.getInt("seconds"))
            "shuffle" -> player.setShuffle(body.getBoolean("enabled"))
            "repeat" -> player.setRepeat(body.getString("mode"))
            "state" -> return playerSnapshot()
            else -> error("Unknown player operation")
        }
        return null
    }

    fun playerSnapshot(): JSONObject {
        val state = player.state.value
        return JSONObject().put("id", state.currentTrackId ?: JSONObject.NULL)
            .put("radio", state.radio).put("ended", state.ended).put("index", state.currentIndex)
            .put("playing", state.isPlaying).put("buffering", state.isBuffering)
            .put("title", state.title).put("artist", state.artist)
            .put("duration", state.durationMs).put("position", player.positionMs.value)
            .put("error", state.error)
            .put("queue", JSONArray(state.queue.map { item ->
                JSONObject().put("id", item.trackId).put("title", item.title)
                    .put("artist", item.artist).put("duration", item.durationMs / 1000.0)
                    .apply {
                        if (item.trackId.startsWith("online:")) {
                            put("thumbnail", item.artworkUri).put("source_url", item.sourceUrl)
                            put("soundKey", item.soundKey)
                        }
                    }
            }))
    }

    private suspend fun exportLibrary(): JSONObject = withContext(Dispatchers.IO) {
        val downloaded = tracks.findDownloaded().filter { it.sourceUrl.startsWith("https://") || it.sourceUrl.startsWith("http://") }
        val byId = downloaded.associateBy { it.id }
        val exportTracks = downloaded.map { row ->
            JSONObject().put("url", row.sourceUrl).put("title", row.title).put("artist", row.artist)
                .put("platform", row.sourcePlatform).put("duration", row.durationMs / 1000.0)
        }
        val exportPlaylists = playlists.findAll().filterNot { it.id.startsWith("sys:") }.map { playlist ->
            JSONObject().put("name", playlist.name).put("tracks", JSONArray(
                playlists.findTrackIds(playlist.id).mapNotNull { byId[it]?.sourceUrl },
            ))
        }
        JSONObject().put("version", 1).put("tracks", JSONArray(exportTracks))
            .put("playlists", JSONArray(exportPlaylists))
    }

    private suspend fun importLibrary(body: JSONObject): JSONObject = when (val outcome = importer.import(body.toString())) {
        is ImportOutcome.Failure -> error(outcome.reason)
        is ImportOutcome.Success -> JSONObject().put("tracks_added", outcome.result.tracksAdded)
            .put("tracks_skipped", outcome.result.tracksSkipped).put("playlists_created", outcome.result.playlistsAdded)
            .put("playlists_updated", 0).put("tracks_queued", downloads.enqueuePendingDownloads())
    }
}
