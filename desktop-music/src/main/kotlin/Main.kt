// Desktop YouTube Music helper for SoundTube.
// Session, PoToken and stream extraction stack adapted from Metrolist (DesktopTokenProvider,
// InnerTubeX) and LiMusic (orchestrator/session model), both GPL-3.0.
import com.metrolist.innertubex.InnerTube
import com.metrolist.innertubex.cipher.*
import com.metrolist.innertubex.extraction.*
import com.metrolist.innertubex.extraction.PoTokenResult
import com.metrolist.innertubex.extraction.TokenProvider
import com.metrolist.innertubex.extraction.TokenProviderCapabilities
import com.metrolist.innertubex.extraction.strategy.PoTokenProviderKind
import com.metrolist.innertubex.sabr.ExperimentalSabrApi
import com.metrolist.innertubex.sabr.SabrAudioStream
import io.ktor.client.*
import io.ktor.client.engine.okhttp.*
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.*
import io.ktor.client.plugins.observer.ResponseObserver
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.serialization.kotlinx.json.*
import io.ktor.utils.io.readAvailable
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import java.io.File
import java.io.FileOutputStream
import java.net.URI
import java.net.http.HttpClient as JavaHttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.time.Duration
import java.util.concurrent.TimeUnit

private data class SessionData(
    val cookie: String?,
    val visitorData: String?,
    val dataSyncId: String?,
    val authUser: String,
    val generation: Long,
)

