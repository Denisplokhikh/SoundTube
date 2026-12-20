// Android WebView. Playback and ranking stay in the native service.
window.mySound = (() => {
  const labels = {
    queue: ["Очередь", "Queue"],
    playlists: ["В плейлист", "Save to playlist"],
    remove: ["Убрать из", "Remove from"],
    needsFile: ["Доступно после скачивания", "Available after download"],
    home: ["Главная", "Home"], title: ["Мой звук", "My Sound"], start: ["Слушать", "Listen"], pause: ["Пауза", "Pause"],
    resume: ["Продолжить", "Resume"], seed: ["Запустить Мой звук", "Start My Sound"],
    FAMILIAR: ["Больше знакомого", "More familiar"], BALANCED: ["Баланс", "Balanced"], NEW: ["Больше нового", "More new"],
    recent: ["Недавно слушали", "Recently played"], personal: ["Специально для вас", "Made for you"],
    onRepeat: ["На повторе", "On repeat"], artists: ["Ещё от любимых исполнителей", "More from your artists"],
    soundcloud: ["Для вас в SoundCloud", "SoundCloud picks"],
    discover: ["Музыкальные открытия", "Discover"], liked: ["Понравившиеся", "Liked songs"], again: ["Снова в эфире", "Back on air"],
    like: ["В «Понравившиеся»", "Like"], unlike: ["Убрать из «Понравившихся»", "Unlike"],
    likedHint: ["Откройте меню «⋯» у трека и выберите «В понравившиеся».", "Open the song’s ⋯ menu and choose Like."],
    resetWarning: ["Сбросятся только местные оценки. Лайки в YouTube Music сохранятся.", "Only local ratings will be reset. YouTube Music likes will stay."],
    hide: ["Не рекомендовать", "Don't recommend"], unhide: ["Снова рекомендовать", "Allow again"],
    hidden: ["Исключённые треки", "Hidden songs"], reset: ["Сбросить оценки", "Reset ratings"],
    clear: ["Очистить историю", "Clear history"], confirm: ["Подтвердить действие?", "Confirm this action?"],
    wifi: ["Онлайн-рекомендации только по Wi-Fi", "Online recommendations only on Wi-Fi"],
    page: ["При запуске", "Start on"], back: ["Назад", "Back"],
    intro: ["Найдите любимую песню, чтобы настроить Мой звук", "Find a favourite song to start My Sound"],
    local: ["Сейчас доступны только скачанные треки", "Only downloaded songs are available now"],
    none: ["Нет доступных треков. Проверьте сеть или скачайте музыку.", "No songs available. Check your connection or download music."],
    retry: ["Попробовать снова", "Try again"], more: ["Действия с треком", "Song options"],
    empty: ["Пока здесь пусто", "Nothing here yet"], loading: ["Загрузка…", "Loading…"],
  };
  const text = name => labels[name][state.lang === "ru" ? 0 : 1];
  const paths = {
    home: "M3 10a2 2 0 0 1 .8-1.6l7-5.25a2 2 0 0 1 2.4 0l7 5.25A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2h-4v-6a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v6H5a2 2 0 0 1-2-2z",
    queue: "M4 5h.1M4 12h.1M4 19h.1M9 5h12M9 12h12M9 19h12",
    sound: "M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4",
    library: "M3 4v16M8 4v16M13 5l5-1 3 15-5 1z",
    settings: "M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
    play: "M7 4v16l13-8z", pause: "M8 5v14m8-14v14", arrow: "M9 5l7 7-7 7",
    heart: "M12 21 3.8 13C-2 6 6 0 12 6c6-6 14 0 8.2 7Z",
    hide: "M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20M7 12h10",
    playlist: "M3 5h12M3 10h10M3 15h6M19 18V7l3-1M19 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    add: "M5 12h14M12 5v14",
    artist: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21a8 7 0 0 1 16 0",
    remove: "M3 5h15M3 10h11M3 15h6M14 17h8",
    download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    saved: "M5 12l5 5L20 6",
    trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
    similar: "M5 6h4l6 12h5m-3-3 3 3-3 3M5 18h4l1-2m4-8 1-2h5m-3-3 3 3-3 3",
    export: "M13 4h7v7M20 4 10 14M10 5H4v15h15v-6",
  };
  function icon(name, filled = false) {
    if (name === "moreVertical") return `<svg class="filled" aria-hidden="true" viewBox="0 0 24 24">
      <circle cx="12" cy="5" r="2.4"/><circle cx="12" cy="12" r="2.4"/><circle cx="12" cy="19" r="2.4"/></svg>`;
    if (name === "more") return `<svg class="filled" aria-hidden="true" viewBox="0 0 24 24">
      <circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>`;
    return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="${filled ? "currentColor" : "none"}"
      stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="2"><path d="${paths[name]}"/></svg>`;
  }

  let data, detail, snapshot, timer, colorUrl;
  let discoverPending = false;
  let version = 0, listScroll = 0, unavailable = false, starting = false;
  const active = () => Boolean(snapshot?.radio && !snapshot.ended && (snapshot.playing || !unavailable));
  const rating = id => data?.ratings[id] || 0;
  const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) });
  const handle = fn => async event => {
    try { await fn(event); } catch (e) { showToast(e.message); }
  };

  function action(name, id, label, contents, cls = "") {
    return `<button type="button" class="${cls}" data-sound-action="${name}" data-id="${esc(id)}"
       aria-label="${text(label)}" title="${text(label)}">${contents}</button>`;
  }
  function moreButton(track) {
    return `<button type="button" class="sound-icon" aria-haspopup="dialog" data-more="${esc(track.id)}"
      aria-label="${esc(t("track.actionsAria", { title: track.title }))}">${icon("more")}</button>`;
  }
  function findTrack(id) {
    for (const list of Object.values(data?.sections || {})) {
      const item = list.find(track => track.id === id);
      if (item) return item;
    }
  }
  function feedback(track) {
    const id = track.id;
    const score = rating(track.soundKey || id) || rating(id);
    const like = score === 1 ? "unlike" : "like";
    const hide = score === -1 ? "unhide" : "hide";
    return action(like, id, like, icon("heart") + text(like), "menu-item") +
      action(hide, id, hide, icon("hide") + text(hide), "menu-item");
  }

  function menu(track) {
    const id = esc(track.id);
    const local = Boolean(track.relative_path);
    const choices = state.playlists.filter(p => !p.system && !p.id.startsWith("sys:")).map(p => {
      const saved = p.track_keys?.includes(track.soundKey || track.id);
      const attr = saved ? "data-remove-from" : "data-add-to";
      const label = saved ? `${text("remove")} «${esc(p.name)}»` : esc(p.name);
      return `<button class="menu-item" type="button" ${attr}="${esc(p.id)}">
        ${icon(saved ? "remove" : "add")}${label}<span class="pl-count">${p.track_count}</span></button>`;
    }).join("");
    const download = local ? "track.downloaded" : "online.download";
    const disabled = local ? "" : "disabled";
    return `${action("seed", track.id, "seed", icon("sound") + text("seed"), "menu-item")}
      ${artistProfiles.menu(track)}
      <button type="button" class="menu-item" data-similar="${id}">${icon("similar")}${esc(t("menu.similar"))}</button>
      ${feedback(track)}
      <details class="menu-playlists">
        <summary class="menu-item">${icon("playlist")}${text("playlists")}${icon("arrow")}</summary>
        <button class="menu-item" type="button" data-new-playlist="1">${icon("add")}${esc(t("menu.newPlaylist"))}</button>
        ${choices}
      </details>
      <div class="menu-sep"></div>
      <button class="menu-item" type="button" data-download-track="${id}"
        ${local || !track.source_url || savingOnline.has(track.id) ? "disabled" : ""}>
        ${icon(local ? "saved" : "download")}${esc(t(download))}</button>
      ${local ? "" : `<div class="menu-label">${text("needsFile")}</div>`}
      <button class="menu-item" type="button" data-export-track="${id}" ${disabled}>${icon("export")}${esc(t("track.exportMusic"))}</button>
      <button class="menu-item danger" type="button" data-delete-disk="${id}" ${disabled}>${icon("trash")}${esc(t("menu.deleteFromDisk"))}</button>`;
  }

  function controls() {
    const playing = active() && snapshot.playing;
    const label = playing ? "pause" : unavailable ? "retry" : active() ? "resume" : "start";
    $("#sound-start").innerHTML = icon(playing ? "pause" : "play", !playing) + text(label);
    $(".sound-hero").classList.toggle("playing", Boolean(playing));
    const id = snapshot?.id || "";
    const score = rating(id);
    for (const [selector, key, pressed] of [
      ["#fs-dislike", score === -1 ? "unhide" : "hide", score === -1],
      ["#fs-like", score === 1 ? "unlike" : "like", score === 1],
      ["#fs-sound", "seed"],
    ]) {
      const button = $(selector);
      button.disabled = !id;
      button.dataset.id = id;
      button.dataset.soundAction = key;
      button.title = text(key);
      button.setAttribute("aria-label", button.title);
      if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
    }
    $("#fs-sound").classList.toggle("playing", playing);
    $("#fs-sound .sound-label").textContent = text("title");
    $("#fs-queue").title = text("queue");
    $("#fs-queue").setAttribute("aria-label", text("queue"));
    for (const button of document.querySelectorAll("#shuffle,#fs-shuffle,#repeat,#fs-repeat")) {
      button.disabled = active();
    }
  }

  async function palette(track) {
    const hero = $(".sound-hero");
    const url = track && artworkUrl(track);
    if (colorUrl === url) return;
    colorUrl = url;
    hero.style.removeProperty("--tone");
    hero.style.removeProperty("--tone2");
    if (!url) return;
    try {
      const tones = PALETTES.get(url) || buildTones(await extractPalette(url) || accentPalette());
      if (url !== colorUrl) return;
      rememberPalette(url, tones);
      hero.style.setProperty("--tone", hslColor(tones[0]));
      hero.style.setProperty("--tone2", hslColor(tones[1]));
    } catch { /* Theme colours remain available for remote covers without CORS. */ }
  }

  function card(item, group, index) {
    return `<div class="sound-card"><button type="button" data-song="${index}" data-group="${group}">
      <span class="sound-cover">${icon("sound")}<img src="${esc(artworkUrl(item))}" loading="lazy" alt="" onerror="this.remove()"></span>
      <strong>${esc(item.title)}</strong><small>${esc(item.artist || "")}</small></button>
      ${moreButton(item)}</div>`;
  }

  function render() {
    controls();
    if (!data) return;
    const { sections, preferences, allowed } = data;
    $("#sound-modes").innerHTML = ["FAMILIAR", "BALANCED", "NEW"].map(mode =>
      `<button type="button" data-mode="${mode}" aria-pressed="${preferences.mix === mode}">${text(mode)}</button>`).join("");
    const empty = !sections.personal.length;
    android.updateWelcome(Boolean(state.tracks.length || !empty || sections.recent.length));
    $("#sound-message").textContent = unavailable ? text("none") : !allowed ? text("local") : empty ? text("intro") : "";
    $("#sound-settings").innerHTML = `<h2>${text("title")}</h2>
      <label>${text("page")}<select id="sound-page"><option value="sound">${text("title")}</option>
        <option value="library">${t("views.library")}</option></select></label>
      <label>${text("wifi")}<input type="checkbox" id="sound-wifi"></label>
      ${["hidden", "clear", "reset"].map(key => action(key, "", key, text(key), "ghost")).join("")}`;
    $("#sound-page").value = preferences.startPage;
    $("#sound-wifi").checked = preferences.wifiOnly;
    const home = $("#sound-sections");
    const positions = new Map([...home.querySelectorAll(".sound-strip")].map(el => [el.id, el.scrollLeft]));
    const order = ["recent", "personal", "soundcloud", "onRepeat", "artists", "discover", "liked", "again"];
    home.innerHTML = order.map(key => [key, sections[key] || []]).filter(([, list]) => list.length).map(([key, list]) =>
      `<section><button type="button" class="sound-heading" data-section="${key}">${text(key)}${icon("arrow")}</button>
        <div id="sound-${key}" class="sound-strip">${list.slice(0, 10).map((item, i) => card(item, key, i)).join("")}</div></section>`).join("");
    for (const [id, scroll] of positions) if (document.getElementById(id)) document.getElementById(id).scrollLeft = scroll;
    if (detail) showDetail();
    palette(sections.liked[0] || sections.recent[0] || sections.personal[0]);
  }

  function showDetail() {
    $("#sound-detail").innerHTML = `<button class="ghost" type="button" data-sound-back>← ${text("back")}</button>
      <h2>${text(detail)}</h2><div class="sound-grid">${data.sections[detail].map((item, i) => card(item, detail, i)).join("") || text("empty")}</div>`;
    $("#sound-detail").hidden = false;
    $("#sound-home").hidden = true;
  }

  // Keep provider requests independent of home rendering and playback updates.
  let cloud = { key: "", rows: [] };
  async function loadCloud(sections) {
    const seeds = [...sections.liked.slice(0, 1), ...sections.recent, ...sections.personal];
    const artists = [...new Set(seeds.map(track => track.artist?.trim())
      .filter(name => name && name !== "Unknown artist" && name !== "SoundCloud"))].slice(0, 2);
    const key = JSON.stringify(artists);
    if (!artists.length || (cloud.key === key && Date.now() < cloud.expires)) return;
    const request = cloud = { key, rows: [], expires: Date.now() + 900000 };
    const groups = [];
    // One yt-dlp process at a time. Show the first artist while the second loads.
    for (const q of artists) {
      const rows = await api(`/api/search?${new URLSearchParams({ source: "soundcloud", q })}`).catch(() => []);
      if (cloud !== request || !data?.allowed) return;
      groups.push(rows);
      const unique = new Map();
      const longest = Math.max(...groups.map(group => group.length));
      for (let i = 0; i < longest; i++) {
        for (const group of groups) {
          const track = group[i];
          if (track) unique.set(track.id, track);
        }
      }
      request.rows = [...unique.values()];
      showCloud();
      render();
    }
    if (!request.rows.length) request.expires = Date.now() + 60000;
  }

  function showCloud() {
    const soundcloud = data.allowed ? cloud.rows.filter(track => rating(track.id) !== -1) : [];
    data.sections.soundcloud = soundcloud;
  }

  function refresh(discover = false) {
    discoverPending = discoverPending || discover;
    const n = ++version;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const next = await api("/api/home");
        if (n !== version) return;
        data = next;
        if (!next.allowed || !next.sections.personal.length) cloud = { key: "", rows: [] };
        showCloud();
        render();
        if (state.view === "sound" && data.allowed && (discoverPending || !cloud.key)) {
          loadCloud(next.sections);
        }
        if (discoverPending && state.view === "sound" && data.allowed) {
          discoverPending = false;
          post("/api/recommendations/refresh", {}).catch(() => {});
        }
      } catch (e) {
        $("#sound-message").textContent = e.message;
      }
    }, 60);
  }

  function translate() {
    for (const name of document.querySelectorAll('[data-view="sound"] span')) name.textContent = text("home");
    for (const name of document.querySelectorAll(".sound-hero h1")) name.textContent = text("title");
    render();
  }

  function back() {
    if ($("#queue-sheet")?.open) {
      $("#queue-sheet").close();
      return true;
    }
    const dialog = $("#sound-dialog");
    if (dialog?.open) {
      dialog.close();
      return true;
    }
    if (state.fullscreen || $("#delete-track-dialog")?.open) return false;
    if (artistProfiles.back()) return true;
    if (state.view !== "sound") return false;
    if (onlineQuery) {
      $("#search").value = "";
      updateSearch();
      $("#search").blur();
      return true;
    }
    if (!detail) return false;
    detail = null;
    $("#sound-detail").hidden = true;
    $("#sound-home").hidden = false;
    $(".main").scrollTop = listScroll;
    return true;
  }

  function enter(view) {
    if (view === "sound") {
      back();
      refresh(true);
    }
  }

  async function start(id, similar = false) {
    if (starting) return;
    if (!id && !active() && data?.allowed && !data.sections.personal.length) {
      $("#search").focus();
      return;
    }
    starting = true;
    try {
      if (!similar && active() && (!id || id === snapshot.id)) {
        if (!id) await android.command(snapshot.playing ? "pause" : "play");
        else if (!snapshot.playing) await android.command("play");
        return;
      }
      if (id && (state.view !== "sound" || artistProfiles.open)) switchView("sound");
      unavailable = !await android.command("radio", id ? { id, similar } : {});
      if (unavailable) showToast(text(data?.allowed ? "none" : "local"));
      if (onlineQuery && !unavailable) back();
      render();
    } catch (e) { showToast(e.message); }
    finally { starting = false; }
  }

  async function hidden() {
    const tracks = await api("/api/recommendations/hidden");
    const dialog = $("#sound-dialog");
    dialog.innerHTML = `<h2>${text("hidden")}</h2>` + (tracks.map(track =>
      `<div>${esc(track.title)} ${action("unhide", track.id, "unhide", text("unhide"), "ghost")}</div>`).join("") || text("empty")) +
      `<button class="ghost" data-sound-back>${text("back")}</button>`;
    if (!dialog.open) dialog.showModal();
  }

  async function onAction(button) {
    const { id, soundAction: key } = button.dataset;
    const dialog = $("#sound-dialog");
    closeTrackMenu();
    if (key === "hidden") return hidden();
    if (dialog.open) dialog.close();
    if (key === "seed") return start(id, true);
    if (key === "clear" || key === "reset") {
      if (!confirm(text(key) + "? " + text(key === "reset" ? "resetWarning" : "confirm"))) return;
      await api(key === "clear" ? "/api/history" : "/api/recommendations/feedback", { method: "DELETE" });
    } else {
      const value = key === "like" ? 1 : key === "hide" ? -1 : 0;
      await post("/api/recommendations/feedback", { id, rating: value, heart: key === "like" || key === "unlike" });
    }
    refresh();
    if (key !== "clear") await refreshLikedPlaylist();
  }

  const queueRowHeight = 64;
  function renderQueue(center = false) {
    const sheet = $("#queue-sheet");
    if (!sheet?.open) return;
    const tracks = snapshot?.queue || [];
    const current = snapshot?.index ?? -1;
    const list = $("#queue-list");
    const rows = $("#queue-rows");
    if (center) $("#queue-title").textContent = text("queue");
    const count = trackCountLabel(tracks.length);
    if ($("#queue-count").textContent !== count) $("#queue-count").textContent = count;
    rows.style.height = `${tracks.length * queueRowHeight}px`;
    if (!tracks.length) {
      rows.textContent = t("queue.empty");
      return;
    }
    if (center) list.scrollTop = Math.max(0, current - 1) * queueRowHeight;
    const start = Math.max(0, Math.floor(list.scrollTop / queueRowHeight) - 4);
    const end = Math.min(tracks.length, Math.ceil((list.scrollTop + list.clientHeight) / queueRowHeight) + 4);
    // Only mount the visible portion of long playlists.
    if (!rows.childElementCount) rows.replaceChildren();
    for (const row of [...rows.children]) {
      const index = Number(row.dataset.queueIndex);
      if (index < start || index >= end || tracks[index].id !== row.dataset.id) row.remove();
    }
    let row = rows.firstElementChild;
    for (let index = start; index < end; index++) {
      const track = tracks[index];
      if (Number(row?.dataset.queueIndex) === index && row.getAttribute("aria-current") === String(index === current)) {
        row = row.nextElementSibling;
        continue;
      }
      if (Number(row?.dataset.queueIndex) === index) {
        const old = row;
        row = row.nextElementSibling;
        old.remove();
      }
      const art = track.id.startsWith("online:") ? track.thumbnail : artworkUrl({ relative_path: track.id });
      const html = `<button type="button" data-queue-index="${index}" data-id="${esc(track.id)}" aria-current="${index === current}"
        style="top:${index * queueRowHeight}px;height:${queueRowHeight}px">
        <span class="queue-cover">${icon("sound")}${art ? `<img src="${esc(art)}" alt="" onerror="this.remove()">` : ""}</span>
        <span class="queue-info"><strong>${esc(track.title)}</strong><small>${esc(track.artist)}</small></span>
        ${index === current ? icon("sound") : `<small>${track.duration ? formatTime(track.duration) : ""}</small>`}
      </button>`;
      if (row) row.insertAdjacentHTML("beforebegin", html);
      else rows.insertAdjacentHTML("beforeend", html);
    }
  }

  function initQueue() {
    $("#fs-sound").insertAdjacentHTML("afterend", `<button type="button" id="fs-queue" aria-haspopup="dialog"
      aria-controls="queue-sheet">${icon("queue")}</button>`);
    document.body.insertAdjacentHTML("beforeend", `<dialog id="queue-sheet" aria-labelledby="queue-title">
      <header><h2 id="queue-title"></h2><small id="queue-count"></small>
        <button type="button" aria-label="${esc(t("dialog.close"))}">×</button></header>
      <div id="queue-list"><div id="queue-rows"></div></div></dialog>`);
    const sheet = $("#queue-sheet");
    const header = sheet.querySelector("header");
    $("#fs-queue").onclick = () => {
      sheet.showModal();
      renderQueue(true);
    };
    header.querySelector("button").onclick = () => sheet.close();
    sheet.onclick = event => {
      if (event.target === sheet && event.clientY < sheet.getBoundingClientRect().top) sheet.close();
    };
    let startY;
    header.onpointerdown = event => {
      if (!event.isPrimary || event.target.closest("button")) return;
      startY = event.clientY;
      header.setPointerCapture(event.pointerId);
    };
    header.onpointermove = event => {
      if (startY == null || !event.isPrimary) return;
      sheet.style.transform = `translateY(${Math.max(0, event.clientY - startY)}px)`;
    };
    header.onpointerup = header.onpointercancel = event => {
      if (startY == null || !event.isPrimary) return;
      if (event.type === "pointerup" && event.clientY - startY > 64) sheet.close();
      startY = null;
      sheet.style.transform = "";
    };
    $("#queue-list").onscroll = () => renderQueue();
    $("#queue-list").onclick = handle(async event => {
      const button = event.target.closest("[data-queue-index]");
      if (!button) return;
      const index = Number(button.dataset.queueIndex);
      await android.command("queue-item", { index, id: button.dataset.id });
      sheet.close();
    });
  }

  function init() {
    const nav = cls => `<button class="nav-item ${cls}" data-view="sound" type="button">${icon("home")}<span></span></button>`;
    $('#mnav [data-view="playlists"]').remove();
    $('#mnav [data-view="library"]').insertAdjacentHTML("beforebegin", nav("mnav-item"));
    for (const [view, name] of Object.entries({ library: "library", downloads: "download", settings: "settings" })) {
      $(`#mnav [data-view="${view}"] svg`).outerHTML = icon(name);
    }
    $('.sidebar [data-view="library"]').insertAdjacentHTML("beforebegin", nav(""));
    const pills = $(".fs-pills");
    pills.prepend($("#fs-shuffle"));
    pills.append($("#fs-mute"));
    const transport = $(".fs-controls");
    transport.insertAdjacentHTML("afterbegin", `<button type="button" class="icon-btn" id="fs-dislike" disabled>${icon("hide")}</button>`);
    transport.insertAdjacentHTML("beforeend", `<button type="button" class="icon-btn" id="fs-like" disabled>${icon("heart")}</button>`);
    $(".fs-body").insertAdjacentHTML("beforebegin", `<button type="button" id="fs-sound" disabled>
      <span class="sound-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <span class="sound-label">${text("title")}</span></button>`);
    initQueue();
    document.body.insertAdjacentHTML("beforeend", '<dialog id="sound-dialog"></dialog>');
    android.swipeToDismiss($("#sound-dialog"), () => $("#sound-dialog").close());
    $("#sound-settings").hidden = false;
    const ribbon = (reverse) => Array.from({ length: 22 }, (_, i) => {
      const u = i / 21;
      const d = reverse
        ? `M-30 130 C70 ${220 - u * 72} 112 ${-75 + u * 165} 190 ${95 + u * 28} S285 ${204 - u * 147} 340 30`
        : `M-30 90 C85 ${52 + u * 154} 135 ${240 - u * 122} 195 ${77 + u * 33} S280 ${53 + u * 160} 340 140`;
      return `<path d="${d}" opacity="${.28 + .54 * u}"/>`;
    }).join("");
    $(".sound-art").innerHTML = `<svg viewBox="0 0 260 200" preserveAspectRatio="none">
      <defs><linearGradient id="moon-light" gradientUnits="userSpaceOnUse" x1="0" x2="260">
        <stop stop-color="#acaaff" stop-opacity="0"/>
        <stop offset=".38" stop-color="#d0a6ff"/>
        <stop offset=".72" stop-color="#e6f4ff"/>
        <stop offset="1" stop-color="#8fbbff"/>
      </linearGradient></defs>
      <g>${ribbon(false)}</g><g>${ribbon(true)}</g>
    </svg>`;
    $("#sound-start").addEventListener("click", () => start());
    document.addEventListener("click", handle(async event => {
      const b = event.target.closest("button");
      if (!b) return;
      if (b.hasAttribute("data-sound-back")) return back();
      if (b.dataset.soundAction) return onAction(b);
      if (b.dataset.mode) {
        await post("/api/preferences", { mix: b.dataset.mode });
        refresh();
      }
      if (b.dataset.section) {
        detail = b.dataset.section;
        listScroll = $(".main").scrollTop;
        showDetail();
        $(".main").scrollTop = 0;
      }
      if (b.dataset.group) {
        const list = data.sections[b.dataset.group];
        playFromList(list[Number(b.dataset.song)].id, list);
      }
    }));
    $("#sound-settings").addEventListener("change", handle(async ({ target }) => {
      await post("/api/preferences", target.id === "sound-wifi" ? { wifiOnly: target.checked } : { startPage: target.value });
      refresh(true);
    }));
    android.events.addEventListener("youtube-session", ({ detail }) => {
      if (!detail.connected) cloud = { key: "", rows: [] };
      if (detail.reload && detail.count) unavailable = false;
    });
    android.events.addEventListener("sound", ({ detail: change }) => {
      if (change === "EMPTY") unavailable = true;
      if (change === "NETWORK") unavailable = false;
      refresh(change === "NETWORK");
    });
    $("#sound-message").textContent = text("loading");
  }

  function player(value) {
    if (snapshot?.id !== value?.id || value?.playing) unavailable = false;
    snapshot = value;
    renderQueue();
    controls();
  }
  return { init, enter, refresh, translate, start, player, back, menu, findTrack, moreButton, text, icon, get active() { return active(); } };
})();
