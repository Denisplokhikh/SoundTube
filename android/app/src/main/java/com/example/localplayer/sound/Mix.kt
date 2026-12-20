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
private val artistSplit = Regex(
    """(?:\s*[,;/&+×]\s*|\s+(?:feat\.?|ft\.?|featuring|with|vs\.?|and|x)\s+)""",
    RegexOption.IGNORE_CASE,
)
private fun normalize(value: String) = value.lowercase().replace(noise, "")
private fun artistParts(value: String) =
    value.split(artistSplit).map(::normalize).filter { it.isNotEmpty() }.distinct()
private fun artistForms(value: String): List<String> {
    val forms = LinkedHashSet<String>()
    val full = normalize(value)
    if (full.isNotEmpty()) forms.add(full)
    forms.addAll(artistParts(value))
    return forms.toList()
}

internal class Mix(
    tracks: List<SoundTrack>,
    events: List<Listen>,
    feedback: List<Feedback>,
    suggestions: List<Suggestion>,
    private val now: Long,
    private val random: Random = Random.Default,
    followedSongs: Set<String> = emptySet(),
    followedArtists: Set<String> = emptySet(),
    likedArtists: Set<String> = emptySet(),
    private val audio: Map<String, FloatArray> = emptyMap(),
) {
    private data class Choice(
        val track: SoundTrack,
        val familiar: Boolean,
        val quality: Boolean,
        val relevant: Boolean,
        val relevance: Double,
        val score: Double,
        val skipped: Boolean,
    )

    private val ratings = feedback.associate { it.key to it.rating }
    private val byId = tracks.associateBy { it.key }
    private val artists = tracks.associate { it.key to normalize(it.artist) }
    private val formsByKey = tracks.associate { it.key to artistForms(it.artist) }

    private val alias: Map<String, String>
    private val trackRating: Map<String, Int>
    private val followed: Set<String>
    private val followedArtistForms: Set<String>
    private val knownArtists: Set<String>
    private val affinityByForm: Map<String, Double>
    private val historyScore: Map<String, Double>
    private val positiveScore: Map<String, Double>
    private val completionScore: Map<String, Double>
    private val skipScore: Map<String, Double>
    private val taste: Map<String, Double>
    private val latestPlay: Map<String, Listen>
    private val last: Map<String, Long>
    private val recentKeys: List<String>
    private val outgoing: Map<String, Set<String>>
    private val incoming: Map<String, Set<String>>
    private val relation: Map<String, Double>
    private val pool: List<SoundTrack>
    private val canonicalPool: Map<String, SoundTrack>
    private val scores: Map<String, Double>
    private val hasPreferenceSignals: Boolean
    val seeds: List<SoundTrack>
    val sections: Map<String, List<SoundTrack>>

    init {
        // Collapse reuploads with matching artist, title and duration, preferring the local file.
        val recordings = mutableMapOf<Pair<String, String>, MutableList<SoundTrack>>()
        val hidden = mutableSetOf<String>()
        val aliasMap = mutableMapOf<String, String>()
        for (track in byId.values.sortedBy { it.online }) {
            val artist = artists.getValue(track.key)
            val key = if (artist.isBlank()) track.key to "" else artist to normalize(track.title)
            val group = recordings.getOrPut(key) { mutableListOf() }
            val match = group.find { it.duration > 0 && track.duration > 0 && abs(it.duration - track.duration) <= 3000 }
            val kept = match ?: track
            aliasMap[track.key] = kept.key
            if (match == null) group.add(track)
            if (ratings[track.key] == -1) hidden.add(kept.key)
        }
        alias = aliasMap

        val ratingMap = mutableMapOf<String, Int>()
        for ((key, rating) in ratings) {
            val canon = canonical(key)
            val existing = ratingMap[canon]
            when {
                rating == -1 -> ratingMap[canon] = -1
                rating == 1 && existing != -1 -> ratingMap[canon] = 1
                existing == null -> ratingMap[canon] = rating
            }
        }
        trackRating = ratingMap
        pool = recordings.values.flatten().filterNot { it.key in hidden || trackRating[it.key] == -1 }
        canonicalPool = pool.associateBy { it.key }

        followed = followedSongs.mapTo(mutableSetOf()) { canonical(it) }
        followedArtistForms = buildSet {
            for (name in followedArtists) addAll(artistForms(name))
            for (key in followed) byId[key]?.let { addAll(artistForms(it.artist)) }
        }

        val plays = events.filter { it.playedMs > 0 }
        val canonicalPlays = plays.map { it.copy(key = canonical(it.key)) }
        recentKeys = canonicalPlays.take(50).map { it.key }
        latestPlay = canonicalPlays.asReversed().associate { it.key to it }
        last = latestPlay.mapValues { it.value.time }

        val history = mutableMapOf<String, Double>()
        val positive = mutableMapOf<String, Double>()
        val completion = mutableMapOf<String, Double>()
        val skipped = mutableMapOf<String, Double>()
        for (item in canonicalPlays) {
            val decay = 0.5.pow((now - item.time).coerceAtLeast(0) / (30.0 * DAY))
            history[item.key] = (history[item.key] ?: 0.0) + item.weight * decay
            if (item.weight > 0) {
                positive[item.key] = (positive[item.key] ?: 0.0) + item.weight * decay
                val duration = byId[item.key]?.duration ?: 0L
                if (item.weight >= 3 || (duration > 0 && item.playedMs >= duration * 0.8)) {
                    completion[item.key] = (completion[item.key] ?: 0.0) + item.weight * decay
                }
            } else if (item.weight < 0) {
                skipped[item.key] = (skipped[item.key] ?: 0.0) - item.weight * decay
            }
        }
        historyScore = history
        positiveScore = positive
        completionScore = completion
        skipScore = skipped

        val tasteMap = history.toMutableMap()
        for (track in pool) {
            if (trackRating[track.key] == 1) tasteMap[track.key] = (tasteMap[track.key] ?: 0.0) + 5.0
        }
        taste = tasteMap

        val affinity = mutableMapOf<String, Double>()
        for (track in pool) {
            val key = track.key
            if (trackRating[key] == -1) continue
            val score = taste[key] ?: 0.0
            if (score == 0.0) continue
            val value = score.coerceIn(-6.0, 10.0)
            for (form in formsByKey[key].orEmpty()) {
                affinity[form] = (affinity[form] ?: 0.0) + value
            }
        }
        affinityByForm = affinity

        val known = mutableSetOf<String>()
        for (name in followedArtists) known.addAll(artistForms(name))
        for (name in likedArtists) known.addAll(artistForms(name))
        for ((key, rating) in trackRating) {
            if (rating == 1) byId[key]?.let { known.addAll(artistForms(it.artist)) }
        }
        for (key in followed) byId[key]?.let { known.addAll(artistForms(it.artist)) }
        for (track in pool) {
            val key = track.key
            if (trackRating[key] == -1) continue
            val relevant = trackRating[key] == 1 ||
                key in followed ||
                !track.online ||
                ((positive[key] ?: 0.0) > 0.0 && !isSkippedRecently(key))
            if (relevant) known.addAll(formsByKey[key].orEmpty())
        }
        knownArtists = known

        val out = mutableMapOf<String, MutableSet<String>>()
        val incomingMap = mutableMapOf<String, MutableSet<String>>()
        for (item in suggestions) {
            val from = canonical(item.seed)
            val to = canonical(item.candidate)
            if (from == to) continue
            out.getOrPut(from) { mutableSetOf() }.add(to)
            incomingMap.getOrPut(to) { mutableSetOf() }.add(from)
        }
        outgoing = out
        incoming = incomingMap

        val relationMap = mutableMapOf<String, Double>()
        val support = mutableMapOf<String, Int>()
        val seedKeys = mutableSetOf<String>()
        pool.mapTo(seedKeys) { it.key }
        seedKeys += trackRating.keys
        seedKeys += history.keys
        seedKeys += positive.keys
        seedKeys += outgoing.keys
        seedKeys += incoming.keys
        for (rawSeed in seedKeys.map(::canonical).toSet()) {
            val strength = seedStrength(rawSeed)
            if (strength <= 0.0) continue
            val contributions = mutableMapOf<String, Double>()
            for (candidate in outgoing[rawSeed].orEmpty()) {
                if (candidate == rawSeed) continue
                val value = minOf(strength, 3.5)
                contributions[candidate] = maxOf(contributions[candidate] ?: 0.0, value)
            }
            for (candidate in incoming[rawSeed].orEmpty()) {
                if (candidate == rawSeed) continue
                val value = minOf(strength * 0.35, 2.0)
                contributions[candidate] = maxOf(contributions[candidate] ?: 0.0, value)
            }
            for ((candidate, value) in contributions) {
                relationMap[candidate] = (relationMap[candidate] ?: 0.0) + value
                support[candidate] = (support[candidate] ?: 0) + 1
            }
        }
        for ((candidate, count) in support) if (count > 1) {
            relationMap[candidate] = (relationMap[candidate] ?: 0.0) + 0.5 * minOf(count - 1, 3)
        }
        relation = relationMap

        val likedAudio = feedback.asSequence().filter { it.rating == 1 }.map { canonical(it.key) }
            .distinct().filter { it in audio && trackRating[it] == 1 }.toList()
        val recentLikes = likedAudio.take(12)
        val profile = audio.meanDirection(likedAudio)
        val references = canonicalPlays.asSequence().filter { it.weight > 0 }.map { it.key }
            .distinct().filter { it in audio && it in canonicalPool && !isSkippedRecently(it) }.take(3).toList()
        val scoreMap = mutableMapOf<String, Double>()
        for (track in pool) {
            val key = track.key
            val rating = trackRating[key] ?: 0
            val liked = rating == 1
            val raw = history[key] ?: 0.0
            val affinityValue = artistAffinity(track)
            var value = (raw + if (liked) 5.0 else 0.0).coerceIn(-10.0, 12.0)
            value += affinityValue.coerceIn(-10.0, 20.0) * 0.25
            value += relation[key] ?: 0.0
            if (key in followed) value += 1.5
            if (isFollowedArtist(track)) value += 1.0
            if (!track.online) value += 0.3
            if (!familiar(track)) {
                val knownFactor = staticKnownFactor(track)
                if (knownFactor > 0.0) value += 0.9 * knownFactor
            }
            val skip = skipScore[key] ?: 0.0
            if (skip > 0.0 && !liked) value -= (skip * 0.25).coerceAtMost(2.0)
            val sources = positiveSourceCount(track)
            if (sources > 1) value += 0.5 * (sources - 1)
            if (!isSkippedRecently(key)) {
                value += 2.0 * (recentLikes.maxOfOrNull { audio.similarity(it, key) } ?: 0.0)
                if (profile != null && !liked) value += 2.0 * profile.dot(audio[key])
                value += 3.0 * (references.maxOfOrNull { audio.similarity(it, key) } ?: 0.0)
            }
            scoreMap[key] = value
        }
        scores = scoreMap

        val likedArtistForms = mutableSetOf<String>()
        for (name in likedArtists) likedArtistForms += artistForms(name)
        hasPreferenceSignals = ratings.isNotEmpty() || canonicalPlays.isNotEmpty() ||
            followed.isNotEmpty() || followedArtistForms.isNotEmpty() ||
            likedArtistForms.isNotEmpty() || suggestions.isNotEmpty()

        val ranked = pool.sortedWith(
            compareByDescending<SoundTrack> { scores[it.key] ?: 0.0 }.thenBy { it.key },
        )
        val seedOrder = pool.filter { track ->
            val key = track.key
            familiar(track) && (trackRating[key] ?: 0) != -1 &&
                (scores[key] ?: 0.0) >= 0.0 && !isSkippedRecently(key)
        }.sortedWith(compareByDescending<SoundTrack> { scores[it.key] ?: 0.0 }.thenBy { it.key })
        seeds = diversifyByArtist(seedOrder)

        val recentTracks = canonicalPlays.map { it.key }.distinct().take(20)
            .mapNotNull { byId[it] }
        val discoverRanked = pool.filterNot(::familiar).sortedWith(
            compareByDescending<SoundTrack> { staticNewRelevance(it) }
                .thenByDescending { scores[it.key] ?: 0.0 }
                .thenBy { it.key },
        )
        val likedTracks = feedback.filter { it.rating == 1 }
            .mapNotNull { canonicalPool[canonical(it.key)] }
            .distinctBy { it.key }
        val againTracks = ranked.filter { track ->
            val key = track.key
            ((trackRating[key] ?: 0) == 1 || (taste[key] ?: 0.0) >= 3.0) &&
                (last[key] ?: now) <= now - 14 * DAY
        }
        sections = linkedMapOf(
            "recent" to recentTracks,
            "personal" to ranked.take(30),
            "onRepeat" to ranked.filter { (positive[it.key] ?: 0.0) >= 5 && !isSkippedRecently(it.key) }
                .sortedByDescending { positive[it.key] }.take(30),
            "artists" to discoverRanked.filter { staticKnownFactor(it) > 0 }.take(30),
            "discover" to discoverRanked.take(30),
            "liked" to likedTracks,
            "again" to againTracks,
        )
    }

    private fun canonical(key: String) = alias[key] ?: key

    private fun isSkippedRecently(key: String): Boolean {
        val canonicalKey = canonical(key)
        if ((trackRating[canonicalKey] ?: 0) == 1) return false
        val event = latestPlay[canonicalKey] ?: return false
        return event.weight < 0 && now - event.time < 30 * DAY
    }

    private fun seedStrength(key: String): Double {
        val canonicalKey = canonical(key)
        val rating = trackRating[canonicalKey] ?: 0
        if (rating == -1 || isSkippedRecently(canonicalKey)) return 0.0
        var strength = 0.0
        if (rating == 1) strength += 2.5
        val positive = positiveScore[canonicalKey] ?: 0.0
        if (positive > 0.0) strength += 1.0 + (positive / 3.0).coerceAtMost(2.0)
        return strength.coerceAtMost(4.0)
    }

    private fun currentStrength(key: String?): Double {
        if (key == null) return 0.0
        val canonicalKey = canonical(key)
        if ((trackRating[canonicalKey] ?: 0) == -1 || isSkippedRecently(canonicalKey)) return 0.0
        val base = seedStrength(canonicalKey)
        return if (canonicalKey in byId) maxOf(base, 2.5) else base
    }

    private fun directRelation(
        key: String,
        boundary: String?,
        current: Double,
        session: String?,
        sessionStrength: Double,
    ): Double {
        var extra = 0.0
        if (boundary != null && current > 0.0 && key != boundary) {
            if (key in outgoing[boundary].orEmpty()) extra += 8.0 + minOf(current, 4.0)
            if (key in incoming[boundary].orEmpty()) extra += 3.5 + current * 0.5
        }
        if (session != null && session != boundary && sessionStrength > 0.0 && key != session) {
            if (key in outgoing[session].orEmpty()) extra += 4.0
            if (key in incoming[session].orEmpty()) extra += 1.5
        }
        return extra
    }

    private fun artistAffinity(track: SoundTrack): Double {
        var found = false
        var result = 0.0
        for (form in formsByKey[track.key].orEmpty()) {
            val value = affinityByForm[form] ?: continue
            if (!found || value > result) {
                result = value
                found = true
            }
        }
        return if (found) result else 0.0
    }

    private fun isFollowedArtist(track: SoundTrack) =
        formsByKey[track.key].orEmpty().any { it in followedArtistForms }

    private fun staticKnownFactor(track: SoundTrack): Double {
        val full = normalize(track.artist)
        val parts = artistParts(track.artist)
        val main = parts.firstOrNull()
        if (full.isNotEmpty() && full in knownArtists) return 1.0
        if (main != null && main in knownArtists) return 1.0
        if (parts.any { it in knownArtists }) return 0.55
        return 0.0
    }

    private fun knownFactorWith(track: SoundTrack, extra: Set<String>): Double {
        val base = staticKnownFactor(track)
        if (base >= 1.0 || extra.isEmpty()) return base
        val full = normalize(track.artist)
        val parts = artistParts(track.artist)
        val main = parts.firstOrNull()
        if ((full.isNotEmpty() && full in extra) || (main != null && main in extra)) return 1.0
        if (parts.any { it in extra }) return maxOf(base, 0.55)
        return base
    }

    private fun positiveSourceCount(track: SoundTrack): Int {
        val key = track.key
        var count = 0
        if ((trackRating[key] ?: 0) == 1) count++
        if ((positiveScore[key] ?: 0.0) > 0.05 || (completionScore[key] ?: 0.0) > 0.05) count++
        if (key in followed || isFollowedArtist(track)) count++
        if (!track.online) count++
        if (artistAffinity(track) > 0.2) count++
        if ((relation[key] ?: 0.0) > 0.05) count++
        return count
    }

    private fun staticNewRelevance(track: SoundTrack): Double {
        if (familiar(track)) return 0.0
        val key = track.key
        val known = staticKnownFactor(track)
        val affinity = artistAffinity(track)
        val related = relation[key] ?: 0.0
        var relevance = 0.0
        if (known > 0.0) relevance += 6.0 * known
        if (affinity > 0.15) relevance += minOf(affinity, 6.0) * 0.4
        if (related > 0.1) relevance += minOf(related, 8.0) * 0.6
        if (positiveSourceCount(track) >= 2) relevance += 1.5
        relevance += minOf(maxOf(scores[key] ?: 0.0, 0.0), 6.0) * 0.35
        return relevance
    }

    private fun familiar(track: SoundTrack) =
        !track.online || track.key in last || (trackRating[track.key] ?: 0) == 1

    private fun isQualityFamiliar(track: SoundTrack, score: Double): Boolean {
        if (!familiar(track)) return false
        val key = track.key
        if (isSkippedRecently(key)) return false
        if ((trackRating[key] ?: 0) == 1) return true
        if (!track.online) return true
        if ((completionScore[key] ?: 0.0) > 0.0) return true
        if ((positiveScore[key] ?: 0.0) > 0.0) return true
        if (key in followed || isFollowedArtist(track)) return true
        if (artistAffinity(track) > 0.2) return true
        return score >= 0.5
    }

    private fun diversifyByArtist(order: List<SoundTrack>): List<SoundTrack> {
        if (order.isEmpty()) return order
        val groups = LinkedHashMap<String, MutableList<SoundTrack>>()
        for (track in order) {
            val artist = artists[track.key].orEmpty().ifEmpty { "key:${track.key}" }
            groups.getOrPut(artist) { mutableListOf() }.add(track)
        }
        val result = ArrayList<SoundTrack>(order.size)
        var round = 0
        while (result.size < order.size) {
            var added = false
            for (group in groups.values) {
                if (round < group.size) {
                    result.add(group[round])
                    added = true
                }
            }
            if (!added) break
            round++
        }
        return result
    }

    fun next(
        count: Int,
        mode: MixMode,
        previous: List<String>,
        seed: String?,
        exclude: Set<String> = emptySet(),
        offset: Int = 0,
    ): List<SoundTrack> {
        if (count <= 0) return emptyList()
        // Keep the initial fifty excluded throughout this batch when fresh tracks remain.
        val recent = (recentKeys.reversed() + previous.map { canonical(it) }).takeLast(50).toMutableList()
        val excluded = exclude.mapTo(mutableSetOf()) { canonical(it) }
        val candidates = pool.filterNot { it.key in excluded }
        if (previous.isEmpty() && candidates.size == 1) return candidates

        val boundary = ((previous.lastOrNull() ?: seed)?.let { canonical(it) }) ?: recent.lastOrNull()
        val boundaryStrength = currentStrength(boundary)
        val sessionKey = seed?.let { canonical(it) }?.takeIf { it != boundary }
        val sessionStrength = sessionKey?.let { seedStrength(it) } ?: 0.0
        val extraKnown = mutableSetOf<String>()
        if (boundaryStrength > 0.0) boundary?.let { byId[it] }?.let { extraKnown += artistForms(it.artist) }
        if (sessionStrength > 0.0) sessionKey?.let { byId[it] }?.let { extraKnown += artistForms(it.artist) }

        val neighbors = if ((previous.isNotEmpty() || seed != null) && boundary != null && boundaryStrength > 0 && boundary in audio)
            audio.mapValues { (key, _) -> audio.similarity(boundary, key) } else emptyMap()
        val result = mutableListOf<SoundTrack>()
        for (i in 0 until count) {
            val position = i + offset
            val wantsFamiliar = (position % 10 * mode.familiar) % 10 < mode.familiar
            val lastKey = recent.lastOrNull()
            val available = candidates.filter { it.key != lastKey }
            if (available.isEmpty()) break
            val lastArtist = lastKey?.let { artists[it] }.orEmpty()
            val seen = recent.withIndex().associate { it.value to it.index }
            val recentArtists = recent.takeLast(20).mapNotNull { artists[it] }.filter { it.isNotEmpty() }
            val artistCounts = recentArtists.groupingBy { it }.eachCount()

            // Apply recency before mode quotas so a lone familiar song cannot monopolize the queue.
            val fresh = available.filterNot { it.key in seen }
            val eligible = fresh.ifEmpty { listOf(available.minBy { seen.getValue(it.key) }) }
            val choices = eligible.map { track ->
                val key = track.key
                val dynamic = directRelation(key, boundary, boundaryStrength, sessionKey, sessionStrength)
                val score = (scores[key] ?: 0.0) + dynamic + 6.0 * (neighbors[key] ?: 0.0)
                val fam = familiar(track)
                val skipped = isSkippedRecently(key)
                val factor = knownFactorWith(track, extraKnown)
                val affinity = artistAffinity(track)
                val follows = key in followed || isFollowedArtist(track)
                var relevance = 0.0
                if (!fam) {
                    if (factor > 0.0) relevance += 6.0 * factor
                    if (affinity > 0.15) relevance += minOf(affinity, 6.0) * 0.4
                    if (score > 0.0) relevance += minOf(score, 8.0) * 0.45
                    if (follows) relevance += 1.5
                    if (positiveSourceCount(track) >= 2) relevance += 1.5
                }
                val relevant = !fam && key !in seen && !skipped && (trackRating[key] ?: 0) != -1 && relevance >= 1.0
                val quality = isQualityFamiliar(track, score)
                Choice(track, fam, quality, relevant, relevance, score, skipped)
            }

            fun rank(choice: Choice): Double {
                val key = choice.track.key
                val artist = artists[key].orEmpty()
                var value = choice.score
                if (choice.relevant) value += minOf(choice.relevance, 8.0) * 0.35
                if (lastArtist.isNotEmpty() && artist == lastArtist) value -= 150.0
                val repeats = if (artist.isNotEmpty()) artistCounts[artist] ?: 0 else 0
                if (repeats > 0) value -= repeats * 18.0
                value += random.nextDouble(0.0, 0.4)
                return value
            }

            fun pick(list: List<Choice>): Choice? = if (list.isEmpty()) null else list.maxByOrNull { rank(it) }

            val fam = choices.filter { it.familiar }
            val unfamiliar = choices.filterNot { it.familiar }
            val relevantNew = choices.filter { it.relevant }
            val qualityFam = choices.filter { it.quality }
            val freshFam = fam.filterNot { it.skipped }
            val freshUnfamiliar = unfamiliar.filterNot { it.skipped }
            val chosen = when {
                wantsFamiliar -> pick(qualityFam) ?: pick(freshFam) ?: pick(relevantNew) ?:
                    pick(freshUnfamiliar) ?: pick(choices)
                mode == MixMode.NEW && hasPreferenceSignals ->
                    pick(relevantNew) ?: pick(qualityFam) ?: pick(freshFam) ?:
                        pick(freshUnfamiliar) ?: pick(choices)
                else -> pick(relevantNew) ?: pick(freshUnfamiliar) ?: pick(qualityFam) ?:
                    pick(freshFam) ?: pick(choices)
            } ?: break
            recent += chosen.track.key
            result += chosen.track
        }
        return result
    }
}
