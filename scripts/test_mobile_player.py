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


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=which("chromium"))
        exercise(browser.new_page(viewport={"width": 360, "height": 720},
                                  has_touch=True, is_mobile=True))
        browser.close()
