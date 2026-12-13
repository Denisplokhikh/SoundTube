package com.example.localplayer.data.update

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import org.json.JSONObject

internal data class AndroidRelease(
    val version: String,
    val code: Int,
    val size: Long,
    val sha256: String,
    val abi: String,
) {
    val apkUrl: String
        get() = "https://github.com/$REPOSITORY/releases/download/android-v$version/${apkName(version, abi)}"

    fun toJson(): JSONObject = JSONObject()
        .put("version", version)
        .put("size", size)
        .put("sha256", sha256)
        .put("abi", abi)

    companion object {
        const val REPOSITORY = "Denisplokhikh/SoundTube"
        private val stableVersion = Regex("""(0|[1-9]\d{0,5})\.(0|[1-9]\d?)\.(0|[1-9]\d?)""")
        private val digest = Regex("[a-f0-9]{64}")

        private fun apkName(version: String, abi: String) = when (abi) {
            "arm64-v8a" -> "SoundTube-$version-android.apk"
            "x86_64" -> "SoundTube-$version-android-x86_64.apk"
            else -> error("Unsupported APK ABI: $abi")
        }

        // Keep this encoding in sync with scripts/version.py.
        internal fun versionCode(version: String): Int? {
            val match = stableVersion.matchEntire(version) ?: return null
            val (major, minor, patch) = match.destructured
            val code = major.toLong() * 10_000 + minor.toInt() * 100 + patch.toInt()
            return code.takeIf { it in 1..Int.MAX_VALUE.toLong() }?.toInt()
        }

        private fun validated(version: String, size: Long, hash: String, abi: String): AndroidRelease? {
            val code = versionCode(version) ?: return null
            if (size <= 0 || !digest.matches(hash)) return null
            return AndroidRelease(version, code, size, hash, abi)
        }

        fun fromCache(json: JSONObject, abi: String): AndroidRelease? {
            if (json.optString("abi", "arm64-v8a") != abi) return null
            return validated(json.getString("version"), json.getLong("size"), json.getString("sha256"), abi)
        }

        fun newest(releases: JsonArray, installedCode: Int, abi: String): AndroidRelease? {
            var best: AndroidRelease? = null
            for (entry in releases) {
                val release = entry as? JsonObject ?: continue
                if (release.primitive("draft")?.booleanOrNull != false ||
                    release.primitive("prerelease")?.booleanOrNull != false
                ) continue
                val tag = release.primitive("tag_name")?.contentOrNull ?: continue
                if (!tag.startsWith("android-v")) continue
                val version = tag.removePrefix("android-v")
                val code = versionCode(version) ?: continue
                if (code <= (best?.code ?: installedCode)) continue
                val assets = release["assets"] as? JsonArray ?: continue
                for (item in assets) {
                    val asset = item as? JsonObject ?: continue
                    if (asset.primitive("name")?.contentOrNull != apkName(version, abi) ||
                        asset.primitive("state")?.contentOrNull != "uploaded"
                    ) continue
                    val hash = asset.primitive("digest")?.contentOrNull ?: continue
                    if (!hash.startsWith("sha256:")) continue
                    val size = asset.primitive("size")?.longOrNull ?: continue
                    best = validated(version, size, hash.removePrefix("sha256:"), abi) ?: continue
                    break
                }
            }
            return best
        }

        private fun JsonObject.primitive(key: String) = get(key) as? JsonPrimitive
    }
}
