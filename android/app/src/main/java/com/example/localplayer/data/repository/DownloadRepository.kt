package com.example.localplayer.data.repository

import android.content.Context
import androidx.work.ExistingWorkPolicy
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.example.localplayer.R
import com.example.localplayer.core.AppLog
import com.example.localplayer.data.downloader.AudioDownloadWorker
import com.example.localplayer.data.downloader.EngineState
import com.example.localplayer.data.downloader.SoundcloudMetadata
import com.example.localplayer.data.downloader.TrackMeta
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.data.local.db.dao.TrackDao
import com.example.localplayer.data.local.db.entity.TrackEntity
import com.example.localplayer.data.local.files.AudioFileManager
import com.example.localplayer.domain.model.DownloadStage
import com.example.localplayer.domain.model.DownloadState
import com.example.localplayer.domain.model.DownloadTask
import com.example.localplayer.domain.model.SourcePlatform
import com.example.localplayer.domain.util.DownloadErrors
import com.example.localplayer.domain.util.TrackIds
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.net.URI
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

/** Результат постановки ссылки в очередь. */
sealed interface SubmitResult {
    data class Queued(val trackId: String, val title: String) : SubmitResult

    /** Плейлист/сет: в очередь встало [count] треков, остальные уже были на диске. */
    data class QueuedPlaylist(val count: Int, val total: Int) : SubmitResult

    data class AlreadyDownloaded(val trackId: String, val title: String) : SubmitResult

    data class Failed(val message: String) : SubmitResult

    data object InvalidUrl : SubmitResult
}

/**
 * Постановка загрузок в очередь и чтение их состояния.
 *
 * Метаданные тянем до постановки в WorkManager: так в базе сразу появляется трек
 * с детерминированным id, и повторная ссылка не создаёт дубль.
 * Плейлист раскладывается на отдельные треки, которые качаются по одному — в цепочке
 * WorkManager, иначе телефон захлёбывается параллельными yt-dlp и ffmpeg.
 */