private fun parseSession(element: JsonElement?): SessionData? {
    if (element == null || element is JsonNull) return null
    if (element is JsonPrimitive) {
        val value = element.contentOrNull?.takeIf { it.isNotBlank() } ?: return null
        return SessionData(value, null, null, "0", 0)
    }
    val obj = element as? JsonObject ?: return null
    fun text(name: String): String? = (obj[name] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
    val cookie = text("cookie")
    if (cookie == null && obj.isEmpty()) return null
    return SessionData(
        cookie = cookie,
        visitorData = text("visitorData"),
        dataSyncId = text("dataSyncId"),
        authUser = text("authUser") ?: "0",
        generation = (obj["generation"] as? JsonPrimitive)?.contentOrNull?.toLongOrNull() ?: 0,
    )
}

/**
 * Host TokenProvider backed by bgutil-ytdlp-pot-provider-rs, the same pinned sidecar
 * Metrolist desktop uses. The sidecar is downloaded on demand, started on loopback and
 * asked for a session (visitorData) and a per-video streaming token.
 */
private class SidecarTokenProvider(
    private val http: HttpClient,
    private val dataDir: File,
) : TokenProvider {
    override val capabilities: TokenProviderCapabilities =
        TokenProviderCapabilities(providers = setOf(PoTokenProviderKind.WEB_BOTGUARD))

    private companion object {
        const val REPOSITORY = "jim60105/bgutil-ytdlp-pot-provider-rs"
        const val VERSION = "v0.8.1"
        const val DEFAULT_URL = "http://127.0.0.1:4416"
        const val TOKEN_CACHE_TTL_MS = 10 * 60 * 1000L
        const val FAILURE_COOLDOWN_MS = 20 * 1000L
        const val MAX_DOWNLOAD_BYTES = 64L * 1024 * 1024
        const val DOWNLOAD_TIMEOUT_MINUTES = 5L
        const val STARTUP_TIMEOUT_MS = 10_000L
        val JSON = Json { ignoreUnknownKeys = true }
    }

    private data class CachedToken(val result: PoTokenResult, val expiresAtMs: Long)

    private data class BinarySpec(
        val assetName: String,
        val sha256: String,
        val fileName: String,
    )

    private val configuredUrl =
        System.getenv("SOUNDTUBE_POT_PROVIDER_URL")?.takeIf { it.isNotBlank() }
            ?: System.getenv("INNERTUBE_PO_TOKEN_PROVIDER_URL")?.takeIf { it.isNotBlank() }
    private val managed = configuredUrl == null
    private val baseUrl = (configuredUrl ?: DEFAULT_URL).trimEnd('/')
    private val port = URI.create(baseUrl).port.takeIf { it > 0 } ?: 4416
    private val mutex = Mutex()
    private val javaHttp = JavaHttpClient.newBuilder().followRedirects(JavaHttpClient.Redirect.NORMAL).build()

    @Volatile
    private var process: Process? = null
    @Volatile
    private var startedByUs = false
    @Volatile
    private var preparing = false
    private var failureAt = 0L
    private var cacheVisitor: String? = null
    private var cacheCookie: String? = null
    private var playerToken: String? = null
    private var playerExpiresAt = 0L
    private val tokenCache = LinkedHashMap<String, CachedToken>()

    init {
        Runtime.getRuntime().addShutdownHook(Thread {
            if (startedByUs) process?.let { if (it.isAlive) it.destroyForcibly() }
        })
    }

    override suspend fun getPoToken(videoId: String, visitorData: String, cookie: String?): PoTokenResult? {
        if (visitorData.isBlank()) return null
        if (preparing) return null
        if (System.currentTimeMillis() - failureAt < FAILURE_COOLDOWN_MS) return null
        return withContext(Dispatchers.IO) {
            mutex.withLock {
                val now = System.currentTimeMillis()
                if (cacheVisitor != visitorData || cacheCookie != cookie) {
                    tokenCache.clear()
                    playerToken = null
                    playerExpiresAt = 0L
                    cacheVisitor = visitorData
                    cacheCookie = cookie
                }
                tokenCache.entries.removeAll { it.value.expiresAtMs <= now }
                tokenCache[videoId]?.let { return@withLock it.result }
                try {
                    if (!ensureRunning()) {
                        failureAt = now
                        return@withLock null
                    }
                    val session = if (playerToken != null && playerExpiresAt > now) {
                        playerToken!!
                    } else {
                        requestToken(visitorData).also {
                            playerToken = it
                            playerExpiresAt = now + TOKEN_CACHE_TTL_MS
                        }
                    }
                    val streaming = requestToken(videoId)
                    val result = PoTokenResult(
                        playerRequestToken = session,
                        streamingDataToken = streaming,
                        visitorData = visitorData,
                    )
                    tokenCache[videoId] = CachedToken(result, now + TOKEN_CACHE_TTL_MS)
                    while (tokenCache.size > 32) tokenCache.remove(tokenCache.keys.first())
                    result
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    failureAt = System.currentTimeMillis()
                    null
                }
            }
        }
    }

    private suspend fun requestToken(contentBinding: String): String {
        val body = buildJsonObject { put("content_binding", contentBinding) }.toString()
        val response = http.post("$baseUrl/get_pot") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        if (!response.status.isSuccess()) {
            error("PO token provider HTTP ${response.status.value}")
        }
        val parsed = JSON.parseToJsonElement(response.bodyAsText()).jsonObject
        val token = (parsed["poToken"] as? JsonPrimitive)?.contentOrNull.orEmpty()
        val binding = (parsed["contentBinding"] as? JsonPrimitive)?.contentOrNull.orEmpty()
        if (token.isBlank()) error("empty PO token")
        if (binding.isNotBlank() && binding != contentBinding) {
            error("PO token content binding mismatch")
        }
        return token
    }

    private fun ping(): Boolean = try {
        val request = HttpRequest.newBuilder(URI.create("$baseUrl/ping"))
            .timeout(Duration.ofMillis(1500))
            .GET()
            .build()
        javaHttp.send(request, HttpResponse.BodyHandlers.discarding()).statusCode() in 200..299
    } catch (_: Exception) {
        false
    }

    private suspend fun ensureRunning(): Boolean {
        if (ping()) return true
        if (!managed) return false
        val existing = process
        if (existing != null && existing.isAlive) {
            return awaitStarted(existing)
        }
        val binary = locateBinary() ?: return false
        return try {
            val builder = ProcessBuilder(binary, "server", "--host", "127.0.0.1", "--port", port.toString())
            builder.redirectErrorStream(true)
            builder.redirectOutput(ProcessBuilder.Redirect.DISCARD)
            val launched = builder.start()
            process = launched
            startedByUs = true
            awaitStarted(launched)
        } catch (_: Exception) {
            process = null
            false
        }
    }

    private suspend fun awaitStarted(launched: Process): Boolean {
        val deadline = System.currentTimeMillis() + STARTUP_TIMEOUT_MS
        while (System.currentTimeMillis() < deadline) {
            if (ping()) return true
            if (!launched.isAlive) return false
            delay(150)
        }
        if (startedByUs && launched.isAlive) launched.destroyForcibly()
        if (process === launched) process = null
        return false
    }

    private fun locateBinary(): String? {
        val spec = binarySpec() ?: return null
        val dir = File(dataDir, "bgutil-pot-provider")
        val target = File(dir, spec.fileName)
        if (isNativeBinary(target) && sha256(target) == spec.sha256) {
            if (target.setExecutable(true) || target.canExecute()) return target.absolutePath
        }
        return try {
            dir.mkdirs()
            val temp = File(dir, spec.fileName + ".download")
            temp.delete()
            download(spec.assetName, temp)
            check(temp.length() in 1..MAX_DOWNLOAD_BYTES) { "bad sidecar size" }
            check(sha256(temp) == spec.sha256) { "sidecar checksum mismatch" }
            check(isNativeBinary(temp)) { "sidecar is not executable" }
            Files.move(
                temp.toPath(), target.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
            )
            temp.delete()
            if (!target.setExecutable(true) && !target.canExecute()) return null
            target.absolutePath
        } catch (_: Exception) {
            null
        }
    }

    private fun download(assetName: String, destination: File) {
        val url = "https://github.com/$REPOSITORY/releases/download/$VERSION/$assetName"
        val request = HttpRequest.newBuilder(URI.create(url))
            .timeout(Duration.ofMinutes(DOWNLOAD_TIMEOUT_MINUTES))
            .GET()
            .build()
        val response = javaHttp.send(request, HttpResponse.BodyHandlers.ofInputStream())
        check(response.statusCode() in 200..299) { "download HTTP ${response.statusCode()}" }
        response.body().use { input ->
            FileOutputStream(destination).use { output ->
                val buffer = ByteArray(64 * 1024)
                var total = 0L
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    total += read
                    check(total <= MAX_DOWNLOAD_BYTES) { "sidecar too large" }
                    output.write(buffer, 0, read)
                }
                check(total > 0) { "empty sidecar" }
            }
        }
    }

    private fun binarySpec(): BinarySpec? {
        val os = System.getProperty("os.name").lowercase()
        val arch = System.getProperty("os.arch").lowercase()
        val arm64 = arch.contains("aarch64") || arch.contains("arm64")
        val x64 = arch.contains("amd64") || arch.contains("x86_64") || arch == "x64"
        return when {
            os.contains("win") && x64 -> BinarySpec(
                "bgutil-pot-windows-x86_64.exe",
                "25d6b05c79176aa792454c3d1727922ca47e56cf11cb1e866615d751819b14a0",
                "bgutil-ytdlp-pot-provider-rs.exe",
            )
            os.contains("linux") && x64 -> BinarySpec(
                "bgutil-pot-linux-x86_64",
                "e7c264a574fa2705b6e5dc62283a8a4e80130f27b9d7e9df44e6b09aa6151a87",
                "bgutil-ytdlp-pot-provider-rs",
            )
            os.contains("linux") && arm64 -> BinarySpec(
                "bgutil-pot-linux-aarch64",
                "4f4a1f681dba45e695e1c14d314517da180a1fd374afd09d634fd80ef6d0284b",
                "bgutil-ytdlp-pot-provider-rs",
            )
            else -> null
        }
    }

    private fun isNativeBinary(file: File): Boolean {
        if (!file.isFile || file.length() < 4) return false
        return runCatching {
            file.inputStream().use { input ->
                val h = ByteArray(4)
                if (input.read(h) != 4) return false
                (h[0].toInt() == 0x7F && h[1].toInt() == 'E'.code && h[2].toInt() == 'L'.code && h[3].toInt() == 'F'.code) ||
                    (h[0].toInt() == 0xCF && h[1].toInt() == 0xFA && h[2].toInt() == 0xED && h[3].toInt() == 0xFE) ||
                    (h[0].toInt() == 0xFE && h[1].toInt() == 0xED && h[2].toInt() == 0xFA && h[3].toInt() == 0xCE) ||
                    (h[0].toInt() == 'M'.code && h[1].toInt() == 'Z'.code)
            }
        }.getOrDefault(false)
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    override suspend fun prewarm(cookie: String?) {
        if (preparing) return
        preparing = true
        try {
            withContext(Dispatchers.IO) {
                mutex.withLock {
                    if (!ping()) {
                        val ok = runCatching { ensureRunning() }.getOrDefault(false)
                        if (!ok) failureAt = System.currentTimeMillis()
                    }
                }
            }
        } finally {
            preparing = false
        }
    }

    override suspend fun invalidateAttestation() {
        mutex.withLock {
            tokenCache.clear()
            playerToken = null
            playerExpiresAt = 0L
            failureAt = 0L
        }
    }

    override suspend fun close() {
        withContext(Dispatchers.IO) {
            mutex.withLock {
                tokenCache.clear()
                val active = process
                if (startedByUs && active != null && active.isAlive) {
                    active.destroyForcibly()
                    runCatching { active.waitFor(1, TimeUnit.SECONDS) }
                }
                process = null
                startedByUs = false
            }
        }
    }
}

/**
 * Absorbs `Set-Cookie` rotations from InnerTube responses into the stored web session.
 * Google rotates `__Secure-*SIDTS` on ordinary authenticated responses; persisting the
 * merged jar (through the local sidecar, same-account updates do not restart playback)
 * keeps the snapshot in youtube_session.json alive, as LiMusic's transport does.
 */
private class CookieRotator(
    private val http: HttpClient,
    private val port: Int,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private val signal = Channel<Unit>(Channel.CONFLATED)
    private var currentCookie: String? = null
    private var lastSentCookie: String? = null
    private var lastSentAt = 0L

    init {
        if (port > 0) {
            scope.launch {
                for (ignored in signal) {
                    delay(300)
                    val wait = 5_000L - (System.currentTimeMillis() - lastSentAt)
                    if (wait > 0) delay(wait)
                    val toSend = synchronized(lock) {
                        val current = currentCookie
                        if (current != null && current != lastSentCookie) {
                            lastSentCookie = current
                            lastSentAt = System.currentTimeMillis()
                            current
                        } else null
                    } ?: continue
                    val response = runCatching {
                        val body = buildJsonObject { put("cookie", toSend) }.toString()
                        http.post("http://127.0.0.1:$port/api/music/youtube-session/refresh") {
                            header("X-SoundTube", "desktop")
                            header("Origin", "http://127.0.0.1:$port")
                            contentType(ContentType.Application.Json)
                            setBody(body)
                        }
                    }.getOrNull()
                    val status = response?.status?.value ?: 0
                    if (response != null) runCatching { response.bodyAsText() }
                    val accepted = status in 200..299
                    synchronized(lock) {
                        // Rejections (401/409) must not be retried forever; transient failures
                        // stay unacknowledged so the next real rotation can resend the jar.
                        if (accepted || status == 401 || status == 409) lastSentCookie = toSend
                    }
                    // If another rotation arrived during a successful send, process the latest jar.
                    val pending = accepted && synchronized(lock) {
                        currentCookie != null && currentCookie != lastSentCookie
                    }
                    if (pending) signal.trySend(Unit)
                }
            }
        }
    }

    companion object {
        private val COOKIE_NAME = Regex("[A-Za-z0-9_.-]+")

        private fun validValue(value: String): Boolean =
            value.isNotEmpty() && value.all { it.code in 0x21..0x7e && it != ';' && it != ',' }

        private fun sapisid(cookie: String): String? {
            for (part in cookie.split(";")) {
                val pair = part.trim()
                val index = pair.indexOf('=')
                if (index <= 0) continue
                val name = pair.substring(0, index).trim()
                if (name == "SAPISID" || name == "__Secure-3PAPISID" || name == "__Secure-1PAPISID") {
                    val value = pair.substring(index + 1).trim()
                    if (value.isNotEmpty()) return value
                }
            }
            return null
        }

        fun merge(current: String, setCookies: List<String>): String? {
            if (setCookies.isEmpty()) return null
            val originalSapisid = sapisid(current)
            val jar = LinkedHashMap<String, String>()
            for (part in current.split(";")) {
                val pair = part.trim()
                val index = pair.indexOf('=')
                if (index <= 0) continue
                val name = pair.substring(0, index).trim()
                val value = pair.substring(index + 1).trim()
                if (COOKIE_NAME.matches(name) && validValue(value)) jar[name] = value
            }
            var changed = false
            for (line in setCookies) {
                val parts = line.split(";")
                val pair = parts.firstOrNull()?.trim().orEmpty()
                val index = pair.indexOf('=')
                if (index <= 0) continue
                val name = pair.substring(0, index).trim()
                val value = pair.substring(index + 1).trim()
                if (!COOKIE_NAME.matches(name) || !validValue(value)) continue
                val domain = parts.drop(1).map { it.trim() }
                    .firstOrNull { it.startsWith("Domain=", ignoreCase = true) }
                    ?.substringAfter('=')?.trim()?.trimStart('.')?.lowercase()
                if (domain != null && domain != "youtube.com" && !domain.endsWith(".youtube.com")) continue
                if (jar[name] != value) {
                    jar[name] = value
                    changed = true
                }
            }
            if (!changed) return null
            val merged = jar.entries.joinToString("; ") { "${it.key}=${it.value}" }
            // A response can never silently switch the Google account identity.
            val mergedSapisid = sapisid(merged)
            if (originalSapisid != null && mergedSapisid != originalSapisid) return null
            return merged
        }
    }

    fun setSession(cookie: String?) {
        val value = cookie?.takeIf { it.isNotBlank() }
        synchronized(lock) {
            if (currentCookie != value) {
                currentCookie = value
                if (value == null) lastSentCookie = null
            }
        }
    }

    fun observe(setCookies: List<String>) {
        if (setCookies.isEmpty() || port <= 0) return
        val changed = synchronized(lock) {
            val current = currentCookie ?: return
            val merged = merge(current, setCookies) ?: return
            currentCookie = merged
            merged != lastSentCookie
        }
        if (changed) signal.trySend(Unit)
    }

    fun close() {
        signal.close()
        scope.cancel()
    }
}

private class Helper(
    private val api: InnerTube,
    private val extractor: InnerTubeExtractor,
    private val tokens: SidecarTokenProvider,
    private val rotator: CookieRotator,
) {
    private var appliedKey: String? = null
    private var prewarmed = false
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    suspend fun applySession(session: SessionData?) {
        val cookie = session?.cookie?.takeIf { it.isNotBlank() }
        val visitor = session?.visitorData?.takeIf { it.isNotBlank() }
        val dataSyncId = session?.dataSyncId?.takeIf { it.isNotBlank() }
        val authUser = session?.authUser?.takeIf { it.matches(Regex("[0-9]{1,4}")) } ?: "0"
        val key = listOf(cookie.orEmpty(), visitor.orEmpty(), dataSyncId.orEmpty(), authUser, session?.generation?.toString() ?: "0")
            .joinToString("\u0000")
        rotator.setSession(cookie)
        if (key != appliedKey) {
            api.replaceSession(cookie, visitor, dataSyncId, authUser, useLoginForBrowse = cookie != null)
            appliedKey = key
        }
        if (api.visitorData.isNullOrBlank()) {
            val fresh = withTimeoutOrNull(8000) { api.fetchFreshVisitorData() }
            if (!fresh.isNullOrBlank()) api.visitorData = fresh
        }
        if (!prewarmed) {
            prewarmed = true
            scope.launch {
                runCatching { extractor.prewarm() }
                runCatching { tokens.prewarm(cookie) }
            }
        }
    }

    suspend fun extract(
        videoId: String,
        hints: ContentHints,
        cookiePresent: Boolean,
    ): ExtractedStream {
        var lastError: Throwable? = null
        try {
            extractor.extract(videoId, hints, audioQuality = AudioQuality.HIGH)?.let { return it }
        } catch (e: CancellationException) {
            throw e
        } catch (e: StreamResolveException) {
            if (e.reason == StreamResolveException.Reason.AGE_RESTRICTED) throw e
            lastError = e
        } catch (e: Exception) {
            lastError = e
        }
        if (cookiePresent) {
            val authenticatedHints = ContentHints(
                isUploaded = true,
                sabrFirst = hints.sabrFirst,
            ).withStreamCapabilities(allowHls = hints.allowHls, allowSabr = hints.allowSabr)
            try {
                extractor.extract(videoId, authenticatedHints, audioQuality = AudioQuality.HIGH)?.let { return it }
            } catch (e: CancellationException) {
                throw e
            } catch (e: StreamResolveException) {
                if (e.reason == StreamResolveException.Reason.AGE_RESTRICTED) throw e
                lastError = e
            } catch (e: Exception) {
                lastError = e
            }
        }
        throw lastError ?: StreamResolveException(StreamResolveException.Reason.NO_PLAYABLE_STREAM, "No playable stream")
    }

    fun close() {
        scope.cancel()
    }
}

private fun errorCode(error: Throwable?): String = when (error) {
    is TimeoutCancellationException -> "timeout"
    is StreamResolveException -> when (error.reason) {
        StreamResolveException.Reason.AGE_RESTRICTED -> "age_restricted"
        StreamResolveException.Reason.NETWORK -> "network"
        StreamResolveException.Reason.NO_PLAYABLE_STREAM -> "no_stream"
        StreamResolveException.Reason.UNAVAILABLE -> "unavailable"
        StreamResolveException.Reason.NO_MUSIC_VIDEO -> "unavailable"
        StreamResolveException.Reason.EXPLICIT_UNSUPPORTED -> "unavailable"
        else -> "error"
    }
    else -> "error"
}

private val VIDEO_ID = Regex("[A-Za-z0-9_-]{11}")
private val JSON = Json { ignoreUnknownKeys = true }

@OptIn(ExperimentalSabrApi::class)
fun main(args: Array<String>): Unit = runBlocking {
    val rotatorRef = java.util.concurrent.atomic.AtomicReference<CookieRotator?>(null)
    val http = HttpClient(OkHttp) {
        install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true }) }
        install(HttpTimeout) {
            connectTimeoutMillis = 15_000
            requestTimeoutMillis = 60_000
            socketTimeoutMillis = 60_000
        }
        install(ResponseObserver) {
            onResponse { response ->
                if (response.call.request.url.host == "music.youtube.com") {
                    val cookies = response.headers.getAll(HttpHeaders.SetCookie)
                    if (!cookies.isNullOrEmpty()) rotatorRef.get()?.observe(cookies)
                }
            }
        }
    }
    val sidecarPort = System.getProperty("music.sidecar.port")?.toIntOrNull() ?: 0
    val rotator = CookieRotator(http, sidecarPort)
    rotatorRef.set(rotator)
    val api = InnerTube(http)
    val config = RemotePlayerConfigStore(http, PlayerConfigRepository.disabled())
    val cipher = YouTubeCipherService(http, config)
    val dataDir = File(
        System.getProperty("music.data.dir")
            ?: System.getenv("MELODOWN_DATA_DIR")
            ?: File(System.getProperty("user.home"), ".soundtube").path,
    )
    val tokens = SidecarTokenProvider(http, dataDir)
    val extractor = InnerTubeExtractor(
        YtConfigParserImpl(http, api, config, cipherService = cipher),
        cipher,
        api,
        tokenProvider = tokens,
    )
    val helper = Helper(api, extractor, tokens, rotator)
    val warmScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    // Start the PO token sidecar (and its one-time download) off the first-track path.
    warmScope.launch { runCatching { tokens.prewarm(null) } }
    val reader = System.`in`.bufferedReader()

    fun parseRequest(line: String): Triple<JsonObject, String, SessionData?> {
        val obj = JSON.parseToJsonElement(line).jsonObject
        val id = obj.getValue("id").jsonPrimitive.content
        require(VIDEO_ID.matches(id)) { "Invalid video id" }
        return Triple(obj, id, parseSession(obj["session"]))
    }

    if (args.isNotEmpty() && args[0] == "sabr") {
        // One-shot streaming mode: emit MIME line then raw audio bytes on stdout.
        val line = reader.readLine()
        if (line != null) {
            try {
                val (obj, id, session) = parseRequest(line)
                val startMs = (obj["startMs"] as? JsonPrimitive)?.contentOrNull?.toLongOrNull() ?: 0L
                withTimeout(20_000) { helper.applySession(session) }
                val hints = ContentHints(sabrFirst = true).withStreamCapabilities(allowHls = false, allowSabr = true)
                val audio = withTimeout(16_000) {
                    helper.extract(id, hints, cookiePresent = session?.cookie?.isNotBlank() == true)
                }
                val bootstrap = audio.sabrBootstrap
                if (bootstrap != null) {
                    val stream = SabrAudioStream(
                        httpClient = http,
                        bootstrap = bootstrap,
                        initialPlayerTimeMs = startMs.coerceAtLeast(0L),
                    )
                    println(audio.mimeType?.substringBefore(';') ?: "audio/webm")
                    System.out.flush()
                    stream.bytes().collect { data ->
                        System.out.write(data)
                        System.out.flush()
                        if (System.out.checkError()) error("Closed")
                    }
                } else if (audio.audioUrl.startsWith("https://") && startMs <= 0L) {
                    // Extraction fell back to a direct URL: pipe it so playback still starts.
                    println(audio.mimeType?.substringBefore(';') ?: "audio/mp4")
                    System.out.flush()
                    http.prepareGet(audio.audioUrl) {
                        audio.headers.forEach { (key, value) -> header(key, value) }
                    }.execute { response ->
                        val channel = response.bodyAsChannel()
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = channel.readAvailable(buffer, 0, buffer.size)
                            if (read < 0) break
                            if (read == 0) continue
                            System.out.write(buffer, 0, read)
                            System.out.flush()
                            if (System.out.checkError()) error("Closed")
                        }
                    }
                } else {
                    kotlin.system.exitProcess(1)
                }
            } catch (_: Exception) {
                kotlin.system.exitProcess(1)
            }
        }
        kotlin.system.exitProcess(0)
    }

    println("READY")
    System.out.flush()
    while (true) {
        val line = reader.readLine() ?: break
        if (line.isBlank()) continue
        val request = runCatching { parseRequest(line) }
        val (_, id, session) = request.getOrElse {
            println(buildJsonObject { put("error", "invalid_request") }.toString())
            System.out.flush()
            continue
        }
        var payload: JsonObject? = null
        var failure: Throwable? = null
        try {
            payload = withTimeout(22_000) {
                helper.applySession(session)
                val hints = ContentHints().withStreamCapabilities(allowHls = true, allowSabr = false)
                val audio = helper.extract(id, hints, cookiePresent = session?.cookie?.isNotBlank() == true)
                if (audio.sabrBootstrap != null && audio.audioUrl.startsWith("sabr://")) {
                    // Direct resolve does not stream SABR; let the SABR process handle this track.
                    buildJsonObject { put("error", "sabr_only") }
                } else if (!audio.audioUrl.startsWith("https://")) {
                    buildJsonObject { put("error", "unavailable") }
                } else {
                    buildJsonObject {
                        put("url", audio.audioUrl)
                        put(
                            "protocol",
                            if (audio.mimeType.equals("application/x-mpegURL", true)) "m3u8" else "https",
                        )
                        putJsonObject("http_headers") {
                            audio.headers.forEach { (key, value) ->
                                if (key.lowercase() in setOf(
                                        "user-agent", "referer", "origin", "accept", "accept-language",
                                    )
                                ) {
                                    put(key, value)
                                }
                            }
                        }
                        put("client", audio.clientName)
                        put("itag", audio.itag)
                        audio.contentLengthBytes?.let { put("content_length", it) }
                        audio.mimeType?.let { put("mime_type", it) }
                        audio.expiresAt?.let { put("expires_at", it.toEpochMilliseconds() / 1000) }
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            failure = e
        }
        val result = payload ?: buildJsonObject {
            put("error", errorCode(failure))
            failure?.message?.take(240)?.let { put("detail", it) }
        }
        println(result.toString())
        System.out.flush()
    }
    warmScope.cancel()
    helper.close()
    rotator.close()
    runCatching { tokens.close() }
    http.close()
    kotlin.system.exitProcess(0)
}
