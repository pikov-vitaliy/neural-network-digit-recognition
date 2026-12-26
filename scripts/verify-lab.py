"""Acceptance checks of the lab in a real browser: the fully connected network, the sheet, the lesson and the motion.

Start the lab first, then run the script:

    node bin/digit-lab.js --no-open --port 4173
    python scripts/verify-lab.py --stage all

    --stage state|demo|all   what the network remembers and learns | what moves on the page | both (default: state)
    --only TEXT              only the groups with this text in the name, for example --only teacher
    --lang en|ru|both        the page to open: / or /ru/ (default: both; the two slowest groups run once)
    DIGIT_LAB_URL            address of the lab, by default http://127.0.0.1:4173/
    DIGIT_LAB_VERIFY_OUT     folder for the report and the screenshots, by default a new temporary one

Exit code: 0 all checks passed, 1 something is wrong with the lab, 3 the check itself could not be done.

The browser is the headless Chromium that comes with Playwright. Do not add channel= here: a full Chrome or
Edge with a new profile tries an empty Windows password on every start and can lock the account.
"""
import argparse
import base64
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urljoin

from playwright.sync_api import Error as BrowserError, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(os.environ.get('DIGIT_LAB_VERIFY_OUT') or tempfile.mkdtemp(prefix='digit-lab-'))
URL = os.environ.get('DIGIT_LAB_URL') or 'http://127.0.0.1:4173/'
AUDITS = ROOT / 'docs' / 'audits' / 'codex'
TRAINED_MODEL = AUDITS / '2026-11-15-completion' / 'fixtures' / 'mlp-legacy.json'
OVERFLOW_MODEL = AUDITS / '2026-11-14-full-audit' / 'evidence' / 'math' / 'finite-overflow-model.json'
SAMPLES = ROOT / 'public' / 'samples'
MODEL_KEY = 'ai-engineers-digit-lab-model-v1'
DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]
WAIT_MS = 9000
# The button rests for 0.6 s after a step, so that a double click is one step.
REST_MS = 800

# What the reader must see, word for word. Written here on purpose and not read from the dictionaries of the page.
TEXT = {
    'en': {
        'path': '/', 'looks': 'Looks like {}', 'waiting': 'No answer for this picture yet', 'empty': 'Draw a digit',
        'drawing': 'Your drawing', 'picture': 'Your picture: {}', 'untrained': 'The network is guessing',
        'idle': 'One step', 'choose': 'Choose the right digit first.', 'step': 'One step: this is {}', 'again': 'One more step: this is {}',
        'done': r'The probability of {} went from [\d.]+% to [\d.]+%\. The loss before the step was \d+\.\d+',
        'frozen': 'The weights are frozen', 'held': 'This example is held out', 'busy': 'Epoch ',
        'imported': 'Model loaded: 960 training steps.', 'imported0': 'Model loaded: 0 training steps.',
        'finished': 'Done. 960 steps in all.', 'trained': '960 training steps so far.',
        'start': 'Train: 12 epochs', 'stop': 'Stop', 'stopped': 'Stopped. {} step',
        'metrics': ['0.256554', '90.0%', '75.0%'], 'misses': '5 of 20 held-out examples are misread',
        'range': 'too large to calculate with', 'blank': 'The sheet is empty. Draw a digit first.',
        'unreadable': 'The browser cannot read this picture', 'type': 'This is not a picture', 'no_digit': 'No digit was found',
        'play': 'Play', 'pause': 'Pause', 'note': 'The lines show how this answer was calculated', 'reduced': 'is set to reduce motion',
        'stages': ['Input', 'Sum', 'Activation', 'Loss', 'Gradient', 'New weight'],
        'lead': r'from layer 2, neuron (\d+) to digit (\d+)', 'outdated': 'Nothing was applied',
    },
    'ru': {
        'path': '/ru/', 'looks': 'Больше всего похоже на {}', 'waiting': 'Для этой картинки ответа ещё нет', 'empty': 'Нарисуйте цифру',
        'drawing': 'Ваш рисунок', 'picture': 'Ваша картинка: {}', 'untrained': 'Сеть отвечает наугад',
        'idle': 'Один шаг', 'choose': 'Сначала выберите правильную цифру.', 'step': 'Один шаг: это {}', 'again': 'Ещё один шаг: это {}',
        'done': r'Доля цифры {} была [\d,]+\s%, стала [\d,]+\s%\. Ошибка до шага \d+,\d+',
        'frozen': 'Веса заморожены', 'held': 'Это проверочный пример', 'busy': 'Эпоха ',
        'imported': 'Модель загружена: 960 шагов обучения.', 'imported0': 'Модель загружена: 0 шагов обучения.',
        'finished': 'Готово. Всего 960 шагов.', 'trained': 'Пройдено 960 шагов обучения.',
        'start': 'Обучить: 12 эпох', 'stop': 'Остановить', 'stopped': 'Остановлено. Всего {} шаг',
        'metrics': ['0,256554', '90,0\u00a0%', '75,0\u00a0%'], 'misses': 'Неверно прочитано 5 проверочных примеров из 20',
        'range': 'слишком велики для расчёта', 'blank': 'Лист пустой. Сначала нарисуйте цифру.',
        'unreadable': 'Браузер не может прочитать эту картинку', 'type': 'Это не картинка', 'no_digit': 'Цифра на картинке не найдена',
        'play': 'Пуск', 'pause': 'Пауза', 'note': 'Линии показывают, как посчитан ответ', 'reduced': 'эффекты анимации',
        'stages': ['Вход', 'Сумма', 'Активация', 'Ошибка', 'Градиент', 'Новый вес'],
        'lead': r'слой 2, нейрон (\d+) – цифра (\d+)', 'outdated': 'Шаг не сделан',
    },
}

# Runs before the page: counts the frames that are asked for and remembers what is written on the picture.
WATCH_FRAMES = '''(() => {
    window.__pending = new Set();
    window.__written = [];
    const request = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = (callback) => {
        const id = request.call(window, (time) => { window.__pending.delete(id); callback(time); });
        window.__pending.add(id);
        return id;
    };
    window.cancelAnimationFrame = (id) => { window.__pending.delete(id); return cancel.call(window, id); };
})();'''

# Runs after the page: the page uses the same modules, so their methods can be watched without changing them.
WATCH_MODULES = '''async () => {
    const [{ DigitNetwork }, { ModelSession }, { NetworkView }] = await Promise.all(
        ['/shared/neural-network.js', '/js/model-session.js', '/js/network-view.js'].map((path) => import(path)));
    window.__DigitNetwork = DigitNetwork;
    window.__answers = 0;
    const publish = ModelSession.prototype.publish;
    ModelSession.prototype.publish = function (...args) {
        const answer = publish.apply(this, args);
        window.__answers += 1;
        window.__answer = { pixels: Array.from(answer.pixels), probabilities: Array.from(answer.result.probabilities) };
        return answer;
    };
    const paint = NetworkView.prototype.paintPlate;
    NetworkView.prototype.paintPlate = function (context) {
        window.__view = this;
        window.__written = [];
        const write = context.fillText;
        context.fillText = function (text, x, y, ...rest) {
            window.__written.push({ text: String(text), x, y });
            return write.call(this, text, x, y, ...rest);
        };
        try { return paint.call(this, context); } finally { delete context.fillText; }
    };
    window.__trained = 0;
    const learn = DigitNetwork.prototype.applyTrainingStep;
    DigitNetwork.prototype.applyTrainingStep = function (...args) {
        window.__trained += 1;
        return learn.apply(this, args);
    };
    // The page has already painted itself once: ask it to do so again, now under watch.
    window.dispatchEvent(new Event('resize'));
}'''


