package com.example.localplayer.data.update

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.pm.PackageInfoCompat
import com.example.localplayer.BuildConfig
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
internal class AppUpdater @Inject constructor(@ApplicationContext private val context: Context) {
    internal data class State(
        val release: AndroidRelease? = null,
        val checking: Boolean = false,
        val progress: Int? = null,
        val ready: Boolean = false,
        val skipped: Boolean = false,
        val error: String? = null,
        val checked: Boolean = false,
    ) {
        fun snapshot(): JSONObject = JSONObject()
            .put("enabled", BuildConfig.APK_UPDATES)
            .put("current", BuildConfig.VERSION_NAME)
            .put("version", release?.version)
            .put("size", release?.size)
            .put("checking", checking)
            .put("progress", progress)
            .put("ready", ready)
            .put("skipped", skipped)
            .put("error", error)
            .put("checked", checked)
    }

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followSslRedirects(false)
        .build()
    private val preferences = context.getSharedPreferences("app_updates", Context.MODE_PRIVATE)
    private val directory = File(context.cacheDir, "apk-updates")
    private val mutableState = MutableStateFlow(State())
    val state = mutableState.asStateFlow()
    private var loadedCache = false
    private var downloadJob: Job? = null

    // Check and download are entered on the Activity's main dispatcher. The state guards
    // overlapping requests from multiple UI actions while disk and network work runs on IO.
    suspend fun check(force: Boolean = false) {
        if (!BuildConfig.APK_UPDATES || state.value.checking || state.value.progress != null) return
        if (!loadedCache) {
            val cached = runCatching {
                val json = JSONObject(preferences.getString("release", null) ?: "{}")
                AndroidRelease.fromCache(json, BuildConfig.APK_ABI)?.takeIf { it.code > BuildConfig.VERSION_CODE }
            }.getOrNull()
            publish(cached, checked = preferences.contains("checked_at"))
            loadedCache = true
            directory.listFiles()?.forEach { file ->
                val code = AndroidRelease.versionCode(file.name.substringBefore('-'))
                if (file.name == "incoming.apk" || (code != null && code <= BuildConfig.VERSION_CODE)) {
                    file.delete()
                }
            }
        }
        val age = System.currentTimeMillis() - preferences.getLong("checked_at", 0)
        if (!force && age in 0 until CHECK_INTERVAL) return

        val previous = state.value
        mutableState.value = previous.copy(checking = true, error = null)
        try {
            val newest = withContext(Dispatchers.IO) { latestRelease() }
            preferences.edit()
                .putString("release", newest?.toJson()?.toString())
                .putLong("checked_at", System.currentTimeMillis())
                .apply()
            publish(newest, checked = true)
        } catch (cancelled: CancellationException) {
            mutableState.value = previous
            throw cancelled
        } catch (failure: Exception) {
            Log.w(TAG, "Could not check for APK updates", failure)
            mutableState.value = previous.copy(error = "check")
        }
    }

    fun skip(version: String) {
        val current = state.value
        val release = current.release?.takeIf { it.version == version } ?: return
        if (current.progress != null) return
        preferences.edit().putInt("skipped_code", release.code).apply()
        mutableState.value = current.copy(skipped = true)
    }

    fun cancelDownload(version: String) {
        if (state.value.release?.version == version) downloadJob?.cancel()
    }

    suspend fun prepare(version: String): File? = supervisorScope {
        val previous = state.value
        val release = previous.release?.takeIf { it.version == version } ?: return@supervisorScope null
        if (previous.checking || previous.progress != null) return@supervisorScope null

        mutableState.value = previous.copy(progress = 0, error = null)
        val download = async(Dispatchers.IO) { download(release) }
        downloadJob = download
        try {
            val file = download.await()
            publish(release, checked = true)
            file
        } catch (_: CancellationException) {
            // Wait for the worker to remove its partial file before another attempt can start.
            withContext(NonCancellable) { download.join() }
            publish(release, checked = true)
            currentCoroutineContext().ensureActive()
            null
        } catch (failure: Exception) {
            Log.w(TAG, "Could not prepare APK update", failure)
            publish(release, checked = true)
            mutableState.value = state.value.copy(
                error = if (failure is InvalidApk) "invalid" else "download",
            )
            null
        } finally {
            downloadJob = null
        }
    }

    private fun publish(release: AndroidRelease?, checked: Boolean) {
        mutableState.value = State(
            release = release,
            checked = checked,
            ready = release != null && apkFile(release).length() == release.size,
            skipped = release != null && preferences.getInt("skipped_code", -1) == release.code,
        )
    }

