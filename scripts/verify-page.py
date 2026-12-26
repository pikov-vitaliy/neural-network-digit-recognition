"""Browser acceptance of the page around the networks: languages, theme, pictures, saved models, storage, keyboard, print, layout, texts.

    node bin/digit-lab.js --no-open --port 4173
    python scripts/verify-page.py [--only name,name] [--out folder]

DIGIT_LAB_URL is the address of the lab (default http://127.0.0.1:4173/).
DIGIT_LAB_OLD_URL is a running lab of version 1.1.0 (default http://127.0.0.1:4214/). Models trained there have to open here:
    git worktree add ../lab-1.1.0 v1.1.0
    node ../lab-1.1.0/bin/digit-lab.js --no-open --port 4214
Exit codes: 0 every check passed, 1 a check failed, 2 wrong call, 3 the lab or a part of the list could not be checked.
Needs Python with Playwright and its own Chromium: playwright install chromium.
"""
import argparse
import base64
import hashlib
import json
import os
import re
import struct
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

from playwright.sync_api import Error as BrowserError
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "docs/audits/codex/2026-11-15-completion/fixtures"
URL = os.environ.get("DIGIT_LAB_URL", "http://127.0.0.1:4173/").rstrip("/")
OLD_URL = os.environ.get("DIGIT_LAB_OLD_URL", "http://127.0.0.1:4214/").rstrip("/")
MLP = "ai-engineers-digit-lab-model-v1"
CNN = "ai-engineers-digit-lab-cnn-v1"
KEYS = {"mlp": MLP, "cnn": CNN}
LANGUAGE, THEME, VIEW = "digit-lab-language", "digit-lab-theme", "digit-lab-view"
SOURCES = ["/", "/ru/", "/styles.css", "/js/start.js", "/js/app.js", "/js/theme.js", "/js/input-controller.js", "/js/model-session.js",
           "/js/model-store.js", "/js/storage.js", "/js/locales/en.js", "/js/locales/ru.js", "/shared/upload.js",
           "/guide.html", "/ru/guide.html", "/guide.css", "/js/guide.js"]
# Twelve epochs from the first weights give these numbers in 1.1.0 and have to give them in every version.
CYCLE = {"mlp": ("0.256554", "90.0%", "75.0%"), "cnn": ("0.004967", "100.0%", "100.0%")}

ONE = [(.38, .32), (.52, .18), (.52, .82)]
FIVE = [(.72, .2), (.32, .2), (.32, .48), (.66, .48), (.7, .74), (.3, .8)]
SEVEN = [(.28, .2), (.72, .2), (.46, .82)]

LOOK = """() => {
  const at = (id) => document.getElementById(id);
  const words = (id) => at(id).textContent.trim();
  const seen = (id) => at(id).getClientRects().length > 0;
  const winner = document.querySelector('#answer-rows .winner');
  return {
    lang: document.documentElement.lang, theme: document.documentElement.dataset.theme, path: location.pathname + location.search,
    kind: at('tab-cnn').getAttribute('aria-current') === 'true' ? 'cnn' : 'mlp',
    digit: at('answer').classList.contains('has-answer') ? Number(winner.dataset.digit) : null,
    shares: [...document.querySelectorAll('#answer-rows .row')].sort((a, b) => a.dataset.digit - b.dataset.digit)
      .map((row) => Number((row.getAttribute('aria-label').match(/\\d+[.,]\\d+/) ?? ['-1'])[0].replace(',', '.'))),
    sheet: words('sheet-note'), live: at('live').checked, frozen: at('frozen').checked, running: at('train-all').classList.contains('running'),
    state: words('train-state'), loss: words('loss-value').replace(',', '.'), train: words('train-accuracy'), held: words('validation-accuracy'),
    epochs: [...at('history-body').rows].map((row) => Number(row.cells[0].textContent)), charts: seen('log-charts'),
    notice: seen('notice') ? words('notice-text') : '', saveNote: seen('save-note') ? words('save-reason') : '', chooses: seen('save-choice'),
    step: words('teach-step'), stepOff: at('teach-step').disabled, focus: document.activeElement.id,
  };
}"""

TRUTH = """async (kind) => {
  const [{ CnnNetwork }, { DigitNetwork }, { prepareGalleryPixels }] = await Promise.all(['cnn-network', 'neural-network', 'image'].map((name) => import(`/shared/${name}.js`)));
  const saved = JSON.parse(localStorage.getItem(kind === 'cnn' ? 'ai-engineers-digit-lab-cnn-v1' : 'ai-engineers-digit-lab-model-v1'));
  const network = kind === 'cnn' ? CnnNetwork.fromJSON(saved.model) : DigitNetwork.fromJSON(saved);
  const manifest = await (await fetch('/samples/manifest.json')).json();
  const pick = (split) => manifest.samples.filter((sample) => sample.split === split)
    .map((sample) => ({ ...sample, pixels: prepareGalleryPixels(Uint8Array.from(atob(sample.pixels), (c) => c.charCodeAt(0))) }));
  const training = network.evaluate(pick('train'));
  return { steps: network.steps, loss: training.loss.toFixed(6), train: `${(training.accuracy * 100).toFixed(1)}%`, held: `${(network.evaluate(pick('validation')).accuracy * 100).toFixed(1)}%` };
}"""

# Pictures are made here, so the check needs no files and no other library.
PICTURE = """async ({ width, height, paper, table, shadow, grain, ink, pen, box, points, type }) => {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  if (paper) { context.fillStyle = paper; context.fillRect(0, 0, width, height); }
  if (points) {
    context.strokeStyle = ink; context.lineWidth = pen; context.lineCap = 'round'; context.lineJoin = 'round';
    context.beginPath();
    points.forEach(([x, y], index) => context[index ? 'lineTo' : 'moveTo'](box[0] + x * box[2], box[1] + y * box[2]));
    context.stroke();
  }
  if (shadow) {
    const fall = context.createLinearGradient(0, 0, width, height);
    fall.addColorStop(0, 'rgba(0,0,0,0)'); fall.addColorStop(1, `rgba(0,0,0,${shadow})`);
    context.fillStyle = fall; context.fillRect(0, 0, width, height);
  }
  if (table) { context.fillStyle = 'rgb(52,40,32)'; context.fillRect(0, 0, table, height); }
  if (grain) {
    const image = context.getImageData(0, 0, width, height);
    let state = 7;
    for (let index = 0; index < image.data.length; index += 4) {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      const noise = ((state >>> 16) % (2 * grain + 1)) - grain;
      for (let part = 0; part < 3; part += 1) image.data[index + part] += noise;
    }
    context.putImageData(image, 0, 0);
  }
  return canvas.toDataURL(type ?? 'image/png', 0.88).split(',')[1];
}"""

# Every visible piece of text has to lie inside the page, its section, its button and whatever cuts it off, and not run into another text.
CUT_TEXT = """(root) => {
  const width = document.documentElement.clientWidth;
  const found = [];
  const lines = [];
  let checked = 0;
  const name = (node) => node.id ? `#${node.id}` : `${node.tagName.toLowerCase()}${node.className && typeof node.className === 'string' ? `.${node.className.trim().replaceAll(' ', '.')}` : ''}`;
  const walker = document.createTreeWalker(document.querySelector(root), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode;
    const parent = text.parentElement;
    if (!text.data.trim() || parent.closest('script, style, noscript, .unseen, .skip, option') || !parent.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
    // Written for screen readers only.
    if (!boxes.length || parent.getBoundingClientRect().width <= 1) continue;
    checked += 1;
    // The line of the answer, the line about a trouble and the way back to the contents lie over the page on purpose.
    for (const box of parent.closest('#peek, #notice, .to-contents') ? [] : boxes) {
      const spare = box.height / 5;  // Lines of one paragraph may touch with the empty part above and below the letters.
      const line = { text, left: box.left, right: box.right, top: box.top + spare, bottom: box.bottom - spare };
      const other = lines.find((seen) => seen.text !== text && Math.min(seen.right, line.right) - Math.max(seen.left, line.left) > 1 && Math.min(seen.bottom, line.bottom) - Math.max(seen.top, line.top) > 1);
      if (other && !parent.closest('table')) found.push(`${name(parent)} "${text.data.trim().slice(0, 40)}": runs into "${other.text.data.trim().slice(0, 40)}"`);
      lines.push(line);
    }
    const left = Math.min(...boxes.map((box) => box.left)), right = Math.max(...boxes.map((box) => box.right));
    const top = Math.min(...boxes.map((box) => box.top)), bottom = Math.max(...boxes.map((box) => box.bottom));
    const say = (why) => found.push(`${name(parent)} "${text.data.trim().slice(0, 40)}": ${why}`);
    let rolls = false;
    for (let host = parent; host && host !== document.documentElement; host = host.parentElement) {
      const style = getComputedStyle(host);
      const box = host.getBoundingClientRect();
      if (style.overflowX === 'auto' || style.overflowX === 'scroll') { rolls = true; break; }
      if (style.display === 'inline') continue;
      const cuts = style.overflowX !== 'visible';
      if ((cuts || host.matches('button, .button, td, th, li, section, .head, .sheet-of-paper, .stages')) && (left < box.left - 1.5 || right > box.right + 1.5)) { say(`sticks out of ${name(host)} by ${Math.round(Math.max(box.left - left, right - box.right))}px`); break; }
      if ((style.overflowY === 'hidden' || style.overflowY === 'clip' || host.matches('button')) && (top < box.top - 3 || bottom > box.bottom + 3)) { say(`is cut in height by ${name(host)}`); break; }
      // The picture of the network and the names above it reach the answer over the gap between the columns.
      if (host.matches('.stages')) break;
    }
    if (!rolls && (left < -1 || right > width + 1)) say(`is outside the page of ${width}px`);
  }
  return { checked, found: [...new Set(found)].slice(0, 6), wide: document.documentElement.scrollWidth - width };
}"""

WORDS = """() => {
  const texts = new Set([document.title, document.querySelector('meta[name=description]').content]);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('script, style, noscript, #language') && walker.currentNode.data.trim()) texts.add(walker.currentNode.data.trim());
  for (const node of document.body.querySelectorAll('[aria-label], [title], [alt], [placeholder]')) {
    if (node.closest('#language')) continue;
    for (const name of ['aria-label', 'title', 'alt', 'placeholder']) if (node.getAttribute(name)) texts.add(node.getAttribute(name));
  }
  return [...texts];
}"""


class CannotCheck(Exception):
    """Something the check needs is out of reach, so nothing is known about the lab."""


class Report:
    def __init__(self):
        self.results, self.skipped, self.scenario = [], [], None

    def check(self, passed, what, detail=""):
        self.results.append({"scenario": self.scenario, "check": what, "passed": bool(passed), "detail": "" if passed else str(detail)[:900]})
        if not passed:
            print(f"  FAILED  {self.scenario}: {what}. {str(detail)[:900]}", flush=True)

    @property
    def failed(self):
        return [result for result in self.results if not result["passed"]]


