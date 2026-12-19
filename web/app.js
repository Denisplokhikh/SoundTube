const $ = (selector) => document.querySelector(selector);
const audioElements = [$("#audio"), $("#audio-next")];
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
    "online.radio": "Радио",
    "online.enqueue": "Добавить в очередь",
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
    "library.downloaded": "Скачанные треки",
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
    "views.library": "Библиотека",
    "views.likes": "Понравившиеся треки",
    "empty.likesHint": "Здесь появятся треки, которым вы поставите лайк.",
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
    "player.artistPage": "Открыть страницу исполнителя: {name}",
    "player.like": "Нравится",
    "player.unlike": "Убрать отметку «Нравится»",
    "player.dislike": "Не рекомендовать",
    "player.undislike": "Снова рекомендовать",
    "player.mySound": "Мой звук",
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
    "settings.fontMono": "Моно",
    "settings.fontSystem": "Системный",
    "settings.fontSerif": "С засечками",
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
    "track.removeFromPlaylist": "Убрать из плейлиста",
    "track.removeAria": "Убрать {title} из плейлиста",
    "track.more": "Ещё",
    "track.actionsAria": "Действия с {title}",
    "track.menuAria": "Меню трека: {title}",
    "track.deleteConfirm":
      "Удалить файл «{title}»?\nОн будет удалён с диска без возможности восстановления.",
    "track.deleted": "Удалено: {title}",
    "queue.empty": "Очередь пуста",
    "queue.emptyHint": "Включите трек или добавьте его в очередь",
    "queue.noTracks": "Нет треков для воспроизведения",
    "queue.title": "Очередь",
    "queue.open": "Очередь",
    "queue.close": "Закрыть очередь",
    "queue.listAria": "Очередь воспроизведения",
    "queue.nowPlaying": "Сейчас играет",
    "queue.upNext": "Далее",
    "queue.fromStart": "Далее — с начала",
    "queue.shuffleOn": "Перемешано",
    "queue.repeatAll": "Повтор всего списка",
    "queue.repeatOne": "Повтор трека",
    "queue.endOfQueue": "Конец очереди",
    "queue.rowPlayAria": "Воспроизвести: {track}",
    "queue.rowCurrentAria": "Сейчас играет: {track}",
    "queue.remove": "Убрать из очереди",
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
    "menu.deleteFromDisk": "Удалить с диска",
    "menu.mySound": "Запустить Мой звук",
    "menu.artist": "К артисту",
    "menu.download": "Скачать",
    "menu.like": "Нравится",
    "menu.unlike": "Убрать из любимых",
    "menu.dislike": "Не рекомендовать",
    "menu.undislike": "Снова рекомендовать",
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
    "online.radio": "Radio",
    "online.enqueue": "Add to queue",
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
    "library.downloaded": "Downloaded tracks",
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
    "views.library": "Library",
    "views.likes": "Liked songs",
    "empty.likesHint": "Songs you like will appear here.",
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
    "player.artistPage": "Open artist page: {name}",
    "player.like": "Like",
    "player.unlike": "Remove like",
    "player.dislike": "Don't recommend",
    "player.undislike": "Allow again",
    "player.mySound": "My Sound",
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
    "settings.fontMono": "Mono",
    "settings.fontSystem": "System",
    "settings.fontSerif": "Serif",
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
    "track.more": "More",
    "track.actionsAria": "Actions for {title}",
    "track.menuAria": "Track menu: {title}",
    "track.deleteConfirm":
      "Delete the file “{title}”?\nIt will be removed from the disk permanently.",
    "track.deleted": "Deleted: {title}",
    "queue.empty": "The queue is empty",
    "queue.emptyHint": "Start a track or add one to the queue",
    "queue.noTracks": "No tracks to play",
    "queue.title": "Queue",
    "queue.open": "Queue",
    "queue.close": "Close queue",
    "queue.listAria": "Playback queue",
    "queue.nowPlaying": "Now playing",
    "queue.upNext": "Up next",
    "queue.fromStart": "Up next — from the start",
    "queue.shuffleOn": "Shuffled",
    "queue.repeatAll": "Repeat all",
    "queue.repeatOne": "Repeat track",
    "queue.endOfQueue": "End of queue",
    "queue.rowPlayAria": "Play {track}",
    "queue.rowCurrentAria": "Now playing: {track}",
    "queue.remove": "Remove from queue",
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
    "menu.deleteFromDisk": "Delete from disk",
    "menu.mySound": "Start My Sound",
    "menu.artist": "Go to artist",
    "menu.download": "Download",
    "menu.like": "Like",
    "menu.unlike": "Unlike",
    "menu.dislike": "Don't recommend",
    "menu.undislike": "Allow again",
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
const FONTS = ["mono", "google", "roboto", "system", "serif"];

// ?theme=paper — посмотреть схему по ссылке, не меняя сохранённый выбор.
const requestedTheme = new URLSearchParams(window.location.search).get("theme");
const storedTheme = localStorage.getItem("melodown.theme");
const storedFont = localStorage.getItem("melodown.font");

const state = {
  lang: localStorage.getItem("melodown.lang") === "en" ? "en" : "ru",
  font: FONTS.includes(storedFont) ? storedFont : "mono",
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
  shuffleOrder: null,
  shuffleSeed: 1,
  queueOpen: false,
  queueSignature: "",
  queuePollTimer: null,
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
  windowHidden: false,
  fullscreen: false,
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
  if (state.view === "settings") music.settings();
  applyTheme();
  applyFont();

  for (const button of document.querySelectorAll("[data-lang-choice]")) {
    button.classList.toggle("active", button.dataset.langChoice === state.lang);
  }

  updateRepeatUI();
  syncQueueToggles();
  renderQueue({ force: true });
  updateLyricsUI();
  syncVolumeUI();
  syncCrossfadeSettings();
  if (state.updateInfo !== null) renderUpdateBadge(state.updateInfo);

  if (similarOpen && similarSeed) {
    $("#similar-title").textContent = t("similar.title", { title: similarSeed.title });
    $("#similar-subtitle").textContent = similarSeed.artist || "";
    renderSimilarList();
    setSimilarFeedback(similarFeedback);
  }

  updateTracksTitle();
  if (state.view === "playlist") updatePlaylistSubtitle();
  else updateStats();
  if (!$("#library-sections").hidden) music.library?.();

  if (onlineQuery || state.libraryLoaded || state.view === "playlist" || state.view === "likes") renderTracks();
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
}

function setTheme(theme) {
  if (!THEMES.includes(theme)) return;
  state.theme = theme;
  localStorage.setItem("melodown.theme", theme);
  applyTheme();
}

function applyFont() {
  document.documentElement.dataset.font = state.font;
  for (const input of document.querySelectorAll('input[name="ui-font"]')) {
    input.checked = input.value === state.font;
  }
}

function setFont(font) {
  if (!FONTS.includes(font)) return;
  state.font = font;
  localStorage.setItem("melodown.font", font);
  applyFont();
}

function setNowPlaceholders() {
  $("#now-title").textContent = t("player.nothingPlaying");
  $("#now-artist").textContent = t("player.selectTrack");
  $("#fs-title").textContent = t("player.nothingPlaying");
  $("#fs-artist").textContent = t("player.selectTrack");
  updateTitlebarTrack(null);
  syncPlayerRating(null);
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

const ARTWORK_PLACEHOLDER = "/icons/icon-192.png";

function cleanArtworkUrl(value) {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw || raw.length > 2048) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

function localArtworkUrl(value) {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "";
  return raw;
}

function addArtworkValue(value, out) {
  if (typeof value === "string") {
    const url = cleanArtworkUrl(value);
    if (url) out.push(url);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) addArtworkValue(item, out);
    return;
  }
  if (value && typeof value === "object" && typeof value.url === "string") {
    const url = cleanArtworkUrl(value.url);
    if (url) out.push(url);
  }
}

function artworkSizeValue(size) {
  return window.PerfUtils?.normalizeArtworkSize(size) || (size <= 96 ? 96 : size <= 128 ? 128 : size <= 320 ? 320 : 512);
}

function sndcdnArtworkVariants(url, size = 512) {
  let parsed;
  try { parsed = new URL(url); } catch { return []; }
  if (parsed.protocol !== "https:") return [];
  const host = parsed.hostname.toLowerCase();
  if (host !== "sndcdn.com" && !host.endsWith(".sndcdn.com")) return [];
  const match = /^(.*)-(?:large|original|t\d+x\d+|\d+x\d+)\.(?:jpe?g|png|webp)$/i.exec(parsed.pathname);
  if (!match) return [];
  const suffixes = size >= 512
    ? ["t500x500.jpg", "large.jpg"]
    : ["t300x300.jpg", "large.jpg", "t500x500.jpg"];
  const variants = [];
  for (const suffix of suffixes) {
    const copy = new URL(parsed.href);
    copy.pathname = `${match[1]}-${suffix}`;
    const next = copy.href;
    if (next !== url && !variants.includes(next)) variants.push(next);
  }
  return variants;
}

function youtubeArtworkUrl(id, size = 512) {
  const name = size >= 512 ? "hqdefault.jpg" : size >= 128 ? "mqdefault.jpg" : "default.jpg";
  return `https://i.ytimg.com/vi/${id}/${name}`;
}

function sizedRemoteArtwork(url, size = 512) {
  let parsed;
  try { parsed = new URL(url); } catch { return url; }
  if (parsed.protocol !== "https:") return url;
  const host = parsed.hostname.toLowerCase();
  if (host === "i.ytimg.com" || host === "img.youtube.com") {
    const match = /^\/vi\/([A-Za-z0-9_-]{11})\/(?:[^/]+)\.(?:jpe?g|webp)$/i.exec(parsed.pathname);
    if (match) return youtubeArtworkUrl(match[1], size);
  }
  if (host === "sndcdn.com" || host.endsWith(".sndcdn.com")) {
    const variants = sndcdnArtworkVariants(url, size);
    if (variants.length) return variants[0];
  }
  return url;
}

/** Все безопасные варианты обложки по порядку; сеть — только для https://. */
function artworkUrls(art, size = 512) {
  const targetSize = artworkSizeValue(size);
  const out = [];
  const add = (url) => {
    if (url && !out.includes(url)) out.push(url);
  };
  if (typeof art === "string") {
    const local = localArtworkUrl(art);
    if (local) return [local];
    const safe = cleanArtworkUrl(art);
    if (!safe) return out;
    add(sizedRemoteArtwork(safe, targetSize));
    add(safe);
    for (const variant of sndcdnArtworkVariants(safe, targetSize)) add(variant);
    return out;
  }
  if (!art || typeof art !== "object") return out;
  if (typeof art.relative_path === "string" && art.relative_path.trim()) {
    out.push(`/api/artwork?path=${encodeURIComponent(art.relative_path)}&v=2&size=${targetSize}`);
    return out;
  }
  const remote = [];
  addArtworkValue(art.thumbnail, remote);
  addArtworkValue(art.thumbnails, remote);
  for (const url of remote) {
    add(sizedRemoteArtwork(url, targetSize));
    add(url);
    for (const variant of sndcdnArtworkVariants(url, targetSize)) add(variant);
  }
  const source = String(art.source || "").toLowerCase();
  const id = typeof art.source_id === "string" ? art.source_id.trim() : "";
  const youtube =
    source === "youtube" ||
    /^youtube:/.test(String(art.id || "")) ||
    /^https?:\/\/(?:[^/]+\.)?(?:youtube\.com|youtu\.be)\//i.test(String(art.source_url || ""));
  if (youtube && /^[A-Za-z0-9_-]{11}$/.test(id)) {
    add(youtubeArtworkUrl(id, targetSize));
    if (targetSize < 512) add(youtubeArtworkUrl(id, 512));
  }
  return out;
}

function artworkUrl(track, size = 512) {
  return artworkUrls(track, size)[0] || ARTWORK_PLACEHOLDER;
}

function artworkImageMarkup(art, width = 38, height = 38, size = null) {
  const targetSize = artworkSizeValue(size ?? Math.max(width, height));
  const urls = artworkUrls(art, targetSize);
  const src = urls[0] || ARTWORK_PLACEHOLDER;
  const fallback = urls.length ? urls.slice(1) : [];
  return `<img src="${esc(src)}" data-artwork-fallback="${esc(JSON.stringify(fallback))}" data-artwork-size="${targetSize}" alt="" width="${width}" height="${height}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`;
}

function setArtworkImage(img, art, options = {}) {
  if (!img) return;
  const targetSize = artworkSizeValue(options.size ?? 512);
  const pending = artworkUrls(art, targetSize);
  const placeholder = typeof options.placeholder === "string" ? options.placeholder : "";
  if (placeholder && !pending.includes(placeholder)) pending.push(placeholder);
  const onFail = typeof options.onFail === "function" ? options.onFail : () => img.remove();
  img.referrerPolicy = "no-referrer";
  img.loading = "lazy";
  img.decoding = "async";
  img.dataset.artworkSize = String(targetSize);
  let index = 0;
  const fail = () => {
    img.onerror = null;
    img.removeAttribute("data-artwork-fallback");
    onFail();
  };
  if (!pending.length) {
    img.removeAttribute("src");
    img.onerror = null;
    fail();
    return;
  }
  const signature = `${targetSize}|${pending.join("\n")}`;
  const currentSignature = img.dataset.artworkSignature;
  if (currentSignature === signature && img.getAttribute("src") && !img.dataset.artworkFailed) {
    return;
  }
  img.dataset.artworkSignature = signature;
  delete img.dataset.artworkFailed;
  img.onerror = () => {
    index += 1;
    if (index < pending.length) {
      img.dataset.artworkCurrent = String(index);
      img.src = pending[index];
    } else {
      img.dataset.artworkFailed = "1";
      fail();
    }
  };
  img.dataset.artworkCurrent = "0";
  img.src = pending[0];
}

document.addEventListener("error", (event) => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement)) return;
  const raw = img.getAttribute("data-artwork-fallback");
  if (raw === null) return;
  let pending = [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) pending = parsed;
  } catch {
    pending = [];
  }
  let next = "";
  while (pending.length) {
    const candidate = pending.shift();
    const safe = typeof candidate === "string" ? cleanArtworkUrl(candidate) : "";
    if (safe) {
      next = safe;
      break;
    }
  }
  if (next) {
    img.setAttribute("data-artwork-fallback", JSON.stringify(pending));
    img.src = next;
  } else {
    img.removeAttribute("data-artwork-fallback");
    img.remove();
  }
}, true);

