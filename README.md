# SoundTube dev · NewPipeExtractor

Тестовая Android-сборка от 12 декабря 2026 года. Устанавливается поверх SoundTube dev. Основная версия использует отдельный пакет.

[Скачать APK](https://media.githubusercontent.com/media/Denisplokhikh/SoundTube/refs/heads/apk/newpipe-dev/SoundTube-dev-NewPipe.apk)

В настройках воспроизведения YouTube можно выбрать NewPipeExtractor или прежнюю связку InnerTube и yt-dlp. После переключения заново выберите трек. Поиск использует YouTube Music в обоих режимах.

## License and corresponding source

The combined experimental Android application is distributed under [GNU GPL version 3](COPYING), without warranty. Original SoundTube components retain their MIT notices. This test build adds YouTube Music search, two selectable streaming paths, isolated caches, playback diagnostics and tests to SoundTube 123e1c6.

- [SoundTube source and build scripts for this APK](SoundTube-dev-source.zip)
- [NewPipeExtractor v0.27.1 source, including build scripts and notices](NewPipeExtractor-v0.27.1-source.zip), unmodified from TeamNewPipe/NewPipeExtractor commit 6ce85c1af05bbb854bae73f8936fd9f75bb8f9e1.

Extract SoundTube-dev-source.zip. With JDK 17 and Android SDK 35 installed, run the following in the extracted project. Gradle retrieves the pinned NewPipeExtractor release from JitPack.

```sh
cd android
bash gradlew -PsideBySide :app:testDebugUnitTest :app:assembleDebug
```

The output is android/app/build/outputs/apk/debug/app-debug.apk. Local debug builds use your own signing key.
