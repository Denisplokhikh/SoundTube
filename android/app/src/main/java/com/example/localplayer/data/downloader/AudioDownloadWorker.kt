package com.example.localplayer.data.downloader

import android.content.Context
import android.content.pm.ServiceInfo
import android.os.SystemClock
import com.example.localplayer.core.AppLog
import androidx.hilt.work.HiltWorker
import androidx.room.withTransaction
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.example.localplayer.data.local.db.AppDatabase
import com.example.localplayer.data.local.db.dao.PlaylistDao
import com.example.localplayer.data.local.db.dao.TrackDao
import com.example.localplayer.data.local.db.entity.PlaylistTrackCrossRef
import com.example.localplayer.data.local.db.entity.TrackEntity
import com.example.localplayer.data.local.files.AudioFileManager
import com.example.localplayer.data.local.files.TrackCovers
import kotlinx.coroutines.withContext
import com.example.localplayer.domain.model.DownloadStage
import com.example.localplayer.domain.model.DownloadState
import com.example.localplayer.domain.model.SourcePlatform
import com.example.localplayer.domain.util.DownloadErrors
import com.example.localplayer.domain.util.SystemPlaylists
import com.example.localplayer.domain.util.TrackIds
import com.yausername.youtubedl_android.YoutubeDL
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Фоновая загрузка одного трека.
 *
 * Работает как foreground-сервис: Android не убивает процесс, пока yt-dlp качает.
 * Прогресс прокидывается и в уведомление, и в [Data] задачи (её читает UI),
 * поэтому состояние переживает перезапуск приложения.
 */
