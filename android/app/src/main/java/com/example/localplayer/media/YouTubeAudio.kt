@file:OptIn(com.metrolist.innertubex.sabr.ExperimentalSabrApi::class)

package com.example.localplayer.media

import android.content.Context
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.*
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import com.example.localplayer.data.downloader.DownloadResult
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.data.downloader.YouTubeAttestation
import com.metrolist.innertubex.extraction.ExtractedStream
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.produceIn
import java.io.File
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
@UnstableApi
class YouTubeAudio @Inject constructor(
    @ApplicationContext context: Context,
    private val music: YouTubeMusic,
) {
    private val attestation = YouTubeAttestation(context)
    private val cache by lazy {
        SimpleCache(File(context.cacheDir, "yt-audio"), LeastRecentlyUsedCacheEvictor(256L shl 20),
            StandaloneDatabaseProvider(context))
    }

    fun factory(stream: ExtractedStream): DataSource.Factory {
        val http = DefaultHttpDataSource.Factory().setDefaultRequestProperties(stream.headers)
        if (stream.isHls) return http
        return CacheDataSource.Factory().setCache(cache)
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
            .setCacheKeyFactory { "yt:${stream.videoId}:${stream.itag}:${stream.contentLengthBytes}" }
            .setUpstreamDataSourceFactory {
                when {
                    stream.sabrBootstrap != null -> SabrSource(music, stream, attestation)
                    stream.requireBoundedRange || stream.useRangeChunks -> RangeSource(http.createDataSource(), stream)
                    else -> http.createDataSource()
                }
            }
    }

    suspend fun download(id: String, dir: File, cancelled: () -> Boolean,
                         progress: (Float, String) -> Unit): DownloadResult = withContext(Dispatchers.IO) {
        val stream = music.stream(id, download = true)
        val extension = when (stream.mimeType?.substringBefore(';')) {
            "audio/webm" -> "webm"
            "audio/mp4" -> "m4a"
            else -> throw IOException("Unsupported audio format")
        }
        val file = File(dir, "$id.$extension")
        val source = factory(stream).createDataSource()
        val spec = DataSpec(Uri.parse(stream.playbackUri))
        try {
            val length = source.open(spec)
            val total = stream.contentLengthBytes ?: length
            var written = 0L
            val buffer = ByteArray(65536)
            file.outputStream().use { output ->
                while (true) {
                    ensureActive()
                    if (cancelled()) throw IOException("Cancelled")
                    val count = source.read(buffer, 0, buffer.size)
                    if (count == C.RESULT_END_OF_INPUT) break
                    output.write(buffer, 0, count)
                    written += count
                    if (total > 0) progress((written.toFloat() / total).coerceAtMost(1f), "[download]")
                }
            }
            if (written == 0L || total > 0 && written != total) throw IOException("Incomplete audio download")
            DownloadResult(file, null)
        } finally {
            source.close()
        }
    }
}

internal val ExtractedStream.isHls get() = mimeType.equals("application/x-mpegURL", true)
internal val ExtractedStream.playbackUri get() =
    if (sabrBootstrap == null) audioUrl else "soundtube://sabr/$videoId"

/** Keep the logical request open while fetching bounded HTTP ranges. */
@UnstableApi
private class RangeSource(private val http: HttpDataSource, stream: ExtractedStream) : DataSource by http {
    private val total = stream.contentLengthBytes
    private val chunk = stream.rangeChunkSizeBytes.takeIf { it > 0 } ?: 512L * 1024
    private lateinit var spec: DataSpec
    private var position = 0L
    private var end = 0L
    private var rangeEnd = 0L

    override fun getUri(): Uri? = http.uri ?: if (::spec.isInitialized) spec.uri else null

    override fun open(dataSpec: DataSpec): Long {
        spec = dataSpec
        position = spec.position
        end = minOf(total ?: Long.MAX_VALUE,
            if (spec.length < 0) Long.MAX_VALUE else position + spec.length)
        rangeEnd = position
        return if (end == Long.MAX_VALUE) C.LENGTH_UNSET.toLong() else (end - position).coerceAtLeast(0)
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (position >= end) return C.RESULT_END_OF_INPUT
        if (position == rangeEnd) {
            http.close()
            rangeEnd = minOf(end, position + chunk)
            http.open(spec.buildUpon().setPosition(position).setLength(rangeEnd - position).build())
            if (end == Long.MAX_VALUE) {
                val header = http.responseHeaders.entries.firstOrNull { it.key.equals("Content-Range", true) }
                header?.value?.firstOrNull()?.substringAfterLast('/')?.toLongOrNull()?.let {
                    end = it
                    rangeEnd = minOf(end, rangeEnd)
                }
            }
        }
        val count = http.read(buffer, offset, minOf(length.toLong(), rangeEnd - position).toInt())
        if (count < 0) {
            if (end != Long.MAX_VALUE) throw IOException("Truncated audio range")
            return count
        }
        position += count
        return count
    }
}

/** Media3 reads synchronously on its loader thread; bound SABR read-ahead to one chunk. */
@UnstableApi
private class SabrSource(
    private val music: YouTubeMusic,
    private val stream: ExtractedStream,
    private val attestation: YouTubeAttestation,
) : BaseDataSource(true) {
    private var uri: Uri? = null
    private var chunks: kotlinx.coroutines.channels.ReceiveChannel<ByteArray>? = null
    private var data = ByteArray(0)
    private var index = 0
    private var skip = 0L
    private var remaining = -1L

    override fun getUri() = uri

    override fun open(dataSpec: DataSpec): Long {
        transferInitializing(dataSpec)
        uri = dataSpec.uri
        skip = dataSpec.position
        remaining = if (dataSpec.length >= 0) dataSpec.length else stream.contentLengthBytes?.minus(skip) ?: -1L
        chunks = music.verifiedSabr(stream, attestation)
            .buffer(1).produceIn(CoroutineScope(Dispatchers.IO))
        transferStarted(dataSpec)
        return remaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (remaining == 0L) return C.RESULT_END_OF_INPUT
        while (index == data.size) {
            val result = try {
                runBlocking { requireNotNull(chunks).receiveCatching() }
            } catch (_: InterruptedException) {
                throw java.io.InterruptedIOException("SABR read interrupted")
            }
            result.exceptionOrNull()?.let { throw IOException("SABR stream failed", it) }
            data = result.getOrNull() ?: if (remaining > 0 || skip > 0) throw IOException("Incomplete SABR stream")
                else return C.RESULT_END_OF_INPUT
            index = minOf(skip, data.size.toLong()).toInt()
            skip -= index
        }
        val count = minOf(length, data.size - index).let { if (remaining in 0 until it.toLong()) remaining.toInt() else it }
        data.copyInto(buffer, offset, index, index + count)
        index += count
        if (remaining >= 0) remaining -= count
        bytesTransferred(count)
        return count
    }

    override fun close() {
        chunks?.cancel()
        chunks = null
        data = ByteArray(0)
        index = 0
        if (uri != null) transferEnded()
        uri = null
    }
}
