# SoundTube for Android

Listen to YouTube Music and SoundCloud in one app. Add tracks from both to the same playlist, download them for offline listening, or start a personalized mix from a song you like. SoundTube runs on your phone. You only need a computer if you want to transfer your desktop library.

**[Download the Android APK](https://github.com/Denisplokhikh/SoundTube/releases?q=android-v)** · [Build and test (in Russian)](android/README.md#сборка) · [Desktop and web versions](https://github.com/Denisplokhikh/SoundTube/tree/main-desktop)

Android 8.0 or later · `arm64-v8a` and `x86_64` · English and Russian

## Install or update

Open the latest [Android release](https://github.com/Denisplokhikh/SoundTube/releases?q=android-v) and expand **Assets**. Choose the APK for your device.

| Device | File |
| --- | --- |
| Most Android phones and tablets (ARM64) | `SoundTube-…-android.apk` |
| x86_64 devices and emulators | `SoundTube-…-android-x86_64.apk` |

To update, install the APK over your existing official build. If you're switching from the universal APK on an x86_64 device, install the x86_64 APK manually once. SoundTube will then select the right build for future updates.

## Screenshots from SoundTube 1.6.0

| My Sound | Player | Artist |
| :---: | :---: | :---: |
| [![Personalized mix featuring The Weeknd](docs/screenshots/android/my-sound.png)](docs/screenshots/android/my-sound.png) | [![Blinding Lights by The Weeknd](docs/screenshots/android/player.png)](docs/screenshots/android/player.png) | [![Popular tracks by Daft Punk](docs/screenshots/android/artist.png)](docs/screenshots/android/artist.png) |
| **Liked songs** | **Album** | **Track menu** |
| [![Liked songs including Levitating, Viva La Vida and bad guy](docs/screenshots/android/liked.png)](docs/screenshots/android/liked.png) | [![Discovery by Daft Punk](docs/screenshots/android/album.png)](docs/screenshots/android/album.png) | [![Track menu for One More Time](docs/screenshots/android/track-menu.png)](docs/screenshots/android/track-menu.png) |

## Get recommendations with My Sound

1. On **Home**, find a song you like and tap the sound bars icon next to it. If you already have YouTube tracks in your library, you can also tap **Listen** in the **My Sound** card.
2. Choose **More familiar**, **Balanced**, or **More new**. You can switch modes while listening. The current song keeps playing and the new setting applies to what comes next.
3. Tap the heart to save a track to **Liked songs** or the minus sign to keep it out of your mix. You can restore hidden tracks in **Settings**.

My Sound uses InnerTubeX to get recommendations from YouTube Music only. When you're offline, the mix plays downloaded YouTube tracks. You can restrict online recommendations to Wi-Fi and still use mobile data for search and playback.

## Library and downloads

- **Connect YouTube Music** to see your playlists in **Library** and sync likes both ways. You can skip sign-in. If a track requires an account, go to **Settings → YouTube Music → Sign in**.
- **Tap the heart** to like a song without downloading it. If you already have a copy on your phone, SoundTube plays that file. Removing a like keeps the file on your device.
- **Open the ⋯ menu** to download a track from YouTube or SoundCloud, start a mix from a supported track, or visit the artist's page. You can add downloaded songs to playlists or remove them from your device.
- **Tap the download arrow in Liked songs** to see how many tracks are missing from your phone. Confirm to download them one at a time. SoundTube skips tracks already in the queue. Check progress in **Downloads**.

## Player and artists

Tap the artwork, song title, or artist name in the mini player to open the full player. Open **Queue** to see what's next or jump to another song.

Tap the artist's photo or name in the full player to open their page. If a track has several artists, choose one to see their popular songs, albums, and related artists.

Tap **Follow** to save an artist under **Library → My artists**. SoundTube stores your follows on this device and leaves your YouTube subscriptions unchanged.

In **Settings**, you can change the theme, font, and startup tab, clear your listening history, or reset your ratings.
