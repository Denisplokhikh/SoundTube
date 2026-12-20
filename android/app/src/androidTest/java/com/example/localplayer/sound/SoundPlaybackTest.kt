package com.example.localplayer.sound

import androidx.media3.exoplayer.ExoPlayer
import androidx.room.Room
import androidx.room.withTransaction
import com.example.localplayer.data.local.files.AudioFileManager
import com.example.localplayer.data.repository.LibraryRepository
import androidx.test.platform.app.InstrumentationRegistry
import com.example.localplayer.data.downloader.SoundcloudMetadata
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.data.local.db.AppDatabase
import com.example.localplayer.data.local.db.toEntity
import com.example.localplayer.domain.model.SourcePlatform
import com.example.localplayer.domain.model.Track
import com.example.localplayer.media.SoundPlayback
import com.example.localplayer.media.forRadio
import com.example.localplayer.media.localItem
import com.example.localplayer.media.startPlayback
import com.example.localplayer.web.AndroidOnlineMusic
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.coroutines.*
import org.junit.Assert.assertEquals
import org.junit.Test

/** A real Media3 timeline without an Activity, WebView, external files or provider requests. */
class SoundPlaybackTest {
    @Test fun onlinePlaylistSurvivesHistoryCleanupAndDownload() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        try {
            val lists = db.playlistDao()
            val library = LibraryRepository(db.trackDao(), lists, AudioFileManager(context))
            val id = requireNotNull(library.createPlaylist("Test", null)).id
            val song = SoundTrack("sc:a/b", "online:soundcloud:42", "Track", "Artist", 1000,
                "https://soundcloud.com/a/b", null)
            db.withTransaction {
                db.soundDao().save(listOf(song))
                check(library.addToPlaylist(id, song.key))
            }
            db.soundDao().prune()
            assertEquals(listOf(song), db.soundDao().playlistTracks(id))
            assertEquals(0, db.trackDao().findPendingDownloads().size)
            db.trackDao().upsert(song.domain().copy(id = song.key, localFilePath = "local.m4a").toEntity())
            check(library.addToPlaylist(id, song.key))
            assertEquals(listOf(song.key), lists.findTrackIds(id))
            assertEquals(song.key, lists.findEntries(id).single().track.id)
            lists.markCrossRefDeleted(id, song.key)
            db.soundDao().prune()
            assertEquals(null, db.soundDao().find(song.mediaId))
            assertEquals(1, db.trackDao().findDownloaded().size)
        } finally {
            db.close()
        }
    }

    @Test fun likesPreferLocalCopiesWithoutDownloadingOrDeletingFiles() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        val file = File.createTempFile("liked", ".m4a", context.cacheDir)
        try {
            val music = YouTubeMusic()
            val online = AndroidOnlineMusic(YoutubeDLClient(context), SoundcloudMetadata(context), music, context)
            val sound = SoundRepository(context, db, online, YouTubeLibrary(context, music))
            val url = "https://www.youtube.com/watch?v=wZ-kJBmc--s"
            val song = SoundTrack("yt:wZ-kJBmc--s", "online:youtube:wZ-kJBmc--s", "Song", "Artist", 1000, url, null)
            online.restore(song)
            sound.rate(song.mediaId, 1)
            sound.clear(false)
            assertEquals(song.mediaId, sound.liked().single().mediaId)
            assertEquals(0, db.trackDao().findPendingDownloads().size)

            val local = Track(song.key, song.title, song.artist, song.duration, url, SourcePlatform.YOUTUBE, file.path)
            db.trackDao().upsertAll(listOf(local.toEntity()))
            assertEquals(local.id, sound.liked().single().mediaId)
            sound.rate(local.id, 0)
            assertEquals(0, sound.liked().size)
            assertEquals(file.path, sound.local(local.id)?.localFilePath)
            sound.rate(local.id, 1)
            sound.rate(song.mediaId, -1)
            assertEquals(0, sound.liked().size)
        } finally {
            db.close()
            file.delete()
        }
    }

    private fun writeSilence(file: File) {
        // One second of mono PCM. Distinct metadata, same test waveform.
        file.writeBytes(ByteBuffer.allocate(16044).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(16036).put("WAVEfmt ".toByteArray())
            .putInt(16).putShort(1).putShort(1).putInt(8000).putInt(16000).putShort(2).putShort(16)
            .put("data".toByteArray()).putInt(16000).array())
    }

    @Test fun similarRadioKeepsPositionAndOrderThenContinues() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        val file = File.createTempFile("similar", ".wav", context.cacheDir)
        val scope = MainScope()
        val music = YouTubeMusic()
        val online = AndroidOnlineMusic(YoutubeDLClient(context), SoundcloudMetadata(context), music, context)
        val sound = SoundRepository(context, db, online, YouTubeLibrary(context, music))
        val player = withContext(Dispatchers.Main) { ExoPlayer.Builder(context).build() }
        try {
            writeSilence(file)
            val tracks = (1..35).map {
                val id = if (it % 2 == 0) "sc:artist/track$it" else "yt:test${it.toString().padStart(7, '0')}"
                Track(id, "Track $it", if (it <= 10) "Same artist" else "Artist $it",
                    1000, "", SourcePlatform.LOCAL, file.path)
            }
            db.trackDao().upsertAll(tracks.map { it.toEntity() })
            sound.dao.cache(tracks.map { Suggestion(it.id, it.id, Long.MAX_VALUE) })
            val seed = tracks.first()
            val expected = sound.similar(seed.soundTrack()).map { it.key }
            assertEquals(9, expected.distinct().size)
            // Simulate analysis finishing between opening the list and starting playback.
            for (t in listOf(seed, tracks.last())) {
                sound.dao.store(AudioVector(t.id, PREVIEW_REVISION, ByteBuffer.allocate(4).putFloat(1f).array()))
            }
            assertEquals(expected, sound.similar(seed.soundTrack()).map { it.key })
            withContext(Dispatchers.Main) {
                player.volume = 0f
                player.addListener(SoundPlayback(player, scope, sound, online))
                val item = localItem(seed)
                player.setMediaItem(item.forRadio("old", seed.id), 420L)
                player.prepare()
                startPlayback(player, listOf(item.forRadio("new", seed.id, similarSeed = true)), 0)
                player.pause()
                assertEquals(420L, player.currentPosition)
                fun queue() = (1 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId }
                withTimeout(5000) { while (player.mediaItemCount < 10) delay(20) }
                assertEquals(expected, queue())
                sound.dao.rate(Feedback(expected[2], -1, System.currentTimeMillis()))
                sound.changes.emit(Change.RERANK)
                withTimeout(5000) { while (player.mediaItemCount != 9) delay(20) }
                val remaining = expected - expected[2]
                assertEquals(remaining, queue())
                player.seekToDefaultPosition(3)
                withTimeout(5000) { while (player.mediaItemCount <= 9) delay(20) }
                assertEquals(remaining, queue().take(8))
                check(queue()[8] !in expected && queue()[8] != seed.id)
                // A newer manual selection wins even if the previous lookup is still in flight.
                startPlayback(player, listOf(item.forRadio("stale", seed.id, similarSeed = true)), 0)
                player.setMediaItem(localItem(tracks.last()))
                player.pause()
                delay(250)
                assertEquals(1, player.mediaItemCount)
                assertEquals(tracks.last().id, player.currentMediaItem?.mediaId)
            }
        } finally {
            scope.cancel()
            withContext(Dispatchers.Main) { player.release() }
            db.close()
            file.delete()
        }
    }

    @Test fun continuesBeyondTheFirstBatch() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        val file = File.createTempFile("silence", ".wav", context.cacheDir)
        val scope = MainScope()
        val music = YouTubeMusic()
        val online = AndroidOnlineMusic(YoutubeDLClient(context), SoundcloudMetadata(context), music, context)
        val sound = SoundRepository(context, db, online, YouTubeLibrary(context, music))
        val player = withContext(Dispatchers.Main) { ExoPlayer.Builder(context).build() }
        try {
            writeSilence(file)
            // Offline mixes use downloaded YouTube tracks, not arbitrary local files.
            val tracks = (1..64).map {
                val video = "test${it.toString().padStart(7, '0')}"
                Track("yt:$video", "Track $it", "Artist $it", 1000,
                    "https://www.youtube.com/watch?v=$video", SourcePlatform.YOUTUBE, file.path)
            }
            db.trackDao().upsertAll(tracks.map { it.toEntity() })
            sound.dao.cache(tracks.map { Suggestion(it.id, it.id, Long.MAX_VALUE) })
            withContext(Dispatchers.Main) {
                player.volume = 0f
                player.addListener(SoundPlayback(player, scope, sound, online))
                player.setMediaItem(localItem(tracks.first()).forRadio("test", tracks.first().id))
                player.prepare()
                player.play()
            }
            withTimeout(120_000) {
                while (sound.dao.history().size < 30) delay(500)
            }
            assertEquals(30, sound.dao.history().take(30).map { it.key }.distinct().size)
        } finally {
            withContext(Dispatchers.Main) {
                scope.cancel()
                player.release()
            }
            db.close()
            file.delete()
        }
    }
}
