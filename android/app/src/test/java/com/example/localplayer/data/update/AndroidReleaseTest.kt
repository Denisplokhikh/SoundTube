package com.example.localplayer.data.update

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AndroidReleaseTest {
    private val hash = "a".repeat(64)

    @Test
    fun `picks highest installable Android version regardless of order`() {
        val releases = parse(
            release("android-v1.9.9"),
            release("v99.0.0"),
            release("android-v2.0.2", prerelease = true),
            release("android-v2.0.1", draft = true),
            release("android-v2.0.0", assetName = "wrong.apk"),
            release("android-v1.10.3", digest = "sha256:broken"),
            release("android-v1.10.2", assetState = "open"),
            release("android-v1.10.1"),
            release("android-v1.10.0"),
        )

        val update = AndroidRelease.newest(releases, installedCode = 10909)
        assertEquals(AndroidRelease("1.10.1", 11001, 120_000_000, hash), update)
        assertEquals(
            "https://github.com/Denisplokhikh/SoundTube/releases/download/android-v1.10.1/SoundTube-1.10.1-android.apk",
            update?.apkUrl,
        )
    }

    @Test
    fun `does not offer current version or downgrade`() {
        val releases = parse(release("android-v1.5.1"), release("android-v1.5.0"))
        assertNull(AndroidRelease.newest(releases, installedCode = 10501))
    }

    @Test
    fun `version codes follow the release workflow and reject invalid versions`() {
        assertEquals(10507, AndroidRelease.versionCode("1.5.7"))
        assertNull(AndroidRelease.versionCode("1.100.0"))
        assertNull(AndroidRelease.versionCode("999999.0.0"))
        assertNull(AndroidRelease.versionCode("1.5.7-beta"))
    }

    private fun parse(vararg releases: String) =
        Json.parseToJsonElement(releases.joinToString(",", "[", "]")).jsonArray

    private fun release(
        tag: String,
        prerelease: Boolean = false,
        draft: Boolean = false,
        assetName: String = "SoundTube-${tag.substringAfter('v')}-android.apk",
        assetState: String = "uploaded",
        digest: String = "sha256:$hash",
    ) = """
        {"tag_name":"$tag","prerelease":$prerelease,"draft":$draft,"assets":[
          {"name":"$assetName","state":"$assetState","digest":"$digest","size":120000000}
        ]}
    """.trimIndent()
}
