package com.example.localplayer.sound

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.net.Uri
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import com.example.localplayer.media.YouTubeAudio
import com.example.localplayer.media.isHls
import com.example.localplayer.media.playbackUri
import com.example.localplayer.web.AndroidOnlineMusic
import androidx.hilt.work.HiltWorker
import androidx.work.*
import com.example.localplayer.core.AppLog
import com.example.localplayer.data.downloader.YoutubeDLClient
import com.example.localplayer.data.local.db.AppDatabase
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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
    private val sound: SoundRepository,
    private val online: AndroidOnlineMusic,
    private val audio: YouTubeAudio,
    private val engine: YoutubeDLClient,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        if (LIKES in tags) previewLock.withLock { runAnalysis() } else runAnalysis()
    }

    private suspend fun runAnalysis(): Result = coroutineScope {
        val dao = db.soundDao()
        try {
            val previews = if (LIKES in tags) pendingPreviews() else emptyList()
            val pending = if (LIKES in tags) emptyList() else {
                dao.pruneVectors()
                dao.pendingAnalysis()
            }
            if (pending.isEmpty() && previews.isEmpty()) return@coroutineScope Result.success()
            if (engine.ensureInitialized().isFailure) return@coroutineScope Result.retry()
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
                for (track in previews) {
                    ensureActive()
                    if (!sound.allowed) break
                    val file = File.createTempFile("musicnn-", ".audio", applicationContext.cacheDir)
                    val data = try {
                        preview(track, file)
                        model.analyze(file, 9000, preview = true)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        AppLog.w("MusiCNN preview unavailable: ${e.javaClass.simpleName}")
                        continue
                    } finally {
                        file.delete()
                    }
                    ensureActive()
                    dao.storePreview(AudioVector(track.key, "preview", data))
                    count++
                }
            }
            if (count > 0) sound.changes.emit(Change.RERANK)
            AppLog.i("MusiCNN indexed $count of ${pending.size + previews.size} tracks")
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

    private suspend fun pendingPreviews(): List<SoundTrack> {
        val dao = db.soundDao()
        val likes = sound.liked()
        val indexed = dao.previews().toHashSet()
        val radioSeed = inputData.getString("radio")
        val missing = if (radioSeed == null) {
            val offset = inputData.getInt("offset", 0)
            val onlineLikes = likes.filter { it.online }
            val next = (offset + 12 until onlineLikes.size).firstOrNull { onlineLikes[it].key !in indexed }
            if (next != null) scheduleLikes(applicationContext, ExistingWorkPolicy.APPEND_OR_REPLACE, next)
            val batch = onlineLikes.drop(offset).take(12).filterNot { it.key in indexed }
            if (offset > 0) return batch
            if (sound.allowed) for (seed in likes.take(3)) sound.discover(seed)
            batch
        } else emptyList()
        val links = dao.cached(System.currentTimeMillis())
        val likedKeys = likes.mapTo(hashSetOf()) { it.key }
        dao.prunePreviews(if (likes.isEmpty()) emptySet() else likedKeys + links.map { it.candidate })
        if (likes.isEmpty()) return emptyList()
        val excluded = dao.history().take(50).mapTo(hashSetOf()) { it.key }
        excluded += likedKeys
        dao.ratings().filter { it.rating == -1 }.mapTo(excluded) { it.key }
        val seeds = if (radioSeed != null) listOf(radioSeed) else likes.take(3).map { it.key }
        val candidates = seeds.flatMap { key ->
            links.filter { it.seed == key && it.candidate !in excluded }.take(3).map { it.candidate }
        }.distinct()
        val local = db.trackDao().findByIds(candidates).filter { !it.isDeleted && it.localFilePath != null }
        local.mapTo(indexed) { it.id }
        val suggestions = dao.online().filter { it.key in candidates && it.key !in indexed }
        return missing.take(3) + suggestions + missing.drop(3)
    }

    private suspend fun preview(track: SoundTrack, file: File) {
        val id = track.mediaId.substringAfter("online:").substringAfter(':')
        val source: DataSource
        val uri: String
        if (track.isYoutube) {
            val stream = online.youtubeStream(id)
            require(!stream.isHls)
            source = audio.factory(stream).createDataSource()
            uri = stream.playbackUri
        } else {
            val stream = online.resolveStream("soundcloud", id, track.url)
            require(!stream.isHls)
            source = DefaultHttpDataSource.Factory().setDefaultRequestProperties(stream.headers).createDataSource()
            uri = stream.url
        }
        writePreview(source, Uri.parse(uri), file)
    }

    companion object {
        private const val LIKES = "musicnn-likes"
        private val previewLock = Mutex()

        fun scheduleLikes(
            context: Context,
            policy: ExistingWorkPolicy = ExistingWorkPolicy.REPLACE,
            offset: Int = 0,
            radio: String? = null,
        ) {
            val request = OneTimeWorkRequestBuilder<MusicnnWorker>().addTag(LIKES)
                .setInputData(workDataOf("offset" to offset, "radio" to radio))
                .setConstraints(Constraints.Builder().setRequiresBatteryNotLow(true)
                    .setRequiresCharging(offset > 0).setRequiredNetworkType(NetworkType.UNMETERED).build()).build()
            val name = if (radio == null) LIKES else "musicnn-radio"
            WorkManager.getInstance(context).enqueueUniqueWork(name, policy, request)
        }

        fun schedule(context: Context) {
            val request = OneTimeWorkRequestBuilder<MusicnnWorker>()
                .setConstraints(Constraints.Builder().setRequiresBatteryNotLow(true).build()).build()
            WorkManager.getInstance(context).enqueueUniqueWork("musicnn", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }
    }
}

internal suspend fun writePreview(source: DataSource, uri: Uri, file: File) {
    var remaining = 256 * 1024
    val spec = DataSpec.Builder().setUri(uri).setLength(remaining.toLong()).build()
    try {
        source.open(spec)
        file.outputStream().use { output ->
            val buffer = ByteArray(16384)
            while (remaining > 0) {
                currentCoroutineContext().ensureActive()
                val read = source.read(buffer, 0, minOf(buffer.size, remaining))
                if (read <= 0) break
                output.write(buffer, 0, read)
                remaining -= read
            }
        }
    } finally {
        source.close()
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

    suspend fun analyze(file: File, durationMs: Long, preview: Boolean = false): ByteArray {
        val sum = FloatArray(200)
        val span = (durationMs - 3000).coerceAtLeast(0)
        for (offset in listOf(span / 5, span / 2, span * 4 / 5).distinct()) {
            currentCoroutineContext().ensureActive()
            val pcm = decode(file, offset, preview)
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

    private fun decode(file: File, offset: Long, preview: Boolean): ShortArray {
        val executable = File(context.applicationInfo.nativeLibraryDir, "libffmpeg.so")
        // Partial streams lack a seek index. Decode from the start before trimming.
        val input = if (preview) arrayOf("-i", file.absolutePath, "-ss", "${offset}ms")
            else arrayOf("-ss", "${offset}ms", "-i", file.absolutePath)
        val process = ProcessBuilder(executable.path, "-nostdin", "-v", "quiet", "-protocol_whitelist", "file,pipe",
            *input, "-t", "3", "-vn", "-ac", "1", "-ar", "16000",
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
