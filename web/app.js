const $ = (selector) => document.querySelector(selector);
const audioElements = [android?.audio || $("#audio"), $("#audio-next")];
let [audio, spareAudio] = audioElements;
let playbackOffset = null;
const crossfadeGains = new Map();
let crossfade = null;
let crossfadeTimer = null;
let crossfadeEnabled = localStorage.getItem("melodown.crossfade.enabled") !== "0";
let crossfadeDuration = clamp(
  Math.round(Number(localStorage.getItem("melodown.crossfade.seconds")) || 5), 3, 10,
);
/** Окно Tauri; в браузере остаётся null, и кнопки окна не показываются. */
let appWindow = null;

// «Дзен»: столько миллисекунд без активности — и прячем весь интерфейс.
const ZEN_IDLE_MS = 10_000;

// Как часто перепроверяем новые релизы на GitHub.
const UPDATE_CHECK_MS = 30 * 60 * 1000;
const RELEASES_URL = "https://github.com/Denisplokhikh/SoundTube/releases";

// Виртуализация длинных списков треков.
// Высота строки списка. На телефоне строки выше, поэтому виртуализация
// должна считать ту же величину, что и CSS.
let ROW_HEIGHT = document.documentElement.classList.contains("mobile") ? 60 : 50;
const VIRTUAL_BUFFER = 8;
let LIST_PADDING_TOP = 6;

/* ---------- локализация ---------- */

/** Все подписи интерфейса. Русский и английский живут рядом: ключи общие. */
const MESSAGES = {
  ru: {
    "nav.library": "Библиотека",
    "nav.downloads": "Загрузки",
    "nav.settings": "Настройки",
    "playlists.title": "Плейлисты",
    "playlists.create": "Создать плейлист",
    "stats.tracks": "треков",
    "stats.onDisk": "на диске",
    "search.placeholder": "Поиск по библиотеке и интернету",
    "search.title": "Результаты поиска",
    "search.more": "Показать ещё",
    "online.loading": "Ищу…",
    "online.download": "Скачать",
    "online.saved": "В библиотеке",
    "online.queued": "В очереди загрузок",
    "online.failed": "Ошибка поиска. Повторить",
    "online.playError": "{source} не предоставил аудио для «{title}». Нажмите на трек, чтобы повторить.",
    "similar.defaultTitle": "Похожие",
    "similar.title": "Похожие на «{title}»",
    "similar.back": "Назад",
    "similar.loading": "Ищу похожие…",
    "similar.empty": "Похожих треков не найдено",
    "similar.missing": "Не найдено онлайн",
    "similar.manual": "Искать вручную",
    "similar.inLibrary": "В библиотеке",
    "similar.download": "Скачать",
    "similar.failed": "Не удалось загрузить похожие",
    "similar.retry": "Повторить",
    "library.rescan": "Пересканировать папку",
    "library.export": "Экспорт библиотеки для телефона",
    "sync.exported": "Экспортировано треков: {count}. Файл: {path}",
    "sync.exportedPartial": "Экспортировано треков: {count}. Без ссылки: {skipped}. Файл: {path}",
    "sync.failed": "Не удалось экспортировать: {message}",
    "library.scanning": "Сканирую папку…",
    "library.playAll": "Играть всё",
    "update.checking": "Проверяю обновления…",
    "update.badge": "Обновление",
    "update.badgeVersion": "Обновление {version}",
    "update.titleVersion": "Доступна версия {version} — открыть страницу загрузки",
    "update.title": "Доступна новая версия — открыть страницу загрузки",
    "update.opening": "Открываю страницу загрузки в браузере…",
    "update.downloading": "Скачиваю обновление…",
    "update.installTitle": "Установить версию {version} и перезапустить SoundTube",
    "update.installing": "Устанавливаю обновление…",
    "update.failed": "Не удалось установить обновление. Попробуйте ещё раз.",
    "apkUpdate.settings": "Обновление приложения",
    "apkUpdate.title": "Доступно обновление",
    "apkUpdate.version": "Версия {version}",
    "apkUpdate.current": "Установлена версия {version}",
    "apkUpdate.latest": "У вас последняя версия · {version}",
    "apkUpdate.check": "Проверить обновления",
    "apkUpdate.details": "Посмотреть обновление",
    "apkUpdate.download": "Скачать",
    "apkUpdate.skip": "Пропустить версию",
    "apkUpdate.hint": "После загрузки Android попросит подтвердить установку.",
    "apkUpdate.progress": "Скачивание обновления",
    "apkUpdate.cancel": "Отменить скачивание",
    "apkUpdate.downloading": "Скачивание обновления… {percent}%",
    "apkUpdate.ready": "Обновление скачано и готово к установке.",
    "apkUpdate.install": "Установить",
    "apkUpdate.checkError": "Не удалось проверить обновления. Попробуйте ещё раз.",
    "apkUpdate.downloadError": "Не удалось скачать обновление. Проверьте сеть и свободное место.",
    "apkUpdate.invalidError": "Проверка файла обновления не пройдена.",
    "apkUpdate.permissionError": "Разрешите SoundTube устанавливать приложения из этого источника.",
    "apkUpdate.installError": "Не удалось открыть установщик Android.",
    "views.library": "Библиотека",
    "views.downloads": "Загрузки",
    "columns.title": "Название",
    "columns.album": "Альбом",
    "columns.duration": "Время",
    "playlist.rename": "Переименовать",
    "playlist.remove": "Удалить",
    "playlist.created": "Плейлист «{name}» создан",
    "playlist.fallback": "плейлист",
    "playlist.added": "Добавлено в «{name}»",
    "playlist.already": "«{track}» уже в «{name}»",
    "playlist.deleteConfirm": "Удалить плейлист «{name}»?\nФайлы на диске останутся.",
    "playlist.deleted": "Плейлист удалён",
    "playlist.missing": "{count} недоступно",
    "dialog.newPlaylistTitle": "Новый плейлист",
    "dialog.newPlaylistText": "Соберите треки в одну коллекцию — название всегда можно поменять.",
    "dialog.newPlaylistTextTrack": "Трек «{track}» отправится в новый плейлист.",
    "dialog.renameTitle": "Переименовать плейлист",
    "dialog.renameText": "Новое название для «{name}».",
    "dialog.nameLabel": "Название",
    "dialog.namePlaceholder": "Например, ночная поездка",
    "dialog.create": "Создать",
    "dialog.save": "Сохранить",
    "dialog.cancel": "Отмена",
    "dialog.close": "Закрыть",
    "dialog.emptyError": "Введите название плейлиста",
    "dialog.duplicateError": "Плейлист с таким названием уже есть",
    "downloads.subtitle": "Вставьте ссылку на плейлист или трек",
    "downloads.format": "Формат файла",
    "downloads.formatAsIs": "как есть",
    "downloads.submit": "Скачать",
    "downloads.submitting": "Разбираю…",
    "player.nothingPlaying": "Ничего не играет",
    "player.selectTrack": "Выберите трек в библиотеке",
    "player.fullscreen": "Открыть полноэкранный плеер",
    "window.minimize": "Свернуть окно",
    "window.maximize": "Развернуть окно",
    "window.restore": "Восстановить окно",
    "window.close": "Закрыть окно",
    "player.fullscreenPlayer": "Полноэкранный плеер",
    "player.collapse": "Свернуть (Esc)",
    "player.shuffle": "Перемешать",
    "player.prev": "Предыдущий",
    "player.play": "Играть",
    "player.next": "Следующий",
    "player.repeatOff": "Повтор выключен",
    "player.repeatAll": "Повтор: весь список",
    "player.repeatOne": "Повтор: один трек",
    "player.position": "Позиция",
    "player.volume": "Громкость",
    "player.sound": "Звук",
    "player.mute": "Выключить звук",
    "player.unmute": "Включить звук",
    "player.lyrics": "Текст песни",
    "lyrics.notFound": "Текст песни не найден",
    "lyrics.error": "Не удалось загрузить текст",
    "lyrics.errorHint": "Сервер не ответил на запрос. Попробуйте ещё раз, а если не поможет — перезапустите проигрыватель.",
    "lyrics.instrumental": "Инструментал",
    "lyrics.instrumentalHint": "В этой записи нет вокала, поэтому текста не будет.",
    "lyrics.noTrack": "Ничего не играет",
    "lyrics.noTrackHint": "Включите трек — текст подтянется сам.",
    "lyrics.unsynced": "Без таймкодов",
    "lyrics.retry": "Искать снова",
    "lyrics.seekHint": "Перемотать на {time}",
    "lyrics.source.lrclib": "LRCLIB",
    "lyrics.source.description": "из описания трека",
    "lyrics.source.ovh": "lyrics.ovh",
    "lyrics.source.lrc": "локальный .lrc",
    "lyrics.source.embedded": "из тегов файла",
    "language.switch": "Сменить язык — English",
    "theme.label": "Тема",
    "theme.phosphor": "Фосфор",
    "theme.midnight": "Полночь",
    "theme.graphite": "Графит",
    "theme.ultraviolet": "Ультрафиолет",
    "theme.paper": "Бумага",
    "settings.title": "Настройки",
    "settings.subtitle": "Воспроизведение, оформление и перенос библиотеки",
    "settings.crossfade": "Плавный переход",
    "settings.crossfadeToggle": "Плавно смешивать треки",
    "settings.crossfadeDuration": "Длительность перехода",
    "settings.crossfadeSeconds": "{seconds} с",
    "settings.language": "Язык",
    "settings.theme": "Цветовая тема",
    "settings.font": "Шрифт интерфейса",
    "settings.folder": "Папка для скачивания",
    "settings.folderHint": "Новые треки сохраняются сюда: Артист/Альбом/…",
    "settings.folderCurrent": "Сейчас:",
    "settings.folderPlaceholder": "Например: D:\\Music\\Melodown",
    "settings.save": "Сохранить",
    "settings.saved": "Папка сохранена: {path}",
    "settings.reset": "Сбросить",
    "settings.resetDone": "Вернута папка по умолчанию: {path}",
    "settings.failed": "Не удалось сохранить: {message}",
    "settings.export": "Экспорт треков",
    "settings.exportHint": "Экспорт треков в JSON файл.",
    "settings.exportSave": "Сохранить файл",
    "settings.import": "Импорт из JSON",
    "settings.importHint": "Импортируйте треки из JSON файла.",
    "settings.importPick": "Выбрать файл",
    "settings.importRun": "Импортировать",
    "settings.noFile": "Сначала выберите файл",
    "settings.importBadFile": "Это не похоже на файл экспорта SoundTube",
    "settings.imported":
      "Плейлистов: {created} новых, {updated} обновлено. Треков добавлено: {added}, пропущено: {skipped}. Источников обновлено: {sources}.",
    "settings.importedQueued":
      "В очередь на скачивание: {queued} — одной задачей «Импорт библиотеки» в «Загрузках»: её можно раскрыть, посмотреть треки и отменить.",
    "empty.notFound": "Ничего не найдено",
    "empty.tryAnother": "Попробуйте изменить запрос.",
    "empty.playlistEmpty": "Плейлист пуст",
    "empty.playlistHint": "Откройте библиотеку и добавьте треки через меню «⋯» в строке трека.",
    "empty.libraryEmpty": "Библиотека пуста",
    "empty.libraryHint": "Перейдите в «Загрузки» и вставьте ссылку на плейлист.",
    "empty.short": "Пока пусто",
    "track.removeFromPlaylist": "Удалить из плейлиста",
    "track.removeAria": "Удалить {title} из плейлиста",
    "track.downloaded": "Уже скачано",
    "track.exportMusic": "Экспортировать в Music",
    "track.more": "Ещё",
    "track.actionsAria": "Действия с {title}",
    "track.deleteConfirm":
      "Удалить файл «{title}»?\nОн будет удалён с устройства без возможности восстановления.",
    "track.deleted": "Удалено: {title}",
    "track.delete": "Удалить",
    "queue.empty": "Очередь пуста",
    "queue.noTracks": "Нет треков для воспроизведения",
    "error.http": "Ошибка {status}",
    "error.play": "Не удалось воспроизвести: {message}",
    "error.playFile": "Не удалось воспроизвести файл",
    "jobs.emptyTitle": "Задач пока нет",
    "jobs.emptyHint": "Вставьте ссылку на плейлист YouTube Music или сет SoundCloud.",
    "jobs.retry": "Повторить",
    "jobs.delete": "Удалить",
    "jobs.loadingTracks": "загружаю список…",
    "jobs.done": "готово",
    "jobs.failed": "с ошибкой",
    "kind.playlist": "плейлист",
    "kind.set": "сет",
    "kind.track": "трек",
    "kind.sync": "импорт библиотеки",
    "platform.mixed": "разные площадки",
    "jobs.doneToast": "Скачано: {title}",
    "jobs.partialToast": "Часть треков не скачалась: {title}",
    "jobs.deleteConfirm": "Удалить задачу из списка? Скачанные файлы останутся.",
    "menu.addToPlaylist": "Добавить в плейлист",
    "menu.newPlaylist": "Новый плейлист",
    "menu.similar": "Показать похожие",
    "menu.deleteFromDisk": "Удалить с устройства",
    "status.pending": "в очереди",
    "status.running": "качает",
    "status.done": "готово",
    "status.partial": "частично",
    "status.failed": "ошибка",
    "status.skipped": "пропущен",
    "trackStatus.pending": "ждёт",
    "trackStatus.downloading": "качает…",
    "trackStatus.done": "ok",
    "trackStatus.failed": "ошибка",
    "trackStatus.skipped": "дубликат",
    "nav.playlists": "Плейлисты",
    "playlists.subtitle": "Системные и ваши плейлисты",
    "lan.title": "Телефон",
    "lan.hint": "Доступ к библиотеке с телефона по домашней сети. ПК должен быть включён.",
    "lan.enable": "Разрешить доступ по локальной сети",
    "lan.url": "Адрес:",
    "lan.copy": "Копировать",
    "lan.pin": "PIN:",
    "lan.newPin": "Новый PIN",
    "lan.steps": "Откройте адрес в Chrome на телефоне, введите PIN и добавьте страницу на главный экран.",
    "lan.firewall": "Если телефон не открывает адрес, разрешите порт 8765 для частной сети в брандмауэре Windows.",
    "lan.restarting": "Перезапускаю сервер…",
    "lan.restarted": "Доступ по локальной сети включён",
    "lan.stopped": "Доступ по локальной сети выключен",
    "lan.failed": "Не удалось переключить режим: {message}",
    "lan.copied": "Адрес скопирован",
    "lan.pinChanged": "PIN обновлён",
    "lan.confirm": "Переключить режим? Активные загрузки прервутся.",
    "lan.offline": "Нет связи с ПК",
    "lan.retry": "Повторить",
    "lan.offlineHint": "Проверьте, что ПК включён и SoundTube запущен в той же Wi-Fi.",
  },
  en: {
    "nav.library": "Library",
    "nav.downloads": "Downloads",
    "nav.settings": "Settings",
    "playlists.title": "Playlists",
    "playlists.create": "Create playlist",
    "stats.tracks": "tracks",
    "stats.onDisk": "on disk",
    "search.placeholder": "Search library and internet",
    "search.title": "Search results",
    "search.more": "Show more",
    "online.loading": "Searching…",
    "online.download": "Download",
    "online.saved": "In library",
    "online.queued": "Added to downloads",
    "online.failed": "Search failed. Retry",
    "online.playError": "{source} could not play “{title}”. Select the track to retry.",
    "similar.defaultTitle": "Similar tracks",
    "similar.title": "Similar to “{title}”",
    "similar.back": "Back",
    "similar.loading": "Looking for similar tracks…",
    "similar.empty": "No similar tracks found",
    "similar.missing": "Not found online",
    "similar.manual": "Search manually",
    "similar.inLibrary": "In library",
    "similar.download": "Download",
    "similar.failed": "Could not load similar tracks",
    "similar.retry": "Retry",
    "library.rescan": "Rescan folder",
    "library.export": "Export library for phone",
    "sync.exported": "Exported {count} tracks. File: {path}",
    "sync.exportedPartial": "Exported {count} tracks. Without source: {skipped}. File: {path}",
    "sync.failed": "Export failed: {message}",
    "library.scanning": "Scanning folder…",
    "library.playAll": "Play all",
    "update.checking": "Checking for updates…",
    "update.badge": "Update",
    "update.badgeVersion": "Update {version}",
    "update.titleVersion": "Version {version} is available — open the download page",
    "update.title": "A new version is available — open the download page",
    "update.opening": "Opening the download page in your browser…",
    "update.downloading": "Downloading update…",
    "update.installTitle": "Install version {version} and restart SoundTube",
    "update.installing": "Installing update…",
    "update.failed": "Could not install the update. Please try again.",
    "apkUpdate.settings": "App updates",
    "apkUpdate.title": "Update available",
    "apkUpdate.version": "Version {version}",
    "apkUpdate.current": "Installed version {version}",
    "apkUpdate.latest": "You're up to date · {version}",
    "apkUpdate.check": "Check for updates",
    "apkUpdate.details": "View update",
    "apkUpdate.download": "Download",
    "apkUpdate.skip": "Skip this version",
    "apkUpdate.hint": "After downloading, Android will ask you to confirm installation.",
    "apkUpdate.progress": "Downloading update",
    "apkUpdate.cancel": "Cancel download",
    "apkUpdate.downloading": "Downloading update… {percent}%",
    "apkUpdate.ready": "The update is downloaded and ready to install.",
    "apkUpdate.install": "Install",
    "apkUpdate.checkError": "Could not check for updates. Please try again.",
    "apkUpdate.downloadError": "Could not download the update. Check your connection and free space.",
    "apkUpdate.invalidError": "The update file could not be verified.",
    "apkUpdate.permissionError": "Allow SoundTube to install apps from this source.",
    "apkUpdate.installError": "Could not open the Android installer.",
    "views.library": "Library",
    "views.downloads": "Downloads",
    "columns.title": "Title",
    "columns.album": "Album",
    "columns.duration": "Time",
    "playlist.rename": "Rename",
    "playlist.remove": "Delete",
    "playlist.created": "Playlist “{name}” created",
    "playlist.fallback": "playlist",
    "playlist.added": "Added to “{name}”",
    "playlist.already": "“{track}” is already in “{name}”",
    "playlist.deleteConfirm": "Delete playlist “{name}”?\nThe files on disk will stay.",
    "playlist.deleted": "Playlist deleted",
    "playlist.missing": "{count} unavailable",
    "dialog.newPlaylistTitle": "New playlist",
    "dialog.newPlaylistText": "Keep your tracks together — you can rename it anytime.",
    "dialog.newPlaylistTextTrack": "“{track}” will be added to the new playlist.",
    "dialog.renameTitle": "Rename playlist",
    "dialog.renameText": "A new name for “{name}”.",
    "dialog.nameLabel": "Name",
    "dialog.namePlaceholder": "e.g. Night drive",
    "dialog.create": "Create",
    "dialog.save": "Save",
    "dialog.cancel": "Cancel",
    "dialog.close": "Close",
    "dialog.emptyError": "Enter a playlist name",
    "dialog.duplicateError": "A playlist with this name already exists",
    "downloads.subtitle": "Paste a link to a playlist or a track",
    "downloads.format": "File format",
    "downloads.formatAsIs": "as is",
    "downloads.submit": "Download",
    "downloads.submitting": "Parsing…",
    "player.nothingPlaying": "Nothing is playing",
    "player.selectTrack": "Pick a track in your library",
    "player.fullscreen": "Open fullscreen player",
    "window.minimize": "Minimize window",
    "window.maximize": "Maximize window",
    "window.restore": "Restore window",
    "window.close": "Close window",
    "player.fullscreenPlayer": "Fullscreen player",
    "player.collapse": "Collapse (Esc)",
    "player.shuffle": "Shuffle",
    "player.prev": "Previous",
    "player.play": "Play",
    "player.next": "Next",
    "player.repeatOff": "Repeat off",
    "player.repeatAll": "Repeat: whole queue",
    "player.repeatOne": "Repeat: one track",
    "player.position": "Position",
    "player.volume": "Volume",
    "player.sound": "Sound",
    "player.mute": "Mute",
    "player.unmute": "Unmute",
    "player.lyrics": "Lyrics",
    "lyrics.notFound": "Lyrics not found",
    "lyrics.error": "Could not load lyrics",
    "lyrics.errorHint": "The server did not answer. Try again, and restart the player if it keeps failing.",
    "lyrics.instrumental": "Instrumental",
    "lyrics.instrumentalHint": "There are no vocals in this recording, so there are no lyrics.",
    "lyrics.noTrack": "Nothing is playing",
    "lyrics.noTrackHint": "Start a track and the lyrics will follow.",
    "lyrics.unsynced": "Unsynced",
    "lyrics.retry": "Search again",
    "lyrics.seekHint": "Jump to {time}",
    "lyrics.source.lrclib": "LRCLIB",
    "lyrics.source.description": "from the track description",
    "lyrics.source.ovh": "lyrics.ovh",
    "lyrics.source.lrc": "local .lrc",
    "lyrics.source.embedded": "from file tags",
    "language.switch": "Switch language — Русский",
    "theme.label": "Theme",
    "theme.phosphor": "Phosphor",
    "theme.midnight": "Midnight",
    "theme.graphite": "Graphite",
    "theme.ultraviolet": "Ultraviolet",
    "theme.paper": "Paper",
    "settings.title": "Settings",
    "settings.subtitle": "Playback, appearance and library transfer",
    "settings.crossfade": "Crossfade",
    "settings.crossfadeToggle": "Blend between tracks",
    "settings.crossfadeDuration": "Transition duration",
    "settings.crossfadeSeconds": "{seconds} s",
    "settings.language": "Language",
    "settings.theme": "Color theme",
    "settings.font": "Interface font",
    "settings.folder": "Download folder",
    "settings.folderHint": "New tracks are saved here: Artist/Album/…",
    "settings.folderCurrent": "Current:",
    "settings.folderPlaceholder": "e.g. D:\\Music\\Melodown",
    "settings.save": "Save",
    "settings.saved": "Folder saved: {path}",
    "settings.reset": "Reset",
    "settings.resetDone": "Default folder restored: {path}",
    "settings.failed": "Couldn't save: {message}",
    "settings.export": "Track export",
    "settings.exportHint": "Export tracks to a JSON file.",
    "settings.exportSave": "Save file",
    "settings.import": "Import from JSON",
    "settings.importHint": "Import tracks from a JSON file.",
    "settings.importPick": "Choose file",
    "settings.importRun": "Import",
    "settings.noFile": "Choose a file first",
    "settings.importBadFile": "This doesn't look like a SoundTube export file",
    "settings.imported":
      "Playlists: {created} new, {updated} updated. Tracks added: {added}, skipped: {skipped}. Sources updated: {sources}.",
    "settings.importedQueued":
      "Queued for download: {queued} — as one “Library import” job in Downloads: expand it to see the tracks or cancel it.",
    "empty.notFound": "Nothing found",
    "empty.tryAnother": "Try a different search.",
    "empty.playlistEmpty": "Playlist is empty",
    "empty.playlistHint": "Open the library and add tracks with the “⋯” menu on a track row.",
    "empty.libraryEmpty": "Library is empty",
    "empty.libraryHint": "Go to Downloads and paste a playlist link.",
    "empty.short": "Empty for now",
    "track.removeFromPlaylist": "Remove from playlist",
    "track.removeAria": "Remove {title} from the playlist",
    "track.downloaded": "Already downloaded",
    "track.exportMusic": "Export to Music",
    "track.more": "More",
    "track.actionsAria": "Actions for {title}",
    "track.deleteConfirm":
      "Delete the file “{title}”?\nIt will be removed from your device permanently.",
    "track.deleted": "Deleted: {title}",
    "track.delete": "Delete",
    "queue.empty": "The queue is empty",
    "queue.noTracks": "No tracks to play",
    "error.http": "Error {status}",
    "error.play": "Couldn't play: {message}",
    "error.playFile": "Couldn't play the file",
    "jobs.emptyTitle": "No tasks yet",
    "jobs.emptyHint": "Paste a YouTube Music playlist link or a SoundCloud set.",
    "jobs.retry": "Retry",
    "jobs.delete": "Delete",
    "jobs.loadingTracks": "loading tracks…",
    "jobs.done": "done",
    "jobs.failed": "failed",
    "kind.playlist": "playlist",
    "kind.set": "set",
    "kind.track": "track",
    "kind.sync": "library import",
    "platform.mixed": "mixed platforms",
    "jobs.doneToast": "Downloaded: {title}",
    "jobs.partialToast": "Some tracks failed: {title}",
    "jobs.deleteConfirm": "Delete this task from the list? Downloaded files will stay.",
    "menu.addToPlaylist": "Add to playlist",
    "menu.newPlaylist": "New playlist",
    "menu.similar": "Show similar",
    "menu.deleteFromDisk": "Delete from device",
    "status.pending": "queued",
    "status.running": "downloading",
    "status.done": "done",
    "status.partial": "partial",
    "status.failed": "error",
    "status.skipped": "skipped",
    "trackStatus.pending": "waiting",
    "trackStatus.downloading": "downloading…",
    "trackStatus.done": "ok",
    "trackStatus.failed": "error",
    "trackStatus.skipped": "duplicate",
    "nav.playlists": "Playlists",
    "playlists.subtitle": "System and your playlists",
    "lan.title": "Phone",
    "lan.hint": "Access the library from a phone on your home network. The PC must stay on.",
    "lan.enable": "Allow access over the local network",
    "lan.url": "Address:",
    "lan.copy": "Copy",
    "lan.pin": "PIN:",
    "lan.newPin": "New PIN",
    "lan.steps": "Open the address in Chrome on the phone, enter the PIN and add the page to the home screen.",
    "lan.firewall": "If the phone can't open the address, allow port 8765 for private networks in Windows Firewall.",
    "lan.restarting": "Restarting the server…",
    "lan.restarted": "Local network access enabled",
    "lan.stopped": "Local network access disabled",
    "lan.failed": "Couldn't switch the mode: {message}",
    "lan.copied": "Address copied",
    "lan.pinChanged": "PIN updated",
    "lan.confirm": "Switch the mode? Active downloads will be interrupted.",
    "lan.offline": "No connection to the PC",
    "lan.retry": "Retry",
    "lan.offlineHint": "Make sure the PC is on and SoundTube is running on the same Wi-Fi.",
  },
};

