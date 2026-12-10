// The APK transfers a port to this document after loading the bundled page.
const android = location.origin === "https://appassets.androidplatform.net" ? (() => {
  document.documentElement.classList.add("android-app");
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
        audio.dispatchEvent(new Event("emptied"));
        command("stop");
      }
    },
  });

  return { request, events, command, audio };
})() : null;