class CannotCheck(Exception):
    """The lab was not judged at all: no server, no browser, no files to check with."""


class Checks:
    """Collects the checks of one group. A failed check does not hide the ones after it."""

    def __init__(self):
        self.passed = 0
        self.failures = []

    def that(self, condition, name, got=None):
        if condition is True:
            self.passed += 1
        else:
            self.failures.append(name if got is None else f'{name}; got {json.dumps(got, ensure_ascii=False, default=str)[:400]}')
        return condition is True

    def same(self, got, expected, name):
        return self.that(got == expected, f'{name}: expected {json.dumps(expected, ensure_ascii=False, default=str)[:300]}', got)

    def has(self, text, part, name):
        return self.that(part in text, f'{name}: expected "{part}"', text)


class Lab:
    """The page as its reader uses it."""

    def __init__(self, page, lang):
        self.page = page
        self.lang = lang
        self.words = TEXT[lang]

    def open(self):
        try:
            response = self.page.goto(urljoin(URL, self.words['path']), wait_until='networkidle')
        except BrowserError as error:
            raise CannotCheck(f'The lab does not open at {URL}: {error.message.splitlines()[0]}') from error
        if response is None or not response.ok:
            raise CannotCheck(f'The lab answers {response and response.status} at {urljoin(URL, self.words["path"])}')
        self.watch()

    def watch(self):
        self.page.locator('#lab.ready').wait_for()
        self.page.evaluate(WATCH_MODULES)
        self.settle()

    def reload(self):
        self.page.reload(wait_until='networkidle')
        self.watch()

    def at(self, selector):
        return self.page.locator(selector)

    def text(self, selector):
        return self.at(selector).inner_text().strip()

    def settle(self):
        """The page answers in the next frame. Two frames later everything it had to say is on the screen."""
        self.page.evaluate('() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0))))')

    def until(self, probe, what, timeout=WAIT_MS):
        # The policy of the page forbids eval, so wait_for_function() with a string does not work here.
        end = time.monotonic() + timeout / 1000
        while True:
            value = probe()
            if value:
                return value
            if time.monotonic() > end:
                raise AssertionError(f'Not seen within {timeout / 1000:g} s: {what}')
            self.page.wait_for_timeout(25)

    def until_text(self, selector, part, timeout=WAIT_MS):
        return self.until(lambda: part in self.text(selector), f'"{part}" in {selector}', timeout)

    # What the reader does

    def live(self, on):
        self.at('#live').set_checked(on)
        self.settle()

    def recognize(self):
        self.at('#recognize').click()
        self.settle()

    def example(self, sample_id):
        self.at('#gallery-open').click()
        self.at(f'#gallery-grid button[data-id="{sample_id}"]').click()
        self.settle()

    def upload(self, file, note=None):
        """Uploads a picture. With `note` waits until the sheet says that it holds this picture."""
        self.at('#file').set_input_files(file)
        if note:
            self.until_text('#sheet-note', note)
            self.settle()

    def upload_sample(self, name):
        self.upload(str(SAMPLES / name), self.words['picture'].format(name))

    def draw(self):
        """A five in one line."""
        self.at('#pad').scroll_into_view_if_needed()
        box = self.at('#pad').bounding_box()
        points = [(0.72, 0.2), (0.3, 0.2), (0.28, 0.48), (0.62, 0.46), (0.72, 0.62), (0.6, 0.8), (0.28, 0.78)]
        spots = [(box['x'] + box['width'] * x, box['y'] + box['height'] * y) for x, y in points]
        self.page.mouse.move(*spots[0])
        self.page.mouse.down()
        for spot in spots[1:]:
            self.page.mouse.move(*spot, steps=5)
        self.page.mouse.up()
        self.settle()

    def import_model(self, model, notice=None):
        self.at('#model-file').set_input_files(model)
        if notice:
            self.until_text('#notice-text', notice)
        self.settle()

    def import_trained(self):
        self.import_model(str(TRAINED_MODEL))
        self.until_text('#train-state', self.words['imported'])
        self.settle()

    def name_digit(self, digit):
        """The reader says which digit it really is."""
        self.page.locator('label.choice', has=self.at(f'#teach-{digit}')).click()
        self.settle()

    def force(self, selector):
        """Presses a button even if the page has switched it off: the rule must hold below the button as well."""
        self.at(selector).evaluate('(button) => { button.disabled = false; button.click(); }')
        self.settle()

    # What the reader sees

    def shown(self):
        return self.page.evaluate('''() => {
            const byId = (id) => document.getElementById(id);
            const rows = [...document.querySelectorAll('#answer-rows button')];
            const winners = rows.filter((row) => row.classList.contains('winner'));
            return {
                line: byId('answer-line').textContent, share: byId('answer-share').textContent, note: byId('answer-note').textContent,
                winners: winners.map((row) => Number(row.dataset.digit)),
                order: rows.map((row) => Number(row.dataset.digit)),
                labels: rows.map((row) => row.querySelector('.row-digit').textContent),
                shares: Object.fromEntries(rows.map((row) => [row.dataset.digit, row.querySelector('.row-share').textContent])),
                exact: Object.fromEntries(rows.map((row) => [row.dataset.digit, row.getAttribute('aria-label')])),
                rowsOff: rows.every((row) => row.disabled), stepOff: byId('teach-step').disabled, step: byId('teach-step').textContent,
                cells: [...document.querySelectorAll('#answer-digit rect')].map((cell) => (cell.classList.contains('on') ? 1 : 0)).join(''),
                neuron: byId('neuron-picker').value,
            };
        }''')

    def nothing_shown(self, check, when, line='waiting'):
        shown = self.shown()
        check.same(shown['line'], self.words[line], f'{when}: the answer line is cleared')
        check.same(shown['share'], '', f'{when}: the share is cleared')
        check.same(shown['winners'], [], f'{when}: no digit is marked as the answer')
        check.same(sorted(set(shown['shares'].values())), ['–'], f'{when}: the ten shares are cleared')
        check.that('1' not in shown['cells'], f'{when}: the large digit is cleared')
        check.that(shown['rowsOff'] and shown['stepOff'], f'{when}: nothing can be taught or opened')

    def answer(self):
        """The numbers behind the answer on the screen, exactly as they were calculated."""
        answer = self.page.evaluate('({ count: window.__answers, ...window.__answer })')
        assert len(answer.get('pixels', [])) == 256 and len(answer['probabilities']) == 10, 'The page has not given any answer yet'
        return answer

    def expected(self, model, pixels):
        """What a network from this record says about these pixels. Calculated apart from the page."""
        return self.page.evaluate('''([model, pixels]) => {
            const network = window.__DigitNetwork.fromJSON(JSON.parse(model));
            return Array.from(network.forward(Float32Array.from(pixels)).probabilities);
        }''', [model, pixels])

    def sample_pixels(self, sample_id):
        encoded = next(sample['pixels'] for sample in SET if sample['id'] == sample_id)
        return self.page.evaluate('''async (encoded) => {
            const { prepareGalleryPixels } = await import('/shared/image.js');
            return Array.from(prepareGalleryPixels(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))));
        }''', encoded)

    def model(self):
        """The model the browser keeps, as it is written there. None if there is none."""
        return self.page.evaluate('(key) => localStorage.getItem(key)', MODEL_KEY)

    def steps(self):
        model = self.model()
        return json.loads(model)['steps'] if model else 0

    def weights(self, model=None):
        """The numbers of a record. Without a record: of the network the page starts with."""
        return self.page.evaluate('''(model) => {
            const network = model ? window.__DigitNetwork.fromJSON(JSON.parse(model)) : new window.__DigitNetwork();
            return JSON.stringify(network.toJSON().layers);
        }''', model)

    def after_step(self, model, pixels, digit):
        """The weights after exactly one step at the rate of 0.35. Calculated apart from the page."""
        return self.page.evaluate('''([model, pixels, digit]) => {
            const network = model ? window.__DigitNetwork.fromJSON(JSON.parse(model)) : new window.__DigitNetwork();
            network.trainExample(Float32Array.from(pixels), digit, 0.35);
            return JSON.stringify(network.toJSON().layers);
        }''', [model, pixels, digit])

    def picture(self, selector='#network-canvas'):
        return self.at(selector).evaluate('(canvas) => canvas.toDataURL()')

    def frames(self):
        return self.page.evaluate('window.__pending.size')

    def shot(self, name):
        self.page.screenshot(path=str(OUT / f'{name}-{self.lang}.png'), full_page=True)

    def hide(self, hidden):
        """The browser without a window never hides a tab, so the page is told that it is hidden."""
        self.page.evaluate('''(hidden) => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
            document.dispatchEvent(new Event('visibilitychange'));
        }''', hidden)