const SIZE_UNITS = {
  ru: ["Б", "КБ", "МБ", "ГБ", "ТБ"],
  en: ["B", "KB", "MB", "GB", "TB"],
};

/** Порядок совпадает с точками в переключателе темы. */
const THEMES = ["phosphor", "midnight", "graphite", "ultraviolet", "paper"];

// ?theme=paper — посмотреть схему по ссылке, не меняя сохранённый выбор.
const requestedTheme = new URLSearchParams(window.location.search).get("theme");
const storedTheme = localStorage.getItem("melodown.theme");

const state = {
  lang: localStorage.getItem("melodown.lang") === "en" ? "en" : "ru",
  theme: THEMES.includes(requestedTheme)
    ? requestedTheme
    : THEMES.includes(storedTheme)
      ? storedTheme
      : "phosphor",
  updateInfo: null,
  view: "library",
  tracks: [],
  visible: [],
  totalSize: 0,
  currentId: null,
  queue: [],
  queueIndex: -1,
  repeat: localStorage.getItem("melodown.repeat") || "off",
  shuffle: localStorage.getItem("melodown.shuffle") === "1",
  playing: false,
  seeking: false,
  jobs: [],
  jobDetails: new Map(),
  jobDetailRequests: new Map(),
  jobDetailSignatures: new Map(),
  jobsRequest: 0,
  jobsSignature: "",
  expandedJobs: new Set(),
  previousJobStatuses: new Map(),
  pollTimer: null,
  libraryLoaded: false,
  libraryDirty: false,
  playlists: [],
  playlistsLoaded: false,
  jobsLoaded: false,
  settings: null,
  settingsLoaded: false,
  playlistId: null,
  playlistName: "",
  playlistTracks: [],
  playlistMissing: 0,
  toastTimer: null,
  fullscreen: false,
  zen: false,
  zenTimer: null,
  lyricsOpen: localStorage.getItem("melodown.lyrics") === "1",
  lyricsPath: null,
  lyricsLoading: false,
  lyricsData: null,
  lyricsToken: 0,
  lyricsActiveIndex: -1,
  lyricsUserScrollUntil: 0,
};

function t(key, params = null) {
  const table = MESSAGES[state.lang] || MESSAGES.ru;
  let value = table[key] ?? MESSAGES.ru[key] ?? key;
  if (params) {
    for (const [name, replacement] of Object.entries(params)) {
      value = value.split(`{${name}}`).join(String(replacement));
    }
  }
  return value;
}

/** Подпись по префиксу и статусу; неизвестный статус показываем как есть. */
function label(prefix, value) {
  const key = `${prefix}.${value}`;
  const table = MESSAGES[state.lang] || MESSAGES.ru;
  return table[key] ?? MESSAGES.ru[key] ?? value;
}

/** «12 треков» / «12 tracks» — в русском нужен plural, в английском хватает s. */
function trackCountLabel(count) {
  if (state.lang === "ru") {
    return `${count} ${plural(count, "трек", "трека", "треков")}`;
  }
  return `${count} ${count === 1 ? "track" : "tracks"}`;
}

function applyStaticTranslations() {
  for (const node of document.querySelectorAll("[data-i18n]")) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll("[data-i18n-title]")) {
    node.title = t(node.dataset.i18nTitle);
  }
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  }
  for (const node of document.querySelectorAll("[data-i18n-aria-label]")) {
    node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel));
  }
}

/** Перерисовывает всё, что собирается в JS: списки и динамические подписи. */
function applyLanguage() {
  document.documentElement.lang = state.lang;
  applyStaticTranslations();
  if (android) {
    mySound.translate();
    artistProfiles.translate();
  }
  applyTheme();

  for (const button of document.querySelectorAll("[data-lang-choice]")) {
    button.classList.toggle("active", button.dataset.langChoice === state.lang);
  }

  updateRepeatUI();
  updateLyricsUI();
  syncVolumeUI();
  syncCrossfadeSettings();
  if (state.updateInfo !== null) renderUpdateBadge(state.updateInfo);
  if (androidUpdate) renderAndroidUpdate();

  if (similarOpen && similarSeed) {
    $("#similar-title").textContent = t("similar.title", { title: similarSeed.title });
    $("#similar-subtitle").textContent = similarSeed.artist || "";
    renderSimilarList();
    setSimilarFeedback(similarFeedback);
  }

  if (android && state.playlistId === "sys:liked") state.playlistName = mySound.text("liked");
  $("#tracks-title").textContent = state.view === "playlist" ? state.playlistName : t("views.library");
  if (state.view === "playlist") updatePlaylistSubtitle();
  else updateStats();

  if (state.libraryLoaded || state.view === "playlist") renderTracks();
  if (state.jobsLoaded) renderJobs();
  if (state.playlistsLoaded) renderPlaylists();
  if (state.settingsLoaded) renderSettings();
  closeTrackMenu();
  if (nameDialogResolve) fillNameDialogLabels();

  const playing = currentTrack();
  if (playing) updateNowPlaying(playing);
  else setNowPlaceholders();

  renderLyrics();
  if (state.fullscreen) syncFullscreen();
  syncWindowState();
}

function setLanguage(lang) {
  state.lang = lang === "en" ? "en" : "ru";
  localStorage.setItem("melodown.lang", state.lang);
  applyLanguage();
  if (android) api("/api/preferences", { method: "POST", body: JSON.stringify({ language: state.lang }) });
}

/** Палитра живёт в themes.css, здесь только выбор и запоминание. */
function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  for (const button of document.querySelectorAll("[data-theme-choice]")) {
    button.setAttribute("aria-checked", button.dataset.themeChoice === state.theme ? "true" : "false");
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  if (meta && bg) meta.setAttribute("content", bg);
  if (android && /^#[0-9a-f]{6}$/i.test(bg)) {
    api("/api/android/system-bars", { method: "POST", body: JSON.stringify({ background: bg }) })
      .catch(() => {});
  }
}

function setTheme(theme) {
  if (!THEMES.includes(theme)) return;
  state.theme = theme;
  localStorage.setItem("melodown.theme", theme);
  applyTheme();
  if (android) api("/api/preferences", { method: "POST", body: JSON.stringify({ theme }) });
}

function setNowPlaceholders() {
  if (android) artistProfiles.player(null);
  $("#now-title").textContent = t("player.nothingPlaying");
  $("#now-artist").textContent = t("player.selectTrack");
  $("#fs-title").textContent = t("player.nothingPlaying");
  $("#fs-artist").textContent = t("player.selectTrack");
  updateTitlebarTrack(null);
}

/** Компактный статус в шапке: артист — название, без дублирования плеера. */
function updateTitlebarTrack(track) {
  const node = $("#titlebar-now");
  const artist = $("#titlebar-now-artist");
  const title = $("#titlebar-now-title");
  if (!node) return;

  if (!track) {
    artist.textContent = "";
    title.textContent = "";
    node.classList.remove("has-track", "is-paused", "solo");
    node.disabled = true;
    return;
  }

  artist.textContent = track.artist || "";
  title.textContent = track.title || "";
  node.disabled = false;
  node.classList.add("has-track");
  node.classList.toggle("solo", !track.artist);
  node.classList.toggle("is-paused", !state.playing);
  const label = track.artist ? `${track.artist} — ${track.title}` : track.title;
  node.title = `${label} · ${t("player.fullscreen")}`;
  node.setAttribute("aria-label", node.title);
}

function esc(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
}

function formatTime(seconds) {
  if (!seconds || Number.isNaN(Number(seconds)) || !Number.isFinite(Number(seconds))) {
    return "0:00";
  }
  const total = Math.round(Number(seconds));
  const minutes = Math.floor(total / 60);
  const rest = String(total % 60).padStart(2, "0");
  return `${minutes}:${rest}`;
}

function formatSize(bytes) {
  const units = SIZE_UNITS[state.lang] || SIZE_UNITS.ru;
  if (!bytes) return `0 ${units[0]}`;
  let value = Number(bytes);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function streamUrl(track) {
  if (track.source_id && !track.relative_path) return `/api/online/${track.source}/${encodeURIComponent(track.source_id)}`;
  return `/api/stream?path=${encodeURIComponent(track.relative_path)}`;
}

function artworkUrl(track) {
  if (!track.relative_path) return track.thumbnail || "/icons/icon-192.png";
  return `/api/artwork?path=${encodeURIComponent(track.relative_path)}&v=2`;
}

async function api(path, options = {}) {
  if (android) return android.request(path, options);
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });

  if (!response.ok) {
    let message = t("error.http", { status: response.status });
    try {
      const data = await response.json();
      if (data && data.detail) {
        message = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
      }
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }

  if (response.status === 204) return null;
  return response.json();
}

function showToast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.hidden = false;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 4200);
}

/* ---------- библиотека ---------- */

function updateStats() {
  $("#stat-tracks").textContent = state.tracks.length;
  $("#stat-size").textContent = formatSize(state.totalSize);
  if (state.view === "playlist") return;
  if (!state.libraryLoaded) {
    $("#tracks-sub").textContent = t("library.scanning");
    return;
  }
  $("#tracks-sub").textContent = state.tracks.length
    ? `${trackCountLabel(state.tracks.length)} · ${formatSize(state.totalSize)}`
    : t("empty.short");
}

function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** Треки текущего экрана: библиотека или открытый плейлист. */
function activeTracks() {
  if (state.view === "offline") return state.tracks.filter(track => track.relative_path);
  return state.view === "playlist" ? state.playlistTracks : state.tracks;
}

const onlineSources = { youtube: "YouTube", soundcloud: "SoundCloud" };
let onlineGroups = {};
let onlineQuery = "";
let onlineRequest;
let onlineSearchTimer = null;
let composingSearch = false;
let searchOriginScroll = 0;
const LIBRARY_SEARCH_PAGE_SIZE = 20;
let librarySearchLimit = LIBRARY_SEARCH_PAGE_SIZE;
let preparedNextId;
let nativePlaybackStart = null;
const savingOnline = new Set();
const searchTracks = {};
let similarOpen = false;
let similarSeed = null;
let similarItems = [];
let similarFeedback = null;
let similarRequest = null;
let similarOriginScroll = 0;

function prepareOnlineTrack(track) {
  if (!track?.source_id || track.relative_path) return;
  api(`${streamUrl(track)}/prepare`, { method: "POST" }).catch(() => {});
}

function searchRow(track, action = "", showSeed = android && state.view === "sound") {
  const current = track.id === state.currentId ? " current" : "";
  const metadata = [track.artist, track.album].filter(Boolean).join(" · ");
  return `<div class="online-row"><button type="button" class="online-play${current}" data-play="${esc(track.id)}">
    <img src="${esc(artworkUrl(track))}" alt="" loading="lazy" decoding="async" onerror="this.remove()">
    <span class="online-meta"><strong>${esc(track.title)}</strong><small>${esc(metadata)}</small></span>
    <span>${track.duration ? formatTime(track.duration) : ""}</span></button>${action}${showSeed ? mySound.seedButton(track) : ""}</div>`;
}

function renderLibrarySearch() {
  const query = onlineQuery.toLowerCase();
  const tracks = state.tracks.filter(track =>
    `${track.title} ${track.artist} ${track.album || ""}`.toLowerCase().includes(query),
  );
  searchTracks.library = tracks;
  const rows = tracks.slice(0, librarySearchLimit).map(track => searchRow(track));
  if (tracks.length > librarySearchLimit) {
    rows.push(`<button type="button" class="ghost" data-search-more>${esc(t("search.more"))}</button>`);
  }
  $("#search-library").innerHTML = rows.join("") || esc(t(state.libraryLoaded ? "empty.notFound" : "online.loading"));
}

function renderOnlineGroup(source) {
  const group = onlineGroups[source];
  const saved = new Map(state.tracks.filter(track => track.source_url && track.relative_path).map(track => [track.source_url, track]));
  const tracks = (group?.rows || []).map(result => saved.get(result.source_url) || result);
  searchTracks[source] = tracks;
  let content;
  if (group?.error) {
    content = `<button type="button" class="ghost" data-retry="${source}">${esc(t("online.failed"))}</button>`;
  } else if (!group?.rows) content = esc(t("online.loading"));
  else if (!tracks.length) content = esc(t("empty.notFound"));
  else content = tracks.map(track => {
    const action = track.relative_path ? esc(t("online.saved")) :
      `<button type="button" class="ghost" data-save="${esc(track.id)}" ${savingOnline.has(track.id) ? "disabled" : ""}>${esc(t("online.download"))}</button>`;
    return searchRow(track, action);
  }).join("");
  $(`#search-${source}`).innerHTML = content;
}

async function fetchOnlineGroup(source, query, signal, retry = false) {
  const group = {};
  onlineGroups[source] = group;
  if (retry) renderOnlineGroup(source);
  try {
    group.rows = await api(`/api/search?${new URLSearchParams({ source, q: query })}`, { signal });
  } catch {
    group.error = true;
  }
  if (!signal.aborted) {
    renderOnlineGroup(source);
    prepareOnlineTrack(searchTracks[source].find(track => !track.relative_path));
  }
}

function clearSearchRequest() {
  if (android) $("#search-artists").hidden = true;
  clearTimeout(onlineSearchTimer);
  onlineSearchTimer = null;
  onlineRequest?.abort();
  onlineRequest = null;
  onlineQuery = "";
  onlineGroups = {};
  for (const source of ["library", ...Object.keys(onlineSources)]) searchTracks[source] = [];
}

function updateSearch(immediate = false) {
  closeSimilar();
  const query = $("#search").value.trim();
  if (android && (state.view === "playlist" || state.view === "offline")) {
    $(".main").scrollTop = 0;
    renderTracks();
    return;
  }
  if (query === onlineQuery) {
    if (immediate && onlineSearchTimer !== null) {
      clearTimeout(onlineSearchTimer);
      startOnlineSearch(onlineQuery, onlineRequest.signal);
    }
    return;
  }
  const wasSearching = Boolean(onlineQuery);
  if (!wasSearching) {
    searchOriginScroll = $(".main").scrollTop;
    closeTrackMenu();
    if (state.libraryDirty) loadLibrary(true);
  }
  clearSearchRequest();
  onlineQuery = query;
  librarySearchLimit = LIBRARY_SEARCH_PAGE_SIZE;
  syncSearchView();
  $(".main").scrollTop = query ? 0 : searchOriginScroll;
  renderTracks();
  if (!query) return;
  onlineRequest = new AbortController();
  const { signal } = onlineRequest;
  if (immediate) startOnlineSearch(query, signal);
  else onlineSearchTimer = setTimeout(() => startOnlineSearch(query, signal), 350);
}

function startOnlineSearch(query, signal) {
  onlineSearchTimer = null;
  if (signal.aborted) return;
  if (android) artistProfiles.search(query, signal);
  for (const source of Object.keys(onlineSources)) fetchOnlineGroup(source, query, signal);
}

