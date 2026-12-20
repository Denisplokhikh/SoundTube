function setupAppearance() {
  const root = document.documentElement;
  const card = $("#appearance");
  const key = "melodown.appearance";
  const valid = color => /^#[0-9a-f]{6}$/i.test(color);
  const defaults = { primary: "#0b0c0b", secondary: "#9dbf7f" };
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* Use theme colors. */ }
  let colors;
  let active = "primary";
  let saturation, brightness;

  card.innerHTML = `
    <h2></h2>
    <div class="color-pair">
      <button type="button" data-color="primary"><i></i><span></span></button>
      <button type="button" data-color="secondary"><i></i><span></span></button>
    </div>
    <div id="color-field"><i></i></div>
    <input id="color-hue" type="range" min="0" max="360">
    <div id="color-presets"></div>
    <div class="color-footer">
      <label>HEX <input id="color-hex" maxlength="7" spellcheck="false" autocomplete="off"></label>
      <button type="button" class="ghost" id="color-reset"></button>
    </div>`;
  const field = $("#color-field");
  const hue = $("#color-hue");
  const input = $("#color-hex");
  const presets = $("#color-presets");
  const pair = card.querySelectorAll("[data-color]");

  const rgb = color => color.slice(1).match(/../g).map(c => parseInt(c, 16));
  const hex = channels => "#" + channels.map(c => Math.round(c).toString(16).padStart(2, "0")).join("");
  function luminance(color) {
    const [r, g, b] = rgb(color).map(channel => {
      const c = channel / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  }

  function paint() {
    const { primary, secondary } = colors;
    const light = luminance(primary) > .179;
    root.dataset.theme = light ? "paper" : "phosphor";
    const ink = light ? 0 : 255;
    const mix = (color, amount, target = ink) => hex(rgb(color).map(c => c + (target - c) * amount));
    const set = (name, value) => root.style.setProperty("--" + name, value);
    set("bg", primary);
    set("bg-deep", mix(primary, .1, light ? 255 : 0));
    // Allow subtle raised panels without losing contrast on mid-tone colors.
    const raise = luminance(primary) < .09 || luminance(primary) > .4;
    const surface = mix(primary, .06, raise ? ink : 255 - ink);
    set("panel", mix(primary, .03, raise ? ink : 255 - ink));
    set("panel-2", surface);
    set("line", mix(primary, .15));
    set("line-2", mix(primary, .25));
    function readable(color, ratio) {
      const base = luminance(raise ? surface : primary) + .05;
      for (let step = 0; step <= 20; step++) {
        const candidate = mix(color, step / 20);
        const value = luminance(candidate) + .05;
        if ((light ? base / value : value / base) >= ratio) return candidate;
      }
      return mix(color, 1);
    }
    set("text", readable(mix(primary, .89), 4.5));
    set("dim", readable(mix(primary, .62), 4.5));
    set("faint", readable(mix(primary, .48), 3));
    const accent = readable(secondary, 4.5);
    set("accent", accent);
    set("accent-ink", luminance(accent) > .179 ? "#000000" : "#ffffff");
    set("accent-soft", "color-mix(in srgb, var(--accent) 14%, transparent)");
    for (const button of pair) {
      button.setAttribute("aria-pressed", String(button.dataset.color === active));
      button.firstElementChild.style.background = colors[button.dataset.color];
    }
    for (const button of presets.children) {
      button.setAttribute("aria-pressed", String(button.value === colors[active]));
    }
    field.style.setProperty("--hue", hue.value);
    field.firstElementChild.style.left = saturation * 100 + "%";
    field.firstElementChild.style.top = (1 - brightness) * 100 + "%";
    input.value = colors[active];
    input.removeAttribute("aria-invalid");
  }

  function syncPicker() {
    const channels = rgb(colors[active]);
    const max = Math.max(...channels);
    brightness = max / 255;
    saturation = max ? 1 - Math.min(...channels) / max : 0;
    hue.value = rgbToHsl(...channels)[0];
  }

  function render() {
    if (!colors) {
      // Carry over the old theme once, discarding player effects.
      const css = getComputedStyle(root);
      colors = {
        primary: valid(saved?.primary) ? saved.primary :
          state.theme === "amoled" ? "#000000" : css.getPropertyValue("--bg").trim(),
        secondary: valid(saved?.secondary) ? saved.secondary :
          valid(saved?.accent) ? saved.accent : css.getPropertyValue("--accent").trim(),
      };
      syncPicker();
    }
    const en = state.lang === "en";
    card.querySelector("h2").textContent = en ? "Colors" : "Цвета";
    pair[0].lastElementChild.textContent = en ? "Primary" : "Первичный";
    pair[1].lastElementChild.textContent = en ? "Secondary" : "Вторичный";
    hue.setAttribute("aria-label", en ? "Hue" : "Цветовой тон");
    $("#color-reset").textContent = en ? "Reset" : "Сбросить";
    paint();
  }

  function commit() {
    localStorage.setItem(key, JSON.stringify(colors));
    applyTheme();
  }

  function choose(color) {
    colors[active] = color;
    syncPicker();
    commit();
  }
  for (const button of pair) {
    button.onclick = () => {
      active = button.dataset.color;
      syncPicker();
      paint();
    };
  }
  for (const color of [
    "#000000", "#0b0c0b", "#182238", "#352239", "#536478", "#f4efe5", "#ffffff",
    "#ff6961", "#ffae52", "#ffdb64", "#9dbf7f", "#37d5bb", "#669bff", "#ba87ff",
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.style.background = color;
    button.value = color;
    button.setAttribute("aria-label", color);
    button.onclick = () => choose(color);
    presets.append(button);
  }

  function preview() {
    // HSV to sRGB, retaining hue while the cursor is on the grayscale edge.
    const channel = offset => {
      const k = (offset + hue.valueAsNumber / 60) % 6;
      return 255 * brightness * (1 - saturation * clamp(Math.min(k, 4 - k), 0, 1));
    };
    colors[active] = hex([channel(5), channel(3), channel(1)]);
    paint();
  }
  function drag(event) {
    if (!field.hasPointerCapture(event.pointerId)) return;
    const rect = field.getBoundingClientRect();
    saturation = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    brightness = 1 - clamp((event.clientY - rect.top) / rect.height, 0, 1);
    preview();
  }
  field.onpointerdown = event => {
    if (!event.isPrimary) return;
    field.setPointerCapture(event.pointerId);
    drag(event);
  };
  field.onpointermove = drag;
  field.onlostpointercapture = commit;
  hue.oninput = preview;
  hue.onchange = commit;
  input.oninput = () => {
    const color = "#" + input.value.trim().replace(/^#/, "").toLowerCase();
    if (valid(color)) choose(color);
    else input.setAttribute("aria-invalid", "true");
  };
  input.onblur = paint;
  $("#color-reset").onclick = () => {
    colors = { ...defaults };
    syncPicker();
    commit();
  };
  return { render };
}