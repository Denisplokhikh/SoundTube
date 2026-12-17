const music = (() => {
  const enabled = !!window.__TAURI__ && location.hostname === "127.0.0.1";
  const tr = (ru, en) => state.lang === "en" ? en : ru;
  const call = (path, method = "GET", body, signal) => api("/api/music/" + path, {
    method, body: JSON.stringify(body), signal,
    headers: {"X-SoundTube": "desktop", "Content-Type": "application/json"},
  });
  const catalog = (kind, q, signal) => call("catalog?" + new URLSearchParams({kind, q}), "GET", undefined, signal);
  const artistInfo = (browseId, signal) => call("artist/" + encodeURIComponent(browseId), "GET", undefined, signal);
  const setArtistSubscription = (browseId, subscribed) =>
    call("artist/" + encodeURIComponent(browseId) + "/subscribe", "POST", {subscribed});
  const setTrackLiked = (videoId, liked) => call("rate", "POST", {video_id: videoId, liked});
  const unique = rows => rows.filter((r,i) => rows.findIndex(x => x.id === r.id) === i);
  const formatTime = seconds => {
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
    const mins = Math.floor(seconds / 60), secs = Math.floor(seconds % 60);
    return mins + ":" + String(secs).padStart(2, "0");
  };
  function button(parent, text, action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.onclick = () => Promise.resolve().then(action).catch(e => showToast(e.message));
    parent.append(b);
    return b;
  }

  function enqueue(x) {
    if (!state.queue.length) playFromList(x.id,[x]);
    else state.queue.push(x);
    showToast(tr("Добавлено в очередь","Added to queue"));
  }
  async function radio(id) {
    try {
      detail(tr("Радио","Radio"),await catalog("radio",id));
    } catch (e) { showToast(e.message); }
  }

  function row(parent, title, items, all = false) {
    if (!items.length) return;
    const section = document.createElement("section");
    section.className = "shelf";
    const heading = document.createElement("h2");
    heading.textContent = title;
    section.append(heading);
    const list = document.createElement("div");
    section.append(list);
    parent.append(section);
    if (!all && items.length > 6) button(heading, tr("Все →","All →"), () => detail(title, items));
    if (all) list.className = "expanded";
    for (const x of items.slice(0, all ? items.length : 20)) {
      const card = document.createElement("article");
      list.append(card);
      const play = button(card, "", async () => {
        if (x.kind === "artist") {
          if (x.browse) await openArtist(x.browse);
          else await openArtistByName(x.title);
          return;
        }
        if (x.kind) {
          const tracks = await catalog(x.kind, x.browse);
          if (parent.isConnected) detail(x.title, tracks);
        } else playFromList(x.id, items);
      });
      const img = new Image();
      img.loading = "lazy";
      img.alt = "";
      img.src = artworkUrl(x);
      img.onerror = () => { img.onerror = null; img.src = "/icons/icon-192.png"; };
      play.append(img);
      for (const label of [x.title, x.artist || x.subscribers]) {
        const span = document.createElement("span");
        span.textContent = label || "";
        play.append(span);
      }
    }
  }

  function detail(title, items, history = false) {
    if (!items.length && !history) return showToast(tr("Нет треков","No tracks"));
    switchView("home", {detail:true});
    const root = $("#home");
    root.replaceChildren();
    const toolbar = document.createElement("div");
    toolbar.className = "detail-toolbar";
    root.append(toolbar);
    button(toolbar, tr("← Главная","← Home"), home);
    if (history) {
      button(toolbar,tr("Очистить историю","Clear history"),async () => {
        if (!confirm(tr("Очистить историю прослушиваний?","Clear listening history?"))) return;
        await call("history","DELETE");
        soundWave.clearHistory();
        skips.clear();
        localStorage.removeItem("soundtube.queries");
        home();
      });
      if (!items.length) {
        const empty = document.createElement("p");
        empty.textContent = tr("История пока пуста","No listening history yet");
        root.append(empty);
      }
    }
    row(root, title, items, true);
  }

  let artistRequest = 0;
  const artistLookups = new Map();
  const ARTIST_LOOKUP_LIMIT = 200;

  function lookupArtist(name) {
    const query = String(name || "").trim();
    const cacheKey = query.toLowerCase();
    if (!query) return Promise.resolve(null);
    if (artistLookups.has(cacheKey)) return artistLookups.get(cacheKey);
    const request = catalog("artists", query).then(items => {
      const rows = Array.isArray(items) ? items : [];
      const needle = query.toLowerCase();
      const match = rows.find(x => String(x.title || "").trim().toLowerCase() === needle) || rows[0];
      if (!match?.browse) return null;
      const thumbnail = typeof match.thumbnail === "string" && match.thumbnail.startsWith("https://")
        ? match.thumbnail
        : "";
      return { name: match.title || query, browse: match.browse, thumbnail };
    }).catch(error => {
      artistLookups.delete(cacheKey);
      throw error;
    });
    artistLookups.set(cacheKey, request);
    if (artistLookups.size > ARTIST_LOOKUP_LIMIT) {
      const oldest = artistLookups.keys().next().value;
      if (oldest !== cacheKey) artistLookups.delete(oldest);
    }
    return request;
  }

  async function openArtistByName(name) {
    const match = await lookupArtist(name);
    if (!match?.browse) {
      showToast(tr("Исполнитель не найден в YouTube Music", "Artist not found in YouTube Music"));
      return;
    }
    await openArtist(match.browse);
  }

  async function openArtist(browseId) {
    const token = ++artistRequest;
    // На мобильной раскладке полноэкранный плеер — отдельная запись истории.
    // Заменяем её страницей исполнителя, чтобы «Назад» не открывал плеер снова.
    if (isMobileLayout() && state.fullscreen && history.state?.fullscreen) {
      history.replaceState({ view: "home", fullscreen: false }, "");
    }
    switchView("home", {detail:true});
    if (state.fullscreen && typeof setFullscreen === "function") setFullscreen(false);
    const root = $("#home");
    const toolbar = document.createElement("div");
    toolbar.className = "artist-toolbar";
    button(toolbar, tr("← Главная", "← Home"), home);
    const page = document.createElement("div");
    page.className = "artist-page";
    const loading = document.createElement("p");
    loading.className = "artist-status";
    loading.textContent = tr("Загрузка исполнителя…", "Loading artist…");
    page.append(loading);
    root.replaceChildren(toolbar, page);
    try {
      const info = await artistInfo(browseId);
      if (token !== artistRequest || !page.isConnected) return;
      renderArtist(page, info);
    } catch (e) {
      if (token !== artistRequest || !page.isConnected) return;
      page.replaceChildren();
      const error = document.createElement("p");
      error.className = "artist-status";
      error.textContent = String(e?.message || tr("Не удалось загрузить исполнителя", "Could not load artist"));
      page.append(error);
      button(page, tr("Повторить", "Retry"), () => openArtist(browseId));
      showToast(error.textContent);
    }
  }

  function renderArtist(page, info) {
    page.replaceChildren();
    const hero = document.createElement("section");
    hero.className = "artist-hero";
    const avatarBox = document.createElement("div");
    avatarBox.className = "artist-avatar";
    avatarBox.textContent = String(info.name || "?").slice(0, 1).toUpperCase();
    if (typeof info.thumbnail === "string" && info.thumbnail.startsWith("https://")) {
      const img = new Image();
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => img.remove();
      img.src = info.thumbnail;
      avatarBox.append(img);
    }
    const meta = document.createElement("div");
    meta.className = "artist-meta";
    const name = document.createElement("h1");
    name.className = "artist-name";
    name.textContent = info.name || tr("Исполнитель", "Artist");
    meta.append(name);
    const facts = [];
    if (info.subscribers) facts.push(info.subscribers);
    if (info.monthly_listeners) {
      facts.push(tr("Слушателей в месяц: ", "Monthly listeners: ") + info.monthly_listeners);
    }
    if (facts.length) {
      const line = document.createElement("p");
      line.className = "artist-facts";
      line.textContent = facts.join(" · ");
      meta.append(line);
    }
    const actions = document.createElement("div");
    actions.className = "artist-actions";
    let subscribed = Boolean(info.subscribed);
    const subscribeBtn = document.createElement("button");
    subscribeBtn.type = "button";
    subscribeBtn.className = "artist-subscribe";
    const syncSubscribe = () => {
      subscribeBtn.textContent = subscribed ? tr("Вы подписаны", "Subscribed") : tr("Подписаться", "Subscribe");
      subscribeBtn.classList.toggle("is-subscribed", subscribed);
      subscribeBtn.setAttribute("aria-pressed", String(subscribed));
    };
    syncSubscribe();
    subscribeBtn.onclick = async () => {
      const previous = subscribed;
      subscribed = !previous;
      info.subscribed = subscribed;
      syncSubscribe();
      subscribeBtn.disabled = true;
      try {
        const result = await setArtistSubscription(info.browse_id, subscribed);
        subscribed = Boolean(result.subscribed);
        info.subscribed = subscribed;
        syncSubscribe();
        showToast(subscribed ? tr("Подписка оформлена", "Subscribed") : tr("Подписка отменена", "Unsubscribed"));
      } catch (e) {
        subscribed = previous;
        info.subscribed = previous;
        syncSubscribe();
        showToast(String(e?.message || e));
      } finally {
        subscribeBtn.disabled = false;
      }
    };
    actions.append(subscribeBtn);
    meta.append(actions);
    hero.append(avatarBox, meta);
    page.append(hero);

    const songs = Array.isArray(info.songs) ? info.songs : [];
    if (songs.length) {
      const section = document.createElement("section");
      section.className = "artist-songs";
      const heading = document.createElement("h2");
      heading.textContent = tr("Популярные треки", "Top songs");
      section.append(heading);
      const table = document.createElement("div");
      table.className = "track-table";
      const likedTitle = () => tr("Убрать из любимых", "Remove from liked");
      const unlikedTitle = () => tr("Нравится", "Like");
      const rows = songs.map((track, index) => {
        const liked = Boolean(track.liked);
        const label = liked ? likedTitle() : unlikedTitle();
        const action = `<button type="button" class="row-action track-like${liked ? " is-liked" : ""}" aria-pressed="${liked}" title="${esc(label)}" aria-label="${esc(label)}">${liked ? "♥" : "♡"}</button>`;
        return trackRowMarkup(track, index, {
          attrs: `data-id="${esc(track.id)}"`,
          duration: formatTime(track.duration),
          artist: track.artist || info.name || "",
          actions: action,
        });
      }).join("");
      table.innerHTML = trackTableHead() + `<div class="${trackListClass()}">${rows}</div>`;
      const items = [...table.querySelectorAll(".track-row")];
      items.forEach((item, index) => {
        const track = songs[index];
        if (!track) return;
        const start = () => {
          if (typeof playFromList === "function") playFromList(track.id, songs);
          else startTrack(track);
        };
        const like = item.querySelector(".track-like");
        let liked = Boolean(track.liked);
        const syncLike = () => {
          like.textContent = liked ? "♥" : "♡";
          like.classList.toggle("is-liked", liked);
          like.setAttribute("aria-pressed", String(liked));
          like.title = liked ? likedTitle() : unlikedTitle();
          like.setAttribute("aria-label", like.title);
        };
        syncLike();
        item.onclick = event => {
          if (event.target.closest("button")) return;
          start();
        };
        item.onkeydown = event => {
          if (event.target !== item || !isActivationKey(event)) return;
          event.preventDefault();
          event.stopPropagation();
          start();
        };
        like.onclick = async event => {
          event.stopPropagation();
          if (like.disabled) return;
          const previous = liked;
          const next = !previous;
          liked = next;
          track.liked = next;
          syncLike();
          like.disabled = true;
          try {
            const result = await setTrackLiked(track.source_id, next);
            liked = Boolean(result.liked);
            track.liked = liked;
            syncLike();
          } catch (e) {
            liked = previous;
            track.liked = previous;
            syncLike();
            showToast(String(e?.message || e));
          } finally {
            like.disabled = false;
          }
        };
      });
      section.append(table);
      page.append(section);
    }
    if (Array.isArray(info.related) && info.related.length) {
      row(page, tr("Похожие исполнители", "Related artists"), info.related);
    }
    if (Array.isArray(info.albums) && info.albums.length) {
      row(page, tr("Альбомы", "Albums"), info.albums);
    }
    if (Array.isArray(info.singles) && info.singles.length) {
      row(page, tr("Синглы и EP", "Singles & EPs"), info.singles);
    }
    if (Array.isArray(info.playlists) && info.playlists.length) {
      row(page, tr("Плейлисты", "Playlists"), info.playlists);
    }
  }

  function search(q, signal) {
    const box = $("#catalog");
    box.replaceChildren();
    const results = document.createElement("div");
    const previous = JSON.parse(localStorage.getItem("soundtube.queries") || "[]");
    localStorage.setItem("soundtube.queries",JSON.stringify([q,...previous.filter(x => x !== q)].slice(0,10)));
    const matches = previous.filter(x => x !== q && x.toLowerCase().includes(q.toLowerCase()));
    for (const x of matches.slice(0,3)) button(box,x,() => { $("#search").value=x; updateSearch(true); });
    for (const [kind, title] of [["artists",tr("Исполнители","Artists")],["albums",tr("Альбомы","Albums")],
                                 ["playlists",tr("Плейлисты","Playlists")]]) {
      button(box, title, async () => {
        const items = await catalog(kind,q,signal);
        if (signal.aborted) return;
        results.replaceChildren();
        row(results,title,items);
      });
    }
    box.append(results);
  }

  async function recommend(parent, user, recent, popular, getRadio) {
    const sources = [];
    function add(rows, weight) {
      const seed = rows?.find(x => x.source === "youtube" && x.source_id);
      if (seed) sources.push([seed.source_id, weight]);
    }
    add(user.likes,35);
    add(recent,30);
    add(popular,15);
    if (user.playlists?.length) {
      const tracks = await catalog("saved",user.playlists[0].browse).catch(() => []);
      add(tracks,20);
    }
    if (!parent.isConnected) return;
    const scores = new Map();
    const seeds = new Map();
    for (const [id,w] of sources) seeds.set(id,(seeds.get(id)||0)+w);
    await Promise.all(Array.from(seeds,async ([id,w]) => {
      const list = await getRadio(id);
      list.forEach((x,i) => {
        if (seeds.has(x.source_id) || skips.has(x.id)) return;
        const score = (scores.get(x.id)?.score||0)+w/(i+2);
        scores.set(x.id,{...x,score});
      });
    }));
    const picks = [];
    for (const item of [...scores.values()].sort((a,b) => b.score-a.score)) {
      if (picks.slice(-9).filter(x => x.artist === item.artist).length < 2) picks.push(item);
    }
    if (!parent.isConnected) return;
    const items = picks.length ? picks : await catalog("charts","").catch(() => []);
    if (parent.isConnected) row(parent,tr("Для вас","For you"),items);
  }

  async function home() {
    const root = $("#home");
    const content = document.createElement("div");
    root.replaceChildren(content);
    const actions = $("#home-actions");
    actions.replaceChildren();
    const historyButton = button(actions,tr("История","History"),async () => {
      const tracks = await call("history");
      if (content.isConnected) detail(tr("История","History"), unique(tracks), true);
    });
    historyButton.title = historyButton.textContent;
    historyButton.insertAdjacentHTML("afterbegin", '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2"/></svg>');
    const hero = document.createElement("div");
    hero.className = "sound-hero";
    content.append(hero);
    soundUI.mount(hero);
    const refresh = button(hero, tr("Обновить подборки","Refresh mixes"), async () => {
      await call("refresh","POST");
      if (content.isConnected) home();
    });
    refresh.className = "hero-refresh";
    refresh.title = tr("Обновить рекомендации","Refresh recommendations");
    refresh.setAttribute("aria-label", refresh.title);
    refresh.prepend($("#library-refresh svg").cloneNode(true));
    const recent = document.createElement("div"), picks = document.createElement("div");
    const saved = document.createElement("div"), discover = document.createElement("div");
    content.append(recent,picks,saved,discover);
    const account = call("account").catch(() => ({connected:false}));
    const history = await call("history").catch(() => []);
    if (!content.isConnected) return;
    const top = unique(history);
    row(recent,tr("Недавно слушали","Recently played"), top.slice(0,20));
    const freq = new Map();
    for (const item of history) if (Date.now()/1000-item.at < 2592000) freq.set(item.id,(freq.get(item.id)||0)+1);
    const popular = top.filter(x => freq.has(x.id)).sort((a,b) => freq.get(b.id)-freq.get(a.id));
    row(saved,tr("Часто слушаете","On repeat"),popular.slice(0,20));
    const radios = new Map();
    function getRadio(id) {
      if (!radios.has(id)) radios.set(id,catalog("radio",id).catch(() => []));
      return radios.get(id);
    }
    const seed = top.find(x => x.source === "youtube" && x.source_id);
    if (seed) getRadio(seed.source_id);
    const load = (target,title,kind,q) => catalog(kind,q).then(items => {
      if (content.isConnected) row(target,title,items);
    }).catch(() => {});
    const user = await account;
    if (!content.isConnected) return;
    const profile = button(actions, user.connected ? (user.name || "YouTube Music") : tr("Войти в YouTube", "Sign in to YouTube"), async () => {
      if (user.connected) { switchView("settings"); return; }
      await tauriInvoke("youtube_session", {action: "login"});
      showToast(tr("Завершите вход в окне Google…", "Finish signing in in the Google sign-in window…"));
      await waitForLoginWindow(null);
      const current = await call("youtube-session").catch(() => ({connected: false}));
      if (current.connected) {
        await call("refresh", "POST").catch(() => {});
        home();
      } else {
        showToast(tr("Вход не выполнен.", "Sign-in was not completed."));
      }
    });
    if (user.connected) {
      profile.className = "yt-summary";
      const label = document.createElement("span");
      label.textContent = profile.textContent + " · ♥ " + (user.likes_count ?? user.likes.length).toLocaleString(state.lang);
      profile.replaceChildren(avatar(user), label);
      profile.title = label.textContent;
    }
    recommend(picks,user,top,popular,getRadio);
    if (user.connected) {
      row(saved,tr("Избранное","Liked songs"),user.likes);
      row(saved,tr("Ваши плейлисты","Your playlists"),user.playlists);
      if (user.likes.length) getRadio(user.likes[0].source_id).then(items => {
        if (content.isConnected) row(saved,tr("На основе лайков","Based on your likes"),items);
      });
    }
    const artists = new Map();
    for (const x of popular) {
      if (!x.artist) continue;
      const item = artists.get(x.artist) || {kind:"artist",title:x.artist,thumbnail:artworkUrl(x),count:0};
      item.count += freq.get(x.id);
      artists.set(x.artist,item);
    }
    row(discover,tr("Любимые исполнители","Favorite artists"),[...artists.values()].sort((a,b) => b.count-a.count));
    if (popular[0]?.artist) load(discover,tr("Откройте для себя","Discover"),"songs",popular[0].artist);
  }

  const skips = new Set();
  let last, position, listened, recorded;
  function tick() {
    const track = currentTrack();
    if (!track) return;
    const pos = playbackTime();
    if (last !== track || (recorded && pos < 1 && position > 2)) {
      if (last && last !== track && !recorded && listened < 10) skips.add(last.id);
      last = track; listened = 0; recorded = false; position = pos;
    }
    if (!audio.seeking && pos > position && pos-position < 1.5) listened += pos-position;
    position = pos;
    if (!recorded && listened >= Math.min(30,(playbackDuration() || 60)/2)) {
      recorded = true;
      skips.delete(track.id);
      call("history","POST",track).catch(e => showToast(e.message));
    }
  }
  function avatar(user) {
    const badge = document.createElement("span");
    badge.className = "yt-avatar";
    badge.textContent = (user.name || "YT").slice(0,1).toUpperCase();
    if (user.avatar?.startsWith("https://")) {
      const img = new Image();
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => img.remove();
      img.src = user.avatar;
      badge.append(img);
    }
    return badge;
  }

  let playerWindow = false;
  let selectedVideo = null;
  let playbackGeneration = 0;
  let windowOperation = Promise.resolve();
  const sessionAttempts = new Set();

  function playerCommand(video,action) {
    const invoke = () => tauriInvoke("youtube_music", {video,action});
    windowOperation = windowOperation.then(invoke,invoke);
    return windowOperation;
  }

  async function openMusic(video, action = "open") {
    if (video) {
      clearCrossfade();
      audio.pause();
    }
    if (action === "open") playerWindow = true;
    await playerCommand(video,action);
  }

  function resetPlayback() {
    playbackGeneration++;
    selectedVideo = null;
    $("#music-problem").hidden = true;
    if (playerWindow) {
      playerWindow = false;
      playerCommand(null,"close").catch(() => {});
    }
  }

  async function playbackError(track) {
    const video = track.source_id;
    if (selectedVideo === video) return;
    selectedVideo = video;
    const generation = playbackGeneration;
    const {problem} = await call("playback/" + encodeURIComponent(video)).catch(() => ({problem:"network"}));
    if (generation !== playbackGeneration || selectedVideo !== video || currentTrack()?.id !== track.id || !audio.error) return;
    const panel = $("#music-problem");
    panel.replaceChildren();
    const message = document.createElement("p");
    message.textContent = problem === "login"
      ? tr("YouTube просит подтвердить вход для воспроизведения. Войдите в окне входа Google.",
           "YouTube requires sign-in for playback. Sign in in the Google sign-in window.")
      : problem === "network" ? tr("Соединение прервано.","Connection interrupted.")
      : tr("Не удалось открыть аудиопоток YouTube.","YouTube audio unavailable.");
    panel.append(message);
    const option = (title,fn) => { button(panel,title,fn).className = "ghost"; };
    if (problem === "login") {
      option(tr("Войти в YouTube","Sign in to YouTube"), () => {
        sessionAttempts.delete(track.id);
        return ensurePlaybackSession(track);
      });
    }
    option("YouTube Music",() => openMusic(video));
    option(tr("В браузере","Open in browser"),() => openMusic(video,"browser"));
    option(tr("Повторить","Retry"),() => { sessionAttempts.delete(track.id); startTrack(track); });
    option(tr("Закрыть","Dismiss"),() => {panel.hidden=true; selectedVideo=null;});
    panel.hidden = false;
    if (problem === "login" && localStorage.getItem("soundtube.officialPlayer") !== "off" && !sessionAttempts.has(track.id)) {
      sessionAttempts.add(track.id);
      ensurePlaybackSession(track).catch(e => showToast(String(e.message || e)));
    }
  }

  async function ensurePlaybackSession(track) {
    const video = track.source_id;
    const status = await call("youtube-session").catch(() => ({connected:false}));
    if (status.connected) {
      try {
        showToast(tr("Обновляем сессию YouTube…","Refreshing YouTube session…"));
        await tauriInvoke("youtube_session", {action:"refresh"});
        startTrack(track);
        return;
      } catch (e) {
        showToast(String(e.message || e));
      }
    }
    await tauriInvoke("youtube_session", {action:"login"});
    showToast(tr("Завершите вход в окне входа Google…","Finish signing in in the Google sign-in window…"));
    for (let i = 0; i < 120; i++) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (selectedVideo !== video) return;
      const current = await call("youtube-session").catch(() => ({connected:false}));
      if (current.connected) {
        $("#music-problem").hidden = true;
        startTrack(track);
        return;
      }
      const win = await tauriInvoke("youtube_session", {action: "state"}).catch(() => null);
      if (win && !win.login_open && i >= 1) return;
    }
  }

  async function waitForLoginWindow(block) {
    for (let i = 0; i < 120; i++) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (block && !block.isConnected) return;
      const win = await tauriInvoke("youtube_session", {action: "state"}).catch(() => null);
      if (win && !win.login_open && i >= 1) return;
    }
  }

  async function renderSettings(card) {
    const profile = card.querySelector(".yt-profile");
    const actions = card.querySelector(".yt-actions");
    const message = card.querySelector(".yt-message");
    card.querySelector(".yt-playback")?.remove();
    let accountsBox = card.querySelector(".yt-accounts");
    if (!accountsBox) {
      accountsBox = document.createElement("div");
      accountsBox.className = "yt-accounts";
      message.before(accountsBox);
    }
    message.textContent = tr("Загрузка…", "Loading…");

    let session = {connected: false};
    try { session = await call("youtube-session"); } catch { session = {connected: false}; }
    let accounts = [];
    try { accounts = (await call("youtube-session/accounts")).accounts || []; } catch { accounts = []; }
    let user = {connected: false};
    if (session.connected) {
      const library = await call("account").catch(() => null);
      user = library && library.connected ? library : {
        connected: true, name: session.name, avatar: session.avatar,
        likes: [], likes_count: 0, playlists: []
      };
      user.avatar = user.avatar || session.avatar;
      user.name = user.name || session.name;
    }
    if (!card.isConnected) return;

    profile.replaceChildren();
    actions.replaceChildren();
    accountsBox.replaceChildren();
    const control = (title, fn, primary = false) => {
      const b = button(actions, title, async () => {
        try { await fn(); } catch (e) { showToast(String(e.message || e)); }
      });
      b.className = primary ? "primary" : "ghost";
      return b;
    };

    async function login(addAccount = false) {
      message.textContent = tr("Завершите вход в открытом окне Google…", "Finish signing in in the opened Google window…");
      await tauriInvoke("youtube_session", {action: "login", addAccount});
      await waitForLoginWindow(card);
      await call("refresh", "POST").catch(() => {});
      await renderSettings(card);
      if (!addAccount) {
        const current = await call("youtube-session").catch(() => ({connected: false}));
        if (!current.connected) showToast(tr("Вход не завершён.", "Sign-in was not completed."));
      }
    }

    if (user.connected) {
      const text = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = user.name || tr("Аккаунт YouTube", "YouTube account");
      const count = document.createElement("div");
      count.className = "yt-likes";
      count.textContent = tr("♥ Любимые треки · ", "♥ Liked songs · ") +
        (user.likes_count ?? (user.likes || []).length).toLocaleString(state.lang);
      text.append(name, count);
      profile.append(avatar(user), text);
      message.textContent = tr("Один вход: лайки, плейлисты, загруженные треки, аватарка и воспроизведение используют эту сессию.",
        "One sign-in: liked songs, playlists, uploads, avatar and playback all use this session.");
      if (user.library_error) {
        message.textContent += " " + tr("Не удалось обновить медиатеку — нажмите «Обновить».", "Could not refresh the library — press Refresh.");
      }
      control(tr("Обновить", "Refresh"), async () => {
        message.textContent = tr("Обновляем…", "Refreshing…");
        await call("refresh", "POST").catch(() => {});
        await tauriInvoke("youtube_session", {action: "refresh"}).catch(e => showToast(String(e.message || e)));
        await renderSettings(card);
      });
      control(tr("Добавить аккаунт", "Add account"), () => login(true));
      control(tr("Выйти", "Sign out"), async () => {
        await tauriInvoke("youtube_session", {action: "logout"}).catch(e => showToast(String(e.message || e)));
        if (soundWave.active || soundWave.loading) resetNowPlaying();
        await call("refresh", "POST").catch(() => {});
        await renderSettings(card);
      });
    } else {
      profile.textContent = tr("Войдите в YouTube один раз — лайки, аватарка, плейлисты, загруженные треки и воспроизведение подтянутся автоматически.",
        "Sign in to YouTube once — likes, avatar, playlists, uploads and playback will be pulled automatically.");
      message.textContent = accounts.length
        ? tr("Или войдите в сохранённый аккаунт ниже.", "Or sign in to a saved account below.")
        : "";
      control(tr("Войти в YouTube", "Sign in to YouTube"), () => login(false), true);
    }
    control(tr("Открыть YouTube Music", "Open YouTube Music"), () => openMusic(null));

    let autoLabel = card.querySelector(".yt-account-auto");
    if (!autoLabel) {
      autoLabel = document.createElement("label");
      autoLabel.className = "yt-account-auto";
      const auto = document.createElement("input");
      auto.type = "checkbox";
      auto.onchange = () => localStorage.setItem("soundtube.officialPlayer", auto.checked ? "on" : "off");
      autoLabel.append(auto, tr(" Автоматически входить или обновлять сессию, если YouTube требует вход",
        " Automatically sign in or refresh the session when YouTube requires sign-in"));
      card.append(autoLabel);
    }
    autoLabel.querySelector("input").checked = localStorage.getItem("soundtube.officialPlayer") !== "off";
    actions.after(autoLabel);

    for (const account of accounts) {
      const row = document.createElement("div");
      row.className = "yt-account-row";
      const name = document.createElement("span");
      name.textContent = (account.name || account.handle || tr("Аккаунт YouTube", "YouTube account")) +
        (account.active ? tr(" · активный", " · active") : "");
      row.append(name);
      if (!account.active) {
        const switchBtn = document.createElement("button");
        switchBtn.type = "button";
        switchBtn.className = "ghost";
        switchBtn.textContent = tr("Войти", "Sign in");
        switchBtn.onclick = async () => {
          switchBtn.disabled = true;
          try {
            await call("youtube-session/accounts/switch", "POST", {id: account.id});
            if (soundWave.active || soundWave.loading) resetNowPlaying();
            await call("refresh", "POST").catch(() => {});
            await renderSettings(card);
          } catch (e) {
            showToast(String(e.message || e));
            switchBtn.disabled = false;
          }
        };
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "ghost";
        removeBtn.textContent = tr("Удалить", "Remove");
        removeBtn.onclick = async () => {
          removeBtn.disabled = true;
          try {
            await call("youtube-session/accounts/" + encodeURIComponent(account.id), "DELETE");
            await renderSettings(card);
          } catch (e) {
            showToast(String(e.message || e));
            removeBtn.disabled = false;
          }
        };
        row.append(switchBtn, removeBtn);
      }
      accountsBox.append(row);
    }
  }

  let settingsBusy = false;
  async function settings(action = "load") {
    if (!enabled || settingsBusy) return;
    settingsBusy = true;
    try {
      const card = $("#yt-account");
      if (!card) return;
      card.hidden = false;
      if (action === "refresh") await call("refresh", "POST").catch(() => {});
      await renderSettings(card);
    } finally {
      settingsBusy = false;
    }
  }

  let libraryToken = 0;
  let libraryLikes = [];
  let libraryLikesCount = 0;
  let libraryExpanded = false;
  let libraryLikesSection = null;
  let queuingLikes = false;
  const LIBRARY_LIKES_CHUNK = 8;
  const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>';
  const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" class="filled"><path d="M7 4v16l13-8z"/></svg>';
  const SAVED_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 6"/></svg>';

  function libraryArt(tag, className, src, fallback) {
    const box = document.createElement(tag);
    box.className = className;
    box.textContent = fallback || "";
    if (typeof src === "string" && (src.startsWith("https://") || src.startsWith("/"))) {
      const img = new Image();
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => { img.onerror = null; img.remove(); };
      img.src = src;
      box.append(img);
    }
    return box;
  }

  function libraryHint(parent, text) {
    const hint = document.createElement("p");
    hint.className = "library-empty";
    hint.textContent = text;
    parent.append(hint);
  }

  function librarySection(title) {
    const section = document.createElement("section");
    section.className = "library-section";
    const head = document.createElement("div");
    head.className = "library-section-head";
    const heading = document.createElement("h2");
    heading.className = "library-section-title";
    const label = document.createElement("span");
    label.textContent = title;
    heading.append(label);
    head.append(heading);
    section.append(head);
    return {section, head, heading};
  }

  function renderLibraryArtists(box, artists) {
    const {section} = librarySection(tr("Мои исполнители", "My artists"));
    const list = document.createElement("div");
    list.className = "library-row library-artists-row";
    for (const artist of artists) {
      if (!artist || typeof artist.browse !== "string" || !artist.browse) continue;
      const name = artist.title || tr("Исполнитель", "Artist");
      const card = document.createElement("button");
      card.type = "button";
      card.className = "library-artist-card";
      card.title = name;
      const letter = String(name).trim().slice(0, 1).toUpperCase() || "?";
      card.append(libraryArt("span", "library-artist-avatar", artist.thumbnail, letter));
      const title = document.createElement("span");
      title.className = "library-artist-name";
      title.textContent = name;
      const subs = document.createElement("span");
      subs.className = "library-artist-subs";
      subs.textContent = artist.subscribers || "";
      card.append(title, subs);
      card.onclick = () => Promise.resolve().then(() => openArtist(artist.browse)).catch(e => showToast(String(e?.message || e)));
      list.append(card);
    }
    if (list.childElementCount) section.append(list);
    else libraryHint(section, tr("Подпишитесь на исполнителя — он появится здесь", "Subscribe to artists and they will appear here"));
    box.append(section);
  }

  function paintLikesSection(section) {
    section.replaceChildren();
    const head = document.createElement("div");
    head.className = "library-section-head";
    const heading = document.createElement("h2");
    heading.className = "library-section-title";
    const label = document.createElement("span");
    label.textContent = tr("Понравившиеся треки", "Liked songs");
    const count = document.createElement("span");
    count.className = "library-section-count";
    count.textContent = Math.max(0, libraryLikesCount).toLocaleString(state.lang);
    heading.append(label, count);
    head.append(heading);
    section.append(head);
    if (!libraryLikes.length) {
      libraryHint(section, tr("Нравится треки — они появятся здесь", "Like songs and they will appear here"));
      return;
    }
    const actions = document.createElement("div");
    actions.className = "library-section-actions library-liked-actions";

    const likedTracks = () => {
      const seen = new Set();
      return libraryLikes.filter((track) => {
        if (!track || typeof track.source_url !== "string" || !track.source_url) return false;
        if (seen.has(track.source_url)) return false;
        seen.add(track.source_url);
        return true;
      });
    };
    const likedDownloadState = () => {
      const tracks = likedTracks();
      const downloaded = new Set(
        (state.tracks || []).map((track) => track && track.source_url).filter(Boolean),
      );
      const saved = state.libraryLoaded && tracks.length > 0 &&
        tracks.every((track) => downloaded.has(track.source_url));
      return { tracks, saved, disabled: !tracks.length || queuingLikes || saved };
    };

    const downloadLiked = document.createElement("button");
    downloadLiked.type = "button";
    downloadLiked.className = "library-action is-round library-liked-download";
    const syncDownloadLiked = () => {
      const { saved, disabled } = likedDownloadState();
      downloadLiked.disabled = disabled;
      downloadLiked.innerHTML = saved ? SAVED_ICON : DOWNLOAD_ICON;
      const label = saved
        ? tr("Все понравившиеся треки скачаны", "All liked songs are downloaded")
        : tr("Скачать понравившиеся треки", "Download liked songs");
      downloadLiked.title = label;
      downloadLiked.setAttribute("aria-label", label);
    };
    syncDownloadLiked();
    downloadLiked.onclick = async () => {
      if (downloadLiked.disabled || queuingLikes) return;
      const { tracks } = likedDownloadState();
      if (!tracks.length) return;
      queuingLikes = true;
      syncDownloadLiked();
      try {
        const result = await api("/api/sync/import", {
          method: "POST",
          body: JSON.stringify({
            version: 1,
            tracks: tracks.map((track) => ({
              url: track.source_url,
              title: track.title || "",
              artist: track.artist || "",
              platform: track.source === "soundcloud" ? "soundcloud" : "youtube",
            })),
            playlists: [],
          }),
        });
        const queued = Number(result?.tracks_queued) || 0;
        showToast(queued > 0
          ? tr(`В очередь добавлено: ${queued}`, `Queued: ${queued}`)
          : tr("Треки уже скачаны или в очереди", "Already downloaded or queued"));
        if (result?.job_id && typeof loadJobs === "function") loadJobs(true).catch(() => {});
      } catch (error) {
        showToast(String(error?.message || error));
      } finally {
        queuingLikes = false;
        if (downloadLiked.isConnected) syncDownloadLiked();
      }
    };

    const playAll = document.createElement("button");
    playAll.type = "button";
    playAll.className = "library-action is-round library-liked-play";
    playAll.innerHTML = PLAY_ICON;
    const playLabel = tr("Играть всё", "Play all");
    playAll.title = playLabel;
    playAll.setAttribute("aria-label", playLabel);
    playAll.onclick = () => {
      const list = libraryLikes;
      if (list.length) playFromList(list[0].id, list);
    };
    actions.append(downloadLiked, playAll);
    if (libraryLikes.length > LIBRARY_LIKES_CHUNK) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "library-action library-likes-toggle";
      toggle.textContent = libraryExpanded
        ? tr("Свернуть", "Collapse")
        : tr("Показать все", "Show all") + " (" + libraryLikes.length + ")";
      toggle.setAttribute("aria-expanded", String(libraryExpanded));
      toggle.onclick = () => {
        libraryExpanded = !libraryExpanded;
        paintLikesSection(section);
        section.querySelector(".library-likes-toggle")?.focus();
      };
      actions.append(toggle);
    }
    head.append(actions);

    const list = libraryLikes;
    const visible = libraryExpanded ? list : list.slice(0, LIBRARY_LIKES_CHUNK);
    const likedTitle = () => tr("Убрать из любимых", "Remove from liked");
    const unlikedTitle = () => tr("Нравится", "Like");
    const table = document.createElement("div");
    table.className = "track-table";
    const rows = visible.map((track, index) => {
      const action = `<button type="button" class="row-action track-like is-liked" aria-pressed="true" title="${esc(likedTitle())}" aria-label="${esc(likedTitle())}">♥</button>`;
      return trackRowMarkup(track, index, {
        attrs: `data-id="${esc(track.id)}"`,
        duration: formatTime(track.duration),
        actions: action,
      });
    }).join("");
    table.innerHTML = trackTableHead() + `<div class="${trackListClass()}">${rows}</div>`;
    const items = [...table.querySelectorAll(".track-row")];
    items.forEach((item, index) => {
      const track = visible[index];
      if (!track) return;
      const start = () => playFromList(track.id, list);
      const like = item.querySelector(".track-like");
      let liked = true;
      const syncLike = () => {
        like.textContent = liked ? "♥" : "♡";
        like.classList.toggle("is-liked", liked);
        like.setAttribute("aria-pressed", String(liked));
        like.title = liked ? likedTitle() : unlikedTitle();
        like.setAttribute("aria-label", like.title);
      };
      syncLike();
      item.onclick = event => { if (!event.target.closest("button")) start(); };
      item.onkeydown = event => {
        if (event.target !== item || !isActivationKey(event)) return;
        event.preventDefault();
        event.stopPropagation();
        start();
      };
      like.onclick = async event => {
        event.stopPropagation();
        if (like.disabled) return;
        const previous = liked;
        liked = !previous;
        syncLike();
        like.disabled = true;
        try {
          const result = await setTrackLiked(track.source_id, liked);
          const confirmed = Boolean(result && result.liked);
          if (!liked && !confirmed) {
            const removed = libraryLikes.some(x => x.id === track.id);
            libraryLikes = libraryLikes.filter(x => x.id !== track.id);
            if (removed) libraryLikesCount = Math.max(0, libraryLikesCount - 1);
            if (libraryLikes.length <= LIBRARY_LIKES_CHUNK) libraryExpanded = false;
            if (libraryLikesSection?.isConnected) paintLikesSection(libraryLikesSection);
            return;
          }
          liked = previous;
          syncLike();
          like.disabled = false;
        } catch (e) {
          liked = previous;
          syncLike();
          like.disabled = false;
          showToast(String(e?.message || e));
        }
      };
    });
    section.append(table);
  }

  function renderLibraryPlaylists(box, playlists) {
    const {section} = librarySection(tr("Плейлисты", "Playlists"));
    const items = (Array.isArray(playlists) ? playlists : []).filter(p =>
      p && typeof p.browse === "string" && p.browse && p.browse !== "LM");
    if (!items.length) {
      libraryHint(section, tr("Плейлисты из YouTube Music появятся здесь", "YouTube Music playlists will appear here"));
      box.append(section);
      return;
    }
    const list = document.createElement("div");
    list.className = "library-row library-playlists-row";
    for (const playlist of items) {
      const title = playlist.title || tr("Плейлист", "Playlist");
      const card = document.createElement("button");
      card.type = "button";
      card.className = "library-playlist-card";
      card.title = title;
      card.append(libraryArt("span", "library-playlist-cover", playlist.thumbnail, "♫"));
      const caption = document.createElement("span");
      caption.className = "library-playlist-title";
      caption.textContent = title;
      card.append(caption);
      card.onclick = () => Promise.resolve().then(async () => {
        const tracks = await catalog("saved", playlist.browse);
        if (box.isConnected && state.view === "library") detail(title, tracks);
      }).catch(e => showToast(String(e?.message || e)));
      list.append(card);
    }
    section.append(list);
    box.append(section);
  }

  function renderLibraryConnected(box, user, artists) {
    box.replaceChildren();
    libraryLikes = Array.isArray(user.likes) ? user.likes.slice() : [];
    libraryLikesCount = typeof user.likes_count === "number" && Number.isFinite(user.likes_count)
      ? user.likes_count
      : libraryLikes.length;
    renderLibraryArtists(box, Array.isArray(artists) ? artists : []);
    const likes = document.createElement("section");
    likes.className = "library-section";
    libraryLikesSection = likes;
    paintLikesSection(likes);
    box.append(likes);
    renderLibraryPlaylists(box, user.playlists);
  }

  function renderLibraryLoading(box) {
    box.replaceChildren();
    const status = document.createElement("p");
    status.className = "library-status";
    status.setAttribute("role", "status");
    status.textContent = tr("Загрузка библиотеки…", "Loading library…");
    box.append(status);
  }

  function renderLibraryError(box) {
    box.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "library-signin";
    const text = document.createElement("p");
    text.className = "library-signin-text";
    text.textContent = tr("Не удалось загрузить библиотеку YouTube Music.", "Could not load the YouTube Music library.");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "library-action library-retry-btn";
    retry.textContent = tr("Повторить", "Retry");
    retry.onclick = () => { retry.disabled = true; library(); };
    wrap.append(text, retry);
    box.append(wrap);
  }

  function renderLibraryDisconnected(box) {
    box.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "library-signin";
    const text = document.createElement("p");
    text.className = "library-signin-text";
    text.textContent = tr(
      "Войдите в YouTube один раз — исполнители, любимые треки и плейлисты подтянутся автоматически.",
      "Sign in to YouTube once — artists, liked songs and playlists will be pulled automatically."
    );
    const signIn = document.createElement("button");
    signIn.type = "button";
    signIn.className = "library-action is-primary library-signin-btn";
    signIn.textContent = tr("Войти в YouTube", "Sign in to YouTube");
    signIn.onclick = async () => {
      if (signIn.disabled) return;
      signIn.disabled = true;
      try {
        await tauriInvoke("youtube_session", {action: "login"});
        showToast(tr("Завершите вход в окне Google…", "Finish signing in in the Google sign-in window…"));
        await waitForLoginWindow(null);
        const current = await call("youtube-session").catch(() => ({connected: false}));
        if (current.connected) {
          await call("refresh", "POST").catch(() => {});
          await library();
        } else {
          showToast(tr("Вход не выполнен.", "Sign-in was not completed."));
          signIn.disabled = false;
        }
      } catch (e) {
        showToast(String(e?.message || e));
        signIn.disabled = false;
      }
    };
    wrap.append(text, signIn);
    box.append(wrap);
  }

  async function library() {
    if (!enabled) return;
    const box = $("#library-sections");
    if (!box) return;
    const token = ++libraryToken;
    renderLibraryLoading(box);
    let user;
    try {
      user = await call("account");
    } catch (e) {
      if (token !== libraryToken || !box.isConnected) return;
      renderLibraryError(box);
      return;
    }
    if (token !== libraryToken || !box.isConnected) return;
    if (!user || !user.connected) {
      renderLibraryDisconnected(box);
      return;
    }
    const subscriptions = await call("subscriptions").catch(() => ({artists: []}));
    if (token !== libraryToken || !box.isConnected) return;
    const artists = subscriptions && Array.isArray(subscriptions.artists) ? subscriptions.artists : [];
    renderLibraryConnected(box, user, artists);
  }

  function init() {
    if (!enabled) return;
    const library = document.querySelector('[data-view="library"]');
    const nav = library.cloneNode(true);
    nav.dataset.view = "home";
    nav.querySelector("path").setAttribute("d","M3 10 12 3 21 10V21H15V14H9V21H3Z");
    nav.querySelector("span").removeAttribute("data-i18n");
    nav.querySelector("span").textContent = tr("Главная","Home");
    library.before(nav);
  }
  return {enabled,init,home,search,catalog,tick,radio,enqueue,settings,resetPlayback,playbackError,library,openArtist,openArtistByName,lookupArtist};
})();