def number(text):
    """A number of the page: a decimal comma and a true minus sign are allowed."""
    return float(text.replace('−', '-').replace(',', '.'))


# AUD-01. The digit is the same everywhere: in the answer, in the rows, on the picture, in the sum.
def check_mapping(lab, check):
    page, words = lab.page, lab.words
    lab.live(True)
    for digit in range(10):
        model = page.evaluate('''(digit) => {
            const network = new window.__DigitNetwork();
            for (const layer of network.layers) { layer.weights.fill(0); layer.biases.fill(0); }
            network.layers.at(-1).biases[digit] = 12;
            return JSON.stringify(network.toJSON());
        }''', digit)
        before = lab.model()
        lab.import_model({'name': f'only-{digit}.json', 'mimeType': 'application/json', 'buffer': model.encode()})
        lab.until(lambda: lab.model() not in (None, before), f'the model that always says {digit} is loaded')
        lab.settle()
        check.has(lab.text('#train-state'), words['imported0'], f'{digit}: the page says that the model is loaded')
        shown = lab.shown()
        check.same(shown['line'], words['looks'].format(digit), f'{digit}: the answer line')
        check.same(shown['winners'], [digit], f'{digit}: the marked row')
        check.same(shown['neuron'], f'3:{digit}', f'{digit}: the sum belongs to the answer')
        full = '100.0%' if lab.lang == 'en' else '100,0\u00a0%'
        check.same([key for key, share in shown['shares'].items() if share == full], [str(digit)], f'{digit}: the only row with the full share')
        glyph = page.evaluate("async (digit) => (await import('/shared/glyphs.js')).GLYPHS[digit].join('')", digit)
        check.same(shown['cells'], glyph, f'{digit}: the large digit')
        check.same(shown['order'], DIGITS, f'{digit}: the order of the rows')
        check.same(shown['labels'], [str(item) for item in DIGITS], f'{digit}: the names of the rows')

        # The numbers of any digit open with a press and never train the network.
        other = (digit + 3) % 10
        saved = lab.model()
        for frozen in (False, True):
            lab.at('#frozen').set_checked(frozen)
            lab.settle()
            for pressed in (other, digit):
                lab.at(f'#answer-{pressed}').click()
                lab.settle()
                shown = lab.shown()
                check.same(shown['neuron'], f'3:{pressed}', f'{digit}, frozen {frozen}: a press on the row {pressed} opens its sum')
                check.same(shown['winners'], [digit], f'{digit}, frozen {frozen}: looking at {pressed} does not change the answer')
        lab.at('#frozen').set_checked(False)
        lab.settle()
        check.that(lab.model() == saved, f'{digit}: looking does not change the model')

    # The lines of the picture must run into the row of their own digit.
    lab.import_trained()
    lab.at('.area-graph').scroll_into_view_if_needed()
    for digit in DIGITS:
        lab.at(f'#answer-{digit}').click()
        lab.settle()
        found = page.evaluate('''(digit) => {
            const view = window.__view;
            const canvas = document.getElementById('network-canvas').getBoundingClientRect();
            const row = document.getElementById(`answer-${digit}`).getBoundingClientRect();
            const ends = view.edges.filter(({ layer }) => layer === 3);
            return {
                own: view.place.ownAnswers, targets: [...new Set(ends.map(({ target }) => target))],
                miss: Math.max(...ends.map(({ line }) => Math.abs(canvas.top + line[7] * canvas.height / view.stage.height - row.top - row.height / 2))),
            };
        }''', digit)
        check.that(found['own'] is False and found['targets'] == [digit] and found['miss'] is not None and found['miss'] < 2,
                   f'the lines of {digit} end at the row of {digit}', found)
    lab.shot('01-output-mapping')

    # On a narrow page the picture has its own ten answers.
    for width, axis in ((900, 'y'), (390, 'x')):
        page.set_viewport_size({'width': width, 'height': 1000})
        # The picture is painted only while it can be seen.
        lab.at('#network-canvas').scroll_into_view_if_needed()
        page.wait_for_timeout(200)
        lab.settle()
        written = page.evaluate('window.__written')
        digits = sorted((item for item in written if re.fullmatch(r'\d', item['text'])), key=lambda item: item[axis])
        if not check.same([int(item['text']) for item in digits], DIGITS, f'{width} px: the ten answers on the picture in order'):
            continue
        for item in digits:
            digit = int(item['text'])
            page.evaluate('''({ x, y }) => {
                const canvas = document.getElementById('network-canvas');
                canvas.scrollIntoView({ block: 'center' });
                const box = canvas.getBoundingClientRect();
                const { width, height } = window.__view.stage;
                canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: box.left + x * box.width / width, clientY: box.top + y * box.height / height }));
            }''', {'x': item['x'] + (4 if axis == 'y' else 0), 'y': item['y']})
            lab.settle()
            check.same(lab.at('#neuron-picker').input_value(), f'3:{digit}', f'{width} px: a press on the {digit} of the picture opens its sum')
        if axis == 'y':
            shares = {round(item['y']): item['text'] for item in written if '%' in item['text']}
            on_picture = [shares.get(round(item['y'])) for item in digits]
            exact = lab.answer()['probabilities']
            check.same(on_picture, [f'{exact[digit] * 100:.0f}' + ('%' if lab.lang == 'en' else '\u00a0%') for digit in DIGITS],
                       f'{width} px: the shares on the picture')