report = Report()
check = report.check


def equal(actual, expected, what):
    check(actual == expected, what, f"Expected {expected!r}, got {actual!r}")


def fetch(address):
    try:
        with urllib.request.urlopen(address, timeout=10) as response:
            return response.read()
    except (urllib.error.URLError, OSError) as error:
        raise CannotCheck(f"{address} does not answer: {error}") from error


def status_of(address):
    try:
        with urllib.request.urlopen(address, timeout=10) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (urllib.error.URLError, OSError) as error:
        raise CannotCheck(f"{address} does not answer: {error}") from error


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise CannotCheck(f"Cannot read {path}: {error}") from error


# --- the browser ----------------------------------------------------------------------------------

class Lab:
    """Pages of one scenario. Every message of their consoles counts, unless the scenario has caused it on purpose."""

    def __init__(self, browser, data):
        self.browser, self.data = browser, data
        self.contexts, self.pages, self.problems, self.expected = [], [], [], []

    def context(self, width=1440, height=1000, **options):
        context = self.browser.new_context(viewport={"width": width, "height": height}, accept_downloads=True, **options)
        self.contexts.append(context)
        return context

    def page(self, context=None):
        page = (context or self.context()).new_page()
        page.set_default_timeout(8000)
        page.on("pageerror", lambda error: self.problems.append(f"page error: {error}"))
        page.on("console", lambda message: self.problems.append(f"console: {message.text}") if message.type in ("error", "warning") else None)
        self.pages.append(page)
        return page

    def open(self, path="/", context=None, trained=False):
        page = self.page(context)
        visit(page, path)
        if trained:
            put(page, self.data["trained"])
            page.reload()
            ready(page)
        return page

    def old(self):
        """What a reader of 1.1.0 has in the browser and in the files: made by its real page once in a run."""
        if "old" not in self.data:
            self.data["old"] = train_old(self)
        return self.data["old"]

    def unexpected(self):
        return [problem for problem in self.problems if not any(part in problem for part in self.expected)]

    def close(self):
        for context in self.contexts:
            context.close()


def visit(page, path):
    page.goto(URL + path)
    ready(page)


def ready(page):
    page.wait_for_selector("#lab.ready")
    settle(page)


def settle(page):
    page.evaluate("() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))")


def look(page):
    settle(page)
    return page.evaluate(LOOK)


def without_focus(state):
    """The focus follows the last press. Everything else has to stay as it was."""
    return {name: value for name, value in state.items() if name != "focus"}


