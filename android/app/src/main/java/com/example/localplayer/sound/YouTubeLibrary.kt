package com.example.localplayer.sound

import android.content.Context
import android.util.AtomicFile
import com.example.localplayer.YouTubeLoginActivity
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.domain.util.TrackIds
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton

@Serializable
internal data class YouTubeList(val name: String, val tracks: List<SoundTrack>)

@Serializable
internal data class YouTubeSnapshot(
    val lists: Map<String, YouTubeList> = emptyMap(),
    val pending: Map<String, Boolean> = emptyMap(),
) {
    val songs by lazy { lists.values.asSequence().flatMap { it.tracks }.associateBy { it.key } }
    val likes get() = lists["LM"]?.tracks.orEmpty()

    fun ratings(local: List<Feedback>): List<Feedback> {
        val keys = local.mapTo(mutableSetOf()) { it.key }
        return local + likes.filterNot { it.key in keys }.map { Feedback(it.key, 1, 0L) }
    }

    fun editLike(track: SoundTrack, liked: Boolean): YouTubeSnapshot {
        val others = likes.filterNot { it.key == track.key }
        val updated = if (liked) listOf(track) + others else others
        return YouTubeSnapshot(lists + ("LM" to YouTubeList("", updated)), pending + (track.key to liked))
    }

    /** Keep edits made offline or while a remote page was loading. */
    fun merge(remote: Map<String, YouTubeList>): YouTubeSnapshot {
        if (pending.isEmpty()) return YouTubeSnapshot(remote)
        val added = likes.filter { pending[it.key] == true }
        val rest = remote["LM"]?.tracks.orEmpty().filterNot { it.key in pending }
        return YouTubeSnapshot(remote + ("LM" to YouTubeList("", added + rest)), pending)
    }
}