async function api(path, options = {}) {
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

function updateTracksTitle() {
  $("#tracks-title").textContent = state.view === "playlist" ? state.playlistName
    : t(state.view === "likes" ? "views.likes" : "views.library");
}

function updateStats() {
  $("#stat-tracks").textContent = state.tracks.length;
  $("#stat-size").textContent = formatSize(state.totalSize);
  if (state.view === "playlist") return;
  if (state.view === "likes") {
    $("#tracks-sub").textContent = trackCountLabel(music.likes.length);
    return;
  }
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

function activeTracks() {
  if (state.view === "likes") return music.likes;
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
let prepareController = null;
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
  const key = track.id || streamUrl(track);
  if (preparedNextId === key) return;
  preparedNextId = key;
  prepareController?.abort();
  const controller = new AbortController();
  prepareController = controller;
  fetch(`${streamUrl(track)}/prepare`, { method: "POST", signal: controller.signal })
    .catch(() => {})
    .finally(() => {
      if (prepareController === controller) prepareController = null;
    });
}

function searchRow(track, index, badge = "") {
  return trackRowMarkup(track, index, {
    attrs: `data-play="${esc(track.id)}"`,
    badge,
  });
}

const trackSearchTextCache = new WeakMap();
let libraryRevision = 0;
let savedByUrlRevision = -1;
let savedByUrlCache = new Map();

function trackSearchText(track) {
  let text = trackSearchTextCache.get(track);
  if (text === undefined) {
    text = `${track.title || ""} ${track.artist || ""} ${track.album || ""}`.toLowerCase();
    trackSearchTextCache.set(track, text);
  }
  return text;
}

function savedTracksByUrl() {
  if (savedByUrlRevision !== libraryRevision) {
    savedByUrlRevision = libraryRevision;
    savedByUrlCache = new Map();
    for (const track of state.tracks) {
      if (track.source_url) savedByUrlCache.set(track.source_url, track);
    }
  }
  return savedByUrlCache;
}

function renderLibrarySearch() {
  const query = onlineQuery.toLowerCase();
  const tracks = state.tracks.filter(track => trackSearchText(track).includes(query));
  searchTracks.library = tracks;
  const container = $("#search-library");
  if (!tracks.length) {
    container.innerHTML = esc(t(state.libraryLoaded ? "empty.notFound" : "online.loading"));
    return;
  }
  const rows = tracks.slice(0, librarySearchLimit).map((track, index) => searchRow(track, index));
  const more = tracks.length > librarySearchLimit
    ? `<div class="track-more"><button type="button" class="ghost" data-search-more>${esc(t("search.more"))}</button></div>`
    : "";
  container.innerHTML = trackTableHead() + `<div class="${trackListClass()}">${rows.join("")}</div>` + more;
}

function renderOnlineGroup(source) {
  const group = onlineGroups[source];
  const saved = savedTracksByUrl();
  const tracks = (group?.rows || []).map(result => saved.get(result.source_url) || result);
  searchTracks[source] = tracks;
  const container = $(`#search-${source}`);
  if (group?.error) {
    container.innerHTML = `<button type="button" class="ghost" data-retry="${source}">${esc(t("online.failed"))}</button>`;
    return;
  }
  if (!group?.rows) {
    container.innerHTML = esc(t("online.loading"));
    return;
  }
  if (!tracks.length) {
    container.innerHTML = esc(t("empty.notFound"));
    return;
  }
  const rows = tracks.map((track, index) => {
    const badge = track.relative_path
      ? `<span class="track-badge">${esc(t("online.saved"))}</span>`
      : "";
    return searchRow(track, index, badge);
  }).join("");
  container.innerHTML = trackTableHead() + `<div class="${trackListClass()}">${rows}</div>`;
}

async function fetchOnlineGroup(source, query, signal, retry = false) {
  const group = {};
  onlineGroups[source] = group;
  if (retry) renderOnlineGroup(source);
  try {
    group.rows = source === "youtube" && music.enabled ? await music.catalog("songs", query, signal) : await api(`/api/search?${new URLSearchParams({ source, q: query })}`, { signal });
  } catch {
    group.error = true;
  }
  if (!signal.aborted) {
    renderOnlineGroup(source);
    if (source === "youtube") prepareOnlineTrack(searchTracks.youtube[0]);
  }
}

function clearSearchRequest() {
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
  $("#catalog").replaceChildren();
  librarySearchLimit = LIBRARY_SEARCH_PAGE_SIZE;
  syncSearchView();
  $(".main").scrollTop = query ? 0 : searchOriginScroll;
  renderTracks();
  if (!query) return;
  onlineRequest = new AbortController();
  const { signal } = onlineRequest;
  if (immediate) startOnlineSearch(query, signal);
  else onlineSearchTimer = setTimeout(() => startOnlineSearch(query, signal), 300);
}

function startOnlineSearch(query, signal) {
  onlineSearchTimer = null;
  if (signal.aborted) return;
  if (music.enabled) music.search(query, signal);
  for (const source of Object.keys(onlineSources)) fetchOnlineGroup(source, query, signal);
}

async function onlineAction(event) {
  if (!onlineQuery) return;
  const button = event.target.closest("button");
  if (button) {
    if (button.closest(".row-action")) return;
    if (button.dataset.radio) return music.radio(button.dataset.radio);
    if (button.dataset.enqueue) {
      const track = searchTracks.youtube.find(x => x.id === button.dataset.enqueue);
      if (track) music.enqueue(track);
      return;
    }
    const group = button.closest("[data-search-group]");
    const source = group?.dataset.searchGroup;
    const { save, retry } = button.dataset;
    if (button.hasAttribute("data-search-more")) {
      const firstNewRow = librarySearchLimit;
      librarySearchLimit += LIBRARY_SEARCH_PAGE_SIZE;
      renderLibrarySearch();
      $("#search-library").querySelectorAll("[data-play]")[firstNewRow]?.focus();
      return;
    }
    if (retry) return fetchOnlineGroup(source, onlineQuery, onlineRequest.signal, true);
    const tracks = searchTracks[source] || [];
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
      if (onlineQuery && searchTracks[source]?.some(item => item.id === save)) renderOnlineGroup(source);
    }
    return;
  }
  const row = event.target.closest("[data-play]");
  if (!row) return;
  const source = row.closest("[data-search-group]")?.dataset.searchGroup;
  if (!source) return;
  playFromList(row.dataset.play, searchTracks[source] || []);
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
  const missing = item.state === "missing";
  let badge = "";
  if (item.state === "local") {
    badge = `<span class="track-badge">${esc(t("similar.inLibrary"))}</span>`;
  } else if (item.state === "missing") {
    badge = `<span class="track-status">${esc(t("similar.missing"))}</span>`;
  }

  const options = {
    attrs: `data-similar-play="${index}"`,
    badge,
    disabled: missing,
  };
  if (missing) {
    options.title = item.title;
    options.artist = item.artist || "";
    options.album = item.album || "";
    options.duration = "";
    options.cover = "";
    options.coverClass = "similar-cover";
    options.ariaLabel = [item.title, item.artist].filter(Boolean).join(" — ");
  } else if (track) {
    options.duration = track.duration ? formatTime(track.duration) : "";
  }
  return trackRowMarkup(track, index, options);
}

function renderSimilarList() {
  const root = $("#similar-list");
  if (!similarItems.length) {
    root.innerHTML = "";
    return;
  }
  root.innerHTML = trackTableHead() + `<div class="${trackListClass()}">${similarItems.map(similarRow).join("")}</div>`;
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
  if (event.target.closest(".row-action")) return;
  const download = event.target.closest("[data-similar-download]");
  if (download) return downloadSimilar(Number(download.dataset.similarDownload));
  const manual = event.target.closest("[data-similar-manual]");
  if (manual) return manualSimilar(Number(manual.dataset.similarManual));
  const play = event.target.closest("[data-similar-play]");
  if (!play || play.dataset.disabled === "true" || play.getAttribute("aria-disabled") === "true") return;
  return playSimilar(Number(play.dataset.similarPlay));
}

const TRACK_ICONS = {
  radio: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.5"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2"/></svg>',
  enqueue: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19h14"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
};

const MENU_ICONS = {
  wave: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 6v12M12 3v18M16 6v12M20 10v4"/></svg>',
  artist: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 20a7 7 0 0 1 14 0"/></svg>',
  download: TRACK_ICONS.download,
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21 3.8 13C-2 6 6 0 12 6c6-6 14 0 8.2 7Z"/></svg>',
  heartFilled: '<svg viewBox="0 0 24 24" class="filled" aria-hidden="true"><path d="M12 21 3.8 13C-2 6 6 0 12 6c6-6 14 0 8.2 7Z"/></svg>',
  dislike: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>',
  radio: TRACK_ICONS.radio,
  enqueue: TRACK_ICONS.enqueue,
  search: TRACK_ICONS.search,
  similar: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M4 12h7M4 17h9"/><path d="m15 15 5-3-5-3z"/><path d="M19 12v6"/></svg>',
  playlist: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h11M4 12h11M4 18h7"/><path d="M17 6v8.5"/><circle cx="15" cy="16.5" r="2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  remove: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  delete: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>',
};

function trackListClass() {
  return `track-list${state.playing ? " is-playing" : ""}`;
}

function isActivationKey(event) {
  return event.key === "Enter" || event.key === " " || event.code === "Enter" || event.code === "Space";
}

function trackTableHead() {
  return `<div class="track-head">
    <span class="col-index">#</span>
    <span></span>
    <span data-i18n="columns.title">${esc(t("columns.title"))}</span>
    <span class="col-album" data-i18n="columns.album">${esc(t("columns.album"))}</span>
    <span class="col-dur" data-i18n="columns.duration">${esc(t("columns.duration"))}</span>
    <span class="col-actions"></span>
  </div>`;
}

function trackRowMarkup(track, index, options = {}) {
  const {
    attrs = "",
    rowClass = "",
    style = "",
    badge = "",
    cover = track
      ? `<span class="cover-note">♪</span>${artworkImageMarkup(track)}`
      : "",
    coverClass = "",
    duration = track?.duration ? formatTime(track.duration) : "",
    title = track?.title ?? "",
    artist = track?.artist ?? "",
    album = track?.album ?? "",
    current = Boolean(track?.id && track.id === state.currentId),
    disabled = false,
    ariaLabel = "",
  } = options;
  const label = ariaLabel || [title, artist].filter(Boolean).join(" — ");
  const classes = ["track-row"];
  if (current) classes.push("current");
  if (disabled) classes.push("is-disabled");
  if (rowClass) classes.push(rowClass);

  const moreId = track?.id != null && track.id !== "" ? String(track.id) : "";
  const moreButton = `<button
          class="row-action"
          type="button"
          data-more="${esc(moreId)}"
          title="${esc(t("track.more"))}"
          aria-label="${esc(t("track.actionsAria", { title }))}"
          aria-haspopup="menu"
        >
          <svg viewBox="0 0 24 24" class="filled" aria-hidden="true">
            <circle cx="5" cy="12" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="19" cy="12" r="1.6" />
          </svg>
        </button>`;

  const idAttr = track?.id ? ` data-track-id="${esc(track.id)}"` : "";
  const styleAttr = style ? ` style="${esc(style)}"` : "";
  const roleAttrs = disabled
    ? ' role="button" data-disabled="true" tabindex="-1"'
    : ' role="button" tabindex="0"';
  const coverContent = cover ?? "";
  return `<div class="${classes.join(" ")}"${idAttr}${attrs ? ` ${attrs}` : ""}${roleAttrs} aria-label="${esc(label)}"${styleAttr}>
      <div class="t-index">
        <span class="num">${index + 1}</span>
        <span class="bars"><i></i><i></i><i></i></span>
      </div>
      <div class="cover thumb${coverClass ? ` ${coverClass}` : ""}">${coverContent}</div>
      <div class="t-main">
        <div class="t-title"><span class="t-title-text">${esc(title)}</span>${badge}</div>
        <div class="t-artist">${esc(artist)}</div>
      </div>
      <div class="t-album">${esc(album)}</div>
      <div class="t-duration">${esc(duration)}</div>
      <div class="t-actions">${moreButton}</div>
    </div>`;
}

function emptyState(title, hint = "") {
  return `<div class="empty"><strong>${esc(title)}</strong>${esc(hint)}</div>`;
}

let virtualRange = { start: -1, end: -1 };
let pendingScrollUpdate = false;
let listOffsetTop = 0;
let listMetricsDirty = true;
const trackRowPool = [];

function createReusableTrackRow(extraClass = "", absolute = true) {
  const row = document.createElement("div");
  row.className = `track-row${extraClass ? ` ${extraClass}` : ""}`;
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  if (absolute) {
    row.style.position = "absolute";
    row.style.top = "0";
    row.style.left = "0";
    row.style.right = "0";
  }
  row.innerHTML = `
      <div class="t-index">
        <span class="num"></span>
        <span class="bars"><i></i><i></i><i></i></span>
      </div>
      <div class="cover thumb"><span class="cover-note">♪</span><img alt="" width="38" height="38" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></div>
      <div class="t-main">
        <div class="t-title"><span class="t-title-text"></span></div>
        <div class="t-artist"></div>
      </div>
      <div class="t-album"></div>
      <div class="t-duration"></div>
      <div class="t-actions"><button class="row-action" type="button" aria-haspopup="menu"><svg viewBox="0 0 24 24" class="filled" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg></button></div>`;
  row._parts = {
    num: row.querySelector(".num"),
    title: row.querySelector(".t-title-text"),
    artist: row.querySelector(".t-artist"),
    album: row.querySelector(".t-album"),
    duration: row.querySelector(".t-duration"),
    image: row.querySelector(".cover.thumb img"),
    more: row.querySelector(".row-action"),
  };
  row._key = "";
  return row;
}

function syncReusableTrackRow(row, track, index, options = {}) {
  const current = options.current !== undefined
    ? Boolean(options.current)
    : Boolean(track.id && track.id === state.currentId);
  const artistText = options.artist !== undefined ? options.artist : (track.artist ?? "");
  const durationText = options.duration !== undefined
    ? options.duration
    : (track.duration ? formatTime(track.duration) : "");
  const label = options.ariaLabel || [track.title || "", track.artist || ""].filter(Boolean).join(" — ");
  const key = [
    track.id,
    index,
    current ? "1" : "0",
    track.title || "",
    artistText,
    track.album || "",
    durationText,
    track.relative_path || "",
    track.thumbnail || "",
    label,
    options.queueIndex ?? "",
  ].join("\u0001");
  if (options.absolute !== false) {
    row.style.transform = `translateY(${index * ROW_HEIGHT + LIST_PADDING_TOP}px)`;
  }
  if (row._key === key) return;
  row._key = key;

  const parts = row._parts;
  row.classList.toggle("current", current);
  if (track.id != null && track.id !== "") {
    row.setAttribute("data-track-id", String(track.id));
    row.setAttribute("data-id", String(track.id));
  } else {
    row.removeAttribute("data-track-id");
    row.removeAttribute("data-id");
  }
  row.setAttribute("data-index", String(index));
  if (options.queueIndex !== undefined) {
    row.setAttribute("data-queue-index", String(options.queueIndex));
    if (current) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
  }
  row.setAttribute("aria-label", label);
  parts.num.textContent = String(index + 1);
  parts.title.textContent = track.title ?? "";
  parts.artist.textContent = artistText;
  parts.album.textContent = track.album ?? "";
  parts.duration.textContent = durationText;
  const moreId = track.id != null && track.id !== "" ? String(track.id) : "";
  parts.more.dataset.more = moreId;
  parts.more.title = t("track.more");
  parts.more.setAttribute("aria-label", t("track.actionsAria", { title: track.title ?? "" }));

  const image = parts.image;
  image.style.display = "";
  image.removeAttribute("data-artwork-signature");
  image.removeAttribute("data-artwork-failed");
  if (artworkUrls(track, 96).length) {
    setArtworkImage(image, track, {
      size: 96,
      onFail: () => {
        image.style.display = "none";
        image.removeAttribute("src");
      },
    });
  } else {
    image.style.display = "none";
    image.onerror = null;
    image.removeAttribute("src");
    delete image.dataset.artworkSignature;
  }
}

function renderTracks() {
  if (similarOpen) return;
  if (onlineQuery) {
    renderLibrarySearch();
    for (const source of Object.keys(onlineSources)) renderOnlineGroup(source);
    return;
  }
  const list = activeTracks();
  state.visible = list;
  const container = $("#track-list");
  container.classList.toggle("is-playing", state.playing);
  virtualRange = { start: -1, end: -1 };
  renderedStart = -1;
  renderedEnd = -1;
  listMetricsDirty = true;

  if ($("#view-tracks").hidden) {
    releaseTrackRowPoolImages();
    container.replaceChildren();
    container.dataset.mode = "empty";
    return;
  }
  if (!list.length) {
    releaseTrackRowPoolImages();
    container.style.height = "0px";
    container.dataset.mode = "empty";
    if (state.view === "likes") {
      container.innerHTML = emptyState(t("empty.likesHint"));
    } else if (state.view === "playlist") {
      container.innerHTML = state.playlistTracks.length
        ? emptyState(t("empty.notFound"), t("empty.tryAnother"))
        : emptyState(t("empty.playlistEmpty"), t("empty.playlistHint"));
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
  listMetricsDirty = true;
  renderTracks();
}

let renderedStart = -1;
let renderedEnd = -1;

function updateVisibleRows(force = false) {
  if ($("#view-tracks").hidden || onlineQuery || similarOpen) return;
  const container = $("#track-list");
  const list = state.visible;
  if (!list.length) return;

  const main = $(".main");
  if (force || listMetricsDirty) {
    const mainRect = main.getBoundingClientRect();
    const listRect = container.getBoundingClientRect();
    listOffsetTop = listRect.top - mainRect.top + main.scrollTop;
    listMetricsDirty = false;
  }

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

  if (container.dataset.mode !== "rows" || container.querySelector(".empty")) {
    container.replaceChildren();
    container.dataset.mode = "rows";
  }
  const count = end - start;
  while (trackRowPool.length < count) {
    trackRowPool.push(createReusableTrackRow());
  }
  for (let i = 0; i < count; i += 1) {
    const row = trackRowPool[i];
    syncReusableTrackRow(row, list[start + i], start + i);
    if (row.parentNode !== container) container.append(row);
  }
  for (let i = count; i < trackRowPool.length; i += 1) {
    const row = trackRowPool[i];
    if (row.parentNode === container) {
      row.remove();
      releaseTrackRowImage(row);
    }
  }
  renderedStart = start;
  renderedEnd = end;
}

function trackRow(track, index, style = "") {
  const current = track.id === state.currentId;
  return trackRowMarkup(track, index, {
    attrs: `data-id="${esc(track.id)}" data-index="${index}"`,
    style,
    duration: formatTime(track.duration),
    current: Boolean(current),
  });
}

function resetNowPlaying() {
  soundWave.finish();
  soundWave.stop();
  clearCrossfade();
  playbackOffset = null;
  state.currentId = null;
  state.queue = [];
  state.queueIndex = -1;
  state.shuffleOrder = null;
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

  abortLyricsRequest();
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
  renderQueue();
}

async function deleteTrack(trackOrId) {
  const track =
    trackOrId && typeof trackOrId === "object"
      ? trackOrId
      : state.tracks.find((item) => item.id === trackOrId) ||
        state.playlistTracks.find((item) => item.id === trackOrId) ||
        state.queue.find((item) => item.id === trackOrId);
  if (!track?.relative_path) return;

  const confirmed = window.confirm(t("track.deleteConfirm", { title: track.title }));
  if (!confirmed) return;

  const trackId = track.id;
  const isCurrent =
    trackId === state.currentId ||
    (currentTrack() && currentTrack().relative_path === track.relative_path);
  if (isCurrent) resetNowPlaying();
  LYRICS_CACHE.delete(track.relative_path);

  try {
    await api(`/api/library?path=${encodeURIComponent(track.relative_path)}`, { method: "DELETE" });
  } catch (error) {
    showToast(error.message);
    return;
  }

  state.tracks = state.tracks.filter((item) => item.id !== trackId);
  libraryRevision += 1;
  state.playlistTracks = state.playlistTracks.filter((item) => item.id !== trackId);

  let queueIndex = state.queue.findIndex((item) => item.id === trackId);
  while (queueIndex >= 0) {
    clearCrossfade();
    state.queue.splice(queueIndex, 1);
    if (queueIndex < state.queueIndex) state.queueIndex -= 1;
    if (state.shuffle && Array.isArray(state.shuffleOrder)) {
      state.shuffleOrder = QueueOrder.removeIndex(state.shuffleOrder, queueIndex);
    }
    queueIndex = state.queue.findIndex((item) => item.id === trackId);
  }
  renderQueue();

  state.totalSize = state.tracks.reduce((sum, item) => sum + item.size, 0);
  updateStats();
  updatePlaylistSubtitle();
  renderTracks();
  loadPlaylists();
  showToast(t("track.deleted", { title: track.title }));
}

async function loadLibrary(force = false) {
  try {
    const data = await api(`/api/library${force ? "?refresh=true" : ""}`);
    state.tracks = data.entries;
    libraryRevision += 1;
    state.totalSize = data.total_size;
    state.libraryLoaded = true;
    state.libraryDirty = false;
    updateStats();
    renderTracks();
  } catch (error) {
    showToast(error.message);
  }
}

/* ---------- воспроизведение ---------- */

let streamRetries = 0;
function startTrack(track) {
  if (music.enabled) music.resetPlayback();
  streamRetries = 0;
  clearCrossfade();
  if (crossfadeEnabled) ensureAudioGraph();
  resumeAudioGraph();
  audio.src = streamUrl(track);
  audio
    .play()
    .catch((error) => {
      if (music.enabled && track.source === "youtube" && !track.relative_path &&
          error.name === "NotSupportedError") return;
      if (error.name !== "AbortError") {
        showToast(t("error.play", { message: error.message }));
      }
    });

  showPlayingTrack(track);
}

function showPlayingTrack(track) {
  playbackOffset = null;
  prepareController?.abort();
  prepareController = null;
  preparedNextId = null;
  state.currentId = track.id;
  soundWave.started(track);
  updateNowPlaying(track);
  syncAudioDuration();
  markCurrentRow();
  renderQueue();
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
    // The actual fade is scheduled once on the Web Audio timeline so it keeps
    // working while the page is in the tray and no timer is needed.
    return;
  }

  if (!crossfadeEnabled || audio.paused || audio.seeking || state.seeking ||
      vis.ctx?.state !== "running" || !Number.isFinite(audio.duration)) return;

  const remaining = audio.duration - audio.currentTime;
  if (remaining <= 0 || (!crossfade && remaining > crossfadeDuration + 5)) return;
  if (!crossfade) {
    const index = nextQueueIndex(true);
    if (state.repeat === "one" || index === null || state.queue[index].id === state.currentId ||
        (!state.queue[index].relative_path && state.queue[index].source !== "youtube")) return;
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
      const oldRemaining = Number.isFinite(audio.duration)
        ? Math.max(0.05, audio.duration - transition.start)
        : Math.max(0.05, crossfadeDuration);
      const oldElement = audio;
      const newElement = spareAudio;
      state.queueIndex = transition.index;
      // Управление плеером сразу переходит к новому треку, предыдущий ещё затихает.
      [audio, spareAudio] = [spareAudio, audio];
      if (vis.ctx) {
        const now = vis.ctx.currentTime;
        const oldGain = crossfadeGains.get(oldElement);
        const newGain = crossfadeGains.get(newElement);
        if (oldGain && newGain) {
          oldGain.cancelScheduledValues(now);
          newGain.cancelScheduledValues(now);
          oldGain.setValueAtTime(oldGain.value, now);
          newGain.setValueAtTime(newGain.value, now);
          oldGain.linearRampToValueAtTime(0, now + oldRemaining);
          newGain.linearRampToValueAtTime(1, now + oldRemaining);
        }
      }
      soundWave.finish();
      showPlayingTrack(state.queue[state.queueIndex]);
      setPlaying(true);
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
  if (uiIsHidden()) return;
  for (const row of document.querySelectorAll(".track-row[data-track-id]")) {
    row.classList.toggle("current", row.dataset.trackId === state.currentId);
  }
}

const artistInfoCache = new Map();
let artistRenderToken = 0;

function splitArtistNames(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];
  const seen = new Set();
  return raw
    .split(/\s*(?:,|;|\s+&\s+|\s+(?:feat\.?|ft\.?|featuring)\s+|\s+\/\s+)\s*/i)
    .map((name) => name.trim())
    .filter((name) => {
      if (!name) return false;
      const key = name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function artistCacheKey(name) {
  return String(name || "").trim().toLowerCase();
}

function artistInitial(name) {
  const first = Array.from(String(name || "").trim())[0];
  return first ? first.toUpperCase() : "?";
}

function createArtistAvatar(name) {
  const avatar = document.createElement("span");
  avatar.className = "fs-artist-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = artistInitial(name);
  return avatar;
}

function paintArtistAvatar(avatar, url) {
  if (!avatar || typeof url !== "string" || !url.startsWith("https://")) return;
  const existing = avatar.querySelector("img");
  if (existing && existing.dataset.src === url) return;
  if (existing) existing.remove();
  const img = new Image();
  img.alt = "";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.dataset.src = url;
  img.onerror = () => img.remove();
  img.src = url;
  avatar.append(img);
}

function playerArtistLinksAvailable() {
  return location.hostname === "127.0.0.1" && typeof music.lookupArtist === "function" &&
    typeof music.openArtistByName === "function";
}

function requestArtistInfo(name) {
  if (!playerArtistLinksAvailable()) return Promise.resolve(null);
  const key = artistCacheKey(name);
  if (artistInfoCache.has(key)) return Promise.resolve(artistInfoCache.get(key));
  return Promise.resolve()
    .then(() => music.lookupArtist(name))
    .then((info) => {
      const resolved = info && info.browse ? info : null;
      artistInfoCache.set(key, resolved);
      return resolved;
    })
    .catch(() => null);
}

async function openArtistFromPlayer(name, browse) {
  if (!name || !playerArtistLinksAvailable()) return;
  try {
    let target = browse || "";
    if (!target) {
      const info = await requestArtistInfo(name);
      target = info?.browse || "";
    }
    if (target) await music.openArtist(target);
    else await music.openArtistByName(name);
  } catch (error) {
    showToast(String(error?.message || error));
  }
}

function renderNowArtist(track) {
  const node = $("#now-artist");
  node.replaceChildren();
  node.removeAttribute("title");
  const names = splitArtistNames(track?.artist);
  if (!names.length) return;
  const interactive = playerArtistLinksAvailable();
  if (!interactive) {
    node.textContent = names.join(", ");
    node.title = track?.artist || "";
    return;
  }
  names.forEach((name, index) => {
    if (index) node.append(document.createTextNode(", "));
    const link = document.createElement("button");
    link.type = "button";
    link.className = "now-artist-link";
    link.textContent = name;
    link.title = t("player.artistPage", { name });
    link.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openArtistFromPlayer(name);
    });
    node.append(link);
  });
}

function renderFullscreenArtists(track) {
  const node = $("#fs-artist");
  node.replaceChildren();
  const token = ++artistRenderToken;
  const names = splitArtistNames(track?.artist);
  if (!names.length) {
    if (track?.artist) node.textContent = track.artist;
    return;
  }
  const interactive = playerArtistLinksAvailable();
  for (const name of names) {
    const chip = document.createElement(interactive ? "button" : "span");
    if (interactive) {
      chip.type = "button";
      chip.setAttribute("aria-label", t("player.artistPage", { name }));
    }
    chip.className = "fs-artist-chip";
    chip.title = name;
    const avatar = createArtistAvatar(name);
    const label = document.createElement("span");
    label.className = "fs-artist-name";
    label.textContent = name;
    chip.append(avatar, label);
    if (interactive) {
      chip.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openArtistFromPlayer(name, chip.dataset.browse);
      });
    }
    node.append(chip);
    if (!interactive) continue;
    const key = artistCacheKey(name);
    const applyInfo = (info) => {
      if (token !== artistRenderToken || !chip.isConnected || !info) return;
      if (info.browse) chip.dataset.browse = info.browse;
      if (info.thumbnail) paintArtistAvatar(avatar, info.thumbnail);
    };
    if (artistInfoCache.has(key)) applyInfo(artistInfoCache.get(key));
    else requestArtistInfo(name).then(applyInfo);
  }
}

let playerRatingBusy = false;

function syncFullscreenSound() {
  const button = $("#fs-sound");
  if (!button) return;
  const label = $("#fs-sound-label");
  if (label) label.textContent = t("player.mySound");
  const hasTrack = !!currentTrack();
  const caption = t("player.mySound");
  button.disabled = !hasTrack;
  button.title = caption;
  button.setAttribute("aria-label", caption);
  button.classList.toggle("playing", Boolean(hasTrack && soundWave.active && state.playing));
}

function syncPlayerRating(track = currentTrack()) {
  const hasTrack = !!track;
  const rating = trackRating(track);
  const entries = [
    ["#like", rating === 1, "player.unlike", "player.like"],
    ["#fs-like", rating === 1, "player.unlike", "player.like"],
    ["#dislike", rating === -1, "player.undislike", "player.dislike"],
    ["#fs-dislike", rating === -1, "player.undislike", "player.dislike"],
  ];
  for (const [selector, pressed, pressedKey, key] of entries) {
    const button = $(selector);
    if (!button) continue;
    button.disabled = !hasTrack || playerRatingBusy;
    button.setAttribute("aria-pressed", String(pressed));
    const caption = t(pressed ? pressedKey : key);
    button.title = caption;
    button.setAttribute("aria-label", caption);
  }
  syncFullscreenSound();
}

async function rateCurrentTrack(value) {
  const track = currentTrack();
  if (!track || playerRatingBusy) return;
  const current = trackRating(track);
  const target = current === value ? 0 : value;
  playerRatingBusy = true;
  syncPlayerRating(track);
  try {
    await soundWave.rate(target);
  } catch (error) {
    showToast(String(error?.message || error));
  } finally {
    playerRatingBusy = false;
    syncPlayerRating(currentTrack());
  }
}

function updateNowPlaying(track) {
  if (uiIsHidden()) {
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || "",
        artwork: [{ src: artworkUrl(track, 512), sizes: "512x512" }],
      });
    }
    return;
  }
  $("#now-title").textContent = track.title;
  renderNowArtist(track);
  $("#now-title").title = track.title;

  const image = $("#now-cover");
  setArtworkImage(image, track, { size: 128, onFail: () => image.removeAttribute("src") });

  const cover = $("#fs-cover");
  setArtworkImage(cover, track, { size: 512, onFail: () => cover.removeAttribute("src") });

  $("#fs-title").textContent = track.title;
  renderFullscreenArtists(track);
  $("#fs-album").textContent = track.album || "";
  $("#fs-title").title = track.title;

  updateTitlebarTrack(track);
  syncPlayerRating(track);
  updateLyricsUI();

  if (state.fullscreen && !state.windowHidden && !document.hidden) refreshVisualPalette(track);

  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || "",
      artwork: [{ src: artworkUrl(track, 512), sizes: "512x512" }],
    });
  }

  if (state.lyricsOpen || state.lyricsPath === (track.relative_path || track.id)) {
    ensureTrackLyrics(track);
  }
}

