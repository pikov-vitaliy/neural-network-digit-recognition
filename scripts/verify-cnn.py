"""Browser acceptance of the convolutional network of the lab.

    node bin/digit-lab.js --no-open --port 4173
    python scripts/verify-cnn.py [--only name,name] [--out folder]

DIGIT_LAB_URL is the address of the lab (default http://127.0.0.1:4173/).
Exit codes: 0 every check passed, 1 a check failed, 2 wrong call, 3 the lab could not be checked.
Needs Python with Playwright and its own Chromium: playwright install chromium.
"""
import argparse
import hashlib
import json
import os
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
URL = os.environ.get("DIGIT_LAB_URL", "http://127.0.0.1:4173/").rstrip("/") + "/"
MLP = "ai-engineers-digit-lab-model-v1"
CNN = "ai-engineers-digit-lab-cnn-v1"
SOURCES = ["", "js/app.js", "js/model-session.js", "js/cnn-inspector.js", "js/cnn-view.js", "js/teach-panel.js",
           "js/training-panel.js", "shared/cnn-network.js", "samples/manifest.json"]
FIVE = [(.75, .2), (.3, .2), (.3, .48), (.68, .5), (.72, .75), (.28, .8)]

LOOK = """() => {
  const at = (id) => document.getElementById(id);
  const words = (id) => at(id).textContent.trim();
  const winner = document.querySelector('#answer-rows .winner');
  const seen = (id) => at(id).getClientRects().length > 0;
  return {
    kind: at('tab-cnn').getAttribute('aria-current') === 'true' ? 'cnn' : 'mlp',
    digit: at('answer').classList.contains('has-answer') ? Number(winner.dataset.digit) : null,
    line: words('answer-line'),
    shares: [...document.querySelectorAll('#answer-rows .row')].sort((a, b) => a.dataset.digit - b.dataset.digit).map((row) => Number((row.getAttribute('aria-label').match(/\\d+[.,]\\d+/) ?? ['NaN'])[0].replace(',', '.'))),
    sheet: words('sheet-note'), teachLead: words('teach-lead'), teachNote: words('teach-note'), step: words('teach-step'), stepOff: at('teach-step').disabled,
    radiosOff: [...document.querySelectorAll('#teach-digits input')].filter((input) => input.disabled).length,
    running: at('train-all').classList.contains('running'), trainOff: at('train-all').disabled, state: words('train-state'),
    loss: words('loss-value'), train: words('train-accuracy'), held: words('validation-accuracy'),
    frozen: at('frozen').checked, notice: seen('notice') ? words('notice-text') : '', epochs: at('history-body').rows.length,
  };
}"""

# What the saved network really says: computed by the network itself, past everything the page shows.
TRUTH = """async ({ key, sampleId }) => {
  const [{ CnnNetwork }, { prepareGalleryPixels }] = await Promise.all([import('/shared/cnn-network.js'), import('/shared/image.js')]);
  const network = CnnNetwork.fromJSON(JSON.parse(localStorage.getItem(key)).model);
  const manifest = await (await fetch('/samples/manifest.json')).json();
  const samples = manifest.samples.map((sample) => ({ ...sample, pixels: prepareGalleryPixels(Uint8Array.from(atob(sample.pixels), (c) => c.charCodeAt(0))) }));
  const pick = (split) => samples.filter((sample) => sample.split === split);
  const sample = samples.find(({ id }) => id === sampleId);
  return {
    steps: network.steps, loss: network.evaluate(pick('train')).loss.toFixed(6),
    train: `${(network.evaluate(pick('train')).accuracy * 100).toFixed(1)}%`, held: `${(network.evaluate(pick('validation')).accuracy * 100).toFixed(1)}%`,
    shares: sample ? Array.from(network.forward(sample.pixels).probabilities, (share) => Number((share * 100).toFixed(2))) : null,
  };
}"""


class CannotCheck(Exception):
    """The lab or the files of the check are out of reach, so nothing is known about the lab."""


