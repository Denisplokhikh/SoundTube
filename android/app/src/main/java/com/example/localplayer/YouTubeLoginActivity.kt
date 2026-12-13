package com.example.localplayer

import android.annotation.SuppressLint
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import com.example.localplayer.data.downloader.YouTubeMusic
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import android.view.View
import javax.inject.Inject

/** Dedicated browser with no SoundTube message port or JavaScript interfaces. */
@AndroidEntryPoint
class YouTubeLoginActivity : ComponentActivity() {
    @Inject lateinit var music: YouTubeMusic
    private lateinit var browser: WebView
    private lateinit var done: Button
    private var polling: Job? = null
    private var checking = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
        }
        ViewCompat.setOnApplyWindowInsetsListener(layout) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        done = Button(this).apply {
            setText(R.string.youtube_confirm)
            visibility = View.GONE
            setOnClickListener { checkLogin(manual = true) }
        }
        browser = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            isSaveEnabled = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    request.isForMainFrame && !trusted(request.url)

                override fun onPageFinished(view: WebView, url: String) {
                    if (Uri.parse(url).host == "music.youtube.com" && !sessionCookie().isNullOrBlank()) checkLogin()
                }
            }
        }
        layout.addView(browser, LinearLayout.LayoutParams(-1, 0, 1f))
        layout.addView(done)
        setContentView(layout)
        browser.loadUrl("https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmusic.youtube.com")
    }

    private fun trusted(uri: Uri) = uri.scheme == "https" && uri.port in listOf(-1, 443) &&
        uri.host in setOf("accounts.google.com", "accounts.youtube.com", "consent.google.com",
            "consent.youtube.com", "www.youtube.com", "music.youtube.com", "myaccount.google.com")

    override fun onResume() {
        super.onResume()
        polling = lifecycleScope.launch {
            repeat(60) {
                checkLogin()
                delay(2000)
            }
            if (!checking) done.visibility = View.VISIBLE
        }
    }

    override fun onPause() {
        polling?.cancel()
        super.onPause()
    }

    private fun checkLogin(manual: Boolean = false) {
        if (checking || isFinishing) return
        val cookie = sessionCookie()
        if (cookie.isNullOrBlank() || (!manual && !cookie.contains("SAPISID=") && !cookie.contains("PAPISID="))) {
            if (manual) Toast.makeText(this, R.string.youtube_login_failed, Toast.LENGTH_LONG).show()
            return
        }
        checking = true
        done.visibility = View.VISIBLE
        done.setText(R.string.youtube_checking)
        done.isEnabled = false
        lifecycleScope.launch {
            val valid = try {
                withTimeoutOrNull(12_000) { music.verifySession(cookie) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            if (isFinishing) return@launch
            checking = false
            if (valid != null) {
                CookieManager.getInstance().flush()
                music.setSession(cookie)
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().clear().putBoolean(CONNECTED, true)
                    .putString("name", valid.name).putString("handle", valid.handle)
                    .putString("photo", valid.photo).apply()
                setResult(RESULT_OK)
                finish()
            } else {
                done.isEnabled = true
                done.setText(R.string.youtube_confirm)
                if (manual) Toast.makeText(this@YouTubeLoginActivity, R.string.youtube_login_failed, Toast.LENGTH_LONG).show()
            }
        }
    }

    override fun onDestroy() {
        browser.stopLoading()
        (browser.parent as? LinearLayout)?.removeView(browser)
        browser.destroy()
        super.onDestroy()
    }

    companion object {
        const val PREFS = "youtube_session"
        const val CONNECTED = "connected"
        fun sessionCookie(): String? = CookieManager.getInstance().getCookie("https://music.youtube.com")
    }
}
