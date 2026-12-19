//! Один экземпляр приложения на пользователя.
//!
//! Без этой проверки каждый двойной клик по ярлыку запускал новый процесс:
//! он открывал второе окно, а если на порту 8765 оказывался чужой/устаревший
//! сервер — поднимал ещё один sidecar на следующем свободном порту. Так на
//! машине копились параллельные копии приложения и серверы, которые никто
//! уже не останавливает.
//!
//! Официальный `tauri-plugin-single-instance` для этого не нужен: блокировка
//! делается системными примитивами, без новых зависимостей.
//!
//! * Windows — именованный мьютекс ядра. Его освобождает сама ОС при
//!   завершении процесса (в том числе аварийном), поэтому «вечных» блокировок
//!   после падения не остаётся. Второй экземпляр заодно поднимает окно первого:
//!   он не показывает его напрямую, а сигналит именованным событием, чтобы
//!   первый сделал это штатными средствами Tauri (иначе окно остаётся
//!   «скрытым» для tao и кнопки свернуть/развернуть работают неправильно).
//! * Linux/macOS — `flock` на файле в каталоге временных файлов; ядро снимает
//!   блокировку при закрытии fd, то есть при выходе процесса. Поднять окно
//!   другого процесса без X11/DBus нельзя, поэтому второй экземпляр просто
//!   завершается (на Linux закрытие окна и так завершает приложение).

/// Имя мьютекса. Приставка `Local\` — пространство имён сеанса пользователя,
/// поэтому у разных пользователей одной машины блокировки независимы.
/// Совпадает с `identifier` из `tauri.conf.json`.
#[cfg(windows)]
const MUTEX_NAME: &str = "Local\\app.melodown.desktop.single-instance";

/// Событие «покажи окно», которое второй экземпляр посылает первому. Имя тоже
/// живёт в сеансе пользователя, чтобы разные пользователи не мешали друг другу.
#[cfg(windows)]
const SHOW_EVENT_NAME: &str = "Local\\app.melodown.desktop.show-window";

#[cfg(windows)]
mod platform {
    use std::ffi::c_void;
    use std::ptr;

    type Handle = *mut c_void;

    const ERROR_ALREADY_EXISTS: u32 = 183;
    const EVENT_MODIFY_STATE: u32 = 0x0002;
    const INFINITE: u32 = 0xFFFF_FFFF;
    const SW_SHOW: i32 = 5;
    const SW_RESTORE: i32 = 9;
    const WAIT_OBJECT_0: u32 = 0;