@Singleton
class DownloadRepository @Inject constructor(
    @ApplicationContext private val context: Context,
    private val client: YoutubeDLClient,
    private val youtube: com.example.localplayer.data.downloader.YouTubeMusic,
    private val soundcloud: SoundcloudMetadata,
    private val trackDao: TrackDao,
    private val workManager: WorkManager,
    private val fileManager: AudioFileManager,
) {

    val engineState: StateFlow<EngineState> = client.state

    /** Два одновременных чтения ссылок = два yt-dlp и rate limit от площадки. */
    private val readMutex = Mutex()
    private val likedMutex = Mutex()

    /**
     * Фоновое уточнение названий SoundCloud. Отдельный скоуп на весь singleton:
     * постановка ссылки в очередь не должна ждать api-v2, а сама задача живёт
     * дольше одного вызова [submit].
     */
    private val metadataScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    suspend fun prepareEngine(): Result<Unit> = client.ensureInitialized()

    suspend fun updateEngine(): Result<Unit> = client.updateBinaries()

    suspend fun submit(rawUrl: String): SubmitResult {
        val url = rawUrl.trim()
        AppLog.i("Link: $url")
        if (!TrackIds.looksLikeUrl(url)) return SubmitResult.InvalidUrl

        val infos = try {
            readMutex.withLock { fetchTracks(url) }
        } catch (error: Exception) {
            AppLog.w("Couldn't read the link", error)
            return SubmitResult.Failed(DownloadErrors.humanize(context, error.message))
        }

        AppLog.i("Tracks found: ${infos.size}")

        return if (infos.size <= 1) {
            submitSingle(infos.first(), url)
        } else {
            submitPlaylist(infos, url)
        }
    }

    private suspend fun submitSingle(info: TrackMeta, url: String): SubmitResult {
        val canonicalUrl = info.webpageUrl
            ?.takeIf { it.isNotBlank() }
            ?.let { TrackIds.canonicalize(it) }
            ?: TrackIds.canonicalize(url)
        val platform = platformFor(canonicalUrl)
        val sourceId = info.sourceId

        // Для YouTube id видео приходит в метаданных — берём его, он каноничнее любого разбора ссылки.
        val trackId = when {
            platform == SourcePlatform.YOUTUBE && !sourceId.isNullOrBlank() -> TrackIds.youtube(sourceId)
            else -> TrackIds.forUrl(canonicalUrl)
        }

        val existing = trackDao.findAnyById(trackId)
        if (existing != null && fileManager.exists(existing.localFilePath)) {
            AppLog.i("Already downloaded: ${existing.title}")
            return SubmitResult.AlreadyDownloaded(trackId, existing.title)
        }

        val title = info.displayTitle
        trackDao.upsert(info.toEntity(trackId, canonicalUrl, platform, existing))

        val uniqueName = AudioDownloadWorker.uniqueName(trackId)
        val policy = withContext(Dispatchers.IO) {
            val current = runCatching {
                workManager.getWorkInfosForUniqueWork(uniqueName).get(5, TimeUnit.SECONDS)
            }.getOrDefault(emptyList())

            // Активную загрузку не трогаем; завершённую/упавшую — заменяем,
            // чтобы повторная ссылка сразу заработала.
            val active = current.any {
                it.state == WorkInfo.State.ENQUEUED ||
                    it.state == WorkInfo.State.RUNNING ||
                    it.state == WorkInfo.State.BLOCKED
            }
            if (active) ExistingWorkPolicy.KEEP else ExistingWorkPolicy.REPLACE
        }

        workManager.enqueueUniqueWork(
            uniqueName,
            policy,
            AudioDownloadWorker.request(trackId, canonicalUrl),
        )
        AppLog.i("Queued: $title ($policy)")

        // Очередь уже создана — названия SoundCloud догоняем в фоне.
        resolveSoundcloudTitles(
            listOfNotNull(info.soundcloudTarget(trackId, platform)),
        )

        return SubmitResult.Queued(trackId, title)
    }

    /** У лайков уже есть метаданные. Ставим их в очередь без повторного разбора ссылок. */
    suspend fun enqueueLiked(items: Map<String, TrackMeta>): Int = withContext(Dispatchers.IO) {
        likedMutex.withLock {
            val active = workManager.getWorkInfosByTag(AudioDownloadWorker.TAG_DOWNLOAD)
                .get(10, TimeUnit.SECONDS).filter { it.state.isActive() }.mapNotNull { it.trackIdOf() }.toSet()
            var count = 0
            for (keys in (items.keys - active).chunked(50)) {
                val existing = trackDao.findByIds(keys).associateBy { it.id }
                val pending = keys.mapNotNull { key ->
                    val info = items.getValue(key)
                    val url = info.webpageUrl ?: return@mapNotNull null
                    val platform = platformFor(url)
                    val old = existing[key]
                    if (platform == SourcePlatform.LOCAL || fileManager.exists(old?.localFilePath)) return@mapNotNull null
                    info.toEntity(key, url, platform, old)
                }
                if (pending.isEmpty()) continue
                trackDao.upsertAll(pending)
                val requests = pending.map {
                    client.clearCancellation(it.id)
                    AudioDownloadWorker.request(it.id, it.sourceUrl)
                }
                var chain = workManager.beginUniqueWork(
                    "playlist:liked", ExistingWorkPolicy.APPEND_OR_REPLACE, requests.first(),
                )
                for (request in requests.drop(1)) chain = chain.then(request)
                chain.enqueue().result.get()
                count += pending.size
            }
            count
        }
    }

    /**
     * Плейлист: каждый трек — отдельная задача, но задачи склеены в цепочку,
     * поэтому одновременно качается ровно один файл.
     */
    private suspend fun submitPlaylist(infos: List<TrackMeta>, url: String): SubmitResult {
        val chain = playlistChainName(url)
        var queued = 0
        var skipped = 0
        val soundcloudTargets = mutableListOf<SoundcloudTarget>()

        infos.take(MAX_PLAYLIST_TRACKS).forEach { info ->
            val canonicalUrl = info.webpageUrl
                ?.takeIf { it.isNotBlank() }
                ?.let { TrackIds.canonicalize(it) }
                ?: return@forEach
            val platform = platformFor(canonicalUrl)
            val sourceId = info.sourceId
            val trackId = when {
                platform == SourcePlatform.YOUTUBE && !sourceId.isNullOrBlank() -> TrackIds.youtube(sourceId)
                else -> TrackIds.forUrl(canonicalUrl)
            }

            val existing = trackDao.findAnyById(trackId)
            if (existing != null && fileManager.exists(existing.localFilePath)) {
                skipped++
                return@forEach
            }

            trackDao.upsert(info.toEntity(trackId, canonicalUrl, platform, existing))

            workManager.enqueueUniqueWork(
                chain,
                // Первый трек пересоздаёт цепочку (повторная вставка той же ссылки),
                // остальные дописываются в конец.
                if (queued == 0) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.APPEND_OR_REPLACE,
                AudioDownloadWorker.request(trackId, canonicalUrl),
            )
            queued++
            info.soundcloudTarget(trackId, platform)?.let(soundcloudTargets::add)

            AppLog.i("Playlist ${queued + skipped}/${infos.size}: ${info.displayTitle}")
        }

        AppLog.i("Playlist: queued $queued, already there $skipped")
        resolveSoundcloudTitles(soundcloudTargets)
        return SubmitResult.QueuedPlaylist(count = queued, total = infos.size)
    }

    /** Стабильное имя цепочки для ссылки на плейлист. */
    private fun playlistChainName(url: String): String =
        "playlist:" + TrackIds.sha256Hex(TrackIds.canonicalize(url)).take(16)

    /** Метаданные всех треков ссылки. При обрыве сети пробуем ещё раз. */
    private suspend fun fetchTracks(url: String): List<TrackMeta> {
        var attempt = 1
        while (true) {
            try {
                // Плейлист на 50 треков читается минутами: без отметок кажется, что зависло.
                return coroutineScope {
                    val ticker = launch {
                        var seconds = 0
                        while (isActive) {
                            delay(TICKER_INTERVAL_MS)
                            seconds += (TICKER_INTERVAL_MS / 1000L).toInt()
                            AppLog.i("Reading the link… $seconds s")
                        }
                    }
                    try {
                        if (platformFor(url) == SourcePlatform.YOUTUBE) youtube.tracks(url) else client.getTracks(url)
                    } finally {
                        ticker.cancel()
                    }
                }
            } catch (error: Exception) {
                val retryable = DownloadErrors.isNetworkError(error.message) && attempt < INFO_ATTEMPTS
                if (!retryable) throw error
                AppLog.w("Reading the link failed (attempt $attempt), retrying", error)
                delay(INFO_RETRY_DELAY_MS)
                attempt++
            }
        }
    }

    /** Трек, для которого название ещё не пришло и его можно дозапросить у api-v2. */
    private data class SoundcloudTarget(val trackId: String, val soundcloudId: String)

    private fun TrackMeta.soundcloudTarget(
        trackId: String,
        platform: SourcePlatform,
    ): SoundcloudTarget? {
        if (platform != SourcePlatform.SOUNDCLOUD || !needsSoundcloudMetadata) return null
        val id = soundcloudId ?: return null
        return SoundcloudTarget(trackId, id)
    }

    /**
     * Догоняет названия уже поставленных в очередь треков SoundCloud.
     *
     * Запускается после записи в Room и не задерживает [submit]: api-v2 может ответить
     * не сразу, а очередь должна появиться мгновенно. Ошибка здесь ничего не ломает —
     * названия всё равно придут из `<id>.info.json` после скачивания.
     */
    private fun resolveSoundcloudTitles(targets: List<SoundcloudTarget>) {
        if (targets.isEmpty()) return
        val unique = targets.distinctBy { it.trackId }

        metadataScope.launch {
            try {
                val resolved = soundcloud.fetchTracks(unique.map { it.soundcloudId })
                if (resolved.isEmpty()) return@launch

                var updated = 0
                unique.forEach { target ->
                    val meta = resolved[target.soundcloudId] ?: return@forEach
                    val changed = trackDao.updateQueuedMetadata(
                        id = target.trackId,
                        title = meta.title,
                        artist = meta.artist,
                        durationMs = meta.durationMs,
                        thumbnailPath = meta.thumbnail,
                        updatedAt = System.currentTimeMillis(),
                    )
                    if (changed > 0) updated++
                }
                if (updated > 0) {
                    AppLog.i("SoundCloud: filled in $updated of ${unique.size} queue titles")
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                // Фоллбэк — обычный путь: метаданные придут вместе со скачанным файлом.
                AppLog.w("SoundCloud: couldn't fill in queue titles, keeping placeholders", error)
            }
        }
    }

    private fun TrackMeta.toEntity(
        trackId: String,
        canonicalUrl: String,
        platform: SourcePlatform,
        existing: TrackEntity?,
    ): TrackEntity {
        val now = System.currentTimeMillis()
        return TrackEntity(
            id = trackId,
            title = displayTitle,
            artist = displayArtist,
            durationMs = durationMs,
            sourceUrl = canonicalUrl,
            sourcePlatform = platform.key,
            localFilePath = existing?.localFilePath,
            thumbnailPath = thumbnail ?: existing?.thumbnailPath,
            fileHash = existing?.fileHash,
            createdAt = existing?.createdAt ?: now,
            updatedAt = now,
            isDeleted = false,
        )
    }

    /**
     * Очередь и история загрузок: состояние задач WorkManager плюс треки из базы,
     * которые ещё не скачаны.
     *
     * База здесь обязательна. WorkManager чистит старые задачи и сбрасывает очередь
     * (например, «Докачать недостающее» сначала отменяет всё), и тогда список внезапно
     * пустел, хотя треки никуда не делись.
     */
    fun observeTasks(): Flow<List<DownloadTask>> = combine(
        workManager.getWorkInfosByTagFlow(AudioDownloadWorker.TAG_DOWNLOAD),
        trackDao.observeAll(),
    ) { infos, tracks ->
        val tracksById = tracks.associateBy(TrackEntity::id)

        val fromWork = infos.mapNotNull { workInfo ->
            val trackId = workInfo.trackIdOf() ?: return@mapNotNull null
            val track = tracksById[trackId] ?: return@mapNotNull null
            DownloadTask(
                trackId = trackId,
                title = track.title,
                artist = track.artist,
                sourceUrl = track.sourceUrl,
                state = workInfo.toDownloadState(track),
            )
        }

        // Треки, по которым задачи уже нет: например, после перезапуска приложения
        // или отмены цепочки. Показываем их как «в очереди», иначе они «исчезают».
        val covered = fromWork.mapTo(HashSet()) { it.trackId }
        val queued = tracks
            .filter { it.localFilePath == null && it.sourceUrl.isNotEmpty() && it.id !in covered }
            .map { track ->
                DownloadTask(
                    trackId = track.id,
                    title = track.title,
                    artist = track.artist,
                    sourceUrl = track.sourceUrl,
                    state = DownloadState.Idle,
                )
            }

        (fromWork + queued)
            // У одного трека может быть несколько задач (повтор после ошибки) —
            // показываем самую «живую».
            .groupBy { it.trackId }
            .map { (_, sameTrack) -> sameTrack.minBy { it.state.sortOrder() } }
            .sortedWith(compareBy({ it.state.sortOrder() }, { it.title.lowercase() }))
    }

    suspend fun retry(trackId: String): Boolean {
        val track = trackDao.findAnyById(trackId) ?: return false
        if (track.sourceUrl.isEmpty()) return false

        // Если трек уже стоит в очереди (например, ждёт своей очереди в цепочке плейлиста),
        // второй раз не ставим: иначе два yt-dlp качают один файл и рядом появляется
        // «Название (2).m4a».
        val active = withContext(Dispatchers.IO) {
            runCatching {
                workManager
                    .getWorkInfosByTag(AudioDownloadWorker.trackTag(trackId))
                    .get(5, TimeUnit.SECONDS)
            }.getOrDefault(emptyList()).any { it.state.isActive() }
        }
        if (active) {
            AppLog.i("Already queued: ${track.title}")
            return false
        }

        // Если трек отменяли, отметка «отменено» не должна погасить повторный запуск.
        client.clearCancellation(trackId)

        workManager.enqueueUniqueWork(
            AudioDownloadWorker.uniqueName(trackId),
            ExistingWorkPolicy.REPLACE,
            AudioDownloadWorker.request(trackId, track.sourceUrl),
        )
        AppLog.i("Retrying download: ${track.title}")
        return true
    }

    /**
     * Снимает загрузку одного трека.
     *
     * Цепочку плейлиста целиком не отменяем: у её задач другое unique-имя
     * (`playlist:…`), поэтому [WorkManager.cancelUniqueWork] здесь трогает только
     * одиночную загрузку. Активный трек останавливается нативным процессом, его
     * задача завершается успехом — остальные треки плейлиста продолжают качаться.
     */
    fun cancel(trackId: String) {
        client.cancel(trackId)
        workManager.cancelUniqueWork(AudioDownloadWorker.uniqueName(trackId))
        AppLog.i("Download cancelled: $trackId")
    }

    /**
     * Полностью очищает очередь загрузок.
     *
     * Снимает все задачи WorkManager (включая цепочки плейлистов и бэклог), гасит уже
     * запущенные yt-dlp и убирает незавершённые треки из базы надгробиями: иначе
     * [observeTasks] вернул бы их в список как «в очереди» — он читает базу, а не только
     * WorkManager. Скачанные файлы, история «Готово» и библиотека не трогаются.
     *
     * Это осознанный отказ от загрузок: повторно трек появится, если вставить ссылку заново.
     *
     * @return сколько треков убрано из очереди.
     */
    suspend fun clearQueue(): Int = withContext(Dispatchers.IO) {
        val pending = trackDao.findPendingDownloads()
        if (pending.isEmpty()) return@withContext 0

        workManager.cancelAllWorkByTag(AudioDownloadWorker.TAG_DOWNLOAD)
        // Рабочий не успевает погасить процесс, если yt-dlp уже внутри блокирующего
        // execute, поэтому останавливаем его адресно и без отметки «отменено».
        pending.forEach { client.stopProcess(it.id) }

        val now = System.currentTimeMillis()
        pending.forEach { trackDao.markDeleted(it.id, now) }

        AppLog.i("Queue cleared: ${pending.size}")
        pending.size
    }

    /**
     * Докачка всего, что есть в базе, но ещё не лежит на диске: после импорта JSON
     * или после пачки ошибок (например, выключили VPN).
     *
     * Тоже цепочкой: десятки одновременных yt-dlp телефон не переварит.
     */
    suspend fun enqueuePendingDownloads(): Int {
        val pending = trackDao.findPendingDownloads()
        if (pending.isEmpty()) return 0

        // Старую очередь (например, упавшую из-за выключенного VPN) снимаем целиком:
        // иначе её задачи будут качать параллельно с новой цепочкой.
        workManager.cancelAllWorkByTag(AudioDownloadWorker.TAG_DOWNLOAD)

        pending.forEachIndexed { index, track ->
            workManager.enqueueUniqueWork(
                BACKLOG_CHAIN,
                if (index == 0) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.APPEND_OR_REPLACE,
                AudioDownloadWorker.request(track.id, track.sourceUrl),
            )
        }
        AppLog.i("Missing downloads queued: ${pending.size}")
        return pending.size
    }

    /** Исправляет названия, которые старые сборки сохранили из служебных ссылок. */
    suspend fun fixLegacyTitles(): Int = withContext(Dispatchers.IO) {
        val fixed = trackDao.fixServiceTitles(System.currentTimeMillis())
        if (fixed > 0) AppLog.i("Fixed queue titles: $fixed")
        fixed
    }

    /**
     * Разовая уборка дублей, оставшихся от старых сборок.
     *
     * Раньше защита от повторного скачивания появилась позже первого прогона, поэтому
     * на диске могли остаться файлы вида `Исполнитель - Название (2).m4a`: копия уже
     * имеющегося трека. Суффикс ` (N)` ставит только наш же перенос в библиотеку при
     * совпадении имён, так что такой файл — гарантированно дубль.
     *
     * @return сколько файлов убрано.
     */
    suspend fun removeDuplicateFiles(): Int = withContext(Dispatchers.IO) {
        val downloaded = trackDao.findDownloaded()
        if (downloaded.isEmpty()) return@withContext 0

        val now = System.currentTimeMillis()
        var removed = 0

        downloaded
            .groupBy { "${it.artist.lowercase()}|${it.title.lowercase()}" }
            .values
            .forEach { sameName ->
                if (sameName.size < 2) return@forEach

                // Оставляем файл без суффикса (а если таких нет — самый старый).
                val keeper = sameName.minByOrNull { track ->
                    if (DUPLICATE_SUFFIX.containsMatchIn(track.localFilePath.orEmpty())) 1 else 0
                } ?: return@forEach

                sameName
                    .filter { it.id != keeper.id }
                    .filter { DUPLICATE_SUFFIX.containsMatchIn(it.localFilePath.orEmpty()) }
                    .forEach { extra ->
                        val deleted = fileManager.delete(extra.localFilePath)
                        trackDao.markDeleted(extra.id, now)
                        removed++
                        AppLog.i(
                            "Duplicate removed: ${extra.title}" +
                                if (deleted) " → ${extra.localFilePath?.substringAfterLast('/')}" else "",
                        )
                    }
            }

        removed
    }

    private fun platformFor(url: String): SourcePlatform {
        val host = runCatching { URI(url).host?.lowercase() }.getOrNull().orEmpty()
        return when {
            host == "youtu.be" || host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com") -> SourcePlatform.YOUTUBE
            host.endsWith("soundcloud.com") || host == "snd.sc" -> SourcePlatform.SOUNDCLOUD
            else -> SourcePlatform.LOCAL
        }
    }

    private fun WorkInfo.trackIdOf(): String? = tags
        .firstOrNull { it.startsWith(AudioDownloadWorker.TRACK_TAG_PREFIX) }
        ?.removePrefix(AudioDownloadWorker.TRACK_TAG_PREFIX)

    /**
     * Состояние задачи глазами UI.
     *
     * «Задача завершилась успешно» ≠ «трек скачан»: отменённый или недоступный трек
     * внутри цепочки плейлиста тоже завершается успехом, иначе WorkManager снял бы
     * все следующие треки. Правду о результате дают база и outputData задачи.
     */
    private fun WorkInfo.toDownloadState(track: TrackEntity): DownloadState = when (state) {
        WorkInfo.State.ENQUEUED, WorkInfo.State.BLOCKED -> DownloadState.Idle

        WorkInfo.State.RUNNING -> DownloadState.Downloading(
            url = track.sourceUrl,
            progress = progress.getFloat(AudioDownloadWorker.KEY_PROGRESS, 0f),
            stage = progress.getString(AudioDownloadWorker.KEY_STAGE)
                ?.let { name -> DownloadStage.entries.firstOrNull { it.name == name } }
                ?: DownloadStage.PREPARING,
        )

        WorkInfo.State.SUCCEEDED -> when {
            track.localFilePath != null -> DownloadState.Completed(
                url = track.sourceUrl,
                trackId = track.id,
            )

            outputData.getBoolean(AudioDownloadWorker.KEY_CANCELLED, false) ->
                DownloadState.Cancelled(track.sourceUrl)

            else -> DownloadState.Failed(
                url = track.sourceUrl,
                message = outputData.getString(AudioDownloadWorker.KEY_ERROR)
                    ?: context.getString(R.string.error_download_failed),
            )
        }

        WorkInfo.State.FAILED -> DownloadState.Failed(
            url = track.sourceUrl,
            message = outputData.getString(AudioDownloadWorker.KEY_ERROR)
                ?: context.getString(R.string.error_download_failed),
        )

        WorkInfo.State.CANCELLED -> DownloadState.Cancelled(track.sourceUrl)
    }

    private fun DownloadState.sortOrder(): Int = when (this) {
        is DownloadState.Downloading -> 0
        is DownloadState.FetchingMetadata -> 1
        DownloadState.Idle -> 2
        is DownloadState.Failed -> 3
        is DownloadState.Cancelled -> 3
        is DownloadState.Completed -> 4
    }

    private fun WorkInfo.State.isActive(): Boolean =
        this == WorkInfo.State.ENQUEUED || this == WorkInfo.State.RUNNING || this == WorkInfo.State.BLOCKED

    private companion object {
        /** Сколько раз пробуем получить метаданные при обрыве сети. */
        const val INFO_ATTEMPTS = 3
        const val INFO_RETRY_DELAY_MS = 2_000L

        /** Как часто напоминать в журнале, что чтение плейлиста ещё идёт. */
        const val TICKER_INTERVAL_MS = 10_000L

        /** Защита от гигантских плейлистов: телефон не переварит больше. */
        const val MAX_PLAYLIST_TRACKS = 200

        /** Имя цепочки для «докачать всё, чего нет на диске». */
        const val BACKLOG_CHAIN = "backlog"

        /** `Название (2).m4a` — признак копии, которую создал наш же перенос в библиотеку. */
        val DUPLICATE_SUFFIX = Regex("""\s\(\d+\)\.[^.]+$""")
    }
}
