"""Offline UI smoke test. Requires Playwright for Python and Chromium."""

from pathlib import Path
from shutil import which
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


WEB = Path(__file__).resolve().parents[1] / "web"


def serve_asset(route):
    path = urlsplit(route.request.url).path.strip("/") or "index.html"
    asset = (WEB / path).resolve()
    if WEB in asset.parents and asset.is_file():
        route.fulfill(path=asset)
    else:
        route.abort()


def exercise(page):
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.route("**/*", serve_asset)
    page.goto("https://appassets.androidplatform.net/")
    # Leave bridge requests pending and populate the player without native audio.
    page.evaluate("""() => {
        const track = {id: "test", title: "Bright morning sun",
            artist: "The Other Band", album: "Album", relative_path: "a.mp3"};
        state.tracks = [track];
        state.currentId = track.id;
        document.documentElement.classList.add("has-track");
        updateNowPlaying(track);
    }""")
    page.set_viewport_size({"width": 320, "height": 720})
    assert page.evaluate("""() => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        const buttons = ['#prev', '#play', '#next'].map(box);
        const reduced = matchMedia('(prefers-reduced-transparency: reduce)').matches;
        const blur = getComputedStyle(document.querySelector('#player')).backdropFilter;
        return buttons.every(b => b.width >= 48 && b.height >= 48) &&
               box('#expand').right <= buttons[0].left &&
               buttons[0].right <= buttons[1].left && buttons[1].right <= buttons[2].left &&
               buttons[2].right <= innerWidth && blur === (reduced ? 'none' : 'blur(18px)');
    }""")
    page.evaluate("""() => {
        window.realCommand = android.command;
        android.command = name => window.sentCommand = name;
    }""")
    page.locator("#prev").tap()
    assert page.evaluate("window.sentCommand === 'previous' && !state.fullscreen")
    page.evaluate("() => { android.command = window.realCommand; }")
    page.set_viewport_size({"width": 360, "height": 720})
    # Observe the animation in the release task, before history events run.
    page.evaluate("""() => {
        window.addEventListener('pointerup', () => {
            const anim = document.querySelector('#fullscreen-player').getAnimations()[0];
            window.releaseCurve = anim?.effect.getTiming().easing;
        });
    }""")
    session = page.context.new_cdp_session(page)

    def touch(kind, y=None):
        session.send("Input.dispatchTouchEvent", {
            "type": "touch" + kind,
            "touchPoints": [] if y is None else [{"x": 95, "y": y}],
        })

    def check(opened):
        page.wait_for_function("""opened => state.fullscreen === opened &&
            history.state.fullscreen === opened &&
            !document.querySelector('.player-moving, .pressed')""",
            arg=opened, timeout=5000)
        assert not errors, errors

    cover_width = page.locator(".fs-cover").evaluate("el => el.offsetWidth")
    nav_top = page.locator("#mnav").evaluate("el => el.getBoundingClientRect().top")
    touch("Start", 630)
    assert page.locator("#expand.pressed").count() == 1
    touch("Move", 580)
    touch("Move", 490)
    page.wait_for_function("topY => document.querySelector('#player').getBoundingClientRect().bottom < topY - 130",
                           arg=nav_top, timeout=2000)
    assert page.evaluate("""([width, nav]) => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        const sheet = document.querySelector('#fullscreen-player');
        const opacity = Number(getComputedStyle(sheet).opacity);
        return Math.abs(box('#player').bottom - box('#fullscreen-player').top) < 1 &&
               Math.abs(box('.fs-cover').width - width) < 1 &&
               box('#mnav').top === nav && opacity === 1;
    }""", [cover_width, nav_top])
    assert page.evaluate("""() => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        return box('.fs-cover').bottom < box('#fs-title').top &&
               box('#fs-title').bottom <= box('#fs-artist').top;
    }""")
    page.wait_for_timeout(150)  # Release at rest, below the distance threshold.
    touch("End")
    assert page.evaluate("window.releaseCurve").startswith("cubic-bezier(0.25, 0,")
    check(False)
    touch("Start", 630)
    touch("Move", 500)
    touch("Move", 260)
    touch("End")
    check(True)
    assert page.evaluate("getComputedStyle(document.activeElement).outlineStyle") == "none"
    touch("Start", 202)
    touch("Move", 350)
    touch("Cancel")
    check(True)
    touch("Start", 200)
    touch("Move", 480)
    touch("Move", 600)
    touch("End")
    assert page.evaluate("Boolean(window.releaseCurve)")
    check(False)
    page.touchscreen.tap(80, 630)
    check(True)
    page.evaluate("history.back()")
    check(False)
    page.emulate_media(reduced_motion="reduce")
    page.touchscreen.tap(80, 630)
    check(True)
    page.keyboard.press("Tab")
    assert page.evaluate("getComputedStyle(document.activeElement).outlineStyle") != "none"
    for width, height, top, bottom in [
        (320, 568, 0, 0), (480, 850, 0, 0), (720, 360, 0, 0), (568, 320, 0, 0),
        (320, 568, 24, 48), (360, 680, 32, 48), (393, 873, 45, 24), (720, 360, 24, 0),
    ]:
        page.set_viewport_size({"width": width, "height": height})
        page.evaluate("""([top, bottom]) => {
            const style = document.documentElement.style;
            style.setProperty('--safe-top', top + 'px');
            style.setProperty('--safe-bottom', bottom + 'px');
        }""", [top, bottom])
        assert page.evaluate("""([top, bottom]) => {
            const box = s => document.querySelector(s).getBoundingClientRect();
            const cover = box('.fs-cover');
            return box('.fs-aurora').top === 0 && box('.fs-aurora').bottom === innerHeight &&
                   ['#fs-sound', '#fs-queue', '.fs-mobile-close'].every(s => box(s).top >= top) &&
                   cover.top >= box('#fs-sound').bottom && Math.abs(cover.width - cover.height) < 1 &&
                   box('.fs-pills').bottom <= innerHeight - bottom &&
                   box('#fs-like').right <= innerWidth;
        }""", [top, bottom]), (width, height, top, bottom)
    assert not errors, errors


