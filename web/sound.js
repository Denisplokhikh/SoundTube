// Android WebView. Playback and ranking stay in the native service.
window.mySound = (() => {
  const labels = {
    title: ["Мой звук", "My Sound"], start: ["Слушать", "Listen"], pause: ["Пауза", "Pause"],
    resume: ["Продолжить", "Resume"], seed: ["Запустить Мой звук", "Start My Sound"],
    FAMILIAR: ["Больше знакомого", "More familiar"], BALANCED: ["Баланс", "Balanced"], NEW: ["Больше нового", "More new"],
    recent: ["Недавно слушали", "Recently played"], personal: ["Специально для вас", "Made for you"],
    discover: ["Музыкальные открытия", "Discover"], liked: ["Понравившиеся", "Liked songs"], again: ["Снова в эфире", "Back on air"],
    like: ["В «Понравившиеся»", "Like"], unlike: ["Убрать из «Понравившихся»", "Unlike"],
    likedHint: ["Нажмите на сердечко в плеере, чтобы добавить трек.", "Tap the heart in the player to add a song."],
    resetWarning: ["Плейлист «Понравившиеся» тоже очистится.", "This will also clear Liked songs."],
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
    sound: "M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4",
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
    more: "M5 12h.1m6.9 0h.1m6.9 0h.1",
  };
  function icon(name, filled = false) {
    return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="${filled ? "currentColor" : "none"}"
      stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="${name === "more" ? 4 : 2}"><path d="${paths[name]}"/></svg>`;
  }

  let data, detail, snapshot, timer, colorUrl;
  let discoverPending = false;
  let version = 0, listScroll = 0, unavailable = false, starting = false;
  const active = () => Boolean(snapshot?.radio && !snapshot.ended && !unavailable);
  const rating = id => data?.ratings[id] || 0;
  const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) });
  const handle = fn => async event => {
    try { await fn(event); } catch (e) { showToast(e.message); }
  };

  function action(name, id, label, contents, cls = "") {
    return `<button type="button" class="${cls}" data-sound-action="${name}" data-id="${esc(id)}"
       aria-label="${text(label)}" title="${text(label)}">${contents}</button>`;
  }
  function seedButton(track) {
    return action("seed", track.id, "seed", icon("sound"), "sound-icon");
  }
  function unlikeButton(id) {
    return action("unlike", id, "unlike", icon("heart", true), "row-action liked-heart");
  }
  function feedback(track) {
    const id = track.id;
    const like = rating(id) === 1 ? "unlike" : "like";
    const hide = rating(id) === -1 ? "unhide" : "hide";
    return action(like, id, like, icon("heart") + text(like), "menu-item") +
      action(hide, id, hide, icon("hide") + text(hide), "menu-item");
  }

  function menu(track) {
    return action("seed", track.id, "seed", icon("sound") + text("seed"), "menu-item") + artistProfiles.menu(track) + feedback(track) +
      '<div class="menu-sep"></div>';
  }

  function controls() {
    const playing = active() && snapshot.playing;
    const label = unavailable ? "retry" : playing ? "pause" : active() ? "resume" : "start";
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
      button.setAttribute("aria-label", text(key));
      if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
    }
    $("#fs-sound span").textContent = text("title");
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
      ${action("options", item.id, "more", icon("more"), "sound-icon")}</div>`;
  }

  function render() {
    controls();
    if (!data) return;
    const { sections, preferences, allowed } = data;
    $("#sound-modes").innerHTML = ["FAMILIAR", "BALANCED", "NEW"].map(mode =>
      `<button type="button" data-mode="${mode}" aria-pressed="${preferences.mix === mode}">${text(mode)}</button>`).join("");
    const empty = !sections.personal.length;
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
    home.innerHTML = Object.entries(sections).filter(([, list]) => list.length).map(([key, list]) =>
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

  function refresh(discover = false) {
    discoverPending = discoverPending || discover;
    const n = ++version;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const next = await api("/api/home");
        if (n !== version) return;
        data = next;
        render();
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
    for (const name of document.querySelectorAll('[data-view="sound"] span, .sound-hero h1')) name.textContent = text("title");
    render();
  }

  function back() {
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

  async function start(id) {
    if (starting) return;
    if (!id && active()) return togglePlay();
    if (!id && data?.allowed && !data.sections.personal.length) {
      $("#search").focus();
      return;
    }
    starting = true;
    try {
      if (id && (state.view !== "sound" || artistProfiles.open)) switchView("sound");
      unavailable = !await android.command("radio", id ? { id } : {});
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
    if (key === "options") {
      const track = Object.values(data.sections).flat().find(item => item.id === id);
      dialog.innerHTML = menu(track || { id }) + `<button class="ghost" data-sound-back>${text("back")}</button>`;
      dialog.showModal();
      return;
    }
    if (dialog.open) dialog.close();
    if (key === "seed") return start(id);
    if (key === "clear" || key === "reset") {
      if (!confirm(text(key) + "? " + text(key === "reset" ? "resetWarning" : "confirm"))) return;
      await api(key === "clear" ? "/api/history" : "/api/recommendations/feedback", { method: "DELETE" });
    } else {
      const value = key === "like" ? 1 : key === "hide" ? -1 : 0;
      await post("/api/recommendations/feedback", { id, rating: value });
    }
    refresh();
    if (key !== "clear") await refreshLikedPlaylist();
  }

  function init() {
    const nav = cls => `<button class="nav-item ${cls}" data-view="sound" type="button">${icon("sound")}<span></span></button>`;
    $('#mnav [data-view="downloads"]').insertAdjacentHTML("beforebegin", nav("mnav-item"));
    $('.sidebar [data-view="library"]').insertAdjacentHTML("beforebegin", nav(""));
    const pills = $(".fs-pills");
    pills.prepend($("#fs-shuffle"));
    pills.append($("#fs-mute"));
    const transport = $(".fs-controls");
    transport.insertAdjacentHTML("afterbegin", `<button type="button" class="icon-btn" id="fs-dislike" disabled>${icon("hide")}</button>`);
    transport.insertAdjacentHTML("beforeend", `<button type="button" class="icon-btn" id="fs-like" disabled>${icon("heart")}</button>`);
    $(".fs-body").insertAdjacentHTML("beforebegin", `<button type="button" id="fs-sound" disabled>${icon("sound")}<span>${text("title")}</span></button>`);
    document.body.insertAdjacentHTML("beforeend", '<dialog id="sound-dialog"></dialog>');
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
    controls();
  }
  return { init, enter, refresh, translate, start, player, back, menu, feedback, seedButton, unlikeButton, text, icon, get active() { return active(); } };
})();
