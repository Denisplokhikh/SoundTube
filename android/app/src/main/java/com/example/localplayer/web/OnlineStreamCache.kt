package com.example.localplayer.web

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async

internal class OnlineStreamCache<T : Any>(
    private val scope: CoroutineScope,
    private val nowMs: () -> Long,
    private val lifetimeMs: (T) -> Long = { 120_000L },
    private val resolve: suspend (String) -> T,
) {
    private data class Key(val source: String, val url: String)
    private data class Cached<T>(val expiresAt: Long, val stream: T)
    private val lock = Any()
    private val streams = LinkedHashMap<Key, Cached<T>>(32, 0.75f, true)
    private val resolving = mutableMapOf<Key, Deferred<T>>()
    private val preparing = mutableSetOf<Key>()

    fun prepare(source: String, url: String) {
        synchronized(lock) {
            val key = Key(source, url)
            if (cached(key) != null || key in resolving || preparing.count { it.source == source } >= 2) {
                return
            }
            preparing.add(key)
            start(key)
        }
    }

    suspend fun get(source: String, url: String): T {
        val key = Key(source, url)
        val request = synchronized(lock) {
            cached(key)?.let { return it }
            resolving[key] ?: start(key)
        }
        return request.await()
    }

    private fun cached(key: Key): T? {
        val entry = streams[key] ?: return null
        if (entry.expiresAt > nowMs()) return entry.stream
        streams.remove(key)
        return null
    }

    private fun start(key: Key): Deferred<T> {
        val request = scope.async(start = CoroutineStart.LAZY) {
            try {
                val stream = resolve(key.url)
                synchronized(lock) {
                    streams[key] = Cached(nowMs() + lifetimeMs(stream).coerceIn(0L, 120_000L), stream)
                    if (streams.size > 32) streams.remove(streams.keys.first())
                }
                stream
            } finally {
                synchronized(lock) {
                    resolving.remove(key)
                    preparing.remove(key)
                }
            }
        }
        resolving[key] = request
        request.start()
        return request
    }
}