class Report:
    def __init__(self):
        self.results = []
        self.scenario = None

    def check(self, passed, what, detail=""):
        self.results.append({"scenario": self.scenario, "check": what, "passed": bool(passed), "detail": "" if passed else str(detail)[:700]})
        if not passed:
            print(f"  FAILED  {self.scenario}: {what}. {str(detail)[:700]}", flush=True)

    @property
    def failed(self):
        return [result for result in self.results if not result["passed"]]


report = Report()
check = report.check


def equal(actual, expected, what):
    check(actual == expected, what, f"Expected {expected!r}, got {actual!r}")


def fetch(path):
    try:
        with urllib.request.urlopen(URL + path, timeout=10) as response:
            return response.read()
    except (urllib.error.URLError, OSError) as error:
        raise CannotCheck(f"{URL}{path} does not answer: {error}. Start the lab: node bin/digit-lab.js --no-open --port 4173") from error


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise CannotCheck(f"Cannot read {path}: {error}") from error


# --- the page -------------------------------------------------------------------------------------

def settle(page):
    page.evaluate("() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))")


def look(page):
    settle(page)
    return page.evaluate(LOOK)


def wait(page, ready, what, seconds=20):
    """Polls from here: the policy of the page forbids wait_for_function with a string."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = ready()
        if value:
            return value
        page.wait_for_timeout(20)
    raise AssertionError(f"Waited {seconds} s for: {what}. The page: {page.evaluate(LOOK)}")


def raw(page, key=CNN):
    return page.evaluate("(key) => localStorage.getItem(key)", key)


def model(page, key=CNN):
    text = raw(page, key)
    if text is None:
        return None
    value = json.loads(text)
    return value.get("model", value)


def steps(page, key=CNN):
    saved = model(page, key)
    return saved["steps"] if saved else 0


def truth(page, sample_id=None):
    return page.evaluate(TRUTH, {"key": CNN, "sampleId": sample_id})


def sheet(page):
    return page.locator("#pad").evaluate("(canvas) => canvas.toDataURL()")


def open_cnn(page):
    page.click("#tab-cnn")
    equal(look(page)["kind"], "cnn", "the Convolutional tab opens")


def choose(page, sample_id):
    page.click("#gallery-open")
    page.select_option("#gallery-filter", "all")
    page.click(f'#gallery-grid [data-id="{sample_id}"]')
    settle(page)


def draw(page, points=FIVE):
    page.click("#clear") if page.is_enabled("#clear") else None
    box = page.locator("#pad").bounding_box()
    at = [(box["x"] + box["width"] * x, box["y"] + box["height"] * y) for x, y in points]
    page.mouse.move(*at[0])
    page.mouse.down()
    for x, y in at[1:]:
        page.mouse.move(x, y, steps=5)
    page.mouse.up()
    equal(look(page)["sheet"], "Your drawing", "the sheet says that this is a drawing")


def answered(page):
    return wait(page, lambda: (lambda now: now if now["digit"] is not None else None)(look(page)), "an answer")


def name_digit(page, digit):
    """The reader says which digit it really is."""
    page.click(f"label.choice:has(#teach-{digit})")
    settle(page)


def press_step(page):
    page.wait_for_timeout(650)  # A second press within 0.6 s is the second half of a double click.
    wait(page, lambda: page.is_enabled("#teach-step"), "the step button")
    page.click("#teach-step")
    settle(page)


def one_step(page):
    before = steps(page)
    press_step(page)
    equal(steps(page), before + 1, "one press makes one step")


def force(page, *selectors):
    """Presses buttons as a script would, even the switched-off ones, all in one task. The handlers have to refuse by themselves."""
    page.wait_for_timeout(700)  # After a step the button ignores presses for 0.6 s: that must not pass for a refusal.
    page.evaluate("""(selectors) => {
      const buttons = selectors.map((selector) => document.querySelector(selector));
      if (buttons.some((button) => !button)) throw new Error('No button: ' + selectors);
      for (const button of buttons) { button.disabled = false; button.click(); }
    }""", list(selectors))
    page.wait_for_timeout(150)


def give_file(page, content, name="model.json"):
    body = content if isinstance(content, bytes) else json.dumps(content).encode()
    page.set_input_files("#model-file", {"name": name, "mimeType": "application/json", "buffer": body})


def load_model(page, content, key=CNN):
    give_file(page, content)
    wait(page, lambda: steps(page, key) == content["steps"], f"a loaded model of {content['steps']} steps")
    settle(page)


def close_notice(page):
    if page.is_visible("#notice"):
        page.click("#notice-close")


def delayed_import(page, content, name="slow.json"):
    """The browser is slow to read files called slow*: the reader has time to do something else."""
    page.evaluate("""() => {
      if (window.slowFiles) return;
      window.slowFiles = {};
      const read = File.prototype.text;
      File.prototype.text = function () {
        if (!this.name.startsWith('slow')) return read.call(this);
        return new Promise((done) => { window.slowFiles[this.name] = () => read.call(this).then(done); });
      };
    }""")
    give_file(page, content, name)
    wait(page, lambda: page.evaluate("(name) => Boolean(window.slowFiles[name])", name), "the page starts to read the file")


def release_import(page, name="slow.json"):
    page.evaluate("(name) => window.slowFiles[name]()", name)
    page.wait_for_timeout(200)
    settle(page)


def start_training(page, epochs=1):
    page.click("#train-all")
    before = steps(page)
    wait(page, lambda: look(page)["running"], "the training starts")
    wait(page, lambda: steps(page) >= before + 80 * epochs, f"{epochs} finished epochs")


# --- the scenarios -------------------------------------------------------------------------------

def feedback(page, data):
    """One confirmed answer makes one step, the drawing stays, a double press is one press."""
    open_cnn(page)
    draw(page)
    picture = sheet(page)
    now = answered(page)
    digit = now["digit"]
    equal((now["step"], now["stepOff"], now["teachNote"]), ("One step", True, "Choose the right digit first."), "the answer is not offered as the right digit")
    name_digit(page, digit)
    equal(look(page)["step"], f"One step: this is {digit}", "the button names the chosen digit")
    equal(steps(page), 0, "neither the answer nor the choice trains anything")
    page.click("#teach-step")
    after = look(page)
    equal(steps(page), 1, "agreeing with the answer makes one step")
    check(after["teachNote"].startswith(f"The probability of {digit} went from {now['shares'][digit]:.2f}% to {after['shares'][digit]:.2f}%"),
          "the note gives the share before and after the step", f"{after['teachNote']} / {now['shares'][digit]} / {after['shares'][digit]}")
    check(after["shares"] != now["shares"], "the answer is calculated again after the step", after["shares"])
    equal(sheet(page), picture, "the drawing stays after the step")

    target = (digit + 1) % 10
    before = raw(page)
    name_digit(page, (digit + 2) % 10)
    name_digit(page, target)
    equal(raw(page), before, "choosing the right digit alone trains nothing")
    equal(look(page)["step"], f"One more step: this is {target}", "the button names the chosen digit")
    page.wait_for_timeout(650)
    page.evaluate("() => { const step = document.querySelector('#teach-step'); step.click(); step.click(); }")
    after = look(page)
    equal(steps(page), 2, "two clicks in one task make one step")
    check(f"The probability of {target} went" in after["teachNote"], "the note is about the chosen digit", after["teachNote"])
    equal(sheet(page), picture, "the drawing stays after the correction")

    page.wait_for_timeout(650)
    page.focus("#teach-step")
    for _ in range(25):  # A key held down: the first press and its repeats, longer than the rest of the button.
        page.keyboard.down("Enter")
        page.wait_for_timeout(50)
    page.keyboard.up("Enter")
    equal(steps(page), 3, "a key held down makes one step")
    equal(page.evaluate("() => document.activeElement.id"), "teach-step", "the focus stays on the button")


def isolation(page, data):
    """Steps, resets and imports of one network leave the other one alone, in both directions."""
    answered(page)
    page.click("#teach-step")
    settle(page)
    equal(steps(page, MLP), 1, "the fully connected network makes a step")
    first = raw(page, MLP)
    open_cnn(page)
    answered(page)
    page.click("#teach-step")  # At once: the other network is not the second half of a double click.
    settle(page)
    equal(steps(page), 1, "the convolutional network makes a step right after the other one")
    equal(raw(page, MLP), first, "a step of the convolutional network leaves the other one alone")
    second = raw(page)
    page.click("#tab-mlp")
    press_step(page)
    equal((steps(page, MLP), raw(page) == second), (2, True), "a step of the fully connected network leaves the other one alone")
    page.click("#reset-model")
    page.click("#reset-go")
    settle(page)
    equal((raw(page, MLP), raw(page) == second), (None, True), "a reset of the fully connected network leaves the other one alone")
    answered(page)
    press_step(page)
    first = raw(page, MLP)
    check(first is not None, "the fully connected network is saved again")
    open_cnn(page)
    page.click("#reset-model")
    page.click("#reset-go")
    settle(page)
    equal((raw(page), raw(page, MLP) == first), (None, True), "a reset of the convolutional network leaves the other one alone")
    load_model(page, data["cnn"])
    equal((model(page) == data["cnn"], raw(page, MLP) == first), (True, True), "an import into the convolutional network leaves the other one alone")
    second = raw(page)
    page.click("#tab-mlp")
    load_model(page, data["mlp"], MLP)
    equal((steps(page, MLP), raw(page) == second), (data["mlp"]["steps"], True), "an import into the fully connected network leaves the other one alone")


def held_out(page, data):
    """A held-out example gets an answer and never trains the network."""
    open_cnn(page)
    one_step(page)
    choose(page, data["held"])
    now = answered(page)
    before = raw(page)
    check(now["sheet"].startswith("Held-out example"), "the sheet says that the example is held out", now["sheet"])
    equal((now["stepOff"], now["radiosOff"]), (True, 10), "the step and the ten digits are switched off")
    check("held out" in now["teachNote"], "the page says why", now["teachNote"])
    force(page, "#teach-step")
    equal(raw(page), before, "the step refuses even when the button is forced")
    check("Held-out examples are never used for training" in look(page)["notice"], "the refusal is explained", look(page)["notice"])
    choose(page, data["known"][1])
    one_step(page)


def recognition(page, data):
    """With frozen weights the network answers, all ten sums can be opened and no training runs."""
    open_cnn(page)
    one_step(page)
    before = raw(page)
    page.click("label:has(#frozen)")
    now = answered(page)
    equal(now["frozen"], True, "the weights are frozen")
    for digit in range(10):
        page.click(f"#answer-{digit}")
        settle(page)
        chosen = page.locator('#answer-rows [aria-pressed="true"]').evaluate_all("(rows) => rows.map((row) => Number(row.dataset.digit))")
        equal((chosen, page.input_value("#cnn-digit")), ([digit], str(digit)), f"the row of {digit} opens its own sum")
        check(page.is_visible("#cnn-score"), f"the sum of {digit} is on the page")
    equal((now["stepOff"], now["trainOff"], now["radiosOff"]), (True, True, 10), "teaching and training are switched off")
    force(page, "#teach-step")
    check("frozen" in look(page)["notice"], "a forced step is refused with a reason", look(page)["notice"])
    close_notice(page)
    force(page, "#train-all")
    now = look(page)
    equal((raw(page) == before, now["running"]), (True, False), "forced training changes nothing")
    check("frozen" in now["notice"], "forced training is refused with a reason", now["notice"])
    page.click("label:has(#frozen)")
    answered(page)
    one_step(page)


def stale_answer(page, data):
    """An answer belongs to its own picture: a new picture or another tab leaves nothing to train on."""
    open_cnn(page)
    choose(page, data["known"][0])
    answered(page)
    before = raw(page)
    # The picture changes and the step is pressed before the page has drawn anything.
    page.evaluate("""(id) => { document.querySelector(`#gallery-grid [data-id="${id}"]`).click(); document.querySelector('#teach-step').click(); }""", data["known"][1])
    page.wait_for_timeout(150)
    equal(raw(page), before, "a step for the previous picture is refused")
    check("Nothing was applied" in look(page)["notice"], "the refusal is explained", look(page)["notice"])

    page.click("label:has(#live)")
    choose(page, data["known"][2])
    now = look(page)
    equal((now["digit"], now["stepOff"]), (None, True), "without “Answer as I draw” a new picture has no answer and no step")
    equal(now["teachNote"], "Get an answer first.", "the page says what to do")
    force(page, "#teach-step")
    equal(raw(page), before, "a forced step without an answer is refused")
    page.click("#recognize")
    answered(page)
    page.click("#tab-mlp")
    equal(look(page)["digit"], None, "the answer of one network is not shown for the other")
    open_cnn(page)
    equal(raw(page), before, "going between the networks trains nothing")
    page.click("#recognize") if look(page)["digit"] is None else None
    answered(page)
    one_step(page)

    # The one window left that holds a step back: the lesson of the fully connected network.
    page.click("#tab-mlp")
    page.click("#recognize") if look(page)["digit"] is None else None
    answered(page)
    first = raw(page, MLP)
    page.click("#teach-walk")
    for _ in range(5):
        page.click("#teacher-next")
    page.evaluate("""(id) => document.querySelector(`#gallery-grid [data-id="${id}"]`).click()""", data["known"][3])
    page.click("#teacher-apply")
    now = look(page)
    equal(raw(page, MLP), first, "a lesson about the previous picture is not applied")
    check("Nothing was applied" in now["notice"], "the refusal is explained", now["notice"])


def cancelled_by(page, press):
    open_cnn(page)
    start_training(page)
    for name in ("export-model", "import-model", "reset-model"):
        check(page.is_disabled(f"#{name}"), f"{name} is switched off while the network learns")
    press()
    settle(page)
    stored = raw(page)
    check(80 <= steps(page) < 960, "the training is cut in the middle", steps(page))
    page.wait_for_timeout(500)
    equal(raw(page), stored, "nothing is trained afterwards")
    equal(look(page)["running"], False, "the page does not show a running training")


def cancel_mode(page, data):
    """Freezing the weights stops the training."""
    cancelled_by(page, lambda: page.click("label:has(#frozen)"))
    check(look(page)["trainOff"], "training is switched off")


def cancel_tab(page, data):
    """Going to the other network stops the training."""
    cancelled_by(page, lambda: page.click("#tab-mlp"))
    equal(raw(page, MLP), None, "the other network is not trained instead")
    open_cnn(page)
    equal(look(page)["state"], f"Stopped. {steps(page)} steps in all. What it has learned stays.", "the line about the training is true")


def import_rejections(page, data):
    """A refused file changes nothing."""
    open_cnn(page)
    one_step(page)
    before, shown = raw(page), answered(page)
    unsafe = json.loads(json.dumps(data["cnn"]))
    unsafe["parameters"]["conv1"]["weights"][0] = 3e38
    for name, content, reason in [
        ("the other network", data["mlp"], "This is a fully connected model"),
        ("broken JSON", b"{", "not valid JSON"),
        ("dangerous numbers", unsafe, "too large to calculate with"),
    ]:
        close_notice(page)
        give_file(page, content)
        now = wait(page, lambda: (lambda state: state if state["notice"] else None)(look(page)), f"a message about {name}")
        check(reason in now["notice"], f"{name}: the reason is given", now["notice"])
        equal(raw(page), before, f"{name}: the saved network stays")
        equal((now["shares"], now["loss"], now["teachNote"]), (shown["shares"], shown["loss"], shown["teachNote"]), f"{name}: the page stays")
    load_model(page, data["cnn"])
    equal(look(page)["loss"], "0.004967", "a good file is accepted afterwards")


def reload(page, data):
    """Twelve epochs give the known numbers, and they survive a reload."""
    open_cnn(page)
    page.click("#train-all")
    wait(page, lambda: look(page)["state"] == "Done. 960 steps in all.", "the end of the training", 60)
    before, stored = look(page), raw(page)
    equal((before["loss"], before["train"], before["held"], before["epochs"]), ("0.004967", "100.0%", "100.0%", 12), "twelve epochs give the numbers of 1.1.0")
    check(before["digit"] is not None, "the answer is calculated again after the training")
    page.reload()
    page.wait_for_selector("#lab.ready")
    open_cnn(page)
    after = look(page)
    equal(raw(page), stored, "the saved network is the same after a reload")
    equal([after[name] for name in ("loss", "train", "held", "epochs", "shares")], [before[name] for name in ("loss", "train", "held", "epochs", "shares")], "the page shows the same numbers after a reload")
    equal(after["state"], "960 training steps so far.", "the page knows the steps of the saved network")


def blank(page, data):
    """An empty sheet gets no answer and trains nothing."""
    open_cnn(page)
    one_step(page)
    page.click("#clear")
    before = raw(page)
    now = look(page)
    equal((now["digit"], now["line"], now["stepOff"]), (None, "Draw a digit", True), "an empty sheet has no answer")
    force(page, "#teach-step")
    equal(raw(page), before, "a forced step on an empty sheet is refused")
    page.click("label:has(#live)")
    check(page.is_disabled("#recognize"), "there is nothing to recognise")
    force(page, "#recognize")
    now = look(page)
    equal((now["digit"], raw(page) == before), (None, True), "a forced answer on an empty sheet is refused")
    check("The sheet is empty" in now["notice"], "the refusal is explained", now["notice"])


def late_input(page, data):
    """A model that arrives after the picture has changed answers for the new picture."""
    open_cnn(page)
    one_step(page)
    delayed_import(page, data["cnn"])
    choose(page, data["known"][1])
    name = look(page)["sheet"]
    release_import(page)
    now = answered(page)
    equal((model(page) == data["cnn"], now["sheet"]), (True, name), "the model is loaded and the new picture stays")
    equal(now["shares"], truth(page, data["known"][1])["shares"], "the answer is the one of the new network for the new picture")
    check("Model loaded: 960 training steps." == now["state"], "the page says what was loaded", now["state"])


def late_input_quiet(page, data):
    """The same without “Answer as I draw”: the old answer is gone."""
    open_cnn(page)
    page.click("label:has(#live)")
    page.click("#recognize")
    answered(page)
    delayed_import(page, data["cnn"])
    release_import(page)
    now = look(page)
    equal((steps(page), now["digit"], now["stepOff"]), (960, None, True), "the answer of the replaced network is gone")


def late_mode(page, data):
    """Frozen weights stop training, not loading: the model that arrives is loaded."""
    open_cnn(page)
    one_step(page)
    delayed_import(page, data["cnn"])
    page.click("label:has(#frozen)")
    release_import(page)
    now = look(page)
    equal((model(page) == data["cnn"], now["frozen"], now["trainOff"]), (True, True, True), "the model is loaded and the weights stay frozen")


def late_tab(page, data):
    """The model goes to the network it was chosen for, whichever tab is open when it arrives."""
    answered(page)
    page.click("#teach-step")
    settle(page)
    first = raw(page, MLP)
    open_cnn(page)
    one_step(page)
    delayed_import(page, data["cnn"])
    page.click("#tab-mlp")
    shown = answered(page)
    release_import(page)
    now = look(page)
    equal((model(page) == data["cnn"], raw(page, MLP) == first), (True, True), "the model goes to its own network")
    equal((now["kind"], now["shares"], now["loss"]), ("mlp", shown["shares"], shown["loss"]), "the open tab stays as it was")


def dropped(page, data, act, what):
    open_cnn(page)
    one_step(page)
    delayed_import(page, data["cnn"])
    act()
    settle(page)
    stored, count = raw(page), steps(page)
    release_import(page)
    equal((raw(page) == stored, steps(page)), (True, count), what)
    check(count != 960, "the check can tell the two networks apart", count)


def late_reset(page, data):
    """A reset is newer than the file chosen before it."""
    def act():
        page.click("#reset-model")
        page.click("#reset-go")
    dropped(page, data, act, "the late model does not undo the reset")
    equal(raw(page), None, "the network stays reset")


def late_step(page, data):
    """A step is newer than the file chosen before it."""
    dropped(page, data, lambda: one_step(page), "the late model does not undo the step")
    equal(steps(page), 2, "both steps stay")


def late_newer_import(page, data):
    """Of two files the last chosen one wins."""
    other = json.loads(json.dumps(data["cnn"]))
    other["steps"] = 7
    dropped(page, data, lambda: load_model(page, other), "the late model does not replace the newer one")
    equal(steps(page), 7, "the newer model stays")
    # Both files are slow, and the older one is ready first.
    other["steps"] = 9
    delayed_import(page, data["cnn"], "slow-older.json")
    delayed_import(page, other, "slow-newer.json")
    release_import(page, "slow-older.json")
    equal(steps(page), 7, "the older file is dropped while the newer one is being read")
    release_import(page, "slow-newer.json")
    equal(steps(page), 9, "the newer file is loaded")


def late_training(page, data):
    """A training started meanwhile is not cut by the file."""
    open_cnn(page)
    one_step(page)
    delayed_import(page, data["cnn"])
    start_training(page)
    release_import(page)
    now = look(page)
    equal(now["running"], True, "the training goes on")
    page.click("#train-all")
    settle(page)
    check(model(page) != data["cnn"] and steps(page) < 960, "the late model is dropped", steps(page))


def stop_metrics(page, data):
    """After Stop the numbers belong to the weights that are really there."""
    open_cnn(page)
    started = page.evaluate("""async () => {
      const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      const button = document.querySelector('#train-all');
      button.click();
      await frames();
      const running = button.classList.contains('running');
      button.click();
      return running;
    }""")
    equal(started, True, "the training was running when Stop was pressed")
    now, actual = look(page), truth(page)
    check(0 < actual["steps"] < 960 and actual["steps"] % 80 != 0, "the training stopped inside an epoch", actual["steps"])
    equal([now[name] for name in ("loss", "train", "held")], [actual[name] for name in ("loss", "train", "held")], "the loss and the accuracies belong to the saved weights")
    page.wait_for_timeout(400)
    equal([look(page)[name] for name in ("loss", "train", "held", "state")], [now[name] for name in ("loss", "train", "held", "state")], "the numbers do not move afterwards")
    check(f"Stopped. {actual['steps']} step" in now["state"], "the page gives the true number of steps", now["state"])


def tabs_in_motion(page, data):
    """Going between the networks while the window of the convolution moves breaks nothing."""
    page.select_option("#speed", "2")
    for _ in range(40):
        page.click("#tab-cnn")
        page.wait_for_timeout(35)
        page.click("#tab-mlp")
        page.wait_for_timeout(5)
    page.click("#tab-cnn")
    settle(page)
    check(page.inner_text("#motion") == "Pause", "the window is moving", page.inner_text("#motion"))
    captions = set()
    for _ in range(20):
        captions.add(page.inner_text("#cnn-caption"))
        page.wait_for_timeout(100)
    check(len(captions) > 1, "the window goes from cell to cell", captions)


def corrupted_history(page, data):
    """A damaged row of the history costs that row, not the network."""
    page.evaluate("([key, value]) => localStorage.setItem(key, value)", [CNN, json.dumps({
        "model": data["cnn"], "history": [None, {"epoch": 1, "steps": 80, "loss": 1, "train": .5, "validation": .4}]})])
    page.reload()
    page.wait_for_selector("#lab.ready")
    open_cnn(page)
    now = look(page)
    equal((now["loss"], now["epochs"], now["notice"]), ("0.004967", 1, ""), "the network and the good row are there, without a complaint")
    with page.expect_download() as pending:
        page.click("#export-model")
    equal(json.loads(Path(pending.value.path()).read_text(encoding="utf-8")), data["cnn"], "the exported file is the same network")


SCENARIOS = {
    "feedback": feedback, "isolation": isolation, "held-out": held_out, "recognition": recognition, "stale-answer": stale_answer,
    "cancel-mode": cancel_mode, "cancel-tab": cancel_tab, "import-rejections": import_rejections, "reload": reload, "blank": blank,
    "late-input": late_input, "late-input-quiet": late_input_quiet, "late-mode": late_mode, "late-tab": late_tab, "late-reset": late_reset,
    "late-step": late_step, "late-newer-import": late_newer_import, "late-training": late_training, "stop-metrics": stop_metrics,
    "tabs-in-motion": tabs_in_motion,
    "corrupted-history": corrupted_history,
}


def run(browser, name, data, out):
    report.scenario = name
    count = len(report.results)
    context = browser.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True)
    page = context.new_page()
    page.set_default_timeout(8000)
    problems = []
    page.on("pageerror", lambda error: problems.append(f"page error: {error}"))
    page.on("console", lambda message: problems.append(f"console: {message.text}") if message.type in ("error", "warning") else None)
    try:
        page.goto(URL)
        page.wait_for_selector("#lab.ready")
        wait(page, lambda: page.is_enabled("#train-all"), "the examples")
        SCENARIOS[name](page, data)
        check(len(report.results) > count, "the scenario has checked something")
    except (AssertionError, BrowserError, KeyError, ValueError, TypeError) as error:
        check(False, "the scenario runs to its end", f"{type(error).__name__}: {error} {traceback.format_exc(limit=-2)}")
    equal(problems, [], "no errors in the console")
    if any(not result["passed"] for result in report.results[count:]):
        try:
            page.screenshot(path=str(out / f"{name}.png"), full_page=True)
        except BrowserError as error:
            print(f"  no picture of {name}: {error}")
    context.close()
    done = report.results[count:]
    print(f"{name}: {sum(result['passed'] for result in done)} of {len(done)}", flush=True)


def fingerprint():
    return {path or "index.html": hashlib.sha256(fetch(path)).hexdigest() for path in SOURCES}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Browser acceptance of the convolutional network. DIGIT_LAB_URL is the address of the lab, by default http://127.0.0.1:4173/.")
    parser.add_argument("--only", help="names of the scenarios, separated by commas: " + ", ".join(SCENARIOS))
    parser.add_argument("--out", help="folder for the report and the pictures of failures (default: a new temporary one)")
    options = parser.parse_args()
    names = options.only.split(",") if options.only else list(SCENARIOS)
    unknown = [name for name in names if name not in SCENARIOS]
    if unknown:
        parser.error(f"unknown scenario: {', '.join(unknown)}")
    out = Path(options.out or tempfile.mkdtemp(prefix="digit-lab-cnn-"))
    out.mkdir(parents=True, exist_ok=True)

    before = fingerprint()
    samples = json.loads(fetch("samples/manifest.json"))["samples"]
    data = {
        "cnn": read_json(FIXTURES / "cnn-trained.json"), "mlp": read_json(FIXTURES / "mlp-legacy.json"),
        "known": [sample["id"] for sample in samples if sample["split"] == "train"],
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
    (out / "verify-cnn.json").write_text(json.dumps({"url": URL, "sources": before, "changedDuringRun": changed, "results": report.results}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nScenarios: {len(names)} of {len(SCENARIOS)}. Checks: {len(report.results)}, failed: {len(report.failed)}. Report: {out / 'verify-cnn.json'}")
    if changed:
        raise CannotCheck(f"The lab changed while it was being checked: {', '.join(changed)}. Run the check again")
    return 1 if report.failed else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except CannotCheck as reason:
        print(f"NOT CHECKED: {reason}", file=sys.stderr)
        sys.exit(3)