def exercise_home(page):
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.set_default_timeout(4000)
    page.route("**/*", serve_asset)
    page.goto("https://appassets.androidplatform.net/")
    page.evaluate("""() => {
        const song = {id:"online:youtube:1", title:"Echo", artist:"June"};
        const set = {id:"PL1", name:"Live", playlist:true};
        const album = {id:"AL1", name:"Studio"};
        const sections = {personal:[], recent:[], liked:[], again:[], discover:[]};
        android.request = async path => {
            if (path === "/api/home") return {sections:structuredClone(sections), ratings:{},
                allowed:true, preferences:{mix:"BALANCED", startPage:"sound"}};
            if (path.startsWith("/api/library")) return {entries:[], total_size:0};
            if (path.startsWith("/api/search?")) return [{...song, id:"online:soundcloud:2"}];
            if (path === "/api/artists/A") return {id:"A", name:"June", tracks:[song], albums:[album]};
            if (path === "/api/artists/A/songs") return [song,{...song,id:"online:youtube:3",title:"More"}];
            if (path === "/api/catalogs/A") return [album, set];
            if (path === "/api/sets/PL1") return {...set, tracks:[song]};
            return [];
        };
        window.finishImport = () => {
            sections.personal = sections.liked = [song];
            android.events.dispatchEvent(new CustomEvent("youtube-session",
                {detail:{connected:true,reload:true,count:1,syncing:false}}));
        };
        setLanguage("ru");
        switchView("sound");
    }""")
    button = page.locator("#yt-welcome .primary")
    button.wait_for()
    assert button.evaluate("""b => getComputedStyle(b).backgroundColor === "rgb(255, 255, 255)"
        && getComputedStyle(b).color === "rgb(23, 23, 46)" && b.scrollWidth <= b.clientWidth""")
    page.evaluate("finishImport()")
    page.locator("#sound-soundcloud .sound-card").wait_for()
    assert not button.is_visible()
    page.evaluate("""() => {
        const b=document.createElement("button");
        b.dataset.artist="A";
        document.body.append(b);
        b.click();
    }""")
    page.locator(".artist-section [data-all-songs] svg").tap()
    page.locator("#view-artist .online-row").nth(1).wait_for()
    page.locator("[data-artist-back]").click()
    page.locator(".artist-section [data-catalog] svg").tap()
    page.locator("[data-set]").click()
    page.locator("#view-artist .online-row").wait_for()
    page.locator("[data-artist-back]").click()
    assert page.locator("[data-set]").is_visible()
    assert not errors, errors


