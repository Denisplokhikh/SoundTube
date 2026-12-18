// Playwright Chrome без сервера. Запуск: NODE_PATH=<.../node_modules> node --test tests/artwork_fallback.test.js
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
let chromium; try { chromium = require(require.resolve("playwright-core")).chromium; } catch { /* необязательно */ }
const WEB = path.join(__dirname, "..", "web");
const ORIGIN = "http://soundtube.test";
const DESKTOP = "http://127.0.0.1:8765";
const IMG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
const LOCAL = { id: "local-good", title: "Local Good", artist: "Local Artist", album: "Demo", duration: 180, relative_path: "Local Artist/Good.mp3", size: 1024, source: "youtube", source_id: "dQw4w9WgXcQ", thumbnail: "https://third.example/local-remote.jpg" };
const YT_EMPTY = { id: "youtube:Zx8Kp2LmQa1", source: "youtube", source_id: "Zx8Kp2LmQa1", title: "YT Empty", artist: "A", duration: 201, thumbnail: "" };
const YT_THUMBS = { id: "youtube:M7lc1UVf-VE", source: "youtube", source_id: "M7lc1UVf-VE", title: "YT Thumbs", artist: "A", duration: 202, thumbnail: "https://fail.example/broken.jpg", thumbnails: ["https://fail.example/broken.jpg", { url: "https://good.example/thumbs-cover.jpg" }] };
const YT_WORKING = { id: "youtube:AAAAAAAAAAA", source: "youtube", source_id: "AAAAAAAAAAA", title: "YT Working", artist: "A", duration: 203, thumbnail: "https://good.example/first-working.jpg" };
const YT_BAD = { id: "youtube:BBBBBBBBBBB", source: "youtube", source_id: "BBBBBBBBBBB", title: "YT Bad", artist: "A", duration: 204, thumbnail: "javascript:alert(1)" };
const SC_T200 = { id: "soundcloud:111", source: "soundcloud", source_id: "111", title: "SC T200", artist: "A", duration: 205, thumbnail: "https://i1.sndcdn.com/artworks-sunny-t200x200.jpg" };
const SC_DUP = { id: "soundcloud:222", source: "soundcloud", source_id: "222", title: "SC Dup Fail", artist: "A", duration: 206, thumbnail: "https://fail.example/dup.jpg", thumbnails: ["https://fail.example/dup.jpg", { url: "https://fail.example/dup.jpg" }] };
const SC_T500 = { id: "soundcloud:333", source: "soundcloud", source_id: "333", title: "SC T500", artist: "A", duration: 207, thumbnail: "https://i1.sndcdn.com/artworks-other-t200x200.jpg" };
const ARTIST = {
  browse_id: "UCtest", name: "Artist", thumbnail: "https://fail.example/avatar.jpg",
  thumbnails: ["https://fail.example/avatar.jpg", "https://good.example/avatar.jpg"], subscribed: false,
  songs: [],
  albums: [{ browse: "MPREb_1", kind: "album", title: "Album Card", thumbnail: "https://fail.example/album.jpg", thumbnails: ["https://fail.example/album.jpg", "https://good.example/album.jpg"] }],
  playlists: [{ browse: "VLPL1", kind: "playlist", title: "Playlist Card", thumbnail: "https://fail.example/pl.jpg", thumbnails: ["https://fail.example/pl.jpg", "https://good.example/pl.jpg"] }],
};
const HOME_SONG = { id: "youtube:home0000001", source: "youtube", source_id: "home0000001", title: "Home Row Song", artist: "Artist", duration: 120, thumbnail: "https://fail.example/home.jpg", thumbnails: ["https://fail.example/home.jpg", "https://good.example/home-song.jpg"], at: Math.floor(Date.now() / 1000) };

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json; charset=utf-8", body: JSON.stringify(body) });
}
function isFailImage(url) {
  return /fail\.example|broken|t200x200\.jpg|artworks-other-large\.jpg/.test(url.href);
}
function serveFile(route, url) {
  const relative = decodeURIComponent(url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, ""));
  const file = path.resolve(WEB, relative);
  if (!file.startsWith(path.resolve(WEB) + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return route.fulfill({ status: 404, body: "" });
  }
  return route.fulfill({ path: file });
}
function setupRoute(page, external, hooks) {
  return page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/api/")) return hooks.api(route, url);
    if (url.origin === ORIGIN || url.origin === DESKTOP) return serveFile(route, url);
    external.push(url.href);
    if (isFailImage(url)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, contentType: "image/svg+xml", body: IMG });
  });
}
function standardApi(route, url) {
  const p = url.pathname;
  if (p === "/api/library") return json(route, { entries: [LOCAL], total_size: LOCAL.size });
  if (p === "/api/playlists") return json(route, []);
  if (p === "/api/search") {
    const source = url.searchParams.get("source");
    return json(route, source === "youtube" ? [YT_EMPTY, YT_THUMBS, YT_WORKING, YT_BAD] : [SC_T200, SC_DUP, SC_T500]);
  }
  if (p === "/api/jobs") return json(route, []);
  if (p === "/api/update") return json(route, { update_available: false, latest: "" });
  if (p === "/api/health") return json(route, { ok: true });
  if (p === "/api/artwork") {
    return url.searchParams.get("path")?.includes("Good.mp3")
      ? route.fulfill({ status: 200, contentType: "image/svg+xml", body: IMG })
      : route.fulfill({ status: 404, body: "" });
  }
  if (/^\/api\/(stream|online\/)/.test(p)) return route.fulfill({ status: 204, body: "" });
  return json(route, { detail: `unmocked ${p}` }, 404);
}
async function waitLoaded(page, selector, expectedSrc) {
  await page.waitForFunction(({ selector, expectedSrc }) => {
    const img = document.querySelector(selector);
    return !!img && img.getAttribute("src") === expectedSrc && img.complete && img.naturalWidth > 0;
  }, { selector, expectedSrc }, { timeout: 6000 });
}
async function cardImage(page, title) {
  return page.evaluate((title) => {
    const card = [...document.querySelectorAll("#home article")].find((node) => node.textContent.includes(title));
    const img = card?.querySelector("img");
    return img ? { src: img.getAttribute("src"), loaded: img.complete && img.naturalWidth > 0 } : null;
  }, title);
}
async function waitCard(page, title, expectedSrc) {
  await page.waitForFunction(({ title, expectedSrc }) => {
    const card = [...document.querySelectorAll("#home article")].find((node) => node.textContent.includes(title));
    const img = card?.querySelector("img");
    return !!img && img.getAttribute("src") === expectedSrc && img.complete && img.naturalWidth > 0;
  }, { title, expectedSrc }, { timeout: 6000 });
}

