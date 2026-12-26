"""Takes the pictures of the guide, of the README and of the link previews from a running lab, in both languages.

    node bin/digit-lab.js --no-open --port 4173
    python scripts/take-pictures.py [--only page,number,step,cnn,readme,preview]
    npm run build:pages

DIGIT_LAB_URL is the address of the lab (default http://127.0.0.1:4173/).
Every picture starts from the same weights and the same strokes, so the numbers stay the same. Only the dots of the moving signal stand elsewhere.
Needs Python with Pillow and Playwright and its own Chromium: playwright install chromium.
"""
import argparse
import io
import os
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
URL = os.environ.get("DIGIT_LAB_URL", "http://127.0.0.1:4173/").rstrip("/")
FIVE = [(.70, .20), (.34, .20), (.32, .47), (.58, .44), (.70, .58), (.66, .76), (.50, .84), (.30, .78)]
NEURON = {"en": "Layer 1, neuron 9", "ru": "Слой 1, нейрон 9"}
PARTS = [".area-input", ".area-graph", ".area-answer", ".area-train", ".area-number", ".area-teach", ".area-log"]
# Puts the numbers of the guide on the parts of the page, written with the digits of the lab.
NUMBER = """async (parts) => {
  const { GLYPHS } = await import('/shared/glyphs.js');
  parts.forEach((selector, index) => {
    const part = document.querySelector(selector).getBoundingClientRect();
    const mark = document.createElement('div');
    const cells = GLYPHS[index + 1].flatMap((row, y) => [...row].map((cell, x) => (cell === '1' ? `M${x} ${y}h1v1h-1z` : ''))).join('');
    mark.innerHTML = `<svg viewBox="-1 -1 7 9"><path d="${cells}"/></svg>`;
    // The parts lie on squared paper with a free strip to the left of each: the number stands there and covers nothing.
    Object.assign(mark.style, { position: 'absolute', zIndex: 9, left: `${part.left + scrollX - 32}px`, top: `${part.top + scrollY}px`, width: '28px', height: '36px', background: 'var(--ink)' });
    Object.assign(mark.firstChild.style, { display: 'block', width: '28px', height: '36px', fill: 'var(--paper)', stroke: 'none' });
    document.body.append(mark);
  });
}"""


class Lab:
    """The page with a five on its sheet, read by a trained network."""

    def __init__(self, browser, lang, theme, density, width=1440, height=900):
        self.context = browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=density)
        self.context.add_init_script("localStorage.setItem('digit-lab-theme', JSON.stringify({ theme: '%s', until: Date.now() + 9e7 }))" % theme)
        self.page = self.context.new_page()
        self.page.goto(URL + ("/ru/" if lang == "ru" else "/"))
        self.page.wait_for_selector("#lab.ready")

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.context.close()

    def train(self, kind):
        self.page.click(f"#tab-{kind}")
        self.page.click("#train-all")
        self.until("document.querySelectorAll('#history-details tbody tr').length === 12 && !document.getElementById('train-all').classList.contains('running')")
        return self

    def draw(self, trained=True):
        self.page.click("#clear")
        box = self.page.locator("#pad").bounding_box()
        at = [(box["x"] + x * box["width"], box["y"] + y * box["height"]) for x, y in FIVE]
        self.page.mouse.move(*at[0])
        self.page.mouse.down()
        for point in at[1:]:
            self.page.mouse.move(*point, steps=8)
        self.page.mouse.up()
        self.page.mouse.move(2, 2)
        self.until("document.getElementById('answer').classList.contains('has-answer')")
        if trained and self.page.evaluate("document.querySelector('#answer-rows .winner').dataset.digit") != "5":
            raise RuntimeError("The trained network misreads the five, the picture would show a mistake")
        return self

    def until(self, condition):
        # wait_for_function needs eval, which the policy of the page forbids.
        for _ in range(300):
            if self.page.evaluate(condition):
                self.page.wait_for_timeout(300)
                return
            self.page.wait_for_timeout(50)
        raise RuntimeError(f"The page has not come to: {condition}")

    def picture(self, *selectors, margin=0, full=False):
        if not selectors:
            return Image.open(io.BytesIO(self.page.screenshot(full_page=full)))
        boxes = [self.page.locator(selector).first.bounding_box() for selector in selectors]
        left, top = min(box["x"] for box in boxes) - margin, min(box["y"] for box in boxes) - margin
        right, bottom = max(box["x"] + box["width"] for box in boxes) + margin, max(box["y"] + box["height"] for box in boxes) + margin
        scroll = self.page.evaluate("[scrollX, scrollY]")
        clip = {"x": left + scroll[0], "y": top + scroll[1], "width": right - left, "height": bottom - top}
        return Image.open(io.BytesIO(self.page.screenshot(full_page=True, clip=clip)))


