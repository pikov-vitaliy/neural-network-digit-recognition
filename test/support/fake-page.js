/**
 * The few parts of a browser page that the drawing modules touch. Nothing is laid out here: a test gives the sizes itself.
 * Import it before the modules of the page.
 */
export class FakeNode extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.attributes = {};
    this.children = [];
    this.parent = null;
    this.hidden = false;
    this.clientWidth = 0;
    this.clientHeight = 0;
    this.offsetWidth = 0;
    this.bounds = { left: 0, top: 0, width: 0, height: 0 };
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.classes = new Set();
    this.classList = {
      toggle: (name, on) => { if (on) this.classes.add(name); else this.classes.delete(name); },
      contains: (name) => this.classes.has(name),
    };
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'hidden') this.hidden = true;
  }

  append(...children) {
    for (const child of children) if (child instanceof FakeNode) child.parent = this;
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  get textContent() { return this.children.map((child) => (child instanceof FakeNode ? child.textContent : String(child))).join(''); }
  set textContent(text) { this.children = [text]; }
  get rows() { return this.children.filter(({ tag }) => tag === 'tr'); }

  contains(node) {
    for (let current = node; current; current = current.parent) if (current === this) return true;
    return false;
  }

  /** Every node with this tag inside, in the order of the document. */
  all(tag) { return this.children.flatMap((child) => (child instanceof FakeNode ? [...(child.tag === tag ? [child] : []), ...child.all(tag)] : [])); }
  querySelector(tag) { return this.all(tag)[0] ?? null; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() { page.document.activeElement = this; }
  getBoundingClientRect() { return this.bounds; }
  getContext() { return (this.context ??= new FakeContext()); }
}

/** A drawing context that remembers what was asked of it. */
export class FakeContext {
  constructor() { this.calls = []; }
  setLineDash(dash) { this.dash = dash; }
  beginPath() { this.path = []; }
  moveTo(...point) { this.path.push(point); }
  lineTo(...point) { this.path.push(point); }
  stroke() { this.calls.push(['stroke', this.strokeStyle, this.globalAlpha, ...this.path.flat()]); }
  fillText(words, ...place) { this.calls.push(['fillText', words, this.textAlign, ...place]); }
  setTransform(...values) { this.calls.push(['setTransform', ...values]); }
  clearRect(...values) { this.calls.push(['clearRect', ...values]); }
  drawImage(...values) { this.calls.push(['drawImage', ...values]); }
  fillRect(...values) { this.calls.push(['fillRect', this.fillStyle, this.globalAlpha, ...values]); }
}

class FakeObserver {
  constructor(callback) { this.callback = callback; }
  observe(node) { page.observers.push({ kind: this.constructor.name, node, report: this.callback }); }
}

/** What a test turns by hand: the size of the text, the colours, the frames and the observers. */
export const page = {
  document: Object.assign(new EventTarget(), {
    documentElement: new FakeNode('html'),
    activeElement: null,
    hidden: false,
    getElementById: (id) => page.named[id] ?? null,
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (_, tag) => new FakeNode(tag),
  }),
  fontSize: 20,
  colors: {},
  lessMotion: Object.assign(new EventTarget(), { matches: false }),
  observers: [],
  frames: [],
  /** The nodes the modules find by their id. */
  named: {},
  /** Runs the frames that were asked for, at this time of the clock. Returns how many there were. */
  frame(time) {
    const waiting = page.frames.splice(0);
    for (const callback of waiting) callback(time);
    return waiting.length;
  },
  /** Tells the observers of the node what has happened. */
  notify(kind, node, ...entries) {
    const found = page.observers.filter((observer) => observer.kind === kind && observer.node === node);
    if (!found.length) throw new Error(`Nobody watches the ${node.tag} with a ${kind}`);
    for (const { report } of found) report(entries);
  },
};

Object.assign(globalThis, {
  document: page.document,
  devicePixelRatio: 1,
  ResizeObserver: class ResizeObserver extends FakeObserver {},
  IntersectionObserver: class IntersectionObserver extends FakeObserver {},
  getComputedStyle: () => ({ fontSize: `${page.fontSize}px`, getPropertyValue: (name) => page.colors[name] ?? '' }),
  matchMedia: () => page.lessMotion,
  requestAnimationFrame: (callback) => page.frames.push(callback),
});
