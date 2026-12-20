package com.example.localplayer.media

import android.os.Bundle
import android.os.SystemClock
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import com.example.localplayer.sound.*
import com.example.localplayer.web.AndroidOnlineMusic
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.random.Random

internal val MediaItem.radioSession get() = mediaMetadata.extras?.getString("soundSession")

internal val MediaItem.similarSeed get() = mediaMetadata.extras?.getBoolean("similarSeed") == true

internal fun MediaItem.forRadio(session: String, key: String, similarSeed: Boolean = false): MediaItem {
    val info = Bundle().apply {
        putString("soundSession", session)
        putString("soundKey", key)
        if (similarSeed) putBoolean("similarSeed", true)
    }
    return buildUpon().setMediaMetadata(mediaMetadata.buildUpon().setExtras(info).build()).build()
}

internal suspend fun SoundRepository.media(track: SoundTrack, online: AndroidOnlineMusic): MediaItem? {
    if (!track.online) return local(track.mediaId)?.let(::localItem)
    if (!allowed) return null
    online.restore(track)
    val parts = track.mediaId.split(':', limit = 3)
    return online.mediaItem(parts[1], parts[2])
}

/** Only the ordinary mix may be reranked. Use the playable opening as history for its continuation. */
internal suspend fun <T : Any> radioTail(
    opening: List<SoundTrack>,
    before: List<String>,
    excluded: Set<String>,
    localOnly: Boolean,
    mode: MixMode,
    media: suspend (SoundTrack) -> T?,
    mix: suspend () -> Mix,
): List<T> {
    val previous = before.toMutableList()
    val items = mutableListOf<T>()
    for (track in opening) {
        if (track.key in previous || track.key in excluded || (localOnly && track.online)) continue
        items.add(media(track) ?: continue)
        previous.add(track.key)
    }
    if (items.size <= 5) {
        mix().next(20, mode, previous, previous.lastOrNull(), excluded, previous.size)
            .mapNotNullTo(items) { media(it) }
    }
    return items
}