async function onlineAction(event) {
  const button = event.target.closest("button");
  if (!button || !onlineQuery) return;
  const source = button.closest("[data-search-group]").dataset.searchGroup;
  if (source === "artists") return;
  const tracks = searchTracks[source];
  const { play, save, retry } = button.dataset;
  if (button.hasAttribute("data-search-more")) {
    const firstNewRow = librarySearchLimit;
    librarySearchLimit += LIBRARY_SEARCH_PAGE_SIZE;
    renderLibrarySearch();
    $("#search-library").querySelectorAll("[data-play]")[firstNewRow]?.focus();
    return;
  }
  if (retry) return fetchOnlineGroup(source, onlineQuery, onlineRequest.signal, true);
  if (play) return playFromList(play, tracks);
  const track = tracks.find(track => track.id === save);
  if (!track || savingOnline.has(save)) return;
  savingOnline.add(save);
  button.disabled = true;
  try {
    await importSource(track.source_url);
    showToast(t("online.queued"));
    await loadJobs();
  } catch (error) {
    showToast(error.message);
  } finally {
    savingOnline.delete(save);
    if (onlineQuery && searchTracks[source].some(item => item.id === save)) renderOnlineGroup(source);
  }
}

function setSimilarFeedback(message) {
  similarFeedback = message;
  const status = $("#similar-status");
  status.textContent = message ? t(`similar.${message}`) : "";
  status.hidden = !message;
  status.classList.toggle("is-error", message === "failed" || message === "timeout");
  $("#similar-retry").hidden = !message || message === "loading";
}

function closeSimilar({ restore = true } = {}) {
  if (!similarOpen) return;
  similarOpen = false;
  similarRequest?.abort();
  similarRequest = null;
  similarSeed = null;
  similarItems = [];
  $("#similar-list").innerHTML = "";
  $("#view-similar").hidden = true;
  if (restore) {
    syncSearchView();
    $(".main").scrollTop = similarOriginScroll;
  }
}

function openSimilar(track) {
  if (!track?.relative_path) return;
  if (android) artistProfiles.close();
  closeTrackMenu();
  closeSimilar({ restore: false });

  similarOpen = true;
  similarSeed = track;
  similarOriginScroll = $(".main").scrollTop;
  $("#similar-title").textContent = t("similar.title", { title: track.title });
  $("#similar-subtitle").textContent = track.artist || "";
  syncSearchView();
  $(".main").scrollTop = 0;
  return loadSimilar(track);
}

async function loadSimilar(track, { refresh = false } = {}) {
  similarRequest?.abort();
  const controller = new AbortController();
  similarRequest = controller;
  const timeout = setTimeout(() => controller.abort(), 55000);
  setSimilarFeedback("loading");

  const params = new URLSearchParams({ path: track.relative_path, limit: "20", preview: "1" });
  const request = () => api(`/api/similar?${params}`, { signal: controller.signal });
  try {
    let data = await request();
    if (similarRequest !== controller) return;
    if (data.online_status === "pending") {
      showSimilarItems(data.items);
      params.delete("preview");
      if (refresh) params.set("refresh", "1");
      data = await request();
      if (similarRequest !== controller) return;
    }

    params.delete("refresh");
    params.set("poll", "1");
    while (data.online_status === "pending") {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (similarRequest !== controller) return;
      data = await request();
      if (similarRequest !== controller) return;
    }

    if (data.online_status === "timeout" || data.online_status === "failed") {
      if (!similarItems.length) showSimilarItems(data.items);
      setSimilarFeedback(data.online_status);
      return;
    }
    showSimilarItems(data.items);
    setSimilarFeedback(similarItems.length ? null : "empty");
  } catch (error) {
    if (similarRequest === controller) {
      setSimilarFeedback(error.name === "AbortError" ? "timeout" : "failed");
    }
  } finally {
    clearTimeout(timeout);
    if (similarRequest === controller) similarRequest = null;
  }
}

function showSimilarItems(items) {
  similarItems = (items || []).map((item) => ({
    ...item,
    state: item.in_library ? "local" : item.track ? "ready" : "missing",
  }));
  renderSimilarList();
}