    private suspend fun latestRelease(): AndroidRelease? {
        var best: AndroidRelease? = null
        var page = 1
        do {
            currentCoroutineContext().ensureActive()
            val request = Request.Builder()
                .url("https://api.github.com/repos/${AndroidRelease.REPOSITORY}/releases?per_page=100&page=$page")
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "SoundTube/${BuildConfig.VERSION_NAME}")
                .build()
            val hasNext = client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) throw IOException("GitHub releases HTTP ${response.code}")
                val body = response.body ?: throw IOException("Empty GitHub response")
                val releases = Json.parseToJsonElement(body.string()).jsonArray
                best = AndroidRelease.newest(releases, best?.code ?: BuildConfig.VERSION_CODE, BuildConfig.APK_ABI) ?: best
                response.headers("Link").any { header ->
                    header.split(',').any { "rel=\"next\"" in it }
                }
            }
            page++
        } while (hasNext)
        return best
    }

    private fun apkFile(release: AndroidRelease) =
        File(directory, "${release.version}-${release.sha256}.apk")

    private suspend fun download(release: AndroidRelease): File {
        val apk = apkFile(release)
        if (apk.isFile && verifyCachedApk(apk, release)) return apk
        directory.mkdirs()
        directory.listFiles()?.forEach { it.delete() }
        if (directory.usableSpace < release.size) throw IOException("Not enough space for APK")

        // Keep the APK extension so PackageManager can parse the staged archive.
        val partial = File(directory, "incoming.apk")
        try {
            val request = Request.Builder().url(release.apkUrl).build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) throw IOException("APK download HTTP ${response.code}")
                val sha256 = MessageDigest.getInstance("SHA-256")
                var downloaded = 0L
                val body = response.body ?: throw IOException("Empty APK response")
                body.byteStream().use { input ->
                    partial.outputStream().buffered().use { output ->
                        val buffer = ByteArray(DEFAULT_BUFFER_SIZE * 8)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val count = input.read(buffer)
                            if (count == -1) break
                            downloaded += count
                            if (downloaded > release.size) throw InvalidApk()
                            output.write(buffer, 0, count)
                            sha256.update(buffer, 0, count)
                            val percent = (downloaded * 100.0 / release.size).toInt().coerceAtMost(99)
                            val current = state.value
                            if (current.progress != percent) mutableState.value = current.copy(progress = percent)
                        }
                    }
                }
                if (downloaded != release.size || sha256.hexDigest() != release.sha256) throw InvalidApk()
            }
            if (!matchesInstalledApp(partial, release)) throw InvalidApk()
            currentCoroutineContext().ensureActive()
            if (!partial.renameTo(apk)) throw IOException("Could not save the verified APK")
            return apk
        } finally {
            partial.delete()
        }
    }

    private suspend fun verifyCachedApk(apk: File, release: AndroidRelease): Boolean {
        if (apk.length() != release.size) return false
        val sha256 = MessageDigest.getInstance("SHA-256")
        apk.inputStream().buffered().use { input ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE * 8)
            while (true) {
                currentCoroutineContext().ensureActive()
                val count = input.read(buffer)
                if (count == -1) break
                sha256.update(buffer, 0, count)
            }
        }
        return sha256.hexDigest() == release.sha256 && matchesInstalledApp(apk, release)
    }

    @Suppress("DEPRECATION")
    private fun matchesInstalledApp(apk: File, release: AndroidRelease): Boolean {
        val manager = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }
        val archive = manager.getPackageArchiveInfo(apk.path, flags) ?: return false
        if (archive.packageName != context.packageName ||
            PackageInfoCompat.getLongVersionCode(archive) != release.code.toLong()
        ) return false

        val installed = manager.getPackageInfo(context.packageName, flags)
        val expected = if (Build.VERSION.SDK_INT >= 28) {
            installed.signingInfo?.apkContentsSigners
        } else {
            installed.signatures
        }
        val actual = if (Build.VERSION.SDK_INT >= 28) {
            archive.signingInfo?.apkContentsSigners
        } else {
            archive.signatures
        }
        return !expected.isNullOrEmpty() && actual?.toSet() == expected.toSet()
    }

    private fun MessageDigest.hexDigest() = digest().joinToString("") { "%02x".format(it) }

    private class InvalidApk : IOException("APK did not match release metadata or installed signing certificate")

    private companion object {
        const val TAG = "SoundTubeUpdater"
        const val CHECK_INTERVAL = 6 * 60 * 60 * 1000L
    }
}