# AUD-02. An answer belongs to one picture and one state of the weights. Another picture never inherits it.
def check_stale(lab, check):
    words = lab.words
    lab.import_trained()
    lab.live(False)
    changes = [
        ('an example', lambda: lab.example('digit-1-00')),
        ('the next example', lambda: lab.at('#example-7').click()),
        ('a drawing', lab.draw),
        ('a picture from a file', lambda: lab.upload_sample('digit-2-00.png')),
        ('Undo', lambda: lab.at('#undo').click()),
        ('another model', lab.import_trained),
    ]
    lab.example('digit-0-00')
    lab.nothing_shown(check, 'an example without a request')
    for name, change in changes:
        lab.recognize()
        shown = lab.shown()
        check.that(len(shown['winners']) == 1 and shown['line'] == words['looks'].format(shown['winners'][0]), f'before {name}: there is an answer', shown['line'])
        change()
        lab.settle()
        lab.nothing_shown(check, f'after {name}')
    lab.recognize()
    lab.at('#clear').click()
    lab.settle()
    lab.nothing_shown(check, 'after Clear', 'empty')

    # With "Answer as I draw" there is always an answer, and it is the answer for the picture on the sheet.
    lab.live(True)
    model = lab.model()
    for sample_id in ('digit-0-00', 'digit-1-00', 'digit-7-03'):
        count = lab.page.evaluate('window.__answers')
        lab.example(sample_id)
        answer = lab.answer()
        pixels = lab.sample_pixels(sample_id)
        expected = lab.expected(model, pixels)
        check.that(answer['count'] > count, f'{sample_id}: answered without a request')
        check.that(answer['pixels'] == pixels, f'{sample_id}: the network got this very picture')
        check.that(answer['probabilities'] == expected, f'{sample_id}: the shares are those of the loaded model')
        shown = lab.shown()
        check.same(shown['winners'], [expected.index(max(expected))], f'{sample_id}: the answer on the screen')
        check.same([number(re.sub(r'[^\d.,]', '', shown['shares'][str(digit)])) for digit in range(10)],
                   [float(f'{share * 100:.1f}') for share in expected], f'{sample_id}: the ten shares on the screen')
    lab.draw()
    before = lab.answer()
    box = lab.at('#pad').bounding_box()
    lab.page.mouse.move(box['x'] + box['width'] * 0.2, box['y'] + box['height'] * 0.9)
    lab.page.mouse.down()
    lab.page.mouse.move(box['x'] + box['width'] * 0.8, box['y'] + box['height'] * 0.9, steps=6)
    lab.settle()
    during = lab.answer()
    lab.page.mouse.up()
    check.that(during['count'] > before['count'] and during['pixels'] != before['pixels'], 'the answer follows the pen before it is lifted')
    lab.at('#clear').click()
    lab.settle()
    lab.nothing_shown(check, 'an empty sheet', 'empty')


# AUD-03. A saved example gives the network the same numbers as the example of the gallery.
def check_same_png(lab, check):
    check.same(len(SET), 100, 'examples in the set')
    lab.import_trained()
    check.same(lab.at('#gallery-grid button').count(), 100, 'examples in the gallery')
    rows = []
    for index, sample in enumerate(SET):
        lab.example(sample['id'])
        gallery, gallery_shown = lab.answer(), lab.shown()['exact']
        lab.upload_sample(Path(sample['file']).name)
        upload, upload_shown = lab.answer(), lab.shown()['exact']
        pixels = max(abs(a - b) for a, b in zip(gallery['pixels'], upload['pixels'], strict=True))
        shares = max(abs(a - b) for a, b in zip(gallery['probabilities'], upload['probabilities'], strict=True))
        rows.append({'id': sample['id'], 'pixelDelta': pixels, 'shareDelta': shares})
        check.that(upload['count'] > gallery['count'] and max(gallery['pixels']) > 0 and pixels == 0 and shares == 0 and upload_shown == gallery_shown,
                   f'{sample["id"]}: the file and the gallery give the same input and the same ten shares', rows[-1])
        if (index + 1) % 25 == 0:
            print(f'  {index + 1} of 100 pictures', flush=True)
    (OUT / 'same-png-100.json').write_text(json.dumps(rows, indent=2), encoding='utf-8')


# R-01. One confirmed answer is one step on the digit the reader named, and the drawing stays.
def check_feedback(lab, check):
    page, words = lab.page, lab.words
    step = lab.at('#teach-step')
    lab.live(True)
    lab.draw()
    check.same(lab.text('#sheet-note'), words['drawing'], 'the sheet holds the drawing')
    shown = lab.shown()
    check.has(shown['note'], words['untrained'], 'an untrained network is called guessing')
    guess = shown['winners'][0]
    sheet = lab.picture('#pad')
    pixels = lab.answer()['pixels']
    # The network may be wrong, so its answer is never offered as the right one.
    check.same([shown['step'], shown['stepOff'], lab.text('#teach-note')], [words['idle'], True, words['choose']], 'the reader has to name the digit first')
    check.same(lab.at('#teach-digits input:checked').count(), 0, 'no digit is chosen for the reader')
    lab.name_digit(guess)
    check.same(lab.shown()['step'], words['step'].format(guess), 'the button names the digit it will teach')
    check.same(lab.steps(), 0, 'neither an answer nor a choice trains the network')

    def after_step(name, digit, before, steps):
        lab.settle()
        check.same(lab.steps(), steps, f'{name}: steps')
        check.that(lab.weights(lab.model()) == lab.after_step(before, pixels, digit), f'{name}: exactly one step on the digit {digit}')
        note = lab.text('#teach-note')
        check.that(re.search(words['done'].format(digit), note) is not None, f'{name}: the share before and after and the loss are shown', note)
        check.that(lab.picture('#pad') == sheet, f'{name}: the drawing stays')

    step.dblclick()
    after_step('a double click', guess, None, 1)
    page.wait_for_timeout(REST_MS)
    check.same(lab.steps(), 1, 'the second press of a double click is not kept for later')
    check.same(lab.shown()['step'], words['again'].format(guess), 'one more step has its own name')

    # Naming another digit is not yet a step.
    target = (lab.shown()['winners'][0] + 1) % 10
    before = lab.model()
    lab.at(f'#answer-{target}').click()
    lab.settle()
    check.that(lab.model() == before, 'a press on a row of the answer does not train')
    lab.name_digit(target)
    check.same(lab.shown()['step'], words['again'].format(target), 'the button follows the choice')
    check.that(lab.model() == before, 'a choice alone does not train')

    # Another picture forgets the choice, coming back does not make a step.
    lab.example('digit-4-00')
    check.same(lab.shown()['step'], words['step'].format(4), 'the choice does not pass to another picture')
    check.that(lab.at(f'#teach-{target}').is_disabled(), 'the label of an example cannot be changed')
    lab.at('#undo').click()
    lab.settle()
    check.that(lab.picture('#pad') == sheet, 'Undo brings the drawing back')
    check.same(lab.at('#teach-digits input:checked').count(), 0, 'the old choice is not remembered')
    check.that(lab.model() == before, 'leaving without a step does not train')

    # The keyboard alone: arrows choose the digit, one press of Enter is one step, a held key is not a series.
    lab.name_digit(4)
    target = 5
    page.keyboard.press('ArrowRight')
    lab.settle()
    check.that(lab.at(f'#teach-{target}').is_checked(), f'an arrow key chooses {target}')
    page.keyboard.press('Tab')
    check.same(page.evaluate('document.activeElement.id'), 'teach-step', 'Tab goes from the digits to the step')
    page.keyboard.down('Enter')
    after_step('Enter', target, before, 2)
    for _ in range(12):
        page.wait_for_timeout(80)
        step.focus()
        page.keyboard.down('Enter')
    page.keyboard.up('Enter')
    lab.settle()
    check.same(lab.steps(), 2, 'a held Enter is still one step')

    # A second step is possible, but only as a second press.
    page.wait_for_timeout(REST_MS)
    before = lab.model()
    step.click()
    after_step('one more press', target, before, 3)
    page.wait_for_timeout(REST_MS)

    # The picture changes while the step is being explained: the old step must not be applied to anything.
    before = lab.model()
    check.that(lab.at(f'#teach-{target}').is_checked(), 'the choice stays for the next step on the same picture')
    lab.at('#teach-walk').click()
    check.that(lab.at('#teacher-dialog').is_visible(), 'the step can be opened before it is made')
    lab.upload_sample('digit-2-00.png')
    lab.at('#teacher-stages button').nth(5).click()
    lab.at('#teacher-apply').click()
    lab.until_text('#notice-text', words['outdated'])
    check.that(not lab.at('#teacher-dialog').is_visible(), 'the lesson of the old picture closes')
    check.that(lab.model() == before, 'the step for the old picture is refused')
    lab.at('#undo').click()

    # A frozen network shows its numbers and learns nothing.
    lab.at('#frozen').check()
    lab.settle()
    lab.at(f'#answer-{target}').click()
    lab.settle()
    check.same(lab.shown()['neuron'], f'3:{target}', 'a frozen network still shows its sums')
    check.that(step.is_disabled() and lab.at('#teach-walk').is_disabled(), 'a frozen network cannot be taught')
    check.has(lab.text('#teach-note'), words['frozen'], 'the page says why')
    check.that(lab.model() == before, 'a frozen network does not change')
    lab.shot('02-feedback-after-training')