function similarRow(item, index) {
  if (item.state === "local" && !state.tracks.some((track) => track.relative_path === item.path)) {
    item.state = "missing";
  }

  const local =
    item.state === "local"
      ? state.tracks.find((track) => track.relative_path === item.path)
      : null;
  const track = item.state === "ready" ? item.track : local;
  const current = track && track.id === state.currentId ? " current" : "";
  const title = esc(track?.title || item.title);
  const artist = esc(track?.artist || item.artist || "");
  const cover = track
    ? `<img src="${esc(artworkUrl(track))}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
    : `<span class="similar-cover" aria-hidden="true"></span>`;

  let right = "";
  let action = "";
  if (item.state === "local") {
    right = `<span class="similar-badge">${esc(t("similar.inLibrary"))}</span>`;
  } else if (item.state === "ready") {
    right = `<span>${item.track.duration ? esc(formatTime(item.track.duration)) : ""}</span>`;
    action = `<button type="button" class="ghost" data-similar-download="${index}" ${
      savingOnline.has(item.track.id) ? "disabled" : ""
    }>${esc(t("similar.download"))}</button>`;
  } else {
    right = `<span class="similar-status">${esc(t("similar.missing"))}</span>`;
    action = `<button type="button" class="ghost small" data-similar-manual="${index}">${esc(
      t("similar.manual"),
    )}</button>`;
  }

  const disabled = item.state === "missing" ? " disabled" : "";
  return `<div class="online-row">
    <button type="button" class="online-play${current}" data-similar-play="${index}"${disabled}>
      ${cover}
      <span class="online-meta"><strong>${title}</strong><small>${artist}</small></span>
      ${right}
    </button>${action}
  </div>`;
}

function renderSimilarList() {
  $("#similar-list").innerHTML = similarItems.map(similarRow).join("");
}

function playSimilar(index) {
  const item = similarItems[index];
  if (!item) return;
  if (item.state === "local") {
    const tracks = similarItems
      .filter((entry) => entry.state === "local")
      .map((entry) => state.tracks.find((track) => track.relative_path === entry.path))
      .filter(Boolean);
    const track = tracks.find((entry) => entry.relative_path === item.path);
    if (track) playFromList(track.id, tracks);
    return;
  }
  if (item.state === "ready") {
    const tracks = similarItems
      .filter((entry) => entry.state === "ready" && entry.track)
      .map((entry) => entry.track);
    playFromList(item.track.id, tracks);
  }
}

async function downloadSimilar(index) {
  const item = similarItems[index];
  if (item?.state !== "ready" || savingOnline.has(item.track.id)) return;
  savingOnline.add(item.track.id);
  renderSimilarList();
  try {
    await importSource(item.track.source_url);
    showToast(t("online.queued"));
    await loadJobs();
  } catch (error) {
    showToast(error.message);
  } finally {
    savingOnline.delete(item.track.id);
    if (similarOpen) renderSimilarList();
  }
}

function manualSimilar(index) {
  const item = similarItems[index];
  if (!item) return;
  $("#search").value = `${item.artist} ${item.title}`.trim();
  closeSimilar({ restore: false });
  updateSearch(true);
  $("#search").focus();
}

function similarAction(event) {
  if (event.target.closest("[data-similar-retry]")) {
    if (similarSeed) loadSimilar(similarSeed, { refresh: true });
    return;
  }
  const play = event.target.closest("[data-similar-play]");
  if (play) return playSimilar(Number(play.dataset.similarPlay));
  const download = event.target.closest("[data-similar-download]");
  if (download) return downloadSimilar(Number(download.dataset.similarDownload));
  const manual = event.target.closest("[data-similar-manual]");
  if (manual) return manualSimilar(Number(manual.dataset.similarManual));
}

function emptyState(title, hint = "") {
  return `<div class="empty"><strong>${esc(title)}</strong>${esc(hint)}</div>`;
}

let virtualRange = { start: -1, end: -1 };
let pendingScrollUpdate = false;

function renderTracks() {
  if (similarOpen) return;
  if (onlineQuery) {
    renderLibrarySearch();
    for (const source of Object.keys(onlineSources)) renderOnlineGroup(source);
    return;
  }
  if (android) android.renderCollections();
  if (android && state.view === "library") {
    state.visible = [];
    $("#track-list").replaceChildren();
    return;
  }
  const query = android ? $("#search").value.trim().toLowerCase() : "";
  const list = query ? activeTracks().filter(track =>
    `${track.title} ${track.artist}`.toLowerCase().includes(query)) : activeTracks();
  state.visible = list;
  const container = $("#track-list");
  container.classList.toggle("is-playing", state.playing);
  virtualRange = { start: -1, end: -1 };

  if (!list.length) {
    container.style.height = "0px";
    if (state.view === "offline" && !query) {
      container.innerHTML = emptyState(mySound.text("empty"), state.lang === "ru" ? "Здесь появятся скачанные треки." : "Downloads will appear here.");
    } else if (state.view === "playlist") {
      container.innerHTML = state.playlistTracks.length
        ? emptyState(t("empty.notFound"), t("empty.tryAnother"))
        : emptyState(t("empty.playlistEmpty"), isLikedPlaylist() ? mySound.text("likedHint") : t("empty.playlistHint"));
    } else if (!state.tracks.length) {
      container.innerHTML = emptyState(t("empty.libraryEmpty"), t("empty.libraryHint"));
    } else {
      container.innerHTML = emptyState(t("empty.notFound"), t("empty.tryAnother"));
    }
    return;
  }

  container.style.height = `${list.length * ROW_HEIGHT + LIST_PADDING_TOP}px`;
  updateVisibleRows(true);
}

/** Переключает высоту строк при смене мобильной/десктопной раскладки. */
function setMobileRowHeight(height) {
  ROW_HEIGHT = Number(height) || 50;
  renderTracks();
}

function updateVisibleRows(force = false) {
  if (onlineQuery || similarOpen) return;
  const container = $("#track-list");
  const list = state.visible;
  if (!list.length) {
    container.innerHTML = "";
    virtualRange = { start: -1, end: -1 };
    return;
  }

  const main = $(".main");
  const mainRect = main.getBoundingClientRect();
  const listRect = container.getBoundingClientRect();
  const listOffsetTop = listRect.top - mainRect.top + main.scrollTop;

  const viewportTop = main.scrollTop;
  const viewportBottom = viewportTop + main.clientHeight;

  const start = Math.max(
    0,
    Math.floor((viewportTop - listOffsetTop) / ROW_HEIGHT) - VIRTUAL_BUFFER,
  );
  const end = Math.min(
    list.length,
    Math.ceil((viewportBottom - listOffsetTop) / ROW_HEIGHT) + VIRTUAL_BUFFER,
  );

  if (!force && start === virtualRange.start && end === virtualRange.end) return;
  virtualRange = { start, end };

  const rowsHtml = [];
  for (let i = start; i < end; i++) {
    const offset = i * ROW_HEIGHT + LIST_PADDING_TOP;
    const style = `position:absolute;top:0;left:0;right:0;transform:translateY(${offset}px);will-change:transform`;
    rowsHtml.push(trackRow(list[i], i, style));
  }
  container.innerHTML = rowsHtml.join("");
}

function trackRow(track, index, style = "") {
  const current = track.id === state.currentId;
  const action = `<button
          class="row-action"
          type="button"
          data-more="${esc(track.id)}"
          title="${esc(t("track.more"))}"
          aria-label="${esc(t("track.actionsAria", { title: track.title }))}"
        >
          <svg viewBox="0 0 24 24" class="filled" aria-hidden="true">
            <circle cx="5" cy="12" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="19" cy="12" r="1.6" />
          </svg>
        </button>`;

  return `
    <div class="track-row${current ? " current" : ""}" data-id="${esc(track.id)}" data-index="${index}"
         role="button" tabindex="0" aria-label="${esc(track.title)} — ${esc(track.artist)}"
         style="${esc(style)}">
      <div class="t-index">
        <span class="num">${index + 1}</span>
        <span class="bars"><i></i><i></i><i></i></span>
      </div>
      <div class="cover thumb">
        <span class="cover-note">♪</span>
        <img src="${esc(artworkUrl(track))}" alt="" width="38" height="38" loading="lazy" decoding="async" onerror="this.remove()" />
      </div>
      <div class="t-main">
        <div class="t-title">${esc(track.title)}</div>
        <div class="t-artist">${esc(track.artist)}</div>
      </div>
      <div class="t-album">${esc(track.album || "")}</div>
      <div class="t-duration">${track.duration ? formatTime(track.duration) : ""}</div>
      <div class="t-actions">${action}</div>
    </div>
  `;
}

function resetNowPlaying() {
  nativePlaybackStart = null;
  clearCrossfade();
  playbackOffset = null;
  state.currentId = null;
  state.queue = [];
  state.queueIndex = -1;
  state.playing = false;

  audio.pause();
  audio.removeAttribute("src");
  audio.load();

  setNowPlaceholders();
  $("#now-cover").removeAttribute("src");

  $("#fs-album").textContent = "";
  $("#fs-cover").removeAttribute("src");

  $("#total-time").textContent = "0:00";
  $("#fs-total-time").textContent = "0:00";

  ++state.lyricsToken;
  state.lyricsPath = null;
  state.lyricsLoading = false;
  state.lyricsData = null;
  state.lyricsActiveIndex = -1;
  renderLyrics();
  updateLyricsUI();

  setPlaying(false);
  updateTimeline();
  document.title = "SoundTube";
  markCurrentRow();
}

async function deleteTrack(trackId) {
  const track = trackById(trackId);
  const dialog = $("#delete-track-dialog");
  if (!track || dialog.open) return;

  $("#delete-track-text").textContent = t("track.deleteConfirm", { title: track.title });
  dialog.returnValue = "";
  dialog.showModal();
  const confirmed = await new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "delete"), { once: true });
  });
  if (!confirmed) return;

  const isCurrent = trackId === state.currentId;
  if (isCurrent) resetNowPlaying();
  LYRICS_CACHE.delete(track.relative_path);

  try {
    await api(`/api/library?path=${encodeURIComponent(track.relative_path)}`, { method: "DELETE" });
  } catch (error) {
    showToast(error.message);
    return;
  }

  state.tracks = state.tracks.filter((item) => item.id !== trackId);
  if (android) artistProfiles.refreshTracks();
  state.playlistTracks = state.playlistTracks.filter((item) => item.id !== trackId);

  const queueIndex = state.queue.findIndex((item) => item.id === trackId);
  if (queueIndex >= 0) {
    clearCrossfade();
    state.queue.splice(queueIndex, 1);
    if (queueIndex < state.queueIndex) state.queueIndex -= 1;
  }

  state.totalSize = state.tracks.reduce((sum, item) => sum + item.size, 0);
  updateStats();
  updatePlaylistSubtitle();
  renderTracks();
  loadPlaylists();
  if (android && (track.inYoutube || state.playlistId?.startsWith("sys:yt:"))) await loadLibrary(true);
  showToast(t("track.deleted", { title: track.title }));
}

async function loadLibrary(force = false) {
  try {
    const data = await api(`/api/library${force ? "?refresh=true" : ""}`);
    state.tracks = data.entries;
    if (android) artistProfiles.refreshTracks();
    state.totalSize = data.total_size;
    state.libraryLoaded = true;
    if (android) mySound.refresh();
    state.libraryDirty = false;
    if (force && isLikedPlaylist()) await refreshLikedPlaylist();
    if (android && force && state.view === "playlist" && state.playlistId?.startsWith("sys:yt:")) {
      const playlistId = state.playlistId;
      const playlist = await api(`/api/playlists/${encodeURIComponent(playlistId)}`).catch(() => null);
      if (state.view === "playlist" && state.playlistId === playlistId) {
        if (playlist) {
          state.playlistTracks = playlist.entries;
          updatePlaylistSubtitle();
        } else switchView("library");
      }
    }
    updateStats();
    renderTracks();
  } catch (error) {
    showToast(error.message);
  }
}

/* ---------- воспроизведение ---------- */

function startTrack(track) {
  if (android) {
    const playbackStart = track.source_id && !track.relative_path
      ? { id: track.id, time: performance.now() }
      : null;
    nativePlaybackStart = playbackStart;
    showPlayingTrack(track);
    audio.src = streamUrl(track);
    audio.duration = track.duration || 0;
    audio.currentTime = 0;
    audio.dispatchEvent(new Event("loadstart"));
    android.command("start", {
      id: track.relative_path || track.source_id,
      source: track.relative_path ? "" : track.source,
      queue: state.queue.map((entry) => ({
        id: entry.relative_path || entry.source_id,
        source: entry.relative_path ? "" : entry.source,
      })),
    }).then(() => Promise.all([
      android.command("volume", { value: audio.muted ? 0 : audio.volume }),
      android.command("shuffle", { enabled: state.shuffle }),
      android.command("repeat", { mode: state.repeat }),
    ])).catch((error) => {
      if (nativePlaybackStart === playbackStart) nativePlaybackStart = null;
      showToast(error.message);
    });
    return;
  }
  clearCrossfade();
  if (crossfadeEnabled) ensureAudioGraph();
  resumeAudioGraph();
  audio.src = streamUrl(track);
  audio
    .play()
    .catch((error) => {
      if (error.name !== "AbortError") {
        showToast(t("error.play", { message: error.message }));
      }
    });

  showPlayingTrack(track);
}

function showPlayingTrack(track) {
  playbackOffset = null;
  preparedNextId = null;
  state.currentId = track.id;
  updateNowPlaying(track);
  syncAudioDuration();
  markCurrentRow();
  document.title = `${track.title} — ${track.artist}`;
}

function syncCrossfadeSettings() {
  const input = $("#crossfade-duration");
  $("#crossfade-enabled").checked = crossfadeEnabled;
  input.disabled = !crossfadeEnabled;
  input.value = crossfadeDuration;
  const label = t("settings.crossfadeSeconds", { seconds: crossfadeDuration });
  input.setAttribute("aria-valuetext", label);
  $("#crossfade-value").textContent = label;
}

function releaseAudio(element) {
  element.pause();
  if (element.hasAttribute("src")) {
    element.removeAttribute("src");
    element.load();
  }
}

function clearCrossfade() {
  clearInterval(crossfadeTimer);
  crossfadeTimer = null;
  crossfade = null;
  releaseAudio(spareAudio);
  if (vis.ctx) {
    const now = vis.ctx.currentTime;
    for (const [element, gain] of crossfadeGains) {
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(element === audio ? 1 : 0, now);
    }
  }
}

function updateCrossfade() {
  if (crossfade?.start != null) {
    const progress = clamp(
      (spareAudio.currentTime - crossfade.start) / (spareAudio.duration - crossfade.start), 0, 1,
    );
    const now = vis.ctx.currentTime;
    crossfadeGains.get(spareAudio).setTargetAtTime(1 - progress, now, 0.02);
    crossfadeGains.get(audio).setTargetAtTime(progress, now, 0.02);
    return;
  }

  if (!crossfadeEnabled || audio.paused || audio.seeking || state.seeking ||
      vis.ctx?.state !== "running" || !Number.isFinite(audio.duration)) return;

  const remaining = audio.duration - audio.currentTime;
  if (remaining <= 0 || (!crossfade && remaining > crossfadeDuration + 5)) return;
  if (!crossfade) {
    const index = nextQueueIndex(true);
    if (state.repeat === "one" || index === null || state.queue[index].id === state.currentId ||
        !state.queue[index].relative_path) return;
    crossfade = { index, attempted: false, start: null };
    spareAudio.src = streamUrl(state.queue[index]);
  }

  const transition = crossfade;
  // Оставляем у следующего трека запас до конца на смену аудиоэлементов.
  const duration = Math.min(crossfadeDuration, spareAudio.duration - 0.25);
  if (!transition.attempted && spareAudio.readyState >= 3 && remaining <= duration) {
    transition.attempted = true;
    spareAudio.play().then(() => {
      if (crossfade !== transition) return;
      transition.start = audio.currentTime;
      state.queueIndex = transition.index;
      // Управление плеером сразу переходит к новому треку, предыдущий ещё затихает.
      [audio, spareAudio] = [spareAudio, audio];
      showPlayingTrack(state.queue[state.queueIndex]);
      setPlaying(true);
      crossfadeTimer = setInterval(updateCrossfade, 25);
    }).catch(() => {
      if (crossfade === transition) interruptCrossfade();
    });
  }
}

function interruptCrossfade() {
  if (!crossfade?.attempted) return;
  if (crossfade.start !== null) {
    clearCrossfade();
    return;
  }
  const index = crossfade.index;
  clearCrossfade();
  // При сбое следующая песня всё равно запускается обычным способом.
  crossfade = { index, attempted: true, start: null };
}

function finishTrack() {
  if (crossfade?.start != null) clearCrossfade();
  nextTrack(true);
}

/** Обновляет подсветку текущего трека без перерисовки всего списка. */
function markCurrentRow() {
  for (const row of document.querySelectorAll("#track-list .track-row, #online-results [data-play], #view-artist [data-play]")) {
    row.classList.toggle("current", (row.dataset.id || row.dataset.play) === state.currentId);
  }
}

function updateNowPlaying(track) {
  $("#now-title").textContent = track.title;
  $("#now-title").title = track.title;
  if (android) artistProfiles.player(track);
  else {
    $("#now-artist").textContent = track.artist;
    $("#now-artist").title = track.artist;
    $("#fs-artist").textContent = track.artist;
  }

  const image = $("#now-cover");
  const coverUrl = artworkUrl(track);
  image.onerror = () => image.removeAttribute("src");
  if (image.getAttribute("src") !== coverUrl) image.src = coverUrl;

  const cover = $("#fs-cover");
  let fullUrl = coverUrl;
  if (android && !track.relative_path) {
    if (/^https:\/\/(?:yt3|lh3)\.googleusercontent\.com\//.test(coverUrl)) {
      fullUrl = coverUrl.replace(/=w\d+-h\d+/, "=w1200-h1200");
    } else if (/^https:\/\/i[12]\.sndcdn\.com\//.test(coverUrl)) {
      fullUrl = coverUrl.replace(/-(?:large|small|t\d+x\d+|crop)(?=\.)/, "-t1080x1080");
    }
  }
  cover.onerror = () => {
    if (cover.getAttribute("src") !== coverUrl) cover.src = coverUrl;
    else cover.removeAttribute("src");
  };
  if (cover.getAttribute("src") !== fullUrl) cover.src = fullUrl;

  $("#fs-title").textContent = track.title;
  $("#fs-album").textContent = track.album || "";
  $("#fs-title").title = track.title;

  updateTitlebarTrack(track);
  updateLyricsUI();

  if (state.fullscreen) refreshVisualPalette(track);

  if (!android && "mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || "",
      artwork: [{ src: coverUrl, sizes: "512x512" }],
    });
  }

  // метаданные меняют высоту скрытых блоков — центрируем обложку заново
  updateZenShift();

  if (state.lyricsOpen || state.lyricsPath === (track.relative_path || track.id)) {
    ensureTrackLyrics(track);
  }
}

/* ---------- текст песни (LRCLIB / .lrc) ---------- */

const LYRICS_CACHE = new Map();
const LYRICS_CACHE_LIMIT = 80;

function rememberLyrics(path, data) {
  LYRICS_CACHE.set(path, data);
  if (LYRICS_CACHE.size > LYRICS_CACHE_LIMIT) {
    LYRICS_CACHE.delete(LYRICS_CACHE.keys().next().value);
  }
}

function updateLyricsUI() {
  const fsPlayer = $("#fullscreen-player");
  const panel = $("#fs-lyrics-panel");
  const fsBtn = $("#fs-lyrics");
  const barBtn = $("#lyrics-toggle");
  if (fsPlayer) fsPlayer.classList.toggle("has-lyrics", state.lyricsOpen);
  if (panel) panel.setAttribute("aria-hidden", state.lyricsOpen ? "false" : "true");

  if (fsBtn) {
    fsBtn.classList.toggle("active", state.lyricsOpen);
    fsBtn.setAttribute("aria-pressed", state.lyricsOpen ? "true" : "false");
  }
  if (barBtn) {
    const barActive = state.fullscreen && state.lyricsOpen;
    barBtn.classList.toggle("active", barActive);
    barBtn.setAttribute("aria-pressed", barActive ? "true" : "false");
  }
}

function setLyricsOpen(open) {
  state.lyricsOpen = Boolean(open);
  localStorage.setItem("melodown.lyrics", state.lyricsOpen ? "1" : "0");
  updateLyricsUI();

  if (state.lyricsOpen) {
    exitZen({ restart: false });
    clearZenTimer();
    const track = currentTrack();
    if (track) ensureTrackLyrics(track);
    else renderLyrics();
    requestAnimationFrame(() => syncLyricsProgress(true));
    setTimeout(() => {
      if (state.lyricsOpen) syncLyricsProgress(true);
    }, 260);
  } else {
    scheduleZen();
  }
}

function toggleLyricsFromBar() {
  if (!state.fullscreen) {
    setLyricsOpen(true);
    setFullscreen(true);
    return;
  }
  setLyricsOpen(!state.lyricsOpen);
}

async function ensureTrackLyrics(track, { refresh = false } = {}) {
  if (!track) {
    ++state.lyricsToken;
    state.lyricsPath = null;
    state.lyricsLoading = false;
    state.lyricsData = null;
    state.lyricsActiveIndex = -1;
    renderLyrics();
    return;
  }

  const path = track.relative_path || track.id;
  if (!refresh && state.lyricsPath === path && (state.lyricsLoading || state.lyricsData)) {
    return;
  }

  if (!refresh && LYRICS_CACHE.has(path)) {
    ++state.lyricsToken;
    state.lyricsPath = path;
    state.lyricsLoading = false;
    state.lyricsData = LYRICS_CACHE.get(path);
    state.lyricsActiveIndex = -1;
    state.lyricsUserScrollUntil = 0;
    renderLyrics();
    return;
  }

  const token = ++state.lyricsToken;
  state.lyricsPath = path;
  state.lyricsLoading = true;
  state.lyricsData = null;
  state.lyricsActiveIndex = -1;
  state.lyricsUserScrollUntil = 0;
  renderLyrics();

  try {
    const params = new URLSearchParams();
    let endpoint = "/api/lyrics";
    if (track.relative_path) {
      params.set("path", track.relative_path);
      if (refresh) params.set("refresh", "true");
    } else {
      endpoint = `${streamUrl(track)}/lyrics`;
      if (android && refresh) params.set("refresh", "true");
      params.set("title", track.title);
      params.set("artist", track.artist || "");
      if (track.duration > 0) params.set("duration", track.duration);
    }
    const query = `${endpoint}?${params}`;
    const data = await api(query);
    if (token !== state.lyricsToken) return;
    state.lyricsLoading = false;
    state.lyricsData = data;
    if (data && data.found) rememberLyrics(path, data);
    renderLyrics();
  } catch {
    if (token !== state.lyricsToken) return;
    state.lyricsLoading = false;
    state.lyricsData = {
      path,
      found: false,
      error: true,
      synced: false,
      instrumental: false,
      lines: [],
    };
    renderLyrics();
  }
}

const LYRICS_SOURCE_LABELS = {
  lrclib: "lyrics.source.lrclib",
  description: "lyrics.source.description",
  "lyrics.ovh": "lyrics.source.ovh",
  lrc: "lyrics.source.lrc",
  embedded: "lyrics.source.embedded",
};

function lyricsSourceLabel(source) {
  if (android && ["YouTube Music", "NetEase Cloud Music"].includes(source)) return source;
  const key = LYRICS_SOURCE_LABELS[source];
  return key ? t(key) : "";
}

function renderLyrics() {
  const content = $("#fs-lyrics-content");
  const viewport = $("#fs-lyrics-viewport");
  if (!content) return;

  const track = currentTrack();
  const showState = (html) => {
    content.classList.add("is-state");
    content.setAttribute("role", "status");
    if (viewport) {
      viewport.classList.add("is-state");
      viewport.scrollTop = 0;
    }
    content.innerHTML = html;
  };

  if (!track) {
    showState(`
      <div class="lyrics-empty">
        <p class="lyrics-empty-title">${esc(t("lyrics.noTrack"))}</p>
        <p class="lyrics-empty-text">${esc(t("lyrics.noTrackHint"))}</p>
      </div>
    `);
    return;
  }

  if (state.lyricsLoading) {
    showState(`
      <div class="lyrics-skeleton" aria-hidden="true">
        <span></span><span></span><span></span><span></span><span></span><span></span>
      </div>
    `);
    return;
  }

  const data = state.lyricsData;

  if (data && data.error) {
    showState(`
      <div class="lyrics-empty is-error">
        <p class="lyrics-empty-title">${esc(t("lyrics.error"))}</p>
        <p class="lyrics-empty-text">${esc(t("lyrics.errorHint"))}</p>
        <button class="ghost lyrics-empty-action" type="button" data-lyrics-retry="1">${esc(t("lyrics.retry"))}</button>
      </div>
    `);
    return;
  }

  if (!data || !data.found) {
    showState(`
      <div class="lyrics-empty">
        <p class="lyrics-empty-title">${esc(t("lyrics.notFound"))}</p>
        <button class="ghost lyrics-empty-action" type="button" data-lyrics-retry="1">${esc(t("lyrics.retry"))}</button>
      </div>
    `);
    return;
  }

  if (data.instrumental) {
    showState(`
      <div class="lyrics-empty">
        <p class="lyrics-empty-title">${esc(t("lyrics.instrumental"))}</p>
        <p class="lyrics-empty-text">${esc(t("lyrics.instrumentalHint"))}</p>
      </div>
    `);
    return;
  }

  content.classList.remove("is-state");
  content.removeAttribute("role");
  if (viewport) viewport.classList.remove("is-state");

  if (data.synced && Array.isArray(data.lines) && data.lines.length) {
    content.innerHTML = data.lines
      .map((line, index) => {
        const stamp = formatTime(line.time);
        const text = line.text ? esc(line.text) : "♪";
        return `
          <button
            type="button"
            class="lyric-line"
            data-lyric-index="${index}"
            data-lyric-time="${line.time}"
            title="${esc(t("lyrics.seekHint", { time: stamp }))}"
          >
            <span class="lyric-text">${text}</span>
            <span class="lyric-time">${stamp}</span>
          </button>
        `;
      })
      .join("");
    state.lyricsActiveIndex = -1;
    syncLyricsProgress(true);
    return;
  }

  const source = lyricsSourceLabel(data.source);
  const plainLines = String(data.plain || "")
    .split(/\r?\n/)
    .map((line) => line.trim());
  content.innerHTML = `
    <div class="lyrics-meta">
      <span class="lyrics-plain-badge">${esc(t("lyrics.unsynced"))}</span>
      ${source ? `<span class="lyrics-source">${esc(source)}</span>` : ""}
    </div>
    ${plainLines
      .map((line) => `<p class="lyric-plain-line">${line ? esc(line) : "&nbsp;"}</p>`)
      .join("")}
  `;
}

function syncLyricsProgress(forceScroll = false) {
  const data = state.lyricsData;
  if (!data || !data.synced || !Array.isArray(data.lines) || !data.lines.length) return;

  const lines = data.lines;
  const current = playbackTime() + 0.08;

  let activeIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].time <= current) activeIndex = i;
    else break;
  }

  if (activeIndex === state.lyricsActiveIndex && !forceScroll) return;
  state.lyricsActiveIndex = activeIndex;

  const content = $("#fs-lyrics-content");
  if (!content) return;

  const nodes = content.querySelectorAll(".lyric-line");
  nodes.forEach((node, index) => {
    node.classList.toggle("is-active", index === activeIndex);
    node.classList.toggle("is-past", activeIndex >= 0 && index < activeIndex);
  });

  if (!state.fullscreen || !state.lyricsOpen || activeIndex < 0) return;
  if (!forceScroll && performance.now() < state.lyricsUserScrollUntil) return;

  const viewport = $("#fs-lyrics-viewport");
  const activeNode = nodes[activeIndex];
  if (!viewport || !activeNode) return;

  const targetTop =
    activeNode.offsetTop - viewport.clientHeight / 2 + activeNode.offsetHeight / 2;
  viewport.scrollTo({
    top: Math.max(0, targetTop),
    behavior: "smooth",
  });
}

/* ---------- визуализация полноэкранного плеера ---------- */

const PALETTES = new Map();
const PALETTE_LIMIT = 60;

const vis = {
  ctx: null,
  analyser: null,
  bins: null,
  raf: 0,
  updatedAt: 0,
  pulse: 0,
  energy: 0,
  fluxPeak: 0,
  prev: null,
  failed: false,
  paletteToken: 0,
};

/** Четыре пятна на фоне полноэкранного плеера: дрейф, цвета, сила свечения. */
const ambient = {
  items: [],
  tones: [],
  last: 0,
  time: 0,
  flash: 0,
};
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function rgbToHsl(red, green, blue) {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (!delta) return [0, 0, lightness];

  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue;
  if (max === r) hue = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
  else if (max === g) hue = ((b - r) / delta + 2) / 6;
  else hue = ((r - g) / delta + 4) / 6;

  return [hue * 360, saturation, lightness];
}

function hslColor(tone, alpha = 1) {
  const hue = ((tone.h % 360) + 360) % 360;
  const saturation = Math.round(clamp(tone.s, 0, 1) * 100);
  const lightness = Math.round(clamp(tone.l, 0.08, 0.82) * 100);
  const head = `hsl(${hue.toFixed(0)} ${saturation}% ${lightness}%`;
  return alpha >= 1 ? `${head})` : `${head} / ${alpha})`;
}

/** Палитра по умолчанию — из акцентного цвета темы. */
function accentPalette() {
  const value = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  const match = /^#([0-9a-f]{6})$/i.exec(value);
  const [h, s, l] = match
    ? rgbToHsl(
        parseInt(match[1].slice(0, 2), 16),
        parseInt(match[1].slice(2, 4), 16),
        parseInt(match[1].slice(4, 6), 16),
      )
    : [100, 0.3, 0.55];

  return [
    { h, s: clamp(s, 0.28, 0.7), l: clamp(l, 0.44, 0.6) },
    { h: h + 46, s: clamp(s, 0.24, 0.6), l: 0.52 },
    { h: h - 58, s: clamp(s, 0.2, 0.55), l: 0.48 },
  ];
}

function loadCover(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("обложка не загрузилась"));
    image.src = url;
  });
}

/**
 * Четыре различимых цвета обложки.
 *
 * Отбрасываем всё, что не даст цвета на тёмном фоне: прозрачное, серое,
 * почти чёрное и почти белое. Оттенок внутри корзины считаем по кругу
 * (sin/cos): при обычном усреднении красный на стыке 0°/360° даёт ~180°
 * и превращается в противоположный цвет — отсюда часть «странных» оттенков.
 */
let paletteCanvas = null;
let paletteContext = null;

async function extractPalette(url) {
  const image = await loadCover(url);
  const size = 48;
  if (!paletteCanvas) {
    paletteCanvas = document.createElement("canvas");
    paletteCanvas.width = size;
    paletteCanvas.height = size;
    paletteContext = paletteCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (!paletteContext) return null;

  paletteContext.clearRect(0, 0, size, size);
  paletteContext.drawImage(image, 0, 0, size, size);
  const { data } = paletteContext.getImageData(0, 0, size, size);

  const buckets = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 200) continue;
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s < 0.16 || l < 0.14 || l > 0.9) continue;

    // вес: насыщенный и средний по светлоте цвет заметнее блёклого и тёмного
    const weight = s * (1 - Math.abs(l - 0.55) * 1.15);
    if (weight <= 0.02) continue;

    const key = Math.floor(h / 30) % 12;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { weight: 0, cos: 0, sin: 0, s: 0, l: 0 };
      buckets.set(key, bucket);
    }

    const rad = (h * Math.PI) / 180;
    bucket.weight += weight;
    bucket.cos += Math.cos(rad) * weight;
    bucket.sin += Math.sin(rad) * weight;
    bucket.s += s * weight;
    bucket.l += l * weight;
  }

  const candidates = [...buckets.values()].map((bucket) => ({
    weight: bucket.weight,
    h: (Math.atan2(bucket.sin, bucket.cos) * 180) / Math.PI,
    s: bucket.s / bucket.weight,
    l: bucket.l / bucket.weight,
  }));

  if (!candidates.length) return null;

  // первый тон — самый «весомый», остальные — самые далёкие по кругу от уже взятых
  const maxWeight = Math.max(...candidates.map((tone) => tone.weight));
  const pool = candidates.sort((a, b) => b.weight - a.weight);
  const chosen = [pool.shift()];

  while (chosen.length < 4 && pool.length) {
    let bestIndex = -1;
    let bestScore = 0;

    pool.forEach((candidate, index) => {
      const nearest = Math.min(
        ...chosen.map((tone) => hueDistance(tone.h, candidate.h)),
      );
      const score = (candidate.weight / maxWeight) * clamp(nearest / 55, 0, 1);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });

    if (bestIndex < 0) break;
    chosen.push(pool.splice(bestIndex, 1)[0]);
  }

  return chosen;
}

function hueDistance(a, b) {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/** Приводит цвет к виду, в котором он читается поверх тёмного фона. */
function normalizeTone(tone) {
  return {
    h: ((tone.h % 360) + 360) % 360,
    s: clamp(tone.s, 0.5, 0.95),
    l: clamp(tone.l, 0.5, 0.66),
  };
}

/**
 * Ровно четыре тона без выдуманных оттенков: близкие цвета отбрасываем,
 * недостающие добираем вариантами по светлоте и насыщенности уже найденных.
 * Раньше здесь крутили hue на +46/−52°, и палитра переставала быть палитрой
 * обложки — отсюда «цвета не оттуда».
 */
function buildTones(palette) {
  const seeds = [];

  for (const tone of palette) {
    if (seeds.length >= 4) break;
    if (seeds.some((other) => hueDistance(other.h, tone.h) < 18)) continue;
    seeds.push(normalizeTone(tone));
  }

  if (!seeds.length) seeds.push(normalizeTone({ h: 100, s: 0.5, l: 0.55 }));

  const tones = seeds.slice();
  const fillers = [
    { ds: 0.08, dl: 0.1 },
    { ds: -0.12, dl: -0.08 },
    { ds: 0.16, dl: 0.02 },
  ];

  for (let i = 0; tones.length < 4; i += 1) {
    const seed = seeds[i % seeds.length];
    const filler = fillers[Math.floor(i / seeds.length)] || fillers[fillers.length - 1];
    tones.push({
      h: seed.h,
      s: clamp(seed.s + filler.ds, 0.4, 0.95),
      l: clamp(seed.l + filler.dl, 0.46, 0.7),
    });
  }

  return tones;
}

function applyBlobColors(tones) {
  if (!ambient.items.length) return;
  ambient.items.forEach((blob, index) => {
    const tone = tones[index % tones.length];
    blob.tone = { ...tone };
    blob.node.style.color = hslColor({
      h: tone.h,
      s: clamp(tone.s * 1.15, 0.45, 0.95),
      l: clamp(tone.l + 0.06, 0.46, 0.72),
    });
  });
}

function paintPalette(palette) {
  const tones = palette && palette.length ? palette : buildTones(accentPalette());
  const node = $("#fullscreen-player");

  node.style.setProperty("--glow", hslColor(tones[0], 0.32));

  // Шапка продолжает палитру плеера: те же цвета, но еле заметные.
  const titlebar = $("#titlebar");
  if (titlebar) {
    for (let index = 0; index < 4; index += 1) {
      const tone = tones[index % tones.length];
      titlebar.style.setProperty(`--tb-tone-${index + 1}`, hslColor(tone, 0.3));
    }
  }

  ambient.tones = tones;
  if (state.fullscreen) ambient.flash = 1;
  applyBlobColors(tones);
}

function rememberPalette(url, palette) {
  PALETTES.set(url, palette);
  if (PALETTES.size > PALETTE_LIMIT) {
    PALETTES.delete(PALETTES.keys().next().value);
  }
}

/** Подбирает цвета под текущий трек; сначала мгновенно, потом по обложке. */
async function refreshVisualPalette(track) {
  const token = ++vis.paletteToken;

  if (!track) {
    paintPalette(null);
    return;
  }

  const url = artworkUrl(track);
  const cached = PALETTES.get(url);
  paintPalette(cached || null);
  if (cached) return;

  if (android) {
    // Let the transition finish before decoding and sampling an uncached cover.
    do {
      await new Promise(resolve => setTimeout(resolve, 160));
      if (token !== vis.paletteToken || !state.fullscreen) return;
    } while (document.documentElement.classList.contains("player-moving"));
  }

  let tones = null;
  try {
    const palette = await extractPalette(url);
    if (palette) tones = buildTones(palette);
  } catch {
    tones = null;
  }
  if (token !== vis.paletteToken) return;

  // акцентную палитру не кэшируем: она зависит от темы, а не от обложки
  if (tones) rememberPalette(url, tones);
  paintPalette(tones);
}

/** Анализатор получает общий сигнал с обоих аудиоэлементов. */
function ensureAudioGraph() {
  if (android) return;
  if (vis.analyser || vis.failed) return vis.analyser;

  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) {
    vis.failed = true;
    return null;
  }

  try {
    // "playback" — увеличенный буфер вывода. Режим по умолчанию ("interactive")
    // держит буфер минимальным ради низкой задержки, но на телефоне, а особенно
    // в Bluetooth-наушниках, он периодически не успевает отдавать сэмплы —
    // слышно потрескивание. Для музыки задержка не важна, стабильность важнее.
    let ctx;
    try {
      ctx = new AudioCtor({ latencyHint: "playback" });
    } catch {
      ctx = new AudioCtor();
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.5;
    analyser.connect(ctx.destination);
    for (const element of audioElements) {
      const gain = ctx.createGain();
      gain.gain.value = element === audio ? 1 : 0;
      ctx.createMediaElementSource(element).connect(gain).connect(analyser);
      crossfadeGains.set(element, gain.gain);
    }

    vis.ctx = ctx;
    vis.analyser = analyser;
    vis.bins = new Uint8Array(analyser.frequencyBinCount);
    vis.prev = new Uint8Array(analyser.frequencyBinCount);
    return analyser;
  } catch {
    vis.failed = true;
    return null;
  }
}

function resumeAudioGraph() {
  // "interrupted" — состояние, в которое контекст уходит после звонка или
  // смены аудиовыхода; будим его так же, как и "suspended".
  if (vis.ctx && vis.ctx.state !== "running" && vis.ctx.state !== "closed") {
    vis.ctx.resume().catch(() => {});
  }
}

function bandLevel(bins, from, to) {
  let sum = 0;
  let count = 0;
  for (let i = from; i < to && i < bins.length; i += 1) {
    sum += bins[i];
    count += 1;
  }
  return count ? sum / count / 255 : 0;
}

/** Пятна живут в DOM постоянно, состояние — здесь. */
function ensureBlobs() {
  const nodes = Array.from(document.querySelectorAll(".fs-aurora .fs-blob"))
    .filter((node) => node.getClientRects().length > 0);
  if (
    ambient.items.length === nodes.length &&
    ambient.items.every((item, index) => item.node === nodes[index])
  ) {
    return;
  }

  ambient.items = nodes.map((node, index) => ({
    node,
    phase: index * Math.PI / 2,
    tone: null,
    glow: 0.32,
  }));
}

function updateAudioLevels() {
  const node = $("#fullscreen-player");

  if (!vis.analyser || audio.paused) {
    vis.pulse *= 0.86;
    vis.energy *= 0.9;
    if (vis.pulse < 0.002) vis.pulse = 0;
    if (vis.energy < 0.002) vis.energy = 0;
    node.style.setProperty("--pulse", vis.pulse.toFixed(3));
    node.style.setProperty("--energy", vis.energy.toFixed(3));
    return;
  }

  vis.analyser.getByteFrequencyData(vis.bins);

  const bins = vis.bins;
  const prev = vis.prev;

  // спектральный поток: сумма положительных приростов по бинам —
  // ловит начало нот и удары даже на ровно громком сведении
  let flux = 0;
  for (let i = 1; i < 128; i += 1) {
    const diff = bins[i] - prev[i];
    if (diff > 0) flux += diff;
    prev[i] = bins[i];
  }
  flux /= 127 * 255;

  vis.fluxPeak = Math.max(flux, vis.fluxPeak * 0.975);
  const norm = vis.fluxPeak > 0.0006 ? flux / vis.fluxPeak : 0;

  const mids = bandLevel(bins, 7, 40);
  const air = bandLevel(bins, 40, 140);

  const targetPulse = clamp(Math.pow(norm, 0.5) * 1.05, 0, 1);
  vis.pulse += (targetPulse - vis.pulse) * (targetPulse > vis.pulse ? 0.7 : 0.2);

  const targetEnergy = clamp((mids - 0.45) * 1.3 + (air - 0.45) * 0.5, 0, 1);
  vis.energy += (targetEnergy - vis.energy) * 0.12;

  node.style.setProperty("--pulse", vis.pulse.toFixed(3));
  node.style.setProperty("--energy", vis.energy.toFixed(3));
}

/** Дрейф четырёх пятен: каждое летит по своей медленной орбите. */
function ambientTick(now) {
  const items = ambient.items;
  if (!items.length) return;

  const dt = ambient.last ? clamp((now - ambient.last) / 1000, 0, 0.08) : 0.016;
  ambient.last = now;
  const still = reducedMotion.matches;
  if (!still) ambient.time += dt;

  const time = ambient.time;
  const width = window.innerWidth;
  const height = window.innerHeight;
  const pulse = clamp(vis.pulse, 0, 1);
  const energy = clamp(vis.energy, 0, 1);
  ambient.flash = Math.max(0, ambient.flash - dt * 1.4);
  const flash = ambient.flash;

  items.forEach((blob, index) => {
    const breathe = 0.5 + 0.5 * Math.sin(time * (0.45 + index * 0.08) + blob.phase * 2.2);
    const kick = pulse * (0.5 + index * 0.12) + flash * (0.45 + index * 0.1);
    blob.glow += (0.32 + energy * 0.18 + breathe * 0.1 + kick * 0.52 - blob.glow) * 0.35;
    blob.node.style.opacity = clamp(blob.glow, 0.08, 0.95).toFixed(3);

    if (still && blob.node.style.transform) return;

    // Общий угол для обеих осей сохраняет движение на поворотах эллипса.
    const angle = time * (0.4 + index * 0.055) + blob.phase;
    const x = Math.sin(angle) * width * (0.32 - index * 0.025);
    const y = Math.cos(angle) * height * (0.23 + index * 0.02);
    const scale = still ? 1 : 0.94 + breathe * 0.05 + pulse * (0.05 + index * 0.012) + flash * 0.07;
    blob.node.style.transform =
      `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
  });
}