def save_png(image, name):
    path = ROOT / name
    path.parent.mkdir(parents=True, exist_ok=True)
    image = image.convert("RGB")
    image = image.crop((0, 0, image.width // 2 * 2, image.height // 2 * 2))
    image.quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(path, optimize=True)
    print(f"{name}: {image.width}x{image.height}, {path.stat().st_size // 1024} KB")


def guide_name(name, lang, theme):
    return f"public/guide/{name}.{lang}{'.dark' if theme == 'dark' else ''}.png"


def page(browser, lang, theme):
    with Lab(browser, lang, theme, 1.4).train("mlp").draw() as lab:
        lab.page.evaluate(NUMBER, PARTS)
        save_png(lab.picture(full=True), guide_name("page", lang, theme))


def number(browser, lang, theme):
    with Lab(browser, lang, theme, 2).train("mlp").draw() as lab:
        lab.page.select_option("#neuron-picker", label=NEURON[lang])
        lab.page.wait_for_timeout(300)
        save_png(lab.picture(".area-number", margin=20), guide_name("number", lang, theme))


def step(browser, lang, theme):
    with Lab(browser, lang, theme, 2).draw(trained=False) as lab:
        lab.page.click("label.choice:has(#teach-5)")
        lab.page.click("#teach-walk")
        for _ in range(4):
            lab.page.click("#teacher-next")
        lab.page.wait_for_timeout(300)
        save_png(lab.picture("#teacher-dialog"), guide_name("step", lang, theme))


def cnn(browser, lang, theme):
    with Lab(browser, lang, theme, 2).train("cnn").draw() as lab:
        lab.page.click("[data-stage=conv1]")
        lab.page.wait_for_timeout(300)
        save_png(lab.picture(".area-graph", ".area-answer", ".area-number", margin=20), guide_name("cnn", lang, theme))


def readme(browser, lang, theme):
    if theme == "dark":
        return
    for kind in ("mlp", "cnn"):
        with Lab(browser, lang, theme, 1).train(kind).draw() as lab:
            if kind == "cnn":
                lab.page.click("[data-stage=conv1]")
                lab.page.wait_for_timeout(300)
            save_png(lab.picture(), f"docs/screenshots/{kind}{'.ru' if lang == 'ru' else ''}.png")


def preview(browser, lang, theme):
    if theme == "dark":
        return
    with Lab(browser, lang, theme, 2, 1440, 756).train("mlp").draw() as lab:
        name = f"public/og-image{'.ru' if lang == 'ru' else ''}.jpg"
        lab.picture().convert("RGB").resize((1200, 630), Image.Resampling.LANCZOS).save(ROOT / name, quality=88, optimize=True)
        print(f"{name}: {(ROOT / name).stat().st_size // 1024} KB")


PICTURES = {"page": page, "number": number, "step": step, "cnn": cnn, "readme": readme, "preview": preview}


def main():
    parser = argparse.ArgumentParser(description="Takes the pictures of the guide, of the README and of the link previews.")
    parser.add_argument("--only", help="names of the pictures, separated by commas: " + ", ".join(PICTURES))
    names = (parser.parse_args().only or ",".join(PICTURES)).split(",")
    unknown = [name for name in names if name not in PICTURES]
    if unknown:
        parser.error(f"no such pictures: {', '.join(unknown)}")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for name in names:
            for lang in ("en", "ru"):
                for theme in ("light", "dark"):
                    PICTURES[name](browser, lang, theme)
        browser.close()


if __name__ == "__main__":
    main()