let browser;
before(async () => {
  if (!chromium) return;
  browser = await chromium.launch({ channel: "chrome", headless: true });
});
after(async () => { await browser?.close(); });

test("обложки: резервные варианты, приоритет локальной обложки, безопасные URL", { skip: !chromium && "playwright-core не установлен" }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const external = [];
  try {
    await setupRoute(page, external, { api: standardApi });
    await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
    await waitLoaded(page, '.track-row[data-track-id="local-good"] img', "/api/artwork?path=Local%20Artist%2FGood.mp3&v=2");

    await page.locator("#search").fill("sun");
    await waitLoaded(page, '#search-youtube .track-row[data-track-id="youtube:Zx8Kp2LmQa1"] img', "https://i.ytimg.com/vi/Zx8Kp2LmQa1/hqdefault.jpg");
    await waitLoaded(page, '#search-youtube .track-row[data-track-id="youtube:M7lc1UVf-VE"] img', "https://good.example/thumbs-cover.jpg");
    await waitLoaded(page, '#search-youtube .track-row[data-track-id="youtube:AAAAAAAAAAA"] img', "https://good.example/first-working.jpg");
    await waitLoaded(page, '#search-youtube .track-row[data-track-id="youtube:BBBBBBBBBBB"] img', "https://i.ytimg.com/vi/BBBBBBBBBBB/hqdefault.jpg");
    await waitLoaded(page, '#search-soundcloud .track-row[data-track-id="soundcloud:111"] img', "https://i1.sndcdn.com/artworks-sunny-large.jpg");
    await waitLoaded(page, '#search-soundcloud .track-row[data-track-id="soundcloud:333"] img', "https://i1.sndcdn.com/artworks-other-t500x500.jpg");
    await page.waitForFunction(() => !document.querySelector('#search-soundcloud .track-row[data-track-id="soundcloud:222"] img'), null, { timeout: 6000 });

    assert.ok(!external.some((url) => url.includes("third.example/local-remote.jpg")), "локальная обложка не должна уходить в сеть");
    assert.ok(!external.some((url) => url.includes("/vi/dQw4w9WgXcQ/")), "не дёргаем youtube при рабочей локальной обложке");
    assert.ok(!external.some((url) => url.includes("/vi/AAAAAAAAAAA/")), "не дёргаем youtube при рабочей первой обложке");
    assert.equal(external.filter((url) => url === "https://fail.example/dup.jpg").length, 1, "дубли резервных URL не запрашиваются повторно");

    await page.evaluate(() => updateNowPlaying({
      id: "youtube:CCCCCCCCCCC", source: "youtube", source_id: "CCCCCCCCCCC", title: "Now", artist: "A",
      thumbnail: "https://fail.example/now.jpg", thumbnails: [{ url: "https://good.example/now-cover.jpg" }],
    }));
    await waitLoaded(page, "#now-cover", "https://good.example/now-cover.jpg");
    await waitLoaded(page, "#fs-cover", "https://good.example/now-cover.jpg");

    await page.evaluate(() => updateNowPlaying({
      id: "youtube:DDDDDDDDDDD", source: "youtube", source_id: "DDDDDDDDDDD", title: "Now 2", artist: "A",
      thumbnail: "https://good.example/now-cover-2.jpg",
    }));
    await waitLoaded(page, "#now-cover", "https://good.example/now-cover-2.jpg");
    assert.ok(!external.some((url) => url.includes("/vi/DDDDDDDDDDD/")), "рабочая новая обложка не дёргает резерв");
  } finally {
    await context.close();
  }
});