function visualTick(now) {
  vis.raf = requestAnimationFrame(visualTick);

  if (document.documentElement.classList.contains("player-moving")) return;
  if (now - vis.updatedAt >= 40) {
    vis.updatedAt = now;
    updateAudioLevels();
    if (state.lyricsOpen) syncLyricsProgress();
  }

  ambientTick(now);
}

function startVisuals() {
  if (!state.fullscreen) return;
  ensureBlobs();
  applyBlobColors(ambient.tones.length ? ambient.tones : buildTones(accentPalette()));
  resumeAudioGraph();
  if (!vis.raf) {
    vis.updatedAt = 0;
    ambient.last = 0;
    vis.raf = requestAnimationFrame(visualTick);
  }
}

function stopVisuals() {
  if (vis.raf) cancelAnimationFrame(vis.raf);
  vis.raf = 0;
  vis.pulse = 0;
  vis.energy = 0;
  vis.fluxPeak = 0;
  ambient.last = 0;
  ambient.flash = 0;

  const node = $("#fullscreen-player");
  node.style.setProperty("--pulse", "0");
  node.style.setProperty("--energy", "0");
}

function currentTrack() {
  if (!state.currentId) return null;
  return (
    state.tracks.find((track) => track.id === state.currentId) ||
    state.playlistTracks.find((track) => track.id === state.currentId) ||
    state.queue.find((track) => track.id === state.currentId) ||
    null
  );
}

function syncFullscreen() {
  const track = currentTrack();
  if (track) {
    updateNowPlaying(track);
  } else {
    setNowPlaceholders();
    $("#fs-album").textContent = "";
    $("#fs-cover").removeAttribute("src");
    paintPalette(null);
  }

  $("#fullscreen-player").classList.toggle("playing", state.playing);
  $("#fs-shuffle").classList.toggle("active", state.shuffle);
  updateRepeatUI();
  updateLyricsUI();
  if (state.lyricsOpen) {
    if (track) ensureTrackLyrics(track);
    else renderLyrics();
  }
  $("#fs-total-time").textContent = formatTime(playbackDuration());
  updateTimeline();
}

function setFullscreen(open) {
  if (state.fullscreen === open) return;

  // Закрытие жестом/кнопкой должно «съесть» историю, а не добавить новую.
  const popPlayer = !open && isMobileLayout() && !historyLock && history.state?.fullscreen;

  state.fullscreen = open;

  const node = $("#fullscreen-player");
  node.classList.toggle("is-open", open);
  node.setAttribute("aria-hidden", open ? "false" : "true");

  const titlebar = $("#titlebar");
  titlebar.classList.toggle("is-player-open", open);
  $("#titlebar-collapse").hidden = !open;
  updateLyricsUI();

  if (open) {
    node.removeAttribute("inert");
    syncFullscreen();
    // открытие — жест пользователя: самое время разблокировать звук для анализатора
    ensureAudioGraph();
    if (state.playing) startVisuals();
    $(isMobileLayout() ? "#fs-mobile-close" : "#titlebar-collapse").focus({ preventScroll: true });
    scheduleZen();
  } else {
    node.style.removeProperty("transform");
    exitZen({ restart: false });
    clearZenTimer();
    stopVisuals();
    $(isMobileLayout() ? ".now" : "#expand").focus({ preventScroll: true });
    node.setAttribute("inert", "");
  }

  node.dispatchEvent(new Event("player-visibility"));
  // Start closing in the release frame. popstate sees the already closed player.
  if (popPlayer) history.back();
  else if (isMobileLayout() && !historyLock) {
    const current = history.state || {};
    if (current.fullscreen !== open) {
      history.pushState({ view: state.view, fullscreen: open }, "");
    }
  }
}

function clearZenTimer() {
  if (state.zenTimer) {
    clearTimeout(state.zenTimer);
    state.zenTimer = null;
  }
}

/** Перезапускает отсчёт до «Дзена». Тикает только в полноэкранном плеере и пока играет музыка. */
function scheduleZen() {
  clearZenTimer();
  if (android || isMobileLayout() || !state.fullscreen || !state.playing || state.lyricsOpen || document.hidden) return;
  state.zenTimer = setTimeout(enterZen, ZEN_IDLE_MS);
}

function enterZen() {
  state.zenTimer = null;
  if (android || isMobileLayout() || state.zen || !state.fullscreen || !state.playing || state.lyricsOpen || document.hidden) return;
  // не прячем интерфейс, пока открыто контекстное меню трека
  if (trackMenu) {
    scheduleZen();
    return;
  }

  state.zen = true;
  $("#fullscreen-player").classList.add("is-zen");
  $("#titlebar").classList.add("is-zen");
  updateZenShift();
  startVisuals();
}

/**
 * «Дзен» оставляет только обложку, поэтому сдвигаем центр тела плеера так,
 * чтобы обложка оказалась по центру, а не там, где её держали скрытые блоки.
 */
function updateZenShift() {
  if (!state.zen) return;
  const player = $("#fullscreen-player");
  const body = player.querySelector(".fs-body");
  const cover = player.querySelector(".fs-cover");
  if (!body || !cover) return;

  const shift = body.clientHeight / 2 - (cover.offsetTop + cover.offsetHeight / 2);
  player.style.setProperty("--zen-shift", `${shift.toFixed(1)}px`);
}

function exitZen({ restart = true } = {}) {
  if (!state.zen) return;
  state.zen = false;
  $("#fullscreen-player").classList.remove("is-zen");
  $("#titlebar").classList.remove("is-zen");
  if (restart) scheduleZen();
}

/** Любое движение мышью/клавишей возвращает интерфейс и сбрасывает таймер. */
function noteActivity() {
  exitZen({ restart: false });
  scheduleZen();
}

function playFromList(trackId, tracks = state.visible) {
  const index = tracks.findIndex((track) => track.id === trackId);
  if (index < 0) return;

  if (trackId === state.currentId && audio.src && !audio.error && !(android && mySound.active)) {
    if (audio.paused) audio.play();
    else audio.pause();
    return;
  }

  state.queue = tracks.slice();
  state.queueIndex = index;
  startTrack(state.queue[index]);
}

function playAll() {
  if (android && state.view === "sound" && !onlineQuery) return mySound.start();
  const tracks = onlineQuery
    ? Object.values(searchTracks).find(group => group.length)
    : state.visible;
  if (!tracks?.length) {
    showToast(t("queue.noTracks"));
    return;
  }
  state.queue = tracks.slice();
  state.queueIndex = 0;
  startTrack(state.queue[0]);
}

function nextQueueIndex(auto) {
  if (!state.queue.length) return null;
  let index;
  if (state.shuffle) {
    if (state.queue.length === 1) index = 0;
    else {
      do {
        index = Math.floor(Math.random() * state.queue.length);
      } while (index === state.queueIndex);
    }
  } else {
    index = state.queueIndex + 1;
  }

  if (index >= state.queue.length) {
    if (auto && state.repeat !== "all") return null;
    index = 0;
  }

  return index;
}

function nextTrack(auto = false) {
  if (android) return android.command("next");
  if (!state.queue.length) {
    if (!auto) showToast(t("queue.empty"));
    return;
  }

  if (auto && state.repeat === "one") {
    seekPlayback(0);
    audio.play();
    return;
  }

  const index = (auto ? crossfade?.index : null) ?? nextQueueIndex(auto);
  if (index === null) {
    clearCrossfade();
    audio.pause();
    seekPlayback(0);
    setPlaying(false);
    return;
  }
  state.queueIndex = index;
  startTrack(state.queue[index]);
}

function prevTrack() {
  if (android) return android.command("previous");
  if (!state.queue.length) {
    showToast(t("queue.empty"));
    return;
  }
  if (playbackTime() > 3) {
    seekPlayback(0);
    return;
  }

  let index = state.queueIndex - 1;
  if (index < 0) index = state.queue.length - 1;
  state.queueIndex = index;
  startTrack(state.queue[index]);
}

function setPlaying(playing) {
  state.playing = playing;
  $("#player").classList.toggle("playing", playing);
  $("#fullscreen-player").classList.toggle("playing", playing);
  $("#track-list").classList.toggle("is-playing", playing);

  const titlebarNow = $("#titlebar-now");
  if (titlebarNow) {
    titlebarNow.classList.toggle(
      "is-paused",
      !playing && titlebarNow.classList.contains("has-track"),
    );
  }

  if (state.fullscreen && playing) startVisuals();
  if (state.fullscreen && !playing) stopVisuals();

  if (playing) {
    scheduleZen();
  } else {
    clearZenTimer();
    exitZen({ restart: false });
  }
}

function updateRepeatUI() {
  for (const button of document.querySelectorAll("#repeat, #fs-repeat")) {
    button.classList.toggle("mode-all", state.repeat === "all");
    button.classList.toggle("mode-one", state.repeat === "one");
    button.title =
      state.repeat === "all"
        ? t("player.repeatAll")
        : state.repeat === "one"
          ? t("player.repeatOne")
          : t("player.repeatOff");
  }
}

function cycleRepeat() {
  clearCrossfade();
  state.repeat = state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off";
  localStorage.setItem("melodown.repeat", state.repeat);
  if (android) android.command("repeat", { mode: state.repeat });
  updateRepeatUI();
}

function toggleShuffle() {
  clearCrossfade();
  state.shuffle = !state.shuffle;
  localStorage.setItem("melodown.shuffle", state.shuffle ? "1" : "0");
  if (android) android.command("shuffle", { enabled: state.shuffle });
  for (const button of document.querySelectorAll("#shuffle, #fs-shuffle")) {
    button.classList.toggle("active", state.shuffle);
  }
}

function renderTimeline(ratio, current) {
  for (const selector of ["#seek", "#fs-seek"]) {
    const node = $(selector);
    node.value = Math.round(ratio * 1000);
    node.style.setProperty("--filled", `${ratio * 100}%`);
  }
  $("#current-time").textContent = formatTime(current);
  $("#fs-current-time").textContent = formatTime(current);
}

function updateTimeline() {
  const duration = playbackDuration();
  const current = playbackTime();
  const ratio = duration ? clamp(current / duration, 0, 1) : 0;

  renderTimeline(ratio, current);
  $("#player").style.setProperty("--progress", String(ratio));
  if (state.fullscreen && state.lyricsOpen) syncLyricsProgress();
}

function syncAudioDuration() {
  const total = formatTime(playbackDuration());
  $("#total-time").textContent = total;
  $("#fs-total-time").textContent = total;
  updateTimeline();
}

function playbackDuration() {
  const track = state.queue[state.queueIndex];
  if (track?.source_id && !track.relative_path && track.duration > 0) return track.duration;
  return Number.isFinite(audio.duration) ? audio.duration : 0;
}

function playbackTime() {
  return (playbackOffset || 0) + (audio.currentTime || 0);
}

function seekPlayback(seconds, resume = !audio.paused) {
  if (!audio.src) return;
  if (android) {
    android.command("seek", { position: Math.round(Math.max(0, seconds) * 1000) });
    if (resume && audio.paused) audio.play();
    return;
  }
  const duration = playbackDuration();
  const target = clamp(seconds, 0, duration || Infinity);
  const track = state.queue[state.queueIndex];
  const online = track?.source_id && !track.relative_path;
  const ranges = audio.seekable;
  const canSeek = Number.isFinite(audio.duration) && ranges.length &&
    target >= ranges.start(0) && target <= ranges.end(ranges.length - 1);
  if (online && (playbackOffset !== null || !canSeek)) {
    clearCrossfade();
    playbackOffset = duration ? Math.min(target, Math.max(0, duration - 0.25)) : target;
    audio.src = `${streamUrl(track)}?start=${playbackOffset.toFixed(3)}`;
    audio.load();
  } else {
    audio.currentTime = target;
  }
  if (resume && audio.paused) audio.play().catch(() => {});
  updateTimeline();
}

/** Общая громкость: синхронизирует ползунки и кнопки звука в обоих плеерах. */
function syncVolumeUI() {
  const filled = `${audio.volume * 100}%`;
  const percent = Math.round(audio.volume * 100);
  for (const node of [$("#volume"), $("#fs-volume")]) {
    node.value = percent;
    node.style.setProperty("--filled", filled);
  }

  const muted = audio.muted || audio.volume === 0;
  for (const node of [$("#mute"), $("#fs-mute")]) {
    node.classList.toggle("muted", muted);
    node.title = muted ? t("player.unmute") : t("player.mute");
    node.setAttribute("aria-pressed", muted ? "true" : "false");
  }
}

function setVolume(value) {
  const volume = Math.min(1, Math.max(0, value));
  for (const element of audioElements) {
    element.volume = volume;
    if (volume > 0) element.muted = false;
  }
  localStorage.setItem("melodown.volume", String(volume));
  if (android) android.command("volume", { value: volume });
  syncVolumeUI();
}

function toggleMute() {
  const muted = !audio.muted;
  for (const element of audioElements) element.muted = muted;
  if (android) android.command("volume", { value: muted ? 0 : audio.volume });
  syncVolumeUI();
}

/* ---------- загрузки ---------- */

function progressPercent(job) {
  if (android && Number.isFinite(job.progress)) return clamp(job.progress, 0, 100);
  const processed = job.completed + job.failed;
  if (!job.total) return 0;
  return Math.min(100, Math.round((processed / job.total) * 100));
}

function renderTracksList(tracks) {
  return `
    <div class="tracks">
      ${tracks
        .map(
          (track) => `
        <div class="track" title="${esc(track.error || track.file_path || "")}">
          <span class="track-index">${track.position + 1}</span>
          <div class="track-name">
            <div class="track-title">${esc(track.title)}</div>
            <div class="track-artist">${esc(track.artist || "")}${
              track.duration ? ` · ${formatTime(track.duration)}` : ""
            }</div>
          </div>
          <span class="track-state ${esc(track.status)}">${esc(
            label("trackStatus", track.status),
          )}</span>
        </div>
      `,
        )
        .join("")}
    </div>
  `;
}

function jobCard(job) {
  const percent = progressPercent(job);
  const expanded = state.expandedJobs.has(job.id);
  const detail = state.jobDetails.get(job.id);
  const canRetry = job.status === "failed" || job.status === "partial";
  const progressClass =
    job.status === "done" ? "done" : job.status === "failed" ? "failed" : "";

  const tracks = expanded
    ? detail
      ? renderTracksList(detail.tracks)
      : `<div class="track"><span></span><span class="muted">${esc(
          t("jobs.loadingTracks"),
        )}</span><span></span></div>`
    : "";

  return `
    <article class="job" data-id="${esc(job.id)}">
      <div class="job-head">
        <button class="job-toggle" data-action="toggle" data-id="${esc(job.id)}" type="button">
          <div class="job-title">${esc(job.title || job.url)}</div>
          <div class="job-meta">
            <span class="badge">${esc(label("platform", job.platform))}</span>
            <span>${esc(label("kind", job.kind))}</span>
            <span>${trackCountLabel(job.total)}</span>
            <span class="status-${esc(job.status)}">${esc(label("status", job.status))}</span>
            ${job.error ? `<span class="status-failed">${esc(job.error)}</span>` : ""}
          </div>
        </button>
        <div class="job-actions">
          ${canRetry ? `<button class="ghost" data-action="retry" data-id="${esc(job.id)}" type="button">${esc(t("jobs.retry"))}</button>` : ""}
          <button class="ghost danger" data-action="delete" data-id="${esc(job.id)}" type="button">${esc(t("jobs.delete"))}</button>
        </div>
      </div>
      <div class="progress ${progressClass}">
        <span style="width: ${percent}%"></span>
      </div>
      <div class="stats">
        <span>${percent}%</span>
        <span class="status-done">${job.completed} ${esc(t("jobs.done"))}</span>
        ${job.failed ? `<span class="status-failed">${job.failed} ${esc(t("jobs.failed"))}</span>` : ""}
      </div>
      ${tracks}
    </article>
  `;
}