/* ---------- текст песни (LRCLIB / .lrc) ---------- */

const LYRICS_CACHE = new Map();
const LYRICS_CACHE_LIMIT = 48;
let lyricsRequest = null;
let lyricsLineNodes = [];
let lyricsLineTimes = [];

function abortLyricsRequest() {
  lyricsRequest?.abort();
  lyricsRequest = null;
}

function rememberLyrics(path, data) {
  if (LYRICS_CACHE.has(path)) LYRICS_CACHE.delete(path);
  LYRICS_CACHE.set(path, data);
  while (LYRICS_CACHE.size > LYRICS_CACHE_LIMIT) {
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
    const track = currentTrack();
    if (track) ensureTrackLyrics(track);
    else renderLyrics();
    requestAnimationFrame(() => syncLyricsProgress(true));
    setTimeout(() => {
      if (state.lyricsOpen) syncLyricsProgress(true);
    }, 260);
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
    abortLyricsRequest();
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
    abortLyricsRequest();
    ++state.lyricsToken;
    const cached = LYRICS_CACHE.get(path);
    LYRICS_CACHE.delete(path);
    LYRICS_CACHE.set(path, cached);
    state.lyricsPath = path;
    state.lyricsLoading = false;
    state.lyricsData = cached;
    state.lyricsActiveIndex = -1;
    state.lyricsUserScrollUntil = 0;
    renderLyrics();
    return;
  }

  abortLyricsRequest();
  const controller = new AbortController();
  lyricsRequest = controller;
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
      params.set("title", track.title);
      params.set("artist", track.artist || "");
      if (track.duration > 0) params.set("duration", track.duration);
    }
    const query = `${endpoint}?${params}`;
    const data = await api(query, { signal: controller.signal });
    if (token !== state.lyricsToken) return;
    state.lyricsLoading = false;
    state.lyricsData = data;
    if (data && data.found) rememberLyrics(path, data);
    renderLyrics();
  } catch (error) {
    if (error?.name === "AbortError" || token !== state.lyricsToken) return;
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
  } finally {
    if (lyricsRequest === controller) lyricsRequest = null;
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
  if (["BetterLyrics", "lrc.red"].includes(source)) return source;
  const key = LYRICS_SOURCE_LABELS[source];
  return key ? t(key) : "";
}

