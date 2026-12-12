package com.example.localplayer.web

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class OnlineStreamCacheTest {
    @Test
    fun youtubeStreamsExpireEarlyAndAreNotSharedAcrossSessions() = runBlocking {
        var now = 0L
        var requests = 0
        val cache = OnlineStreamCache<Int>(this, { now }, lifetimeMs = { 500L }) { ++requests }
        cache.prepare("youtube:guest", "song")
        assertEquals(1, cache.get("youtube:guest", "song"))
        now = 499L
        assertEquals(1, cache.get("youtube:guest", "song"))
        assertEquals(2, cache.get("youtube:account", "song"))
        now = 500L
        assertEquals(3, cache.get("youtube:guest", "song"))
        assertEquals(2, cache.get("youtube:account", "song"))
    }

    @Test
    fun playbackSharesWarmupAndCanStartWhileOtherTracksAreResolving() = runBlocking {
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        try {
            withTimeout(5_000) {
                val started = Channel<String>(Channel.UNLIMITED)
                val slow = CompletableDeferred<Unit>()
                val cache = OnlineStreamCache(scope, { 0L }) { url ->
                    started.send(url)
                    if (url != "chosen") slow.await()
                    "$url-stream"
                }

                cache.prepare("youtube", "first")
                cache.prepare("youtube", "hovered")
                cache.prepare("youtube", "chosen")
                cache.prepare("soundcloud", "other-provider")

                assertEquals(setOf("first", "hovered", "other-provider"),
                    List(3) { started.receive() }.toSet())
                assertTrue(started.tryReceive().isFailure)

                assertEquals("chosen-stream", cache.get("youtube", "chosen"))
                assertEquals("chosen", started.receive())

                val joined = async { cache.get("youtube", "hovered") }
                slow.complete(Unit)
                assertEquals("hovered-stream", joined.await())
                assertEquals("hovered-stream", cache.get("youtube", "hovered"))
                assertTrue(started.tryReceive().isFailure)
            }
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun resolutionCanRetryAfterFailureAndCachedStreamsExpire() = runBlocking {
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        try {
            withTimeout(5_000) {
                var now = 0L
                var attempts = 0
                val cache = OnlineStreamCache(scope, { now }) {
                    attempts++
                    if (attempts == 1) throw IOException("Temporary provider failure")
                    "stream-$attempts"
                }
                assertTrue(runCatching { cache.get("youtube", "track") }.exceptionOrNull() is IOException)
                assertEquals("stream-2", cache.get("youtube", "track"))
                assertEquals("stream-2", cache.get("youtube", "track"))
                now += 120_000L
                assertEquals("stream-3", cache.get("youtube", "track"))
            }
        } finally {
            scope.cancel()
        }
    }
}
