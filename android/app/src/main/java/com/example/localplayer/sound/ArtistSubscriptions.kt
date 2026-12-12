package com.example.localplayer.sound

import android.content.Context
import com.example.localplayer.domain.util.TrackIds
import org.json.JSONArray
import org.json.JSONObject

/** Device-local library, independent of the current streaming session and listening history. */
internal class ArtistSubscriptions(context: Context) {
    private val store = context.getSharedPreferences("soundtube.artists", Context.MODE_PRIVATE)

    fun all() = store.all.values.mapNotNull { value ->
        (value as? String)?.let { runCatching { JSONObject(it) }.getOrNull() }
    }.sortedByDescending { it.optLong("since") }

    fun follow(body: JSONObject) {
        val id = body.getString("id")
        val name = body.getString("name").trim()
        require(id.matches(Regex("[A-Za-z0-9_-]{1,128}")) && name.length in 1..512)
        val songs = body.getJSONArray("songs")
        val keys = (0 until minOf(songs.length(), 100)).mapNotNull { i ->
            songs.optString(i).takeIf { it.startsWith(TrackIds.YOUTUBE_PREFIX) && it.length <= 64 }
        }.distinct()
        val artist = JSONObject().put("id", id).put("name", name)
            .put("thumbnail", body.optString("thumbnail").takeIf { it.startsWith("https://") && it.length <= 2048 })
            .put("songs", JSONArray(keys)).put("since", System.currentTimeMillis())
        check(store.edit().putString(id, artist.toString()).commit())
    }

    fun unfollow(id: String) {
        check(store.edit().remove(id).commit())
    }

    // Match recordings by canonical ID, never by display name (namesakes and collaborations).
    fun followedSongs() = buildSet {
        for (artist in all()) {
            val songs = artist.getJSONArray("songs")
            for (i in 0 until songs.length()) add(songs.getString(i))
        }
    }
}