    // kernel32 линкуется и без #[link], но явная зависимость честнее: символы
    // ниже резолвятся именно из неё.
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(attributes: *mut c_void, initial_owner: i32, name: *const u16) -> Handle;
        fn CreateEventW(
            attributes: *mut c_void,
            manual_reset: i32,
            initial_state: i32,
            name: *const u16,
        ) -> Handle;
        fn OpenEventW(desired_access: u32, inherit_handle: i32, name: *const u16) -> Handle;
        fn SetEvent(event: Handle) -> i32;
        fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
        fn GetLastError() -> u32;
        fn SetLastError(code: u32);
        fn CloseHandle(handle: Handle) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class_name: *const u16, window_name: *const u16) -> Handle;
        fn IsIconic(window: Handle) -> i32;
        fn ShowWindow(window: Handle, command: i32) -> i32;
        fn SetForegroundWindow(window: Handle) -> i32;
        fn GetWindowThreadProcessId(window: Handle, process_id: *mut u32) -> u32;
        fn AllowSetForegroundWindow(process_id: u32) -> i32;
    }

    /// Null-terminated UTF-16 для Win32-функций.
    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Test/dev instances can opt out of the shared lock with `SOUNDTUBE_MULTI=1`,
    /// so a second isolated profile can run next to the normal app.
    fn multi_instance() -> bool {
        std::env::var_os("SOUNDTUBE_MULTI").is_some()
    }

    fn mutex_name() -> &'static str {
        if multi_instance() {
            "Local\\app.melodown.desktop.single-instance-test"
        } else {
            super::MUTEX_NAME
        }
    }

    fn show_event_name() -> &'static str {
        if multi_instance() {
            "Local\\app.melodown.desktop.show-window-test"
        } else {
            super::SHOW_EVENT_NAME
        }
    }

    /// `true` — блокировка получена, запускаться можно. `false` — приложение
    /// уже работает, вызывающий должен показать его окно и выйти.
    pub fn acquire() -> bool {
        let name = wide(mutex_name());

        // SAFETY: указатель на валидную null-terminated строку UTF-16;
        // атрибуты и владелец по умолчанию.
        let handle = unsafe {
            SetLastError(0);
            CreateMutexW(ptr::null_mut(), 0, name.as_ptr())
        };
        if handle.is_null() {
            // Мьютекс не создался (исчерпаны хэндлы и т.п.): не мешаем запуску,
            // лучше два окна, чем приложение, которое не стартует вовсе.
            return true;
        }

        // SAFETY: GetLastError безопасен и относится к предыдущему вызову.
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            // SAFETY: хэндл получен выше и ещё нами не закрыт.
            unsafe { CloseHandle(handle) };
            return false;
        }

        // Хэндл намеренно не закрываем: пока он открыт, мьютекс существует, а
        // ОС закроет его вместе с процессом.
        true
    }

    /// Поднимает окно уже работающего экземпляра.
    ///
    /// Показывать окно напрямую через `ShowWindow` нельзя: tao не узнает, что
    /// окно снова видимо, и следующие команды свернуть/развернуть снова его
    /// прячут. Поэтому второй экземпляр лишь сигналит первому событием, а окно
    /// показывает уже он штатными средствами Tauri.
    pub fn focus_existing(window_title: &str) {
        let title = wide(window_title);

        // SAFETY: оба указателя — валидные null-terminated UTF-16; null вместо
        // имени класса означает «любой класс».
        let window = unsafe { FindWindowW(ptr::null(), title.as_ptr()) };
        if window.is_null() {
            // Окна ещё нет: первый экземпляр только стартует и покажет его сам.
            return;
        }

        // Процесс только что запущен пользователем, поэтому Windows разрешает
        // передать право вывода на передний план уже работающему экземпляру.
        let mut process_id = 0u32;
        // SAFETY: window — валидный HWND, process_id — валидный указатель.
        unsafe { GetWindowThreadProcessId(window, &mut process_id) };
        if process_id != 0 {
            // SAFETY: функция безопасна; ошибка означает лишь отказ в фокусе.
            unsafe { AllowSetForegroundWindow(process_id) };
        }

        if signal_show() {
            return;
        }

        // Первый экземпляр старой сборки не слушает событие: хотя бы показываем
        // окно, как раньше.
        // SAFETY: window — валидный HWND, найденный выше.
        unsafe {
            if IsIconic(window) != 0 {
                ShowWindow(window, SW_RESTORE);
            } else {
                ShowWindow(window, SW_SHOW);
            }
            SetForegroundWindow(window);
        }
    }

    /// Сообщает первому экземпляру, что пора показать окно.
    fn signal_show() -> bool {
        let name = wide(show_event_name());
        // SAFETY: имя — валидная null-terminated UTF-16.
        let event = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
        if event.is_null() {
            return false;
        }
        // SAFETY: event получен выше и ещё не закрыт.
        let signalled = unsafe { SetEvent(event) } != 0;
        // SAFETY: event закрывается ровно один раз.
        unsafe { CloseHandle(event) };
        signalled
    }

    /// Слушает событие «показать окно» от последующих запусков приложения.
    pub fn listen<F>(callback: F)
    where
        F: Fn() + Send + 'static,
    {
        let name = wide(show_event_name());
        // SAFETY: имя — валидная null-terminated UTF-16; атрибуты по умолчанию,
        // событие автосброса создаётся в несигнальном состоянии.
        let event = unsafe { CreateEventW(ptr::null_mut(), 0, 0, name.as_ptr()) };
        if event.is_null() {
            return;
        }

        // Сырой указатель не Send, поэтому передаём его в поток числом. Хэндл
        // живёт до завершения процесса.
        let event = event as usize;
        std::thread::spawn(move || loop {
            // SAFETY: хэндл создан выше и не закрывается, пока жив поток.
            let result = unsafe { WaitForSingleObject(event as Handle, INFINITE) };
            if result != WAIT_OBJECT_0 {
                return;
            }
            callback();
        });
    }
}

#[cfg(unix)]
mod platform {
    use std::fs::{File, OpenOptions};
    use std::os::unix::io::AsRawFd;
    use std::path::PathBuf;
    use std::sync::Mutex;

    static INSTANCE_LOCK: Mutex<Option<File>> = Mutex::new(None);

    fn lock_path() -> PathBuf {
        // uid в имени файла: у каждого пользователя своя блокировка, даже если
        // каталог временных файлов общий.
        // SAFETY: getuid не падает и не принимает аргументов.
        let uid = unsafe { libc::getuid() };
        std::env::temp_dir().join(format!("melodown-{uid}.lock"))
    }

    pub fn acquire() -> bool {
        let Ok(file) = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(lock_path())
        else {
            // Не открылся файл блокировки — не мешаем запуску.
            return true;
        };

        // SAFETY: flock работает с валидным fd; LOCK_NB не блокирует поток.
        let locked =
            unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0;
        if locked {
            *INSTANCE_LOCK.lock().unwrap() = Some(file);
        }
        locked
    }

    pub fn release() {
        drop(INSTANCE_LOCK.lock().unwrap().take());
    }

    pub fn focus_existing(_window_title: &str) {
        // Без X11/DBus поднять окно чужого процесса нельзя; первый экземпляр
        // уже работает, а на Linux закрытие окна завершает приложение.
    }
}

#[cfg(not(any(windows, unix)))]
mod platform {
    pub fn acquire() -> bool {
        true
    }

    pub fn focus_existing(_window_title: &str) {}
}

/// Проверяет, единственный ли это экземпляр приложения. Блокировка держится до
/// конца процесса и отпускается ОС при любом варианте выхода.
pub fn acquire() -> bool {
    platform::acquire()
}

#[cfg(unix)]
pub fn release() {
    platform::release();
}

/// Показывает окно уже запущенного экземпляра (Windows; на остальных
/// платформах — no-op).
pub fn focus_existing(window_title: &str) {
    platform::focus_existing(window_title);
}

/// Вызывает `callback` в первом экземпляре, когда пользователь запускает
/// приложение ещё раз (Windows; на остальных платформах не используется).
#[cfg(windows)]
pub fn on_activate<F: Fn() + Send + 'static>(callback: F) {
    platform::listen(callback);
}