def wait(page, test, what, seconds=20):
    """Polls from here: the policy of the page forbids wait_for_function with a string."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = test()
        if value:
            return value
        page.wait_for_timeout(20)
    raise AssertionError(f"Waited {seconds} s for: {what}")


def put(page, items):
    page.evaluate("(items) => { for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value); }", items)


def raw(page, key):
    return page.evaluate("(key) => localStorage.getItem(key)", key)


def both(page):
    return [raw(page, key) for key in KEYS.values()]


def sheet(page):
    return page.locator("#pad").evaluate("(canvas) => canvas.toDataURL()")


def path_of(page, points):
    box = page.locator("#pad").bounding_box()
    return [(box["x"] + box["width"] * x, box["y"] + box["height"] * y) for x, y in points]


def draw(page, points):
    if page.is_enabled("#clear"):
        page.click("#clear")
    at = path_of(page, points)
    page.mouse.move(*at[0])
    page.mouse.down()
    for x, y in at[1:]:
        page.mouse.move(x, y, steps=5)
    page.mouse.up()
    settle(page)


def name_digit(page, digit):
    """The reader says which digit it really is."""
    page.click(f"label.choice:has(#teach-{digit})")
    settle(page)


def press_step(page):
    page.wait_for_timeout(650)  # A second press within 0.6 s is the second half of a double click.
    wait(page, lambda: page.is_enabled("#teach-step"), "the step button")
    page.click("#teach-step")
    settle(page)


def choose(page, sample_id):
    page.click("#gallery-open")
    page.click(f'#gallery-grid [data-id="{sample_id}"]')
    settle(page)


def give_picture(page, content, name, mime="image/png"):
    page.set_input_files("#file", {"name": name, "mimeType": mime, "buffer": content})


def give_model(page, content, name="model.json"):
    page.set_input_files("#model-file", {"name": name, "mimeType": "application/json", "buffer": content if isinstance(content, bytes) else content.encode()})


def notice(page, what):
    text = wait(page, lambda: look(page)["notice"], f"a message about {what}")
    page.click("#notice-close")
    return text


def train_fully(page):
    page.click("#train-all")
    wait(page, lambda: look(page)["running"], "the start of the training")
    wait(page, lambda: not look(page)["running"], "the end of the training", 60)
    return look(page)


def download(page, selector):
    with page.expect_download() as pending:
        page.click(selector)
    return Path(pending.value.path()).read_text(encoding="utf-8")


def train_old(lab):
    try:
        fetch(OLD_URL + "/")
    except CannotCheck as error:
        raise CannotCheck(f"No lab of version 1.1.0. {error}. How to start it is written at the top of this file (DIGIT_LAB_OLD_URL)") from error
    context = lab.context(height=1200)
    page = context.new_page()
    page.goto(OLD_URL + "/")
    if page.locator("#cnn-train-all, #example-cnn").count() == 0 or page.locator("#tab-cnn").count():
        raise CannotCheck(f"{OLD_URL} is not version 1.1.0 of the lab")
    done = lambda key: page.evaluate("(key) => { const saved = JSON.parse(localStorage.getItem(key) ?? 'null'); return (saved?.history?.length === 12) && (saved.model ?? saved).steps === 960; }", key)
    wait(page, lambda: page.is_enabled("#train-all"), "the examples of 1.1.0")
    page.click("#train-all")
    wait(page, lambda: done(MLP), "the training of the fully connected network in 1.1.0", 60)
    wait(page, lambda: page.is_enabled("#export-model"), "the export of 1.1.0")
    files = {"mlp": download(page, "#export-model")}
    page.click("#example-cnn")
    page.click("#cnn-train-all")
    wait(page, lambda: done(CNN), "the training of the convolutional network in 1.1.0", 60)
    wait(page, lambda: page.is_enabled("#cnn-export"), "the export of 1.1.0")
    files["cnn"] = download(page, "#cnn-export")
    storage = page.evaluate("() => ({ ...localStorage })")
    context.close()
    if not all(key in storage for key in KEYS.values()):
        raise CannotCheck(f"1.1.0 has not saved both networks: {list(storage)}")
    return {"storage": storage, "files": files}


# --- the scenarios: languages and theme -----------------------------------------------------------

def language_switch(lab):
    """The other language is the same lab: the sheet, the tab, the answer and the switches go along, there and back."""
    held = lab.data["held"]
    picture = None
    for kind, what in [("cnn", "drawing"), ("mlp", "example"), ("cnn", "picture"), ("mlp", "empty sheet")]:
        page = lab.open(trained=True)
        page.click(f"#tab-{kind}")
        if what == "drawing":
            draw(page, FIVE)
        elif what == "example":
            choose(page, held)
        elif what == "picture":
            picture = picture or base64.b64decode(page.evaluate(PICTURE, clean_picture(SEVEN)))
            give_picture(page, picture, "seven.png")
            wait(page, lambda: "seven.png" in look(page)["sheet"], "the picture on the sheet")
        else:
            page.click("#clear")
        if kind == "cnn":
            page.click("label:has(#frozen)")
        before, canvas = look(page), sheet(page)
        check((before["digit"] is None) == (what == "empty sheet"), f"{what}: the page answers as it should", before["digit"])
        for language, address in [("ru", "/ru/"), ("en", "/")]:
            page.click("#language")
            page.wait_for_url(URL + address)
            ready(page)
            now = look(page)
            equal((now["lang"], now["kind"], now["frozen"], now["live"]), (language, kind, kind == "cnn", True), f"{what}, {language}: the language, the tab and the switches")
            equal((now["digit"], now["shares"]), (before["digit"], before["shares"]), f"{what}, {language}: the answer is the same")
            # A picture comes back as the 16×16 cells the network sees, so its painting is another one.
            if what != "picture":
                equal(sheet(page) == canvas, True, f"{what}, {language}: the sheet is the same to a point")
            page.click(f"#tab-{'mlp' if kind == 'cnn' else 'cnn'}")
            equal(look(page)["frozen"], kind != "cnn" and False, f"{what}, {language}: the other network keeps its own switch")
            page.click(f"#tab-{kind}")
        page.reload()
        ready(page)
        equal(look(page)["shares"], before["shares"], f"{what}: a reload keeps it too")

    page = lab.open(trained=True)
    page.click("label:has(#live)")
    draw(page, FIVE)
    page.click("#language")
    page.wait_for_url(URL + "/ru/")
    ready(page)
    now = look(page)
    equal((now["live"], now["digit"]), (False, None), "“Answer as I draw” stays switched off")
    page.click("#recognize")
    check(look(page)["digit"] is not None, "the drawing is there to be recognised")


def language_memory(lab):
    """English is the default. The chosen language is remembered, and ?lang=en brings English back."""
    context = lab.context(locale="ru-RU")
    page = lab.open("/", context)
    equal((look(page)["lang"], look(page)["path"], raw(page, LANGUAGE)), ("en", "/", None), "the first visit is in English, whatever the browser prefers")
    page.click("#language")
    page.wait_for_url(URL + "/ru/")
    ready(page)
    visit(page, "/")
    equal((look(page)["lang"], look(page)["path"]), ("ru", "/ru/"), "the address / leads to the Russian page after the choice")
    other = lab.open("/", context)
    equal(look(other)["lang"], "ru", "the choice holds in a new tab")
    visit(page, "/?lang=en")
    equal((look(page)["lang"], look(page)["path"]), ("en", "/?lang=en"), "?lang=en opens the English page")
    with context.expect_page() as opened:
        page.click('nav a[href="/guide.html"], header a[href="/guide.html"]')
    opened.value.wait_for_load_state()
    equal((opened.value.url, opened.value.evaluate("() => document.documentElement.lang")), (URL + "/guide.html", "en"), "the guide opened from there is in English")
    visit(page, "/")
    equal(look(page)["lang"], "en", "and so is the lab opened from the guide")
    visit(page, "/ru/")
    page.click("#language")
    page.wait_for_url(URL + "/")
    ready(page)
    visit(page, "/")
    equal((look(page)["lang"], look(page)["path"]), ("en", "/"), "English chosen again is remembered")
    with context.expect_page() as opened:
        page.click("#language", modifiers=["Control"])
    opened.value.wait_for_url(URL + "/ru/")
    equal(look(page)["lang"], "en", "the link opened in a new tab leaves this one alone")


def at_clock(lab, moment, path="/"):
    context = lab.context(timezone_id="Europe/Moscow")
    page = lab.page(context)
    page.clock.install(time=f"2026-10-06T{moment}+03:00")
    visit(page, path)
    return page


def theme_clock(lab):
    """Dark from 20:00 to 07:00 by the clock of the computer, also while the page stays open."""
    for moment, theme in [("06:59:30", "dark"), ("07:00:00", "light"), ("12:00:00", "light"), ("19:59:30", "light"), ("20:00:00", "dark"), ("00:10:00", "dark")]:
        page = at_clock(lab, moment)
        equal(look(page)["theme"], theme, f"opened at {moment}")
        hints = page.get_attribute("#theme", "aria-label")
        equal(hints, f"Switch to the {'light' if theme == 'dark' else 'dark'} theme", f"the button at {moment} names the other theme")
        # The plain script in the head has to decide alone, before the first frame.
        page.route("**/js/app.js", lambda route: route.abort())
        lab.expected.append("net::ERR_FAILED")
        page.reload()
        equal(page.evaluate("() => document.documentElement.dataset.theme"), theme, f"the theme at {moment} is there before the page works")
    for moment, before, after in [("19:59:00", "light", "dark"), ("06:59:00", "dark", "light")]:
        page = at_clock(lab, moment)
        color = lambda: page.evaluate("() => getComputedStyle(document.body).backgroundColor")
        equal(look(page)["theme"], before, f"at {moment}")
        first = color()
        page.clock.fast_forward(61_000)
        equal(look(page)["theme"], after, f"a minute after {moment} the open page changes")
        check(color() != first, f"a minute after {moment} the colours change", first)


def theme_choice(lab):
    """The button wins until the nearest 07:00 or 20:00, over reloads and languages, and then the clock decides again."""
    hour = 3_600_000
    page = at_clock(lab, "12:00:00")
    page.click("#theme")
    equal(look(page)["theme"], "dark", "the button switches to dark at noon")
    page.reload()
    ready(page)
    equal(look(page)["theme"], "dark", "the choice survives a reload")
    page.click("#language")
    page.wait_for_url(URL + "/ru/")
    ready(page)
    equal(look(page)["theme"], "dark", "the choice goes to the other language")
    page.click("#theme")
    equal(look(page)["theme"], "light", "the button switches back")

    page = at_clock(lab, "21:00:00")
    page.click("#theme")
    equal(look(page)["theme"], "light", "the button switches to light in the evening")
    page.clock.fast_forward(9 * hour)
    page.reload()
    ready(page)
    equal(look(page)["theme"], "light", "at 06:00 the choice of the evening still holds")
    page.clock.fast_forward(10 * hour)
    page.reload()
    ready(page)
    page.click("#theme")
    equal(look(page)["theme"], "dark", "at 16:00 the reader takes dark")
    page.click("#theme")
    equal(look(page)["theme"], "light", "and light again")
    page.clock.fast_forward(4 * hour + 60_000)
    equal(look(page)["theme"], "dark", "after 20:00 the choice of the day is over in the open page")
    page.reload()
    ready(page)
    equal(look(page)["theme"], "dark", "and after a reload")


# --- the scenarios: the sheet ---------------------------------------------------------------------

def clean_picture(points):
    return {"width": 480, "height": 480, "paper": "#ffffff", "ink": "#000000", "pen": 40, "box": [40, 40, 400], "points": points}


def likeness(first, second):
    """1 for the same shape. The digit is centred on a grid of whole cells, so one cell to any side is still the same shape."""
    size = (sum(a * a for a in first) * sum(b * b for b in second)) ** .5
    return max(sum(first[y * 16 + x] * second[(y + down) * 16 + x + right] for y in range(1, 15) for x in range(1, 15))
               for down in (-1, 0, 1) for right in (-1, 0, 1)) / size


def pictures(lab):
    """What people bring: a photo with a shadow and the edge of the table, chalk on a board, a transparent PNG."""
    page = lab.open(trained=True)
    page.click("#tab-cnn")
    networks = both(page)

    def read(name, recipe):
        mime = recipe.get("type", "image/png")
        give_picture(page, base64.b64decode(page.evaluate(PICTURE, recipe)), name, mime)
        now = wait(page, lambda: (lambda state: state if name in state["sheet"] or state["notice"] else None)(look(page)), f"the picture {name}")
        # The page writes down what the network gets when it is left: the only place where these 256 numbers can be read.
        page.evaluate("() => dispatchEvent(new Event('pagehide'))")
        view = json.loads(page.evaluate("(key) => sessionStorage.getItem(key)", VIEW))["sheet"]
        return now, view.get("pixels")

    for digit, points in [(5, FIVE), (7, SEVEN)]:
        now, model = read(f"clean-{digit}.png", clean_picture(points))
        equal((now["digit"], now["sheet"], now["notice"]), (digit, f"Your picture: clean-{digit}.png", ""), f"a clean picture of {digit} is read")
        for name, recipe in {
            f"photo-{digit}.jpg": {"width": 900, "height": 1200, "paper": "rgb(226,220,208)", "table": 60, "shadow": .45, "grain": 5, "ink": "rgb(70,75,120)", "pen": 30, "box": [330, 420, 330], "points": points, "type": "image/jpeg"},
            f"chalk-{digit}.png": {"width": 800, "height": 600, "paper": "rgb(38,66,54)", "shadow": .3, "grain": 4, "ink": "rgb(232,232,224)", "pen": 26, "box": [250, 130, 300], "points": points},
            f"clear-dark-{digit}.png": {"width": 400, "height": 400, "paper": None, "ink": "#111122", "pen": 34, "box": [40, 40, 320], "points": points},
            f"clear-white-{digit}.png": {"width": 400, "height": 400, "paper": None, "ink": "#ffffff", "pen": 34, "box": [40, 40, 320], "points": points},
        }.items():
            now, pixels = read(name, recipe)
            equal((now["digit"], now["notice"]), (digit, ""), f"{name} is read as {digit}")
            if pixels is None:
                check(False, f"{name}: the network gets the shape of the digit", "no picture on the sheet")
                continue
            alike = likeness(pixels, model)
            check(alike > .85, f"{name}: the network gets the shape of the digit", f"likeness to the clean picture {alike:.3f}")
    equal(both(page), networks, "pictures do not change the networks")


def refused_pictures(lab):
    """A refused file says why and leaves the sheet, the answer and the networks as they were."""
    page = lab.open(trained=True)
    page.click("#tab-cnn")
    draw(page, FIVE)
    before, canvas, networks = look(page), sheet(page), both(page)
    blank = {"width": 500, "height": 500, "paper": "rgb(228,228,228)", "grain": 4}
    limit = 10 * 1024 * 1024
    for name, content, mime, reason in [
        ("blank.png", base64.b64decode(page.evaluate(PICTURE, blank)), "image/png", "No digit was found"),
        ("notes.txt", b"five", "text/plain", "This is not a picture"),
        ("broken.png", b"\x89PNG not really", "image/png", "cannot read this picture"),
        ("limit.png", b"\0" * limit, "image/png", "cannot read this picture"),
        ("huge.png", b"\0" * (limit + 1), "image/png", "larger than 10 MB"),
    ]:
        give_picture(page, content, name, mime)
        text = notice(page, name)
        check(reason in text, f"{name}: the reason is given", text)
        now = look(page)
        equal((sheet(page) == canvas, now["shares"], now["sheet"], both(page) == networks), (True, before["shares"], before["sheet"], True), f"{name}: nothing else changes")


def live_answer(lab):
    """The answer follows the pen, before it is lifted. Switched off, the page waits for the button."""
    page = lab.open(trained=True)
    page.click("#tab-cnn")
    page.click("#clear")
    at = path_of(page, FIVE)
    page.mouse.move(*at[0])
    page.mouse.down()
    seen, digits = [], []
    for x, y in at[1:]:
        page.mouse.move(x, y, steps=5)
        now = look(page)
        seen.append(tuple(now["shares"]))
        digits.append(now["digit"])
    check(None not in digits and len(set(seen)) == len(seen), "every stretch of the line changes the shares", seen)
    check(digits[-1] == 5 and digits[0] != 5, "the answer becomes 5 while the pen is down", digits)
    page.mouse.up()
    equal(tuple(look(page)["shares"]), seen[-1], "lifting the pen changes nothing")
    page.click("#undo")
    equal(look(page)["digit"], None, "undoing the only line takes the answer away")

    page.click("label:has(#live)")
    draw(page, FIVE)
    equal(look(page)["digit"], None, "switched off, the page keeps the answer back")
    page.click("#recognize")
    equal(tuple(look(page)["shares"]), seen[-1], "the button gives the same answer")
    page.mouse.move(*at[0])
    page.mouse.down()
    page.mouse.move(*at[-1], steps=5)
    equal(look(page)["digit"], None, "a new line takes the old answer away")
    page.mouse.up()


# --- the scenarios: models ------------------------------------------------------------------------

def upgrade(lab):
    """A network trained in 1.1.0 opens with its history and goes on learning from there."""
    old = lab.old()
    page = lab.open()
    put(page, old["storage"])
    page.reload()
    ready(page)
    for kind, key in KEYS.items():
        saved = json.loads(old["storage"][key])
        page.click(f"#tab-{kind}")
        now = look(page)
        equal((now["loss"], now["train"], now["held"]), CYCLE[kind], f"{kind}: the numbers of 1.1.0")
        equal((now["state"], now["epochs"], now["charts"]), ("960 training steps so far.", list(range(1, 13)), True), f"{kind}: the steps and the history of 1.1.0")
        rows = page.locator("#history-body tr").evaluate_all("(rows) => rows.map((row) => [...row.cells].map((cell) => cell.textContent))")
        share = lambda row, *names: next(row[name] for name in names if name in row)
        for shown, row in zip(rows, saved["history"], strict=True):
            check(abs(float(shown[2]) - row["loss"]) < 6e-7 and abs(float(shown[3][:-1]) - 100 * share(row, "trainAccuracy", "train")) < .051
                  and abs(float(shown[4][:-1]) - 100 * share(row, "validationAccuracy", "validation")) < .051 and int(shown[1]) == row["steps"],
                  f"{kind}: epoch {row['epoch']} is the one of 1.1.0", f"{shown} / {row}")
        equal((now["notice"], raw(page, key) == old["storage"][key]), ("", True), f"{kind}: opening changes nothing in the browser")
    for kind, key in KEYS.items():
        page.click(f"#tab-{kind}")
        now = train_fully(page)
        equal((now["epochs"], truth(page, kind)["steps"]), (list(range(1, 25)), 1920), f"{kind}: the training goes on from epoch 13")
        equal([now[name] for name in ("loss", "train", "held")], [truth(page, kind)[name] for name in ("loss", "train", "held")], f"{kind}: the numbers belong to the saved network")


def truth(page, kind):
    return page.evaluate(TRUTH, kind)


def old_files(lab):
    """Files exported by 1.1.0 are accepted and come out again as the same network."""
    old = lab.old()
    page = lab.open()
    for kind, key in KEYS.items():
        page.click(f"#tab-{kind}")
        give_model(page, old["files"][kind], f"{kind}.json")
        wait(page, lambda: look(page)["state"] == "Model loaded: 960 training steps.", f"the {kind} model of 1.1.0")
        now = look(page)
        equal(((now["loss"], now["train"], now["held"]), now["epochs"], now["notice"]), (CYCLE[kind], [], ""), f"{kind}: the numbers of 1.1.0")
        equal(json.loads(download(page, "#export-model")), json.loads(old["files"][kind]), f"{kind}: the exported file is the same network")
        page.reload()
        ready(page)
        page.click(f"#tab-{kind}")
        equal(look(page)["loss"], CYCLE[kind][0], f"{kind}: the network is kept in the browser")


def refused_files(lab):
    """A foreign or damaged file is refused with a reason and changes nothing at all."""
    page = lab.open(trained=True)
    models = {kind: json.loads(lab.data["files"][kind]) for kind in KEYS}

    def spoilt(kind, change):
        model = json.loads(json.dumps(models[kind]))
        change(model)
        return json.dumps(model)

    def weights(model, value):
        model["parameters"]["conv1"]["weights"] = value(model["parameters"]["conv1"]["weights"])

    def huge_weight(model):
        numbers = base64.b64decode(model["layers"][0]["weights"])
        model["layers"][0]["weights"] = base64.b64encode(struct.pack("<f", 1e30) + numbers[4:]).decode()

    cases = {
        "mlp": [
            ("dangerous numbers", spoilt("mlp", huge_weight), "too large to calculate with"),
            ("a model of the other network", json.dumps(models["cnn"]), "convolutional model"),
            ("a foreign file", '{"name": "something else"}', "not a model from this lab"),
            ("a cut file", json.dumps(models["mlp"])[:-200], "not valid JSON"),
            ("other sizes", spoilt("mlp", lambda model: model.update(sizes=[256, 16, 11, 10])), "sizes in this file"),
            ("a wrong counter", spoilt("mlp", lambda model: model.update(steps=-3)), "step counter"),
            ("an unknown version", spoilt("mlp", lambda model: model.update(version=99)), "version is not supported"),
        ],
        "cnn": [
            ("a model of the other network", json.dumps(models["mlp"]), "fully connected model"),
            ("a foreign file", '{"name": "something else"}', "not a model from this lab"),
            ("a cut file", json.dumps(models["cnn"])[:-200], "not valid JSON"),
            ("a missing weight", spoilt("cnn", lambda model: weights(model, lambda values: values[:-1])), "sizes in this file"),
            ("dangerous numbers", spoilt("cnn", lambda model: weights(model, lambda values: [3e38] + values[1:])), "too large to calculate with"),
            ("a wrong counter", spoilt("cnn", lambda model: model.update(steps=1.5)), "step counter"),
        ],
    }
    for kind, limit in [("mlp", 5), ("cnn", 2)]:
        page.click(f"#tab-{kind}")
        before, networks = look(page), both(page)
        check(before["epochs"] == [1, 2, 3], f"{kind}: there is a history to lose", before["epochs"])
        for name, content, reason in [*cases[kind], ("a huge file", b" " * (limit * 1024 * 1024 + 1), f"larger than {limit} MB")]:
            give_model(page, content)
            text = notice(page, name)
            check(reason in text, f"{kind}, {name}: the reason is given", text)
            page.evaluate("() => dispatchEvent(new Event('resize'))")  # Draws the page anew: a silent loss would show.
            equal((both(page) == networks, look(page)), (True, before), f"{kind}, {name}: nothing changes")


def stop_training(lab):
    """Stop keeps what has been learned, the numbers are true and the next cycle goes on with the epochs."""
    for kind, key in KEYS.items():
        page = lab.open()
        page.click(f"#tab-{kind}")
        page.click("#train-all")
        wait(page, lambda: len(look(page)["epochs"]) >= 2, "two epochs")
        equal(page.inner_text("#train-all"), "Stop", f"{kind}: the button stops the training")
        page.click("#train-all")
        now, actual = look(page), truth(page, kind)
        equal((now["running"], now["state"]), (False, f"Stopped. {actual['steps']} steps in all. What it has learned stays."), f"{kind}: the page gives the true number of steps")
        check(160 <= actual["steps"] < 960, f"{kind}: the training is cut in the middle", actual["steps"])
        equal([now[name] for name in ("loss", "train", "held")], [actual[name] for name in ("loss", "train", "held")], f"{kind}: the numbers belong to the saved weights")
        equal(now["epochs"], list(range(1, actual["steps"] // 80 + 1)), f"{kind}: only finished epochs are in the history")
        check(now["digit"] is not None, f"{kind}: the answer is back after the stop")
        saved = raw(page, key)
        page.wait_for_timeout(500)
        equal((raw(page, key) == saved, look(page)["loss"]), (True, now["loss"]), f"{kind}: nothing is trained afterwards")
        again = train_fully(page)
        equal((again["epochs"], truth(page, kind)["steps"]), (list(range(1, len(now["epochs"]) + 13)), actual["steps"] + 960), f"{kind}: the next cycle goes on")


def stop_inside_epoch(lab):
    """Stop in the middle of an epoch saves the steps of the unfinished epoch as well."""
    for kind in KEYS:
        page = lab.open()
        page.click(f"#tab-{kind}")
        inside = 0
        for _ in range(15):
            # An epoch of the first network takes some 50 ms, so the page itself presses Stop as soon as the button says so.
            page.evaluate("""async () => {
              const button = document.querySelector('#train-all');
              button.click();
              for (let frame = 0; !button.classList.contains('running'); frame += 1) {
                if (frame > 60) throw new Error('The training has not started');
                await new Promise((done) => requestAnimationFrame(done));
              }
              button.click();
            }""")
            now = wait(page, lambda: (lambda state: None if state["running"] else state)(look(page)), "the stop")
            count = int(re.search(r"\d+", now["state"])[0])
            actual = truth(page, kind)
            if (actual["steps"], actual["loss"]) != (count, now["loss"]):
                check(False, f"{kind}: every step made is saved", f"page {count}, {now['loss']}; browser {actual}")
                break
            saved = page.evaluate("(key) => JSON.parse(localStorage.getItem(key)).history.at(-1)?.steps ?? 0", KEYS[kind])
            inside += count > saved
            if inside == 2:
                break
        check(inside == 2, f"{kind}: the stop has met an unfinished epoch twice", inside)


def quick_restart(lab):
    """Start pressed right after Stop, as a double click does, gives a normal cycle."""
    for kind in KEYS:
        page = lab.open()
        page.click(f"#tab-{kind}")
        # The first cycle still sleeps between two epochs when the second one starts, and must not touch it on waking up.
        runs = page.evaluate("""async () => {
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          const button = document.querySelector('#train-all');
          const running = () => button.classList.contains('running');
          // A double click: the second press comes before the button has changed.
          button.click(); button.click();
          for (let count = 0; !document.querySelector('#history-body tr'); count += 1) {
            if (count > 600) throw new Error('No epoch has finished');
            await frame();
          }
          button.click();
          await frame(); await frame();
          const stopped = !running();
          button.click();
          await frame(); await frame();
          return [stopped, running()];
        }""")
        equal(runs, [True, True], f"{kind}: the training stops and runs again")
        done = wait(page, lambda: (lambda now: None if now["running"] else now)(look(page)), "the end of the training", 60)
        actual = truth(page, kind)
        equal(done["epochs"], list(range(1, len(done["epochs"]) + 1)), f"{kind}: the history has no gaps")
        check(len(done["epochs"]) >= 13, f"{kind}: the second cycle has all its epochs", done["epochs"])
        equal([done[name] for name in ("loss", "train", "held")], [actual[name] for name in ("loss", "train", "held")], f"{kind}: the numbers belong to the saved weights")
        check(str(actual["steps"]) in done["state"].replace(",", ""), f"{kind}: the page gives the true number of steps", f"{done['state']} / {actual['steps']}")


def reset(lab):
    """Reset asks first, forgets one network completely and leaves the other one alone."""
    fresh = lab.open()
    for kind, key in KEYS.items():
        other = KEYS["cnn" if kind == "mlp" else "mlp"]
        fresh.click(f"#tab-{kind}")
        first = look(fresh)
        page = lab.open(trained=True)
        page.click(f"#tab-{kind}")
        before, networks = look(page), both(page)
        page.click("#reset-model")
        visible = page.locator("#reset-dialog p:visible").all_inner_texts()
        check(len(visible) == 1 and ("fully connected" if kind == "mlp" else "convolutional") in visible[0], f"{kind}: the question names the network", visible)
        page.click("#reset-dialog [data-close]")
        equal((both(page) == networks, without_focus(look(page))), (True, without_focus(before)), f"{kind}: “Cancel” changes nothing")
        page.click("#reset-model")
        page.click("#reset-go")
        now = look(page)
        equal((raw(page, key), raw(page, other) is not None and raw(page, other) in networks), (None, True), f"{kind}: only this network is deleted")
        equal((now["state"], now["epochs"], now["charts"]), ("The weights are random again.", [], False), f"{kind}: the steps and the history are gone")
        equal([now[name] for name in ("loss", "train", "held", "shares")], [first[name] for name in ("loss", "train", "held", "shares")], f"{kind}: the numbers are those of the first visit")
        page.reload()
        ready(page)
        page.click(f"#tab-{kind}")
        equal(look(page)["state"], "Not trained yet: the weights are random.", f"{kind}: nothing comes back after a reload")
        now = train_fully(page)
        equal(((now["loss"], now["train"], now["held"]), now["epochs"]), (CYCLE[kind], list(range(1, 13))), f"{kind}: twelve epochs give the known numbers")


# --- the scenarios: a browser that does not keep anything ------------------------------------------

FULL = """window.storageFull = true;
const set = Storage.prototype.setItem;
Storage.prototype.setItem = function (key, value) {
  if (this === window.localStorage && window.storageFull) throw new DOMException('The quota has been exceeded', 'QuotaExceededError');
  return set.call(this, key, value);
};"""
SILENT = """const set = Storage.prototype.setItem;
Storage.prototype.setItem = function (key, value) { if (this !== window.localStorage) set.call(this, key, value); };"""
FORBIDDEN = """Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Access is denied', 'SecurityError'); } });"""
ALL_FORBIDDEN = FORBIDDEN + FORBIDDEN.replace("localStorage", "sessionStorage")
WARNING = "Your browser could not save the model. Export it before you close the page."
CLOSED = "This browser does not let the page keep anything, so a trained network is lost when the page is closed. Export it if you need it."


