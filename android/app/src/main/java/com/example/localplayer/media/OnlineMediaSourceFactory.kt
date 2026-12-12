package com.example.localplayer.media

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.drm.DrmSessionManagerProvider
import androidx.media3.exoplayer.source.CompositeMediaSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId
import androidx.media3.exoplayer.upstream.Allocator
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import com.example.localplayer.web.AndroidOnlineMusic
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.launch
import java.io.IOException

/** Resolves an online item when Media3 prepares it, including after the activity closes. */
@UnstableApi
internal class OnlineMediaSourceFactory(
    context: Context,
    private val online: AndroidOnlineMusic,
    private val audio: YouTubeAudio,
) : MediaSource.Factory {
    private val local = DefaultMediaSourceFactory(context)
    private var drmProvider: DrmSessionManagerProvider? = null
    private var errorPolicy: LoadErrorHandlingPolicy? = null

    override fun createMediaSource(mediaItem: MediaItem): MediaSource {
        val uri = mediaItem.localConfiguration?.uri
        if (uri?.scheme != "soundtube") return local.createMediaSource(mediaItem)
        val parts = uri.pathSegments
        require(uri.host == "online" && parts.size == 2)
        return OnlineMediaSource(mediaItem) {
            if (parts[0] == "youtube") {
                val yt = online.youtubeStream(parts[1])
                val factory = DefaultMediaSourceFactory(audio.factory(yt))
                errorPolicy?.let(factory::setLoadErrorHandlingPolicy)
                return@OnlineMediaSource factory.createMediaSource(mediaItem.buildUpon()
                    .setUri(yt.playbackUri).setMimeType(if (yt.isHls) MimeTypes.APPLICATION_M3U8 else null).build())
            }
            val stream = online.resolveStream(parts[0], parts[1], mediaItem.requestMetadata.mediaUri?.toString())
            val http = DefaultHttpDataSource.Factory().setDefaultRequestProperties(stream.headers)
            val factory = DefaultMediaSourceFactory(http)
            drmProvider?.let(factory::setDrmSessionManagerProvider)
            errorPolicy?.let(factory::setLoadErrorHandlingPolicy)
            factory.createMediaSource(mediaItem.buildUpon().setUri(stream.url)
                .setMimeType(if (stream.isHls) MimeTypes.APPLICATION_M3U8 else null).build())
        }
    }

    override fun getSupportedTypes(): IntArray = local.supportedTypes

    override fun setDrmSessionManagerProvider(provider: DrmSessionManagerProvider): MediaSource.Factory {
        drmProvider = provider
        local.setDrmSessionManagerProvider(provider)
        return this
    }

    override fun setLoadErrorHandlingPolicy(policy: LoadErrorHandlingPolicy): MediaSource.Factory {
        errorPolicy = policy
        local.setLoadErrorHandlingPolicy(policy)
        return this
    }
}

@UnstableApi
private class OnlineMediaSource(
    private val item: MediaItem,
    private val resolve: suspend () -> MediaSource,
) : CompositeMediaSource<Unit>() {
    private var source: MediaSource? = null
    private var resolution: Job? = null
    private var failure: IOException? = null

    override fun getMediaItem() = item

    override fun prepareSourceInternal(mediaTransferListener: TransferListener?) {
        super.prepareSourceInternal(mediaTransferListener)
        val playbackThread = Handler(requireNotNull(Looper.myLooper())).asCoroutineDispatcher()
        resolution = CoroutineScope(playbackThread).launch {
            try {
                val resolved = resolve()
                source = resolved
                prepareChildSource(Unit, resolved)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                failure = IOException(error.message ?: "Audio stream unavailable", error)
            }
        }
    }

    override fun maybeThrowSourceInfoRefreshError() {
        failure?.let { throw it }
        super.maybeThrowSourceInfoRefreshError()
    }

    override fun onChildSourceInfoRefreshed(id: Unit, mediaSource: MediaSource, timeline: Timeline) {
        refreshSourceInfo(timeline)
    }

    override fun createPeriod(id: MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod =
        checkNotNull(source).createPeriod(id, allocator, startPositionUs)

    override fun releasePeriod(mediaPeriod: MediaPeriod) {
        checkNotNull(source).releasePeriod(mediaPeriod)
    }

    override fun releaseSourceInternal() {
        resolution?.cancel()
        resolution = null
        super.releaseSourceInternal()
        source = null
        failure = null
    }
}