function renderJobs() {
  const container = $("#jobs");
  if (!state.jobs.length) {
    container.innerHTML = emptyState(t("jobs.emptyTitle"), t("jobs.emptyHint"));
    return;
  }
  container.innerHTML = state.jobs.map(jobCard).join("");
}

/** Подпись списка задач: пока она не меняется, DOM не перестраиваем. */
function jobsSignature(jobs) {
  return jobs
    .map((job) => `${job.id}:${job.status}:${job.completed}:${job.failed}:${job.total}:${job.error || ""}:${job.progress ?? ""}`)
    .join("|");
}

function schedulePoll() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  const active = state.jobs.some((job) => job.status === "pending" || job.status === "running");
  if (active) {
    state.pollTimer = setTimeout(() => loadJobs(true), 1500);
  }
}

async function loadJobs(silent = false) {
  const request = ++state.jobsRequest;
  try {
    const jobs = await api("/api/jobs?limit=50");
    if (request !== state.jobsRequest) return;
    const statuses = new Map(jobs.map((job) => [job.id, job.status]));
    for (const id of state.expandedJobs) {
      if (!statuses.has(id)) closeJobDetail(id);
    }
    const previousStatuses = state.previousJobStatuses;
    state.previousJobStatuses = statuses;
    for (const job of jobs) {
      const previous = previousStatuses.get(job.id);
      if (previous && previous !== job.status && ["done", "partial"].includes(job.status)) {
        state.libraryDirty = true;
        showToast(
          job.status === "done"
            ? t("jobs.doneToast", { title: job.title })
            : t("jobs.partialToast", { title: job.title }),
        );
        if (state.view !== "downloads") loadLibrary(true);
        loadPlaylists();
      }
    }

    state.jobs = jobs;
    state.jobsLoaded = true;
    const signature = jobsSignature(jobs);
    if (signature !== state.jobsSignature) {
      state.jobsSignature = signature;
      renderJobs();
    }
    for (const jobId of state.expandedJobs) {
      const job = state.jobs.find((item) => item.id === jobId);
      if (request !== state.jobsRequest) break;
      if (job && (job.status === "running" || job.status === "pending" ||
          previousStatuses.get(jobId) !== job.status || !state.jobDetails.has(jobId))) {
        await loadJobDetail(jobId);
      }
    }
    if (request === state.jobsRequest) schedulePoll();
  } catch (error) {
    if (!silent) showToast(error.message);
  }
}

async function loadJobDetail(jobId) {
  if (!state.expandedJobs.has(jobId)) return;
  const request = Symbol();
  state.jobDetailRequests.set(jobId, request);
  try {
    const detail = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
    if (state.jobDetailRequests.get(jobId) !== request) return;
    const signature = (detail.tracks || []).map((track) => track.status).join(",");
    const changed = state.jobDetailSignatures.get(jobId) !== signature;
    state.jobDetails.set(jobId, detail);
    state.jobDetailSignatures.set(jobId, signature);
    if (changed) renderJobs();
  } catch (error) {
    if (state.jobDetailRequests.get(jobId) === request) showToast(error.message);
  } finally {
    if (state.jobDetailRequests.get(jobId) === request) state.jobDetailRequests.delete(jobId);
  }
}

function closeJobDetail(jobId) {
  state.expandedJobs.delete(jobId);
  state.jobDetails.delete(jobId);
  state.jobDetailSignatures.delete(jobId);
  state.jobDetailRequests.delete(jobId);
}

function toggleJob(jobId) {
  if (state.expandedJobs.has(jobId)) {
    closeJobDetail(jobId);
  } else {
    state.expandedJobs.add(jobId);
    if (!state.jobDetails.has(jobId)) loadJobDetail(jobId);
  }
  renderJobs();
}

async function retryJob(jobId) {
  try {
    await api(`/api/jobs/${encodeURIComponent(jobId)}/retry`, { method: "POST" });
    state.jobDetailRequests.delete(jobId);
    state.jobDetails.delete(jobId);
    state.jobDetailSignatures.delete(jobId);
    await loadJobs();
  } catch (error) {
    showToast(error.message);
  }
}

async function deleteJob(jobId) {
  if (!window.confirm(t("jobs.deleteConfirm"))) return;
  try {
    await api(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
    closeJobDetail(jobId);
    await loadJobs();
  } catch (error) {
    showToast(error.message);
  }
}

function importSource(url) {
  return api("/api/import", {
    method: "POST",
    body: JSON.stringify({ url, audio_format: $("#format").value || null }),
  });
}

async function downloadTrack(track) {
  if (!track?.source_url) return;
  try {
    await importSource(track.source_url);
    showToast(t("online.queued"));
    await loadJobs();
  } catch (error) {
    showToast(error.message);
  }
}

async function submitImport(event) {
  event.preventDefault();
  const input = $("#url");
  const button = $("#submit");
  const url = input.value.trim();
  if (!url) return;

  $("#error").hidden = true;
  button.disabled = true;
  button.textContent = t("downloads.submitting");

  try {
    await importSource(url);
    input.value = "";
    await loadJobs();
  } catch (error) {
    const node = $("#error");
    node.hidden = false;
    node.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = t("downloads.submit");
  }
}

/* ---------- плейлисты ---------- */

function isLikedPlaylist() {
  return android && state.view === "playlist" && state.playlistId === "sys:liked";
}

let likedVersion = 0;
async function refreshLikedPlaylist() {
  const version = ++likedVersion;
  const liked = await api(`/api/playlists/sys%3Aliked${isLikedPlaylist() ? "" : "?summary=true"}`);
  if (version !== likedVersion) return;
  const summary = state.playlists.find(item => item.id === liked.id);
  if (summary) {
    summary.track_count = liked.track_count;
    renderPlaylists();
  }
  if (isLikedPlaylist() && liked.entries) {
    state.playlistTracks = liked.entries;
    updatePlaylistSubtitle();
    renderTracks();
  }
}

function updatePlaylistSubtitle() {
  if (state.view !== "playlist") return;
  const count = state.playlistTracks.length;
  const parts = [trackCountLabel(count)];
  if (state.playlistMissing) parts.push(t("playlist.missing", { count: state.playlistMissing }));
  $("#tracks-sub").textContent = parts.join(" · ");
}

function renderPlaylists() {
  const list = $("#playlists");
  if (android) android.renderCollections();
  const playlists = android ? state.playlists.filter(p => p.id !== "sys:liked") : state.playlists;

  if (!playlists.length) {
    list.innerHTML = `<li class="playlists-empty">${esc(t("empty.short"))}</li>`;
    list.classList.remove("is-scrollable");
    return;
  }

  list.innerHTML = playlists
    .map((playlist) => {
      const active = state.view === "playlist" && playlist.id === state.playlistId;
      const liked = android && playlist.id === "sys:liked";
      const letter = liked ? "♥" : esc((playlist.name || "?").trim().slice(0, 1).toUpperCase());
      const thumb = playlist.cover_path
        ? `<img src="/api/artwork?path=${encodeURIComponent(playlist.cover_path)}&v=2" alt="" loading="lazy" onerror="this.remove()" />`
        : playlist.covers?.length ? `<img src="${esc(playlist.covers[0])}" alt="" loading="lazy" onerror="this.remove()" />` : "";

      return `
        <li>
          <button type="button" class="${active ? "is-active" : ""}" data-playlist="${esc(playlist.id)}">
            <span class="pl-thumb">${letter}${thumb}</span>
            <span class="pl-name">${esc(liked ? mySound.text("liked") : playlist.name)}</span>
            <span class="pl-count">${playlist.track_count}</span>
          </button>
        </li>
      `;
    })
    .join("");

  list.classList.toggle(
    "is-scrollable",
    list.scrollHeight > list.clientHeight + 2 || list.scrollWidth > list.clientWidth + 2,
  );
}

async function loadPlaylists() {
  try {
    state.playlists = await api("/api/playlists");
    state.playlistsLoaded = true;
    renderPlaylists();
  } catch (error) {
    showToast(error.message);
  }
}

async function openPlaylist(playlistId) {
  try {
    const data = await api(`/api/playlists/${encodeURIComponent(playlistId)}`);
    state.playlistId = data.id;
    state.playlistName = android && data.id === "sys:liked" ? mySound.text("liked") : data.name;
    state.playlistTracks = data.entries;
    state.playlistMissing = data.missing;
    $("#search").value = "";
    switchView("playlist");
  } catch (error) {
    showToast(error.message);
  }
}

async function createPlaylist(name, trackId = null) {
  const trimmed = (name || "").trim();
  if (!trimmed) return null;

  try {
    const playlist = await api("/api/playlists", {
      method: "POST",
      body: JSON.stringify({ name: trimmed }),
    });
    await loadPlaylists();

    if (trackId) {
      const track = trackById(trackId);
      if (track) await addTrackToPlaylist(playlist.id, track);
    }
    return playlist;
  } catch (error) {
    showToast(error.message);
    return null;
  }
}

/* ---------- диалог имени плейлиста ---------- */

let nameDialogResolve = null;
let nameDialogReturnFocus = null;
let nameDialogContext = null;
let nameDialogHideTimer = null;

function normalizePlaylistName(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function playlistWithName(name, exceptId = null) {
  const lower = name.toLocaleLowerCase();
  return state.playlists.find(
    (playlist) =>
      playlist.id !== exceptId && playlist.name.trim().toLocaleLowerCase() === lower,
  );
}

function fillNameDialogLabels() {
  const context = nameDialogContext;
  if (!context) return;

  const isRename = context.mode === "rename";
  $("#name-dialog-title").textContent = t(
    isRename ? "dialog.renameTitle" : "dialog.newPlaylistTitle",
  );
  $("#name-dialog-text").textContent = isRename
    ? t("dialog.renameText", { name: context.playlistName })
    : context.track
      ? t("dialog.newPlaylistTextTrack", { track: context.track.title })
      : t("dialog.newPlaylistText");
  $("#name-dialog-submit").textContent = t(isRename ? "dialog.save" : "dialog.create");
  $("#name-dialog-close").setAttribute("aria-label", t("dialog.close"));
}

function setNameDialogError(message) {
  $("#name-dialog-error").textContent = message || "";
  $("#name-dialog .dialog-input-wrap").classList.toggle("has-error", Boolean(message));
}

function syncNameDialogInput() {
  const input = $("#name-dialog-input");
  const value = normalizePlaylistName(input.value);
  $("#name-dialog-count").textContent = `${input.value.length}/80`;
  $("#name-dialog-submit").disabled = !value;
  if ($("#name-dialog-error").textContent) setNameDialogError("");
}

function askPlaylistName({ mode, value = "", playlistId = null, playlistName = "", track = null }) {
  if (nameDialogResolve) closeNameDialog(null);

  const overlay = $("#name-dialog");
  const input = $("#name-dialog-input");

  nameDialogContext = { mode, playlistId, playlistName, track };
  nameDialogReturnFocus = document.activeElement;
  fillNameDialogLabels();

  input.value = value;
  setNameDialogError("");
  syncNameDialogInput();

  if (nameDialogHideTimer) {
    clearTimeout(nameDialogHideTimer);
    nameDialogHideTimer = null;
  }
  overlay.hidden = false;

  return new Promise((resolve) => {
    nameDialogResolve = resolve;
    requestAnimationFrame(() => {
      overlay.classList.add("is-open");
      input.focus({ preventScroll: true });
      input.select();
    });
  });
}

function closeNameDialog(result = null) {
  const resolve = nameDialogResolve;
  if (!resolve) return;

  nameDialogResolve = null;
  nameDialogContext = null;

  const overlay = $("#name-dialog");
  overlay.classList.remove("is-open");
  if (nameDialogHideTimer) clearTimeout(nameDialogHideTimer);
  nameDialogHideTimer = setTimeout(() => {
    overlay.hidden = true;
    nameDialogHideTimer = null;
  }, 160);

  const returnFocus = nameDialogReturnFocus;
  nameDialogReturnFocus = null;
  if (returnFocus && document.contains(returnFocus)) {
    returnFocus.focus({ preventScroll: true });
  }

  resolve(result);
}

function submitNameDialog(event) {
  event.preventDefault();
  if (!nameDialogContext) return;

  const input = $("#name-dialog-input");
  const name = normalizePlaylistName(input.value);

  if (!name) {
    setNameDialogError(t("dialog.emptyError"));
    input.focus();
    return;
  }

  if (playlistWithName(name, nameDialogContext.playlistId)) {
    setNameDialogError(t("dialog.duplicateError"));
    input.focus();
    input.select();
    return;
  }

  closeNameDialog(name);
}

/** Держим Tab внутри карточки, пока диалог открыт. */
function trapNameDialogFocus(event) {
  if (event.code !== "Tab") return;

  const focusable = [
    ...event.currentTarget.querySelectorAll("button:not([disabled]), input:not([disabled])"),
  ];
  if (!focusable.length) return;

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;

  if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

async function promptNewPlaylist(trackId = null) {
  const track = trackId ? state.tracks.find((item) => item.id === trackId) : null;
  const name = await askPlaylistName({ mode: "create", track });
  if (name === null) return;
  const playlist = await createPlaylist(name, trackId);
  if (playlist) showToast(t("playlist.created", { name: playlist.name }));
}

async function addTrackToPlaylist(playlistId, track) {
  const playlist = state.playlists.find((item) => item.id === playlistId);
  const before = playlist ? playlist.track_count : 0;

  try {
    const detail = await api(`/api/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: "POST",
      body: JSON.stringify({ paths: [track.relative_path] }),
    });

    const name = playlist ? playlist.name : t("playlist.fallback");
    showToast(
      detail.track_count > before
        ? t("playlist.added", { name })
        : t("playlist.already", { track: track.title, name }),
    );
    await loadPlaylists();

    if (state.view === "playlist" && state.playlistId === playlistId) {
      await openPlaylist(playlistId);
    }
  } catch (error) {
    showToast(error.message);
  }
}

async function removeFromPlaylist(trackId) {
  const track = state.playlistTracks.find((item) => item.id === trackId);
  if (!track || !state.playlistId) return;

  try {
    await api(
      `/api/playlists/${encodeURIComponent(state.playlistId)}/tracks?path=${encodeURIComponent(track.relative_path)}`,
      { method: "DELETE" },
    );

    state.playlistTracks = state.playlistTracks.filter((item) => item.id !== trackId);
    updatePlaylistSubtitle();
    renderTracks();
    await loadPlaylists();
  } catch (error) {
    showToast(error.message);
  }
}

async function renameCurrentPlaylist() {
  if (!state.playlistId) return;

  const name = await askPlaylistName({
    mode: "rename",
    value: state.playlistName,
    playlistId: state.playlistId,
    playlistName: state.playlistName,
  });
  if (name === null || name === state.playlistName) return;

  try {
    const playlist = await api(`/api/playlists/${encodeURIComponent(state.playlistId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
    state.playlistName = playlist.name;
    $("#tracks-title").textContent = playlist.name;
    await loadPlaylists();
  } catch (error) {
    showToast(error.message);
  }
}

async function deleteCurrentPlaylist() {
  if (!state.playlistId) return;
  if (!window.confirm(t("playlist.deleteConfirm", { name: state.playlistName }))) return;

  try {
    await api(`/api/playlists/${encodeURIComponent(state.playlistId)}`, { method: "DELETE" });
    state.playlistId = null;
    state.playlistName = "";
    state.playlistTracks = [];
    state.playlistMissing = 0;
    await loadPlaylists();
    switchView("library");
    showToast(t("playlist.deleted"));
  } catch (error) {
    showToast(error.message);
  }
}

/* ---------- меню трека ---------- */

let trackMenu = null;

function trackById(trackId) {
  return (
    (android && artistProfiles.track(trackId)) ||
    state.tracks.find((track) => track.id === trackId) ||
    state.playlistTracks.find((track) => track.id === trackId) ||
    state.queue.find((track) => track.id === trackId) ||
    null
  );
}

function closeTrackMenu() {
  if (!trackMenu) return;
  trackMenu.remove();
  trackMenu = null;
}

function openTrackMenu(button, trackId) {
  closeTrackMenu();
  const track = trackById(trackId);
  if (!track) return;

  const sheet = android || isMobileLayout();
  const local = Boolean(track.relative_path);
  const inPlaylist = state.view === "playlist" && !(android && artistProfiles.open);
  const currentPlaylist = state.playlists.find((playlist) => playlist.id === state.playlistId);
  const managed = Boolean(currentPlaylist?.system) || Boolean(state.playlistId?.startsWith("sys:"));
  const seedLabel = android ? mySound.text("seed") : "";
  const role = sheet ? "" : ' role="menuitem"';

  const menu = document.createElement("div");
  menu.className = sheet ? "menu menu-sheet" : "menu";
  menu.setAttribute("role", sheet ? "dialog" : "menu");
  if (sheet) menu.setAttribute("aria-modal", "true");
  menu.setAttribute("aria-label", t("track.actionsAria", { title: track.title }));
  menu.dataset.track = trackId;

  const header = sheet
    ? `<div class="menu-head">
         <span class="menu-cover">♪<img src="${esc(artworkUrl(track))}" alt="" loading="lazy" onerror="this.remove()" /></span>
         <span class="menu-meta">
           <strong>${esc(track.title)}</strong>
           <small>${esc(track.artist || "")}</small>
         </span>
         ${android ? "" : `<button class="menu-close" type="button" data-close-menu aria-label="${esc(t("dialog.close"))}" title="${esc(t("dialog.close"))}">&times;</button>`}
       </div>`
    : "";

  const menuIcon = name => android ? mySound.icon(name) : "";
  const seed = android
    ? `<button class="menu-item" type="button"${role} data-sound-action="seed" data-id="${esc(track.id)}" aria-label="${esc(seedLabel)}" title="${esc(seedLabel)}">${menuIcon("sound")}${esc(seedLabel)}</button>`
    : "";

  const remove = inPlaylist && !managed && local
    ? `<button class="menu-item" type="button"${role} data-remove-from-playlist="${esc(track.id)}">${menuIcon("remove")}${esc(t("track.removeFromPlaylist"))}</button>`
    : "";

  const choices = local
    ? state.playlists
        .filter((playlist) => !playlist.system && !(inPlaylist && playlist.id === state.playlistId))
        .map(
          (playlist) => `<button class="menu-item" type="button"${role} data-add-to="${esc(playlist.id)}">
            ${menuIcon("playlist")}${esc(playlist.name)}<span class="pl-count">${playlist.track_count}</span>
          </button>`,
        )
        .join("")
    : "";

  const add = local
    ? `<div class="menu-label">${esc(t("menu.addToPlaylist"))}</div>${choices}
       <button class="menu-item" type="button"${role} data-new-playlist="1">${menuIcon("add") || "+ "}${esc(t("menu.newPlaylist"))}</button>`
    : "";

  const fileActions = local
    ? `<div class="menu-sep"></div>
       <button class="menu-item" type="button"${role} disabled>${menuIcon("saved")}${esc(t("track.downloaded"))}</button>
       <button class="menu-item danger" type="button"${role} data-delete-disk="${esc(track.id)}">${menuIcon("trash")}${esc(t("menu.deleteFromDisk"))}</button>`
    : track.source_url
      ? `<div class="menu-sep"></div>
         <button class="menu-item" type="button"${role} data-download-track="${esc(track.id)}">${menuIcon("download")}${esc(t("online.download"))}</button>`
      : "";

  const feedback = android
    ? `<div class="menu-sep"></div>${mySound.feedback(track)}`
    : "";

  const extras = local
    ? `<div class="menu-sep"></div>
       <button class="menu-item" type="button"${role} data-similar="${esc(track.id)}">${menuIcon("similar")}${esc(t("menu.similar"))}</button>
       ${android ? `<button class="menu-item" type="button"${role} data-export-track="${esc(track.id)}">${menuIcon("export")}${esc(t("track.exportMusic"))}</button>` : ""}`
    : "";

  const artist = android ? artistProfiles.menu(track) : "";
  menu.innerHTML = `${header}${seed}${artist}${remove}${add}${fileActions}${feedback}${extras}`;

  if (sheet) {
    const layer = document.createElement("div");
    layer.className = "menu-layer";
    layer.appendChild(menu);
    document.body.appendChild(layer);
    trackMenu = layer;
    if (android) android.swipeToDismiss(menu, () => {
      if (trackMenu === layer) closeTrackMenu();
    });
  } else {
    document.body.appendChild(menu);
    trackMenu = menu;

    const rect = button.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;

    let left = rect.right - width;
    if (left < 8) left = 8;

    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - height - 6);
    }

    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  menu.querySelector("[data-export-track]")?.addEventListener("click", async () => {
    closeTrackMenu();
    try {
      await android.request("/api/android/export-track", {
        method: "POST", body: JSON.stringify({ id: track.relative_path }),
      });
    } catch (error) {
      showToast(error.message);
    }
  });
  menu.querySelector(".menu-item:not([disabled])")?.focus({ preventScroll: true });
}

window.dismissTrackMenu = () => {
  if (!trackMenu) return false;
  closeTrackMenu();
  return true;
};

/* ---------- настройки ---------- */

async function loadSettings() {
  try {
    const data = await api("/api/settings");
    state.settings = data;
    state.settingsLoaded = true;
    renderSettings();
  } catch (error) {
    const current = $("#settings-music-current");
    if (current) current.textContent = error.message;
  }
  loadLan();
}

function renderSettings() {
  const data = state.settings;
  if (!data) return;
  $("#settings-music-current").textContent = data.music_dir;
  const input = $("#settings-music-dir");
  if (document.activeElement !== input) input.value = data.music_dir;

  for (const button of document.querySelectorAll("[data-lang-choice]")) {
    button.classList.toggle("active", button.dataset.langChoice === state.lang);
  }
}

function setSettingsStatus(selector, message, isError = false) {
  const node = $(selector);
  if (!node) return;
  if (!message) {
    node.hidden = true;
    node.textContent = "";
    return;
  }
  node.textContent = message;
  node.classList.toggle("is-error", isError);
  node.hidden = false;
}

/* ---------- доступ с телефона (Tauri only) ---------- */

let lanBusy = false;

function tauriInvoke(command, args = {}) {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) {
    return Promise.reject(new Error("Tauri API недоступен"));
  }
  return tauri.core.invoke(command, args);
}

function setupLanPanel() {
  const card = $("#settings-lan-card");
  if (!card) return;
  if (!window.__TAURI__) {
    card.hidden = true;
    return;
  }

  card.hidden = false;
  $("#settings-lan-toggle").addEventListener("change", (event) => {
    setLanMode(event.target.checked, event.target);
  });
  $("#settings-lan-copy").addEventListener("click", copyLanUrl);
  $("#settings-lan-new-pin").addEventListener("click", regenerateLanPin);
  $("#settings-lan-qr-img").addEventListener("error", () => {
    $("#settings-lan-qr-img").hidden = true;
  });
}

async function waitForServer(timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      if (response.ok) return true;
    } catch {
      /* сервер перезапускается */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function setLanMode(enabled, input = null) {
  if (lanBusy) return;
  if (!confirm(t("lan.confirm"))) {
    if (input) input.checked = !enabled;
    return;
  }

  lanBusy = true;
  setSettingsStatus("#settings-lan-status", t("lan.restarting"));
  try {
    await tauriInvoke("set_lan_mode", { enabled });
    if (!(await waitForServer())) throw new Error("Сервер не ответил");
    setSettingsStatus("#settings-lan-status", enabled ? t("lan.restarted") : t("lan.stopped"));
    await loadLan();
    showToast(enabled ? t("lan.restarted") : t("lan.stopped"));
  } catch (error) {
    setSettingsStatus(
      "#settings-lan-status",
      t("lan.failed", { message: error.message || error }),
      true,
    );
    if (input) input.checked = !enabled;
  } finally {
    lanBusy = false;
  }
}

async function loadLan() {
  if (!window.__TAURI__) return;

  let enabled = false;
  try {
    enabled = Boolean(await tauriInvoke("get_lan_mode"));
  } catch {
    /* старый билд без команды */
  }

  const toggle = $("#settings-lan-toggle");
  if (toggle) toggle.checked = enabled;
  const body = $("#settings-lan-body");
  if (body) body.hidden = !enabled;
  if (!enabled) return;

  try {
    const info = await api("/api/lan");
    const url = info.url || "";
    $("#settings-lan-url").textContent = url || "—";
    $("#settings-lan-pin").textContent = info.pin || "—";

    const image = $("#settings-lan-qr-img");
    if (url) {
      image.hidden = false;
      image.src = `/api/lan/qr.svg?t=${Date.now()}`;
    } else {
      image.hidden = true;
    }
  } catch (error) {
    setSettingsStatus("#settings-lan-status", t("lan.failed", { message: error.message }), true);
  }
}

async function copyLanUrl() {
  const url = $("#settings-lan-url").textContent.trim();
  if (!url || url === "—") return;
  try {
    await navigator.clipboard.writeText(url);
    showToast(t("lan.copied"));
  } catch {
    prompt(t("lan.url"), url);
  }
}

async function regenerateLanPin() {
  try {
    await api("/api/lan/regenerate", { method: "POST" });
    await loadLan();
    showToast(t("lan.pinChanged"));
  } catch (error) {
    setSettingsStatus("#settings-lan-status", t("lan.failed", { message: error.message }), true);
  }
}


async function saveMusicDir() {
  setSettingsStatus("#settings-music-status", "");
  try {
    const data = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ music_dir: $("#settings-music-dir").value }),
    });
    state.settings = data;
    renderSettings();
    const message = t("settings.saved", { path: data.music_dir });
    setSettingsStatus("#settings-music-status", message);
    showToast(message);
    await loadLibrary(true);
  } catch (error) {
    setSettingsStatus(
      "#settings-music-status",
      t("settings.failed", { message: error.message }),
      true,
    );
  }
}

async function resetMusicDir() {
  setSettingsStatus("#settings-music-status", "");
  try {
    const data = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ music_dir: null }),
    });
    state.settings = data;
    renderSettings();
    const message = t("settings.resetDone", { path: data.music_dir });
    setSettingsStatus("#settings-music-status", message);
    showToast(message);
    await loadLibrary(true);
  } catch (error) {
    setSettingsStatus(
      "#settings-music-status",
      t("settings.failed", { message: error.message }),
      true,
    );
  }
}

