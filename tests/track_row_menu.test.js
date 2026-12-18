// Playwright Chrome без сервера. Запуск: NODE_PATH=<.../node_modules> node --test tests/track_row_menu.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
let chromium; try { chromium = require(require.resolve("playwright-core")).chromium; } catch { /* необязательно */ }
const WEB = path.join(__dirname, "..", "web");
const ORIGIN = "http://soundtube.test";
const LOCAL = { id: "local-1", title: "Sunrise Local", artist: "Local Artist", album: "Demo", duration: 180, relative_path: "Local Artist/Sunrise.mp3", size: 1024, source: "youtube", source_id: "LocSaved001", source_url: "https://www.youtube.com/watch?v=LocSaved001" };
const YT = { id: "youtube:Zx8Kp2LmQa1", source: "youtube", source_id: "Zx8Kp2LmQa1", source_url: "https://www.youtube.com/watch?v=Zx8Kp2LmQa1", title: "Sunny YouTube", artist: "YT Artist", duration: 201, thumbnail: "" };
const SC = { id: "soundcloud:1234567890", source: "soundcloud", source_id: "1234567890", source_url: "https://soundcloud.com/artist/sunny-cloud", title: "Sunny SoundCloud", artist: "SC Artist", duration: 187, thumbnail: "" };
const YT_LIKED = { ...YT, id: "youtube:LikedVideo1", source_id: "LikedVideo1", source_url: "https://www.youtube.com/watch?v=LikedVideo1", title: "Liked Song", artist: "YT Artist", duration: 190, thumbnail: "", liked: true };
const SIMILAR = { items: [
  { state: "ready", track: { ...YT, id: "youtube:SimilarVid1", source_id: "SimilarVid1", source_url: "https://www.youtube.com/watch?v=SimilarVid1", title: "Similar Song" } },
  { state: "missing", title: "Missing Song", artist: "Ghost Artist" },
] };
function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json; charset=utf-8", body: JSON.stringify(body) });
}
function mockApi(route, url) {
  const p = url.pathname;
  if (p === "/api/library") return json(route, { entries: [LOCAL], total_size: LOCAL.size });
  if (p === "/api/playlists") return json(route, [{ id: "pl1", name: "Road", track_count: 1, cover_path: null }]);
  if (p === "/api/playlists/pl1") return json(route, { id: "pl1", name: "Road", missing: 0, entries: [LOCAL] });
  if (p === "/api/search") return json(route, [url.searchParams.get("source") === "youtube" ? YT : SC]);
  if (p === "/api/similar") return json(route, SIMILAR);
  if (p === "/api/music/account") return json(route, { connected: true, likes: [YT_LIKED], playlists: [] });
  if (p === "/api/music/subscriptions") return json(route, { artists: [] });
  if (p === "/api/music/history") return json(route, []);
  if (p === "/api/music/catalog") return json(route, [YT]);
  if (p === "/api/music/rate") return json(route, { liked: false });
  if (p === "/api/music/artist/artist1") return json(route, { name: "Local Artist", browse_id: "artist1", subscribed: false, songs: [LOCAL, YT], related: [], albums: [], singles: [], playlists: [] });
  if (p === "/api/jobs") return json(route, []);
  if (p === "/api/update") return json(route, { update_available: false, latest: "" });
  if (p === "/api/health") return json(route, { ok: true });
  if (/^\/api\/(artwork|stream|online\/)/.test(p)) return route.fulfill({ status: 204, body: "" });
  return json(route, { detail: `unmocked ${p}` }, 404);
}
function installRoutes(page) {
  return page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/api/")) return mockApi(route, url);
    const relative = decodeURIComponent(url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, ""));
    const file = path.resolve(WEB, relative);
    if (!file.startsWith(path.resolve(WEB) + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return route.fulfill({ status: 404, body: "" });
    }
    return route.fulfill({ path: file });
  });
}
async function checkMenu(page, scope, rowIndex = 0) {
  const row = page.locator(`${scope} .track-row`).nth(rowIndex);
  await row.waitFor({ state: "visible", timeout: 8000 });
  const layout = await row.evaluate((el) => {
    const more = el.querySelectorAll(".row-action[data-more]");
    const rect = more[0]?.getBoundingClientRect(), edge = el.getBoundingClientRect();
    return { actions: el.querySelectorAll(".row-action").length, more: more.length, ok: !!rect && rect.width > 0 && rect.height > 0 && rect.left >= edge.left + edge.width / 2 };
  });
  assert.equal(layout.actions, 1, `${scope}: ровно одна .row-action`);
  assert.equal(layout.more, 1, `${scope}: ровно одна .row-action[data-more]`);
  assert.ok(layout.ok, `${scope}: кнопка ... видна справа`);
  const playsBefore = await page.evaluate(() => window.__playCalls);
  await row.locator(".row-action[data-more]").click();
  const menu = page.locator(".track-menu");
  await menu.waitFor({ state: "visible", timeout: 3000 });
  assert.ok(await menu.locator(".track-menu-header").count(), `${scope}: нет .track-menu-header`);
  assert.equal(await page.evaluate(() => window.__playCalls), playsBefore, `${scope}: открытие меню вызвало play()`);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 });
}
test("строки треков: одна видимая ... справа, меню открывается без play() и закрывается Escape", { skip: !chromium && "playwright-core не установлен" }, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
      window.__playCalls = 0;
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (...args) { window.__playCalls += 1; return play.apply(this, args); };
    });
    await installRoutes(page);
    await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
    await checkMenu(page, "#track-list"); // библиотека
    // очередь: запускаем первую строку и открываем панель очереди
    await page.locator("#track-list .track-row").first().click();
    await page.locator("#queue-toggle").click();
    await page.waitForSelector("#queue-list .track-row.queue-row", { timeout: 8000 });
    await checkMenu(page, "#queue-list"); // очередь
    await page.locator("#queue-close").click();
    // похожие: пункт «Похожие» в меню строки библиотеки
    await page.locator("#track-list .track-row .row-action[data-more]").first().click();
    await page.waitForSelector(".track-menu [data-similar]", { timeout: 3000 });
    await page.locator(".track-menu [data-similar]").click();
    await page.waitForSelector("#similar-list .track-row", { timeout: 8000 });
    await checkMenu(page, "#similar-list"); // похожие: готовый трек
    await checkMenu(page, "#similar-list", 1); // похожие: missing-трек
    await page.locator("#similar-back").click();
    await page.waitForTimeout(300);
    await page.locator('#playlists [data-playlist="pl1"]').click();
    await page.waitForFunction(() => document.querySelector("#tracks-title")?.textContent === "Road");
    await checkMenu(page, "#track-list"); // плейлист
    await page.locator("#search").fill("sun");
    for (const scope of ["#search-library", "#search-youtube", "#search-soundcloud"]) {
      await checkMenu(page, scope); // локальный и онлайн-поиск
    }
  } finally {
    await browser.close();
  }
});
test("страница исполнителя, экран лайков и мобильное меню (music включён)", { skip: !chromium && "playwright-core не установлен" }, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  async function musicPage(width, height) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.addInitScript(() => {
      window.__TAURI__ = {};
      window.__playCalls = 0;
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (...args) { window.__playCalls += 1; return play.apply(this, args); };
    });
    await installRoutes(page);
    await page.goto("http://127.0.0.1/", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => typeof switchView === "function" && typeof music !== "undefined" && music.enabled);
    return page;
  }
  try {
    const page = await musicPage(1280, 800);
    // страница исполнителя: песни — те же строки с меню
    await page.evaluate(async () => { await music.openArtist("artist1"); });
    await page.waitForSelector(".artist-songs .track-row", { timeout: 8000 });
    await checkMenu(page, ".artist-songs"); // страница исполнителя
    // лайки: в библиотеке только компактная ссылка, полный список — отдельным экраном с «Назад»
    await page.evaluate(() => switchView("library"));
    await page.waitForSelector(".library-likes-link", { timeout: 8000 });
    assert.equal(await page.locator(".library-likes-link").count(), 1, "лайки: одна компактная ссылка в библиотеке");
    assert.equal(await page.locator("#library-sections .track-row").count(), 0, "лайки: полного списка в библиотеке нет");
    await page.locator(".library-likes-link").click();
    await page.waitForSelector("#likes-back", { timeout: 5000 });
    assert.ok(await page.locator("#likes-back").isVisible(), "лайки: кнопка «Назад» видна");
    await checkMenu(page, "#track-list"); // экран лайков
    await page.locator("#likes-back").click();
    await page.waitForSelector(".library-likes-link", { timeout: 5000 });
    assert.ok(await page.locator("#likes-back").isHidden(), "лайки: возврат в библиотеку скрывает «Назад»");
    await page.close();

    // мобильная раскладка: та же строка, меню — bottom-sheet
    const mobile = await musicPage(405, 900);
    await mobile.evaluate(() => switchView("library"));
    await checkMenu(mobile, "#track-list"); // mobile библиотека
    await mobile.locator("#track-list .track-row .row-action[data-more]").first().click();
    const menu = mobile.locator(".track-menu");
    await menu.waitFor({ state: "visible", timeout: 3000 });
    const box = await menu.boundingBox();
    assert.ok(box && box.x < 30 && box.y + box.height > 900 - 40, `mobile: меню снизу на всю ширину (${JSON.stringify(box)})`);
    await mobile.keyboard.press("Escape");
    await mobile.close();
  } finally {
    await browser.close();
  }
});