# AUD-04, AUD-05, R-04. Frozen weights and held-out examples never train, a stopped cycle does not go on in secret.
def check_recognition(lab, check):
    page, words = lab.page, lab.words
    lab.import_trained()
    lab.example('digit-5-00')
    before = lab.model()
    lab.at('#frozen').check()
    lab.settle()
    check.same(lab.text('#train-state'), words['frozen'] + (': the network only answers.' if lab.lang == 'en' else ': сеть только отвечает.'), 'the frozen state is named')
    check.that(lab.at('#train-all').is_disabled() and lab.at('#teach-step').is_disabled(), 'training is switched off')
    check.same(len(lab.shown()['winners']), 1, 'the frozen network still answers')
    lab.force('#train-all')
    lab.until_text('#notice-text', words['frozen'])
    lab.at('#notice-close').click()
    lab.force('#teach-step')
    lab.until_text('#notice-text', words['frozen'])
    lab.at('#notice-close').click()
    lab.at('#answer-7').click()
    lab.at('#neuron-picker').select_option('2:3')
    lab.example('digit-3-01')
    lab.draw()
    page.wait_for_timeout(300)
    check.that(lab.model() == before, 'nothing the reader can do changes frozen weights')

    # Freezing and stopping in the middle of the cycle.
    lab.at('#frozen').uncheck()
    lab.settle()
    # Long pauses between the batches make sure that the cycle is still running when it is interrupted.
    page.evaluate('''() => {
        const timeout = window.setTimeout;
        window.setTimeout = (callback, delay, ...rest) => timeout(callback, delay === 0 ? 60 : delay, ...rest);
    }''')
    for name in ('freezing', 'Stop', 'the other network'):
        start = lab.steps()
        taught = page.evaluate('window.__trained')
        lab.at('#train-all').click()
        lab.until_text('#train-state', words['busy'])
        check.same(lab.text('#train-all'), words['stop'], f'{name}: the button now stops the cycle')
        lab.until(lambda start=start: lab.steps() > start, 'the first epoch is saved')
        # Not between two epochs, where the cycle rests anyway, but among the examples of the second one.
        lab.until(lambda taught=taught: 80 < page.evaluate('window.__trained') - taught < 130, 'the second epoch is under way')
        check.that(lab.at('#teach-step').is_disabled() and lab.at('#export-model').is_disabled(), f'{name}: no single steps and no files during the cycle')
        if name == 'freezing':
            lab.at('#frozen').check()
        elif name == 'Stop':
            lab.at('#train-all').click()
        else:
            lab.at('#tab-cnn').click()
            lab.at('#tab-mlp').click()
        lab.settle()
        stopped = lab.model()
        done = lab.steps() - start
        learned = page.evaluate('window.__trained') - taught
        check.that(80 < done < 160 and done == learned, f'{name}: the cycle was interrupted inside the second epoch, and all its steps are saved', [done, learned])
        page.wait_for_timeout(1500)
        check.that(lab.model() == stopped and page.evaluate('window.__trained') - taught == learned, f'{name}: the network does not go on learning in secret',
                   page.evaluate('window.__trained') - taught)
        check.same(lab.text('#train-all'), words['start'], f'{name}: the cycle is over')
        if name == 'freezing':
            check.has(lab.text('#train-state'), words['frozen'], 'freezing: the state is named')
            lab.at('#frozen').uncheck()
            lab.settle()
            check.that(lab.model() == stopped, 'freezing: taking the tick away does not start the cycle again')
        else:
            check.has(lab.text('#train-state'), words['stopped'].format(lab.steps()), f'{name}: the page says after which step')

    # Held-out examples.
    lab.at('#gallery-open').click()
    for split, count in (('validation', 20), ('train', 80), ('all', 100)):
        lab.at('#gallery-filter').select_option(split)
        check.same(lab.at('#gallery-grid button:visible').count(), count, f'the gallery shows {split}')
    lab.at('#gallery-filter').select_option('validation')
    lab.at('#gallery-grid button[data-id="digit-0-08"]').click()
    lab.settle()
    before = lab.model()
    check.that(lab.at('#teach-step').is_disabled() and lab.at('#teach-walk').is_disabled(), 'a held-out example cannot be taught')
    check.has(lab.text('#teach-note'), words['held'], 'the page says why')
    lab.force('#teach-step')
    check.that(lab.at('#notice').is_visible(), 'a forced step is refused aloud')
    lab.force('#teach-walk')
    check.that(not lab.at('#teacher-dialog').is_visible(), 'there is no lesson on a held-out example')
    check.that(lab.model() == before, 'a held-out example never trains')
    lab.live(False)
    lab.recognize()
    check.that(len(lab.shown()['winners']) == 1 and lab.at('#teach-step').is_disabled(), 'an answer on request gives no right to train either')