def no_storage(lab):
    """Full, silent or forbidden storage: a warning is on the page, and the work goes on."""
    for name, script in [("full", FULL), ("silent", SILENT), ("forbidden", FORBIDDEN), ("everything forbidden", ALL_FORBIDDEN)]:
        context = lab.context()
        context.add_init_script(script)
        page = lab.open("/", context)
        now = look(page)
        equal((now["saveNote"], now["digit"] is not None), ("", True), f"{name}: the page opens and answers")
        equal(now["notice"], CLOSED if "forbidden" in name else "", f"{name}: a storage that is closed altogether is told about at once")
        page.click("#teach-step")
        after = look(page)
        equal((after["saveNote"], after["chooses"]), (WARNING, False), f"{name}: the warning is visible after a step, and there is nothing to choose from")
        check(after["shares"] != now["shares"], f"{name}: the step is made")
        done = train_fully(page)
        equal((done["state"], done["epochs"], done["saveNote"]), ("Done. 961 steps in all.", list(range(1, 13)), WARNING), f"{name}: the training runs to its end and the warning stays")
        draw(page, SEVEN)
        shown = look(page)
        check(shown["digit"] is not None and shown["shares"] != done["shares"], f"{name}: a new drawing gets its answer")
        page.click("#theme")
        check(look(page)["theme"] != shown["theme"], f"{name}: the theme can be switched")
        page.click("#language")
        check(page.is_visible("#leave-dialog"), f"{name}: the page asks before the model is lost")
        # Without the storage of the tab the drawing is lost too.
        lost = ["the fully connected network, 961 training steps"] + (["the drawing on the sheet"] if name == "everything forbidden" else [])
        equal(page.locator("#leave-dialog li:visible > span, #leave-sheet:visible").all_inner_texts(), lost, f"{name}: the question names what would be lost")
        equal(look(page)["focus"], "", f"{name}: the safe answer has the focus")
        equal(json.loads(download(page, "#leave-mlp [data-export]"))["steps"], 961, f"{name}: the model can be exported from the question")
        page.click("#leave-dialog [data-close]")
        equal((page.is_visible("#leave-dialog"), look(page)["shares"]), (False, shown["shares"]), f"{name}: “Stay here” stays")
        page.click("#language")
        page.click("#leave-go")
        page.wait_for_url(URL + "/ru/**")
        ready(page)
        now = look(page)
        equal((now["lang"], now["state"]), ("ru", "Сеть не обучена: веса случайные."), f"{name}: the other language opens with a new network")
        if name != "everything forbidden":
            equal(now["sheet"], "Ваш рисунок", f"{name}: the drawing goes along")
        page.click("#language")
        page.wait_for_url(URL + "/?lang=en")
        ready(page)
        equal(look(page)["lang"], "en", f"{name}: and back")

    # Space may run out in the middle and come back.
    context = lab.context()
    context.add_init_script(FULL.replace("= true", "= false"))
    page = lab.open("/", context)
    page.click("#tab-cnn")
    page.click("#teach-step")
    equal((look(page)["saveNote"], raw(page, CNN) is not None), ("", True), "with space the step is saved")
    saved = raw(page, CNN)
    page.evaluate("() => { window.storageFull = true; }")
    press_step(page)
    equal((look(page)["saveNote"], raw(page, CNN) == saved), (WARNING, True), "without space the warning comes and the older copy stays")
    page.click("#tab-mlp")
    equal(look(page)["saveNote"], "", "the warning belongs to its own network")
    page.click("#tab-cnn")
    page.evaluate("() => { window.storageFull = false; }")
    press_step(page)
    equal((look(page)["saveNote"], json.loads(raw(page, CNN))["model"]["steps"]), ("", 3), "with space again the network is saved and the warning goes away")


