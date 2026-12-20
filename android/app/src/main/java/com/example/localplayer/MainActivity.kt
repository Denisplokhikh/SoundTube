package com.example.localplayer

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.ValueCallback
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.core.content.FileProvider
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import com.example.localplayer.core.i18n.AppLocale
import com.example.localplayer.data.downloader.YouTubeMusic
import com.example.localplayer.data.update.AppUpdater
import com.example.localplayer.ui.player.PlayerViewModel
import com.example.localplayer.ui.screens.downloads.DownloadsViewModel
import com.example.localplayer.web.AndroidWebApi
import com.example.localplayer.web.SoundTubeWebView
import com.example.localplayer.web.WebExports
import dagger.hilt.android.AndroidEntryPoint
import com.example.localplayer.sound.YouTubeLibrary
import com.example.localplayer.sound.YouTubeSyncWorker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    private val downloadsViewModel: DownloadsViewModel by viewModels()
    private val playerViewModel: PlayerViewModel by viewModels()

    @Inject internal lateinit var webApi: AndroidWebApi
    @Inject internal lateinit var appUpdater: AppUpdater
    @Inject lateinit var music: YouTubeMusic
    @Inject internal lateinit var youtubeLibrary: YouTubeLibrary
    private var syncJob: Job? = null
    private var syncing = false
    private var syncFailed = false
    private var imported = 0
    private val youtubeLogin = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (music.signedIn) {
            YouTubeSyncWorker.schedule(this)
            syncYouTube(afterLogin = true)
        } else web.event("youtube-session", youtubeState())
    }

    private fun youtubeState(reload: Boolean = false): JSONObject {
        val prefs = getSharedPreferences(YouTubeLoginActivity.PREFS, MODE_PRIVATE)
        return JSONObject().put("connected", music.signedIn).put("reload", reload).apply {
            if (music.signedIn) {
                put("name", prefs.getString("name", null))
                put("handle", prefs.getString("handle", null))
                put("photo", prefs.getString("photo", null))
                put("syncing", syncing).put("failed", syncFailed).put("count", imported)
                put("pending", youtubeLibrary.snapshot.pending.size)
            }
        }
    }

    private fun syncYouTube(force: Boolean = true, afterLogin: Boolean = false) {
        if (!music.signedIn || syncJob?.isActive == true) return
        syncing = true
        syncFailed = false
        imported = 0
        web.event("youtube-session", youtubeState())
        val prefs = getSharedPreferences(YouTubeLoginActivity.PREFS, MODE_PRIVATE)
        if (!prefs.contains("name")) lifecycleScope.launch {
            val generation = music.sessionGeneration
            val profile = runCatching { music.verifySession(YouTubeLoginActivity.sessionCookie() ?: return@launch) }
                .getOrNull() ?: return@launch
            if (generation == music.sessionGeneration && music.signedIn) {
                prefs.edit().putString("name", profile.name).putString("handle", profile.handle)
                    .putString("photo", profile.photo).apply()
                web.event("youtube-session", youtubeState())
            }
        }
        syncJob = lifecycleScope.launch {
            val generation = music.sessionGeneration
            suspend fun importLibrary() = try {
                youtubeLibrary.sync(force) { count, reload ->
                    withContext(Dispatchers.Main) {
                        imported = count
                        web.event("youtube-session", youtubeState(reload))
                    }
                }
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Exception) {
                false
            }
            var complete = importLibrary()
            // A new session can return a successful but empty library on its first read.
            if (afterLogin && youtubeLibrary.snapshot.songs.isEmpty()) {
                delay(1500)
                if (music.signedIn && generation == music.sessionGeneration) complete = importLibrary()
            }
            syncFailed = !complete
            syncing = false
            imported = youtubeLibrary.snapshot.songs.size
            web.event("youtube-session", youtubeState(true))
        }
    }
    private lateinit var web: SoundTubeWebView
    private lateinit var webContainer: FrameLayout
    private var incomingLink: String? = null
    private var pageReady = false
    private var pendingExport: WebExports.Document? = null
    private var fileSelection: ValueCallback<Array<Uri>>? = null
    private var awaitingUpdatePermission: File? = null
    private val updatePermission = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val apk = awaitingUpdatePermission
        awaitingUpdatePermission = null
        if (apk != null) {
            val failure = if (packageManager.canRequestPackageInstalls()) {
                if (launchApkInstaller(apk)) null else "install"
            } else "permission"
            failure?.let { web.event("app-update-install-error", it) }
        }
    }
    private val openDocument = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        fileSelection?.onReceiveValue(uri?.let { arrayOf(it) })
        fileSelection = null
    }

    private val saveDocument = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val document = pendingExport
        pendingExport = null
        val uri = result.data?.data
        if (document != null && uri != null) lifecycleScope.launch {
            runCatching { WebExports.write(contentResolver, uri, document) }
                .onSuccess { web.event("exported", document.name) }
                .onFailure { web.event("error", it.message.orEmpty()) }
        }
    }

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AppLocale.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        web = SoundTubeWebView(this, lifecycleScope, webApi, ::handleWebRequest)
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams,
            ): Boolean {
                fileSelection?.onReceiveValue(null)
                fileSelection = callback
                openDocument.launch(arrayOf("application/json", "text/plain", "application/octet-stream"))
                return true
            }
        }
        webContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.rgb(11, 12, 11))
            addView(web, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT,
            ))
        }
        ViewCompat.setOnApplyWindowInsetsListener(webContainer) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val keyboard = windowInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            view.setPadding(insets.left, 0, insets.right, keyboard)
            web.setSafeArea(insets.top, (insets.bottom - keyboard).coerceAtLeast(0))
            WindowInsetsCompat.CONSUMED
        }
        setContentView(webContainer)
        ViewCompat.requestApplyInsets(webContainer)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript(
                    """
                    (() => {
                        const logout = document.querySelector('#youtube-logout[open]');
                        if (logout) { logout.close(); return true; }
                        if (window.dismissAndroidUpdate?.()) return true;
                        if (window.dismissTrackMenu?.()) return true;
                        if (window.mySound?.back()) return true;
                        const dialog = document.querySelector('#delete-track-dialog[open]');
                        if (!dialog) return false;
                        dialog.close('cancel');
                        return true;
                    })()
                    """.trimIndent(),
                ) { closed ->
                    if (closed != "true") {
                        if (web.canGoBack()) web.goBack() else finish()
                    }
                }
            }
        })
        if (savedInstanceState == null) handleSharedLink(intent)
        handleDebugIntent(intent)
        lifecycleScope.launch { webApi.tasks.collect { web.event("downloads", true) } }
        lifecycleScope.launch {
            youtubeLibrary.updates.collect { complete ->
                if (music.signedIn && pageReady) {
                    imported = youtubeLibrary.snapshot.songs.size
                    syncFailed = !complete
                    web.event("youtube-session", youtubeState(true))
                }
            }
        }
        lifecycleScope.launch { webApi.soundChanges.collect { web.event("sound", it.name) } }
        lifecycleScope.launch { webApi.playerState.collect { web.event("player", webApi.playerSnapshot()) } }
        lifecycleScope.launch { webApi.playerPosition.collect { web.event("position", it) } }
        lifecycleScope.launch { webApi.spectrum.collect { web.event("spectrum", org.json.JSONArray(it.toList())) } }
        lifecycleScope.launch { webApi.lanState.collect { web.event("lan-sync", webApi.lanSnapshot(it)) } }
        lifecycleScope.launch {
            appUpdater.state.collect { if (pageReady) web.event("app-update", it.snapshot()) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleSharedLink(intent)
        handleDebugIntent(intent)
    }

    override fun onDestroy() {
        fileSelection?.onReceiveValue(null)
        fileSelection = null
        web.destroy()
        super.onDestroy()
    }

    private fun handleSharedLink(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
        val url = Regex("""https?://[^\s]+""").find(text)?.value ?: return
        if (pageReady) web.event("shared-link", url) else incomingLink = url
    }

    private suspend fun handleWebRequest(request: JSONObject): Any? {
        val path = request.getString("path")
        val body = request.optJSONObject("body")
        return when {
            path == "/api/android/youtube" -> youtubeState()
            path == "/api/android/youtube/sync" && request.optString("method") == "POST" -> {
                syncYouTube()
                null
            }
            path == "/api/android/youtube/login" && request.optString("method") == "POST" -> {
                youtubeLogin.launch(Intent(this, YouTubeLoginActivity::class.java))
                null
            }
            path == "/api/android/youtube/logout" && request.optString("method") == "POST" -> {
                syncJob?.cancel()
                YouTubeSyncWorker.cancel(this)
                music.setSession(null)
                youtubeLibrary.clear()
                getSharedPreferences(YouTubeLoginActivity.PREFS, MODE_PRIVATE).edit().clear().apply()
                CookieManager.getInstance().removeAllCookies {
                    CookieManager.getInstance().flush()
                    if (!isDestroyed) web.event("youtube-session", youtubeState(true))
                }
                null
            }
            path == "/api/android/ready" -> {
                pageReady = true
                syncYouTube(force = false)
                web.event("app-update", appUpdater.state.value.snapshot())
                lifecycleScope.launch { appUpdater.check() }
                JSONObject().put("url", incomingLink).put("player", webApi.playerSnapshot())
                    .put("preferences", webApi.preferences())
                    .put("tab", if (BuildConfig.DEBUG) intent.getStringExtra(EXTRA_DEBUG_TAB) else null)
                    .also { incomingLink = null }
            }
            path == "/api/android/update/check" && request.optString("method") == "POST" -> {
                appUpdater.check(force = true)
                null
            }
            path == "/api/android/update/skip" && request.optString("method") == "POST" -> {
                appUpdater.skip(body?.optString("version").orEmpty())
                null
            }
            path == "/api/android/update/cancel" && request.optString("method") == "POST" -> {
                appUpdater.cancelDownload(body?.optString("version").orEmpty())
                null
            }
            path == "/api/android/update/install" && request.optString("method") == "POST" -> {
                val apk = appUpdater.prepare(body?.optString("version").orEmpty())
                if (apk != null && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                    installUpdate(apk)
                } else null
            }
            path == "/api/android/system-bars" -> {
                val color = Color.parseColor(requireNotNull(body).getString("background"))
                webContainer.setBackgroundColor(color)
                val light = ColorUtils.calculateLuminance(color) > 0.45
                WindowCompat.getInsetsController(window, webContainer).apply {
                    isAppearanceLightStatusBars = light
                    isAppearanceLightNavigationBars = light
                }
                null
            }
            path == "/api/android/export-track" -> {
                val file = webApi.trackFile(requireNotNull(body).getString("id"))
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WebExports.publishAudio(contentResolver, file)
                    web.event("exported", file.name)
                } else {
                    save(WebExports.Document(file.name, "audio/mp4") { out ->
                        file.inputStream().use { it.copyTo(out) }
                    })
                }
                null
            }
            path == "/api/sync/export" && request.optString("method") == "POST" -> {
                val payload = webApi.request(request) as JSONObject
                save(WebExports.Document("soundtube-library.json", "application/json") {
                    it.write(payload.toString(2).toByteArray(Charsets.UTF_8))
                })
                null
            }
            else -> webApi.request(request)
        }
    }

    private fun installUpdate(apk: File): String? {
        if (packageManager.canRequestPackageInstalls()) {
            return if (launchApkInstaller(apk)) "installer" else "install"
        }
        if (awaitingUpdatePermission != null) return null
        return runCatching {
            awaitingUpdatePermission = apk
            updatePermission.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            "settings"
        }.getOrElse {
            awaitingUpdatePermission = null
            "permission"
        }
    }

    private fun launchApkInstaller(apk: File): Boolean = runCatching {
        val uri = FileProvider.getUriForFile(this, "$packageName.updates", apk)
        startActivity(Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }.isSuccess

    private fun save(document: WebExports.Document) {
        check(pendingExport == null) { "A save dialog is already open" }
        pendingExport = document
        saveDocument.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(document.mime).putExtra(Intent.EXTRA_TITLE, document.name))
    }

    private fun handleDebugIntent(intent: Intent?) {
        if (!BuildConfig.DEBUG) return

        if (intent?.getBooleanExtra(EXTRA_DEBUG_PLAY, false) == true) {
            playerViewModel.playAll()
        }

        if (intent?.getBooleanExtra(EXTRA_DEBUG_RETRY_MISSING, false) == true) {
            downloadsViewModel.downloadMissing()
        }

        if (intent?.getBooleanExtra(EXTRA_DEBUG_CLEANUP, false) == true) {
            downloadsViewModel.cleanupDuplicates()
        }

        val url = intent?.getStringExtra(EXTRA_DEBUG_URL)?.takeIf { it.isNotBlank() } ?: return
        downloadsViewModel.submit(url)
    }

    companion object {
        /**
         * Только для debug-сборки: `adb shell am start -n com.example.localplayer/.MainActivity
         * --es debug_url <ссылка>` сразу ставит трек в очередь.
         */
        const val EXTRA_DEBUG_URL = "debug_url"

        /**
         * Только для debug-сборки: `--ez debug_play true` запускает воспроизведение
         * всей библиотеки. Нужно для проверки плеера без тапов по экрану.
         */
        const val EXTRA_DEBUG_PLAY = "debug_play"

        /**
         * Только для debug-сборки: `--ez debug_retry_missing true` ставит в очередь
         * все треки из базы, которых нет на диске.
         */
        const val EXTRA_DEBUG_RETRY_MISSING = "debug_retry_missing"

        /**
         * Только для debug-сборки: `--ez debug_cleanup true` убирает файлы-копии
         * вида `Название (2).m4a`, которые остались от старых сборок без защиты от дублей.
         */
        const val EXTRA_DEBUG_CLEANUP = "debug_cleanup"

        /**
         * Только для debug-сборки: `--es debug_tab tracks|playlists|downloads|settings`
         * открывает нужную вкладку сразу — для скриншотов и проверок, где нужен тап по экрану.
         */
        const val EXTRA_DEBUG_TAB = "debug_tab"
    }
}