# AUD-08, AUD-10. A model survives the reload and the file, a dangerous file changes nothing.
def check_import_and_reload(lab, check):
    page, words = lab.page, lab.words

    def metrics():
        return [lab.text(selector) for selector in ('#loss-value', '#train-accuracy', '#validation-accuracy')]

    lab.example('digit-3-00')
    lab.at('#train-all').click()
    lab.until_text('#train-state', words['finished'], 60000)
    lab.settle()
    check.same(lab.steps(), 960, 'steps after 12 epochs')
    check.same(metrics(), words['metrics'], 'the numbers of 1.1.0 after 12 epochs')
    check.same(lab.at('#epochs li.filled').count(), 12, 'columns of the epochs')
    check.same(lab.at('#history-body tr').count(), 12, 'rows of the history')
    check.same(len(lab.shown()['winners']), 1, 'the picture on the sheet gets the answer of the trained network')

    history = lab.at('#history-body').evaluate('(body) => [...body.rows].map((row) => [...row.cells].map((cell) => cell.textContent))')
    check.same([row[0] for row in history], [str(epoch) for epoch in range(1, 13)], 'epochs of the history')
    check.same(history[-1], ['12', '960', *words['metrics']], 'the last epoch of the history')
    check.has(lab.text('#misses-title'), words['misses'], 'the list of misread examples')
    check.same(lab.at('#misses button').count(), 5, 'misread examples')
    lab.at('#misses button').first.click()
    lab.settle()
    note = lab.text('#sheet-note')
    check.that(re.search(r'\d', note) is not None and lab.at('#teach-step').is_disabled() and len(lab.shown()['winners']) == 1, 'a misread example goes to the sheet, but not into the training', note)
    label = int(re.search(r'\d', note).group())
    check.that(lab.shown()['winners'] != [label], 'the network does misread it')

    lab.reload()
    check.same(metrics(), words['metrics'], 'the numbers after the reload')
    check.same(lab.at('#history-body tr').count(), 12, 'the history after the reload')
    check.same(lab.text('#train-state'), words['trained'], 'the reloaded network is called trained, not new')
    check.same(lab.at('#epochs li.filled').count(), 12, 'columns of the epochs after the reload')

    lab.example('digit-3-00')
    before = lab.answer()
    with page.expect_download() as download:
        lab.at('#export-model').click()
    exported = OUT / f'verified-model-{lab.lang}.json'
    download.value.save_as(str(exported))
    check.same(download.value.suggested_filename, 'digit-lab-model-960.json', 'the name of the file')
    check.that(lab.weights(exported.read_text(encoding='utf-8')) == lab.weights(lab.model()), 'the file holds the weights of the network')

    lab.import_model(str(exported))
    lab.until_text('#train-state', words['imported'])
    check.same(lab.at('#history-body tr').count(), 0, 'an import over a trained network takes its history away')

    # Now the model is replaced in between, so that the import has something to do.
    lab.at('#reset-model').click()
    lab.at('#reset-go').click()
    lab.settle()
    check.same(lab.model(), None, 'the reset forgets the saved model')
    check.that(lab.answer()['probabilities'] != before['probabilities'], 'the reset network answers differently')
    lab.import_model(str(exported))
    lab.until_text('#train-state', words['imported'])
    lab.settle()
    check.that(lab.answer()['probabilities'] == before['probabilities'], 'the imported network gives the same shares')
    check.same(lab.at('#history-body tr').count(), 0, 'an imported network has no history of this page')
    check.that(not lab.at('#log-charts').is_visible(), 'nor its curves')
    check.same(metrics(), words['metrics'], 'the numbers of the imported network')

    saved, count = lab.model(), lab.answer()['count']
    lab.import_model(str(OVERFLOW_MODEL), words['range'])
    check.that(lab.model() == saved, 'a dangerous model does not replace the saved one')
    check.that(lab.answer()['probabilities'] == before['probabilities'] and len(lab.shown()['winners']) == 1, 'nor the one on the page')
    lab.example('digit-1-00')
    lab.example('digit-3-00')
    check.that(lab.answer()['count'] > count and lab.answer()['probabilities'] == before['probabilities'], 'the old network goes on answering')
    body = page.locator('body').inner_text()
    check.that('NaN' not in body and 'Infinity' not in body, 'no broken numbers on the page')
    lab.reload()
    check.same(lab.at('#gallery-grid button').count(), 100, 'the examples after the last reload')
    check.same(metrics(), words['metrics'], 'the numbers after the last reload')
    check.same(lab.text('#train-state'), words['trained'], 'the state after the last reload')
    check.same(lab.steps(), 960, 'steps after the last reload')


# An empty sheet and a bad file are explained in the language of the page and change nothing.
def check_input_errors(lab, check):
    words = lab.words
    notice = lab.at('#notice')
    lab.live(False)
    lab.at('#clear').click()
    lab.settle()
    check.same(lab.text('#sheet-note'), 'The sheet is empty' if lab.lang == 'en' else 'Лист пустой', 'an empty sheet is called empty')
    check.that(lab.at('#recognize').is_visible() and lab.at('#recognize').is_disabled(), 'an empty sheet cannot be recognised')
    lab.force('#recognize')
    check.same(lab.text('#notice-text'), words['blank'], 'the page asks for a digit')
    lab.nothing_shown(check, 'an empty sheet', 'empty')
    lab.at('#notice-close').click()

    lab.example('digit-6-00')
    lab.recognize()
    before = lab.shown()
    blank = lab.page.evaluate('''() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 120;
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, 120, 120);
        return canvas.toDataURL('image/png').split(',')[1];
    }''')
    for name, file, words_of in (
        ('a broken PNG', {'name': 'broken.png', 'mimeType': 'image/png', 'buffer': b'not a PNG'}, 'unreadable'),
        ('a text file', {'name': 'notes.txt', 'mimeType': 'text/plain', 'buffer': b'5'}, 'type'),
        ('a blank picture', {'name': 'blank.png', 'mimeType': 'image/png', 'buffer': base64.b64decode(blank)}, 'no_digit'),
    ):
        lab.upload(file)
        lab.until(notice.is_visible, f'a notice about {name}')
        said = lab.text('#notice-text')
        check.has(said, words[words_of], f'{name}: the notice')
        check.that(re.search('decod|error|exception', said, re.I) is None, f'{name}: no technical words', said)
        check.same(lab.shown(), before, f'{name}: the sheet and its answer stay')
        lab.at('#notice-close').click()
    check.same(lab.steps(), 0, 'no training on the way')