def no_examples(lab):
    """Without its examples the lab does not train, but it reads drawings, and the saved networks can be taken away and replaced."""
    trained = lab.data["trained"]
    lab.expected += ["net::ERR_FAILED", "Failed to load resource"]
    for name, answer, reason in [
        ("unavailable", lambda route: route.abort(), "The examples did not load"),
        ("damaged", lambda route: route.fulfill(json={"imageSize": 16, "samples": []}), "The set of examples is damaged"),
    ]:
        context = lab.context()
        page = lab.page(context)
        page.route("**/samples/manifest.json", answer)
        visit(page, "/")
        put(page, trained)
        page.reload()
        ready(page)
        check(reason in notice(page, name), f"{name}: the page says so")
        for kind in KEYS:
            page.click(f"#tab-{kind}")
            draw(page, FIVE)
            now = look(page)
            equal((now["digit"], page.is_enabled("#train-all")), (5, False), f"{name}, {kind}: a drawing is read, there is nothing to train on")
            stored = json.loads(raw(page, KEYS[kind]))
            file = json.loads(download(page, "#export-model"))
            equal(file, stored["model"] if kind == "cnn" else {key: value for key, value in stored.items() if key != "history"}, f"{name}, {kind}: the saved network can be exported")
            page.click("#reset-model")
            page.click("#reset-go")
            settle(page)
            give_model(page, json.dumps(file))
            wait(page, lambda: raw(page, KEYS[kind]), "the network from the file")
            equal((look(page)["digit"], look(page)["shares"]), (5, now["shares"]), f"{name}, {kind}: a network from a file works too")


def late_examples(lab):
    """What the reader has begun while the examples were on their way is not taken over by the first example."""
    page = lab.page()
    waiting = []
    page.route("**/samples/manifest.json", lambda route: waiting.append(route))
    # The picture is decoded only after the examples have come.
    page.add_init_script("""const decode = window.createImageBitmap;
      window.createImageBitmap = async (...values) => { await new Promise((done) => { window.decodeNow = done; }); return decode(...values); };""")
    page.goto(URL + "/")
    wait(page, lambda: waiting, "the request for the examples")
    give_picture(page, base64.b64decode(page.evaluate(PICTURE, clean_picture(SEVEN))), "seven.png")
    wait(page, lambda: page.evaluate("() => Boolean(window.decodeNow)"), "the picture to be chosen")
    waiting[0].continue_()
    ready(page)
    equal((look(page)["sheet"], look(page)["digit"]), ("The sheet is empty", None), "the examples have come, and the sheet still waits for the picture")
    page.evaluate("() => window.decodeNow()")
    now = wait(page, lambda: (lambda state: state if "seven.png" in state["sheet"] else None)(look(page)), "the picture on the sheet")
    check(now["digit"] is not None and not now["notice"], "the picture gets its answer", now["digit"])

    # A file that turns out to be no picture leaves the sheet to the first example, whichever of the two is late.
    for late in ("the file", "the examples"):
        page = lab.page()
        waiting = []
        page.route("**/samples/manifest.json", lambda route: waiting.append(route))
        if late == "the file":
            page.add_init_script("""const decode = window.createImageBitmap;
              window.createImageBitmap = async (...values) => { await new Promise((done) => { window.decodeNow = done; }); return decode(...values); };""")
        page.goto(URL + "/")
        wait(page, lambda: waiting, "the request for the examples")
        give_picture(page, b"not a picture", "broken.png")
        if late == "the examples":
            wait(page, lambda: look(page)["notice"], "a message about the file")
        waiting[0].continue_()
        ready(page)
        if late == "the file":
            equal(look(page)["sheet"], "The sheet is empty", "the sheet still waits for the picture")
            page.evaluate("() => window.decodeNow()")
        now = wait(page, lambda: (lambda state: state if state["digit"] is not None else None)(look(page)), "the first example")
        equal((now["sheet"], bool(now["notice"])), ("Training example, digit 5", True), f"{late} came last: the first example is on the sheet, and the message stays")


CONFLICT = "The browser holds another model of this network, saved in another tab. The one on this page is not saved."


def two_tabs(lab):
    """Two open pages keep their networks in one place of the browser. None of them overwrites the other without a question."""
    context = lab.context()
    first, second = lab.open("/", context), lab.open("/", context)
    first.click("#teach-step")
    settle(first)
    kept = raw(first, MLP)
    equal((json.loads(kept)["steps"], look(second)["saveNote"]), (1, ""), "a page that has learned nothing has nothing to lose")
    second.click("#example-3")
    second.click("#teach-step")
    now = look(second)
    equal((now["saveNote"], now["chooses"], raw(second, MLP) == kept), (CONFLICT, True, True), "its first step does not overwrite the network of the other page")
    done = train_fully(second)
    equal((done["state"], raw(second, MLP) == kept, done["saveNote"]), ("Done. 961 steps in all.", True, CONFLICT), "nor does a whole training")

    second.focus("#save-other")
    second.keyboard.press("Enter")
    now = look(second)
    equal((now["state"], now["epochs"], now["saveNote"], now["focus"]), ("Model loaded: 1 training step.", [], "", "export-model"), "“Load the saved one” takes the network of the other page")
    equal((now["loss"], raw(second, MLP) == kept), (truth(second, "mlp")["loss"], True), "the numbers belong to it, and it stays where it is")

    press_step(second)
    newer = raw(second, MLP)
    equal((json.loads(newer)["steps"], look(second)["saveNote"]), (2, ""), "from there the second page saves as usual")
    now = wait(first, lambda: (lambda state: state if state["saveNote"] else None)(look(first)), "a word about the other page")
    equal((now["saveNote"], now["chooses"]), (CONFLICT, True), "the first page learns that its network is not the saved one any more")
    first.click("#save-mine")
    settle(first)
    equal((raw(first, MLP), look(first)["saveNote"]), (kept, ""), "“Save this one” puts its own network back")

    # The other network has its own place and its own questions.
    first.click("#tab-cnn")
    press_step(first)
    equal((look(first)["saveNote"], raw(first, CNN) is not None, raw(first, MLP) == kept), ("", True, True), "the other network is saved without a question")

    # A reset forgets the network of its own page. The one another page has saved is somebody's work.
    second.click("#reset-model")
    second.click("#reset-go")
    equal((look(second)["saveNote"], raw(second, MLP) == kept), (CONFLICT, True), "a reset does not delete the network of the other page")
    second.click("#save-other")
    second.click("#reset-model")
    second.click("#reset-go")
    equal((look(second)["saveNote"], raw(second, MLP)), ("", None), "a page that has taken the saved network may delete it")
    first.click("#language")
    first.wait_for_url(URL + "/ru/")
    ready(first)
    first.click("#tab-mlp")
    equal((look(first)["state"], raw(first, MLP) == kept), ("Пройден 1 шаг обучения.", True), "a network the other page has deleted is not lost with the change of the language")


# --- the scenarios: hands, eyes and paper ---------------------------------------------------------