/** Lives in the service, including while the WebView is destroyed. */
internal class SoundPlayback(
    private val player: Player,
    private val scope: CoroutineScope,
    private val sound: SoundRepository,
    private val online: AndroidOnlineMusic,
) : Player.Listener {
    private var session: String? = null
    private var seed: SoundTrack? = null
    private var similarLoad: Job? = null
    private var opening = emptyList<SoundTrack>()
    private var fill: Job? = null
    private var discover: Job? = null
    private var prefetch: Job? = null
    private val failed = mutableSetOf<String>()
    private var failures = 0
    private var localOnly = false
    private var current: MediaItem? = null
    private var started: Long? = null
    private var elapsed = 0L
    private var duration = 0L
    private var manual = false
    private var error = false
    private var recovering = false
    private var pendingSkip = false
    private val writes = Mutex()
    private var playId = 0L
    private var checkpoint: Job? = null

    init {
        scope.launch {
            sound.changes.collect { change ->
                if (session == null) return@collect
                if (change == Change.NETWORK || change == Change.RERANK) {
                    val item = current ?: return@collect
                    if (change == Change.NETWORK) {
                        discover?.cancel()
                        if (sound.allowed && similarLoad == null) {
                            failed.clear()
                            localOnly = false
                            fetch(item)
                        }
                    }
                    val key = item.key
                    val hidden = sound.dao.ratings().any { it.key == key && it.rating == -1 }
                    if (item != current || session == null) return@collect
                    rebuild(skip = hidden || (!sound.allowed && item.isOnline))
                }
            }
        }
    }

    private val MediaItem.key get() = mediaMetadata.extras?.getString("soundKey") ?: mediaId
    private val MediaItem.isOnline get() = mediaId.startsWith("online:")

    private fun tick() {
        val now = SystemClock.elapsedRealtime()
        started?.let { elapsed += now - it }
        started = if (player.isPlaying) now else null
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        tick()
        checkpoint?.cancel()
        if (isPlaying) {
            failures = 0
            // Checkpoint long sessions without generating extra listens when a song resumes.
            checkpoint = scope.launch {
                while (isActive && player.isPlaying) {
                    delay(30_000)
                    tick()
                    save(false)
                }
            }
        } else if (player.playbackState == Player.STATE_READY) save(false)
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState == Player.STATE_READY && player.duration > 0) duration = player.duration
        if (playbackState == Player.STATE_ENDED) {
            finish(false)
            if (session != null && similarLoad == null && discover?.isActive != true && fill?.isActive != true) {
                scope.launch { sound.changes.emit(Change.EMPTY) }
            }
        }
        if (playbackState == Player.STATE_IDLE && player.playerError == null) {
            finish(false)
            cancelRadio()
        }
    }

    private fun finish(skipped: Boolean) {
        tick()
        save(skipped)
        current = null
    }

    private fun save(skipped: Boolean) {
        val item = current ?: return
        val ms = elapsed
        if (error || ms < 250) return
        val total = duration
        val id = playId
        val explicit = manual
        scope.launch {
            writes.withLock {
                val track = sound.lookup(item.mediaId) ?: return@launch
                val again = explicit && sound.dao.heardBefore(track.key, id)
                sound.record(track, Listen(track.key, System.currentTimeMillis(), ms,
                    listenWeight(ms, total, skipped, again), id))
            }
        }
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        val changedManually = reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED &&
            mediaItem != null && current?.mediaId != mediaItem.mediaId
        finish(!recovering && (reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK || changedManually))
        recovering = false
        pendingSkip = false
        current = mediaItem
        // Playlist events use SQLite's positive autoincrement IDs.
        playId = Random.nextLong(Long.MIN_VALUE, 0L)
        elapsed = 0
        error = false
        started = if (player.isPlaying) SystemClock.elapsedRealtime() else null
        duration = mediaItem?.mediaMetadata?.durationMs ?: 0
        manual = reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED && mediaItem?.radioSession == null
        val nextSession = mediaItem?.radioSession
        val changed = session != nextSession
        if (changed) cancelRadio()
        if (nextSession == null) return
        session = nextSession
        if (changed && mediaItem.similarSeed) {
            startSimilar(mediaItem, nextSession)
            return
        }
        if (opening.isNotEmpty() && mediaItem.key != seed?.key && opening.none { it.key == mediaItem.key }) {
            opening = emptyList()
        }
        if (changed) fetch(mediaItem) else prefetch(mediaItem)
        if (player.currentMediaItemIndex > 50) player.removeMediaItems(0, player.currentMediaItemIndex - 50)
        if (player.mediaItemCount - player.currentMediaItemIndex <= 6) {
            rebuild()
            if (!changed && discover?.isActive != true) fetch(mediaItem)
        }
    }

    private fun cancelRadio() {
        session = null
        seed = null
        similarLoad?.cancel()
        similarLoad = null
        opening = emptyList()
        discover?.cancel()
        prefetch?.cancel()
        fill?.cancel()
        failed.clear()
        localOnly = false
        failures = 0
    }

    private fun startSimilar(item: MediaItem, token: String) {
        similarLoad = scope.launch(start = CoroutineStart.LAZY) {
            val selected = sound.lookup(item.mediaId)
            val page = if (selected == null) emptyList() else try {
                sound.similar(selected)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                com.example.localplayer.core.AppLog.w("Similar tracks unavailable: ${error.javaClass.simpleName}")
                emptyList()
            }
            ensureActive()
            if (session != token || player.currentMediaItem?.radioSession != token) return@launch
            similarLoad = null
            seed = selected
            opening = page
            rebuild()
            if (page.isEmpty()) fetch(item)
        }
        similarLoad?.start()
    }

    private fun fetch(item: MediaItem) {
        prefetch?.cancel()
        discover = scope.launch {
            val selected = sound.lookup(item.mediaId) ?: return@launch
            if (seed == null) seed = selected
            if (sound.allowed && !localOnly) {
                sound.discover(selected, radio = true)
                if (current == item || player.mediaItemCount - player.currentMediaItemIndex <= 6) rebuild()
            }
        }
    }

    /** Cache neighbours of the playing track so the next refill knows what it is connected to. */
    private fun prefetch(item: MediaItem) {
        if (!sound.allowed || localOnly || item.key in failed) return
        prefetch?.cancel()
        prefetch = scope.launch {
            val selected = sound.lookup(item.mediaId) ?: return@launch
            if (selected.key != item.key) return@launch
            sound.discover(selected)
        }
    }

    override fun onPlayerError(error: PlaybackException) {
        this.error = true
        val item = current ?: return
        if (session == null) return
        failed.add(item.key)
        if (item.isOnline && ++failures >= 3) localOnly = true
        rebuild(skip = true)
    }

    /** Replace only the tail. A late provider result must never take over a user-selected queue. */
    private fun rebuild(skip: Boolean = false) {
        val token = session ?: return
        pendingSkip = pendingSkip || skip
        if (similarLoad != null) return
        fill?.cancel()
        fill = scope.launch {
            val index = player.currentMediaItemIndex
            val before = (0..index).map { player.getMediaItemAt(it).key }
            val excluded = failed.toSet()
            val local = localOnly
            val ordered = opening
            val items = withContext(Dispatchers.IO) {
                // Reranking, likes and provider responses must not shuffle the opening page.
                val hidden = if (ordered.isEmpty()) emptySet() else
                    sound.dao.ratings().filter { it.rating == -1 }.mapTo(hashSetOf()) { it.key }
                radioTail(ordered, before, excluded + hidden, local, sound.mode,
                    media = { sound.media(it, online)?.forRadio(token, it.key) },
                    mix = { sound.mix(local) },
                )
            }
            ensureActive()
            if (player.currentMediaItem?.radioSession != token || index != player.currentMediaItemIndex) return@launch
            val advance = pendingSkip || player.playerError != null || player.playbackState == Player.STATE_ENDED
            player.replaceMediaItems(index + 1, player.mediaItemCount, items)
            if (advance) {
                if (items.isEmpty()) {
                    player.pause()
                    sound.changes.emit(Change.EMPTY)
                } else {
                    recovering = true
                    player.seekToDefaultPosition(index + 1)
                    if (player.playbackState == Player.STATE_IDLE) player.prepare()
                }
            }
        }
    }
}
