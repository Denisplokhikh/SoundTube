package com.example.localplayer.sound

import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.work.*
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import kotlinx.coroutines.CancellationException
import java.util.concurrent.TimeUnit

@HiltWorker
internal class YouTubeSyncWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val library: YouTubeLibrary,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        if (!library.connected) return Result.success()
        val periodic = PERIODIC in tags
        return try {
            val complete = !periodic || library.sync(true) { _, _ -> }
            library.flushLikes()
            library.updates.emit(complete)
            Result.success()
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            library.updates.emit(false)
            if (runAttemptCount < 3) Result.retry() else Result.success()
        }
    }

    companion object {
        private const val PERIODIC = "youtube-library"
        private const val LIKES = "youtube-hearts"
        private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<YouTubeSyncWorker>(30, TimeUnit.MINUTES)
                .setInitialDelay(30, TimeUnit.MINUTES).setConstraints(online).addTag(PERIODIC).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
        }

        fun sendLikes(context: Context) {
            val request = OneTimeWorkRequestBuilder<YouTubeSyncWorker>().setConstraints(online).build()
            WorkManager.getInstance(context).enqueueUniqueWork(LIKES, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }

        fun cancel(context: Context) {
            val work = WorkManager.getInstance(context)
            work.cancelUniqueWork(PERIODIC)
            work.cancelUniqueWork(LIKES)
        }
    }
}
