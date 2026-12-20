package com.example.localplayer.sound

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.room.withTransaction
import com.example.localplayer.data.local.db.AppDatabase
import com.example.localplayer.data.local.db.toDomain
import com.example.localplayer.domain.model.SourcePlatform
import com.example.localplayer.domain.model.Track
import com.example.localplayer.domain.util.TrackIds
import com.example.localplayer.web.AndroidOnlineMusic
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton

internal fun Track.soundTrack(): SoundTrack {
    val key = when {
        !id.startsWith("online:") -> id
        sourcePlatform == SourcePlatform.YOUTUBE -> TrackIds.youtube(id.substringAfter("online:youtube:"))
        else -> TrackIds.forUrl(sourceUrl)
    }
    return SoundTrack(key, id, title, artist, durationMs, sourceUrl, thumbnailPath)
}

internal fun SoundTrack.domain() = Track(
    mediaId, title, artist, duration, url,
    SourcePlatform.fromKey(mediaId.substringAfter("online:", "").substringBefore(':')),
    thumbnailPath = artwork,
)

internal val SoundTrack.isYoutube: Boolean get() = key.startsWith(TrackIds.YOUTUBE_PREFIX)

internal enum class Change { FEED, RERANK, NETWORK, EMPTY }

@Singleton
internal class SoundRepository @Inject constructor(
    @ApplicationContext private val context: Context,
    private val db: AppDatabase,
    private val online: AndroidOnlineMusic,
    val youtubeLibrary: YouTubeLibrary,
) {
    val subscriptions = ArtistSubscriptions(context)
    val dao = db.soundDao()
    private val preferences = context.getSharedPreferences("soundtube.settings", Context.MODE_PRIVATE)
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val refreshLock = Mutex()
    private val retryAfter = mutableMapOf<String, Long>()
    val changes = MutableSharedFlow<Change>(extraBufferCapacity = 16)
    val mode get() = MixMode.valueOf(preferences.getString("mix", "BALANCED")!!)
    val wifiOnly get() = preferences.getBoolean("wifiOnly", false)
    val startPage get() = preferences.getString("startPage", "sound")!!
    val allowed: Boolean get() {
        val caps = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
            (!wifiOnly || caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))
    }

    @Volatile private var lastAllowed = allowed

    init {
        connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = update()
            override fun onLost(network: Network) = update()
            private fun update() {
                val current = allowed
                if (current != lastAllowed) {
                    lastAllowed = current
                    changes.tryEmit(Change.NETWORK)
                }
            }
        })
    }

    fun configure(newMode: String, wifi: Boolean, page: String) {
        require(page == "library" || page == "sound")
        val change = when {
            wifi != wifiOnly -> Change.NETWORK
            MixMode.valueOf(newMode) != mode -> Change.RERANK
            else -> Change.FEED
        }
        preferences.edit().putString("mix", MixMode.valueOf(newMode).name)
            .putBoolean("wifiOnly", wifi).putString("startPage", page).apply()
        lastAllowed = allowed
        changes.tryEmit(change)
    }

    suspend fun lookup(id: String): SoundTrack? {
        if (!id.startsWith("online:")) return db.trackDao().findById(id)?.toDomain()?.soundTrack()
        val parts = id.split(':', limit = 3)
        if (parts[1] == "youtube") youtubeLibrary.snapshot.songs[TrackIds.youtube(parts[2])]?.let {
            online.restore(it)
            return it
        }
        val live = runCatching { online.track(parts[1], parts[2]).soundTrack() }.getOrNull()
        return live ?: dao.find(id)?.also { online.restore(it) }
    }

    suspend fun rate(id: String, value: Int, heart: Boolean = value == 1) {
        require(value in -1..1)
        val item = lookup(id)
        require(item != null || value == 0)
        val linked = heart && value >= 0 && item?.isYoutube == true && youtubeLibrary.connected
        if (linked) youtubeLibrary.editLike(requireNotNull(item), value == 1)
        db.withTransaction {
            if (item?.online == true) dao.save(listOf(item))
            dao.rate(Feedback(item?.key ?: id, if (linked) 0 else value, System.currentTimeMillis()))
        }
        changes.emit(Change.RERANK)
        MusicnnWorker.scheduleLikes(context)
    }

    suspend fun record(item: SoundTrack, event: Listen) {
        db.withTransaction {
            if (item.online) dao.save(listOf(item))
            dao.log(event)
        }
        changes.emit(Change.FEED)
    }

    suspend fun clear(feedback: Boolean) {
        db.withTransaction {
            if (feedback) {
                dao.clearFeedback()
                dao.prunePreviews(emptySet())
            } else dao.clearHistory()
            dao.expire(Long.MAX_VALUE)
            dao.prune()
        }
        changes.emit(Change.RERANK)
        if (feedback) MusicnnWorker.scheduleLikes(context)
    }

    suspend fun local(id: String) = db.trackDao().findById(id)?.toDomain()
        ?.takeIf { it.localFilePath?.let { path -> File(path).isFile } == true }

    suspend fun ratings(snapshot: YouTubeSnapshot = youtubeLibrary.snapshot) = snapshot.ratings(dao.ratings())

    /** Prefer downloaded copies, then account tracks, then locally saved online likes. */
    suspend fun liked() = withContext(Dispatchers.IO) {
        val imported = youtubeLibrary.snapshot
        val keys = ratings(imported).filter { it.rating == 1 }.map { it.key }
        if (keys.isEmpty()) return@withContext emptyList<SoundTrack>()
        val downloaded = keys.chunked(500).flatMap { db.trackDao().findByIds(it) }
            .filter { !it.isDeleted && it.localFilePath?.let(::File)?.isFile == true }
            .associate { it.id to it.toDomain().soundTrack() }
        val saved = if (downloaded.size == keys.size) emptyMap() else dao.online().associateBy { it.key }
        keys.mapNotNull { downloaded[it] ?: imported.songs[it] ?: saved[it] }
    }

    suspend fun mix(localOnly: Boolean = false): Mix = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        val imported = youtubeLibrary.snapshot
        val ratings = ratings(imported)
        val events = dao.history()
        val links = dao.cached(now)
        val audio = dao.audioIndex()
        val items = mutableListOf<SoundTrack>()
        if (!localOnly && allowed) {
            items.addAll(imported.songs.values)
            val valid = links.mapTo(mutableSetOf()) { it.candidate }
            events.forEach { valid.add(it.key) }
            ratings.forEach { valid.add(it.key) }
            items.addAll(dao.online().filter { it.key in valid && (it.isYoutube || it.key.startsWith(TrackIds.SOUNDCLOUD_PREFIX)) })
        }
        // Local entries come last and replace matching online versions by canonical ID.
        db.trackDao().findDownloaded()
            .filter { it.localFilePath?.let(::File)?.isFile == true }
            .map { it.toDomain().soundTrack() }
            .filter { it.isYoutube || it.key.startsWith(TrackIds.SOUNDCLOUD_PREFIX) || it.key in audio }
            .mapTo(items) { it }
        val followed = subscriptions.all()
        val followedArtists = buildSet {
            for (artist in followed) {
                val name = artist.optString("name").trim()
                if (name.isNotEmpty()) add(name)
            }
        }
        Mix(
            items, events, ratings, links, now, audio = audio,
            followedSongs = subscriptions.followedSongs(),
            followedArtists = followedArtists,
            likedArtists = imported.likes.mapTo(mutableSetOf()) { it.artist },
        )
    }

    // Keep the exact order shown by "Show similar" even as background audio analysis finishes.
    private data class SimilarPage(val time: Long, val tracks: List<SoundTrack>)
    private val similarPages = android.util.LruCache<String, SimilarPage>(24)

    suspend fun similar(seed: SoundTrack, refresh: Boolean = false): List<SoundTrack> = withContext(Dispatchers.IO) {
        val network = allowed
        val cacheKey = "${online.sessionGeneration}:$network:${seed.key}"
        val now = android.os.SystemClock.elapsedRealtime()
        val cached = similarPages.get(cacheKey)?.takeIf { !refresh && now - it.time < 300_000 }
        val original = if (seed.online) seed.domain() else local(seed.key) ?: return@withContext emptyList()
        val candidates = cached?.tracks ?: run {
            val remote = if (network) withTimeoutOrNull(15_000) {
                online.similar(original, refresh).map { row ->
                    SoundTrack(row.getString("soundKey"), row.getString("id"), row.getString("title"),
                        row.optString("artist"), (row.optDouble("duration", 0.0) * 1000).toLong(),
                        row.getString("source_url"), row.optString("thumbnail").ifBlank { null })
                }
            }.orEmpty() else emptyList()
            val audio = dao.audioIndex()
            val downloaded = db.trackDao().findDownloaded().filter { it.id != seed.key }
            val nearest = downloaded.filter { seed.key in audio && it.id in audio }
                .sortedByDescending { audio.similarity(seed.key, it.id) }.take(10)
            val local = nearest + downloaded.filter { it.artist.equals(original.artist, true) }
            (local.map { it.toDomain().soundTrack() } + remote)
                .filterNot { it.key == seed.key }.distinctBy { it.key }
        }
        val hidden = dao.ratings().filter { it.rating == -1 }.mapTo(hashSetOf()) { it.key }
        val copies = candidates.map { it.key }.chunked(500).flatMap { db.trackDao().findByIds(it) }
            .filter { !it.isDeleted && it.localFilePath?.let(::File)?.isFile == true }.associateBy { it.id }
        val allowOnline = allowed
        val results = candidates.asSequence().filterNot { it.key in hidden }.mapNotNull { item ->
            copies[item.key]?.toDomain()?.soundTrack() ?: item.takeIf { it.online && allowOnline }
        }.take(20).toList()
        ensureActive()
        if (cached == null && results.isNotEmpty() && network == allowed) {
            similarPages.put(cacheKey, SimilarPage(now, results))
        }
        results.filter { it.online }.forEach(online::restore)
        results
    }

    /** One lookup at a time. Never hold the Room transaction during a provider request. */
    suspend fun discover(seed: SoundTrack, radio: Boolean = false) = withContext(Dispatchers.IO) {
        refreshLock.withLock {
            val now = System.currentTimeMillis()
            if (!allowed || (retryAfter[seed.key] ?: 0) > now || dao.cached(now).any { it.seed == seed.key }) {
                return@withLock
            }
            // A hidden or freshly skipped track must not seed new recommendations.
            val rating = dao.ratings().firstOrNull { it.key == seed.key }?.rating
            if (rating == -1) return@withLock
            if (rating != 1) {
                val latest = dao.history().firstOrNull { it.key == seed.key }
                if (latest != null && latest.weight < 0 && now - latest.time <= 30L * 86_400_000L) {
                    return@withLock
                }
            }
            val source = if (seed.online) seed.domain() else local(seed.mediaId) ?: return@withLock
            val tracks = try {
                online.recommendations(source).map { it.soundTrack() }
                    .filterNot { it.key == seed.key }.distinctBy { it.key }.take(20)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                emptyList()
            }
            ensureActive()
            if (tracks.isEmpty()) {
                retryAfter[seed.key] = now + 300_000
                return@withLock
            }
            if (!allowed) return@withLock
            db.withTransaction {
                dao.expire(now)
                dao.prune()
                dao.save(tracks)
                dao.cache(tracks.map { Suggestion(seed.key, it.key, now + 43_200_000L) })
            }
            changes.emit(Change.FEED)
        }
        if (radio && allowed && ratings().any { it.rating == 1 }) {
            MusicnnWorker.scheduleLikes(context, radio = seed.key)
        }
    }
}