def exercise_appearance(page):
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.route("**/*", serve_asset)
    page.goto("https://appassets.androidplatform.net/")
    page.evaluate("switchView('settings')")
    assert page.locator("#appearance").evaluate("el => el.scrollWidth <= el.clientWidth")
    assert page.locator("#appearance .theme-picker, #look-style, #look-glow").count() == 0
    assert page.locator("#color-presets button").count() == 14
    page.locator("#color-presets button").first.tap()
    assert page.evaluate("document.documentElement.style.getPropertyValue('--bg')") == "#000000"
    page.locator("[data-color=secondary]").tap()
    page.locator("#color-hue").fill("0")
    page.locator("#color-field").tap(position={"x": 200, "y": 15})
    picked = page.locator("#color-hex").input_value()
    assert picked.startswith("#e") and picked[3:5] == picked[5:]
    page.reload()
    page.evaluate("switchView('settings')")
    page.locator("[data-color=secondary]").tap()
    assert page.locator("#color-hex").input_value() == picked
    page.locator("#color-hex").fill("#ffffff")
    assert page.evaluate("document.documentElement.style.getPropertyValue('--accent')") == "#ffffff"
    page.locator("[data-color=primary]").tap()
    page.locator("#color-hex").fill("#ffffff")
    assert page.evaluate("document.documentElement.style.getPropertyValue('--accent-ink')") == "#ffffff"
    page.locator("#color-reset").tap()
    assert page.locator("#color-hex").input_value() == "#0b0c0b"
    assert not errors, errors


