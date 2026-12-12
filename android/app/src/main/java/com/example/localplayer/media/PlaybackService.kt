package com.example.localplayer.media

import android.app.PendingIntent
import android.content.Intent
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.example.localplayer.core.AppLog
import com.example.localplayer.MainActivity
import com.example.localplayer.web.AndroidOnlineMusic
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Фоновое воспроизведение.
 *
 * Сервис живёт вне UI: Media3 сам показывает уведомление с обложкой и управлением,
 * обрабатывает наушники, звонки и экран блокировки. UI общается с ним только через
 * [PlayerController] и не знает про ExoPlayer.
 */
@AndroidEntryPoint
@androidx.annotation.OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {

    private var mediaSession: MediaSession? = null
    @Inject internal lateinit var effects: PlaybackEffects
    @Inject internal lateinit var online: AndroidOnlineMusic
    @Inject lateinit var audio: YouTubeAudio
    @Inject internal lateinit var sound: com.example.localplayer.sound.SoundRepository
    private val scope = MainScope()
    @Volatile private var localCrossfade = false

    override fun onCreate() {
        super.onCreate()

        val renderers = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(
                context: android.content.Context,
                enableFloatOutput: Boolean,
                enableAudioTrackPlaybackParams: Boolean,
            ): AudioSink {
                val output = DefaultAudioSink.Builder(context)
                    .setAudioProcessors(arrayOf(effects.processor()))
                    .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                    .build()
                return CrossfadeAudioSink(output) { if (localCrossfade) effects.transitionMs else 0L }
            }
        }
        val sources = OnlineMediaSourceFactory(this, online, audio)
        val player = ExoPlayer.Builder(this, renderers)
            .setMediaSourceFactory(sources)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                /* handleAudioFocus = */ true,
            )
            // Пауза, когда выдернули наушники или отключился Bluetooth.
            .setHandleAudioBecomingNoisy(true)
            // Не даём процессору уснуть во время воспроизведения с выключенным экраном.
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build()
        scope.launch { effects.volume.collect { player.volume = it } }

        player.addListener(
            object : Player.Listener {
                override fun onEvents(player: Player, events: Player.Events) {
                    if (events.containsAny(Player.EVENT_MEDIA_ITEM_TRANSITION, Player.EVENT_TIMELINE_CHANGED,
                            Player.EVENT_SHUFFLE_MODE_ENABLED_CHANGED) && player.nextMediaItemIndex != C.INDEX_UNSET) {
                        val next = player.getMediaItemAt(player.nextMediaItemIndex)
                        if (next.mediaId.startsWith("online:youtube:") && (next.radioSession == null || sound.allowed)) {
                            online.prepare("youtube", next.mediaId.removePrefix("online:youtube:"))
                        }
                    }
                    if (events.containsAny(Player.EVENT_TIMELINE_CHANGED, Player.EVENT_REPEAT_MODE_CHANGED)) {
                        localCrossfade = player.mediaItemCount > 1 && player.repeatMode != Player.REPEAT_MODE_ONE &&
                            (0 until player.mediaItemCount).all {
                                player.getMediaItemAt(it).localConfiguration?.uri?.scheme == "file"
                            }
                    }
                }

                override fun onPlayerError(error: PlaybackException) {
                    AppLog.w("Playback error: ${error.errorCodeName}")
                }
            },
        )

        player.addListener(SoundPlayback(player, scope, sound, online))
        mediaSession = MediaSession.Builder(this, player)
            .setSessionActivity(openAppIntent())
            .build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    /**
     * Пользователь смахнул приложение из недавних. Если музыка не играет —
     * сервис больше не нужен; если играет, продолжаем (это обычное поведение плеера).
     */
    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = mediaSession?.player
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        scope.cancel()
        mediaSession?.run {
            player.release()
            release()
        }
        mediaSession = null
        super.onDestroy()
    }

    /** Тап по уведомлению открывает приложение. */
    private fun openAppIntent(): PendingIntent {
        val intent = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private companion object {
        const val TAG = "Melodown"
    }
}