# R-02. The signal keeps moving, changes nothing, and stops when nobody needs it.
def check_animation(lab, check):
    page, words = lab.page, lab.words
    motion = lab.at('#motion')

    def clock_over(milliseconds):
        start = page.evaluate('[performance.now(), window.__view.stage.clock]')
        page.wait_for_timeout(milliseconds)
        end = page.evaluate('[performance.now(), window.__view.stage.clock]')
        return (end[1] - start[1]) / (end[0] - start[0])

    lab.import_trained()
    lab.live(False)
    lab.example('digit-5-00')
    check.that(motion.is_disabled(), 'without an answer there is nothing to play')
    lab.recognize()
    lab.at('.area-graph').scroll_into_view_if_needed()
    model, shown = lab.model(), lab.shown()
    check.that(page.evaluate('window.__view.edges.length') > 0, 'the picture has lines for the signal')
    check.has(lab.text('.area-note [data-kind="mlp"]'), words['note'], 'the picture is explained')

    started = page.evaluate('performance.now()')
    last = lab.picture()
    for second in range(3, 31, 3):
        page.wait_for_timeout(2700)
        now = lab.picture()
        page.wait_for_timeout(300)
        later = lab.picture()
        check.that(now != last or later != now, f'the signal still moves after {second} s')
        last = later
    lasted = page.evaluate('performance.now()') - started
    check.that(lasted >= 29900, 'watched for 30 seconds', lasted)
    check.that(lab.model() == model, 'the motion does not change the model')
    check.same(lab.shown(), shown, 'the motion does not change the answer')
    lab.shot('03-continuous-animation')

    check.same(lab.text('#motion'), words['pause'], 'the button offers a pause')
    motion.click()
    lab.settle()
    check.same(lab.text('#motion'), words['play'], 'the button offers to go on')
    paused = lab.picture()
    page.wait_for_timeout(400)
    check.that(lab.picture() == paused, 'a pause stops the picture')
    check.same(lab.frames(), 0, 'a pause stops the work as well')
    motion.click()
    page.wait_for_timeout(1500)
    check.that(page.evaluate('window.__view.stage.isMoving') and clock_over(400) > 0.3, 'after the pause the signal goes on')

    # A frame may take long on a busy computer, so the pace is compared and not measured exactly.
    paces = {}
    for speed in ('0.5', '1', '2'):
        lab.at('#speed').select_option(speed)
        paces[speed] = clock_over(1200)
    check.that(1.5 < paces['1'] / paces['0.5'] < 2.6 and 1.5 < paces['2'] / paces['1'] < 2.6, 'the speed changes the pace', paces)
    check.that(lab.model() == model, 'the speed does not change the model')

    lab.at('#recognize').evaluate('(button) => { for (let index = 0; index < 10; index += 1) button.click(); }')
    page.wait_for_timeout(150)
    check.same(lab.frames(), 1, 'ten presses do not start ten loops')

    # The old scenario used two real tabs. The browser without a window never hides one, so the state is played.
    lab.hide(True)
    page.wait_for_timeout(300)
    check.same(lab.frames(), 0, 'a hidden page asks for no frames')
    clock = page.evaluate('window.__view.stage.clock')
    page.wait_for_timeout(300)
    check.same(page.evaluate('window.__view.stage.clock'), clock, 'the signal waits while the page is hidden')
    lab.hide(False)
    page.wait_for_timeout(300)
    check.same(lab.frames(), 1, 'back on the screen there is one loop again')
    check.that(page.evaluate('window.__view.stage.clock') > clock, 'and the signal goes on')
    check.that(lab.model() == model and lab.shown() == shown, 'hiding the page changes nothing')

    # The answer of the old picture must not go on playing over the new one.
    lab.example('digit-2-00')
    page.wait_for_timeout(150)
    lab.nothing_shown(check, 'a new picture')
    check.same(lab.frames(), 0, 'a new picture stops the motion')
    check.same(page.evaluate('window.__view.edges.length'), 0, 'and takes the old lines away')
    check.that(motion.is_disabled(), 'and there is nothing to pause')


# R-02. A reader who asked the system for less motion gets the same picture standing still.
def check_reduced_motion(lab, check):
    page = lab.page
    lab.import_trained()
    lab.example('digit-5-00')
    lab.at('.area-graph').scroll_into_view_if_needed()
    page.wait_for_timeout(200)
    check.same(len(lab.shown()['winners']), 1, 'there is an answer')
    check.that(page.evaluate('window.__view.edges.length') > 0, 'the main path is drawn')
    first = lab.picture()
    page.wait_for_timeout(600)
    check.that(lab.picture() == first, 'the picture stands still')
    check.same(lab.frames(), 0, 'and asks for no frames')
    check.that(lab.at('#motion').is_disabled() and lab.at('#speed').is_disabled(), 'there is nothing to play')
    check.has(lab.text('#motion-note'), lab.words['reduced'], 'the page says why')


# AUD-06, R-03. One step in six stages. It is calculated first and made only if the reader wants it.
def check_teacher(lab, check):
    page, words = lab.page, lab.words
    dialog = lab.at('#teacher-dialog')
    numbers = {'old': 0, 'gradient': 4, 'rate': 5, 'delta': 5, 'new': 5}
    lab.import_trained()
    before = lab.model()

    def walk():
        """Goes through the six stages with "Next" and returns the five numbers of the last one."""
        lab.at('#teach-walk').click()
        check.that(dialog.is_visible(), 'the lesson opens')
        for stage in range(6):
            current = lab.at('#teacher-stages button[aria-current="step"]')
            check.same(current.count(), 1, f'stage {stage + 1}: one stage is marked')
            check.same(current.inner_text().strip(), words['stages'][stage], f'stage {stage + 1}: the marked stage')
            check.same(lab.text('#teacher-stage-title'), words['stages'][stage], f'stage {stage + 1}: the title')
            check.that(len(lab.text('#teacher-explanation')) > 20 and re.search(r'\d', lab.text('#teacher-formula')) is not None,
                       f'stage {stage + 1}: words and numbers', lab.text('#teacher-formula'))
            early = [name for name, first in numbers.items() if (lab.text(f'#teacher-{name}') != '–') != (stage >= first)]
            check.same(early, [], f'stage {stage + 1}: the numbers appear when the lesson has reached them')
            check.that(lab.at('#teacher-apply').is_disabled() == (stage < 5), f'stage {stage + 1}: the step can be made only at the end')
            check.that(lab.model() == before, f'stage {stage + 1}: the lesson does not touch the model')
            if stage < 5:
                lab.at('#teacher-next').click()
        return {name: lab.text(f'#teacher-{name}') for name in numbers}

    # On its own, at 2x: from the first stage to the last and no further.
    lab.at('#speed').select_option('2')
    lab.at('#teach-walk').click()
    play = lab.at('#teacher-play')
    check.same(play.inner_text(), words['play'], 'the lesson waits for the reader')
    play.click()
    started = time.monotonic()
    check.same(play.inner_text(), words['pause'], 'the lesson can be paused')
    lab.until_text('#teacher-stage-title', words['stages'][1])
    pace = time.monotonic() - started
    check.that(1.2 < pace < 2.6, 'at 2x a stage takes about 1.6 s', pace)
    play.click()
    check.same(play.inner_text(), words['play'], 'the pause is seen on the button')
    page.wait_for_timeout(2000)
    check.same(lab.text('#teacher-stage-title'), words['stages'][1], 'a paused lesson stays where it is')
    play.click()
    lab.hide(True)
    check.same(play.inner_text(), words['play'], 'a hidden page pauses the lesson')
    lab.hide(False)
    play.click()
    lab.until_text('#teacher-stage-title', words['stages'][5], 12000)
    page.wait_for_timeout(300)
    check.that(dialog.is_visible() and lab.model() == before, 'the lesson ends without making the step')
    dialog.locator('[data-close]').click()
    check.that(not dialog.is_visible() and lab.model() == before, 'the lesson can be left without a step')

    fast = walk()
    dialog.locator('[data-close]').click()
    lab.at('#speed').select_option('0.5')
    slow = walk()
    check.same(slow, fast, 'the numbers do not depend on the speed')

    value = {name: number(text) for name, text in slow.items()}
    check.same(value['rate'], 0.35, 'the learning rate')
    check.that(value['gradient'] != 0 and abs(value['delta'] + value['rate'] * value['gradient']) < 2e-6, 'change = -rate x gradient', value)
    check.that(abs(value['new'] - (value['old'] - value['rate'] * value['gradient'])) < 3e-6, 'new = old - rate x gradient', value)

    # The numbers of the lesson are the numbers of the network, before the step and after it.
    lead = lab.text('#teacher-lead')
    link = re.search(words['lead'], lead)
    if check.that(link is not None, 'the lesson names its link', lead):
        source, target = int(link.group(1)) - 1, int(link.group(2))
        weight = '''([model, position]) => window.__DigitNetwork.fromJSON(JSON.parse(model)).layers[2].weights[position]'''
        position = target * 12 + source
        check.that(abs(page.evaluate(weight, [before, position]) - value['old']) < 6e-7, 'the old weight is that of the network', value['old'])
        lab.shot('04-teacher-weight-stage')
        pixels = lab.answer()['pixels']
        digit = int(re.search(r'\d', lab.text('#sheet-note')).group())
        lab.at('#teacher-apply').click()
        lab.settle()
        check.that(not dialog.is_visible(), 'the lesson closes after the step')
        check.same(lab.steps(), 961, 'the lesson makes exactly one step')
        check.that(abs(page.evaluate(weight, [lab.model(), position]) - value['new']) < 6e-7, 'the new weight is the one that was shown', value['new'])
        check.that(lab.weights(lab.model()) == lab.after_step(before, pixels, digit), 'it is the ordinary step on the label of the example')


