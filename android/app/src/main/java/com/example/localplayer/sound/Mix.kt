package com.example.localplayer.sound

import kotlin.math.abs
import kotlin.math.pow
import kotlin.random.Random

enum class MixMode(val familiar: Int) { FAMILIAR(8), BALANCED(5), NEW(2) }

fun listenWeight(ms: Long, duration: Long, skipped: Boolean, repeat: Boolean): Int {
    val weight = when {
        duration > 0 && ms >= duration * 0.8 -> 3
        skipped && ms < 15_000 -> -3
        ms >= 30_000 -> 1
        else -> 0
    }
    return if (repeat && weight > 0) weight + 2 else weight
}

private const val DAY = 86_400_000L
private val noise = Regex("""\b(official|video|audio|lyrics|visualizer)\b|[^\p{L}\p{N}]+""")
private fun normalize(value: String) = value.lowercase().replace(noise, "")

internal class Mix(
    tracks: List<SoundTrack>,
    events: List<Listen>,
    feedback: List<Feedback>,
    suggestions: List<Suggestion>,
    now: Long,
    private val random: Random = Random.Default,
    followedSongs: Set<String> = emptySet(),
) {
    private val ratings = feedback.associate { it.key to it.rating }
    private val plays = events.filter { it.playedMs > 0 }
    private val last = plays.asReversed().associate { it.key to it.time }
    private val recentKeys = plays.take(50).map { it.key }
    private val byId = tracks.associateBy { it.key }
    private val artists = tracks.associate { it.key to normalize(it.artist) }
    private val taste = mutableMapOf<String, Double>()
    private val affinity = mutableMapOf<String, Double>()
    private val related = suggestions.groupBy({ it.seed }, { it.candidate })
    private val pool: List<SoundTrack>
    private val scores: Map<String, Double>
    val seeds: List<SoundTrack>
    val sections: Map<String, List<SoundTrack>>

    init {
        for (item in events) {
            val decay = 0.5.pow((now - item.time).coerceAtLeast(0) / (30.0 * DAY))
            taste[item.key] = (taste[item.key] ?: 0.0) + item.weight * decay
        }
        for ((key, rating) in ratings) if (rating == 1) taste[key] = (taste[key] ?: 0.0) + 5
        for ((key, score) in taste) {
            val artist = artists[key].orEmpty()
            if (artist.isNotEmpty() && ratings[key] != -1) {
                affinity[artist] = (affinity[artist] ?: 0.0) + score.coerceIn(-6.0, 10.0)
            }
        }
        // Collapse reuploads with matching artist, title and duration, preferring the local file.
        val recordings = mutableMapOf<Pair<String, String>, MutableList<SoundTrack>>()
        val hidden = mutableSetOf<String>()
        for (track in byId.values.sortedBy { it.online }) {
            val artist = artists.getValue(track.key)
            val key = if (artist.isBlank()) track.key to "" else artist to normalize(track.title)
            val group = recordings.getOrPut(key) { mutableListOf() }
            val match = group.find { it.duration > 0 && track.duration > 0 && abs(it.duration - track.duration) <= 3000 }
            if (match == null) group.add(track)
            if (ratings[track.key] == -1) hidden.add((match ?: track).key)
        }
        pool = recordings.values.flatten().filterNot { it.key in hidden }
        val matches = mutableMapOf<String, Double>()
        for ((seed, relatedKeys) in related) {
            if (ratings[seed] == -1) continue
            val boost = (1 + (taste[seed] ?: 0.0) / 3).coerceIn(0.0, 5.0)
            for (key in relatedKeys) matches[key] = (matches[key] ?: 0.0) + boost
        }
        scores = pool.associate {
            it.key to ((taste[it.key] ?: 0.0).coerceIn(-10.0, 12.0) +
                (affinity[artists[it.key]] ?: 0.0).coerceIn(-10.0, 20.0) * 0.25 +
                (matches[it.key] ?: 0.0) + (if (it.key in followedSongs) 1.5 else 0.0))
        }
        val ranked = pool.shuffled(random).sortedByDescending { scores[it.key] }
        seeds = ranked.filter { familiar(it) && scores.getValue(it.key) >= 0 }
        sections = linkedMapOf(
            "recent" to plays.map { it.key }.distinct().mapNotNull { byId[it] }.take(20),
            "personal" to ranked.take(30),
            "discover" to ranked.filterNot(::familiar).take(30),
            "liked" to feedback.filter { it.rating == 1 }.mapNotNull { byId[it.key] },
            "again" to ranked.filter {
                (ratings[it.key] == 1 || (taste[it.key] ?: 0.0) >= 3) &&
                    (last[it.key] ?: now) <= now - 14 * DAY
            },
        )
    }

    private fun familiar(track: SoundTrack) = !track.online || track.key in last || ratings[track.key] == 1

    fun next(
        count: Int,
        mode: MixMode,
        previous: List<String>,
        seed: String?,
        exclude: Set<String> = emptySet(),
        offset: Int = 0,
    ): List<SoundTrack> {
        // Keep the initial fifty excluded throughout this batch when fresh tracks remain.
        val recent = (recentKeys.reversed() + previous).takeLast(50).toMutableList()
        val direct = related[seed].orEmpty().toSet()
        val candidates = pool.filterNot { it.key in exclude }
        if (previous.isEmpty() && candidates.size == 1 && count > 0) return candidates
        val result = mutableListOf<SoundTrack>()
        for (i in 0 until count) {
            val position = i + offset
            val known = (position % 10 * mode.familiar) % 10 < mode.familiar
            val lastArtist = artists[recent.lastOrNull()]
            val seen = recent.withIndex().associate { it.value to it.index }
            // Prefer fresh material. In small libraries recycle the oldest available title.
            val track = candidates.asSequence().filter { it.key != recent.lastOrNull() }.maxByOrNull {
                val reuse = seen[it.key]?.let { index -> 1000 + index * 50 } ?: 0
                val sameArtist = !lastArtist.isNullOrBlank() && artists[it.key] == lastArtist
                scores.getValue(it.key) + random.nextDouble(5.0) +
                    (if (it.key in direct) 12 else 0) +
                    (if (familiar(it) == known) 60 else 0) -
                    (if (sameArtist) 150 else 0) - reuse
            } ?: break
            recent += track.key
            result += track
        }
        return result
    }
}