/** Экспорт «в один клик»: сервер сам кладёт JSON в «Загрузки». */
async function exportLibraryToFile(statusSelector) {
  if (statusSelector) setSettingsStatus(statusSelector, "");
  try {
    const result = await api("/api/sync/export", { method: "POST" });
    if (android) return;
    const message = result.withoutSource
      ? t("sync.exportedPartial", {
          count: result.tracks,
          skipped: result.withoutSource,
          path: result.path,
        })
      : t("sync.exported", { count: result.tracks, path: result.path });
    if (statusSelector) setSettingsStatus(statusSelector, message);
    showToast(message);
  } catch (error) {
    const message = t("sync.failed", { message: error.message });
    if (statusSelector) setSettingsStatus(statusSelector, message, true);
    showToast(message);
  }
}

async function runSettingsImport() {
  const picker = $("#settings-import-file");
  const file = picker.files[0];
  if (!file) {
    setSettingsStatus("#settings-import-status", t("settings.noFile"), true);
    return;
  }

  let parsed = null;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    parsed = null;
  }
  const hasTracks = parsed && Array.isArray(parsed.tracks);
  const hasPlaylists = parsed && Array.isArray(parsed.playlists);
  if (!hasTracks && !hasPlaylists) {
    setSettingsStatus("#settings-import-status", t("settings.importBadFile"), true);
    return;
  }

  setSettingsStatus("#settings-import-status", "");
  try {
    const result = await api("/api/sync/import", {
      method: "POST",
      body: JSON.stringify(parsed),
    });
    const queued = result.tracks_queued || 0;
    let message = t("settings.imported", {
      created: result.playlists_created,
      updated: result.playlists_updated,
      added: result.tracks_added,
      skipped: result.tracks_skipped,
      sources: result.sources_updated || 0,
    });
    if (queued) message += " " + t("settings.importedQueued", { queued });
    setSettingsStatus("#settings-import-status", message);
    showToast(message);

    // Скачивание идёт одной задачей — показываем её сразу в «Загрузках»,
    // раскрытой, чтобы прогресс и отмену было видно без поисков.
    if (result.job_id) {
      state.jobDetails.delete(result.job_id);
      state.jobDetailSignatures.delete(result.job_id);
      state.expandedJobs.add(result.job_id);
      switchView("downloads");
      await loadJobs();
    }

    await loadPlaylists();
  } catch (error) {
    setSettingsStatus(
      "#settings-import-status",
      t("sync.failed", { message: error.message }),
      true,
    );
  }
}

/* ---------- навигация и события ---------- */

// Мобильная история: экраны и полноэкранный плеер должны закрываться
// системной кнопкой «Назад», а не выкидывать из приложения.
let historyLock = false;

function isMobileLayout() {
  return document.documentElement.classList.contains("mobile");
}

function initMobileHistory() {
  if (!isMobileLayout()) return;
  history.replaceState({ view: state.view, fullscreen: false }, "");
}

window.addEventListener("popstate", (event) => {
  if (!isMobileLayout()) return;
  historyLock = true;
  const next = event.state || { view: "library", fullscreen: false };
  if (state.fullscreen && !next.fullscreen) setFullscreen(false);
  if (next.view && next.view !== state.view) switchView(next.view);
  if (next.fullscreen && !state.fullscreen) setFullscreen(true);
  historyLock = false;
});

function syncSearchView() {
  $("#view-sound").hidden = state.view !== "sound" || Boolean(onlineQuery) || similarOpen;
  $("#view-online").hidden = !onlineQuery || similarOpen;
  $("#view-similar").hidden = !similarOpen;
  $("#view-tracks").hidden = Boolean(onlineQuery) || similarOpen ||
    (state.view !== "library" && state.view !== "playlist" && state.view !== "offline");
}

function switchView(view) {
  if (android) artistProfiles.close();
  closeSimilar({ restore: false });
  clearSearchRequest();
  $("#search").value = "";
  state.view = view;
  syncSearchView();

  document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
    const tab = android && ["playlist", "playlists", "offline"].includes(view) ? "library" : view;
    button.classList.toggle("active", button.dataset.view === tab);
  });

  $("#view-downloads").hidden = view !== "downloads";
  $("#view-playlists").hidden = view !== "playlists";
  $("#view-settings").hidden = view !== "settings";
  $("#topbar").hidden =
    view === "downloads" || view === "settings" || view === "playlists";

  const inPlaylist = view === "playlist";
  if (android) $("#library-artists").hidden = view !== "library";
  $("#tracks-title").textContent = inPlaylist ? state.playlistName : t("views.library");
  const systemPlaylist = android && state.playlists.some((playlist) => playlist.id === state.playlistId && playlist.system);
  $("#playlist-rename").hidden = !inPlaylist || systemPlaylist;
  $("#playlist-remove").hidden = !inPlaylist || systemPlaylist;

  if (inPlaylist) updatePlaylistSubtitle();
  else updateStats();

  $(".main").scrollTop = 0;
  closeTrackMenu();
  renderPlaylists();

  if (android) {
    mySound.enter(view);
    const search = $("#search");
    search.placeholder = view === "sound"
      ? (state.lang === "ru" ? "Найти трек или исполнителя" : "Find a song or artist")
      : t("search.placeholder");
  }
  if (view === "library" || view === "sound" || view === "offline") {
    if (!state.libraryLoaded) loadLibrary();
    else if (state.libraryDirty) loadLibrary(true);
  }

  if (view === "settings") loadSettings();

  renderTracks();

  if (isMobileLayout() && !historyLock) {
    const current = history.state || {};
    if (current.view !== view || current.fullscreen) {
      history.pushState({ view, fullscreen: false }, "");
    }
  }
}

let updateChecking = false;
let updateInstalling = false;

async function checkForUpdates() {
  if (updateChecking || updateInstalling) return;
  updateChecking = true;
  try {
    const info = await api("/api/update");
    if (updateInstalling) return;
    if (!info.update_available || !window.__TAURI__?.core?.invoke) {
      renderUpdateBadge(info);
      return;
    }

    const ready = state.updateInfo?.installVersion ? state.updateInfo : null;
    if (ready?.installVersion === String(info.latest).replace(/^v/i, "")) return;
    renderUpdateBadge({ ...info, downloading: true });

    try {
      const version = await tauriInvoke("prepare_desktop_update");
      renderUpdateBadge(version ? { ...info, latest: version, installVersion: version } : info);
    } catch (error) {
      console.warn("Could not prepare desktop update", error);
      renderUpdateBadge(ready || info);
    }
  } catch {
    /* A failed check can be retried on the next poll. */
  } finally {
    updateChecking = false;
  }
}

function renderUpdateBadge(info) {
  const badge = $("#update-badge");
  if (!badge) return;

  state.updateInfo = info || null;

  if (!info || !info.update_available) {
    badge.hidden = true;
    return;
  }

  const version = String(info.latest || "").replace(/^v/i, "");
  const status = updateInstalling ? "update.installing" : info.downloading ? "update.downloading" : null;
  badge.disabled = Boolean(status);
  $("#update-badge-text").textContent = status
    ? t(status)
    : version ? t("update.badgeVersion", { version }) : t("update.badge");
  if (status) badge.title = t(status);
  else if (info.installVersion) badge.title = t("update.installTitle", { version });
  else badge.title = version ? t("update.titleVersion", { version }) : t("update.title");
  badge.hidden = false;
}

async function activateUpdate() {
  const info = state.updateInfo;
  if (!info?.update_available || info.downloading || updateInstalling) return;
  if (!info.installVersion) {
    showToast(t("update.opening"));
    window.location.assign(info.url || RELEASES_URL);
    return;
  }

  updateInstalling = true;
  renderUpdateBadge(info);
  try {
    await tauriInvoke("install_desktop_update", { version: info.installVersion });
  } catch (error) {
    console.warn("Could not install desktop update", error);
    updateInstalling = false;
    renderUpdateBadge(info);
    showToast(t("update.failed"));
    checkForUpdates();
  }
}

function setupMediaSession() {
  if (!("mediaSession" in navigator)) return;

  const handlers = {
    play: () => audio.play(),
    pause: () => audio.pause(),
    previoustrack: () => prevTrack(),
    nexttrack: () => nextTrack(),
    seekbackward: (details) => {
      seekPlayback(playbackTime() - (details.seekOffset || 5));
    },
    seekforward: (details) => {
      seekPlayback(playbackTime() + (details.seekOffset || 5));
    },
  };

  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      /* some actions are not supported */
    }
  }
}

function togglePlay() {
  if (!audio.src) {
    playAll();
    return;
  }
  if (audio.paused) audio.play();
  else audio.pause();
}

function bindSeek(node) {
  node.addEventListener("input", () => {
    state.seeking = true;
    const duration = playbackDuration();
    const ratio = Number(node.value) / 1000;
    renderTimeline(ratio, ratio * duration);
  });

  node.addEventListener("change", () => {
    state.seeking = false;
    const duration = playbackDuration();
    if (duration) seekPlayback((Number(node.value) / 1000) * duration);
  });
}

/** Кнопки окна существуют только внутри Tauri; в браузере шапка остаётся без них. */
function syncWindowState() {
  if (!appWindow) return;
  appWindow
    .isMaximized()
    .then((maximized) => {
      $("#titlebar").classList.toggle("is-maximized", maximized);
      const button = $("#win-max");
      button.title = t(maximized ? "window.restore" : "window.maximize");
      button.setAttribute("aria-label", button.title);
    })
    .catch(() => {});
}

function setupWindowControls() {
  const api = window.__TAURI__?.window;
  if (!api) return;

  try {
    appWindow = api.getCurrentWindow();
  } catch {
    appWindow = null;
  }
  if (!appWindow) return;

  $("#window-controls").hidden = false;

  const run = (action) => {
    try {
      Promise.resolve(action()).catch((error) => {
        console.warn("Окно: команда отклонена", error);
      });
    } catch (error) {
      // окно могло уже закрываться — не роняем интерфейс
      console.warn("Окно: команда не выполнена", error);
    }
  };

  $("#win-min").addEventListener("click", () => run(() => appWindow.minimize()));
  $("#win-max").addEventListener("click", () => run(() => appWindow.toggleMaximize()));
  $("#win-close").addEventListener("click", () => run(() => appWindow.close()));

  window.addEventListener("resize", syncWindowState);
  syncWindowState();
}

