// Artist pages live above the current tab so Back restores the search, playlist and scroll position.
window.artistProfiles = (() => {
  const labels = {
    artists: ["Исполнители", "Artists"], library: ["Мои исполнители", "My artists"],
    open: ["К исполнителю", "Go to artist"], choose: ["Выбери исполнителя", "Choose an artist"],
    find: ["Найти исполнителя", "Find an artist"], follow: ["Подписаться", "Follow"],
    following: ["Вы подписаны", "Following"], unfollow: ["Отписаться", "Unfollow"],
    popular: ["Популярные треки", "Popular songs"], albums: ["Альбомы и синглы", "Albums and singles"],
    catalog: ["Альбомы и плейлисты", "Albums and playlists"],
    sets: ["Плейлисты", "Playlists"],
    related: ["Похожие исполнители", "Similar artists"], about: ["Об исполнителе", "About"],
    subscribers: ["подписчиков", "subscribers"],
    failed: ["Не удалось загрузить страницу", "Couldn't load this page"],
    offline: ["На устройстве", "On this device"], tracks: ["Треки", "Songs"],
  };
  const text = key => labels[key][state.lang === "ru" ? 0 : 1];
  const icon = mySound.icon;
  const stack = [];
  let page = null, origin = 0, subscriptions = [], saving = false;
  const followed = id => subscriptions.find(item => item.id === id);
  const songKey = track => track.source_id ? `yt:${track.source_id}` : track.id;
  const videoId = id => /^(?:yt:|online:youtube:)([\w-]{11})$/.exec(id)?.[1];
  // Older downloads and saved queues may contain a play count in the artist field.
  const playCount = /(?:^|[,·•|]\s*)[\d.,\s]+(?:[kmb]|тыс\.?|млн|млрд)?\s*(?:plays?|views?|прослушивани[йяе]|просмотр(?:а|ов)?)$/iu;
  const artistName = name => name === "Unknown artist" ? "" : (name || "").trim().replace(playCount, "").trim();
  let playing = null;

  function credits(id, name) {
    const params = new URLSearchParams({ q: artistName(name).slice(0, 200) });
    const video = videoId(id);
    if (video) params.set("video", video);
    return api(`/api/artists?${params}`);
  }

  function showName(name) {
    $("#now-artist").textContent = name;
    $("#now-artist").title = name;
    $("#fs-artist").textContent = name;
    $("#fs-profile").setAttribute("aria-label", name ? `${text("open")}: ${name}` : text("open"));
  }

  async function player(track) {
    const profile = $("#fs-profile");
    profile.hidden = !track;
    const more = $("#fs-more");
    more.hidden = !track;
    more.dataset.more = track?.id || "";
    more.setAttribute("aria-label", track ? t("track.actionsAria", { title: track.title }) : mySound.text("more"));
    if (!track) {
      playing = null;
      return;
    }
    if (playing?.id !== track.id) {
      playing = { id: track.id, name: artistName(track.artist) };
      $("#fs-avatar").innerHTML = icon("artist");
    }
    const current = playing;
    showName(current.name);
    if (!videoId(track.id) || (!state.fullscreen && current.name)) return;
    try {
      // Resolve missing names immediately, but only fetch a photo in the open player.
      current.credits ??= credits(track.id, "");
      const result = await current.credits;
      if (playing !== current || !result.exact || !result.items.length) return;
      if (!current.name) {
        current.name = result.items.map(item => artistName(item.name)).filter(Boolean).join(", ");
        showName(current.name);
      }
      if (!state.fullscreen || current.photo) return;
      const { id } = result.items[0];
      current.photo = followed(id)?.thumbnail || api(`/api/artists/${encodeURIComponent(id)}/portrait`);
      const thumbnail = await current.photo;
      if (playing === current && thumbnail) $("#fs-avatar").innerHTML = icon("artist") + image({ thumbnail });
    } catch {
      current.credits = null;
      current.photo = null;
    }
  }

  function image(item) {
    return item.thumbnail?.startsWith("https://")
      ? `<img loading="lazy" src="${esc(item.thumbnail)}" alt="" onerror="this.remove()">` : "";
  }

  function cards(items, album = false, grid = false) {
    return `<div class="artist-cards ${grid ? "artist-grid" : "sound-strip"}">${items.map(item => `
      <button type="button" class="artist-card ${album ? "album-card" : ""}"
        data-${item.playlist ? "set" : album ? "album" : "artist"}="${esc(item.id)}" data-name="${esc(item.name)}">
        <span class="artist-portrait">${icon(album ? "sound" : "artist")}${image(item)}</span>
        <strong>${esc(item.name)}</strong>${item.year ? `<small>${esc(item.year)}</small>` : ""}
      </button>`).join("")}</div>`;
  }

  function library() {
    const root = $("#library-artists");
    root.hidden = state.view !== "library";
    root.innerHTML = subscriptions.length
      ? `<button type="button" class="artist-heading" data-followed>${text("library")} · ${subscriptions.length}${icon("arrow")}</button>
         ${cards(subscriptions.slice(0, 12))}`
      : `<div class="artist-heading">${text("library")}</div><button type="button" class="artist-find" data-find-artist>${icon("artist")}${text("find")}${icon("arrow")}</button>`;
  }

  async function search(query, signal) {
    const root = $("#search-artists");
    const local = subscriptions.filter(item => item.name.toLowerCase().includes(query.toLowerCase()));
    function show(items) {
      if (signal.aborted) return;
      root.hidden = !items.length;
      root.innerHTML = `<h2>${text("artists")}</h2>${cards(items)}`;
    }
    show(local);
    try {
      const { items } = await api(`/api/artists?${new URLSearchParams({ q: query })}`, { signal });
      show([...local, ...items.filter(item => !local.some(saved => saved.id === item.id))]);
    } catch { /* Saved artists remain searchable offline. */ }
  }

  function menu(track) {
    return `<button type="button" class="menu-item" data-profile-track="${esc(track.id)}"
      data-name="${esc(track.artist)}">${icon("artist")}${text("open")}</button>`;
  }

  function followButton(id) {
    const saved = Boolean(followed(id));
    return `<button type="button" data-follow aria-pressed="${saved}" ${saving ? "disabled" : ""}
      aria-label="${text(saved ? "unfollow" : "follow")}">${icon(saved ? "saved" : "add")}${text(saved ? "following" : "follow")}</button>`;
  }

  async function toggleFollow() {
    if (saving || page?.kind !== "artist") return;
    const { id, name, thumbnail } = page.data;
    const remove = followed(id);
    saving = true;
    $("#view-artist [data-follow]").disabled = true;
    try {
      subscriptions = await (remove
        ? api(`/api/subscriptions/${encodeURIComponent(id)}`, { method: "DELETE" })
        : api("/api/subscriptions", { method: "POST", body: JSON.stringify({
          id, name, thumbnail, songs: page.tracks.map(songKey),
        }) }));
      library();
    } catch (error) {
      showToast(error.message);
    } finally {
      saving = false;
      if (page?.kind === "artist" && page.data) {
        const button = $("#view-artist [data-follow]");
        if (button) button.outerHTML = followButton(page.id);
      } else if (page?.kind === "library") render();
    }
  }

  function syncTracks(entry) {
    if (entry.offline) {
      entry.tracks = state.tracks.filter(track => entry.data.songs.includes(track.id));
    } else {
      const local = new Map(state.tracks.map(track => [track.id, track]));
      entry.tracks = entry.data.tracks.map(track => local.get(songKey(track)) || track);
    }
  }

  function sectionHeading(label, action) {
    return `<h2 class="artist-section"><button type="button" data-${action}>${text(label)}${icon("arrow")}</button></h2>`;
  }

  function profile() {
    syncTracks(page);
    const { data, tracks, kind, offline } = page;
    const album = kind === "album" || kind === "set";
    let meta = album ? data.year : data.subscribers;
    if (!album && meta && !/подпис|subscr/i.test(meta)) meta += ` ${text("subscribers")}`;
    const popular = !album && !offline;
    const heading = popular ? sectionHeading("popular", "all-songs") : `<h2>${text(offline ? "offline" : "tracks")}</h2>`;
    const rows = (popular ? tracks.slice(0, 5) : tracks).map(track => searchRow(track)).join("");
    return `<header class="artist-hero ${album ? "artist-album" : ""}">
        ${image(data)}
        <div><h1>${esc(data.name)}</h1>${meta ? `<small>${esc(meta)}</small>` : ""}</div>
      </header>
      <div class="artist-actions">
        ${tracks.length ? `<button type="button" data-listen>${icon("play", true)}${mySound.text("start")}</button>` : ""}
        ${album ? "" : followButton(data.id)}
        ${tracks.length && !album ? `<button type="button" data-radio>${icon("sound")}${mySound.text("title")}</button>` : ""}
      </div>
      ${offline ? retry() : ""}
      ${tracks.length ? heading + rows : ""}
      ${data.albums?.length ? sectionHeading("catalog", "catalog") + cards(data.albums, true) : ""}
      ${data.related?.length ? `<h2>${text("related")}</h2>${cards(data.related)}` : ""}
      ${data.description ? `<details><summary>${text("about")}</summary><p>${esc(data.description)}</p></details>` : ""}`;
  }

  function retry() {
    return `<div class="artist-status">${text("failed")} <button type="button" class="ghost" data-reload>${mySound.text("retry")}</button></div>`;
  }

  function render() {
    let content;
    if (page.kind === "library") {
      content = `<h1>${text("library")}</h1>${subscriptions.length ? cards(subscriptions, false, true) : mySound.text("empty")}`;
    } else if (page.failed) {
      content = retry();
    } else if (!page.data) {
      content = `<h1>${esc(page.name)}</h1><p role="status">${mySound.text("loading")}</p>`;
    } else if (page.kind === "songs") {
      syncTracks(page);
      content = `<h1>${esc(page.name)}</h1><h2>${text("popular")}</h2>` +
        page.tracks.map(track => searchRow(track)).join("") +
        (page.failedMore ? retry() : page.loading ? `<p role="status">${mySound.text("loading")}</p>` : "");
    } else if (page.kind === "catalog") {
      const albums = page.data.filter(item => !item.playlist);
      const sets = page.data.filter(item => item.playlist);
      content = `<h1>${esc(page.name)}</h1>` +
        (albums.length ? `<h2>${text("albums")}</h2>${cards(albums, true, true)}` : "") +
        (sets.length ? `<h2>${text("sets")}</h2>${cards(sets, true, true)}` : "") +
        (!page.data.length ? mySound.text("empty") : "");
    } else if (page.kind === "credits") {
      content = `<h1>${text(page.data.exact ? "choose" : "artists")}</h1>` +
        (page.data.items.length ? cards(page.data.items, false, true) : esc(t("empty.notFound")));
    } else {
      content = profile();
    }
    $("#view-artist").innerHTML = `<button type="button" data-artist-back>${icon("arrow")}${mySound.text("back")}</button>${content}`;
  }

  async function load(entry) {
    if (entry.kind === "songs") {
      // Show the artist preview immediately, even if fetching the full shelf fails.
      entry.data = stack.at(-1).data;
      entry.loading = true;
      entry.failedMore = false;
      render();
      try {
        const tracks = await api(`/api/artists/${encodeURIComponent(entry.id)}/songs`);
        if (tracks.length) entry.data = { tracks };
      } catch {
        entry.failedMore = true;
      }
      entry.loading = false;
      if (entry === page) render();
      return;
    }
    entry.failed = false;
    entry.offline = false;
    entry.data = null;
    render();
    if (entry.kind === "library") return;
    try {
      if (entry.kind === "credits") {
        const cached = playing?.id === entry.id && await playing.credits;
        const result = cached?.exact ? cached : await credits(entry.id, entry.name);
        if (entry !== page) return;
        if (result.exact && result.items.length === 1) {
          const { id, name } = result.items[0];
          return load(Object.assign(entry, { kind: "artist", id, name }));
        }
        entry.data = result;
      } else {
        const data = await api(`/api/${entry.kind}s/${encodeURIComponent(entry.id)}`);
        if (entry !== page) return;
        entry.data = data;
      }
    } catch {
      if (entry !== page) return;
      const saved = entry.kind === "artist" && followed(entry.id);
      if (saved) {
        entry.data = saved;
        entry.offline = true;
      } else entry.failed = true;
    }
    render();
  }

  function navigate(kind, id, name = "") {
    closeTrackMenu();
    if ($("#sound-dialog").open) $("#sound-dialog").close();
    if (state.fullscreen) setFullscreen(false);
    $("#search").blur();
    const main = $(".main");
    if (!page) origin = main.scrollTop;
    else if (page.data || page.kind === "library") {
      page.scroll = main.scrollTop;
      stack.push(page);
    }
    main.classList.add("artist-open");
    $("#view-artist").hidden = false;
    page = { kind, id, name, tracks: [] };
    main.scrollTop = 0;
    load(page);
  }

  function close() {
    if (!page) return;
    stack.length = 0;
    page = null;
    $("#view-artist").hidden = true;
    $("#view-artist").replaceChildren();
    $(".main").classList.remove("artist-open");
    $(".main").scrollTop = origin;
    if (state.visible.length) updateVisibleRows(true);
  }

  function back() {
    if (!page) return false;
    if (!stack.length) close();
    else {
      page = stack.pop();
      render();
      $(".main").scrollTop = page.scroll;
    }
    return true;
  }

  function init() {
    api("/api/subscriptions").then(items => {
      subscriptions = items;
      library();
    }).catch(error => showToast(error.message));
    $("#fs-title").insertAdjacentHTML("afterend", `<button type="button" id="fs-more" hidden
      class="sound-icon" aria-haspopup="dialog">${icon("moreVertical")}</button>`);
    $("#fs-artist").outerHTML = `<button type="button" id="fs-profile" hidden>
      <span class="artist-portrait" id="fs-avatar" aria-hidden="true"></span>
      <span id="fs-artist"></span></button>`;
    $("#fs-profile").addEventListener("click", () => {
      if (playing) navigate("credits", playing.id, playing.name);
    });
    document.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      const d = button.dataset;
      if (d.artist) return navigate("artist", d.artist, d.name);
      if ("catalog" in d) return navigate("catalog", page.id, page.data.name);
      if (d.set) return navigate("set", d.set, d.name);
      if (d.album) return navigate("album", d.album, d.name);
      if (d.profileTrack) return navigate("credits", d.profileTrack, d.name);
      if ("followed" in d) return navigate("library");
      if ("findArtist" in d) return $("#search").focus();
      if (!page || !button.closest("#view-artist")) return;
      if ("artistBack" in d) return back();
      if ("reload" in d) return load(page);
      if ("follow" in d) return toggleFollow();
      if ("allSongs" in d) return navigate("songs", page.id, page.data.name);
      if (d.play) return playFromList(d.play, page.tracks);
      if ("listen" in d) {
        state.queue = page.tracks.slice();
        state.queueIndex = 0;
        startTrack(state.queue[0]);
      }
      if ("radio" in d) mySound.start(page.tracks[0].id);
    });
  }

  function refreshTracks() {
    if (page?.data && page.kind !== "credits") render();
  }

  return { init, search, menu, player, close, back, refreshTracks, translate: library,
    track: id => page?.tracks.find(track => track.id === id), get open() { return Boolean(page); } };
})();
