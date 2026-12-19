package com.example.localplayer.sound

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.work.*
import com.example.localplayer.core.AppLog
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.data.local.db.AppDatabase
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import kotlinx.coroutines.*
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.sqrt

@HiltWorker
internal class MusicnnWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val db: AppDatabase,
    private val engine: YoutubeDLClient,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val dao = db.soundDao()
        dao.pruneVectors()
        val pending = dao.pendingAnalysis()
        if (pending.isEmpty()) return@withContext Result.success()
        if (engine.ensureInitialized().isFailure) return@withContext Result.retry()
        try {
            var count = 0
            Musicnn(applicationContext).use { model ->
                for (track in pending) {
                    ensureActive()
                    val file = File(track.localFilePath ?: continue)
                    if (!file.isFile) continue
                    val data = try {
                        model.analyze(file, track.durationMs)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        AppLog.w("MusiCNN skipped an unreadable track", e)
                        continue
                    }
                    dao.store(AudioVector(track.id, track.fileHash ?: track.updatedAt.toString(), data))
                    count++
                }
            }
            AppLog.i("MusiCNN indexed $count of ${pending.size} tracks")
            Result.success()
        } catch (e: CancellationException) {
            throw e
        } catch (e: LinkageError) {
            AppLog.e("MusiCNN is unavailable", e)
            Result.failure()
        } catch (e: Exception) {
            AppLog.e("MusiCNN analysis failed", e)
            if (runAttemptCount < 2) Result.retry() else Result.failure()
        }
    }

    companion object {
        fun schedule(context: Context) {
            val request = OneTimeWorkRequestBuilder<MusicnnWorker>()
                .setConstraints(Constraints.Builder().setRequiresBatteryNotLow(true).build()).build()
            WorkManager.getInstance(context).enqueueUniqueWork("musicnn", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }
    }
}

internal class Musicnn(private val context: Context) : AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val session = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(1)
        options.setInterOpNumThreads(1)
        val weights = context.assets.open("msd-musicnn-1.onnx").use { it.readBytes() }
        env.createSession(weights, options)
    }

    override fun close() = session.close()

    suspend fun analyze(file: File, durationMs: Long): ByteArray {
        val sum = FloatArray(200)
        val span = (durationMs - 3000).coerceAtLeast(0)
        for (offset in listOf(span / 5, span / 2, span * 4 / 5).distinct()) {
            currentCoroutineContext().ensureActive()
            val pcm = decode(file, offset)
            if (pcm.size < 16000 || pcm.all { it.toInt() == 0 }) continue
            val features = FloatBuffer.wrap(MusicnnFeatures.patch(pcm))
            OnnxTensor.createTensor(env, features, longArrayOf(1, 187, 96)).use { input ->
                session.run(mapOf("melspectrogram" to input), setOf("embeddings")).use { result ->
                    val vector = (result[0] as OnnxTensor).floatBuffer
                    for (i in sum.indices) sum[i] += vector.get()
                }
            }
        }
        val norm = sqrt(sum.sumOf { it.toDouble() * it }).toFloat()
        require(norm.isFinite() && norm > 0)
        return ByteBuffer.allocate(sum.size * 4).apply { sum.forEach { putFloat(it / norm) } }.array()
    }

    private fun decode(file: File, offset: Long): ShortArray {
        val executable = File(context.applicationInfo.nativeLibraryDir, "libffmpeg.so")
        val process = ProcessBuilder(executable.path, "-nostdin", "-v", "quiet", "-protocol_whitelist", "file,pipe",
            "-ss", "${offset}ms", "-i", file.absolutePath, "-t", "3", "-vn", "-ac", "1", "-ar", "16000",
            "-f", "s16le", "pipe:1").apply {
            // The bundled FFmpeg links libc++_shared from the Python package.
            val packages = File(context.noBackupFilesDir, "youtubedl-android/packages")
            environment()["LD_LIBRARY_PATH"] = "$packages/ffmpeg/usr/lib:$packages/python/usr/lib"
        }.start()
        try {
            val bytes = process.inputStream.use { it.readBytes() }
            check(process.waitFor() == 0) { "FFmpeg decode failed" }
            val samples = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
            return ShortArray(samples.remaining()).also { samples.get(it) }
        } finally {
            process.destroy()
        }
    }
}