def keys_only(lab):
    """A digit can be drawn without a mouse: arrows move the pen, Shift with an arrow draws a line, Space puts a dot."""
    page = lab.open(trained=True)
    page.focus("#clear")
    page.keyboard.press("Enter")
    equal((look(page)["sheet"], look(page)["focus"]), ("The sheet is empty", "pad"), "“Clear” hands the focus over to the empty sheet")
    scroll = page.evaluate("() => scrollY")

    def keys(name, count):
        for _ in range(count):
            page.keyboard.press(name)

    empty = sheet(page)
    keys("ArrowRight", 1)
    moved = sheet(page)
    check(moved != empty and look(page)["sheet"] == "The sheet is empty", "an arrow moves the pen and draws nothing")
    keys("ArrowUp", 4)
    page.keyboard.down("Shift")
    keys("ArrowDown", 9)
    page.keyboard.up("Shift")
    now = look(page)
    equal((now["sheet"], now["digit"]), ("Your drawing", 1), "Shift with an arrow draws a line, and the network reads it")
    keys("ArrowRight", 3)
    page.keyboard.press("Space")
    dotted = look(page)
    check(dotted["shares"] != now["shares"], "Space puts a dot")
    equal(page.evaluate("() => scrollY"), scroll, "the keys do not scroll the page")
    page.keyboard.press("Control+z")
    equal(look(page)["shares"], now["shares"], "one undo takes the dot away")
    page.keyboard.press("Control+z")
    equal(look(page)["sheet"], "The sheet is empty", "the next one takes the whole line")
    page.keyboard.press("Control+z")
    equal(look(page)["digit"], 5, "and the next one brings back the example")

    # The same line with the mouse gives the network the same picture.
    draw(page, [(8.5 / 16, 3.5 / 16), (8.5 / 16, 12.5 / 16)])
    equal(look(page)["shares"], now["shares"], "the keys draw exactly what the mouse draws")
    by_mouse = sheet(page)
    page.click("#train-title")
    equal(sheet(page), by_mouse, "the frame of the pen is not shown to those who draw with the mouse")

    page.focus("#clear")
    page.keyboard.press("Enter")
    equal(look(page)["focus"], "pad", "the sheet has the focus again")
    page.keyboard.press("Tab")
    now = look(page)["focus"]
    check(now.startswith("example-"), "Tab leaves the sheet", now)


def gallery(lab):
    """The window with all examples: the twenty held-out ones are marked, the filter tells them apart, the arrows stay inside."""
    page = lab.open()
    known = json.loads(fetch(URL + "/samples/manifest.json"))["samples"]
    held_out = sorted(sample["id"] for sample in known if sample["split"] == "validation")
    equal((len(known), len(held_out)), (100, 20), "the lab has 100 examples, 20 of them held out")
    page.click("#gallery-open")
    marked = """() => [...document.querySelectorAll('#gallery-grid button')].filter((button) => button.offsetParent)
      .map((button) => ({ id: button.dataset.id, held: button.classList.contains('held'), says: button.getAttribute('aria-label') }))"""
    shown = page.evaluate(marked)
    equal(len(shown), 100, "all of them are shown")
    equal(sorted(item["id"] for item in shown if item["held"]), held_out, "the marked ones are the held-out ones")
    equal(sorted(item["id"] for item in shown if "held-out" in item["says"]), held_out, "a screen reader hears the same")
    for value, expected in (("validation", held_out), ("train", sorted(sample["id"] for sample in known if sample["split"] == "train"))):
        page.select_option("#gallery-filter", value)
        equal(sorted(item["id"] for item in page.evaluate(marked)), expected, f"the filter leaves only {value}")
    page.select_option("#gallery-filter", "all")
    first, second, last = known[0]["id"], known[1]["id"], known[-1]["id"]
    page.focus(f"#gallery-grid [data-id='{first}']")
    for key, expected in (("ArrowLeft", first), ("ArrowUp", first), ("ArrowRight", second), ("Home", first), ("End", last), ("ArrowRight", last), ("ArrowDown", last)):
        page.keyboard.press(key)
        equal(page.evaluate("() => document.activeElement.dataset.id"), expected, f"{key} leads to {expected}")


def neuron_map(lab):
    """The small map of a first-layer neuron shows what its switch says: the weights of all pixels or only what the drawn ones add."""
    page = lab.open(trained=True)
    page.select_option("#neuron-picker", "1:0")
    painted = """() => {
      const canvas = document.createElement('canvas');
      const map = document.getElementById('neuron-map');
      [canvas.width, canvas.height] = [map.width, map.height];
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(map, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const at = (x, y) => data[(Math.floor(y) * canvas.width + Math.floor(x)) * 4 + 3];
      const [w, h] = [canvas.width / 16, canvas.height / 16];
      const cells = [];
      for (let row = 0; row < 16; row += 1) for (let column = 0; column < 16; column += 1) cells.push(at((column + 0.5) * w, (row + 0.5) * h) > 0);
      return cells;
    }"""
    drawn = page.evaluate("""async () => {
      const { prepareGalleryPixels } = await import('/shared/image.js');
      const { samples } = await (await fetch('/samples/manifest.json')).json();
      const first = samples.find(({ label, split }) => label === 5 && split === 'train');
      return [...prepareGalleryPixels(Uint8Array.from(atob(first.pixels), (c) => c.charCodeAt(0)))].map((value) => value > 0);
    }""")
    check(20 < sum(drawn) < 200, "the example has both drawn and empty pixels", sum(drawn))
    settle(page)
    adds = page.evaluate(painted)
    strays = [index for index, value in enumerate(adds) if value and not drawn[index]]
    equal((page.get_attribute("#values-addend", "aria-pressed"), strays), ("true", []), "an empty pixel adds nothing")
    check(sum(adds) > sum(drawn) / 2, "the drawn ones add something", sum(adds))
    page.click("#values-weight")
    settle(page)
    weights = page.evaluate(painted)
    check(sum(weights) > 200 and sum(weights) > sum(adds), "every pixel has a weight, drawn or not", (sum(weights), sum(adds)))


def answer_lines(lab):
    """The lines that build the answer end beside the row of the digit the network names, in both networks."""
    for kind in KEYS:
        context = lab.context(1440, 1000, reduced_motion="reduce")
        # The lines are drawn on a layer as large as the picture, so their place is taken as a share of its width and height.
        context.add_init_script("""(() => {
          let frame = 0;
          const count = () => { frame += 1; requestAnimationFrame(count); };
          requestAnimationFrame(count);
          const lines = window.drawnLines = [];
          const { bezierCurveTo } = CanvasRenderingContext2D.prototype;
          CanvasRenderingContext2D.prototype.bezierCurveTo = function (...at) {
            const end = this.getTransform().transformPoint(new DOMPoint(at[4], at[5]));
            // Only the picture on the screen counts: the last one drawn.
            if (lines[0]?.frame !== frame) lines.length = 0;
            lines.push({ frame, x: end.x / this.canvas.width, y: end.y / this.canvas.height });
            return bezierCurveTo.apply(this, at);
          };
        })()""")
        page = lab.open("/", context, trained=True)
        if kind == "cnn":
            page.click("#tab-cnn")
        named = set()
        for digit in (3, 8, 0):
            page.evaluate("() => scrollTo(0, 0)")
            page.click(f"#example-{digit}")
            settle(page)
            page.wait_for_timeout(200)
            found = page.evaluate("""() => {
              const frame = [...document.querySelectorAll('#network-canvas, #cnn-canvas')].find((canvas) => canvas.offsetParent).getBoundingClientRect();
              const right = Math.max(...window.drawnLines.map(({ x }) => x));
              const ends = window.drawnLines.filter(({ x }) => Math.abs(x - right) < 0.002).map(({ y }) => frame.top + y * frame.height);
              const row = document.querySelector('#answer-rows .winner').getBoundingClientRect();
              return { lines: ends.length, stray: ends.filter((y) => y < row.top || y > row.bottom).length };
            }""")
            named.add(look(page)["digit"])
            check(found["lines"] >= 5 and found["stray"] == 0, f"{kind}: every line of the answer for a {digit} ends at the row of the named digit", found)
        check(len(named) > 1, f"{kind}: the examples have led to different rows", named)


def first_steps(lab):
    """What a visitor meets: a guess, a way to train the network right there, and the answer in sight on a phone."""
    page = lab.open()
    now = look(page)
    equal((page.inner_text("#answer-note"), page.inner_text("#answer-train")), ("The network is guessing: its weights are random.", "Train it on 80 examples"), "an untrained network says so and offers a training")
    page.focus("#answer-train")
    page.keyboard.press("Enter")
    equal((look(page)["running"], look(page)["focus"], page.inner_text("#train-all")), (True, "train-all", "Stop"), "the training starts, and the button that stops it has the focus")
    wait(page, lambda: not look(page)["running"], "the end of the training", 60)
    now = look(page)
    equal((now["digit"], page.inner_text("#answer-note"), page.is_visible("#answer-train")), (5, "Correct: this example is 5.", False), "a trained network reads the example, and the offer is gone")
    page.click("#reset-model")
    page.click("#reset-go")
    settle(page)
    check(page.is_visible("#answer-train"), "after a reset the offer is back")
    page.click("label:has(#frozen)")
    settle(page)
    check(not page.is_visible("#answer-train"), "frozen weights cannot be trained, so nothing is offered")

    phone = lab.open("/", lab.context(390, 700, has_touch=True, is_mobile=True), trained=True)
    equal(phone.inner_text("#peek"), f"Looks like 5, {phone.inner_text('#answer-5 .row-share')}", "on a phone the answer is at the edge of the screen while it is out of sight")
    phone.tap("#peek")
    wait(phone, lambda: not phone.is_visible("#peek"), "the line goes away")
    equal(look(phone)["focus"], "answer", "a tap on it leads to the answer")
    box = phone.locator("#answer-line").bounding_box()
    check(0 <= box["y"] < 700, "the answer is in sight", box)
    phone.locator("#log-title").scroll_into_view_if_needed()
    wait(phone, lambda: phone.is_visible("#peek"), "the line comes back when the answer is out of sight")
    small = phone.evaluate("""() => [...document.querySelectorAll('main button, main select, main .link, main label.check, header button, header a')]
      .filter((node) => node.checkVisibility({ visibilityProperty: true })).map((node) => [node.id || node.className || node.textContent.trim(), Math.round(node.getBoundingClientRect().height)]).filter(([, height]) => height < 44)""")
    equal(small, [], "everything a finger has to hit is at least 44 pixels high")