test("страница исполнителя и библиотека: резерв для карточек, песен, аватара и плейлистов", { skip: !chromium && "playwright-core не установлен" }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const external = [];
  let account = { connected: false };
  let subscriptions = { artists: [] };
  try {
    await page.addInitScript(() => { window.__TAURI__ = { core: { invoke: async () => null } }; });
    await setupRoute(page, external, {
      api: (route, url) => {
        const p = url.pathname;
        if (p === "/api/music/artist/UCtest") return json(route, ARTIST);
        if (p === "/api/music/account") return json(route, account);
        if (p === "/api/music/subscriptions") return json(route, subscriptions);
        if (p === "/api/music/history") return json(route, [HOME_SONG]);
        if (p === "/api/music/catalog") return json(route, []);
        if (p === "/api/music/youtube-session") return json(route, { connected: false });
        if (p.startsWith("/api/music/")) return json(route, {});
        return standardApi(route, url);
      },
    });
    await page.goto(`${DESKTOP}/`, { waitUntil: "domcontentloaded" });
    await waitCard(page, "Home Row Song", "https://good.example/home-song.jpg");
    await page.evaluate(() => music.openArtist("UCtest"));
    await waitCard(page, "Album Card", "https://good.example/album.jpg");
    await waitCard(page, "Playlist Card", "https://good.example/pl.jpg");
    await waitLoaded(page, "#home .artist-avatar img", "https://good.example/avatar.jpg");

    account = { connected: true, name: "User", likes: [], likes_count: 0, playlists: [{ browse: "VLPL2", title: "Library Playlist", thumbnail: "https://fail.example/lib-pl.jpg", thumbnails: ["https://good.example/lib-pl.jpg"] }] };
    subscriptions = { artists: [{ browse: "UC2", title: "Library Artist", thumbnail: "https://fail.example/lib-artist.jpg", thumbnails: ["https://good.example/lib-artist.jpg"] }] };
    await page.evaluate(async () => { switchView("library"); await music.library(); });
    await waitLoaded(page, ".library-playlist-card img", "https://good.example/lib-pl.jpg");
    await waitLoaded(page, ".library-artist-card img", "https://good.example/lib-artist.jpg");
  } finally {
    await context.close();
  }
});
