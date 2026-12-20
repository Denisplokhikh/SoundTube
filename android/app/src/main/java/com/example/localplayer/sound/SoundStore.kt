package com.example.localplayer.sound

import androidx.room.*
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

/** Metadata only. Never insert online suggestions into the download queue. */
@Entity(tableName = "sound_tracks")
@kotlinx.serialization.Serializable
data class SoundTrack(
    @PrimaryKey val key: String,
    val mediaId: String,
    val title: String,
    val artist: String,
    val duration: Long,
    val url: String,
    val artwork: String?,
) {
    @get:Ignore val online get() = mediaId.startsWith("online:")
}

@Entity(tableName = "sound_events", indices = [Index("time")])
data class Listen(
    val key: String,
    val time: Long,
    val playedMs: Long,
    val weight: Int,
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
)

@Entity(tableName = "sound_feedback")
data class Feedback(@PrimaryKey val key: String, val rating: Int, val time: Long)

@Entity(tableName = "sound_cache", primaryKeys = ["seed", "candidate"])
data class Suggestion(val seed: String, val candidate: String, val expires: Long)

internal const val AUDIO_REVISION = "mfcc1:"
internal const val PREVIEW_REVISION = AUDIO_REVISION + "preview"

// Reuse the existing cache table so upgrading does not touch library or feedback data.
@Entity(tableName = "musicnn")
class AudioVector(@PrimaryKey val id: String, val revision: String, val data: ByteArray)

@Dao
interface SoundDao {
    @Query("DELETE FROM musicnn WHERE substr(revision, 1, length('$AUDIO_REVISION')) != '$AUDIO_REVISION'")
    suspend fun clearLegacyVectors()

    @Upsert suspend fun store(vector: AudioVector)
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun storePreview(vector: AudioVector)

    @Query("DELETE FROM musicnn WHERE revision = '$PREVIEW_REVISION' AND id IN (:ids)")
    suspend fun deletePreviews(ids: List<String>)

    @Transaction
    suspend fun prunePreviews(keep: Set<String>) {
        previews().filterNot { it in keep }.chunked(500).forEach { deletePreviews(it) }
    }

    @Query("SELECT id FROM musicnn WHERE revision = '$PREVIEW_REVISION'")
    suspend fun previews(): List<String>

    @Query("""SELECT t.* FROM tracks t LEFT JOIN musicnn m ON t.id = m.id
        WHERE t.isDeleted = 0 AND t.localFilePath IS NOT NULL
        AND (m.id IS NULL OR m.revision != '$AUDIO_REVISION' || COALESCE(t.fileHash, CAST(t.updatedAt AS TEXT)))
        ORDER BY t.updatedAt DESC""")
    suspend fun pendingAnalysis(): List<com.example.localplayer.data.local.db.entity.TrackEntity>

    @Query("""SELECT m.* FROM musicnn m JOIN tracks t ON t.id = m.id
        WHERE t.isDeleted = 0 AND t.localFilePath IS NOT NULL
        AND m.revision = '$AUDIO_REVISION' || COALESCE(t.fileHash, CAST(t.updatedAt AS TEXT))
        UNION ALL SELECT * FROM musicnn WHERE revision = '$PREVIEW_REVISION'""")
    suspend fun vectors(): List<AudioVector>

    @Query("DELETE FROM musicnn WHERE revision != '$PREVIEW_REVISION' AND id NOT IN (SELECT id FROM tracks WHERE isDeleted = 0 AND localFilePath IS NOT NULL)")
    suspend fun pruneVectors()

    @Upsert suspend fun save(items: List<SoundTrack>)
    @Upsert suspend fun log(event: Listen)
    @Upsert suspend fun rate(item: Feedback)
    @Upsert suspend fun cache(items: List<Suggestion>)

    @Query("SELECT * FROM sound_events ORDER BY time DESC, id DESC LIMIT 10000")
    suspend fun history(): List<Listen>
    @Query("SELECT EXISTS(SELECT 1 FROM sound_events WHERE `key` = :key AND playedMs > 0 AND id != :id)")
    suspend fun heardBefore(key: String, id: Long): Boolean
    @Query("SELECT * FROM sound_feedback WHERE rating != 0 ORDER BY time DESC")
    suspend fun ratings(): List<Feedback>
    @Query("SELECT * FROM sound_cache WHERE expires > :now")
    suspend fun cached(now: Long): List<Suggestion>
    @Query("SELECT * FROM sound_tracks WHERE mediaId = :id LIMIT 1")
    suspend fun find(id: String): SoundTrack?
    @Query("SELECT * FROM sound_tracks WHERE mediaId LIKE 'online:%'")
    suspend fun online(): List<SoundTrack>
    @Query("""SELECT s.* FROM sound_tracks s JOIN playlist_tracks pt ON pt.trackId = s.`key`
        WHERE pt.playlistId = :playlistId AND pt.isDeleted = 0 AND s.mediaId LIKE 'online:%'""")
    suspend fun playlistTracks(playlistId: String): List<SoundTrack>
    @Query("DELETE FROM sound_events")
    suspend fun clearHistory()
    @Query("DELETE FROM sound_feedback")
    suspend fun clearFeedback()
    @Query("DELETE FROM sound_cache WHERE expires <= :now")
    suspend fun expire(now: Long)
    @Query("""DELETE FROM sound_tracks WHERE `key` NOT IN (SELECT `key` FROM sound_events)
        AND `key` NOT IN (SELECT `key` FROM sound_feedback WHERE rating != 0)
        AND `key` NOT IN (SELECT trackId FROM playlist_tracks WHERE isDeleted = 0)
        AND `key` NOT IN (SELECT candidate FROM sound_cache)""")
    suspend fun prune()
}

val SOUND_MIGRATION = object : Migration(1, 2) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("""CREATE TABLE sound_tracks (`key` TEXT NOT NULL PRIMARY KEY, mediaId TEXT NOT NULL,
            title TEXT NOT NULL, artist TEXT NOT NULL, duration INTEGER NOT NULL, url TEXT NOT NULL, artwork TEXT)""")
        db.execSQL("""CREATE TABLE sound_events (`key` TEXT NOT NULL, time INTEGER NOT NULL, playedMs INTEGER NOT NULL,
            weight INTEGER NOT NULL, id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL)""")
        db.execSQL("CREATE INDEX index_sound_events_time ON sound_events(time)")
        db.execSQL("CREATE TABLE sound_feedback (`key` TEXT NOT NULL PRIMARY KEY, rating INTEGER NOT NULL, time INTEGER NOT NULL)")
        db.execSQL("""CREATE TABLE sound_cache (seed TEXT NOT NULL, candidate TEXT NOT NULL,
            expires INTEGER NOT NULL, PRIMARY KEY(seed, candidate))""")
    }
}
