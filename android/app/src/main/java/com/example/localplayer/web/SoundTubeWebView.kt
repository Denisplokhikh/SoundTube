package com.example.localplayer.web

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.webkit.MimeTypeMap
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException

/** Serves the bundled frontend and hands a message port to its main document. */
@SuppressLint("SetJavaScriptEnabled")
internal class SoundTubeWebView(
    context: Context,
    private val scope: CoroutineScope,
    private val api: AndroidWebApi,
    private val requestHandler: suspend (JSONObject) -> Any?,
) : WebView(context) {
    private var port: WebMessagePort? = null

    private var safeAreaScript = ""

    fun setSafeArea(top: Int, bottom: Int) {
        val script = """
            document.documentElement.style.setProperty('--safe-top', ($top / devicePixelRatio) + 'px');
            document.documentElement.style.setProperty('--safe-bottom', ($bottom / devicePixelRatio) + 'px');
        """.trimIndent()
        if (script == safeAreaScript) return
        safeAreaScript = script
        if (port != null) evaluateJavascript(script, null)
    }

    init {
        // Debugging is process-wide, including the YouTube sign-in browser.
        setWebContentsDebuggingEnabled(false)
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        // The player is a fixed full-screen UI, not a document to zoom into.
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.displayZoomControls = false
        webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                port?.close()
                port = null
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame || request.url.toString() == HOME) return false
                if (request.hasGesture() && request.url.scheme == "https") {
                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                }
                return true
            }

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val url = request.url
                if (url.scheme != "https" || url.host != HOST || url.port != -1) return null
                val path = url.path.orEmpty().removePrefix("/")
                if (path == "api/artwork") {
                    return runCatching {
                        val bytes = api.cover(url.getQueryParameter("path").orEmpty()) ?: return missing()
                        val type = java.net.URLConnection.guessContentTypeFromStream(ByteArrayInputStream(bytes))
                        WebResourceResponse(type ?: "image/jpeg", null, ByteArrayInputStream(bytes))
                    }
                        .getOrElse { missing() }
                }
                if (path.startsWith("api/") || path.split('/').any { it == ".." || it == "." }) {
                    return missing()
                }
                val asset = path.ifEmpty { "index.html" }
                val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(asset.substringAfterLast('.'))
                    ?: if (asset.endsWith(".webmanifest")) "application/manifest+json" else "application/octet-stream"
                return try {
                    WebResourceResponse(mime, "UTF-8", context.assets.open(asset))
                } catch (_: IOException) {
                    missing()
                }
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (port == null && url.substringBefore('#') == HOME) {
                    view.evaluateJavascript(safeAreaScript, null)
                    connect()
                }
            }
        }
        loadUrl(HOME)
    }

    private fun connect() {
        port?.close()
        val (nativePort, webPort) = createWebMessageChannel()
        port = nativePort
        nativePort.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(sender: WebMessagePort, message: WebMessage) {
                val request = runCatching { JSONObject(message.data.orEmpty()) }.getOrNull() ?: return
                val id = request.optInt("id", -1)
                if (id < 0 || nativePort !== port) return
                scope.launch {
                    val response = JSONObject().put("id", id)
                    try {
                        response.put("result", requestHandler(request) ?: JSONObject.NULL)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (error: Exception) {
                        response.put("error", error.message ?: "Android operation failed")
                    }
                    if (nativePort === port) nativePort.postMessage(WebMessage(response.toString()))
                }
            }
        })
        postWebMessage(WebMessage("soundtube:connect", arrayOf(webPort)), Uri.parse(ORIGIN))
    }

    fun event(name: String, data: Any) {
        val message = JSONObject().put("event", name).put("data", data)
        port?.postMessage(WebMessage(message.toString()))
    }

    override fun destroy() {
        port?.close()
        port = null
        super.destroy()
    }

    private fun missing() = WebResourceResponse(
        "text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(byteArrayOf()),
    )

    companion object {
        private const val HOST = "appassets.androidplatform.net"
        private const val ORIGIN = "https://$HOST"
        private const val HOME = "$ORIGIN/index.html"
    }
}