function bindEvents() {
  $("#crossfade-enabled").addEventListener("change", (event) => {
    crossfadeEnabled = event.target.checked;
    localStorage.setItem("melodown.crossfade.enabled", crossfadeEnabled ? "1" : "0");
    if (android) android.command("crossfade", { seconds: crossfadeEnabled ? crossfadeDuration : 0 });
    if (crossfadeEnabled && !audio.paused) {
      ensureAudioGraph();
      resumeAudioGraph();
    } else {
      clearCrossfade();
    }
    syncCrossfadeSettings();
  });
  $("#crossfade-duration").addEventListener("input", (event) => {
    crossfadeDuration = Number(event.target.value);
    localStorage.setItem("melodown.crossfade.seconds", String(crossfadeDuration));
    syncCrossfadeSettings();
  });
  if (android) {
    $("#crossfade-duration").addEventListener("change", () => {
      android.command("crossfade", { seconds: crossfadeEnabled ? crossfadeDuration : 0 });
    });
  }
  document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });

  document.addEventListener("keydown", (event) => {
    if (event.code !== "Escape" || event.isComposing || composingSearch) return;
    if ($("#delete-track-dialog").open) return;
    if (nameDialogResolve) {
      closeNameDialog(null);
      return;
    }
    if (trackMenu) {
      closeTrackMenu();
      return;
    }
    if (state.zen) {
      exitZen();
      return;
    }
    if (state.fullscreen) {
      setFullscreen(false);
    } else if (android && artistProfiles.open) {
      artistProfiles.back();
    } else if (similarOpen) {
      closeSimilar();
    } else if (onlineQuery) {
      event.preventDefault();
      $("#search").value = "";
      updateSearch();
      $("#search").focus();
    }
  });

  $("#search").addEventListener("compositionstart", () => {
    composingSearch = true;
  });
  $("#search").addEventListener("compositionend", () => {
    composingSearch = false;
    updateSearch();
  });
  $("#search").addEventListener("input", event => {
    if (!event.isComposing && !composingSearch) updateSearch();
  });
  $("#search").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing && !composingSearch) {
      event.preventDefault();
      updateSearch(true);
    }
  });
  $("#online-results").addEventListener("click", onlineAction);
  $("#similar-list").addEventListener("click", similarAction);
  $("#similar-feedback").addEventListener("click", similarAction);
  $("#similar-back").addEventListener("click", () => closeSimilar());
  for (const type of ["pointerover", "focusin"]) {
    $("#online-results").addEventListener(type, event => {
      const row = event.target.closest("[data-play]");
      if (!row || row.contains(event.relatedTarget)) return;
      const source = row.closest("[data-search-group]").dataset.searchGroup;
      prepareOnlineTrack(searchTracks[source].find(track => track.id === row.dataset.play));
    });
  }
  $("#play-all").addEventListener("click", playAll);
  $("#library-refresh").addEventListener("click", () => loadLibrary(true));

  // Язык и тема переключаются со страницы настроек.
  document.addEventListener("click", (event) => {
    const lang = event.target.closest("[data-lang-choice]");
    if (lang) {
      setLanguage(lang.dataset.langChoice);
      return;
    }
    const choice = event.target.closest("[data-theme-choice]");
    if (choice) setTheme(choice.dataset.themeChoice);
  });

  document.querySelectorAll(".theme-picker").forEach((themePicker) => {
    themePicker.addEventListener("keydown", (event) => {
      if (event.code !== "ArrowLeft" && event.code !== "ArrowRight") return;
      const buttons = [...themePicker.querySelectorAll("[data-theme-choice]")];
      const index = buttons.indexOf(document.activeElement);
      if (index === -1) return;
      event.preventDefault();
      const step = event.code === "ArrowRight" ? 1 : -1;
      const next = buttons[(index + step + buttons.length) % buttons.length];
      next.focus();
      setTheme(next.dataset.themeChoice);
    });
  });

  $("#update-badge").addEventListener("click", activateUpdate);

  $("#playlist-new").addEventListener("click", () => promptNewPlaylist());
  $("#settings-music-save").addEventListener("click", saveMusicDir);
  $("#settings-music-reset").addEventListener("click", resetMusicDir);
  $("#settings-export-save").addEventListener("click", () =>
    exportLibraryToFile("#settings-export-status"),
  );
  $("#settings-import-file").addEventListener("change", () => {
    const file = $("#settings-import-file").files[0];
    const name = $("#settings-import-name");
    if (file) {
      name.textContent = file.name;
      name.hidden = false;
    } else {
      name.hidden = true;
    }
  });
  $("#settings-import-run").addEventListener("click", runSettingsImport);
  $("#playlist-rename").addEventListener("click", renameCurrentPlaylist);
  $("#playlist-remove").addEventListener("click", deleteCurrentPlaylist);

  $("#name-dialog-form").addEventListener("submit", submitNameDialog);
  $("#name-dialog-input").addEventListener("input", syncNameDialogInput);
  $("#name-dialog").addEventListener("keydown", trapNameDialogFocus);
  $("#name-dialog").addEventListener("click", (event) => {
    if (event.target.closest("[data-dialog-close]")) {
      closeNameDialog(null);
      return;
    }
    if (event.target === event.currentTarget) closeNameDialog(null);
  });

  $("#playlists").addEventListener("click", (event) => {
    const button = event.target.closest("[data-playlist]");
    if (button) openPlaylist(button.dataset.playlist);
  });

  $("#track-list").addEventListener("click", (event) => {
    if (event.target.closest("[data-sound-action]")) return;
    const more = event.target.closest("[data-more]");
    if (more) {
      event.stopPropagation();
      openTrackMenu(more, more.dataset.more);
      return;
    }

    const row = event.target.closest(".track-row");
    if (row) playFromList(row.dataset.id);
  });

  $("#track-list").addEventListener("keydown", (event) => {
    if (event.code !== "Enter" && event.code !== "Space") return;
    if (event.target.closest(".row-action")) return;
    const row = event.target.closest(".track-row");
    if (!row) return;
    event.preventDefault();
    playFromList(row.dataset.id);
  });

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-more]")) return;

    const menu = event.target.closest(".menu");
    if (!menu) {
      closeTrackMenu();
      return;
    }

    const item = event.target.closest(
      "[data-add-to], [data-new-playlist], [data-similar], [data-delete-disk], [data-remove-from-playlist], [data-download-track], [data-close-menu]",
    );
    if (!item) return;

    if (item.hasAttribute("data-close-menu")) {
      closeTrackMenu();
      return;
    }

    const trackId = menu.dataset.track;
    closeTrackMenu();

    if (item.dataset.addTo) {
      const track = trackById(trackId);
      if (track) addTrackToPlaylist(item.dataset.addTo, track);
    } else if (item.dataset.newPlaylist) {
      promptNewPlaylist(trackId);
    } else if (item.dataset.similar) {
      const track = trackById(item.dataset.similar);
      if (track) openSimilar(track);
    } else if (item.dataset.deleteDisk) {
      deleteTrack(item.dataset.deleteDisk);
    } else if (item.dataset.removeFromPlaylist) {
      removeFromPlaylist(item.dataset.removeFromPlaylist);
    } else if (item.dataset.downloadTrack) {
      const track = trackById(item.dataset.downloadTrack);
      if (track) downloadTrack(track);
    }
  });

  $(".main").addEventListener("scroll", () => {
    $("#topbar").classList.toggle("is-stuck", $(".main").scrollTop > 4);
    if (pendingScrollUpdate) return;
    pendingScrollUpdate = true;
    requestAnimationFrame(() => {
      pendingScrollUpdate = false;
      updateVisibleRows();
    });
  });

  const mainResizeObserver = new ResizeObserver(() => {
    updateVisibleRows(true);
  });
  mainResizeObserver.observe($(".main"));

  $("#play").addEventListener("click", togglePlay);
  $("#fs-play").addEventListener("click", togglePlay);

  $("#next").addEventListener("click", () => nextTrack());
  $("#prev").addEventListener("click", prevTrack);
  $("#shuffle").addEventListener("click", toggleShuffle);
  $("#repeat").addEventListener("click", cycleRepeat);

  $("#fs-next").addEventListener("click", () => nextTrack());
  $("#fs-prev").addEventListener("click", prevTrack);
  $("#fs-shuffle").addEventListener("click", toggleShuffle);
  $("#fs-repeat").addEventListener("click", cycleRepeat);
  $("#fs-lyrics").addEventListener("click", () => setLyricsOpen(!state.lyricsOpen));
  $("#lyrics-toggle").addEventListener("click", toggleLyricsFromBar);

  $("#fs-lyrics-content").addEventListener("click", (event) => {
    const retryBtn = event.target.closest("[data-lyrics-retry]");
    if (retryBtn) {
      const track = currentTrack();
      if (track) ensureTrackLyrics(track, { refresh: true });
      return;
    }

    const lineBtn = event.target.closest(".lyric-line[data-lyric-time]");
    if (!lineBtn) return;

    const time = Number(lineBtn.dataset.lyricTime);
    if (!Number.isFinite(time)) return;

    state.lyricsUserScrollUntil = 0;
    seekPlayback(time, true);
    syncLyricsProgress(true);
  });

  for (const type of ["wheel", "touchmove"]) {
    $("#fs-lyrics-viewport").addEventListener(
      type,
      () => {
        state.lyricsUserScrollUntil = performance.now() + 3500;
      },
      { passive: true },
    );
  }

  bindSeek($("#seek"));
  bindSeek($("#fs-seek"));

  $("#player").addEventListener("click", event => {
    if (event.target.closest(".now") ||
        (android && isMobileLayout() && !event.target.closest("button, input, label"))) {
      setFullscreen(true);
    }
  });
  $("#titlebar-collapse").addEventListener("click", () => setFullscreen(false));
  $("#titlebar-now").addEventListener("click", () => {
    if (!currentTrack() || state.fullscreen) return;
    setFullscreen(true);
  });

  // «Дзен»: активность пользователя будит интерфейс и откладывает таймер
  for (const type of ["pointermove", "pointerdown", "wheel", "keydown"]) {
    document.addEventListener(type, noteActivity, { passive: true });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearZenTimer();
    else scheduleZen();
  });

  // размеры окна и высота скрытых блоков влияют на центр обложки в «Дзене»
  window.addEventListener("resize", updateZenShift);
  if ("ResizeObserver" in window) {
    const details = $("#fullscreen-player").querySelector(".fs-details");
    if (details) new ResizeObserver(updateZenShift).observe(details);
  }

  $("#volume").addEventListener("input", () => {
    setVolume(Number($("#volume").value) / 100);
  });

  $("#fs-volume").addEventListener("input", () => {
    setVolume(Number($("#fs-volume").value) / 100);
  });

  $("#mute").addEventListener("click", toggleMute);
  $("#fs-mute").addEventListener("click", toggleMute);

  for (const element of audioElements) {
    const onCurrent = (event, handler) => {
      element.addEventListener(event, () => {
        if (element === audio) handler();
      });
    };
    onCurrent("volumechange", syncVolumeUI);
    onCurrent("play", () => {
      resumeAudioGraph();
      setPlaying(true);
    });
    onCurrent("pause", () => {
      if (element.ended || !element.paused) return;
      clearCrossfade();
      setPlaying(false);
    });
    onCurrent("ended", finishTrack);
    onCurrent("seeking", clearCrossfade);
    onCurrent("waiting", interruptCrossfade);
    onCurrent("timeupdate", () => {
      if (!state.seeking) updateTimeline();
      updateCrossfade();
      const duration = playbackDuration();
      if (!state.shuffle && state.repeat !== "one" && duration && duration - playbackTime() <= 15) {
        const index = nextQueueIndex(true);
        const next = index === state.queueIndex ? null : state.queue[index];
        if (next?.source_id && next.id !== preparedNextId) {
          preparedNextId = next.id;
          prepareOnlineTrack(next);
        }
      }
    });
    onCurrent("loadedmetadata", syncAudioDuration);
    element.addEventListener("ended", () => {
      if (element === spareAudio && crossfade?.start != null) clearCrossfade();
    });
    element.addEventListener("waiting", () => {
      if (element !== audio && crossfade?.start != null) interruptCrossfade();
    });
    element.addEventListener("error", () => {
      if (element === audio && element.src) {
        clearCrossfade();
        const track = currentTrack();
        showToast(track?.source_id && !track.relative_path
          ? t("online.playError", { source: onlineSources[track.source], title: track.title })
          : t("error.playFile"));
      } else if (element === spareAudio) {
        interruptCrossfade();
      }
    });
  }

  // Android усыпляет AudioContext, пока страница в фоне: возвращаемся — будим,
  // иначе после разблокировки экрана звук на время пропадает или щёлкает.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) resumeAudioGraph();
  });

  $("#import-form").addEventListener("submit", submitImport);
  $("#jobs").addEventListener("click", (event) => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const { action, id } = target.dataset;
    if (action === "toggle") toggleJob(id);
    if (action === "retry") retryJob(id);
    if (action === "delete") deleteJob(id);
  });

  document.addEventListener("keydown", (event) => {
    if (nameDialogResolve) return;
    const tag = event.target.tagName;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;

    if (event.code === "Space") {
      if (event.target.closest("#fs-profile, #expand")) return;
      event.preventDefault();
      if (!audio.src) playAll();
      else if (audio.paused) audio.play();
      else audio.pause();
    } else if (event.code === "ArrowRight" && playbackDuration()) {
      seekPlayback(playbackTime() + 5);
    } else if (event.code === "ArrowLeft") {
      seekPlayback(playbackTime() - 5);
    } else if (event.code === "KeyN") {
      nextTrack();
    } else if (event.code === "KeyP") {
      prevTrack();
    } else if (event.code === "KeyL") {
      toggleLyricsFromBar();
    }
  });
}

function setupAndroid() {
  const text = (ru, en) => state.lang === "ru" ? ru : en;
  const format = $("#format");
  format.replaceChildren(new Option("M4A", "m4a"));
  format.disabled = true;
  $("#settings-music-dir")?.closest(".settings-card")?.setAttribute("hidden", "");

  const card = $("#settings-lan-card");
  card.replaceChildren();
  card.hidden = false;
  const heading = document.createElement("h2");
  heading.textContent = text("Синхронизация с ПК", "Sync from PC");
  const form = document.createElement("form");
  form.className = "android-lan-form";
  const url = document.createElement("input");
  url.type = "url";
  url.required = true;
  url.placeholder = "http://192.168.1.10:8765";
  url.setAttribute("aria-label", text("Адрес SoundTube на ПК", "SoundTube address on PC"));
  const pin = document.createElement("input");
  pin.placeholder = "PIN";
  pin.setAttribute("aria-label", "PIN");
  pin.inputMode = "numeric";
  const sync = document.createElement("button");
  sync.className = "primary";
  sync.textContent = text("Подключиться", "Connect");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const update = document.createElement("button");
  update.type = "button";
  update.className = "ghost";
  update.textContent = text("Обновить yt-dlp", "Update yt-dlp");
  form.append(url, pin, sync);
  card.append(heading, form, status, update);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await api("/api/lan-sync", { method: "POST", body: JSON.stringify({ url: url.value, pin: pin.value }) });
    } catch (error) {
      status.textContent = error.message;
    }
  });
  update.addEventListener("click", async () => {
    update.disabled = true;
    try {
      const { version } = await api("/api/engine", { method: "POST" });
      showToast([text("yt-dlp обновлён", "yt-dlp updated"), version].filter(Boolean).join(" · "));
    } catch (error) {
      showToast(error.message);
    } finally {
      update.disabled = false;
    }
  });

  function showSharedLink(link) {
    switchView("downloads");
    $("#url").value = link;
  }

  function showNativePlayer(snapshot) {
    mySound.player(snapshot);
    if (!snapshot?.id) return;
    if (nativePlaybackStart?.id === snapshot.id) {
      if (snapshot.playing) {
        performance.clearMeasures("soundtube:ttfn");
        performance.measure("soundtube:ttfn", { start: nativePlaybackStart.time });
        nativePlaybackStart = null;
      } else if (snapshot.error) {
        nativePlaybackStart = null;
      }
    }
    const known = new Map([...state.tracks, ...state.queue].map((track) => [track.id, track]));
    if (snapshot.queue?.length) {
      state.queue = snapshot.queue.map((item) => {
        const [type, source, ...parts] = item.id.split(":");
        return known.get(item.id) || (type === "online"
          ? { ...item, source, source_id: parts.join(":") }
          : { ...item, relative_path: item.id });
      });
    }
    const track = state.queue.find((item) => item.id === snapshot.id) || known.get(snapshot.id) || snapshot;
    if (snapshot.index >= 0 && state.queue[snapshot.index]?.id === snapshot.id) state.queueIndex = snapshot.index;
    if (state.currentId !== snapshot.id || !audio.src) {
      const index = snapshot.index ?? state.queue.findIndex((entry) => entry.id === snapshot.id);
      if (index < 0) state.queue = [track];
      state.queueIndex = Math.max(0, index);
      audio.src = streamUrl(track);
      showPlayingTrack(track);
      audio.dispatchEvent(new Event("loadedmetadata"));
    }
    audio.paused = !snapshot.playing;
    audio.duration = snapshot.duration / 1000;
    audio.currentTime = snapshot.position / 1000;
    setPlaying(snapshot.playing);
    syncAudioDuration();
    if (snapshot.error && audio.error !== snapshot.error) showToast(snapshot.error);
    audio.error = snapshot.error || null;
  }

  android.events.addEventListener("downloads", () => loadJobs(true));
  android.events.addEventListener("youtube-session", async ({ detail }) => {
    if (!detail.reload) return;
    await Promise.all([loadLibrary(true), loadPlaylists()]);
    mySound.refresh(detail.connected && !detail.syncing);
  });
  android.events.addEventListener("player", ({ detail }) => showNativePlayer(detail));
  android.events.addEventListener("position", ({ detail }) => {
    audio.currentTime = detail / 1000;
    if (!state.seeking) updateTimeline();
  });
  const spectrum = new Uint8Array(512);
  vis.bins = new Uint8Array(512);
  vis.prev = new Uint8Array(512);
  vis.analyser = { getByteFrequencyData: (bins) => bins.set(spectrum) };
  android.events.addEventListener("spectrum", ({ detail }) => spectrum.set(detail));
  android.events.addEventListener("shared-link", ({ detail }) => showSharedLink(detail));
  android.events.addEventListener("lan-sync", ({ detail }) => {
    status.textContent = detail.message || {
      connecting: text("Подключение…", "Connecting…"),
      syncing: `${detail.done}/${detail.total}`,
      completed: text("Синхронизация завершена", "Sync complete"),
    }[detail.state] || "";
    sync.disabled = detail.state === "connecting" || detail.state === "syncing";
    if (detail.state === "completed") {
      loadLibrary(true);
      loadPlaylists();
    }
  });
  android.events.addEventListener("exported", ({ detail }) => showToast(detail));
  android.events.addEventListener("error", ({ detail }) => showToast(detail));
  api("/api/android/ready").then(({ url: sharedLink, player, tab, preferences }) => {
    if (!localStorage.getItem("melodown.lang") && preferences?.language) setLanguage(preferences.language);
    if (!localStorage.getItem("melodown.theme") && preferences?.theme) {
      state.theme = preferences.theme;
      applyTheme();
    }
    historyLock = true;
    switchView(preferences?.startPage || "sound");
    historyLock = false;
    initMobileHistory();
    if (tab && ["tracks", "downloads", "settings", "playlists"].includes(tab)) {
      switchView(tab === "tracks" ? "library" : tab);
    }
    if (sharedLink) showSharedLink(sharedLink);
    showNativePlayer(player);
  }).catch((error) => showToast(error.message));
}

let androidUpdate = null;
let androidUpdateInstallError = null;
let androidUpdateActionPending = false;
function renderAndroidUpdate() {
  const { enabled, current, version, size, checking, progress, ready, error, checked } = androidUpdate;
  const card = $("#android-update-card");
  const dialog = $("#android-update-dialog");
  card.hidden = !enabled;
  if (!enabled) return;

  const downloading = Number.isInteger(progress);
  const busy = checking || downloading || androidUpdateActionPending;
  const issue = androidUpdateInstallError || error;
  const status = issue ? t(`apkUpdate.${issue}Error`)
    : downloading ? t("apkUpdate.downloading", { percent: progress })
    : checking ? t("update.checking")
    : ready ? t("apkUpdate.ready")
    : version ? t("apkUpdate.version", { version })
    : t(checked ? "apkUpdate.latest" : "apkUpdate.current", { version: current });

  $("#android-update-status").textContent = status;
  const cardAction = $("#android-update-card-action");
  const cardActionLabel = ready ? "apkUpdate.install" : "apkUpdate.details";
  cardAction.textContent = t(version ? cardActionLabel : "apkUpdate.check");
  cardAction.classList.toggle("primary", Boolean(version));
  cardAction.classList.toggle("ghost", !version);
  cardAction.disabled = busy;
  $("#android-update-check").hidden = !version;
  $("#android-update-check").disabled = busy;

  if (!version) {
    if (dialog.open) dialog.close();
    return;
  }
  const sizeLabel = new Intl.NumberFormat(state.lang, {
    style: "unit", unit: "megabyte", maximumFractionDigits: 1,
  }).format(size / 1_000_000);
  $("#android-update-meta").textContent = `${t("apkUpdate.version", { version })} · ${sizeLabel}`;
  $("#android-update-hint").textContent = issue || checking || downloading || ready ? status : t("apkUpdate.hint");
  const bar = $("#android-update-progress");
  bar.hidden = !downloading;
  if (downloading) bar.value = progress;
  const action = $("#android-update-download");
  action.disabled = busy;
  action.querySelector("span").textContent = downloading ? `${progress}%`
    : t(ready ? "apkUpdate.install" : "apkUpdate.download");
  const dismissButton = $("#android-update-dismiss");
  dismissButton.disabled = androidUpdateActionPending && !downloading;
  const dismissLabel = ready ? "dialog.close" : "apkUpdate.skip";
  dismissButton.textContent = t(downloading ? "apkUpdate.cancel" : dismissLabel);
}

function setupAndroidUpdate() {
  const dialog = $("#android-update-dialog");
  let startupCheck = true;

  function dismiss() {
    if (!dialog.open) return false;
    if (androidUpdate.progress != null) {
      request("cancel", { version: androidUpdate.version });
      return true;
    }
    if (androidUpdateActionPending) return true;
    dialog.close();
    if (!androidUpdate.ready) {
      request("skip", { version: androidUpdate.version });
    }
    return true;
  }

  async function request(action, body) {
    try {
      const result = await api(`/api/android/update/${action}`, {
        method: "POST", body: JSON.stringify(body || {}),
      });
      if (result === "installer" && dialog.open) dialog.close();
      if (result === "permission" || result === "install") showInstallError(result);
    } catch (error) {
      showToast(error.message);
    }
  }

  function showInstallError(error) {
    androidUpdateInstallError = error;
    renderAndroidUpdate();
  }

  window.dismissAndroidUpdate = dismiss;
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    dismiss();
  });
  $("#android-update-dismiss").addEventListener("click", dismiss);
  $("#android-update-card-action").addEventListener("click", () => {
    if (androidUpdate.version) dialog.showModal();
    else check();
  });
  function check() {
    androidUpdateInstallError = null;
    request("check");
  }
  $("#android-update-check").addEventListener("click", check);
  $("#android-update-download").addEventListener("click", async () => {
    androidUpdateInstallError = null;
    androidUpdateActionPending = true;
    renderAndroidUpdate();
    await request("install", { version: androidUpdate.version });
    androidUpdateActionPending = false;
    renderAndroidUpdate();
  });

  android.events.addEventListener("app-update", ({ detail }) => {
    if (androidUpdate?.version !== detail.version) androidUpdateInstallError = null;
    androidUpdate = detail;
    renderAndroidUpdate();
    if (!startupCheck || detail.checking || (!detail.checked && !detail.error)) return;
    startupCheck = false;
    if (detail.enabled && detail.version && !detail.skipped && detail.progress == null && !dialog.open) {
      dialog.showModal();
    }
  });
  android.events.addEventListener("app-update-install-error", ({ detail }) => showInstallError(detail));
}

function init() {
  LIST_PADDING_TOP = parseFloat(getComputedStyle($("#track-list")).paddingTop) || 6;
  const stored = localStorage.getItem("melodown.volume");
  const volume = stored === null ? 0.8 : Number(stored);
  setVolume(Number.isFinite(volume) ? volume : 0.8);
  for (const button of document.querySelectorAll("#shuffle, #fs-shuffle")) {
    button.classList.toggle("active", state.shuffle);
  }
  updateRepeatUI();

  if (android) {
    mySound.init();
    artistProfiles.init();
  }
  bindEvents();
  setupWindowControls();
  if (android) {
    setupAndroidUpdate();
    setupAndroid();
  } else setupLanPanel();
  applyLanguage();
  if (!android) {
    setupMediaSession();
    checkForUpdates();
  }
  loadPlaylists();
  loadJobs();
  loadLibrary();

  initMobileHistory();
  if (!android) setInterval(checkForUpdates, UPDATE_CHECK_MS);
}

init();