def paper_and_contrast(lab):
    """A print is light at any hour and has its pictures. With the colours of the system nothing disappears."""
    ink = """(id) => {
      const canvas = document.getElementById(id);
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let dark = 0, light = 0, painted = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] < 200) continue;
        painted += 1;
        const sum = data[index] + data[index + 1] + data[index + 2];
        if (sum < 180) dark += 1;
        if (sum > 640) light += 1;
      }
      return { painted: painted / (data.length / 4), dark: dark / (painted || 1), light: light / (painted || 1) };
    }"""
    lab.expected.append("willReadFrequently")  # It is the check that reads the pictures back.
    for kind, canvas in [("mlp", "network-canvas"), ("cnn", "cnn-canvas")]:
        context = lab.context(1280, 700)
        page = lab.open("/", context, trained=True)
        if look(page)["theme"] != "dark":
            page.click("#theme")
        page.click(f"#tab-{kind}")
        settle(page)
        page.evaluate("""(id) => {
          window.prints = [];
          for (const name of ['beforeprint', 'afterprint']) {
            addEventListener(name, () => {
              const node = document.getElementById(id);
              const { data } = node.getContext('2d').getImageData(0, 0, node.width, node.height);
              let dark = 0;
              let painted = 0;
              for (let index = 0; index < data.length; index += 4) {
                if (data[index + 3] < 200) continue;
                painted += 1;
                dark += data[index] + data[index + 1] + data[index + 2] < 180;
              }
              prints.push({ name, theme: document.documentElement.dataset.theme, painted, dark });
            });
          }
        }""", canvas)
        paper = page.pdf(format="A4", print_background=True)
        prints = page.evaluate("() => window.prints")
        equal([(entry["name"], entry["theme"]) for entry in prints], [("beforeprint", "light"), ("afterprint", "dark")], f"{kind}: the paper is light, and the page is dark again afterwards")
        check(prints and prints[0]["painted"] > 5000 and prints[0]["dark"] > 500, f"{kind}: the picture is painted with dark ink before the page goes to paper", prints)
        check(len(paper) > 30_000, f"{kind}: the print is not empty", len(paper))
        page.emulate_media(media="print")
        seen = page.evaluate("""() => ['theme', 'gallery-open', 'teach-step', 'motion', 'export-model'].filter((id) => document.getElementById(id).checkVisibility())""")
        equal(seen, [], f"{kind}: buttons do not go to paper")

        page = lab.open("/", lab.context(1280, 900, forced_colors="active"), trained=True)
        page.click(f"#tab-{kind}")
        page.locator(f"#{canvas}").scroll_into_view_if_needed()
        page.wait_for_timeout(100)
        colours = page.evaluate("() => { const probe = document.createElement('i'); document.body.append(probe); probe.style.color = 'CanvasText'; const text = getComputedStyle(probe).color; probe.style.color = 'Canvas'; const paper = getComputedStyle(probe).color; probe.remove(); return [text, paper]; }")
        drawn = page.evaluate(ink, canvas)
        check(colours[0] != colours[1] and drawn["painted"] > .02 and max(drawn["dark"], drawn["light"]) > .02, f"{kind}: with the colours of the system the picture is there", f"{colours} {drawn}")
        check(page.evaluate("() => [...document.querySelectorAll('.row-bar i')].some((bar) => bar.getBoundingClientRect().width > 20 && getComputedStyle(bar).backgroundColor !== getComputedStyle(document.body).backgroundColor)"), f"{kind}: the bars of the answer are seen")


# --- the scenarios: layout and texts --------------------------------------------------------------

WIDTHS = [(320, 640), (390, 844), (768, 1024), (1024, 768), (1440, 900), (1920, 1080)]


def fits(page, place, root="body", least=60):
    settle(page)
    now = page.evaluate(CUT_TEXT, root)
    check(now["wide"] <= 0, f"{place}: no sideways scrolling", f"{now['wide']}px too wide")
    check(now["checked"] >= least and not now["found"], f"{place}: no cut text", f"{now['checked']} texts looked at, {now['found']}")


def layout(lab):
    """No sideways scrolling and no cut text on six widths, in both languages, for both networks and in every window."""
    for path in ("/", "/ru/"):
        for width, height in WIDTHS:
            page = lab.open(path, lab.context(width, height), trained=True)
            choose(page, lab.data["held"])
            page.click("#history-details summary")
            place = f"{path} {width}px"
            fits(page, f"{place}, fully connected")
            page.select_option("#neuron-picker", "1:3")
            fits(page, f"{place}, a neuron of the first layer")
            page.click("#tab-cnn")
            for stage in ("conv1", "conv2", "pool2", "flat", "output"):
                page.click(f"[data-stage={stage}]")
                fits(page, f"{place}, convolutional, {stage}")
            for button, dialog in [("#gallery-open", "#gallery-dialog"), ("#plan-open", "#plan-dialog"), ("#reset-model", "#reset-dialog"), ("#cnn-all", "#table-dialog")]:
                if button == "#plan-open" and not page.is_visible(button):
                    continue  # The lesson plan is for wide screens only.
                page.click(button)
                fits(page, f"{place}, the window {dialog}", dialog, 3)
                page.keyboard.press("Escape")
            page.click("#tab-mlp")
            page.click("#example-3")
            page.click("#teach-walk")
            for stage in range(6):
                fits(page, f"{place}, the lesson, stage {stage + 1}", "#teacher-dialog", 15)
                if stage < 5:
                    page.click("#teacher-next")
            page.keyboard.press("Escape")


PROJECTORS = [(960, 600), (1024, 768), (1100, 800), (1152, 864), (1280, 720), (1366, 768), (1440, 900), (1920, 1080), (2560, 1440)]


def zoom(lab):
    """Zoom makes the page larger on every projector, nothing runs off the edge, and the same button takes it back, also after a reload."""
    letters = "() => parseFloat(getComputedStyle(document.getElementById('sheet-title')).fontSize)"
    state = "() => [document.documentElement.classList.contains('large'), document.getElementById('large').getAttribute('aria-pressed')]"
    for path in ("/", "/ru/"):
        for width, height in PROJECTORS:
            place = f"{path} {width}px"
            page = lab.open(path, lab.context(width, height), trained=True)
            choose(page, lab.data["held"])
            before = page.evaluate(letters)
            page.click("#large")
            check(page.evaluate(letters) > before * 1.1, f"{place}: the text is larger", f"{before}px, then {page.evaluate(letters)}px")
            for button in ("#large", "#plan-open", "#language", "#theme"):
                check(page.is_visible(button), f"{place}: {button} is still there")
            fits(page, f"{place}, large, fully connected")
            page.select_option("#neuron-picker", "1:3")
            fits(page, f"{place}, large, a neuron of the first layer")
            page.click("#tab-cnn")
            for stage in ("conv1", "conv2", "output"):
                page.click(f"[data-stage={stage}]")
                fits(page, f"{place}, large, convolutional, {stage}")
            page.reload()
            ready(page)
            equal(page.evaluate(state), [True, "true"], f"{place}: the page stays large after a reload")
            page.click("#large")
            equal([page.evaluate(state), page.evaluate(letters)], [[False, "false"], before], f"{place}: the same button returns the usual size")
            page.reload()
            ready(page)
            equal([page.evaluate(state), page.evaluate(letters)], [[False, "false"], before], f"{place}: and it stays usual after a reload")
        page = lab.open(path, lab.context(390, 844))
        check(not page.is_visible("#large"), f"{path} 390px: a phone does not have the button")


# Names of functions and formats, the address of the author and the labels of formulas: the same in every language.
SAME_WORDS = {"sigmoid", "softmax", "max", "exp", "ln", "png", "jpeg", "webp", "gif", "bmp", "json", "pikov", "expert", "shift"}


def wrong_words(language, texts):
    """Texts that do not belong to the language, texts with an empty place and names of texts instead of the texts."""
    wrong = []
    for text in texts:
        if language == "en" and re.search("[А-Яа-яЁё]", text):
            wrong.append(text)
        if language == "ru" and any(word.lower() not in SAME_WORDS for word in re.findall(r"[A-Za-z]{2,}", re.sub(r"\{\w+\}", "", text))):
            wrong.append(text)
    return wrong


def texts_of(page, state, found):
    settle(page)
    texts = page.evaluate(WORDS)
    check(len(texts) > 100, f"there are texts to look at: {state}", len(texts))
    for text in texts:
        found.setdefault(text, state)


def language_of_texts(lab):
    """Each page speaks one language in every state: buttons, hints, messages, windows, numbers."""
    equal((wrong_words("en", ["Loss", "Сеть"]), wrong_words("ru", ["a = sigmoid(z)", "Сеть", "Loss"])), (["Сеть"], ["Loss"]), "the check itself tells the languages apart")
    for path, language in [("/", "en"), ("/ru/", "ru")]:
        page = lab.open(path, trained=False)
        found = {}
        texts_of(page, "first visit", found)
        page.click("#clear")
        texts_of(page, "an empty sheet", found)
        page.click("label:has(#live)")
        draw(page, FIVE)
        texts_of(page, "waiting for the button", found)
        page.click("label:has(#live)")
        texts_of(page, "no right digit yet", found)
        name_digit(page, 5)
        page.click("#teach-step")
        texts_of(page, "after a step", found)
        page.click("#train-all")
        texts_of(page, "while the network learns", found)
        page.click("#train-all")
        texts_of(page, "after a stop", found)
        put(page, lab.data["trained"])
        page.reload()
        ready(page)
        choose(page, lab.data["held"])
        texts_of(page, "a held-out example", found)
        page.click("#example-2")
        for neuron in ("0:40", "1:3", "2:5", "3:7"):
            if page.locator(f'#neuron-picker option[value="{neuron}"]').count():
                page.select_option("#neuron-picker", neuron)
                texts_of(page, f"neuron {neuron}", found)
        page.click("#values-weight")
        page.click("#neuron-all")
        texts_of(page, "the table of a neuron", found)
        page.keyboard.press("Escape")
        page.click("#teach-walk")
        for stage in range(6):
            texts_of(page, f"the lesson, stage {stage + 1}", found)
            if stage < 5:
                page.click("#teacher-next")
        page.keyboard.press("Escape")
        page.click("label:has(#frozen)")
        texts_of(page, "frozen weights", found)
        page.click("label:has(#frozen)")
        page.click("#tab-cnn")
        for stage in ("input", "conv1", "pool1", "conv2", "pool2", "flat", "output"):
            page.click(f"[data-stage={stage}]")
            texts_of(page, f"stage {stage}", found)
        page.click("[data-stage=conv2]")
        page.click("#cnn-all")
        texts_of(page, "the table of a window", found)
        page.keyboard.press("Escape")
        page.click("#teach-step")
        page.click("#cnn-contributions")
        texts_of(page, "the change of one weight", found)
        page.keyboard.press("Escape")
        give_picture(page, b"five", "1.txt", "text/plain")
        wait(page, lambda: look(page)["notice"], "a refusal")
        texts_of(page, "a refusal", found)
        page.click("#theme")
        texts_of(page, "the other theme", found)

        say = lambda texts: [f"{text!r} ({found[text]})" for text in texts][:8]
        equal(say(wrong_words(language, found)), [], f"{language}: every text is in the language of the page ({len(found)} texts)")
        equal(say([text for text in found if re.search(r"\{\w*\}|undefined|NaN|\[object|^[a-z]+\.[a-zA-Z0-9]+$", text)]), [], f"{language}: no empty places and no names of texts")
        alien = r"\d,\d(?!\d\d)" if language == "en" else r"\d\.\d"
        equal(say([text for text in found if re.search(alien, text)]), [], f"{language}: the decimal sign of the language in every number")
        entries = page.evaluate("async (language) => Object.values((await import(`/js/locales/${language}.js`)).default).flatMap((entry) => (typeof entry === 'string' ? [entry] : Object.values(entry)))", language)
        check(len(entries) > 150 and not wrong_words(language, entries), f"{language}: the messages that were not called up are in the language too", f"{len(entries)}: {wrong_words(language, entries)[:8]}")
        link = page.locator("#language")
        equal((link.get_attribute("aria-label"), link.get_attribute("lang")), ("Русский", "ru") if language == "en" else ("English", "en"), f"{language}: the link to the other language is in that language")