def exercise_track_menus(page):
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.set_default_timeout(4500)
    page.route("**/*", serve_asset)
    page.goto("https://appassets.androidplatform.net/")
    page.evaluate("""() => {
        const local = {id:"yt:local", relative_path:"yt:local", title:"Arlekin", artist:"June", duration:130};
        const cloud = {id:"online:soundcloud:42", source_id:"42", title:"Arlekin 40 000 — oblivion",
            artist:"Kabel_Naruzhniy", duration:82, soundKey:"sc:kabel/track", source:"soundcloud",
            source_url:"https://soundcloud.com/kabel/track"};
        const list = {id:"road", name:"Road trip", track_keys:[], track_count:0};
        const likes = {id:"sys:liked", name:"Likes", system:true, entries:[cloud], track_count:1};
        window.changes = [];
        android.request = async (path, opts = {}) => {
            if (path === "/api/home") return {sections:{personal:[cloud], recent:[], liked:[cloud]},
                ratings:{[cloud.id]:1}, allowed:true, preferences:{mix:"BALANCED", startPage:"sound"}};
            if (path.startsWith("/api/library")) return {entries:[local], total_size:0};
            if (path.startsWith("/api/search?")) return path.includes("soundcloud") ? [cloud] :
                [{...cloud, id:"online:youtube:5", soundKey:"yt:5", source:"youtube", title:"Arlekin"}];
            if (path === "/api/playlists") return [likes,list];
            if (path === "/api/playlists/sys%3Aliked") return likes;
            if (path.startsWith("/api/playlists/road/tracks")) {
                changes.push([path,opts.method,opts.body]);
                list.track_keys = opts.method === "POST" ? [cloud.soundKey] : [];
                list.track_count = list.track_keys.length;
                return list;
            }
            if (path.startsWith("/api/similar?")) {
                window.seedPath = new URL(path,location.href).searchParams.get("path");
                return {items:[{track:cloud}]};
            }
            return [];
        };
        window.cloud = cloud;
        setLanguage("ru");
        switchView("sound");
        return Promise.all([loadPlaylists(), loadLibrary()]);
    }""")
    def check_menu(selector, local=False):
        page.locator(selector).first.tap()
        sheet = page.locator(".menu-sheet")
        sheet.wait_for()
        assert sheet.locator("[data-download-track]").is_enabled() != local
        assert sheet.locator("[data-export-track]").is_enabled() == local
        assert sheet.locator("[data-delete-disk]").is_enabled() == local
        assert sheet.locator("[data-similar], [data-profile-track], [data-sound-action], summary").count() == 6
        assert sheet.evaluate("el => el.scrollWidth <= el.clientWidth")
        assert not errors, errors

    check_menu("#sound-personal [data-more]")
    assert page.evaluate("dismissTrackMenu()")
    page.locator("#search").fill("arlekin")
    page.locator("#search-soundcloud [data-more]").wait_for()
    assert not page.locator("#online-results [data-save], #online-results [data-sound-action]").count()
    for group in ["library", "youtube", "soundcloud"]:
        check_menu(f"#search-{group} [data-more]", local=group == "library")
        assert page.evaluate("!state.currentId")
        if group != "soundcloud":
            page.evaluate("dismissTrackMenu()")
    page.locator(".menu-playlists summary").tap()
    page.locator("[data-add-to='road']").tap()
    assert page.evaluate("JSON.parse(changes[0][2]).paths[0] === cloud.id")
    page.evaluate("openPlaylist('sys:liked')")
    check_menu("#track-list [data-more]")
    page.locator(".menu-playlists summary").tap()
    page.locator("[data-remove-from='road']").tap()
    assert page.evaluate("changes[1][1] === 'DELETE' && changes[1][0].endsWith('path=sc%3Akabel%2Ftrack')")
    page.evaluate("switchView('offline')")
    check_menu("#track-list [data-more]", local=True)
    page.evaluate("""() => {
        dismissTrackMenu();
        state.queue = [cloud];
        state.currentId = cloud.id;
        document.documentElement.classList.add("has-track");
        setFullscreen(true);
    }""")
    page.wait_for_function("!document.querySelector('.player-moving')")
    for width, height in [(360, 720), (320, 568), (720, 360)]:
        page.set_viewport_size({"width":width,"height":height})
        page.evaluate("""() => {
            cloud.title = "ОченьДлинноеНазваниеБезПробелов".repeat(5);
            updateNowPlaying(cloud);
        }""")
        assert page.evaluate("""() => {
            const box = s => document.querySelector(s).getBoundingClientRect();
            const more = box("#fs-more"), title = box("#fs-title");
            const heading = document.querySelector("#fs-title"), style = getComputedStyle(heading);
            if (style.whiteSpace !== "nowrap" || style.textOverflow !== "ellipsis" ||
                style.overflow !== "hidden" || heading.scrollWidth <= heading.clientWidth ||
                title.height > parseFloat(style.lineHeight) + 1) return false;
            const dots = [...document.querySelectorAll("#fs-more circle")].map(dot => dot.getBoundingClientRect());
            return dots.length === 3 && dots.every(dot => dot.left === dots[0].left && dot.width > 4) &&
                dots[0].bottom < dots[1].top && dots[1].bottom < dots[2].top &&
                more.width >= 48 && more.height >= 48 && more.right <= innerWidth &&
                title.right <= more.left && title.bottom <= box("#fs-artist").top &&
                Math.abs(more.top + more.height/2 - title.top - title.height/2) <= 1 &&
                box(".fs-pills").bottom <= innerHeight;
        }"""), (width, height)
    page.set_viewport_size({"width":360,"height":720})
    check_menu("#fs-more")
    assert page.locator(".menu-meta strong").evaluate("""el => el.textContent === cloud.title &&
        el.clientHeight >= el.scrollHeight && el.clientWidth >= el.scrollWidth""")
    page.locator(".menu-sheet [data-similar]").tap()
    page.locator("#similar-list [data-more]").wait_for()
    assert page.evaluate("seedPath === cloud.id && !state.fullscreen")
    check_menu("#similar-list [data-more]")
    page.evaluate("""() => {
        window.commands = [];
        android.command = async (name, body) => { commands.push([name, body]); return true; };
        mySound.player({id:cloud.id, radio:true, playing:true, queue:[cloud], index:0});
    }""")
    page.locator(".menu-sheet [data-sound-action=seed]").tap()
    page.wait_for_function("commands.length === 1")
    assert page.evaluate("commands[0][0] === 'radio' && commands[0][1].similar && commands[0][1].id === cloud.id")
    page.evaluate("mySound.start()")
    assert page.evaluate("commands[1][0] === 'pause'")
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=which("chromium"))
        exercise(browser.new_page(viewport={"width": 360, "height": 720},
                                  has_touch=True, is_mobile=True))
        exercise_appearance(browser.new_page(viewport={"width": 320, "height": 568},
                                             has_touch=True, is_mobile=True))
        exercise_home(browser.new_page(viewport={"width": 360, "height": 720},
                                       has_touch=True, is_mobile=True))
        exercise_track_menus(browser.new_page(viewport={"width": 360, "height": 720},
                                              has_touch=True, is_mobile=True))
        browser.close()
