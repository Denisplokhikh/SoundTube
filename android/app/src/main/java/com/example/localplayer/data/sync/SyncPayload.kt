package com.example.localplayer.data.sync

import com.example.localplayer.domain.util.TrackIds
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerialName
import kotlin.math.roundToLong

/**
 * Снимок библиотеки, который отдаёт десктоп (`GET /api/sync/export`).
 *
 * В v1 плейлисты ссылаются на URL, в v2 (LAN) — на относительные пути.
 */
@Serializable
data class SyncPayload(
    val version: Int = 0,
    val tracks: List<SyncTrack> = emptyList(),
    val playlists: List<SyncPlaylist> = emptyList(),
) {
    val usesFileReferences: Boolean
        get() = version == 2

    fun lanTrackIds(serverUrl: String): Map<String, String> {
        val sourceIds = HashSet<String>()
        return buildMap {
            for (track in tracks) {
                val path = track.path?.takeIf { it.isNotBlank() } ?: continue
                val sourceId = track.sourceId
                if (!usesFileReferences) {
                    if (sourceId != null) put(path, sourceId)
                } else {
                    // Сохраняем прежний ID для первой копии, чтобы не перекачивать её.
                    val id = sourceId?.takeIf { sourceIds.add(it) }
                        ?: "lan:${TrackIds.sha256Hex("$serverUrl\n$path")}"
                    put(path, id)
                }
            }
        }
    }
}

@Serializable
data class SyncTrack(
    val url: String,
    val title: String = "",
    val artist: String = "",
    val platform: String? = null,
    /**
     * Относительный путь к аудиофайлу на ПК для `/api/stream?path=`.
     */
    @SerialName("relative_path") val path: String? = null,
    val size: Long? = null,
    /**
     * Длительность в секундах из тегов файла на ПК. В старых экспортах её нет,
     * поэтому для уже приехавших треков телефон досчитывает её из самого файла
     * ([com.example.localplayer.data.local.files.DurationBackfill]).
     */
    val duration: Double? = null,
) {
    val sourceId: String?
        get() = url.takeIf(TrackIds::looksLikeUrl)?.let(TrackIds::forUrl)

    /** Длительность для базы в миллисекундах; 0 — неизвестна. */
    val durationMs: Long
        get() = duration?.takeIf { it > 0.0 }?.let { (it * 1000.0).roundToLong() } ?: 0L
}

@Serializable
data class SyncPlaylist(
    val name: String,
    val tracks: List<String> = emptyList(),
)
