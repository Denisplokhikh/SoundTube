// The APK transfers a port to this document after loading the bundled page.
const android = location.origin === "https://appassets.androidplatform.net" ? (() => {
  document.documentElement.classList.add("android-app");
  const fontCard = document.getElementById("font-card");
  if (fontCard) {
    for (const font of fontCard.querySelectorAll('input[name="ui-font"]')) {
      if (font.value === document.documentElement.dataset.font) font.checked = true;
      font.addEventListener("change", () => {
        document.documentElement.dataset.font = font.value;
        localStorage.setItem("melodown.font", font.value);
      });
    }
    fontCard.hidden = false;
  }
  const pending = new Map();
  const events = new EventTarget();
  let nextId = 0;
  const ready = new Promise((resolve) => {
    function connect(event) {
      if (event.source !== null && event.source !== window) return;
      if (event.data !== "soundtube:connect" || event.ports.length !== 1) return;
      window.removeEventListener("message", connect);
      const port = event.ports[0];
      port.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.event) {
          events.dispatchEvent(new CustomEvent(message.event, { detail: message.data }));
          return;
        }
        const reply = pending.get(message.id);
        if (!reply) return;
        pending.delete(message.id);
        if (message.error) reply.reject(new Error(message.error));
        else reply.resolve(message.result);
      };
      port.start();
      resolve(port);
    }
    window.addEventListener("message", connect);
  });

  async function request(path, { method = "GET", body, signal } = {}) {
    const port = await ready;
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const release = () => signal?.removeEventListener("abort", abort);
      const abort = () => {
        pending.delete(id);
        release();
        reject(new DOMException("Aborted", "AbortError"));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(id, {
        resolve: (value) => { release(); resolve(value); },
        reject: (error) => { release(); reject(error); },
      });
      port.postMessage(JSON.stringify({ id, path, method, body: body ? JSON.parse(body) : undefined }));
    });
  }

  function command(name, body = {}) {
    return request(`/api/player/${name}`, { method: "POST", body: JSON.stringify(body) });
  }

  const audio = Object.assign(new EventTarget(), {
    src: "", paused: true, duration: 0, currentTime: 0, volume: 0.8, muted: false,
    play: () => command("play"),
    pause: () => command("pause"),
    load() {},
    getAttribute: (name) => name === "src" ? audio.src : null,
    removeAttribute: (name) => {
      if (name === "src") {
        audio.src = "";
        command("stop");
      }
    },
  });

  const account = document.createElement("div");
  account.className = "settings-card";
  account.id = "android-youtube-account";
  const heading = document.createElement("h2");
  heading.textContent = "YouTube Music";
  const status = document.createElement("p");
  status.className = "settings-hint";
  status.setAttribute("role", "status");
  const action = document.createElement("button");
  action.className = "ghost apk-update-button";
  action.type = "button";
  const profile = document.createElement("div");
  profile.className = "yt-profile";
  const photo = document.createElement("img");
  photo.alt = "";
  photo.onerror = () => { photo.hidden = true; };
  const identity = document.createElement("strong");
  profile.append(photo, identity);
  const sync = action.cloneNode();
  const buttons = document.createElement("div");
  buttons.className = "yt-buttons";
  buttons.append(sync, action);
  account.append(heading, profile, status, buttons);
  account.hidden = true;
  document.querySelector("#android-update-card")?.before(account);
  const dialog = document.createElement("dialog");
  dialog.id = "youtube-logout";
  dialog.setAttribute("aria-labelledby", "yt-question");
  dialog.innerHTML = `<h2 id="yt-question" class="dialog-title"></h2><p class="dialog-text"></p>
    <div class="dialog-actions"><button type="button" class="ghost" autofocus></button>
    <button type="button" class="ghost danger"></button></div>`;
  document.body.append(dialog);
  const cancel = dialog.querySelector("button");
  const confirm = dialog.querySelector(".danger");
  cancel.onclick = () => dialog.close();
  confirm.onclick = () => { dialog.close(); submit("logout"); };

  const welcome = document.createElement("section");
  welcome.id = "yt-welcome";
  welcome.hidden = true;
  welcome.innerHTML = `<h2></h2><p role="status"></p><button class="primary" type="button"></button>
    <div class="yt-buttons"><button class="ghost" type="button"></button><button class="ghost" type="button"></button></div>`;
  document.querySelector(".sound-hero").append(welcome);
  const openLibrary = document.createElement("button");
  openLibrary.id = "yt-open-library";
  openLibrary.type = "button";
  openLibrary.className = "ghost";
  openLibrary.hidden = true;
  document.getElementById("sound-modes").after(openLibrary);
  openLibrary.onclick = () => switchView("library");
  const [connect, search, skip] = welcome.querySelectorAll("button");
  const collections = document.createElement("section");
  collections.id = "collections";
  collections.hidden = true;
  document.getElementById("library-artists").after(collections);
  collections.onclick = event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.playlist) openPlaylist(button.dataset.playlist);
    else if (button.dataset.collection) switchView(button.dataset.collection);
    else if (button.hasAttribute("data-create")) promptNewPlaylist();
  };
  const offlineTitle = () => text("Скачанные треки", "Downloaded songs");
  const playAllButton = document.getElementById("play-all");
  const downloadLiked = document.createElement("button");
  downloadLiked.id = "download-liked";
  downloadLiked.type = "button";
  downloadLiked.hidden = true;
  playAllButton.before(downloadLiked);
  const missingLikes = () => state.playlistTracks.filter(track =>
    !track.relative_path && track.source_url && track.soundKey);
  let queuingLikes = false;
  downloadLiked.onclick = () => {
    if (queuingLikes || !isLikedPlaylist()) return;
    const keys = missingLikes().map(track => track.soundKey);
    if (!keys.length) return;
    const sheet = document.getElementById("sound-dialog");
    sheet.innerHTML = `<h2>${text("Скачать понравившиеся треки?", "Download liked songs?")}</h2>
      <p class="dialog-text">${trackCountLabel(keys.length)} · ${text("Уже в очереди пропустим", "Queued songs will be skipped")}</p>
      <div><button type="button" class="ghost" data-sound-back>${t("dialog.cancel")}</button>
      <button type="button" class="primary">${t("online.download")}</button></div>`;
    sheet.querySelector(".primary").onclick = async () => {
      sheet.close();
      queuingLikes = true;
      downloadLiked.disabled = true;
      try {
        const { queued } = await api("/api/playlists/sys%3Aliked/download", {
          method: "POST", body: JSON.stringify({ keys }),
        });
        showToast(queued ? text(`В очередь добавлено: ${queued}`, `Queued: ${queued}`)
          : text("Треки уже скачаны или в очереди", "Already downloaded or queued"));
        await loadJobs(true);
      } catch (error) { showToast(error.message); }
      finally {
        queuingLikes = false;
        renderCollections();
      }
    };
    sheet.showModal();
  };
  function renderCollections() {
    const inLikes = isLikedPlaylist();
    playAllButton.parentElement.classList.toggle("liked-actions", inLikes);
    playAllButton.setAttribute("aria-label", t("library.playAll"));
    downloadLiked.hidden = !inLikes;
    if (inLikes) {
      const saved = state.playlistTracks.length > 0 && !missingLikes().length;
      downloadLiked.innerHTML = mySound.icon(saved ? "saved" : "download");
      downloadLiked.disabled = queuingLikes || saved || !state.playlistTracks.length;
      downloadLiked.setAttribute("aria-label", saved ? t("track.downloaded")
        : text("Скачать понравившиеся треки", "Download liked songs"));
    }
    const home = state.view === "library";
    collections.hidden = !home;
    document.querySelector("#view-tracks").classList.toggle("collection-home", home);
    if (state.view === "offline") {
      document.getElementById("tracks-title").textContent = offlineTitle();
      document.getElementById("tracks-sub").textContent = `${trackCountLabel(state.tracks.filter(t => t.relative_path).length)} · ${formatSize(state.totalSize)}`;
    }
    if (!home) return;
    const liked = state.playlists.find(p => p.id === "sys:liked");
    const playlists = state.playlists.filter(p => p.id !== "sys:liked");
    const local = state.tracks.filter(track => track.relative_path);
    const scroll = collections.querySelector(".sound-strip")?.scrollLeft || 0;
    const tile = (attr, icon, title, subtitle) => `<button class="collection-row" ${attr} type="button">
      <span class="collection-icon">${mySound.icon(icon, icon === "heart")}</span>
      <span><strong>${esc(title)}</strong><small>${esc(subtitle)}</small></span>${mySound.icon("arrow")}</button>`;
    const card = playlist => {
      const images = playlist.covers || [];
      const covers = images.slice(0, images.length >= 4 ? 4 : 1);
      return `<button type="button" class="collection-card" data-playlist="${esc(playlist.id)}">
        <span class="collection-art ${covers.length === 4 ? "collage" : ""}">${mySound.icon("playlist")}
          ${covers.map(url => `<img loading="lazy" src="${esc(url)}" alt="" onerror="this.style.visibility='hidden'">`).join("")}</span>
        <strong>${esc(playlist.name)}</strong><small>${trackCountLabel(playlist.track_count)}</small></button>`;
    };
    collections.innerHTML = tile('data-playlist="sys:liked"', "heart", mySound.text("liked"), trackCountLabel(liked?.track_count || 0)) +
      `<div class="collection-heading"><h2>${t("playlists.title")}</h2>
        <button type="button" data-create aria-label="${t("playlists.create")}">${mySound.icon("add")}</button></div>
      <div class="sound-strip">${playlists.map(card).join("") ||
        `<button type="button" class="ghost" data-create>${esc(t("playlists.create"))}</button>`}</div>` +
      tile('data-collection="offline"', "download", offlineTitle(), `${trackCountLabel(local.length)} · ${formatSize(state.totalSize)}`);
    collections.querySelector(".sound-strip").scrollLeft = scroll;
  }
  let session = {};
  let dismissed = localStorage.getItem("soundtube.skipWelcome") === "1";
  let hasSongs = false;
  let busy = false;
  const text = (ru, en) => document.documentElement.lang === "ru" ? ru : en;
  function renderWelcome() {
    const visible = !hasSongs && !dismissed;
    welcome.hidden = !visible;
    document.querySelector("#sound-home").classList.toggle("welcoming", visible);
    openLibrary.hidden = !session.connected || !hasSongs || !session.count;
    openLibrary.textContent = session.syncing ? status.textContent + " ›"
      : `${text("Открыть библиотеку", "Open library")} ›`;
    welcome.querySelector("h2").textContent = text("Добро пожаловать в SoundTube", "Welcome to SoundTube");
    welcome.querySelector("p").textContent = !session.connected
      ? text("Подключите YouTube Music, чтобы сразу слушать любимые треки и плейлисты.",
        "Connect YouTube Music to listen to your liked songs and playlists.")
      : session.syncing || session.failed ? status.textContent
      : text("В YouTube Music пока нет треков. Найдите музыку через поиск.", "No songs in YouTube Music yet. Try searching for music.");
    connect.textContent = session.connected ? sync.textContent : text("Подключить YouTube Music", "Connect YouTube Music");
    connect.hidden = !!session.syncing;
    connect.disabled = busy;
    search.textContent = text("Найти музыку", "Find music");
    skip.textContent = text("Пропустить", "Skip");
  }
  connect.onclick = () => submit(session.connected ? "sync" : "login");
  search.onclick = () => document.getElementById("search").focus();
  skip.onclick = () => {
    dismissed = true;
    localStorage.setItem("soundtube.skipWelcome", "1");
    renderWelcome();
  };
  function renderAccount(value) {
    session = value;
    const { connected, name, handle, photo: url, syncing, failed, count } = value;
    profile.hidden = !connected || !(name || handle || url);
    identity.textContent = [name, handle].filter(Boolean).join("\n");
    if (url?.startsWith("https://")) {
      if (photo.src !== url) { photo.hidden = false; photo.src = url; }
    } else { photo.hidden = true; photo.removeAttribute("src"); }
    status.textContent = !connected ? text("Гостевой режим", "Guest mode")
      : syncing ? text(`Загружаем библиотеку · ${count}`, `Syncing library · ${count}`)
      : failed ? text("Не всё удалось загрузить. Повторите синхронизацию.", "Some items could not be loaded. Retry sync.")
      : value.pending ? text(`Ожидают синхронизации: ${value.pending}`, `Pending changes: ${value.pending}`)
      : text(`Треков: ${count} · Обновление каждые 30 мин`, `${count} songs · Sync every 30 min`);
    action.textContent = connected ? text("Выйти", "Sign out") : text("Войти", "Sign in");
    action.disabled = busy;
    sync.hidden = !connected;
    sync.disabled = syncing || busy;
    sync.textContent = failed ? text("Повторить", "Retry") : text("Обновить библиотеку", "Refresh library");
    account.hidden = false;
    renderWelcome();
  }
  async function submit(operation) {
    if (busy) return;
    busy = true;
    renderAccount(session);
    try {
      await request(`/api/android/youtube/${operation}`, { method: "POST" });
    } catch (e) {
      busy = false;
      renderAccount(session);
      status.textContent = e.message;
      showToast(e.message);
    }
  }
  sync.onclick = () => submit("sync");
  action.onclick = () => {
    if (!session.connected) return submit("login");
    dialog.querySelector("h2").textContent = text("Отключить YouTube Music?", "Disconnect YouTube Music?");
    const name = session.handle || session.name || "YouTube Music";
    dialog.querySelector("p").textContent = text(`Плейлисты и онлайн-треки аккаунта ${name} исчезнут из библиотеки. Скачанные треки останутся.`,
      `Playlists and online songs from ${name} will leave your library. Downloads will stay on this device.`);
    cancel.textContent = text("Отмена", "Cancel");
    confirm.textContent = action.textContent;
    dialog.showModal();
  };
  events.addEventListener("youtube-session", ({ detail }) => {
    busy = false;
    renderAccount(detail);
  });
  request("/api/android/youtube").then(renderAccount).catch(() => {});
  new MutationObserver(() => renderAccount(session))
    .observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  function swipeToDismiss(sheet, close) {
    let start = null;
    let distance = 0;
    const finish = event => {
      start = null;
      if (!distance) return;
      const dismiss = event.type === "touchend" && distance >= Math.min(64, sheet.offsetHeight * .25);
      const from = sheet.style.transform;
      sheet.style.transform = "";
      distance = 0;
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        if (dismiss) close();
        return;
      }
      const motion = sheet.animate([{ transform: from }, { transform: `translateY(${dismiss ? 100 : 0}%)` }],
        { duration: 160, easing: "ease-out" });
      if (dismiss) motion.onfinish = close;
    };
    sheet.addEventListener("touchstart", event => {
      if (event.touches.length !== 1) return finish(event);
      // A long menu scrolls normally until it reaches the top. Its sticky header always drags.
      start = sheet.scrollTop <= 0 || event.target.closest(".menu-head") ? event.touches[0] : null;
    }, { passive: true });
    sheet.addEventListener("touchmove", event => {
      if (!start || !event.cancelable) return;
      const touch = event.touches[0];
      const dy = touch.clientY - start.clientY;
      if (!distance && (dy <= 0 || dy < Math.abs(touch.clientX - start.clientX))) {
        start = null;
        return;
      }
      event.preventDefault();
      distance = Math.max(0, dy);
      sheet.style.transform = distance ? `translateY(${distance}px)` : "";
    }, { passive: false });
    sheet.addEventListener("touchend", finish);
    sheet.addEventListener("touchcancel", finish);
  }

  return { request, events, command, audio, renderCollections, swipeToDismiss,
    updateWelcome(value) { hasSongs = value; renderWelcome(); } };
})() : null;