# --- the scenarios: the guide ---------------------------------------------------------------------

GUIDES = [("/guide.html", "en"), ("/ru/guide.html", "ru")]
GUIDE = """() => {
  const marked = [...document.querySelectorAll('#contents [aria-current]')];
  const seen = [...document.querySelectorAll('.guide figure img')].filter((image) => image.checkVisibility()).map((image) => new URL(image.src).pathname);
  return { lang: document.documentElement.lang, theme: document.documentElement.dataset.theme, path: location.pathname, hash: location.hash, marked: marked.map((link) => link.hash), seen };
}"""


def open_guide(lab, path, context=None):
    page = lab.page(context or lab.context(1440, 900, reduced_motion="reduce"))
    page.goto(URL + path)
    page.wait_for_selector(".guide .text section")
    settle(page)
    return page


def guide(lab):
    """The guide shows its pictures by day, by night and on paper, follows the reader and keeps the place when the language changes."""
    for path, language in GUIDES:
        page = open_guide(lab, path)
        if page.evaluate(GUIDE)["theme"] == "dark":
            page.click("#theme")
        names = [f"/guide/{name}.{language}" for name in ("page", "number", "step", "cnn")]
        now = page.evaluate(GUIDE)
        equal((now["lang"], now["theme"], now["marked"], now["seen"]), (language, "light", [], [f"{name}.png" for name in names]), f"{path}: the first view by day")
        sizes = page.evaluate("""() => Promise.all([...document.querySelectorAll('.guide figure img')].map(async (image) => {
          image.loading = 'eager';
          await image.decode();
          return [image.naturalWidth === image.getAttribute('width') * 2, image.naturalHeight === image.getAttribute('height') * 2, image.alt.length > 20];
        }))""")
        equal(sizes, [[True, True, True]] * 8, f"{path}: every picture opens, has its true size and is described")

        anchors = page.evaluate("() => [...document.querySelectorAll('#contents a')].map((link) => link.hash)")
        check(len(anchors) >= 8, f"{path}: there are contents", anchors)
        for anchor in anchors:
            page.click(f'#contents a[href="{anchor}"]')
            settle(page)
            top = page.evaluate("(id) => document.getElementById(id).getBoundingClientRect().top", anchor[1:])
            equal((page.evaluate(GUIDE)["marked"], 0 <= top < 900), ([anchor], True), f"{path}{anchor}: the heading is in sight and its line is marked")

        half = anchors[len(anchors) // 2]
        page.click(f'#contents a[href="{half}"]')
        settle(page)
        page.click("#language")
        other, address = next((language_, path_) for path_, language_ in GUIDES if language_ != language)
        page.wait_for_url(URL + address + half)
        settle(page)
        now = page.evaluate(GUIDE)
        equal((now["lang"], now["marked"]), (other, [half]), f"{path}: the other language opens at the same section")
        visit(page, "/")
        equal(look(page)["lang"], other, f"{path}: the language chosen in the guide is the language of the lab")

        page = open_guide(lab, path)
        if page.evaluate(GUIDE)["theme"] == "light":
            page.click("#theme")
        equal(page.evaluate(GUIDE)["seen"], [f"{name}.dark.png" for name in names], f"{path}: the pictures of the dark theme")
        paper = page.pdf(format="A4", print_background=True)
        pictures_on_paper = len(re.findall(rb"/Subtype\s*/Image", paper))
        check(pictures_on_paper >= 4, f"{path}: the pictures go to paper from the dark theme too", pictures_on_paper)
        equal(page.evaluate(GUIDE)["theme"], "dark", f"{path}: the page is dark again after printing")
        page.emulate_media(media="print")
        equal(page.evaluate(GUIDE)["seen"], [f"{name}.png" for name in names], f"{path}: the paper has the light pictures")
        check(not page.is_visible("#contents") and not page.is_visible("#theme"), f"{path}: the contents and the buttons do not go to paper")

        for width, height in WIDTHS:
            page = open_guide(lab, path, lab.context(width, height, reduced_motion="reduce"))
            now = page.evaluate(CUT_TEXT, "body")
            check(now["wide"] <= 0 and now["checked"] > 150 and not now["found"], f"{path} {width}px: no sideways scrolling and no cut text", now)
            if width < 960:
                page.evaluate("() => scrollTo(0, 3000)")
                page.click(".to-contents")
                settle(page)
                check(page.evaluate("() => Math.abs(document.getElementById('contents').getBoundingClientRect().top) < innerHeight / 2"), f"{path} {width}px: the button leads back to the contents")
                page.evaluate("() => scrollTo(0, document.documentElement.scrollHeight)")
                settle(page)
                covered = page.evaluate("""() => {
                  const button = document.querySelector('.to-contents').getBoundingClientRect();
                  return [...document.querySelectorAll('.bottom p, .bottom a')].filter((node) => {
                    const box = node.getBoundingClientRect();
                    return box.right > button.left && box.left < button.right && box.bottom > button.top && box.top < button.bottom;
                  }).map((node) => node.textContent.trim());
                }""")
                equal(covered, [], f"{path} {width}px: at the end of the page the button covers nothing")
        if language == "en":
            equal([text for text in page.evaluate(WORDS) if re.search("[А-Яа-яЁё]", text)], ["Русский"], f"{path}: the English guide is in English, but for the name of the switch")


def links(lab):
    """Every link of the four pages to the lab itself leads to a page, a file or a section that is there."""
    contents = {}
    checked = 0
    for path in ("/", "/ru/", *(path for path, _ in GUIDES)):
        page = lab.page()
        page.goto(URL + path)
        found = page.evaluate("() => [...new Set([...document.querySelectorAll('a[href]')].map((link) => link.href))]")
        for address in found:
            target, _, anchor = address.partition("#")
            if not target.startswith(URL):
                check(target.startswith("https://"), f"{path}: a link to another place is a safe one", address)
                continue
            try:
                if target not in contents:
                    contents[target] = fetch(target)
            except CannotCheck as error:
                check(False, f"{path}: the link opens", error)
                continue
            checked += 1
            there = not anchor or f' id="{anchor}"'.encode() in contents[target]
            check(there and contents[target], f"{path}: the link leads to a page and a section that are there", address)
    check(checked > 40, "there were links to look at", checked)
    # Another trouble of the server is not an answer to this question.
    equal(status_of(URL + "/no-such-page.html"), 404, "a page that is not there is answered with 404")


SCENARIOS = {
    "language-switch": language_switch, "language-memory": language_memory, "theme-clock": theme_clock, "theme-choice": theme_choice,
    "pictures": pictures, "refused-pictures": refused_pictures, "live-answer": live_answer, "upgrade": upgrade, "old-files": old_files,
    "refused-files": refused_files, "stop-training": stop_training, "stop-inside-epoch": stop_inside_epoch, "quick-restart": quick_restart, "reset": reset, "no-storage": no_storage,
    "no-examples": no_examples, "late-examples": late_examples,
    "two-tabs": two_tabs, "keys-only": keys_only, "gallery": gallery, "answer-lines": answer_lines, "neuron-map": neuron_map, "first-steps": first_steps, "paper-and-contrast": paper_and_contrast,
    "layout": layout, "zoom": zoom, "language-of-texts": language_of_texts, "guide": guide, "links": links,
}


def run(browser, name, data, out):
    report.scenario = name
    count = len(report.results)
    lab = Lab(browser, data)
    try:
        SCENARIOS[name](lab)
        check(len(report.results) > count, "the scenario has checked something")
    except CannotCheck as reason:
        report.skipped.append({"scenario": name, "reason": str(reason)})
        print(f"  NOT CHECKED  {name}: {reason}", flush=True)
    except (AssertionError, BrowserError, KeyError, IndexError, ValueError, TypeError) as error:
        check(False, "the scenario runs to its end", f"{type(error).__name__}: {error} {traceback.format_exc(limit=-3)}")
    equal(lab.unexpected()[:5], [], "no errors in the console")
    if lab.pages and any(not result["passed"] for result in report.results[count:]):
        try:
            lab.pages[-1].screenshot(path=str(out / f"{name}.png"), full_page=True)
        except BrowserError as error:
            print(f"  no picture of {name}: {error}")
    lab.close()
    done = report.results[count:]
    print(f"{name}: {sum(result['passed'] for result in done)} of {len(done)}", flush=True)


def fingerprint():
    return {path: hashlib.sha256(fetch(URL + path)).hexdigest() for path in SOURCES}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Browser acceptance of the page. DIGIT_LAB_URL is the address of the lab, by default http://127.0.0.1:4173/, DIGIT_LAB_OLD_URL is a lab of version 1.1.0, by default http://127.0.0.1:4214/.")
    parser.add_argument("--only", help="names of the scenarios, separated by commas: " + ", ".join(SCENARIOS))
    parser.add_argument("--out", help="folder for the report and the pictures of failures (default: a new temporary one)")
    options = parser.parse_args()
    names = options.only.split(",") if options.only else list(SCENARIOS)
    unknown = [name for name in names if name not in SCENARIOS]
    if unknown:
        parser.error(f"unknown scenario: {', '.join(unknown)}")
    out = Path(options.out or tempfile.mkdtemp(prefix="digit-lab-page-"))
    out.mkdir(parents=True, exist_ok=True)

    before = fingerprint()
    samples = json.loads(fetch(URL + "/samples/manifest.json"))["samples"]
    models = {"mlp": read_json(FIXTURES / "mlp-legacy.json"), "cnn": read_json(FIXTURES / "cnn-trained.json")}
    history = [{"epoch": epoch, "steps": epoch * 80, "loss": 2 / epoch, "trainAccuracy": .3 * epoch, "validationAccuracy": .25 * epoch} for epoch in (1, 2, 3)]
    data = {
        "files": {kind: json.dumps(model) for kind, model in models.items()},
        "trained": {MLP: json.dumps({**models["mlp"], "history": history}), CNN: json.dumps({"model": models["cnn"], "history": history})},
        "held": next(sample["id"] for sample in samples if sample["split"] == "validation"),
    }
    with sync_playwright() as playwright:
        try:
            browser = playwright.chromium.launch()
        except BrowserError as error:
            raise CannotCheck(f"Chromium of Playwright does not start: {error}") from error
        for name in names:
            run(browser, name, data, out)
        browser.close()
    changed = [name for name, value in fingerprint().items() if value != before[name]]
    (out / "verify-page.json").write_text(json.dumps({"url": URL, "sources": before, "changedDuringRun": changed, "skipped": report.skipped, "results": report.results}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nScenarios: {len(names)} of {len(SCENARIOS)}, not checked: {len(report.skipped)}. Checks: {len(report.results)}, failed: {len(report.failed)}. Report: {out / 'verify-page.json'}")
    if changed:
        raise CannotCheck(f"The lab changed while it was being checked: {', '.join(changed)}. Run the check again")
    if report.failed:
        return 1
    return 3 if report.skipped else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except CannotCheck as reason:
        print(f"NOT CHECKED: {reason}", file=sys.stderr)
        sys.exit(3)