/** Account metadata is separate from downloads, local ratings and listening history. */
@Singleton
internal class YouTubeLibrary @Inject constructor(
    @ApplicationContext private val context: Context,
    private val music: YouTubeMusic,
) {
    private val prefs = context.getSharedPreferences(YouTubeLoginActivity.PREFS, Context.MODE_PRIVATE)
    private val file = AtomicFile(File(context.noBackupFilesDir, "youtube-library.json"))
    private val lock = Mutex()
    private val network = Mutex()
    val updates = MutableSharedFlow<Boolean>(extraBufferCapacity = 1)
    val connected get() = music.signedIn
    @Volatile var snapshot = YouTubeSnapshot()
        private set

    suspend fun clear() = withContext(Dispatchers.IO) {
        lock.withLock {
            snapshot = YouTubeSnapshot()
            file.delete()
        }
    }

    private fun restore() {
        if (snapshot.lists.isEmpty() && prefs.contains("library")) {
            snapshot = runCatching { Json.decodeFromString<YouTubeSnapshot>(file.readFully().decodeToString()) }
                .getOrDefault(YouTubeSnapshot())
        }
    }

    private fun save(next: YouTubeSnapshot) {
        val bytes = Json.encodeToString(next).encodeToByteArray()
        val output = file.startWrite()
        try {
            output.write(bytes)
            file.finishWrite(output)
        } catch (failure: Exception) {
            file.failWrite(output)
            throw failure
        }
        snapshot = next
        prefs.edit().putBoolean("library", true).apply()
    }

    suspend fun editLike(track: SoundTrack, liked: Boolean) = withContext(Dispatchers.IO) {
        val generation = music.sessionGeneration
        lock.withLock {
            check(connected && music.sessionGeneration == generation)
            restore()
            val video = track.key.removePrefix(TrackIds.YOUTUBE_PREFIX)
            require(video.matches(Regex("[\\w-]{11}")))
            val online = track.copy(mediaId = "online:youtube:$video",
                url = "https://www.youtube.com/watch?v=$video", artwork = track.artwork?.takeIf { it.startsWith("https://") })
            save(snapshot.editLike(online, liked))
            YouTubeSyncWorker.sendLikes(context)
        }
    }

    suspend fun flushLikes() = withContext(Dispatchers.IO) {
        network.withLock {
            val generation = music.sessionGeneration
            val edits = lock.withLock {
                if (!connected) return@withContext
                restore()
                snapshot.pending
            }
            for ((key, liked) in edits) {
                if (snapshot.pending[key] != liked) continue
                music.setLiked(key.removePrefix(TrackIds.YOUTUBE_PREFIX), liked, generation)
                lock.withLock {
                    if (generation != music.sessionGeneration) return@withContext
                    if (snapshot.pending[key] == liked) save(snapshot.copy(pending = snapshot.pending - key))
                }
            }
        }
    }

    suspend fun sync(force: Boolean, progress: suspend (count: Int, reload: Boolean) -> Unit): Boolean =
        network.withLock { refresh(force, progress) }

    private suspend fun refresh(force: Boolean, progress: suspend (Int, Boolean) -> Unit): Boolean = withContext(Dispatchers.IO) {
        val generation = music.sessionGeneration
        fun connected() = music.signedIn && generation == music.sessionGeneration
        lock.withLock {
            if (!connected()) return@withContext false
            restore()
        }
        val previous = snapshot
        val age = System.currentTimeMillis() - prefs.getLong("lastSync", 0L)
        if (!force && previous.lists.isNotEmpty() && age in 0L until 1_800_000L) {
            MusicnnWorker.scheduleLikes(context)
            return@withContext true
        }
        if (previous.lists.isNotEmpty()) progress(previous.songs.size, true)
        val lists = linkedMapOf<String, YouTubeList>()
        val unique = mutableSetOf<String>()
        var complete = true
        var nextPreview = 1
        suspend fun <T> attempt(block: suspend () -> T): T? {
            // Keep the published preview while retrying only the failed request.
            for (pause in listOf(0L, 800L, 2400L)) {
                delay(pause)
                currentCoroutineContext().ensureActive()
                if (!connected()) return null
                try {
                    return block()
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (_: Exception) {
                    continue
                }
            }
            complete = false
            return null
        }
        suspend fun load(id: String, name: String) {
            val tracks = linkedMapOf<String, SoundTrack>()
            val loaded = attempt {
                music.savedSongs(id) { page ->
                    currentCoroutineContext().ensureActive()
                    check(connected())
                    for (meta in page) {
                        val video = meta.sourceId ?: continue
                        val key = TrackIds.youtube(video)
                        tracks[key] = SoundTrack(key, "online:youtube:$video", meta.displayTitle,
                            meta.displayArtist, meta.durationMs, meta.webpageUrl ?: continue, meta.thumbnail)
                        unique.add(key)
                    }
                    // Publish the first page immediately, then grow the preview in batches.
                    val publish = previous.songs.isEmpty() && unique.size >= nextPreview
                    if (publish) {
                        lock.withLock {
                            check(connected())
                            snapshot = snapshot.merge(lists + (id to YouTubeList(name, tracks.values.toList())))
                        }
                        nextPreview = unique.size + maxOf(200, unique.size)
                    }
                    progress(unique.size, publish)
                }
                YouTubeList(name, tracks.values.toList())
            }
            val result = loaded ?: previous.lists[id] ?: if (tracks.isNotEmpty()) YouTubeList(name, tracks.values.toList()) else null
            if (result != null) lists[id] = result
        }
        load("LM", "")
        val saved = attempt { music.savedPlaylists() }
        if (saved == null) lists.putAll(previous.lists.minus("LM"))
        else for ((id, name) in saved) load(id, name)
        lock.withLock {
            if (!connected()) return@withContext false
            save(snapshot.merge(lists))
            prefs.edit().putLong("lastSync", if (complete) System.currentTimeMillis() else 0L).apply()
        }
        MusicnnWorker.scheduleLikes(context)
        complete
    }
}