@HiltWorker
class AudioDownloadWorker @AssistedInject constructor(
    @Assisted appContext: Context,
    @Assisted params: WorkerParameters,
    private val client: YoutubeDLClient,
    private val youtube: com.example.localplayer.media.YouTubeAudio,
    private val fileManager: AudioFileManager,
    private val database: AppDatabase,
    private val trackDao: TrackDao,
    private val playlistDao: PlaylistDao,
) : CoroutineWorker(appContext, params) {

    private val progressScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Причину сбоя foreground-сервиса пишем в журнал один раз на задачу. */
    private var foregroundFailureReported = false

    override suspend fun doWork(): Result {
        // Цепочка плейлиста — это зависимые друг от друга задачи: `Result.failure()`
        // снимает вместе с текущим треком все следующие. Поэтому «плохой» трек
        // (отменённый, недоступный) всегда завершается успешно, а причина уходит
        // наружу через outputData — очередь при этом качается дальше.
        val trackId = ownTrackId()
        val url = inputData.getString(KEY_URL)
        if (trackId == null || url.isNullOrBlank()) {
            AppLog.w("Task without a track or link — skipping")
            return Result.success()
        }
        val track = trackDao.findAnyById(trackId)
        if (track == null || track.isDeleted) {
            // Удалённый трек мог остаться в очереди: пользователь очистил её, а задача
            // успела стартовать. Качать его нельзя — файл стал бы сиротой в библиотеке.
            AppLog.i("Track is missing or deleted — skipping: $trackId")
            fileManager.discardWorkDir(trackId)
            return Result.success()
        }
        AppLog.i("Downloading: ${track.title} (attempt ${runAttemptCount + 1})")

        // Отмену могли нажать до старта задачи: тогда качать нечего.
        if (client.consumeCancellation(trackId)) {
            AppLog.i("Cancelled before start: ${track.title}")
            fileManager.discardWorkDir(track.id)
            return Result.success(cancelledData())
        }

        // Файл уже на месте: задача повторяется после рестарта или повторной ссылки.
        // Скачивать заново нельзя — иначе рядом появится «Название (2).m4a».
        if (fileManager.exists(track.localFilePath)) {
            return Result.success()
        }

        DownloadNotifications.ensureChannel(applicationContext)

        val progress = MutableStateFlow<DownloadState>(
            DownloadState.Downloading(
                url = url,
                progress = 0f,
                stage = DownloadStage.PREPARING,
            ),
        )

        // Обновления прогресса живут в отдельном скоупе: даже если WorkManager
        // задержится с перерисовкой уведомления, doWork() всё равно завершится.
        val reporter = progressScope.launch {
            var lastUpdate = 0L
            var lastStage = DownloadStage.PREPARING
            progress.collect { state ->
                if (state !is DownloadState.Downloading) return@collect
                val now = SystemClock.elapsedRealtime()
                if (now - lastUpdate < PROGRESS_INTERVAL_MS && state.progress < 1f) return@collect
                if (state.stage == lastStage && state.progress < 1f) return@collect
                lastUpdate = now
                // Смена стадии — самое интересное в журнале: по нему видно, на чём
                // именно зависла загрузка.
                if (state.stage != lastStage) {
                    AppLog.i("${track.title}: ${state.stage.name.lowercase()}")
                }
                lastStage = state.stage

                runCatching {
                    setProgress(progressData(state))
                }
                // Текст в уведомлении меняется только через setForeground.
                showForeground(track.title, state)
            }
        }

        return try {
            showForeground(
                track.title,
                progress.value as DownloadState.Downloading,
            )

            val startedAt = SystemClock.elapsedRealtime()
            val report: (Float, String) -> Unit = { fraction, line ->
                progress.value = DownloadState.Downloading(
                    url = url,
                    progress = fraction.coerceIn(0f, 1f),
                    // Стадию («Подготовка», «Скачивание», «Обработка файла») берём
                    // из строки вывода yt-dlp: сырые строки пользователю не нужны.
                    stage = DownloadStage.of(line, fraction),
                )
            }

            val dir = fileManager.newWorkDir(track.id)
            val downloaded = if (track.sourcePlatform == SourcePlatform.YOUTUBE.key) {
                youtube.download(requireNotNull(YouTubeMusic.videoId(url)), dir, { client.isCancelled(track.id) }, report)
            } else client.download(url, dir, track.id, report)

            // В плоском списке SoundCloud иногда отдаёт ссылки api-v2, и id такого трека
            // не совпадает с id того же трека, импортированного по permalink. Каноническую
            // ссылку узнаём только из метаданных — если этот файл уже есть на диске,
            // второй экземпляр не плодим.
            val canonicalUrl = downloaded.meta?.webpageUrl
                ?.takeIf { it.isNotBlank() }
                ?.let { TrackIds.canonicalize(it) }
            val duplicate = canonicalUrl
                ?.let { trackDao.findBySourceUrl(it) }
                ?.takeIf { it.id != track.id && fileManager.exists(it.localFilePath) }
            if (duplicate != null) {
                fileManager.discardWorkDir(track.id)
                trackDao.markDeleted(track.id, System.currentTimeMillis())
                AppLog.i("Already on disk: ${duplicate.title}")
                return Result.success()
            }

            // Название и исполнитель могли не прийти при чтении ссылки (плоский список
            // SoundCloud отдаёт только ссылки) — берём их из `<id>.info.json`, который
            // yt-dlp сохраняет рядом со скачанным файлом. Лишнего запроса не нужно.
            val meta = downloaded.meta
            val title = meta?.title?.takeIf { it.isNotBlank() } ?: track.title
            val artist = meta?.artist
                ?.removeSuffix(" - Topic")
                ?.takeIf { it.isNotBlank() }
                ?: track.artist
            val thumbnail = meta?.thumbnail ?: track.thumbnailPath
            val durationMs = meta?.durationMs?.takeIf { it > 0L } ?: track.durationMs

            val artwork = withContext(Dispatchers.IO) { TrackCovers.fetch(thumbnail) }
            if (client.isCancelled(track.id)) throw IOException("Cancelled")
            val target = fileManager.moveIntoLibrary(downloaded.file, artist, title)
            if (artwork != null) TrackCovers.save(target, artwork)
            val hash = runCatching { fileManager.sha256(target) }.getOrNull()
            val now = System.currentTimeMillis()

            database.withTransaction {
                trackDao.updateMetadata(
                    id = track.id,
                    title = title,
                    artist = artist,
                    durationMs = durationMs,
                    thumbnailPath = thumbnail,
                    sourceUrl = canonicalUrl,
                    updatedAt = now,
                )
                trackDao.markDownloaded(
                    id = track.id,
                    localFilePath = target.absolutePath,
                    thumbnailPath = thumbnail,
                    fileHash = hash,
                    updatedAt = now,
                )
                linkToSystemPlaylist(track, now)
            }

            val seconds = (SystemClock.elapsedRealtime() - startedAt) / 1000L
            DownloadNotifications.done(applicationContext, title)
            progress.value = DownloadState.Completed(url, track.id)
            AppLog.i("Done: $title → ${target.name} in $seconds s")
            // Поздний тап «Отмены» не должен «отравить» следующий запуск этого трека.
            client.clearCancellation(track.id)
            // Данные наружу не отдаём: WorkManager перекладывает output предыдущей
            // задачи в inputData следующей, и в цепочке плейлиста это ломает треки.
            Result.success()
        } catch (cancellation: CancellationException) {
            // Задачу отменили вручную или системой — гасим нативный процесс yt-dlp.
            fileManager.discardWorkDir(track.id)
            client.cancel(track.id)
            // Это не пользовательская «Отмена», а снятие задачи системой (например,
            // «Докачать всё» сбрасывает очередь): отметка не должна помешать повтору.
            client.clearCancellation(track.id)
            throw cancellation
        } catch (canceled: YoutubeDL.CanceledException) {
            fileManager.discardWorkDir(track.id)
            AppLog.i("Cancelled by user: ${track.title}")
            client.clearCancellation(track.id)
            // Именно success, а не failure: иначе WorkManager снимет остаток плейлиста.
            Result.success(cancelledData())
        } catch (error: Exception) {
            fileManager.discardWorkDir(track.id)

            // «Отмена» часто прилетает не как CanceledException, а как обычная ошибка
            // прерванного процесса — повтором такое лечить нельзя.
            if (client.consumeCancellation(track.id)) {
                AppLog.i("Cancelled by user: ${track.title}")
                return Result.success(cancelledData())
            }

            val message = DownloadErrors.humanize(applicationContext, error.message)
            AppLog.w("Error: ${track.title} — $message", error)
            if (shouldRetry(error) && runAttemptCount < MAX_ATTEMPTS) {
                Result.retry()
            } else {
                DownloadNotifications.failed(applicationContext, track.title, message)
                // См. комментарий в начале doWork: ошибка одного трека не должна
                // останавливать остальные — очередь идёт дальше.
                Result.success(errorData(message))
            }
        } finally {
            reporter.cancel()
        }
    }

    /**
     * id своего трека.
     *
     * В цепочке (плейлист) WorkManager сливает output предыдущей задачи в inputData
     * следующей через `OverwritingInputMerger`: после первого трека `track_id` в input
     * указывал уже на него, и все остальные задачи «находили» один и тот же файл.
     * Тег задачи задаётся при постановке и не сливается, поэтому он — источник истины.
     */
    private fun ownTrackId(): String? {
        val fromTag = tags
            .firstOrNull { it.startsWith(TRACK_TAG_PREFIX) }
            ?.removePrefix(TRACK_TAG_PREFIX)
        val fromInput = inputData.getString(KEY_TRACK_ID)

        if (fromTag != null && fromInput != null && fromTag != fromInput) {
            AppLog.w("Task ${fromTag}: inputData was overwritten (${fromInput}), using tag")
        }
        return fromTag ?: fromInput
    }

    /** Трек попадает в системный плейлист площадки — как на десктопе. */
    private suspend fun linkToSystemPlaylist(track: TrackEntity, now: Long) {
        val platform = SourcePlatform.fromKey(track.sourcePlatform)
        val playlistId = SystemPlaylists.idFor(platform) ?: return

        val existing = playlistDao.findCrossRef(playlistId, track.id)
        if (existing != null && !existing.isDeleted) return

        val position = playlistDao.nextPosition(playlistId)
        playlistDao.upsertCrossRef(
            PlaylistTrackCrossRef(
                playlistId = playlistId,
                trackId = track.id,
                position = position,
                addedAt = now,
                isDeleted = false,
            ),
        )
        playlistDao.touch(playlistId, now)
    }

    /**
     * Поднимает foreground-сервис и обновляет уведомление.
     *
     * На Android 12+ система может запретить запуск сервиса из фона, а MIUI
     * без исключения из экономии батареи вообще замораживает процесс. Молча
     * проглатывать ошибку нельзя: именно так загрузка «замирает» без следа
     * в журнале, поэтому причину пишем один раз на задачу.
     */
    private suspend fun showForeground(title: String, state: DownloadState.Downloading) {
        val failure = runCatching { setForeground(foregroundInfo(title, state)) }
            .exceptionOrNull()
            ?: return
        // Отмена задачи — не сбой сервиса: её нельзя глушить.
        if (failure is CancellationException) throw failure
        if (foregroundFailureReported) return
        foregroundFailureReported = true
        AppLog.w(
            "Couldn't start the foreground download service — the system may pause background downloads",
            failure,
        )
    }

    private fun foregroundInfo(title: String, state: DownloadState.Downloading): ForegroundInfo {
        val notification = DownloadNotifications.progress(
            context = applicationContext,
            title = title,
            stage = state.stage,
            fraction = state.progress,
        )
        return ForegroundInfo(
            DownloadNotifications.PROGRESS_NOTIFICATION_ID,
            notification,
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )
    }

    private fun progressData(state: DownloadState.Downloading): Data = workDataOf(
        KEY_PROGRESS to state.progress,
        KEY_STAGE to state.stage.name,
    )

    private fun shouldRetry(error: Throwable): Boolean {
        if (error is IOException) return true

        val message = error.message.orEmpty().lowercase()
        if (PERMANENT_ERRORS.any(message::contains)) return false
        return TRANSIENT_ERRORS.any(message::contains)
    }

    companion object {

        const val KEY_TRACK_ID = "track_id"
        const val KEY_URL = "url"
        const val KEY_PROGRESS = "progress"
        const val KEY_STAGE = "stage"
        const val KEY_ERROR = "error"

        /** Отметка «трек снят кнопкой Отмена» в outputData задачи. */
        const val KEY_CANCELLED = "cancelled"

        /** Задачу сняли вручную: очередь при этом продолжается. */
        fun cancelledData(): Data = workDataOf(KEY_CANCELLED to true)

        /** Трек не скачался; UI покажет причину, а цепочка пойдёт дальше. */
        fun errorData(message: String): Data = workDataOf(KEY_ERROR to message)

        const val TAG_DOWNLOAD = "download"
        const val TRACK_TAG_PREFIX = "track:"
        const val MAX_ATTEMPTS = 3

        private const val PROGRESS_INTERVAL_MS = 1_000L

        private val PERMANENT_ERRORS = listOf(
            "private video",
            "sign in",
            "not available",
            "unsupported url",
            "video unavailable",
            "removed",
            "age-restricted",
        )
        private val TRANSIENT_ERRORS = listOf(
            "network",
            "timed out",
            "timeout",
            "connection",
            "temporarily",
            "rate limit",
            "429",
            "502",
            "503",
            "504",
            "reset by peer",
            // Иногда площадка отдаёт пустой поток — со второго раза обычно получается.
            "did not get any data blocks",
            "downloaded file is empty",
        )

        fun uniqueName(trackId: String): String = "download:$trackId"

        fun trackTag(trackId: String): String = TRACK_TAG_PREFIX + trackId

        fun request(trackId: String, url: String): OneTimeWorkRequest =
            OneTimeWorkRequestBuilder<AudioDownloadWorker>()
                .setInputData(workDataOf(KEY_TRACK_ID to trackId, KEY_URL to url))
                .addTag(TAG_DOWNLOAD)
                .addTag(trackTag(trackId))
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build(),
                )
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
    }
}