# name, stage, function, runs in every language
GROUPS = [
    ('AUD-01 mapping', 'state', check_mapping, True),
    ('AUD-02 stale result', 'state', check_stale, True),
    ('AUD-03 100 PNG', 'state', check_same_png, False),
    ('R-01 feedback', 'state', check_feedback, True),
    ('AUD-04/05 recognition', 'state', check_recognition, True),
    ('AUD-08/10 import/reload', 'state', check_import_and_reload, True),
    ('input errors', 'state', check_input_errors, True),
    ('R-02 continuous animation', 'demo', check_animation, False),
    ('R-02 reduced motion', 'demo', check_reduced_motion, True),
    ('AUD-06/R-03 teacher', 'demo', check_teacher, True),
]
SET = []


def read_files():
    """Everything the checks compare with. Without it there is nothing to say about the lab."""
    for file in (TRAINED_MODEL, OVERFLOW_MODEL):
        try:
            json.loads(file.read_text(encoding='utf-8'))
        except (OSError, ValueError) as error:
            raise CannotCheck(f'Cannot read {file}: {error}') from error
    try:
        SET.extend(json.loads((SAMPLES / 'manifest.json').read_text(encoding='utf-8'))['samples'])
    except (OSError, ValueError, KeyError) as error:
        raise CannotCheck(f'Cannot read {SAMPLES / "manifest.json"}: {error}') from error
    try:
        OUT.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise CannotCheck(f'Cannot write to {OUT}: {error}') from error


def run_group(browser, name, function, lang):
    check = Checks()
    context = browser.new_context(viewport={'width': 1440, 'height': 1000}, accept_downloads=True,
                                  reduced_motion='reduce' if 'reduced motion' in name else 'no-preference')
    try:
        page = context.new_page()
        page.set_default_timeout(WAIT_MS)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('console', lambda message: errors.append(message.text) if message.type == 'error' else None)
        page.add_init_script(WATCH_FRAMES)
        lab = Lab(page, lang)
        try:
            lab.open()
            check.same(page.evaluate('document.documentElement.lang'), lang, 'the language of the page')
            function(lab, check)
        except (AssertionError, BrowserError, ValueError, KeyError, IndexError, TypeError, AttributeError, ArithmeticError) as error:
            # An element that is not there, or not where it was, is a failure of the lab and not a reason to skip.
            line = error.__traceback__
            while line.tb_next and line.tb_next.tb_frame.f_code.co_filename == __file__:
                line = line.tb_next
            check.failures.append(f'stopped at line {line.tb_lineno}: {type(error).__name__}: {str(error)[:500]}')
        check.same(errors, [], 'errors of the page')
        if check.failures:
            try:
                lab.shot('failure-' + re.sub(r'\W+', '-', name))
            except BrowserError as error:
                print(f'  no screenshot: {str(error)[:200]}')
    finally:
        context.close()
    return {'name': name, 'lang': lang, 'passed': check.passed, 'failed': len(check.failures), 'failures': check.failures}


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        raise CannotCheck(message)


def main():
    parser = Arguments(description='Acceptance checks of the lab in a browser. DIGIT_LAB_URL is the address of the lab, by default http://127.0.0.1:4173/.')
    parser.add_argument('--stage', choices=['state', 'demo', 'all'], default='state')
    parser.add_argument('--only', help='run only the groups with this text in the name')
    parser.add_argument('--lang', choices=['en', 'ru', 'both'], default='both')
    args = parser.parse_args()
    languages = ['en', 'ru'] if args.lang == 'both' else [args.lang]
    plan = [(name, function, lang) for name, stage, function, everywhere in GROUPS
            if args.stage in (stage, 'all') and (args.only or '').lower() in name.lower()
            for lang in (languages if everywhere else languages[:1])]
    if not plan:
        raise CannotCheck(f'No group of the stage "{args.stage}" has "{args.only}" in its name')
    read_files()
    results = []
    with sync_playwright() as playwright:
        try:
            browser = playwright.chromium.launch()
        except BrowserError as error:
            raise CannotCheck(f'The browser does not start: {error.message.splitlines()[0]}') from error
        for name, function, lang in plan:
            started = time.monotonic()
            result = run_group(browser, name, function, lang)
            results.append(result)
            print(f'{"FAIL" if result["failed"] else "PASS"} {name} [{lang}]: {result["passed"]} passed, {result["failed"]} failed, {time.monotonic() - started:.0f} s', flush=True)
            for failure in result['failures']:
                print(f'  - {failure}', flush=True)
        browser.close()
    passed = sum(result['passed'] for result in results)
    failed = sum(result['failed'] for result in results)
    name = f'{args.stage}-results' + (f'-only-{re.sub(r"[^a-z0-9]+", "-", args.only.lower())}' if args.only else '')
    (OUT / f'{name}.json').write_text(json.dumps({'url': URL, 'stage': args.stage, 'checks': passed + failed, 'failed': failed, 'groups': results}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'{passed + failed} checks in {len(results)} groups, {failed} failed. Report: {OUT / (name + ".json")}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    try:
        code = main()
    except (CannotCheck, BrowserError) as problem:
        print(f'NOT CHECKED: {problem}', file=sys.stderr)
        code = 3
    raise SystemExit(code)
