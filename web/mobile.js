/* =========================================================
   SoundTube — поведение мобильной версии.
   Раскладка включается классом .mobile на <html>; десктоп эти
   функции не трогают (кроме переключения при ресайзе окна).
   ========================================================= */

(() => {
  const mq = window.matchMedia("(max-width: 820px), (pointer: coarse) and (max-height: 500px)");
  const player = document.querySelector("#player");
  const fsPlayer = document.querySelector("#fullscreen-player");
  const fsBody = document.querySelector(".fs-body");
  const banner = document.querySelector("#offline-banner");
  const sidebar = document.querySelector(".sidebar");
  const sideSection = document.querySelector(".side-section");
  const sidebarBottom = document.querySelector(".sidebar-bottom");
  const playlistsMount = document.querySelector("#playlists-mount");

  function isMobile() {
    return document.documentElement.classList.contains("mobile");
  }

  /* ---------- перенос плейлистов в отдельный экран ---------- */

  function movePlaylists(mobile) {
    if (!sideSection) return;
    if (mobile) {
      if (sideSection.parentElement !== playlistsMount) {
        playlistsMount.appendChild(sideSection);
      }
    } else if (sideSection.parentElement !== sidebar) {
      sidebar.insertBefore(sideSection, sidebarBottom || null);
    }
  }

  /* ---------- мини-плеер ---------- */

  function syncPlayer() {
    if (!audio) return;
    const hasTrack = Boolean(audio.getAttribute("src"));
    document.documentElement.classList.toggle("has-track", hasTrack);
    updateProgress();
  }

  function updateProgress() {
    if (!player || !audio) return;
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const ratio = duration ? Math.min(1, Math.max(0, audio.currentTime / duration)) : 0;
    player.style.setProperty("--progress", String(ratio));
  }

  /* ---------- текст песни на месте обложки ---------- */

  const lyricsPanel = document.querySelector("#fs-lyrics-panel");
  const lyricsContent = document.querySelector("#fs-lyrics-content");
  const fsStage = document.querySelector(".fs-stage");
  const fsDetails = document.querySelector(".fs-details");
  const fsCover = document.querySelector(".fs-cover");

  /* Панель текста занимает ровно коробку обложки (position: absolute
     поверх неё), поэтому кнопки и заголовок не двигаются. Геометрию
     коробки меряем здесь и пишем в CSS-переменные. */
  function updateCoverBox() {
    if (!fsCover || !fsStage) return;
    const width = fsCover.offsetWidth;
    const height = fsCover.offsetHeight;
    if (width <= 0 || height <= 0) return;
    fsStage.style.setProperty("--fs-cover-w", `${width}px`);
    fsStage.style.setProperty("--fs-cover-h", `${height}px`);
    fsStage.style.setProperty("--fs-cover-x", `${fsCover.offsetLeft}px`);
    fsStage.style.setProperty("--fs-cover-y", `${fsCover.offsetTop}px`);
  }

  function syncLyricsLayout() {
    if (!lyricsPanel || !fsStage || !fsBody || !fsDetails) return;
    const mobile = isMobile();
    const open = mobile && Boolean(fsPlayer?.classList.contains("has-lyrics"));
    const inStage = lyricsPanel.parentElement === fsStage;

    if (open && !inStage) {
      // Текст появляется поверх места обложки: панель переносится в .fs-stage.
      fsStage.insertBefore(lyricsPanel, fsDetails);
    } else if (!mobile && inStage) {
      // Из мобильной раскладки панель возвращается на десктопное место.
      lyricsPanel.classList.remove("is-entering", "is-closing");
      fsBody.appendChild(lyricsPanel);
      return;
    }

    if (open) {
      // Перезапуск анимации появления при каждом открытии текста.
      lyricsPanel.classList.remove("is-entering", "is-closing");
      void lyricsPanel.offsetWidth;
      lyricsPanel.classList.add("is-entering");
    } else if (lyricsPanel.classList.contains("is-entering")) {
      // Симметричное затухание при закрытии (класс снимется по animationend).
      lyricsPanel.classList.remove("is-entering");
      lyricsPanel.classList.add("is-closing");
    }
    updateCoverBox();
  }

  if (lyricsPanel) {
    lyricsPanel.addEventListener("animationend", (event) => {
      if (event.target === lyricsPanel && event.animationName === "mobileLyricsOut") {
        lyricsPanel.classList.remove("is-closing");
      }
    });
  }

  /* Строки проявляются по очереди: короткий stagger для первых,
     дальше одна общая задержка, чтобы хвост не ждал своей очереди. */
  function staggerLyricLines() {
    if (!lyricsContent) return;
    const nodes = lyricsContent.querySelectorAll(".lyric-line");
    nodes.forEach((node, index) => {
      node.style.animationDelay = index < 14 ? `${0.1 + index * 0.045}s` : "0.72s";
    });
  }

  if (fsPlayer) {
    new MutationObserver(() => {
      syncLyricsLayout();
      updateCoverBox();
    }).observe(fsPlayer, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  if (lyricsContent) {
    new MutationObserver(staggerLyricLines).observe(lyricsContent, {
      childList: true,
      subtree: true,
    });
  }

  /* ---------- раскладка ---------- */

  function applyLayout() {
    const mobile = mq.matches;
    document.documentElement.classList.toggle("mobile", mobile);
    if (mobile) exitZen({ restart: false });
    scheduleZen();
    movePlaylists(mobile);
    syncLyricsLayout();
    updateCoverBox();
    if (typeof setMobileRowHeight === "function") {
      setMobileRowHeight(mobile ? 60 : 50);
    }
    if (mobile && typeof initMobileHistory === "function") {
      initMobileHistory();
    }
    syncPlayer();
  }

  if (mq.addEventListener) mq.addEventListener("change", applyLayout);
  else if (mq.addListener) mq.addListener(applyLayout);

  // Размер обложки меняется при повороте и ресайзе — коробку пересчитываем.
  window.addEventListener("resize", updateCoverBox);

  /* ---------- полноэкранный плеер ---------- */

  const closeButton = document.querySelector("#fs-mobile-close");
  if (closeButton) {
    closeButton.addEventListener("click", () => setFullscreen(false));
  }

  // Move the existing playback controls. Never clone artwork or playback state.
  const root = document.documentElement;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const clamp = n => Math.max(0, Math.min(1, n));
  // Fade only while the sheet crosses the navigation bar.
  const fadeEnd = .16;
  let releaseSpeed = null;
  let progress = Number(state.fullscreen);
  let motion, drag;
  function prepare() {
    if (motion) return;
    // The mini bar's bottom edge stays flush with the top of the sheet.
    const distance = player.getBoundingClientRect().bottom;
    root.classList.add("player-moving");
    const layers = [
      [player, p => ({ transform: `translate3d(0,${-distance * p}px,0)`, opacity: 1 - p })],
      [fsPlayer, p => ({ transform: `translate3d(0,${distance * (1 - p)}px,0)`, opacity: clamp(p / fadeEnd) })],
    ];
    motion = { layers, distance, animations: [] };
  }

  function paint(value) {
    progress = value;
    for (const [node, sample] of motion.layers) Object.assign(node.style, sample(value));
  }

  function interrupt() {
    if (!motion?.animations.length) return;
    const fraction = motion.animations[0].effect.getComputedTiming().progress ?? 0;
    paint(motion.start + (motion.target - motion.start) * fraction);
    for (const animation of motion.animations) animation.cancel();
    motion.animations = [];
  }

  function resetMotion() {
    drag = null;
    progress = Number(state.fullscreen);
    if (!motion) return;
    for (const animation of motion.animations) animation.cancel();
    for (const [node] of motion.layers) {
      node.style.removeProperty("transform");
      node.style.removeProperty("opacity");
    }
    root.classList.remove("player-moving");
    motion = null;
  }

  function settle(open, speed = null) {
    drag = null;
    interrupt();
    const target = Number(open);
    if (!isMobile() || reduced.matches || !player.offsetHeight || progress === target) {
      resetMotion();
      return;
    }
    prepare();
    const start = progress;
    const remaining = Math.abs(target - start);
    const duration = Math.max(100, (open ? 320 : 285) * Math.sqrt(remaining));
    // The initial slope of a cubic Bezier is y1/x1. Match the velocity
    // along the remaining path, including a release from a standstill.
    const velocity = (open ? 1 : -1) * speed;
    const slope = speed === null ? 1.65 :
      Math.max(0, Math.min(3.5, velocity * duration / (1000 * motion.distance * remaining)));
    const easing = `cubic-bezier(.25,${.25 * slope},.35,1)`;
    const current = motion;
    current.start = start;
    current.target = target;
    const animations = current.layers.map(([node, sample]) => {
      const frames = [sample(start)];
      const offset = (fadeEnd - start) / (target - start);
      if (node === fsPlayer && offset > 0 && offset < 1) {
        frames.push({ ...sample(fadeEnd), offset });
      }
      frames.push(sample(target));
      return node.animate(frames, { duration, easing, fill: "both" });
    });
    current.animations = animations;
    animations[0].onfinish = () => {
      if (motion?.animations === animations) resetMotion();
    };
  }

  fsPlayer.addEventListener("player-visibility", () => settle(state.fullscreen, releaseSpeed));
  window.addEventListener("resize", resetMotion);
  window.addEventListener("blur", resetMotion);
  reduced.addEventListener?.("change", resetMotion);

  function startDrag(event) {
    if (!isMobile() || event.pointerType === "mouse" || !event.isPrimary) return;
    if (!motion && !event.target.closest("#player, #fullscreen-player")) return;
    if (!player.offsetHeight) return;
    if (event.target.closest("input, .fs-lyrics, button:not(#expand, #fs-mobile-close)")) return;
    if (!motion && !event.target.closest("#player") &&
        !event.target.closest(".fs-cover,.fs-meta,.fs-mobile-close")) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      samples: [event], active: false };
  }
  document.body.addEventListener("pointerdown", startDrag);
  document.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const dy = drag.y - event.clientY;
    if (!drag.active) {
      if (Math.hypot(dy, drag.x - event.clientX) < 8) return;
      if (Math.abs(dy) < Math.abs(drag.x - event.clientX)) { drag = null; return; }
      interrupt();
      if (!reduced.matches) prepare();
      drag.distance = motion?.distance || player.getBoundingClientRect().bottom;
      drag.active = true;
      drag.start = progress;
      document.body.setPointerCapture(event.pointerId);
    }
    // Average recent motion so one noisy final event cannot flip the outcome.
    drag.samples.push(event);
    while (drag.samples.length > 2 && event.timeStamp - drag.samples[0].timeStamp > 75) {
      drag.samples.shift();
    }
    const next = clamp(drag.start + dy / Math.max(1, drag.distance));
    drag.next = next;
    // Write both transforms in the input task, including the frame that
    // makes the sheet visible. No layout reads occur between moves.
    if (motion) paint(next);
  });

  function finishDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const gesture = drag;
    drag = null;
    if (!gesture.active) return;
    const first = gesture.samples[0];
    const last = gesture.samples[gesture.samples.length - 1];
    const elapsed = Math.max(1, last.timeStamp - first.timeStamp);
    const decay = clamp(1 - (event.timeStamp - last.timeStamp) / 85);
    const speed = event.type === "pointerup" ?
      (first.clientY - last.clientY) * 1000 / elapsed * decay : 0;
    const open = event.type !== "pointerup" ? state.fullscreen :
      Math.abs(speed) >= 650 ? speed > 0 : gesture.next >= (state.fullscreen ? .6 : .4);
    if (open === state.fullscreen) settle(open, speed);
    else {
      releaseSpeed = speed;
      try { setFullscreen(open); }
      finally { releaseSpeed = null; }
    }
  }
  for (const name of ["pointerup", "pointercancel"]) document.addEventListener(name, finishDrag);

  // Delegate to the innermost action, including dynamically rendered rows.
  let press, releaseTimer;
  function release() {
    clearTimeout(releaseTimer);
    if (press) press.node.classList.remove("pressed");
    press = null;
  }
  document.addEventListener("pointerdown", e => {
    release();
    root.classList.toggle("touch-input", e.pointerType !== "mouse");
    if (!isMobile() || !e.isPrimary || e.button !== 0) return;
    const node = e.target.closest("button, .track-row, [role=button], .menu-item");
    if (!node || node.matches(":disabled, [aria-disabled=true]")) return;
    press = { node, x: e.clientX, y: e.clientY, time: performance.now() };
    node.classList.add("pressed");
  }, true);
  document.addEventListener("pointermove", e => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= 8) release();
  }, true);
  document.addEventListener("keydown", e => {
    if (!e.target.matches("input, textarea, [contenteditable]")) root.classList.remove("touch-input");
  }, true);
  window.addEventListener("blur", release);
  window.addEventListener("pointerup", () => {
    if (!press) return;
    const remaining = 80 - (performance.now() - press.time);
    if (remaining > 0) releaseTimer = setTimeout(release, remaining);
    else release();
  }, true);
  for (const name of ["pointercancel", "scroll", "visibilitychange"])
    window.addEventListener(name, release, true);
  document.addEventListener("click", e => {
    if (!isMobile() || reduced.matches) return;
    const button = e.target.closest("#fs-like, #play, #fs-play");
    if (!button) return;
    for (const svg of button.querySelectorAll("svg")) {
      svg.animate({ transform: ["scale(.85)", "scale(1.15)", "scale(1)"] }, 230);
    }
  }, true);

  /* ---------- связь с ПК ---------- */

  function showOffline() {
    if (banner) banner.hidden = false;
  }

  function hideOffline() {
    if (banner) banner.hidden = true;
  }

  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (...args) => {
    try {
      const response = await nativeFetch(...args);
      if (response.ok) hideOffline();
      return response;
    } catch (error) {
      showOffline();
      throw error;
    }
  };

  async function checkServer() {
    if (android) return;
    try {
      const response = await nativeFetch("/api/health", { cache: "no-store" });
      if (response.ok) hideOffline();
      else showOffline();
    } catch {
      showOffline();
    }
  }

  const retry = document.querySelector("#offline-retry");
  if (retry) retry.addEventListener("click", () => window.location.reload());
  window.addEventListener("online", checkServer);
  if (!android) window.addEventListener("offline", showOffline);

  /* ---------- события аудио ---------- */

  for (const element of audioElements) {
    for (const event of ["loadstart", "loadedmetadata", "durationchange", "emptied", "play"]) {
      element.addEventListener(event, () => {
        if (element === audio) syncPlayer();
      });
    }
  }

  /* ---------- старт ---------- */

  applyLayout();
  syncPlayer();
  if (isMobile()) {
    // Первый ответ сервера покажет баннер, если ПК выключен.
    checkServer();
    setInterval(checkServer, 30000);
  }
})();
