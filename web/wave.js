// The queue belongs to one wave until the user starts a different list.
const soundWave = (() => {
  const session = music.enabled ? crypto.randomUUID() : "";
  const stored = localStorage.getItem("soundtube.mix");
  let mode = ["familiar", "new"].includes(stored) ? stored : "balanced";
  const call = (path, body, signal) => api("/api/music/sound/" + path, {
    method: body ? "POST" : "GET", signal, body: JSON.stringify(body),
    headers: {"Content-Type": "application/json", "X-SoundTube": "desktop"},
  });
  let wave = null, request = null, status = "", play = null;
  const heard = new Set();

  function save(skipped = false) {
    if (!play || play.played < 0.25 || (!skipped && play.played === play.saved)) return;
    play.saved = play.played;
    const {track, play_id, played, repeat} = play;
    call("event", {track, play_id, session, played, repeat, skipped})
      .catch(e => showToast(e.message));
  }

  function tick() {
    if (!play) return;
    const pos = playbackTime();
    const delta = pos - play.position;
    play.position = pos;
    if (audio.seeking || delta <= 0 || delta > 1.5) return;
    play.played += delta;
    if (play.played >= 15 && play.played - delta < 15) {
      heard.add(play.track.id);
      if (wave && !play.track.relative_path) wave.failures = 0;
    }
    if (play.played - play.saved >= 30) save();
  }

  function finish(skipped = false) {
    save(skipped);
    play = null;
  }

  function started(track) {
    if (!music.enabled) return;
    finish(true);
    play = {track, play_id:crypto.randomUUID(), played:0, saved:0, position:0,
      repeat:!wave && heard.has(track.id)};
    if (!wave) return;
    const trim = state.queueIndex - 50;
    if (trim > 0) {
      state.queue.splice(0, trim);
      state.queueIndex -= trim;
      wave.offset += trim;
    }
    soundUI.sync();
    if (!request && state.queue.length - state.queueIndex <= 6) fill();
  }

  function stop() {
    request?.abort();
    request = wave = null;
    status = "";
    if (music.enabled) soundUI.sync();
  }

  function begin(tracks) {
    wave = {seed:tracks[0].key, failed:new Set(), failures:0, offset:0, waiting:false};
    state.queue = tracks;
    state.queueIndex = 0;
    state.shuffleOrder = null;
    startTrack(tracks[0]);
  }

  function shuffleTail() {
    const start = state.queueIndex + 1;
    const tail = state.queue.slice(start);
    const order = QueueOrder.buildShuffleOrder(tail.length, -1, nextShuffleSeed());
    state.queue.splice(start, tail.length, ...order.map(i => tail[i]));
  }

  async function fill(initial = false) {
    request?.abort();
    const controller = request = new AbortController();
    const local = !navigator.onLine || wave?.failures >= 3;
    status = local ? "offline" : "";
    soundUI.sync();
    try {
      for (const discover of initial && !local ? [false, true] : [!local]) {
        const before = wave ? state.queue.slice(0, state.queueIndex + 1) : [];
        const {tracks} = await call("next", {
          mode, session, local_only: local, discover,
          previous: before.map(t => t.key || t.id).slice(-50),
          seed: wave?.seed || "", offset: (wave?.offset || 0) + before.length,
          exclude: wave ? [...wave.failed].slice(-50) : [],
        }, controller.signal);
        if (request !== controller) return;
        if (!tracks.length) continue;
        if (!wave) {
          begin(tracks);
        } else {
          // A transition during discovery must not replay the new current track.
          const current = state.queue[state.queueIndex];
          const pending = state.queue.slice(state.queueIndex + 1).filter(t => !t.key);
          const advanced = new Set(state.queue.slice(before.length, state.queueIndex + 1).map(t => t.key));
          const tail = tracks.filter(t => t.id !== current.id && t.key !== current.key &&
            !advanced.has(t.key) && !wave.failed.has(t.key));
          if (!tail.length && !pending.length) continue;
          if (crossfade && crossfade.start == null) clearCrossfade();
          state.queue.splice(state.queueIndex + 1, Infinity, ...pending, ...tail);
        }
        if (state.shuffle) shuffleTail();
        renderQueue({force:true});
      }
    } catch (e) {
      if (request !== controller) return;
      status = wave ? "offline" : "error";
      if (!wave) showToast(e.message);
    } finally {
      if (request === controller) {
        request = null;
        if (!wave && status !== "error") status = "empty";
        if (wave?.waiting) {
          wave.waiting = false;
          advance();
        }
        soundUI.sync();
      }
    }
  }

  function advance() {
    const next = state.queue.findIndex((t,i) => i > state.queueIndex &&
      !wave.failed.has(t.key || t.id) && ((navigator.onLine && wave.failures < 3) || t.relative_path));
    if (next >= 0) {
      state.queueIndex = next;
      startTrack(state.queue[next]);
    } else if (request) {
      audio.pause();
      wave.waiting = true;
    } else {
      audio.pause();
      stop();
      status = "empty";
      setPlaying(false);
    }
  }

  function failed(track) {
    play = null;
    if (!wave) return false;
    wave.failed.add(track.key || track.id);
    if (!track.relative_path && ++wave.failures === 3) fill();
    advance();
    return true;
  }

  async function rate(rating, track = currentTrack()) {
    if (!track) return null;
    try {
      const result = await call("rate", {track, rating});
      track.rating = result.rating;
      track.liked = result.rating === 1;
      music.syncLibraryLike?.(track, result.rating);
      const current = currentTrack();
      if (!current || current.id !== track.id) {
        if (!wave) soundUI.sync();
        return result;
      }
      current.rating = track.rating;
      current.liked = track.liked;
      if (typeof syncPlayerRating === "function") syncPlayerRating(current);
      if (!wave) {
        soundUI.sync();
        return result;
      }
      if (rating === -1) {
        wave.failed.add(result.key);
        audio.pause();
        finish();
        wave.waiting = true;
      }
      fill();
      return result;
    } catch (e) {
      showToast(e.message);
      return null;
    }
  }

  window.addEventListener("offline", () => {
    if (wave) fill();
  });
  window.addEventListener("online", () => {
    if (!wave) return;
    wave.failures = 0;
    wave.failed.clear();
    fill();
  });
  window.addEventListener("pagehide", () => save());
  return {
    get mode() { return mode; },
    get active() { return !!wave; },
    get loading() { return !!request; },
    get status() { return status; },
    toggle() {
      if (wave) togglePlay();
      else if (!request) fill(true);
    },
    fromTrack(track) {
      stop();
      begin([{...track, key:track.id, reason:"local"}]);
    },
    setMode(value) {
      if (mode === value) return;
      mode = value;
      localStorage.setItem("soundtube.mix", mode);
      if (wave || request) fill(!wave);
      else soundUI.sync();
    },
    clearHistory() {
      heard.clear();
      play = null;
      if (wave) fill();
    },
    hidden: () => call("hidden"),
    async unhide(key) {
      await call("unhide", {key});
      if (wave) {
        wave.failed.delete(key);
        fill();
      }
    },
    shuffleTail, rate, tick, save, started, finish, stop, failed, advance,
  };
})();
