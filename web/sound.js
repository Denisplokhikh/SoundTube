/* =========================================================
   SoundTube — персональная волна.
   UI-слой: читает soundWave/state только после mount()/sync().
   ========================================================= */

const soundUI = (() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const MODES = ["familiar", "balanced", "new"];

  const TEXTS = {
    region: ["Персональная волна", "Personal wave"],
    brand: ["Персональная волна", "Personal wave"],
    modesLabel: ["Режим рекомендаций", "Recommendation mode"],
    modeFamiliar: ["Больше знакомого", "More familiar"],
    modeBalanced: ["Баланс", "Balanced"],
    modeNew: ["Больше нового", "More new"],
    listen: ["Слушать", "Listen"],
    pause: ["Пауза", "Pause"],
    resume: ["Продолжить", "Resume"],
    like: ["Больше такого", "More like this"],
    dislike: ["Не рекомендовать", "Don't recommend"],
    hidden: ["Скрытые", "Hidden"],
    idle: ["Музыка, которая подстраивается под вас", "Music that adapts to you"],
    loading: ["Подбираем музыку…", "Tuning your wave…"],
    emptyTitle: ["Волна пока не собрана", "Your wave isn't ready yet"],
    emptyText: [
      "Найдите пару треков — волна подстроится под ваш вкус.",
      "Find a few tracks and your wave will adapt to your taste.",
    ],
    find: ["Найти музыку", "Find music"],
    errorTitle: ["Не удалось собрать волну", "Couldn't build your wave"],
    errorText: ["Попробуйте ещё раз.", "Give it another try."],
    retry: ["Повторить", "Try again"],
    offlineTitle: ["Нет подключения", "You're offline"],
    offlineText: [
      "Волна вернётся, когда появится сеть.",
      "Your wave will come back when you're back online.",
    ],
    dialogTitle: ["Скрытые треки", "Hidden tracks"],
    close: ["Закрыть", "Close"],
    dialogLoading: ["Загружаем…", "Loading…"],
    dialogEmpty: ["Пока ничего не скрыто", "Nothing hidden yet"],
    dialogError: ["Не удалось загрузить список", "Couldn't load the list"],
    restore: ["Вернуть", "Restore"],
    restoreError: [
      "Не получилось вернуть трек. Попробуйте ещё раз.",
      "Couldn't restore the track. Try again.",
    ],
    actionError: ["Не получилось. Попробуйте ещё раз.", "Something went wrong. Try again."],
  };

  const REASONS = {
    local: ["Из вашей библиотеки", "From your library"],
    liked: ["На основе лайков", "Based on your likes"],
    similar: ["Похоже на вашу музыку", "Similar to your music"],
    artist: ["Любимый исполнитель", "An artist you like"],
    discovery: ["Новое для вас", "New for you"],
    replay: ["Стоит переслушать", "Worth another listen"],
    session: ["Из недавних прослушиваний", "From recent listening"],
    playlist: ["Из вашего плейлиста", "From your playlist"],
  };

  const ICONS = {
    wave: [
      ["path", { d: "M2.5 12h2.1l2-5.5 3.2 11 3.3-13 2.9 12.2 1.9-4.7h3.6" }],
    ],
    play: [
      ["path", { d: "M8 5.2v13.6L19 12 8 5.2z" }],
    ],
    pause: [
      ["path", { d: "M9 5.5v13M15 5.5v13", "stroke-width": "2.4" }],
    ],
    sparkle: [
      ["path", { d: "M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9L12 3.5z" }],
      ["path", { d: "M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" }],
    ],
    heartPlus: [
      [
        "path",
        {
          d: "M20.7 5.2a5.2 5.2 0 0 0-7.4 0L12 6.5l-1.3-1.3a5.2 5.2 0 0 0-7.4 7.4L12 21l8.7-8.4a5.2 5.2 0 0 0 0-7.4z",
        },
      ],
      ["path", { d: "M12 9.2v5.6M9.2 12h5.6" }],
    ],
    ban: [
      ["circle", { cx: "12", cy: "12", r: "8.5" }],
      ["path", { d: "M6 6l12 12" }],
    ],
    eyeOff: [
      ["path", { d: "M3 3l18 18" }],
      ["path", { d: "M10.6 10.6a2 2 0 0 0 2.8 2.8" }],
      ["path", { d: "M9.9 4.2A10.7 10.7 0 0 1 12 4c5 0 9 4.5 10 8a12.2 12.2 0 0 1-2.4 4.3" }],
      ["path", { d: "M6.4 6.4A12.5 12.5 0 0 0 2 12c1 3.5 5 8 10 8 1.5 0 3-.4 4.3-1.1" }],
    ],
    search: [
      ["circle", { cx: "11", cy: "11", r: "7" }],
      ["path", { d: "M20 20l-3.5-3.5" }],
    ],
    refresh: [
      ["path", { d: "M20 12a8 8 0 1 1-2.3-5.7" }],
      ["path", { d: "M20 4v5h-5" }],
    ],
    alert: [
      ["circle", { cx: "12", cy: "12", r: "8.5" }],
      ["path", { d: "M12 7.8v5M12 16.2h.01", "stroke-width": "2" }],
    ],
    offline: [
      ["path", { d: "M3 3l18 18" }],
      ["path", { d: "M8.5 16.5a5 5 0 0 1 7 0" }],
      ["path", { d: "M5 12.5a10 10 0 0 1 3.5-2.3" }],
      ["path", { d: "M19 12.5a10 10 0 0 0-6.9-2.4" }],
      ["path", { d: "M2 9a15 15 0 0 1 3.7-2.5" }],
      ["path", { d: "M22 9a15 15 0 0 0-10.6-4" }],
    ],
    music: [
      ["path", { d: "M9 18V5l10-2v13" }],
      ["circle", { cx: "6.5", cy: "18", r: "2.5" }],
      ["circle", { cx: "16.5", cy: "16", r: "2.5" }],
    ],
    close: [
      ["path", { d: "M6 6l12 12M18 6L6 18" }],
    ],
    restore: [
      ["path", { d: "M3.5 12a8.5 8.5 0 1 0 2.8-6.4" }],
      ["path", { d: "M3.5 4.5v5h5" }],
    ],
  };

  let mounted = false;
  let heroEl = null;
  let rootEl = null;
  let els = null;
  let stageKind = "idle";
  let dialogState = null;

  function phrase(pair) {
    if (!pair) return "";
    return state.lang === "en" ? pair[1] : pair[0];
  }

  function txt(key) {
    return phrase(TEXTS[key]);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function makeIcon(name, className) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    if (className) svg.setAttribute("class", className);
    const shapes = ICONS[name] || [];
    for (const [tag, attrs] of shapes) {
      const shape = document.createElementNS(SVG_NS, tag);
      for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
      svg.append(shape);
    }
    return svg;
  }

  function setText(node, value) {
    const next = value === undefined || value === null ? "" : String(value);
    if (node.textContent !== next) node.textContent = next;
  }

  function setHidden(node, hidden) {
    const next = !!hidden;
    if (node.hidden !== next) node.hidden = next;
  }

  function setDisabled(node, disabled) {
    const next = !!disabled;
    if (node.disabled !== next) node.disabled = next;
  }

  function setPressed(node, pressed) {
    const next = pressed ? "true" : "false";
    if (node.getAttribute("aria-pressed") !== next) node.setAttribute("aria-pressed", next);
    node.classList.toggle("is-selected", !!pressed);
  }

  function setGlyph(container, glyph) {
    if (container.dataset.glyph === glyph) return;
    container.dataset.glyph = glyph;
    if (glyph === "spinner") {
      const spinner = el("span", "sw-spinner");
      spinner.setAttribute("aria-hidden", "true");
      container.replaceChildren(spinner);
    } else {
      container.replaceChildren(makeIcon(glyph));
    }
  }

  function safeFocus(node) {
    if (!node || typeof node.focus !== "function") return;
    try {
      node.focus({ preventScroll: true });
    } catch {
      try { node.focus(); } catch {}
    }
  }

  function notify(message) {
    if (typeof showToast !== "function") return;
    try { showToast(message); } catch {}
  }

  function invokeWave(action) {
    const fail = () => notify(txt("actionError"));
    try {
      const result = action();
      if (result && typeof result.then === "function") result.then(undefined, fail);
    } catch {
      fail();
    }
  }

  function focusSearch() {
    const input =
      document.getElementById("search") ||
      document.querySelector('input[type="search"]');
    if (!input) return;
    safeFocus(input);
    if (typeof input.select === "function") {
      try { input.select(); } catch {}
    }
  }

  /* ---------- построение разметки ---------- */

  function build() {
    const root = el("div", "sw");
    root.setAttribute("role", "region");

    const head = el("div", "sw-head");
    const brand = el("div", "sw-brand");
    const eyebrow = el("span", "sw-eyebrow");
    const eq = el("span", "sw-eq");
    eq.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 4; i += 1) eq.append(el("span", "sw-eq-bar"));
    brand.append(makeIcon("wave"), eyebrow, eq);
    head.append(brand);

    const stage = el("div", "sw-stage");
    stage.setAttribute("aria-live", "polite");

    const reason = el("div", "sw-reason");
    const reasonText = el("span", "sw-reason-text");
    reason.append(makeIcon("sparkle"), reasonText);

    const trackWrap = el("div", "sw-track");
    const title = el("h2", "sw-title");
    const artist = el("p", "sw-artist");
    trackWrap.append(title, artist);

    const stateBox = el("div", "sw-state");
    const stateIcon = el("span", "sw-state-icon");
    stateIcon.setAttribute("aria-hidden", "true");
    const stateCopy = el("div", "sw-state-copy");
    const stateTitle = el("p", "sw-state-title");
    const stateText = el("p", "sw-state-text");
    const stateAction = el("button", "sw-control sw-state-action");
    stateAction.type = "button";
    const stateActionIcon = el("span", "sw-state-action-icon");
    stateActionIcon.setAttribute("aria-hidden", "true");
    const stateActionLabel = el("span", "sw-state-action-label");
    stateAction.append(stateActionIcon, stateActionLabel);
    stateCopy.append(stateTitle, stateText, stateAction);
    stateBox.append(stateIcon, stateCopy);

    stage.append(reason, trackWrap, stateBox);

    const controls = el("div", "sw-controls");
    const primaryRow = el("div", "sw-primary-row");

    const playBtn = el("button", "sw-control sw-play");
    playBtn.type = "button";
    const playGlyph = el("span", "sw-play-glyph");
    const playIcon = makeIcon("play", "sw-i-play");
    const pauseIcon = makeIcon("pause", "sw-i-pause");
    const playSpinner = el("span", "sw-spinner sw-play-spinner");
    playSpinner.setAttribute("aria-hidden", "true");
    playGlyph.append(playIcon, pauseIcon, playSpinner);
    const playLabel = el("span", "sw-play-label");
    playBtn.append(playGlyph, playLabel);

    const modes = el("div", "sw-modes");
    modes.setAttribute("role", "group");
    const modeBtns = {};
    for (const mode of MODES) {
      const btn = el("button", "sw-control sw-mode");
      btn.type = "button";
      btn.dataset.mode = mode;
      const label = el("span", "sw-mode-label");
      btn.append(label);
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        if (soundWave.mode === mode) return;
        invokeWave(() => soundWave.setMode(mode));
      });
      modeBtns[mode] = { btn, label };
      modes.append(btn);
    }

    primaryRow.append(playBtn, modes);

    const actions = el("div", "sw-actions");
    const rateGroup = el("div", "sw-rate");

    const likeBtn = el("button", "sw-control sw-rate-btn sw-like");
    likeBtn.type = "button";
    const likeLabel = el("span", "sw-rate-label");
    likeBtn.append(makeIcon("heartPlus"), likeLabel);

    const dislikeBtn = el("button", "sw-control sw-rate-btn sw-dislike");
    dislikeBtn.type = "button";
    const dislikeLabel = el("span", "sw-rate-label");
    dislikeBtn.append(makeIcon("ban"), dislikeLabel);

    rateGroup.append(likeBtn, dislikeBtn);

    const hiddenBtn = el("button", "sw-control sw-hidden-link");
    hiddenBtn.type = "button";
    hiddenBtn.setAttribute("aria-haspopup", "dialog");
    const hiddenLabel = el("span", "sw-hidden-label");
    hiddenBtn.append(makeIcon("eyeOff"), hiddenLabel);

    actions.append(rateGroup, hiddenBtn);
    controls.append(primaryRow, actions);
    root.append(head, stage, controls);

    playBtn.addEventListener("click", () => {
      if (playBtn.disabled) return;
      invokeWave(() => soundWave.toggle());
    });

    stateAction.addEventListener("click", () => {
      if (stageKind === "empty") focusSearch();
      else if (stageKind === "error") invokeWave(() => soundWave.toggle());
    });

    likeBtn.addEventListener("click", () => {
      if (likeBtn.disabled) return;
      const track = currentTrack();
      if (!track) return;
      invokeWave(() => soundWave.rate(track.rating === 1 ? 0 : 1));
    });

    dislikeBtn.addEventListener("click", () => {
      if (dislikeBtn.disabled) return;
      const track = currentTrack();
      if (!track) return;
      invokeWave(() => soundWave.rate(-1));
    });

    hiddenBtn.addEventListener("click", () => openHiddenDialog(hiddenBtn));

    return {
      root,
      els: {
        eyebrow,
        eq,
        stage,
        reason,
        reasonText,
        trackWrap,
        title,
        artist,
        stateBox,
        stateIcon,
        stateTitle,
        stateText,
        stateAction,
        stateActionIcon,
        stateActionLabel,
        playBtn,
        playGlyph,
        playIcon,
        pauseIcon,
        playSpinner,
        playLabel,
        modes,
        modeBtns,
        rateGroup,
        likeBtn,
        likeLabel,
        dislikeBtn,
        dislikeLabel,
        hiddenBtn,
        hiddenLabel,
      },
    };
  }

  /* ---------- скрытые треки ---------- */

  function syncDialogChrome(ds) {
    setText(ds.title, txt("dialogTitle"));
    const closeLabel = txt("close");
    if (ds.closeBtn.getAttribute("aria-label") !== closeLabel) {
      ds.closeBtn.setAttribute("aria-label", closeLabel);
    }
    if (ds.closeBtn.title !== closeLabel) ds.closeBtn.title = closeLabel;
  }

  function dismissDialog(restoreFocus = false) {
    const ds = dialogState;
    if (!ds) return;
    dialogState = null;
    ds.token += 1;
    if (!restoreFocus) ds.trigger = null;
    const d = ds.dialog;
    if (typeof d.close === "function" && d.open) {
      try {
        d.close();
        return;
      } catch {}
    }
    if (d.isConnected) d.remove();
    const back = ds.trigger;
    ds.trigger = null;
    if (restoreFocus && back && back.isConnected && !back.disabled) safeFocus(back);
  }

  function renderDialogState(ds, kind) {
    ds.kind = kind;
    ds.rows = [];
    const wrap = el("div", "sw-dialog-state");

    if (kind === "loading") {
      wrap.setAttribute("role", "status");
      const icon = el("span", "sw-dialog-state-icon");
      icon.setAttribute("aria-hidden", "true");
      setGlyph(icon, "spinner");
      wrap.append(icon, el("p", "sw-dialog-state-title", txt("dialogLoading")));
    } else if (kind === "empty") {
      const icon = el("span", "sw-dialog-state-icon");
      icon.setAttribute("aria-hidden", "true");
      icon.append(makeIcon("eyeOff"));
      wrap.append(icon, el("p", "sw-dialog-state-title", txt("dialogEmpty")));
    } else if (kind === "error") {
      const icon = el("span", "sw-dialog-state-icon");
      icon.setAttribute("aria-hidden", "true");
      icon.append(makeIcon("alert"));
      const retry = el("button", "sw-dialog-retry");
      retry.type = "button";
      retry.append(makeIcon("refresh"), el("span", "", txt("retry")));
      retry.addEventListener("click", () => loadHiddenList(ds));
      wrap.append(icon, el("p", "sw-dialog-state-title", txt("dialogError")), retry);
    }

    ds.body.replaceChildren(wrap);
  }

  function renderHiddenList(ds, items) {
    ds.kind = "list";
    ds.rows = [];
    const list = el("div", "sw-hidden-list");
    const restoreText = txt("restore");

    for (const item of items) {
      const row = el("div", "sw-hidden-row");
      const meta = el("div", "sw-hidden-meta");

      const titleValue = item.title || item.artist || "";
      const artistValue = item.title ? item.artist || "" : "";
      const titleNode = el("div", "sw-hidden-title", titleValue);
      const artistNode = el("div", "sw-hidden-artist", artistValue);
      setHidden(titleNode, !titleValue);
      setHidden(artistNode, !artistValue);
      meta.append(titleNode, artistNode);

      const btn = el("button", "sw-restore");
      btn.type = "button";
      const label = el("span", "sw-restore-label", restoreText);
      btn.append(makeIcon("restore"), label);
      btn.addEventListener("click", () => restoreHidden(ds, item, row, btn));

      row.append(meta, btn);
      list.append(row);
      ds.rows.push({ item, row, btn, label });
    }

    ds.body.replaceChildren(list);
  }

  async function loadHiddenList(ds) {
    const token = ++ds.token;
    ds.loading = true;
    ds.items = [];
    ds.note.hidden = true;
    ds.note.textContent = "";
    renderDialogState(ds, "loading");

    let list;
    try {
      list = await Promise.resolve().then(() => soundWave.hidden());
    } catch {
      if (dialogState !== ds || ds.token !== token || !ds.dialog.isConnected) return;
      ds.loading = false;
      renderDialogState(ds, "error");
      return;
    }
    if (dialogState !== ds || ds.token !== token || !ds.dialog.isConnected) return;

    ds.loading = false;
    const items = Array.isArray(list) ? list.filter((item) => item && item.key != null) : [];
    ds.items = items;
    if (!items.length) {
      renderDialogState(ds, "empty");
      return;
    }
    renderHiddenList(ds, items);
  }

  async function restoreHidden(ds, item, row, btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    row.classList.add("is-pending");
    ds.note.hidden = true;
    ds.note.textContent = "";

    try {
      await Promise.resolve().then(() => soundWave.unhide(item.key));
    } catch {
      if (dialogState !== ds || !ds.dialog.isConnected) return;
      btn.disabled = false;
      row.classList.remove("is-pending");
      ds.note.textContent = txt("restoreError");
      ds.note.hidden = false;
      return;
    }
    if (dialogState !== ds || !ds.dialog.isConnected) return;
    if (!ds.dialog.contains(row)) return;

    const index = ds.rows.findIndex((entry) => entry.row === row);
    if (index >= 0) ds.rows.splice(index, 1);
    ds.items = ds.items.filter((entry) => entry !== item);
    row.remove();

    if (!ds.rows.length) {
      renderDialogState(ds, "empty");
      safeFocus(ds.closeBtn);
      return;
    }
    const next = ds.rows[Math.min(index, ds.rows.length - 1)];
    if (next) safeFocus(next.btn);
  }

  function syncDialogLanguage(ds) {
    const lang = state.lang === "en" ? "en" : "ru";
    if (ds.lang === lang) return;
    ds.lang = lang;
    syncDialogChrome(ds);

    if (ds.kind === "list") {
      const restoreText = txt("restore");
      for (const row of ds.rows) setText(row.label, restoreText);
      if (!ds.note.hidden) setText(ds.note, txt("restoreError"));
      return;
    }

    const active = document.activeElement;
    const retryFocused =
      !!active &&
      active.classList &&
      active.classList.contains("sw-dialog-retry") &&
      ds.dialog.contains(active);
    renderDialogState(ds, ds.kind);
    if (retryFocused) {
      const retry = ds.body.querySelector(".sw-dialog-retry");
      if (retry) safeFocus(retry);
    }
  }

  function openHiddenDialog(trigger) {
    dismissDialog(false);

    const dialog = el("dialog", "sw-dialog");
    dialog.setAttribute("aria-labelledby", "sw-dialog-title");

    const head = el("div", "sw-dialog-head");
    const iconWrap = el("span", "sw-dialog-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.append(makeIcon("eyeOff"));
    const heading = el("div", "sw-dialog-heading");
    const title = el("h2", "sw-dialog-title");
    title.id = "sw-dialog-title";
    heading.append(title);
    const closeBtn = el("button", "sw-dialog-close");
    closeBtn.type = "button";
    closeBtn.append(makeIcon("close"));
    head.append(iconWrap, heading, closeBtn);

    const note = el("p", "sw-dialog-note");
    note.setAttribute("role", "alert");
    note.hidden = true;

    const body = el("div", "sw-dialog-body");
    dialog.append(head, note, body);

    const ds = {
      dialog,
      title,
      closeBtn,
      note,
      body,
      trigger,
      lang: state.lang === "en" ? "en" : "ru",
      kind: "loading",
      loading: false,
      items: [],
      rows: [],
      token: 0,
    };
    dialogState = ds;

    closeBtn.addEventListener("click", () => dismissDialog(true));
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dismissDialog(true);
    });
    dialog.addEventListener("close", () => {
      if (dialogState === ds) dialogState = null;
      ds.token += 1;
      if (dialog.isConnected) dialog.remove();
      const back = ds.trigger;
      ds.trigger = null;
      if (back && back.isConnected && !back.disabled) safeFocus(back);
    });

    syncDialogChrome(ds);
    document.body.append(dialog);
    try {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } catch {
      dialog.setAttribute("open", "");
    }
    loadHiddenList(ds);
  }

  /* ---------- состояния ---------- */

  function setStateAction(glyph, label, visible) {
    setHidden(els.stateAction, !visible);
    if (!visible) return;
    setGlyph(els.stateActionIcon, glyph);
    setText(els.stateActionLabel, label);
  }

  function sync() {
    if (!mounted || !rootEl || !els) return;

    const wave = soundWave;
    const mode = wave && MODES.includes(wave.mode) ? wave.mode : "balanced";
    const active = !!(wave && wave.active);
    const loading = !!(wave && wave.loading);
    const rawStatus = wave && wave.status;
    const status =
      rawStatus === "empty" || rawStatus === "error" || rawStatus === "offline"
        ? rawStatus
        : "";
    const playing = !!state.playing;

    const base = loading ? "loading" : status || "ready";
    let track = null;
    if (base === "ready") track = currentTrack();
    const hasTrack = !!(track && (track.title || track.artist));
    const stage = base !== "ready" ? base : hasTrack ? "track" : "idle";
    stageKind = stage;

    rootEl.dataset.state = stage;
    rootEl.dataset.mode = mode;
    rootEl.setAttribute("aria-busy", loading ? "true" : "false");
    rootEl.setAttribute("aria-label", txt("region"));
    rootEl.classList.toggle("is-active", active);
    rootEl.classList.toggle("is-live", active && playing && stage === "track");

    setText(els.eyebrow, txt("brand"));
    setText(els.hiddenLabel, txt("hidden"));
    els.modes.setAttribute("aria-label", txt("modesLabel"));

    const modeKeys = { familiar: "modeFamiliar", balanced: "modeBalanced", new: "modeNew" };
    for (const name of MODES) {
      const entry = els.modeBtns[name];
      setText(entry.label, txt(modeKeys[name]));
      setPressed(entry.btn, name === mode);
      setDisabled(entry.btn, loading);
    }

    const playKey = !active ? "listen" : playing ? "pause" : "resume";
    setText(els.playLabel, txt(playKey));
    setHidden(els.playIcon, loading || !(active && playing));
    setHidden(els.pauseIcon, loading || !(active && playing));
    setHidden(els.playSpinner, !loading);
    setDisabled(
      els.playBtn,
      loading || status === "offline" || ((status === "empty" || status === "error") && !active)
    );
    els.playBtn.classList.toggle("is-loading", loading);

    const showState = stage !== "track" && stage !== "idle";
    setHidden(els.stateBox, !showState);

    if (showState) {
      setHidden(els.reason, true);
      setHidden(els.trackWrap, true);

      if (stage === "loading") {
        setGlyph(els.stateIcon, "spinner");
        setText(els.stateTitle, txt("loading"));
        setHidden(els.stateText, true);
        setStateAction("", "", false);
      } else if (stage === "empty") {
        setGlyph(els.stateIcon, "music");
        setText(els.stateTitle, txt("emptyTitle"));
        setText(els.stateText, txt("emptyText"));
        setHidden(els.stateText, false);
        setStateAction("search", txt("find"), true);
      } else if (stage === "error") {
        setGlyph(els.stateIcon, "alert");
        setText(els.stateTitle, txt("errorTitle"));
        setText(els.stateText, txt("errorText"));
        setHidden(els.stateText, false);
        setStateAction("refresh", txt("retry"), true);
      } else {
        setGlyph(els.stateIcon, "offline");
        setText(els.stateTitle, txt("offlineTitle"));
        setText(els.stateText, txt("offlineText"));
        setHidden(els.stateText, false);
        setStateAction("", "", false);
      }
    } else {
      setHidden(els.stateBox, true);

      if (stage === "idle") {
        setHidden(els.reason, true);
        setHidden(els.trackWrap, false);
        els.title.classList.add("is-idle");
        setText(els.title, txt("idle"));
        setHidden(els.artist, true);
        setText(els.artist, "");
      } else {
        els.title.classList.remove("is-idle");
        setHidden(els.trackWrap, false);
        const titleValue = track.title || track.artist || "";
        const artistValue = track.title ? track.artist || "" : "";
        setText(els.title, titleValue);
        setText(els.artist, artistValue);
        setHidden(els.artist, !artistValue);
        const reasonPair =
          track.reason && Object.prototype.hasOwnProperty.call(REASONS, track.reason)
            ? REASONS[track.reason]
            : null;
        if (reasonPair) {
          setText(els.reasonText, phrase(reasonPair));
          setHidden(els.reason, false);
        } else {
          setHidden(els.reason, true);
          setText(els.reasonText, "");
        }
      }
    }

    const rating = hasTrack ? track.rating : 0;
    setHidden(els.rateGroup, !hasTrack);
    setDisabled(els.likeBtn, loading || !hasTrack);
    setDisabled(els.dislikeBtn, loading || !hasTrack);
    setPressed(els.likeBtn, rating === 1);
    setPressed(els.dislikeBtn, rating === -1);

    if (dialogState) syncDialogLanguage(dialogState);
  }

  function mount(hero) {
    if (!hero || typeof hero.replaceChildren !== "function") return;

    dismissDialog(false);
    if (heroEl && heroEl !== hero) {
      heroEl.classList.remove("sw-hero", "sw-mounted");
    }

    heroEl = hero;
    hero.classList.add("sound-hero", "sw-hero", "sw-mounted");
    const built = build();
    rootEl = built.root;
    els = built.els;
    hero.replaceChildren(rootEl);
    mounted = true;
    sync();
  }

  return { mount, sync };
})();
