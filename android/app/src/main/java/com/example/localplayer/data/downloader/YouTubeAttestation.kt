package com.example.localplayer.data.downloader

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import com.example.localplayer.core.AppLog
import com.metrolist.innertubex.bodyAsTextLimited
import com.metrolist.innertubex.extraction.potoken.*
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.request.*
import io.ktor.http.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import kotlin.coroutines.resume
import kotlin.io.encoding.Base64

/** Complete YouTube's page challenge in the device's own engine. No app bridge or network in JS. */
internal class YouTubeAttestation(private val context: Context) {
    private val client by lazy { HttpClient(OkHttp) { followRedirects = false; expectSuccess = true } }
    private val lock = Mutex()

    suspend fun proof(id: String, visitor: String, cookie: String?): ByteArray? = lock.withLock {
        try {
            withTimeoutOrNull(20_000) { request(id, visitor, cookie) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            // HTTP errors can include session data. Only report the failure type.
            AppLog.w("YouTube verification failed: ${failure.javaClass.simpleName}")
            null
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private suspend fun request(id: String, visitor: String, cookie: String?): ByteArray {
        val ready = CompletableDeferred<Unit>()
        var browser: WebView? = null
        try {
            val agent = withContext(Dispatchers.Main) {
                val view = WebView(context)
                browser = view
                view.settings.apply {
                    allowFileAccess = false
                    allowContentAccess = false
                    blockNetworkLoads = true
                    javaScriptEnabled = true
                }
                view.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                    override fun onPageFinished(view: WebView, url: String) { ready.complete(Unit) }
                }
                view.loadDataWithBaseURL("https://www.youtube.com/", "<!doctype html><body></body>", "text/html", "utf-8", null)
                view.settings.userAgentString
            }
            val page = client.get("https://www.youtube.com/watch") {
                parameter("v", id)
                parameter("app", "desktop")
                header(HttpHeaders.UserAgent, agent)
                header("X-Goog-Visitor-Id", visitor)
                if (cookie != null) header(HttpHeaders.Cookie, cookie)
            }.bodyAsTextLimited(4 * 1024 * 1024)
            val challenge = parseWebPageAttestationContext(page)
            val url = requireTrustedAttestationInterpreterUrl(parseAttestationInterpreterUrl(challenge.challenge))
            val script = client.get(url) { header(HttpHeaders.UserAgent, agent) }.bodyAsTextLimited(8 * 1024 * 1024)
            val data = parseAttestationChallengeData(challenge.challenge, script)
            ready.await()
            val view = checkNotNull(browser)
            val snapshot = view.runAsync("""
                window.yt = {config_: {EVENT_ID: ${JSONObject.quote(challenge.eventId)}}};
                const challenge = $data;
                new Function(challenge.interpreterJavascript.privateDoNotAccessOrElseSafeScriptWrappedValue)();
                window.signals = [];
                const noop = () => {};
                const capture = await new Promise(resolve => {
                    window[challenge.globalName].a(challenge.program, resolve, true, undefined, noop,
                        [[], []], undefined, false, Array(5).fill(noop));
                });
                return await new Promise(resolve => capture(resolve, [undefined, undefined, signals, undefined]));
            """)
            val response = client.post("https://www.youtube.com/api/jnn/v1/GenerateIT") {
                contentType(ContentType.parse("application/json+protobuf"))
                header(HttpHeaders.UserAgent, agent)
                header("x-user-agent", "grpc-web-javascript/0.1")
                header("x-goog-api-key", "AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw")
                setBody("""["O43z0dpjhgX20SCx4KAo",${JSONObject.quote(snapshot)}]""")
            }.bodyAsTextLimited(1024 * 1024)
            val integrity = parseIntegrityTokenData(response)
            val bytes = view.runAsync("""
                const sign = await signals[0](${integrity.tokenJavaScript});
                const proof = await sign(${stringToU8(id)});
                if (!(proof instanceof Uint8Array)) throw Error();
                return proof.join(",");
            """)
            return Base64.UrlSafe.decode(u8ToBase64(bytes))
        } finally {
            withContext(NonCancellable + Dispatchers.Main) { browser?.destroy() }
        }
    }

    private suspend fun WebView.runAsync(body: String): String = withContext(Dispatchers.Main) {
        suspend fun evaluate(script: String) = suspendCancellableCoroutine<String> { reply ->
            evaluateJavascript(script) { reply.resume(it ?: "null") }
        }
        evaluate("""
            window.reply = null;
            (async () => { $body })().then(value => window.reply = {value}, () => window.reply = {failed:true});
            void 0;
        """)
        var result: String
        do {
            delay(40)
            result = evaluate("window.reply")
        } while (result == "null")
        JSONObject(result).getString("value")
    }
}