function renderLyrics() {
  const content = $("#fs-lyrics-content");
  const viewport = $("#fs-lyrics-viewport");
  if (!content) return;

  const track = currentTrack();
  const showState = (html) => {
    lyricsLineNodes = [];
    lyricsLineTimes = [];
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

  const source = lyricsSourceLabel(data.source);
  const sourceMarkup = source === "lrc.red"
    ? '<a class="lyrics-source" href="https://lrc.red/" target="_blank" rel="noopener noreferrer">lrc.red</a>'
    : source ? `<span class="lyrics-source">${esc(source)}</span>` : "";
  if (data.synced && Array.isArray(data.lines) && data.lines.length) {
    content.innerHTML = sourceMarkup + data.lines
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
    lyricsLineNodes = Array.from(content.querySelectorAll(".lyric-line"));
    lyricsLineTimes = data.lines.map((line) => Number(line.time) || 0);
    state.lyricsActiveIndex = -1;
    syncLyricsProgress(true);
    return;
  }

  lyricsLineNodes = [];
  lyricsLineTimes = [];
  const plainLines = String(data.plain || "")
    .split(/\r?\n/)
    .map((line) => line.trim());
  content.innerHTML = `
    <div class="lyrics-meta">
      <span class="lyrics-plain-badge">${esc(t("lyrics.unsynced"))}</span>
      ${sourceMarkup}
    </div>
    ${plainLines
      .map((line) => `<p class="lyric-plain-line">${line ? esc(line) : "&nbsp;"}</p>`)
      .join("")}
  `;
}

function lyricActiveIndexAt(lines, times, current, hint) {
  if (window.PerfUtils?.findActiveLyricIndex) {
    return window.PerfUtils.findActiveLyricIndex(
      times.length === lines.length ? times : lines,
      current,
      hint,
    );
  }
  let active = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if ((Number(lines[i]?.time) || 0) <= current) active = i;
    else break;
  }
  return active;
}

function syncLyricsProgress(forceScroll = false) {
  const data = state.lyricsData;
  if (!data || !data.synced || !Array.isArray(data.lines) || !data.lines.length) return;
  if (state.windowHidden || document.hidden) return;

  const lines = data.lines;
  const current = playbackTime() + 0.08;
  const previous = state.lyricsActiveIndex;
  const activeIndex = lyricActiveIndexAt(lines, lyricsLineTimes, current, previous);

  if (activeIndex === previous && !forceScroll) return;
  state.lyricsActiveIndex = activeIndex;

  const content = $("#fs-lyrics-content");
  if (!content) return;
  if (lyricsLineNodes.length !== lines.length || lyricsLineNodes.some((node) => !node.isConnected)) {
    lyricsLineNodes = Array.from(content.querySelectorAll(".lyric-line"));
  }
  const nodes = lyricsLineNodes;
  const updateNode = (index) => {
    const node = nodes[index];
    if (!node) return;
    node.classList.toggle("is-active", index === activeIndex);
    node.classList.toggle("is-past", activeIndex >= 0 && index < activeIndex);
  };
  if (previous !== activeIndex) {
    const from = Math.max(0, Math.min(previous === -1 ? 0 : previous, activeIndex === -1 ? 0 : activeIndex));
    const to = Math.max(previous, activeIndex);
    for (let i = from; i <= to; i += 1) updateNode(i);
  } else if (activeIndex >= 0) {
    updateNode(activeIndex);
  }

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
const PALETTE_LIMIT = 32;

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
  lastPulse: "",
  lastEnergy: "",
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
// Blobs are huge on screen, but rasterising them at full vmax size costs
// tens of MB of GPU textures. Draw them at 1/4 size and scale in the GPU.
const BLOB_RENDER_SCALE = 4;
const FULLSCREEN_DORMANT_DELAY_MS = 380;
let fullscreenDormantTimer = null;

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
  // Drop the decoded source image as soon as the 48x48 sample is taken.
  image.src = "";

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
  if (state.windowHidden || document.hidden) return;
  const token = ++vis.paletteToken;

  if (!track) {
    paintPalette(null);
    return;
  }

  const url = artworkUrl(track, 320);
  const cached = PALETTES.get(url);
  paintPalette(cached || null);
  if (cached) return;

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

function suspendAudioGraphIfIdle() {
  if (!vis.ctx || vis.ctx.state !== "running") return;
  if (!audio.paused || !spareAudio.paused || crossfade) return;
  vis.ctx.suspend().catch(() => {});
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
  const nodes = document.querySelectorAll(".fs-aurora .fs-blob");
  if (ambient.items.length === nodes.length) return;

  ambient.items = Array.from(nodes).map((node, index) => ({
    node,
    phase: index * 1.9 + Math.random() * 1.2,
    x: (Math.random() - 0.5) * window.innerWidth * 0.3,
    y: (Math.random() - 0.5) * window.innerHeight * 0.3,
    scale: 1,
    tone: null,
    glow: 0.24,
    lastTransform: "",
    lastOpacity: "",
  }));
}

function setVisualVars(node, pulse, energy) {
  const pulseText = pulse.toFixed(3);
  const energyText = energy.toFixed(3);
  if (vis.lastPulse !== pulseText) {
    vis.lastPulse = pulseText;
    node.style.setProperty("--pulse", pulseText);
  }
  if (vis.lastEnergy !== energyText) {
    vis.lastEnergy = energyText;
    node.style.setProperty("--energy", energyText);
  }
}

function updateAudioLevels() {
  const node = $("#fullscreen-player");

  if (!vis.analyser || audio.paused) {
    vis.pulse *= 0.86;
    vis.energy *= 0.9;
    if (vis.pulse < 0.002) vis.pulse = 0;
    if (vis.energy < 0.002) vis.energy = 0;
    setVisualVars(node, vis.pulse, vis.energy);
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

  setVisualVars(node, vis.pulse, vis.energy);
}

/** Дрейф четырёх пятен: каждое летит по своей медленной орбите. */
function ambientTick(now) {
  const items = ambient.items;
  if (!items.length) return;

  const dt = ambient.last ? clamp((now - ambient.last) / 1000, 0, 0.08) : 0.016;
  ambient.last = now;
  ambient.time += dt;

  const time = ambient.time;
  const width = window.innerWidth;
  const height = window.innerHeight;
  const pulse = clamp(vis.pulse, 0, 1);
  const energy = clamp(vis.energy, 0, 1);
  ambient.flash = Math.max(0, ambient.flash - dt * 1.4);
  const flash = ambient.flash;
  const still = reducedMotion.matches;

  items.forEach((blob, index) => {
    // дыхание + удар: пятно раздувается и вспыхивает
    const breathe = 0.5 + 0.5 * Math.sin(time * (0.45 + index * 0.08) + blob.phase * 2.2);
    const kick = pulse * (0.5 + index * 0.12) + flash * (0.45 + index * 0.1);
    blob.glow += (0.24 + energy * 0.18 + breathe * 0.1 + kick * 0.52 - blob.glow) * 0.35;
    const glow = clamp(blob.glow, 0.08, 0.95);

    if (!still) {
      // позиция: лиссажу-орбита, догоняем её с мягким отставанием
      const orbitX = Math.sin(time * (0.38 + index * 0.055) + blob.phase) * width * 0.3;
      const orbitY =
        Math.cos(time * (0.29 + index * 0.065) + blob.phase * 1.6) * height * 0.26;
      const ease = 1 - Math.exp(-dt * 1.6);
      blob.x += (orbitX - blob.x) * ease;
      blob.y += (orbitY - blob.y) * ease;
      blob.scale = 0.94 + breathe * 0.05 + pulse * (0.05 + index * 0.012) + flash * 0.07;
    }

    const transform =
      `translate3d(${blob.x.toFixed(1)}px, ${blob.y.toFixed(1)}px, 0) scale(${(blob.scale * BLOB_RENDER_SCALE).toFixed(3)})`;
    if (blob.lastTransform !== transform) {
      blob.lastTransform = transform;
      blob.node.style.transform = transform;
    }
    const opacity = glow.toFixed(3);
    if (blob.lastOpacity !== opacity) {
      blob.lastOpacity = opacity;
      blob.node.style.opacity = opacity;
    }
  });
}

function visualTick(now) {
  if (state.windowHidden || document.hidden) {
    vis.raf = 0;
    return;
  }
  vis.raf = requestAnimationFrame(visualTick);

  if (now - vis.updatedAt >= 50) {
    vis.updatedAt = now;
    updateAudioLevels();
    if (state.fullscreen && state.lyricsOpen) syncLyricsProgress();
  }

  ambientTick(now);
}

function startVisuals() {
  if (!state.fullscreen || state.windowHidden || document.hidden) return;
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
  vis.lastPulse = "0";
  vis.lastEnergy = "0";
  node.style.setProperty("--pulse", "0");
  node.style.setProperty("--energy", "0");
}

function currentTrack() {
  if (!state.currentId) return null;
  if (soundWave.active) return state.queue[state.queueIndex];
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
  syncQueueToggles();
  renderQueue();
  updateLyricsUI();
  if (state.lyricsOpen) {
    if (track) ensureTrackLyrics(track);
    else renderLyrics();
  }
  $("#fs-total-time").textContent = formatTime(playbackDuration());
  updateTimeline();
}

function releaseArtworkImage(img) {
  if (!img) return;
  img.onerror = null;
  img.removeAttribute("src");
  img.removeAttribute("data-artwork-fallback");
  img.removeAttribute("data-artwork-current");
  delete img.dataset.artworkSignature;
  delete img.dataset.artworkFailed;
}

function releaseTrackRowImage(row) {
  if (!row) return;
  releaseArtworkImage(row._parts?.image);
  // The next time this pooled row is shown, syncReusableTrackRow must reload
  // the cover instead of taking its same-key fast path.
  row._key = "";
}

function releaseTrackRowPoolImages() {
  for (const row of trackRowPool) releaseTrackRowImage(row);
}

function scheduleFullscreenDormant() {
  clearTimeout(fullscreenDormantTimer);
  fullscreenDormantTimer = setTimeout(() => {
    fullscreenDormantTimer = null;
    if (state.fullscreen) return;
    releaseArtworkImage($("#fs-cover"));
    $("#fullscreen-player")?.classList.add("is-dormant");
  }, FULLSCREEN_DORMANT_DELAY_MS);
}

function setFullscreen(open) {
  if (state.fullscreen === open) return;

  // Закрытие жестом/кнопкой должно «съесть» историю, а не добавить новую.
  if (!open && isMobileLayout() && !historyLock && history.state?.fullscreen) {
    history.back();
    return;
  }

  state.fullscreen = open;
  renderQueue({ force: true });

  const node = $("#fullscreen-player");
  if (open) {
    clearTimeout(fullscreenDormantTimer);
    fullscreenDormantTimer = null;
    node.classList.remove("is-dormant");
    // Force a layout while the panel is mounted again so the slide-in
    // transition starts from translateY(100%) instead of jumping in place.
    void node.offsetWidth;
  }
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
    $("#titlebar-collapse").focus({ preventScroll: true });
  } else {
    stopVisuals();
    ++vis.paletteToken;
    suspendAudioGraphIfIdle();
    node.setAttribute("inert", "");
    scheduleFullscreenDormant();
    $("#expand").focus({ preventScroll: true });
  }

  if (isMobileLayout() && !historyLock) {
    const current = history.state || {};
    if (current.fullscreen !== open) {
      history.pushState({ view: state.view, fullscreen: open }, "");
    }
  }
}

function playFromList(trackId, tracks = state.visible) {
  const index = tracks.findIndex((track) => track.id === trackId);
  if (index < 0) return;

  if (trackId === state.currentId && audio.src && !audio.error) {
    if (audio.paused) {
      resumeAudioGraph();
      audio.play();
    } else audio.pause();
    return;
  }

  soundWave.stop();
  state.queue = tracks.slice();
  state.queueIndex = index;
  rebuildShuffleOrder();
  startTrack(state.queue[index]);
  renderQueue({ force: true });
}

function playAll() {
  const tracks = onlineQuery
    ? Object.values(searchTracks).find(group => group.length)
    : state.visible;
  if (!tracks?.length) {
    showToast(t("queue.noTracks"));
    return;
  }
  soundWave.stop();
  state.queue = tracks.slice();
  state.queueIndex = 0;
  rebuildShuffleOrder();
  startTrack(state.queue[0]);
  renderQueue({ force: true });
}

function nextQueueIndex(auto) {
  if (!state.queue.length) return null;
  if (soundWave.active) return state.queueIndex + 1 < state.queue.length ? state.queueIndex + 1 : null;
  const order = queueOrder();
  if (!order.length) return null;
  return QueueOrder.nextIndex(order, state.queueIndex, { auto, repeat: state.repeat });
}

function nextTrack(auto = false) {
  if (!state.queue.length) {
    if (!auto) showToast(t("queue.empty"));
    return;
  }

  if (auto) soundWave.finish();
  if (auto && state.repeat === "one") {
    seekPlayback(0);
    soundWave.started(currentTrack());
    resumeAudioGraph();
    audio.play();
    return;
  }
  if (soundWave.active) {
    if (!auto) soundWave.finish(true);
    soundWave.advance();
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
  if (!state.queue.length) {
    showToast(t("queue.empty"));
    return;
  }
  if (playbackTime() > 3) {
    seekPlayback(0);
    return;
  }

  const index = QueueOrder.prevIndex(queueOrder(), state.queueIndex);
  if (index === null) return;
  state.queueIndex = index;
  startTrack(state.queue[index]);
  renderQueue();
}

function setPlaying(playing) {
  state.playing = playing;
  if (music.enabled) soundUI.sync();
  $("#player").classList.toggle("playing", playing);
  $("#fullscreen-player").classList.toggle("playing", playing);
  syncFullscreenSound();
  for (const list of document.querySelectorAll(".track-list")) {
    list.classList.toggle("is-playing", playing);
  }
  const queuePanel = $("#queue-panel");
  if (queuePanel) queuePanel.classList.toggle("is-playing", playing);

  const titlebarNow = $("#titlebar-now");
  if (titlebarNow) {
    titlebarNow.classList.toggle(
      "is-paused",
      !playing && titlebarNow.classList.contains("has-track"),
    );
  }

  if (state.fullscreen && playing && !state.windowHidden && !document.hidden) startVisuals();
  if (!playing) {
    stopVisuals();
    scheduleIdleTrim();
    suspendAudioGraphIfIdle();
  } else {
    cancelIdleTrim();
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
  updateRepeatUI();
  renderQueue();
}

function toggleShuffle() {
  clearCrossfade();
  state.shuffle = !state.shuffle;
  localStorage.setItem("melodown.shuffle", state.shuffle ? "1" : "0");
  if (state.shuffle && soundWave.active) soundWave.shuffleTail();
  else if (state.shuffle) rebuildShuffleOrder();
  else state.shuffleOrder = null;
  for (const button of document.querySelectorAll("#shuffle, #fs-shuffle")) {
    button.classList.toggle("active", state.shuffle);
    button.setAttribute("aria-pressed", state.shuffle ? "true" : "false");
  }
  renderQueue();
}

/* ---------- очередь и Shuffle ---------- */

function nextShuffleSeed() {
  state.shuffleSeed = ((Number(state.shuffleSeed) || 0) + 1) % 2147483647 || 1;
  return state.shuffleSeed;
}

/** Новая очередь или включение Shuffle: текущий трек первым, остальные — по seed. */
function rebuildShuffleOrder() {
  if (!state.shuffle) {
    state.shuffleOrder = null;
    return;
  }
  const length = state.queue.length;
  if (!length) {
    state.shuffleOrder = [];
    return;
  }
  state.shuffleOrder = QueueOrder.buildShuffleOrder(length, state.queueIndex, nextShuffleSeed());
}

/** Догоняет shuffleOrder после внешних изменений state.queue (music.enqueue и т.п.). */
function ensureShuffleOrder() {
  if (!state.shuffle) {
    state.shuffleOrder = null;
    return;
  }
  const length = state.queue.length;
  if (!length) {
    state.shuffleOrder = [];
    return;
  }
  const order = state.shuffleOrder;
  const currentValid = state.queueIndex >= 0 && state.queueIndex < length;
  if (
    Array.isArray(order) &&
    order.length === length &&
    QueueOrder.isPermutation(order, length) &&
    (!currentValid || order.includes(state.queueIndex))
  ) {
    return;
  }
  if (
    Array.isArray(order) &&
    order.length > 0 &&
    order.length < length &&
    QueueOrder.isPermutation(order, order.length) &&
    (!currentValid || order.includes(state.queueIndex))
  ) {
    // Треки добавили в конец очереди: старый порядок не ломаем,
    // новые дописываем в конец перемешанными детерминированно.
    state.shuffleOrder = QueueOrder.extendShuffleOrder(order, length, state.shuffleSeed || 1);
    return;
  }
  state.shuffleOrder = QueueOrder.buildShuffleOrder(length, state.queueIndex, nextShuffleSeed());
}

function queueOrder() {
  const length = state.queue.length;
  if (!length) return [];
  if (!state.shuffle || soundWave.active) return Array.from({ length }, (_, index) => index);
  ensureShuffleOrder();
  return Array.isArray(state.shuffleOrder) ? state.shuffleOrder : [];
}

function queuePlaybackEntries() {
  if (!state.queue.length) return [];
  return QueueOrder.upcomingOrder(queueOrder(), state.queueIndex, { repeat: soundWave.active ? "off" : state.repeat });
}

function queueRowLabel(track, current) {
  const base = track.artist ? `${track.title} — ${track.artist}` : track.title;
  return t(current ? "queue.rowCurrentAria" : "queue.rowPlayAria", { track: base });
}

let queueReturnFocus = null;
let queueScrollKey = "";
let queueWindow = null;
let queueFlatRows = [];
let queuePool = [];
let queueWindowRaf = 0;
const QUEUE_DIVIDER_HEIGHT = 28;

function queueRowHeight() {
  return ROW_HEIGHT || 50;
}

function createQueuePoolEntry() {
  const wrapper = document.createElement("div");
  wrapper.style.position = "absolute";
  wrapper.style.top = "0";
  wrapper.style.left = "0";
  wrapper.style.right = "0";
  const trackItem = document.createElement("div");
  trackItem.className = "queue-item";
  trackItem.setAttribute("role", "listitem");
  const row = createReusableTrackRow("queue-row", false);
  trackItem.append(row);
  const divider = document.createElement("div");
  divider.className = "queue-divider";
  divider.setAttribute("role", "presentation");
  const span = document.createElement("span");
  divider.append(span);
  return { wrapper, trackItem, row, divider, span, type: "" };
}

function queueRowUpperBound(rows, target) {
  let low = 0;
  let high = rows.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (rows[mid].top <= target) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer;
}

function renderQueueWindow(force = false) {
  const list = $("#queue-list");
  if (!list || !queueWindow || !queueFlatRows.length) return;
  const scrollTop = list.scrollTop || 0;
  const viewport = list.clientHeight || 600;
  const buffer = queueRowHeight() * 3;
  const couldStart = queueRowUpperBound(queueFlatRows, Math.max(0, scrollTop - buffer));
  const start = Math.max(0, couldStart);
  const end = Math.min(
    queueFlatRows.length,
    queueRowUpperBound(queueFlatRows, scrollTop + viewport + buffer) + 2,
  );
  const count = Math.max(0, end - start);
  while (queuePool.length < count) queuePool.push(createQueuePoolEntry());
  for (let i = 0; i < count; i += 1) {
    const display = queueFlatRows[start + i];
    const slot = queuePool[i];
    const { wrapper } = slot;
    wrapper.style.transform = `translateY(${display.top}px)`;
    wrapper.style.height = `${display.height}px`;
    if (display.type === "divider") {
      if (slot.type !== "divider") {
        releaseTrackRowImage(slot.row);
        wrapper.replaceChildren(slot.divider);
        slot.type = "divider";
      }
      slot.span.textContent = display.label;
    } else {
      if (slot.type !== "track") {
        wrapper.replaceChildren(slot.trackItem);
        slot.type = "track";
      }
      const { entry, track, rowIndex, label, artistText, duration } = display;
      syncReusableTrackRow(slot.row, track, rowIndex, {
        absolute: false,
        current: entry.current,
        artist: artistText,
        duration,
        ariaLabel: label,
        queueIndex: entry.index,
      });
    }
    if (wrapper.parentNode !== queueWindow) queueWindow.append(wrapper);
  }
  for (let i = count; i < queuePool.length; i += 1) {
    const { wrapper, row } = queuePool[i];
    if (wrapper.parentNode === queueWindow) {
      wrapper.remove();
      releaseTrackRowImage(row);
    }
  }
  if (force) {
    // keep scroll position across re-renders unless the caller reset it
  }
}

function queueSignature() {
  const order = state.shuffle ? (state.shuffleOrder || []).join(",") : "";
  const tracks = state.queue
    .map((track) =>
      [
        track.id,
        track.title || "",
        track.artist || "",
        track.duration ?? "",
        track.relative_path ? "1" : "0",
      ].join("|"),
    )
    .join("\u0001");
  return [
    state.lang,
    state.shuffle ? "1" : "0",
    state.repeat,
    state.fullscreen ? "1" : "0",
    state.queueIndex,
    state.currentId || "",
    order,
    tracks,
  ].join("\u0002");
}

function renderQueue({ force = false } = {}) {
  const panel = $("#queue-panel");
  if (!panel) return;
  const list = $("#queue-list");
  const empty = $("#queue-empty");
  const chips = $("#queue-chips");
  const summary = $("#queue-summary");
  if (!list || !empty || !chips) return;
  if (uiIsHidden()) {
    state.queueSignature = "";
    return;
  }

  if (state.shuffle && !soundWave.active) ensureShuffleOrder();
  const count = state.queue.length;
  const entries = queuePlaybackEntries();
  const signature = queueSignature();

  panel.classList.toggle("is-fullscreen", state.fullscreen);
  panel.classList.toggle("is-playing", state.playing);
  if (!force && signature === state.queueSignature) return;
  state.queueSignature = signature;

  const scrollKey = `${state.queueIndex}|${state.currentId || ""}`;
  const currentChanged = scrollKey !== queueScrollKey;
  queueScrollKey = scrollKey;

  if (summary) summary.textContent = count ? trackCountLabel(count) : "";

  const chipLabels = [];
  if (state.shuffle) chipLabels.push({ label: t("queue.shuffleOn"), accent: true });
  if (state.repeat === "all") chipLabels.push({ label: t("queue.repeatAll"), accent: true });
  else if (state.repeat === "one") chipLabels.push({ label: t("queue.repeatOne"), accent: true });
  const hasUpcoming = entries.some((entry) => !entry.current);
  if (count && !hasUpcoming && state.repeat !== "all") {
    chipLabels.push({ label: t("queue.endOfQueue"), accent: false });
  }
  chips.innerHTML = chipLabels
    .map(
      (chip) =>
        `<span class="queue-chip${chip.accent ? " is-accent" : ""}">${esc(chip.label)}</span>`,
    )
    .join("");
  chips.hidden = chipLabels.length === 0;

  if (!count || !entries.length) {
    for (const slot of queuePool) releaseTrackRowImage(slot.row);
    list.replaceChildren();
    queueFlatRows = [];
    queueWindow = null;
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  const active = document.activeElement;
  const activeRow = active?.closest?.(".queue-row");
  const activeQueueIndex = activeRow ? activeRow.dataset.queueIndex : null;

  const flatRows = [];
  const rowHeight = queueRowHeight();
  let top = 0;
  let upNextShown = false;
  let wrappedShown = false;
  let upcomingNumber = 0;
  entries.forEach((entry) => {
    const track = state.queue[entry.index];
    if (!track) return;
    if (!entry.current && !entry.wrapped && !upNextShown) {
      flatRows.push({ type: "divider", label: t("queue.upNext"), top, height: QUEUE_DIVIDER_HEIGHT });
      top += QUEUE_DIVIDER_HEIGHT;
      upNextShown = true;
    } else if (entry.wrapped && !wrappedShown) {
      flatRows.push({ type: "divider", label: t("queue.fromStart"), top, height: QUEUE_DIVIDER_HEIGHT });
      top += QUEUE_DIVIDER_HEIGHT;
      wrappedShown = true;
    }
    const title = track.title || "—";
    const artist = track.artist || "";
    const duration = Number(track.duration) > 0 ? formatTime(track.duration) : "";
    const label = queueRowLabel({ title, artist }, entry.current);
    const artistText = artist
      ? `${artist}${entry.current ? ` · ${t("queue.nowPlaying")}` : ""}`
      : entry.current
        ? t("queue.nowPlaying")
        : "";
    const rowIndex = entry.current ? 0 : upcomingNumber++;
    flatRows.push({
      type: "track",
      entry,
      track,
      rowIndex,
      label,
      artistText,
      duration,
      top,
      height: rowHeight,
    });
    top += rowHeight;
  });
  queueFlatRows = flatRows;
  if (force || !queueWindow || !queueWindow.isConnected || queueWindow.parentNode !== list) {
    queueWindow = document.createElement("div");
    queueWindow.className = "queue-virtual";
    queueWindow.style.position = "relative";
    queueWindow.style.width = "100%";
    list.replaceChildren(queueWindow);
  }
  queueWindow.style.height = `${top}px`;
  if (force || currentChanged) list.scrollTop = 0;
  renderQueueWindow(true);

  if (activeQueueIndex !== null) {
    const rowsNow = queueWindow.querySelectorAll(".queue-row");
    const target = [...rowsNow].find((row) => row.dataset.queueIndex === activeQueueIndex);
    if (target) target.focus({ preventScroll: true });
  }
}

function syncQueueToggles() {
  for (const button of document.querySelectorAll("#queue-toggle, #fs-queue")) {
    button.classList.toggle("active", state.queueOpen);
    button.setAttribute("aria-expanded", state.queueOpen ? "true" : "false");
  }
}

function isFocusableVisible(node) {
  return Boolean(node && node.isConnected && !node.hidden && node.getClientRects().length);
}

function setQueueOpen(open, { restoreFocus = true } = {}) {
  const next = Boolean(open);
  if (state.queueOpen === next) {
    if (next) renderQueue({ force: true });
    return;
  }
  state.queueOpen = next;
  const panel = $("#queue-panel");
  const scrim = $("#queue-scrim");
  if (panel) {
    panel.hidden = !next;
    panel.classList.toggle("is-fullscreen", state.fullscreen);
  }
  if (scrim) scrim.hidden = !next;
  document.documentElement.classList.toggle("queue-open", next);

  if (next) {
    const active = document.activeElement;
    queueReturnFocus =
      active instanceof HTMLElement && active.matches("button, [href], input, select, textarea, [tabindex]")
        ? active
        : null;
    ensureShuffleOrder();
    renderQueue({ force: true });
    const closeButton = $("#queue-close");
    if (closeButton) closeButton.focus({ preventScroll: true });
  } else {
    if (restoreFocus) {
      const fallback = [queueReturnFocus, $("#queue-toggle"), $("#fs-queue")].find(isFocusableVisible);
      if (fallback) fallback.focus({ preventScroll: true });
    }
    queueReturnFocus = null;
  }
  syncQueueToggles();
}

function playQueueTrack(index) {
  const track = state.queue[index];
  if (!track) return;
  if (index === state.queueIndex && state.currentId === track.id && audio.src && !audio.error) {
    if (audio.paused) {
      resumeAudioGraph();
      audio.play();
    } else audio.pause();
    return;
  }
  clearCrossfade();
  state.queueIndex = index;
  if (state.shuffle) ensureShuffleOrder();
  startTrack(track);
  renderQueue();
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
  if (uiIsHidden()) return;
  const duration = playbackDuration();
  const current = playbackTime();
  const ratio = duration ? clamp(current / duration, 0, 1) : 0;

  renderTimeline(ratio, current);
  $("#player").style.setProperty("--progress", String(ratio));
  if (state.fullscreen && state.lyricsOpen) syncLyricsProgress();
}

function syncAudioDuration() {
  if (uiIsHidden()) return;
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
  if (resume && audio.paused) {
    resumeAudioGraph();
    audio.play().catch(() => {});
  }
  if (!state.windowHidden && !document.hidden) updateTimeline();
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
  syncVolumeUI();
}

function toggleMute() {
  const muted = !audio.muted;
  for (const element of audioElements) element.muted = muted;
  syncVolumeUI();
}

/* ---------- загрузки ---------- */

function progressPercent(job) {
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
    .map((job) => `${job.id}:${job.status}:${job.completed}:${job.failed}:${job.total}:${job.error || ""}`)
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
    const detail = await api(`/api/jobs/${jobId}`);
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
    await api(`/api/jobs/${jobId}/retry`, { method: "POST" });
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
    await api(`/api/jobs/${jobId}`, { method: "DELETE" });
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

function updatePlaylistSubtitle() {
  if (state.view !== "playlist") return;
  const count = state.playlistTracks.length;
  const parts = [trackCountLabel(count)];
  if (state.playlistMissing) parts.push(t("playlist.missing", { count: state.playlistMissing }));
  $("#tracks-sub").textContent = parts.join(" · ");
}

function renderPlaylists() {
  const list = $("#playlists");

  if (!state.playlists.length) {
    list.innerHTML = `<li class="playlists-empty">${esc(t("empty.short"))}</li>`;
    list.classList.remove("is-scrollable");
    return;
  }

  list.innerHTML = state.playlists
    .map((playlist) => {
      const active = state.view === "playlist" && playlist.id === state.playlistId;
      const letter = esc((playlist.name || "?").trim().slice(0, 1).toUpperCase());
      const thumb = playlist.cover_path
        ? `<img src="/api/artwork?path=${encodeURIComponent(playlist.cover_path)}&v=2&size=96" alt="" width="96" height="96" loading="lazy" decoding="async" onerror="this.remove()" />`
        : "";

      return `
        <li>
          <button type="button" class="${active ? "is-active" : ""}" data-playlist="${esc(playlist.id)}">
            <span class="pl-thumb">${letter}${thumb}</span>
            <span class="pl-name">${esc(playlist.name)}</span>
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
    const data = await api(`/api/playlists/${playlistId}`);
    state.playlistId = data.id;
    state.playlistName = data.name;
    state.playlistTracks = data.entries;
    state.playlistMissing = data.missing;
    $("#search").value = "";
    switchView("playlist");
  } catch (error) {
    showToast(error.message);
  }
}

async function createPlaylist(name, trackRef = null) {
  const trimmed = (name || "").trim();
  if (!trimmed) return null;

  try {
    const playlist = await api("/api/playlists", {
      method: "POST",
      body: JSON.stringify({ name: trimmed }),
    });
    await loadPlaylists();

    if (trackRef) {
      const track =
        typeof trackRef === "object"
          ? trackRef
          : state.tracks.find((item) => item.id === trackRef);
      if (track?.relative_path) await addTrackToPlaylist(playlist.id, track);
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

async function promptNewPlaylist(trackRef = null) {
  const track =
    trackRef && typeof trackRef === "object"
      ? trackRef
      : trackRef
        ? state.tracks.find((item) => item.id === trackRef)
        : null;
  const name = await askPlaylistName({ mode: "create", track });
  if (name === null) return;
  const playlist = await createPlaylist(name, track);
  if (playlist) showToast(t("playlist.created", { name: playlist.name }));
}

async function addTrackToPlaylist(playlistId, track) {
  const playlist = state.playlists.find((item) => item.id === playlistId);
  const before = playlist ? playlist.track_count : 0;

  try {
    const detail = await api(`/api/playlists/${playlistId}/tracks`, {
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
      `/api/playlists/${state.playlistId}/tracks?path=${encodeURIComponent(track.relative_path)}`,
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
    const playlist = await api(`/api/playlists/${state.playlistId}`, {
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
    await api(`/api/playlists/${state.playlistId}`, { method: "DELETE" });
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
let trackMenuBackdrop = null;
let trackMenuTrigger = null;
let trackMenuContext = null;

function closeTrackMenu({ restoreFocus = false } = {}) {
  if (!trackMenu && !trackMenuBackdrop) return;
  const trigger = trackMenuTrigger;
  trackMenu?.remove();
  trackMenuBackdrop?.remove();
  trackMenu = null;
  trackMenuBackdrop = null;
  trackMenuTrigger = null;
  trackMenuContext = null;
  if (restoreFocus && trigger?.isConnected) {
    trigger.focus({ preventScroll: true });
  }
}

function trackRating(track) {
  const rating = Number(track?.rating);
  if (rating === -1) return -1;
  if (rating === 1 || track?.liked === true) return 1;
  return 0;
}

function trackSavedLocally(track) {
  if (!track) return false;
  if (track.relative_path) return true;
  if (track.source_url && state.tracks.some((item) => item.source_url && item.source_url === track.source_url)) {
    return true;
  }
  return false;
}

function canDownloadTrack(track) {
  return Boolean(track && track.source_url && !trackSavedLocally(track));
}

function trackMenuItemMarkup({
  attrs = "",
  label,
  icon = "",
  primary = false,
  danger = false,
  disabled = false,
  extra = "",
}) {
  const classes = ["menu-item"];
  if (primary) classes.push("primary");
  if (danger) classes.push("danger");
  return `<button class="${classes.join(" ")}" type="button" role="menuitem"${disabled ? " disabled" : ""}${attrs ? ` ${attrs}` : ""}>${icon}<span class="menu-item-label">${esc(label)}</span>${extra}</button>`;
}

function trackMenuHeaderMarkup(target, title, artist) {
  const art = target.hasTrack && !target.missing
    ? `<span class="cover-note" aria-hidden="true">♪</span>${artworkImageMarkup(target.track, 38, 38, 96)}`
    : `<span class="cover-note" aria-hidden="true">♪</span>`;
  return `<div class="track-menu-header">
      <div class="cover thumb">${art}</div>
      <div class="t-main">
        <div class="t-title">${esc(title)}</div>
        <div class="t-artist">${esc(artist)}</div>
      </div>
    </div>`;
}

function trackMenuTargetFromTrack(track) {
  return {
    track,
    hasTrack: true,
    missing: false,
    title: String(track.title ?? ""),
    artist: String(track.artist ?? ""),
    album: String(track.album ?? ""),
    duration: track.duration ? formatTime(track.duration) : "",
  };
}

function missingTrackMenuTarget(item) {
  return {
    track: null,
    hasTrack: false,
    missing: true,
    title: String(item?.title ?? ""),
    artist: String(item?.artist ?? ""),
    album: String(item?.album ?? ""),
    duration: "",
  };
}

function resolveTrackMenuTarget(row) {
  if (!row) return null;
  if (row.menuTrack) return trackMenuTargetFromTrack(row.menuTrack);

  if (row.closest("#similar-list")) {
    const index = Number(row.dataset.similarPlay);
    const item = Number.isInteger(index) ? similarItems[index] : null;
    if (!item) return null;
    if (item.state === "ready" && item.track) return trackMenuTargetFromTrack(item.track);
    if (item.state === "local") {
      const local = state.tracks.find((track) => track.relative_path === item.path);
      if (local) return trackMenuTargetFromTrack(local);
    }
    return missingTrackMenuTarget(item);
  }

  if (row.closest("#queue-list")) {
    const index = Number(row.dataset.queueIndex);
    const track = Number.isInteger(index) ? state.queue[index] : null;
    return track ? trackMenuTargetFromTrack(track) : null;
  }

  const searchGroup = row.closest("[data-search-group]");
  if (searchGroup && row.dataset.play != null) {
    const tracks = searchTracks[searchGroup.dataset.searchGroup] || [];
    const track = tracks.find((item) => String(item.id) === row.dataset.play);
    return track ? trackMenuTargetFromTrack(track) : null;
  }

  if (row.closest("#track-list") && row.dataset.index != null) {
    const index = Number(row.dataset.index);
    const track = Number.isInteger(index) ? state.visible[index] : null;
    return track ? trackMenuTargetFromTrack(track) : null;
  }
  return null;
}

function positionTrackMenu(menu, trigger) {
  if (!menu || !trigger) return;
  if (isMobileLayout()) {
    menu.style.removeProperty("left");
    menu.style.removeProperty("top");
    menu.style.removeProperty("right");
    menu.style.removeProperty("bottom");
    return;
  }
  const rect = trigger.getBoundingClientRect();
  const width = menu.offsetWidth || 260;
  const height = menu.offsetHeight || 360;
  let left = rect.right - width;
  if (left < 8) left = 8;
  if (left + width > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - width - 8);
  }
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 8) {
    top = Math.max(8, rect.top - height - 6);
  }
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function bindTrackMenuKeyboard(menu) {
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeTrackMenu({ restoreFocus: true });
      return;
    }
    const items = [...menu.querySelectorAll(".menu-item:not([disabled])")];
    if (!items.length) return;
    const activeIndex = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(activeIndex + 1 + items.length) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(activeIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if (event.key === "Tab") {
      event.preventDefault();
      const step = event.shiftKey ? -1 : 1;
      items[(activeIndex + step + items.length) % items.length]?.focus();
    }
  });
}

function openTrackMenu(trigger) {
  closeTrackMenu();
  const row = trigger?.closest?.(".track-row") || null;
  const target = resolveTrackMenuTarget(row);
  if (!target) return;

  const track = target.track;
  const similarIndex =
    row?.closest?.("#similar-list") && row.dataset.similarPlay != null
      ? Number(row.dataset.similarPlay)
      : null;
  const queueRow = row?.closest?.("#queue-list .queue-row");
  const queueIndex =
    queueRow && queueRow.dataset.queueIndex != null ? Number(queueRow.dataset.queueIndex) : null;
  const inPlaylist = Boolean(
    state.view === "playlist" &&
      row?.closest?.("#track-list") &&
      track?.relative_path &&
      state.playlistTracks.some(
        (item) => item.id === track.id || item.relative_path === track.relative_path,
      ),
  );
  const missing = Boolean(target.missing);
  const title = target.title || track?.title || "";
  const artist = target.artist || track?.artist || "";

  const groups = [];
  if (!missing && music?.enabled) {
    const mainItems = [];
    mainItems.push(
      trackMenuItemMarkup({
        label: t("menu.mySound"),
        icon: MENU_ICONS.wave,
        primary: true,
        attrs: 'data-wave="1"',
      }),
    );
    if (artist.trim()) {
      mainItems.push(
        trackMenuItemMarkup({
          label: t("menu.artist"),
          icon: MENU_ICONS.artist,
          attrs: 'data-artist="1"',
        }),
      );
    }
    groups.push(mainItems.join(""));
  }

  if (!missing) {
    const mediaItems = [];
    if (canDownloadTrack(track)) {
      mediaItems.push(
        trackMenuItemMarkup({
          label: t("menu.download"),
          icon: MENU_ICONS.download,
          disabled: savingOnline.has(track.id),
          attrs: 'data-download="1" data-save="1"',
        }),
      );
    }
    if (music?.enabled && track?.source === "youtube" && track.source_id) {
      mediaItems.push(
        trackMenuItemMarkup({
          label: t("online.radio"),
          icon: MENU_ICONS.radio,
          attrs: `data-radio="${esc(track.source_id)}"`,
        }),
      );
      mediaItems.push(
        trackMenuItemMarkup({
          label: t("online.enqueue"),
          icon: MENU_ICONS.enqueue,
          attrs: 'data-enqueue="1"',
        }),
      );
    }
    if (mediaItems.length) groups.push(mediaItems.join(""));
  }

  if (!missing && music?.enabled && track?.id != null && track?.title) {
    const rating = trackRating(track);
    const liked = rating === 1;
    const disliked = rating === -1;
    const ratingItems = [
      trackMenuItemMarkup({
        label: t(liked ? "menu.unlike" : "menu.like"),
        icon: liked ? MENU_ICONS.heartFilled : MENU_ICONS.heart,
        attrs: `data-like="1" data-liked="${liked ? "true" : "false"}"`,
      }),
      trackMenuItemMarkup({
        label: t(disliked ? "menu.undislike" : "menu.dislike"),
        icon: MENU_ICONS.dislike,
        attrs: `data-dislike="1" data-disliked="${disliked ? "true" : "false"}"`,
      }),
    ];
    groups.push(ratingItems.join(""));
  }

  const manageItems = [];
  if (!missing) {
    if (inPlaylist) {
      manageItems.push(
        trackMenuItemMarkup({
          label: t("track.removeFromPlaylist"),
          icon: MENU_ICONS.remove,
          attrs: `data-remove-playlist="${esc(track.id)}"`,
        }),
      );
    }
    if (queueIndex != null) {
      manageItems.push(
        trackMenuItemMarkup({
          label: t("queue.remove"),
          icon: MENU_ICONS.remove,
          attrs: `data-queue-remove="${queueIndex}"`,
        }),
      );
    }
    if (track.relative_path) {
      manageItems.push(`<div class="menu-label">${esc(t("menu.addToPlaylist"))}</div>`);
      for (const playlist of state.playlists) {
        manageItems.push(
          trackMenuItemMarkup({
            label: playlist.name,
            icon: MENU_ICONS.playlist,
            attrs: `data-add-to="${esc(playlist.id)}"`,
            extra: `<span class="pl-count">${esc(playlist.track_count ?? "")}</span>`,
          }),
        );
      }
      manageItems.push(
        trackMenuItemMarkup({
          label: t("menu.newPlaylist"),
          icon: MENU_ICONS.plus,
          attrs: 'data-new-playlist="1"',
        }),
      );
      manageItems.push(
        trackMenuItemMarkup({
          label: t("menu.similar"),
          icon: MENU_ICONS.similar,
          attrs: `data-similar="${esc(track.id)}"`,
        }),
      );
    }
  }
  if (similarIndex != null && missing) {
    manageItems.push(
      trackMenuItemMarkup({
        label: t("similar.manual"),
        icon: MENU_ICONS.search,
        attrs: `data-similar-manual="${similarIndex}"`,
      }),
    );
  }
  if (manageItems.length) groups.push(manageItems.join(""));

  if (!missing && track.relative_path) {
    groups.push(
      trackMenuItemMarkup({
        label: t("menu.deleteFromDisk"),
        icon: MENU_ICONS.delete,
        danger: true,
        attrs: `data-delete-disk="${esc(track.id)}"`,
      }),
    );
  }

  const backdrop = document.createElement("div");
  backdrop.className = "track-menu-backdrop";
  backdrop.setAttribute("aria-hidden", "true");

  const menu = document.createElement("div");
  menu.className = "menu track-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", t("track.menuAria", { title }));
  menu.dataset.track = String(track?.id ?? "");
  menu.innerHTML = [
    trackMenuHeaderMarkup(target, title, artist),
    ...groups,
  ].join(`<div class="menu-sep" role="separator"></div>`);

  document.body.append(backdrop, menu);
  trackMenu = menu;
  trackMenuBackdrop = backdrop;
  trackMenuTrigger = trigger;
  trackMenuContext = {track, artist};

  bindTrackMenuKeyboard(menu);
  positionTrackMenu(menu, trigger);
  const firstItem = menu.querySelector(".menu-item:not([disabled])");
  if (firstItem) firstItem.focus({ preventScroll: true });
  else {
    menu.tabIndex = -1;
    menu.focus({ preventScroll: true });
  }
}

function refreshTrackSurfaces() {
  if (onlineQuery) {
    for (const source of Object.keys(onlineSources)) renderOnlineGroup(source);
  }
  if (similarOpen) renderSimilarList();
}

async function downloadTrack(track) {
  if (!track?.source_url || savingOnline.has(track.id)) return;
  savingOnline.add(track.id);
  refreshTrackSurfaces();
  try {
    await importSource(track.source_url);
    showToast(t("online.queued"));
    await loadJobs();
  } catch (error) {
    showToast(String(error?.message || error));
  } finally {
    savingOnline.delete(track.id);
    refreshTrackSurfaces();
  }
}

async function openArtistFromMenu(name) {
  const artist = splitArtistNames(name)[0] || String(name || "").trim();
  if (!artist || typeof music?.openArtistByName !== "function") return;
  try {
    await music.openArtistByName(artist);
  } catch (error) {
    showToast(String(error?.message || error));
  }
}

function startMySoundFromMenu(track) {
  if (!track) return;
  if (typeof soundWave?.fromTrack === "function") {
    soundWave.fromTrack(track);
  } else if (track.id) {
    playFromList(track.id, [track]);
  }
  if (music?.enabled) switchView("home");
}

function removeQueueTrackAt(index) {
  if (!Number.isInteger(index) || index < 0 || index >= state.queue.length) return;
  const removingCurrent = index === state.queueIndex;
  clearCrossfade();
  if (removingCurrent && soundWave.active) soundWave.stop();
  state.queue.splice(index, 1);
  if (state.shuffle && Array.isArray(state.shuffleOrder)) {
    state.shuffleOrder = QueueOrder.removeIndex(state.shuffleOrder, index);
  }
  if (index < state.queueIndex) {
    state.queueIndex -= 1;
  } else if (removingCurrent) {
    if (!state.queue.length) {
      resetNowPlaying();
      return;
    }
    state.queueIndex = Math.min(index, state.queue.length - 1);
    startTrack(state.queue[state.queueIndex]);
    renderQueue({ force: true });
    return;
  }
  if (state.queueIndex >= state.queue.length) state.queueIndex = state.queue.length - 1;
  renderQueue({ force: true });
}

function handleTrackMenuAction(item) {
  const context = trackMenuContext;
  if (!context) return;
  const { track } = context;
  closeTrackMenu({ restoreFocus: true });

  if (item.dataset.addTo) {
    if (track?.relative_path) addTrackToPlaylist(item.dataset.addTo, track);
    return;
  }
  if (item.hasAttribute("data-new-playlist")) {
    raiseActionSafely(() => promptNewPlaylist(track));
    return;
  }
  if (item.hasAttribute("data-wave")) {
    startMySoundFromMenu(track);
    return;
  }
  if (item.hasAttribute("data-artist")) {
    openArtistFromMenu(context.artist || track?.artist || "");
    return;
  }
  if (item.hasAttribute("data-download")) {
    raiseActionSafely(() => downloadTrack(track));
    return;
  }
  if (item.matches("[data-like], [data-dislike]")) {
    const value = item.hasAttribute("data-like") ? 1 : -1;
    soundWave.rate(trackRating(track) === value ? 0 : value, track);
    return;
  }
  if (item.dataset.radio) {
    raiseActionSafely(() => music.radio(item.dataset.radio));
    return;
  }
  if (item.hasAttribute("data-enqueue")) {
    raiseActionSafely(() => music.enqueue(track));
    return;
  }
  if (item.hasAttribute("data-similar")) {
    if (track?.relative_path) openSimilar(track);
    return;
  }
  if (item.hasAttribute("data-similar-manual")) {
    manualSimilar(Number(item.dataset.similarManual));
    return;
  }
  if (item.hasAttribute("data-remove-playlist")) {
    if (track?.id != null) removeFromPlaylist(track.id);
    return;
  }
  if (item.hasAttribute("data-queue-remove")) {
    const index = Number(item.dataset.queueRemove);
    if (state.queue[index] === track) removeQueueTrackAt(index);
    return;
  }
  if (item.hasAttribute("data-delete-disk")) {
    raiseActionSafely(() => deleteTrack(track));
  }
}

function raiseActionSafely(action) {
  try {
    const result = action();
    if (result && typeof result.then === "function") {
      result.catch((error) => showToast(String(error?.message || error)));
    }
  } catch (error) {
    showToast(String(error?.message || error));
  }
}

/* ---------- настройки ---------- */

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
  $("#home").hidden = state.view !== "home" || Boolean(onlineQuery) || similarOpen;
  $("#view-online").hidden = !onlineQuery || similarOpen;
  $("#view-similar").hidden = !similarOpen;
  $("#view-tracks").hidden = Boolean(onlineQuery) || similarOpen ||
    !["library", "playlist", "likes"].includes(state.view);
}

let libraryScrollTop = 0;

function switchView(view, { detail = false } = {}) {
  const returning = state.view === "likes" && view === "library";
  if (view === "likes" && state.view === "library") libraryScrollTop = $(".main").scrollTop;
  closeSimilar({ restore: false });
  clearSearchRequest();
  $("#search").value = "";
  state.view = view;
  if (view === "home" && !detail) music.home();
  else {
    $("#home-actions").replaceChildren();
    $("#home").replaceChildren();
  }
  syncSearchView();

  const showLibrarySections = view === "library" && music.enabled;
  $("#library-sections").hidden = !showLibrarySections;
  $("#library-downloaded-title").hidden = !showLibrarySections;
  $("#likes-back").hidden = view !== "likes";

  document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === (view === "likes" ? "library" : view));
  });

  $("#view-downloads").hidden = view !== "downloads";
  $("#view-playlists").hidden = view !== "playlists";
  $("#view-settings").hidden = view !== "settings";
  $("#topbar").hidden =
    view === "downloads" || view === "settings" || view === "playlists";

  const inPlaylist = view === "playlist";
  updateTracksTitle();
  $("#playlist-rename").hidden = !inPlaylist;
  $("#playlist-remove").hidden = !inPlaylist;

  if (inPlaylist) updatePlaylistSubtitle();
  else updateStats();

  $(".main").scrollTop = 0;
  closeTrackMenu();
  renderPlaylists();

  if (view === "library") {
    if (!state.libraryLoaded) loadLibrary();
    else if (state.libraryDirty) loadLibrary(true);
    if (music.enabled && !returning) music.library();
  }

  if (view === "settings") { loadSettings(); music.settings(); }
  if (view === "downloads" && !state.jobsLoaded) loadJobs();
  if (view === "playlists" && !state.playlistsLoaded) loadPlaylists();

  listMetricsDirty = true;
  renderTracks();

  if (returning) {
    $(".main").scrollTop = libraryScrollTop;
    updateVisibleRows();
    $(".library-likes-link")?.focus({preventScroll: true});
  } else if (view === "likes") {
    $("#likes-back").focus({preventScroll: true});
  }

  if (isMobileLayout() && !historyLock) {
    const current = history.state || {};
    if (current.view !== view || current.fullscreen) {
      history.pushState({ view, fullscreen: false }, "");
    }
  }
}

let updateChecking = false;
let updateInstalling = false;
let updateTimer = null;
let updateCheckedOnce = false;
let idleTrimTimer = null;
let idleTrimmed = false;
let homeCleared = false;
let lastUiHidden = null;

function uiIsHidden() {
  return Boolean(state.windowHidden || document.hidden);
}

function cancelIdleTrim() {
  if (idleTrimTimer) {
    clearTimeout(idleTrimTimer);
    idleTrimTimer = null;
  }
}

function scheduleIdleTrim() {
  cancelIdleTrim();
  if (!uiIsHidden() || state.playing) return;
  idleTrimTimer = setTimeout(() => {
    idleTrimTimer = null;
    if (!uiIsHidden() || state.playing) return;
    trimIdleResources();
  }, 60000);
}

function trimIdleResources() {
  idleTrimmed = true;
  abortLyricsRequest();
  LYRICS_CACHE.clear();
  PALETTES.clear();
  artistInfoCache.clear();
  const container = $("#track-list");
  if (container) {
    container.replaceChildren();
    container.dataset.mode = "empty";
  }
  releaseTrackRowPoolImages();
  trackRowPool.length = 0;
  virtualRange = { start: -1, end: -1 };
  renderedStart = -1;
  renderedEnd = -1;
  for (const slot of queuePool) releaseTrackRowImage(slot.row);
  if (queueWindow) queueWindow.replaceChildren();
  queueWindow = null;
  queuePool.length = 0;
  queueFlatRows = [];
  const lyricsContent = $("#fs-lyrics-content");
  if (lyricsContent) lyricsContent.replaceChildren();
  lyricsLineNodes = [];
  lyricsLineTimes = [];
  $("#home")?.replaceChildren();
  $("#home-actions")?.replaceChildren();
  $("#playlists")?.replaceChildren();
  homeCleared = true;
  releaseArtworkImage($("#fs-cover"));
  releaseArtworkImage($("#now-cover"));
  if (paletteCanvas) {
    paletteCanvas.width = 0;
    paletteCanvas.height = 0;
    paletteCanvas = null;
    paletteContext = null;
  }
  fetch("/api/maintenance/trim", {
    method: "POST",
    headers: { "X-SoundTube": "desktop" },
  }).catch(() => {});
}

function restoreFromHidden() {
  if (state.playing) resumeAudioGraph();
  if (idleTrimmed) {
    idleTrimmed = false;
    renderTracks();
    renderLyrics();
    if (homeCleared) {
      homeCleared = false;
      if (state.view === "home") music.home();
    }
    if (state.playlistsLoaded) renderPlaylists();
    if (state.view === "library" && state.libraryDirty) loadLibrary();
  }
  renderQueue({ force: true });
  const track = currentTrack();
  if (track) updateNowPlaying(track);
  markCurrentRow();
  syncAudioDuration();
  updateTimeline();
  if (state.fullscreen && state.playing && !uiIsHidden()) {
    startVisuals();
    refreshVisualPalette(track);
  }
  if (state.fullscreen && state.lyricsOpen) syncLyricsProgress(true);
}

function syncVisibilityState() {
  const hidden = uiIsHidden();
  const previous = lastUiHidden;
  lastUiHidden = hidden;
  document.documentElement.classList.toggle("window-hidden", hidden);
  if (hidden) {
    stopVisuals();
    if (updateTimer) {
      clearTimeout(updateTimer);
      updateTimer = null;
    }
    if (!idleTrimTimer) scheduleIdleTrim();
    return;
  }
  if (previous === true) {
    cancelIdleTrim();
    restoreFromHidden();
    if (!updateTimer) scheduleUpdateCheck(updateCheckedOnce ? UPDATE_CHECK_MS : 4000);
  }
}

function scheduleUpdateCheck(delay = UPDATE_CHECK_MS) {
  if (updateTimer) {
    clearTimeout(updateTimer);
    updateTimer = null;
  }
  if (uiIsHidden()) return;
  updateTimer = setTimeout(async () => {
    updateTimer = null;
    if (uiIsHidden()) return;
    await checkForUpdates();
    updateCheckedOnce = true;
    if (!uiIsHidden()) scheduleUpdateCheck(UPDATE_CHECK_MS);
  }, delay);
}

function setupVisibilityEvents() {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.playing) resumeAudioGraph();
    syncVisibilityState();
  });
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen === "function") {
    Promise.resolve(listen("soundtube-visibility", (event) => {
      state.windowHidden = Boolean(event?.payload?.hidden);
      if (!state.windowHidden && state.playing) resumeAudioGraph();
      syncVisibilityState();
    })).catch(() => {});
  }
  syncVisibilityState();
}

async function checkForUpdates() {
  if (updateChecking || updateInstalling || uiIsHidden()) return;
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
    play: () => {
      resumeAudioGraph();
      return audio.play();
    },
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
  if (audio.paused) {
    resumeAudioGraph();
    audio.play();
  } else audio.pause();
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
  document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });

  document.addEventListener("keydown", (event) => {
    if (event.code !== "Escape" || event.isComposing || composingSearch) return;
    if (nameDialogResolve) {
      closeNameDialog(null);
      return;
    }
    if (trackMenu) {
      event.preventDefault();
      closeTrackMenu({ restoreFocus: true });
      return;
    }
    if (state.queueOpen) {
      event.preventDefault();
      setQueueOpen(false);
      return;
    }
    if (state.fullscreen) {
      setFullscreen(false);
    } else if (similarOpen) {
      closeSimilar();
    } else if (onlineQuery) {
      event.preventDefault();
      $("#search").value = "";
      updateSearch();
      $("#search").focus();
    } else if (state.view === "likes") {
      $("#likes-back").click();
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
  $("#online-results").addEventListener("keydown", (event) => {
    if (!isActivationKey(event) || event.target.closest("button")) return;
    const row = event.target.closest("[data-play]");
    if (!row) return;
    const source = row.closest("[data-search-group]")?.dataset.searchGroup;
    if (!source) return;
    event.preventDefault();
    event.stopPropagation();
    playFromList(row.dataset.play, searchTracks[source] || []);
  });
  $("#similar-list").addEventListener("click", similarAction);
  $("#similar-list").addEventListener("keydown", (event) => {
    if (!isActivationKey(event) || event.target.closest("button")) return;
    const row = event.target.closest("[data-similar-play]");
    if (!row || row.dataset.disabled === "true" || row.getAttribute("aria-disabled") === "true") return;
    event.preventDefault();
    event.stopPropagation();
    playSimilar(Number(row.dataset.similarPlay));
  });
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
  $("#likes-back").addEventListener("click", () => {
    if (isMobileLayout() && history.state?.view === "likes") history.back();
    else switchView("library");
  });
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

  document.addEventListener("change", (event) => {
    const input = event.target.closest('input[name="ui-font"]');
    if (input) setFont(input.value);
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
    if (event.target.closest(".row-action, button")) return;
    const row = event.target.closest(".track-row");
    if (!row || row.getAttribute("aria-disabled") === "true") return;
    playFromList(row.dataset.id);
  });

  $("#track-list").addEventListener("keydown", (event) => {
    if (!isActivationKey(event)) return;
    if (event.target.closest(".row-action") || event.target.closest("button")) return;
    const row = event.target.closest(".track-row");
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    playFromList(row.dataset.id);
  });

  document.addEventListener("click", (event) => {
    const more = event.target.closest("[data-more]");
    if (more) {
      event.preventDefault();
      event.stopPropagation();
      openTrackMenu(more);
      return;
    }
    if (event.target.closest(".track-menu-backdrop")) {
      closeTrackMenu({ restoreFocus: true });
      return;
    }

    const menu = event.target.closest(".menu.track-menu");
    if (!menu) {
      closeTrackMenu();
      return;
    }

    const item = event.target.closest(".menu-item");
    if (!item || item.disabled) return;
    handleTrackMenuAction(item);
  });

  window.addEventListener("resize", () => {
    if (trackMenu && trackMenuTrigger?.isConnected) {
      positionTrackMenu(trackMenu, trackMenuTrigger);
    }
  });

  const mainScroll = $(".main");
  const topbarNode = $("#topbar");
  mainScroll.addEventListener("scroll", () => {
    const stuck = mainScroll.scrollTop > 4;
    if (topbarNode.classList.contains("is-stuck") !== stuck) {
      topbarNode.classList.toggle("is-stuck", stuck);
    }
    if (pendingScrollUpdate) return;
    pendingScrollUpdate = true;
    requestAnimationFrame(() => {
      pendingScrollUpdate = false;
      updateVisibleRows();
    });
  }, { passive: true });

  let mainResizeRaf = 0;
  const mainResizeObserver = new ResizeObserver(() => {
    if (mainResizeRaf) return;
    mainResizeRaf = requestAnimationFrame(() => {
      mainResizeRaf = 0;
      listMetricsDirty = true;
      updateVisibleRows(true);
      renderQueueWindow(true);
    });
  });
  mainResizeObserver.observe(mainScroll);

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
  $("#like").addEventListener("click", () => rateCurrentTrack(1));
  $("#dislike").addEventListener("click", () => rateCurrentTrack(-1));
  $("#fs-like").addEventListener("click", () => rateCurrentTrack(1));
  $("#fs-dislike").addEventListener("click", () => rateCurrentTrack(-1));
  $("#lyrics-toggle").addEventListener("click", toggleLyricsFromBar);

  $("#queue-toggle").addEventListener("click", () => setQueueOpen(!state.queueOpen));
  $("#fs-queue").addEventListener("click", () => setQueueOpen(!state.queueOpen));
  $("#queue-close").addEventListener("click", () => setQueueOpen(false));
  $("#queue-list").addEventListener("scroll", () => {
    if (!state.queueOpen || queueWindowRaf) return;
    queueWindowRaf = requestAnimationFrame(() => {
      queueWindowRaf = 0;
      renderQueueWindow();
    });
  }, { passive: true });
  $("#queue-list").addEventListener("click", (event) => {
    if (event.target.closest(".row-action, button")) return;
    const row = event.target.closest(".queue-row");
    if (!row) return;
    const index = Number(row.dataset.queueIndex);
    if (!Number.isInteger(index)) return;
    playQueueTrack(index);
  });
  $("#queue-list").addEventListener("keydown", (event) => {
    if (!isActivationKey(event)) return;
    if (event.target.closest(".row-action, button")) return;
    const row = event.target.closest(".queue-row");
    if (!row) return;
    const index = Number(row.dataset.queueIndex);
    if (!Number.isInteger(index)) return;
    event.preventDefault();
    event.stopPropagation();
    playQueueTrack(index);
  });
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!state.queueOpen) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("#queue-panel, #queue-toggle, #fs-queue, .track-menu, .track-menu-backdrop")) return;
      setQueueOpen(false, { restoreFocus: false });
    },
    true,
  );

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

  $(".now").addEventListener("click", () => setFullscreen(true));
  $("#titlebar-collapse").addEventListener("click", () => setFullscreen(false));
  $("#titlebar-now").addEventListener("click", () => {
    if (!currentTrack() || state.fullscreen) return;
    setFullscreen(true);
  });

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
      soundWave.save();
      clearCrossfade();
      setPlaying(false);
    });
    onCurrent("ended", finishTrack);
    onCurrent("seeking", clearCrossfade);
    onCurrent("waiting", interruptCrossfade);
    onCurrent("timeupdate", () => {
      if (music.enabled) {
        music.tick();
        soundWave.tick();
      }
      if (!state.seeking) updateTimeline();
      updateCrossfade();
      const duration = playbackDuration();
      if (state.repeat !== "one" && duration && duration - playbackTime() <= 20) {
        const index = nextQueueIndex(true);
        const next = index === state.queueIndex ? null : state.queue[index];
        if (next?.source_id && next.id !== preparedNextId) {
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
        if (track?.source === "youtube" && !track.relative_path && audio.error?.code === 2 && streamRetries < 2) {
          const failed = audio.src;
          const offset = playbackTime();
          setTimeout(() => {
            if (audio.src !== failed || !audio.error || currentTrack() !== track) return;
            playbackOffset = offset;
            resumeAudioGraph();
            audio.src = streamUrl(track) + "?start=" + offset.toFixed(3);
            audio.play().catch(() => {});
          }, 500 * ++streamRetries);
          return;
        }
        if (track && soundWave.failed(track)) return;
        if (music.enabled && track?.source === "youtube" && track.source_id && !track.relative_path) {
          music.playbackError(track);
          return;
        }
        showToast(track?.source_id && !track.relative_path
          ? t("online.playError", { source: onlineSources[track.source], title: track.title })
          : t("error.playFile"));
      } else if (element === spareAudio) {
        interruptCrossfade();
      }
    });
  }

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
    if (nameDialogResolve || event.defaultPrevented || event.target.closest("button, dialog")) return;
    const tag = event.target.tagName;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
    if (event.target instanceof Element &&
        event.target.closest("#queue-panel, #queue-toggle, #fs-queue")) return;

    if (event.code === "Space") {
      if (event.target instanceof Element && event.target.closest("button, [role='button']")) return;
      event.preventDefault();
      if (!audio.src) playAll();
      else if (audio.paused) {
        resumeAudioGraph();
        audio.play();
      } else audio.pause();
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

function init() {
  LIST_PADDING_TOP = parseFloat(getComputedStyle($("#track-list")).paddingTop) || 6;
  const stored = localStorage.getItem("melodown.volume");
  const volume = stored === null ? 0.8 : Number(stored);
  setVolume(Number.isFinite(volume) ? volume : 0.8);
  for (const button of document.querySelectorAll("#shuffle, #fs-shuffle")) {
    button.classList.toggle("active", state.shuffle);
    button.setAttribute("aria-pressed", state.shuffle ? "true" : "false");
  }
  updateRepeatUI();
  syncQueueToggles();
  renderQueue({ force: true });

  music.init();
  bindEvents();
  setupWindowControls();
  setupVisibilityEvents();
  setupLanPanel();
  applyLanguage();
  setupMediaSession();

  initMobileHistory();
  if (music.enabled) switchView("home");
  else loadLibrary();
  // Secondary screens and update checks must not delay the first paint or the
  // active screen's data. They are fetched during idle time instead.
  const scheduleIdle = (callback, delay) => {
    setTimeout(() => {
      if (!uiIsHidden()) callback();
    }, delay);
  };
  scheduleIdle(loadPlaylists, 120);
  scheduleIdle(loadJobs, 700);
  scheduleUpdateCheck(4000);
}

init();
