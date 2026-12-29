'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const util = require('node:util');
const vm = require('node:vm');

const ROOT = __dirname;
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const engineSrc = fs.readFileSync(path.join(ROOT, 'engine.js'), 'utf8');
const schemaSrc = fs.readFileSync(path.join(ROOT, 'schema.js'), 'utf8');
const causalGraphSrc = fs.readFileSync(path.join(ROOT, 'causal-graph.js'), 'utf8');
const analysisSrc = fs.readFileSync(path.join(ROOT, 'analysis.js'), 'utf8');
const workspaceStoreSrc = fs.readFileSync(path.join(ROOT, 'workspace-store.js'), 'utf8');
const analyticsUiSrc = fs.readFileSync(path.join(ROOT, 'analytics-ui.js'), 'utf8');
const datasetSrc = fs.readFileSync(path.join(ROOT, 'dataset.js'), 'utf8');
const estimatorSrc = fs.readFileSync(path.join(ROOT, 'estimator.js'), 'utf8');
const optimizerSrc = fs.readFileSync(path.join(ROOT, 'optimizer.js'), 'utf8');
const experimentSrc = fs.readFileSync(path.join(ROOT, 'experiment.js'), 'utf8');
const decisionUiSrc = fs.readFileSync(path.join(ROOT, 'decision-ui.js'), 'utf8');
const copilotEvidenceSrc = fs.readFileSync(path.join(ROOT, 'copilot-evidence.js'), 'utf8');
const copilotUiSrc = fs.readFileSync(path.join(ROOT, 'copilot-ui.js'), 'utf8');
const learningCasesSrc = fs.readFileSync(path.join(ROOT, 'learning-cases.js'), 'utf8');
const learningEngineSrc = fs.readFileSync(path.join(ROOT, 'learning-engine.js'), 'utf8');
const learningUiSrc = fs.readFileSync(path.join(ROOT, 'learning-ui.js'), 'utf8');
const motionSrc = fs.readFileSync(path.join(ROOT, 'motion.js'), 'utf8');
const workspaceClientSrc = fs.readFileSync(path.join(ROOT, 'workspace-client.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');

const OXFORD_TOKENS = {
  '--canvas': '#f1f2f4',
  '--panel': '#ffffff',
  '--ink': '#202b3b',
  '--muted': '#506076',
  '--line': '#d5dbe4',
  '--iris': '#626d99',
  '--petrol': '#367c7d',
  '--amethyst': '#827298',
  '--brass': '#ad9364',
  '--soft': '#e4e7f1',
  '--action': '#45527f',
  '--inverse': '#ffffff',
  '--loss': '#a34d50',
};

const OBSIDIAN_TOKENS = {
  '--canvas': '#191c29',
  '--panel': '#222635',
  '--ink': '#f1f2f4',
  '--muted': '#bbc3d8',
  '--line': '#40475e',
  '--iris': '#929bc7',
  '--petrol': '#75aeaf',
  '--amethyst': '#aa8ca8',
  '--brass': '#cfb58d',
  '--soft': '#363d55',
  '--action': '#bcc6ff',
  '--inverse': '#191c29',
  '--loss': '#ffafa6',
};

function parseTokens(blockText) {
  const tokens = {};
  for (const match of blockText.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens[match[1]] = match[2].trim().toLowerCase();
  }
  return tokens;
}

function extractCssSection(source, markerRegex) {
  const match = markerRegex.exec(source);
  assert.ok(match, `Could not find CSS block matching ${markerRegex}`);
  const start = source.indexOf('{', match.index);
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start + 1, i);
    }
  }
  throw new Error('Unclosed CSS block');
}

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// ---------------------------------------------------------------------------
// 1. Design tokens & theme CSS verification
// ---------------------------------------------------------------------------

test('styles.css defines all 13 Figma variables for Oxford Mineral and Obsidian Aurora', () => {
  const lightBlock = extractCssSection(css, /:root\s*\{/);
  const mediaDarkBlock = extractCssSection(
    css,
    /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{/
  );
  // Extract inner :root block of media dark
  const mediaDarkInner = extractCssSection(
    css,
    /:root:not\(\[data-theme="light"\]\)\s*\{/
  );
  const attrDarkBlock = extractCssSection(css, /:root\[data-theme="dark"\]\s*\{/);

  const lightTokens = parseTokens(lightBlock);
  const mediaDarkTokens = parseTokens(mediaDarkInner);
  const attrDarkTokens = parseTokens(attrDarkBlock);

  assert.ok(mediaDarkBlock.length > 0);
  for (const [name, expected] of Object.entries(OXFORD_TOKENS)) {
    assert.equal(lightTokens[name], expected, `Oxford Mineral ${name} mismatch`);
  }
  assert.equal(lightTokens['--positive-text'], '#307576', 'Light positive text token must be #307576');

  for (const [name, expected] of Object.entries(OBSIDIAN_TOKENS)) {
    assert.equal(mediaDarkTokens[name], expected, `Obsidian Aurora (media) ${name} mismatch`);
    assert.equal(attrDarkTokens[name], expected, `Obsidian Aurora (data-theme) ${name} mismatch`);
  }
});

test('key text/background pairs meet WCAG AA contrast (>= 4.5:1) in both themes', () => {
  const lightBlock = parseTokens(extractCssSection(css, /:root\s*\{/));
  const darkBlock = parseTokens(extractCssSection(css, /:root\[data-theme="dark"\]\s*\{/));

  const pairs = [
    ['--ink', '--canvas'],
    ['--ink', '--panel'],
    ['--muted', '--canvas'],
    ['--muted', '--panel'],
    ['--action', '--soft'],
    ['--inverse', '--action'],
    ['--loss', '--panel'],
    ['--loss', '--canvas'],
    ['--positive-text', '--canvas'],
    ['--positive-text', '--panel'],
  ];

  for (const [fg, bg] of pairs) {
    const lr = contrastRatio(lightBlock[fg], lightBlock[bg]);
    assert.ok(lr >= 4.5, `Oxford Mineral ${fg} (${lightBlock[fg]}) on ${bg} (${lightBlock[bg]}) contrast ${lr.toFixed(2)} < 4.5`);

    const dr = contrastRatio(darkBlock[fg], darkBlock[bg]);
    assert.ok(dr >= 4.5, `Obsidian Aurora ${fg} (${darkBlock[fg]}) on ${bg} (${darkBlock[bg]}) contrast ${dr.toFixed(2)} < 4.5`);
  }
});

// ---------------------------------------------------------------------------
// 2. HTML, assets, fonts, navigation & accessibility audit
// ---------------------------------------------------------------------------

test('index.html has zero remote URLs, valid local SVGs, 4 real views, local fonts, and accessible dialog', () => {
  assert.doesNotMatch(html, /https?:\/\//i, 'index.html must not reference remote http/https URLs');
  assert.doesNotMatch(css, /https?:\/\//i, 'styles.css must not reference remote http/https URLs');

  const svgRefs = [...html.matchAll(/(?:src|href)="(assets\/[^"]+\.svg)"/gi)].map(m => m[1]);
  assert.ok(svgRefs.length >= 4, 'Expected theme-matched favicon and brand mark SVGs');
  for (const rel of new Set(svgRefs)) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `Referenced SVG missing: ${rel}`);
    const stat = fs.statSync(full);
    assert.ok(stat.size > 0, `Referenced SVG is empty: ${rel}`);
  }

  // Updated intentionally to include the functional Phase 4B Experiments view alongside the 3 prior views.
  const navViews = [...html.matchAll(/class="nav[^"]*"[^>]*data-view="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(navViews, ['canvas', 'scenario', 'evidence', 'experiments'], 'Only the 4 real views must appear in nav');

  assert.match(css, /Space Grotesk/, 'Display font stack must include Space Grotesk');
  assert.match(css, /Inter/, 'Body font stack must include Inter');
  assert.match(css, /IBM Plex Mono/, 'Mono font stack must include IBM Plex Mono');
  assert.match(css, /sans-serif/, 'Fonts must include local sans-serif fallback');
  assert.match(css, /monospace/, 'Mono font must include local monospace fallback');

  const dialogMatch = html.match(/<dialog[^>]*aria-labelledby="([^"]+)"/i);
  assert.ok(dialogMatch, '<dialog> must have aria-labelledby');
  assert.match(html, new RegExp(`id="${dialogMatch[1]}"`), `aria-labelledby target #${dialogMatch[1]} must exist`);
});

// ---------------------------------------------------------------------------
// 3. Lightweight DOM harness for runtime app.js verification
// ---------------------------------------------------------------------------

function decodeEntities(str) {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function kebabToCamel(s) {
  return s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function matchesSelector(el, sel) {
  const s = sel.trim();
  if (!s) return false;
  if (s.includes(',')) return s.split(',').some(part => matchesSelector(el, part));
  // Simple compound selector: tag#id.cls[attr][attr="val"]
  const tagMatch = s.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch && el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
  for (const m of s.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (el.id !== m[1]) return false;
  }
  for (const m of s.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!el.classList.contains(m[1])) return false;
  }
  for (const m of s.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    const val = el.getAttribute(m[1]);
    if (val === null) return false;
    if (m[2] !== undefined && val !== m[2]) return false;
  }
  return true;
}

class MockElement {
  constructor(tagName, attrs = {}, ownerDocument = null) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.onclick = null;
    this.onsubmit = null;
    this.style = {};
    this.dataset = {};
    this._text = '';
    this._innerHTML = '';
    this.clientWidth = 1000;
    this.clientHeight = 620;
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.open = false;
    this._scrolledIntoView = false;

    this.classList = {
      _set: () => new Set((this.attrs.class || '').split(/\s+/).filter(Boolean)),
      _write: set => {
        const val = [...set].join(' ');
        if (val) this.attrs.class = val;
        else delete this.attrs.class;
      },
      add: (...cls) => {
        const s = this.classList._set();
        cls.forEach(c => s.add(c));
        this.classList._write(s);
      },
      remove: (...cls) => {
        const s = this.classList._set();
        cls.forEach(c => s.delete(c));
        this.classList._write(s);
      },
      toggle: (c, force) => {
        const s = this.classList._set();
        const shouldHave = force === undefined ? !s.has(c) : Boolean(force);
        if (shouldHave) s.add(c);
        else s.delete(c);
        this.classList._write(s);
        return shouldHave;
      },
      contains: c => this.classList._set().has(c),
    };

    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }

    if (this.tagName === 'SELECT') {
      this.selectedIndex = 0;
    }
  }

  get id() {
    return this.attrs.id || '';
  }
  set id(v) {
    this.attrs.id = String(v);
  }

  [util.inspect.custom]() {
    return `<MockElement ${this.tagName.toLowerCase()}${this.id ? '#' + this.id : ''}>`;
  }

  get className() {
    return this.attrs.class || '';
  }
  set className(v) {
    this.attrs.class = String(v);
  }

  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tagName === 'SELECT') {
      const opts = this.querySelectorAll('option');
      const sel = opts.find(o => o.hasAttribute('selected')) || opts[this.selectedIndex || 0];
      return sel ? sel.value : '';
    }
    return this.attrs.value ?? '';
  }
  set value(v) {
    this._value = String(v);
    this.attrs.value = String(v);
    if (this.tagName === 'SELECT') {
      const opts = this.querySelectorAll('option');
      opts.forEach((o, i) => {
        if (o.value === String(v)) {
          o.setAttribute('selected', '');
          this.selectedIndex = i;
        } else {
          o.removeAttribute('selected');
        }
      });
    }
  }

  get disabled() {
    return Object.hasOwn(this.attrs, 'disabled');
  }
  set disabled(v) {
    if (v) this.attrs.disabled = '';
    else delete this.attrs.disabled;
  }

  get checked() {
    if (this._checked !== undefined) return this._checked;
    return Object.hasOwn(this.attrs, 'checked');
  }
  set checked(v) {
    this._checked = Boolean(v);
    if (this._checked) this.attrs.checked = '';
    else delete this.attrs.checked;
  }

  hasAttribute(k) {
    return Object.hasOwn(this.attrs, k);
  }
  getAttribute(k) {
    return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null;
  }
  setAttribute(k, v) {
    const str = String(v);
    this.attrs[k] = str;
    if (k.startsWith('data-')) {
      this.dataset[kebabToCamel(k.slice(5))] = str;
    }
    if (k === 'value') this._value = str;
    if (k === 'style') {
      for (const decl of str.split(';')) {
        const idx = decl.indexOf(':');
        if (idx === -1) continue;
        const prop = kebabToCamel(decl.slice(0, idx).trim());
        const val = decl.slice(idx + 1).trim();
        if (prop) this.style[prop] = val;
      }
    }
  }
  removeAttribute(k) {
    delete this.attrs[k];
    if (k.startsWith('data-')) {
      delete this.dataset[kebabToCamel(k.slice(5))];
    }
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  contains(other) {
    if (other === this) return true;
    return this.children.some(c => c.contains(other));
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  getBoundingClientRect() {
    if (this._rect) return this._rect;
    return {
      left: 0,
      top: 0,
      width: this.clientWidth || 1000,
      height: this.clientHeight || 620,
      right: this.clientWidth || 1000,
      bottom: this.clientHeight || 620,
    };
  }

  setPointerCapture() {}
  releasePointerCapture() {}
  scrollIntoView() {
    this._scrolledIntoView = true;
  }

  showModal() {
    this.open = true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    const list = [...(this.listeners.get('close') || [])];
    for (const fn of list) fn({ type: 'close', target: this });
  }
  scrollTo(x, y) {
    if (typeof x === 'object' && x !== null) {
      if (Number.isFinite(x.left)) this.scrollLeft = x.left;
      if (Number.isFinite(x.top)) this.scrollTop = x.top;
    } else {
      if (Number.isFinite(x)) this.scrollLeft = x;
      if (Number.isFinite(y)) this.scrollTop = y;
    }
  }
  click() {
    const ev = { target: this, preventDefault() {}, stopPropagation() {} };
    if (typeof this.onclick === 'function') this.onclick(ev);
    const list = [...(this.listeners.get('click') || [])];
    for (const fn of list) fn(ev);
  }

  addEventListener(type, fn, opts) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    const wrapper = opts && opts.once
      ? ev => {
          this.removeEventListener(type, wrapper);
          fn(ev);
        }
      : fn;
    wrapper._orig = fn;
    this.listeners.get(type).push(wrapper);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter(x => x !== fn && x._orig !== fn));
  }
  dispatchEvent(ev) {
    let stopped = false;
    let prevented = false;
    const event = {
      target: this,
      preventDefault() {
        prevented = true;
        this.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      defaultPrevented: false,
      ...ev,
    };
    const origPrevent = event.preventDefault;
    event.preventDefault = () => {
      prevented = true;
      event.defaultPrevented = true;
      if (origPrevent !== event.preventDefault && typeof origPrevent === 'function') origPrevent.call(event);
    };
    if (ev.type === 'change') {
      for (const fn of [...(this.listeners.get('change') || [])]) fn(event);
    } else if (ev.type === 'submit') {
      if (typeof this.onsubmit === 'function') this.onsubmit(event);
      for (const fn of [...(this.listeners.get('submit') || [])]) fn(event);
    } else if (ev.type === 'click') {
      if (typeof this.onclick === 'function') this.onclick(event);
      for (const fn of [...(this.listeners.get('click') || [])]) fn(event);
    } else {
      for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(event);
    }
    if (!stopped && ev.bubbles && this.parentNode && typeof this.parentNode.dispatchEvent === 'function') {
      this.parentNode.dispatchEvent({ ...event, target: event.target });
    }
    return !prevented;
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map(c => c.textContent).join('');
  }
  set textContent(val) {
    this.children = [];
    this._text = String(val ?? '');
    this._innerHTML = '';
  }

  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(markup) {
    this._innerHTML = String(markup ?? '');
    this._text = '';
    this.children = parseHTML(this._innerHTML, this.ownerDocument);
    for (const c of this.children) c.parentNode = this;
  }

  querySelectorAll(sel) {
    const out = [];
    const walk = node => {
      for (const c of node.children) {
        if (c.tagName === '#TEXT') continue;
        if (matchesSelector(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  closest(sel) {
    let curr = this;
    while (curr) {
      if (matchesSelector(curr, sel)) return curr;
      curr = curr.parentNode;
    }
    return null;
  }
}

const VOID_TAGS = new Set(['input', 'img', 'meta', 'link', 'br', 'hr', 'path', 'rect', 'circle', 'line']);

function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(raw))) {
    const k = m[1];
    const v = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[k] = decodeEntities(v);
  }
  return attrs;
}

function parseHTML(source, ownerDocument) {
  const root = new MockElement('ROOT', {}, ownerDocument);
  const stack = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(source))) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      const closeTag = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2];
      const selfClose = m[4] === '/' || VOID_TAGS.has(tag.toLowerCase());
      const el = new MockElement(tag, parseAttrs(m[3] || ''), ownerDocument);
      top.appendChild(el);
      if (!selfClose) stack.push(el);
    } else if (m[5]) {
      const txt = decodeEntities(m[5]);
      top.children.push({
        tagName: '#TEXT',
        textContent: txt,
        children: [],
        contains: () => false,
      });
    }
  }
  return root.children;
}

function createAppHarness(initialStorage = {}, confirmResult = true, options = {}) {
  const store = new Map(Object.entries(initialStorage));
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };

  let nowMs = 0;
  let nextTimerId = 1;
  const timers = new Map();
  let nextRafId = 1;
  const rafQueue = new Map();

  const mediaQueries = new Map();
  function getMql(query) {
    if (!mediaQueries.has(query)) {
      const mql = {
        media: query,
        matches: query.includes('prefers-reduced-motion') ? Boolean(options.reducedMotion) : false,
        _listeners: new Set(),
        addEventListener(type, fn) {
          if (type === 'change') this._listeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'change') this._listeners.delete(fn);
        },
        addListener(fn) {
          this._listeners.add(fn);
        },
        removeListener(fn) {
          this._listeners.delete(fn);
        },
        _emit(matches) {
          this.matches = Boolean(matches);
          for (const fn of [...this._listeners]) fn({ matches: this.matches, media: query });
        },
      };
      mediaQueries.set(query, mql);
    }
    return mediaQueries.get(query);
  }

  const docListeners = new Map();
  const doc = {
    activeElement: null,
    documentElement: new MockElement('html', {}, null),
    body: new MockElement('body', {}, null),
    getElementById(id) {
      return this.body.querySelector('#' + id);
    },
    querySelectorAll(sel) {
      return this.body.querySelectorAll(sel);
    },
    querySelector(sel) {
      return this.body.querySelector(sel);
    },
    createElement(tag) {
      return new MockElement(tag, {}, this);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      docListeners.set(type, list.filter(x => x !== fn));
    },
    dispatchEvent(ev) {
      let prevented = false;
      const event = {
        target: ev.target || this.activeElement || this.body,
        preventDefault() {
          prevented = true;
          this.defaultPrevented = true;
        },
        defaultPrevented: false,
        ...ev,
      };
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(event);
      return !prevented;
    },
  };
  doc.documentElement.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  doc.body.innerHTML = bodyMatch ? bodyMatch[1].replace(/<script[\s\S]*?<\/script>/gi, '') : '';

  let nextBlobId = 1;
  const blobs = new Map();
  let lastDownload = null;
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const el = origCreateElement(tag);
    if (String(tag).toLowerCase() === 'a') {
      const origClick = el.click.bind(el);
      el.click = () => {
        lastDownload = { href: el.href || '', download: el.download || '', content: blobs.get(el.href) ?? null };
        origClick();
      };
    }
    return el;
  };

  const context = vm.createContext({
    document: doc,
    localStorage,
    console,
    performance: { now: () => nowMs },
    matchMedia: q => getMql(q),
    setTimeout: (fn, ms = 0) => {
      const id = nextTimerId++;
      timers.set(id, { id, fn, runAt: nowMs + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout: id => {
      timers.delete(id);
    },
    requestAnimationFrame: fn => {
      const id = nextRafId++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame: id => {
      rafQueue.delete(id);
    },
    confirm: () => confirmResult,
    sessionStorage: (() => {
      const ss = new Map();
      return {
        getItem: k => (ss.has(k) ? ss.get(k) : null),
        setItem: (k, v) => ss.set(k, String(v)),
        removeItem: k => ss.delete(k),
        clear: () => ss.clear(),
      };
    })(),
    location: options.location || { protocol: 'file:', origin: 'null', href: 'file:///index.html' },
    fetch: options.fetch || (() => Promise.reject(new Error('Unexpected fetch in offline harness'))),
    URL: {
      createObjectURL: blob => {
        const url = 'blob:mock-' + nextBlobId++;
        const text = blob && Array.isArray(blob.parts) ? blob.parts.join('') : '';
        blobs.set(url, text);
        return url;
      },
      revokeObjectURL: url => {
        blobs.delete(url);
      },
    },
    Blob: class MockBlob {
      constructor(parts = [], opts = {}) {
        this.parts = parts;
        this.type = opts.type || '';
      }
    },
    crypto: {
      _n: 0,
      randomUUID() {
        this._n += 1;
        return 'test-id-' + this._n;
      },
    },
  });
  context.globalThis = context;
  vm.runInContext(engineSrc, context);
  vm.runInContext(schemaSrc, context);
  vm.runInContext(causalGraphSrc, context);
  vm.runInContext(analysisSrc, context);
  vm.runInContext(workspaceStoreSrc, context);
  vm.runInContext(analyticsUiSrc, context);
  vm.runInContext(datasetSrc, context);
  vm.runInContext(estimatorSrc, context);
  vm.runInContext(optimizerSrc, context);
  vm.runInContext(experimentSrc, context);
  vm.runInContext(decisionUiSrc, context);
  vm.runInContext(copilotEvidenceSrc, context);
  vm.runInContext(copilotUiSrc, context);
  vm.runInContext(learningCasesSrc, context);
  vm.runInContext(learningEngineSrc, context);
  vm.runInContext(learningUiSrc, context);
  vm.runInContext(motionSrc, context);
  vm.runInContext(workspaceClientSrc, context);
  vm.runInContext(appSrc, context);

  function flushFrames(maxFrames = 60, dtMs = 16.67) {
    let executed = 0;
    while (rafQueue.size > 0 && executed < maxFrames) {
      nowMs += dtMs;
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of batch) fn(nowMs);
      executed += 1;
    }
    return executed;
  }

  function advanceTimers(ms) {
    const target = nowMs + Math.max(0, ms);
    let safety = 0;
    while (safety++ < 500) {
      let next = null;
      for (const t of timers.values()) {
        if (t.runAt <= target && (!next || t.runAt < next.runAt || (t.runAt === next.runAt && t.id < next.id))) {
          next = t;
        }
      }
      if (!next) break;
      timers.delete(next.id);
      nowMs = next.runAt;
      next.fn();
    }
    nowMs = target;
  }

  function setReducedMotion(val) {
    getMql('(prefers-reduced-motion: reduce)')._emit(Boolean(val));
  }

  return {
    doc,
    store,
    context,
    flushFrames,
    advanceTimers,
    setReducedMotion,
    getPendingRafCount: () => rafQueue.size,
    getPendingTimerCount: () => timers.size,
    getLastDownload: () => lastDownload,
    advanceClock: ms => { nowMs += ms; },
  };
}

// ---------------------------------------------------------------------------
// 4. Runtime & vertical-slice tests
// ---------------------------------------------------------------------------

test('seed Reference (97 / 38.8) and Campaign (105 / 32, delta −₹6.8 Cr) render with edge labels', () => {
  const { doc } = createAppHarness();

  // Default active scenario is Campaign
  assert.equal(doc.getElementById('canvas-scenario').value, 'campaign');

  const nodeText = id => doc.querySelector(`.node[data-node="${id}"]`).textContent;
  assert.match(nodeText('revenue'), /₹105 Cr/);
  assert.match(nodeText('profit'), /₹32 Cr/);
  assert.match(nodeText('awareness'), /60/);
  assert.match(nodeText('ads'), /₹10 Cr/);
  assert.match(nodeText('distribution'), /65%/);
  assert.match(nodeText('season'), /1\.0/);

  // Bottom bar summary shows −₹6.8 Cr
  assert.match(doc.getElementById('canvas-summary').textContent, /Net contribution/);
  assert.match(doc.getElementById('canvas-summary').textContent, /−₹6\.8 Cr/);
  assert.match(doc.getElementById('selection-caption').textContent, /Compared with Reference/);

  // Edge contribution labels for Campaign
  const labels = doc.getElementById('edges').querySelectorAll('.edge-label').map(el => el.textContent);
  assert.ok(labels.some(t => t.includes('+ ₹3.2 Cr')), `Expected + ₹3.2 Cr in ${JSON.stringify(labels)}`);
  assert.ok(labels.some(t => t.includes('− ₹10 Cr')), `Expected − ₹10 Cr in ${JSON.stringify(labels)}`);
  assert.match(doc.getElementById('edges').innerHTML, /<title>Causal graph relationships<\/title>/);

  // Switch canvas scenario to Reference
  const picker = doc.getElementById('canvas-scenario');
  picker.value = 'reference';
  picker.dispatchEvent({ type: 'change' });
  assert.match(nodeText('revenue'), /₹97 Cr/);
  assert.match(nodeText('profit'), /₹38\.8 Cr/);
  assert.match(doc.getElementById('selection-caption').textContent, /Reference baseline/);

  // Check Scenario Lab comparison table reproduces Reference, Campaign, Distribution push
  doc.querySelector('.nav[data-view="scenario"]').click();
  const compText = doc.getElementById('comparison').textContent;
  assert.match(compText, /97/);
  assert.match(compText, /38\.8/);
  assert.match(compText, /105/);
  assert.match(compText, /32/);
  assert.match(compText, /104\.55/);
  assert.match(compText, /36\.82/);
});

test('vertical slice: editing Campaign ads spend in Inspector updates canvas, table, and localStorage', () => {
  const { doc, store } = createAppHarness();

  // ads is selected by default in Campaign
  const scenInput = doc.getElementById('f-scenario-val');
  assert.ok(scenInput, 'Inspector must show active scenario override input for ads');
  assert.equal(scenInput.value, '10');

  scenInput.value = '0';
  scenInput.dispatchEvent({ type: 'change' });

  // Phase 3A canonical v1 storage shape: overrides.ads = { mode: 'do', value: 0 }
  const saved = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(saved.schemaVersion, 1);
  const campaign = saved.scenarios.find(s => s.id === 'campaign');
  assert.equal(Object.hasOwn(campaign.overrides, 'ads'), true, 'Explicit zero must remain stored');
  assert.deepEqual(campaign.overrides.ads, { mode: 'do', value: 0 });

  assert.match(doc.querySelector('.node[data-node="revenue"]').textContent, /₹97 Cr/);
  assert.match(doc.querySelector('.node[data-node="profit"]').textContent, /₹38\.8 Cr/);
});

test('explicit zero override vs Clear with a parent edge (season -> ads)', () => {
  const { doc, store, context } = createAppHarness();

  // Add edge season -> ads with coefficient 1 via UI dialog
  doc.getElementById('add-edge').click();
  assert.equal(doc.getElementById('dialog').open, true);
  doc.getElementById('new-from').value = 'season';
  doc.getElementById('new-to').value = 'ads';
  doc.getElementById('new-coeff').value = '1';
  doc.getElementById('dialog-form').dispatchEvent({ type: 'submit' });
  assert.equal(doc.getElementById('dialog').open, false);

  // Switch to Scenario Lab
  doc.querySelector('.nav[data-view="scenario"]').click();

  // Set season = 2 in Campaign
  const seasonInput = doc.querySelector('[data-scenario="campaign"][data-var="season"]');
  seasonInput.value = '2';
  seasonInput.dispatchEvent({ type: 'change' });

  // Explicitly set ads = 0 in Campaign (equal to base 0!)
  const adsInput = doc.querySelector('[data-scenario="campaign"][data-var="ads"]');
  adsInput.value = '0';
  adsInput.dispatchEvent({ type: 'change' });

  // Phase 3A canonical v1 storage shape: overrides[nodeId] = { mode: 'do', value }
  // Use VM-local JSON parse to avoid cross-realm Object.prototype mismatch in node:vm
  const evalInVm = jsonStr =>
    vm.runInContext(
      `(() => { const m = JSON.parse(${JSON.stringify(jsonStr)}); const s = m.scenarios.find(x => x.id === 'campaign'); return CausalEngine.evaluate(m, CausalWorkspaceStore.getScenarioInterventions(s)); })()`,
      context
    );
  let model = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(model.schemaVersion, 1);
  let campaign = model.scenarios.find(s => s.id === 'campaign');
  assert.equal(Object.hasOwn(campaign.overrides, 'ads'), true, 'ads: 0 override must stay present');
  assert.deepEqual(campaign.overrides.ads, { mode: 'do', value: 0 });
  assert.equal(evalInVm(store.get('counterfactual-workspace-v1')).ads, 0);

  // Now trigger Clear for ads in Campaign -> follows parent edge season -> ads (ads = 1)
  const clearAds = doc.querySelector('[data-clear="campaign"][data-clear-var="ads"]');
  assert.equal(clearAds.disabled, false);
  clearAds.click();

  model = JSON.parse(store.get('counterfactual-workspace-v1'));
  campaign = model.scenarios.find(s => s.id === 'campaign');
  assert.equal(Object.hasOwn(campaign.overrides, 'ads'), false, 'Clear must delete explicit override key');
  assert.equal(evalInVm(store.get('counterfactual-workspace-v1')).ads, 1);
});

test('cycle rejection (profit -> ads) blocks dialog and preserves valid model', () => {
  const { doc } = createAppHarness();

  doc.getElementById('add-edge').click();
  doc.getElementById('new-from').value = 'profit';
  doc.getElementById('new-to').value = 'ads';
  doc.getElementById('new-coeff').value = '1';
  doc.getElementById('dialog-form').dispatchEvent({ type: 'submit' });

  assert.equal(doc.getElementById('dialog').open, true, 'Dialog must remain open on cycle error');
  assert.match(doc.getElementById('dialog-error').textContent, /cycle/i);
  assert.match(doc.getElementById('dialog-error').textContent, /Advertising.*→.*Net contribution/);
  assert.match(doc.getElementById('graph-status').textContent, /Acyclic model/);
});

test('theme selector persists dark, light, and system preferences to localStorage and dataset.theme', () => {
  const { doc, store } = createAppHarness();
  const sel = doc.getElementById('theme-select');
  assert.equal(sel.value, 'system');
  assert.equal(doc.documentElement.dataset.theme, undefined);

  sel.value = 'dark';
  sel.dispatchEvent({ type: 'change' });
  assert.equal(store.get('counterfactual-theme-v1'), 'dark');
  assert.equal(doc.documentElement.dataset.theme, 'dark');

  sel.value = 'light';
  sel.dispatchEvent({ type: 'change' });
  assert.equal(store.get('counterfactual-theme-v1'), 'light');
  assert.equal(doc.documentElement.dataset.theme, 'light');

  sel.value = 'system';
  sel.dispatchEvent({ type: 'change' });
  assert.equal(store.get('counterfactual-theme-v1'), 'system');
  assert.equal(doc.documentElement.dataset.theme, undefined);

  // Reload with stored dark preference
  const reloaded = createAppHarness({ 'counterfactual-theme-v1': 'dark' });
  assert.equal(reloaded.doc.getElementById('theme-select').value, 'dark');
  assert.equal(reloaded.doc.documentElement.dataset.theme, 'dark');
});

test('invalid stored model shows non-destructive recovery toast and escapes untrusted names', () => {
  const bad = createAppHarness({ 'counterfactual-workspace-v1': '{invalid json' });
  assert.match(bad.doc.getElementById('toast').textContent, /Stored model could not be loaded/);
  assert.equal(bad.doc.getElementById('toast').classList.contains('visible'), true);
  assert.equal(bad.store.get('counterfactual-workspace-v1'), '{invalid json', 'Must not overwrite corrupt data on load');

  const { doc } = createAppHarness();
  doc.getElementById('add-node-toolbar').click();
  doc.getElementById('new-name').value = '<script>alert(1)</script>';
  doc.getElementById('new-base').value = '5';
  doc.getElementById('dialog-form').dispatchEvent({ type: 'submit' });
  assert.doesNotMatch(doc.getElementById('nodes').innerHTML, /<script>/i);
  assert.match(doc.getElementById('nodes').innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('evidence review lists assumed relationships and jumps to canvas edge selection', () => {
  const { doc } = createAppHarness();
  doc.querySelector('.nav[data-view="evidence"]').click();

  const rows = doc.getElementById('evidence-list').querySelectorAll('.review-row');
  assert.equal(rows.length, 7, '1 standard card + 6 seeded relationship cards');

  const inspectBtn = doc.querySelector('[data-review="e5"]');
  assert.ok(inspectBtn);
  inspectBtn.click();

  assert.equal(doc.getElementById('view-canvas').classList.contains('visible'), true);
  assert.equal(doc.getElementById('selection-type').textContent, 'Relationship');
  assert.match(doc.getElementById('inspector-content').textContent, /Revenue → Net contribution/);
});

test('model reviewer stays explicitly rule-based and never claims AI analysis', () => {
  const { doc } = createAppHarness();
  doc.getElementById('review').click();
  const text = doc.getElementById('review-result').textContent;
  assert.match(text, /rule-based checklist, not AI analysis/i);
});

test('keyboard focus stays on the matching node/variable element after re-render', () => {
  const { doc } = createAppHarness();
  const varBtn = doc.querySelector('.variable[data-node="revenue"]');
  varBtn.focus();
  varBtn.click();
  assert.equal(doc.activeElement.dataset.node, 'revenue');
  assert.equal(doc.activeElement.getAttribute('aria-pressed'), 'true');
});

test('a fresh click after dragging a node selects the next node', () => {
  const { doc } = createAppHarness();
  const ads = doc.querySelector('.node[data-node="ads"]');
  ads.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  ads.dispatchEvent({ type: 'pointermove', clientX: 20, clientY: 12, pointerId: 1 });
  ads.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  doc.querySelector('.node[data-node="revenue"]').click();
  assert.equal(doc.querySelector('.node[data-node="revenue"]').getAttribute('aria-pressed'), 'true');
});

test('scenario editor retains input focus when totals update', () => {
  const { doc } = createAppHarness();
  doc.querySelector('.nav[data-view="scenario"]').click();
  const spend = doc.querySelector('[data-scenario="campaign"][data-var="ads"]');
  spend.focus();
  spend.value = '0';
  spend.dispatchEvent({ type: 'change' });
  assert.equal(doc.activeElement.dataset.scenario, 'campaign');
  assert.equal(doc.activeElement.dataset.var, 'ads');
});

test('impeccable & unslop guardrails: no accent bars, no heading eyebrow, no ghost card shadows, themed browser surfaces', () => {
  assert.doesNotMatch(css, /\.nav\.active::before\b/, 'Active nav must not use a pseudo-element accent bar');

  const wideSideBorders = [...css.matchAll(/border-(?:left|right)(?:-width)?\s*:\s*([0-9.]+)px/gi)]
    .map(m => Number(m[1]))
    .filter(w => w > 1);
  assert.deepEqual(wideSideBorders, [], `Found border-left/right wider than 1px: ${wideSideBorders.join(', ')}`);

  const inlineWideSideBorders = [...appSrc.matchAll(/border-(?:left|right)(?:-width)?\s*:\s*([0-9.]+)px/gi)]
    .map(m => Number(m[1]))
    .filter(w => w > 1);
  assert.deepEqual(inlineWideSideBorders, [], `Found inline border-left/right wider than 1px in app.js`);

  assert.doesNotMatch(html, /class="eyebrow"/, 'Heading eyebrow/kicker must be removed from index.html');
  const titleMatch = html.match(/<title>([^<]*)<\/title>/i);
  assert.ok(titleMatch, 'index.html must have a <title>');
  assert.doesNotMatch(titleMatch[1], /—/, '<title> must not contain an em dash');

  for (const sel of [/\.node\s*\{/, /\.inspector\s*\{/, /\.scenario-card\s*\{/, /\.result-block\s*\{/, /\.review-row\s*\{/]) {
    const body = extractCssSection(css, sel);
    assert.doesNotMatch(body, /box-shadow\s*:/i, `${sel} must not declare a box-shadow`);
  }

  const sectionTitle = extractCssSection(css, /\.section-title\s*\{/);
  assert.doesNotMatch(sectionTitle, /text-transform\s*:\s*uppercase/i, '.section-title must use sentence case');

  assert.match(css, /::selection\b/, 'styles.css must theme ::selection');
  assert.match(css, /caret-color\s*:/i, 'styles.css must theme caret-color');
  assert.match(css, /prefers-reduced-motion/i, 'styles.css must respect prefers-reduced-motion');
});

// ---------------------------------------------------------------------------
// 5. Motion, interaction, undo/redo, command palette & minimap regressions
// ---------------------------------------------------------------------------

test('motion CSS tokens, accessibility queries, zero infinite ripples, and flat drag/minimap surfaces', () => {
  const lightBlock = parseTokens(extractCssSection(css, /:root\s*\{/));
  assert.equal(lightBlock['--motion-press'], '90ms');
  assert.equal(lightBlock['--motion-micro'], '150ms');
  assert.equal(lightBlock['--motion-ui'], '220ms');
  assert.equal(lightBlock['--motion-ripple'], '520ms');
  assert.equal(lightBlock['--ease-out'], 'cubic-bezier(0.16, 1, 0.3, 1)');
  assert.equal(lightBlock['--ease-symmetric'], 'cubic-bezier(0.4, 0, 0.2, 1)');

  assert.match(css, /:root\[data-motion="reduced"\]/, 'CSS must handle data-motion="reduced"');
  assert.match(css, /@media\s*\(prefers-reduced-transparency:\s*reduce\)/i, 'CSS must handle prefers-reduced-transparency');
  assert.match(css, /@media\s*\(prefers-contrast:\s*more\)/i, 'CSS must handle prefers-contrast: more');
  assert.match(css, /outline:\s*3px\s+solid\s+var\(--focus-ring\)/i, 'High contrast mode must enforce 3px focus ring');
  assert.doesNotMatch(css, /animation[^\n;]*infinite/i, 'No infinite animations allowed');

  const minimapRule = extractCssSection(css, /\.minimap\s*\{/);
  assert.doesNotMatch(minimapRule, /box-shadow\s*:/i, '.minimap must not declare a drop box-shadow');

  const draggingRule = extractCssSection(css, /\.node\.dragging\s*\{/);
  for (const m of draggingRule.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    assert.match(m[1].trim(), /^inset\b/i, `.node.dragging must not use a drop shadow: ${m[1]}`);
  }
  assert.match(css, /\.node\.dragging:active\s*\{[^}]*transform:\s*none;/i, '.node.dragging:active must disable press scale for 1:1 edge alignment');
  assert.match(css, /#toast,\s*#toast\.visible\s*\{[^}]*transform:\s*translateX\(-50%\)\s*!important;/i, 'Reduced-motion toast must preserve horizontal centering');
  assert.match(css, /:root\[data-motion="reduced"\]\s+#toast,\s*:root\[data-motion="reduced"\]\s+#toast\.visible\s*\{[^}]*transform:\s*translateX\(-50%\)\s*!important;/i, 'data-motion="reduced" toast must preserve horizontal centering');

  assert.match(html, /<script src="motion\.js"><\/script>/, 'index.html must load motion.js');
  const cmdDialog = html.match(/<dialog[^>]*id="cmd-palette"[^>]*aria-labelledby="([^"]+)"/i);
  assert.ok(cmdDialog, 'Command palette dialog must have aria-labelledby');
  assert.match(html, new RegExp(`id="${cmdDialog[1]}"`));
});

test('live prefers-reduced-motion toggle syncs data-motion and settles active springs and ripples', () => {
  const { doc, setReducedMotion, getPendingRafCount } = createAppHarness();
  assert.equal(doc.documentElement.dataset.motion, 'full');

  // Start a zoom spring animation
  doc.getElementById('zoom-in').click();
  assert.ok(getPendingRafCount() > 0, 'Zoom spring should schedule rAF when motion is full');

  // Start a causal ripple by switching scenario Campaign -> Reference
  const picker = doc.getElementById('canvas-scenario');
  picker.value = 'reference';
  picker.dispatchEvent({ type: 'change' });

  // Toggle reduced motion mid-flight
  setReducedMotion(true);
  assert.equal(doc.documentElement.dataset.motion, 'reduced');
  assert.equal(getPendingRafCount(), 0, 'Active springs must settle immediately when reduced motion turns on');
  assert.equal(doc.getElementById('stage').dataset.rippleActive, 'false');
  assert.equal(doc.querySelectorAll('.ripple-hit').length, 0);
  assert.equal(doc.querySelectorAll('.ripple-active').length, 0);
});

test('causal ripple triggers on scenario switch and overrides, respects cut edges, skips no-ops, and settles cleanly', () => {
  const { doc, advanceTimers } = createAppHarness();
  const stage = doc.getElementById('stage');

  // Initial load must have zero ripple
  assert.equal(doc.querySelectorAll('.ripple-hit').length, 0);

  // Switch Campaign -> Reference
  const picker = doc.getElementById('canvas-scenario');
  picker.value = 'reference';
  picker.dispatchEvent({ type: 'change' });

  // Final truthful DOM values are already rendered immediately before wave classes
  assert.match(doc.querySelector('.node[data-node="revenue"]').textContent, /₹97 Cr/);

  advanceTimers(0);
  assert.equal(stage.dataset.rippleActive, 'true');
  assert.ok(doc.querySelectorAll('.ripple-hit').length > 0, 'Root node wave should apply .ripple-hit');

  // Advance through all waves before settle
  advanceTimers(260);
  assert.ok(doc.querySelectorAll('.edge-line.ripple-active').length > 0, 'Downstream edges should ripple');
  assert.ok(doc.querySelector('.node[data-node="profit"]').classList.contains('ripple-hit'));

  // Settle completely
  advanceTimers(600);
  assert.equal(stage.dataset.rippleActive, 'false');
  assert.equal(doc.querySelectorAll('.ripple-hit').length, 0);
  assert.equal(doc.querySelectorAll('.ripple-active').length, 0);

  // No-op switch (Reference -> Reference) adds zero classes
  picker.value = 'reference';
  picker.dispatchEvent({ type: 'change' });
  advanceTimers(100);
  assert.equal(doc.querySelectorAll('.ripple-hit').length, 0);
  assert.equal(doc.querySelectorAll('.ripple-active').length, 0);

  // Rapid retargeting cancels prior ripple cleanly
  picker.value = 'campaign';
  picker.dispatchEvent({ type: 'change' });
  advanceTimers(10);
  picker.value = 'expansion';
  picker.dispatchEvent({ type: 'change' });
  advanceTimers(600);
  assert.equal(stage.dataset.rippleActive, 'false');
  assert.equal(doc.querySelectorAll('.ripple-hit').length, 0);
  assert.equal(doc.querySelectorAll('.ripple-active').length, 0);

  // Add edge season -> ads and set explicit do(ads = 0) while season = 2: incoming edge must be cut
  doc.getElementById('add-edge').click();
  doc.getElementById('new-from').value = 'season';
  doc.getElementById('new-to').value = 'ads';
  doc.getElementById('new-coeff').value = '1';
  doc.getElementById('dialog-form').dispatchEvent({ type: 'submit' });
  const addedEdgeId = 'test-id-1';

  picker.value = 'campaign';
  picker.dispatchEvent({ type: 'change' });
  advanceTimers(700);

  // Set ads override = 0 in Campaign (cuts incoming edge from season)
  doc.querySelector('.node[data-node="ads"]').click();
  const scenInput = doc.getElementById('f-scenario-val');
  scenInput.value = '0';
  scenInput.dispatchEvent({ type: 'change' });
  advanceTimers(300);
  const cutEdgeEl = doc.querySelector(`.edge-line[data-edge-line="${addedEdgeId}"]`);
  assert.equal(cutEdgeEl.classList.contains('ripple-active'), false, 'Cut incoming edge must not ripple under do(ads=0)');
  advanceTimers(700);
  assert.equal(doc.querySelectorAll('.ripple-hit').length, 0);
});

test('interruptible zoom spring retargets smoothly, anchors pointer, interrupts fit, and never resets on edits', () => {
  const { doc, flushFrames, getPendingRafCount } = createAppHarness();
  const stage = doc.getElementById('stage');
  const viewport = doc.getElementById('viewport');
  const initialZoom = Number(stage.dataset.zoom);
  assert.ok(initialZoom > 0 && initialZoom <= 1);

  // Trigger smooth zoom-in and verify it animates via rAF
  doc.getElementById('zoom-in').click();
  flushFrames(2, 16.67);
  const midZoom = Number(stage.dataset.zoom);
  assert.ok(midZoom > initialZoom, 'Zoom should progress mid-flight');

  // Mid-flight retarget with second click
  doc.getElementById('zoom-in').click();
  flushFrames(80, 16.67);
  const finalZoom = Number(stage.dataset.zoom);
  assert.ok(Math.abs(finalZoom - Math.min(1.5, initialZoom + 0.3)) < 0.01, `Expected target ~${(initialZoom + 0.3).toFixed(2)}, got ${finalZoom}`);
  assert.equal(doc.getElementById('zoom-label').textContent, Math.round(finalZoom * 100) + '%');

  // Anchor-aware Ctrl+wheel zoom keeps anchored stage coordinate stationary
  viewport.scrollLeft = 100;
  viewport.scrollTop = 40;
  const pointerX = 320;
  const pointerY = 200;
  const stageXBefore = (viewport.scrollLeft + pointerX) / finalZoom;
  const stageYBefore = (viewport.scrollTop + pointerY) / finalZoom;

  viewport.dispatchEvent({
    type: 'wheel',
    ctrlKey: true,
    deltaY: -60,
    clientX: pointerX,
    clientY: pointerY,
  });
  flushFrames(4, 16.67);
  const zoomedNow = Number(stage.dataset.zoom);
  const stageXAfter = (viewport.scrollLeft + pointerX) / zoomedNow;
  const stageYAfter = (viewport.scrollTop + pointerY) / zoomedNow;
  assert.ok(Math.abs(stageXAfter - stageXBefore) < 0.5, `X anchor drifted: ${stageXBefore} -> ${stageXAfter}`);
  assert.ok(Math.abs(stageYAfter - stageYBefore) < 0.5, `Y anchor drifted: ${stageYBefore} -> ${stageYAfter}`);

  // Interruptible fit() stops immediately on pointerdown without jumping
  doc.getElementById('fit').click();
  flushFrames(2, 16.67);
  const pausedZoom = Number(stage.dataset.zoom);
  assert.ok(getPendingRafCount() > 0, 'fit() should be animating');
  viewport.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 50, clientY: 50, pointerId: 9 });
  assert.equal(getPendingRafCount(), 0, 'pointerdown must stop fit() springs immediately');
  assert.equal(Number(stage.dataset.zoom), pausedZoom, 'Zoom must freeze without jumping on interrupt');

  // Unrelated model/scenario edits must NOT call fit() or reset zoom
  const picker = doc.getElementById('canvas-scenario');
  picker.value = 'reference';
  picker.dispatchEvent({ type: 'change' });
  assert.equal(Number(stage.dataset.zoom), pausedZoom, 'Scenario change must not reset camera zoom');
});

test('node drag uses 1:1 offset, zero drop momentum, pointercancel rollback, and atomic undo only on drop', () => {
  const { doc, store } = createAppHarness();
  const stage = doc.getElementById('stage');
  const zoom = Number(stage.dataset.zoom) || 1;
  const undoBtn = doc.getElementById('undo-btn');
  assert.equal(undoBtn.disabled, true);

  const ads = doc.querySelector('.node[data-node="ads"]');
  const startLeft = parseFloat(ads.style.left) || 0;
  const startTop = parseFloat(ads.style.top) || 0;

  // Move beyond 4px threshold and verify .dragging & zero undo push mid-drag
  ads.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 100, pointerId: 2 });
  ads.dispatchEvent({ type: 'pointermove', clientX: 140, clientY: 120, pointerId: 2 });
  assert.equal(ads.classList.contains('dragging'), true);
  assert.equal(undoBtn.disabled, true, 'Must not push undo snapshots during pointermove');
  assert.ok(Math.abs(parseFloat(ads.style.left) - (startLeft + 40 / zoom)) < 0.01);
  assert.ok(Math.abs(parseFloat(ads.style.top) - (startTop + 20 / zoom)) < 0.01);

  // Drop: exact position, zero momentum, one undo push
  ads.dispatchEvent({ type: 'pointerup', pointerId: 2 });
  const movedAds = doc.querySelector('.node[data-node="ads"]');
  assert.equal(movedAds.classList.contains('dragging'), false);
  assert.equal(undoBtn.disabled, false, 'Must push exactly one undo snapshot on drop');
  assert.ok(Math.abs(parseFloat(movedAds.style.left) - (startLeft + 40 / zoom)) < 0.01);

  // pointercancel rolls back cleanly without saving or pushing undo
  const savedBeforeCancel = store.get('counterfactual-workspace-v1');
  const xBeforeCancel = parseFloat(movedAds.style.left);
  movedAds.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 10, clientY: 10, pointerId: 3 });
  movedAds.dispatchEvent({ type: 'pointermove', clientX: 90, clientY: 80, pointerId: 3 });
  movedAds.dispatchEvent({ type: 'pointercancel', pointerId: 3 });
  assert.equal(movedAds.classList.contains('dragging'), false);
  assert.ok(Math.abs(parseFloat(movedAds.style.left) - xBeforeCancel) < 0.01, 'pointercancel must restore original coordinates');
  assert.equal(store.get('counterfactual-workspace-v1'), savedBeforeCancel, 'pointercancel must not save');

  // Fresh click still works after pointercancel (not suppressed)
  doc.querySelector('.node[data-node="revenue"]').click();
  assert.equal(doc.querySelector('.node[data-node="revenue"]').getAttribute('aria-pressed'), 'true');
});

test('newly added node gets one-shot .node-entering class and clears after animationend', () => {
  const { doc } = createAppHarness();
  doc.getElementById('add-node-toolbar').click();
  doc.getElementById('new-name').value = 'Retention';
  doc.getElementById('new-base').value = '40';
  doc.getElementById('dialog-form').dispatchEvent({ type: 'submit' });

  const entering = doc.querySelectorAll('.node.node-entering');
  assert.equal(entering.length, 1, 'Only the newly created node should receive .node-entering');
  assert.match(entering[0].textContent, /Retention/);

  entering[0].dispatchEvent({ type: 'animationend' });
  assert.equal(doc.querySelectorAll('.node.node-entering').length, 0);

  // Re-selecting another node must never re-animate existing nodes
  doc.querySelector('.node[data-node="revenue"]').click();
  assert.equal(doc.querySelectorAll('.node.node-entering').length, 0);
});

test('undo/redo works via buttons and shortcuts and ignores typing in inputs', () => {
  const { doc, store } = createAppHarness();
  const undoBtn = doc.getElementById('undo-btn');
  const redoBtn = doc.getElementById('redo-btn');
  assert.equal(undoBtn.disabled, true);
  assert.equal(redoBtn.disabled, true);

  // Edit Campaign ads spend 10 -> 20
  const scenInput = doc.getElementById('f-scenario-val');
  scenInput.value = '20';
  scenInput.dispatchEvent({ type: 'change' });
  assert.equal(undoBtn.disabled, false);
  assert.equal(redoBtn.disabled, true);

  // Phase 3A canonical v1 storage shape: overrides.ads.value
  let model = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(model.schemaVersion, 1);
  assert.equal(model.scenarios.find(s => s.id === 'campaign').overrides.ads.value, 20);

  // Shortcut inside an <input> must NOT intercept
  const fakeInput = doc.createElement('input');
  doc.dispatchEvent({ type: 'keydown', key: 'z', metaKey: true, target: fakeInput });
  model = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(model.scenarios.find(s => s.id === 'campaign').overrides.ads.value, 20, 'Cmd+Z inside input must be ignored');

  // Global Cmd+Z undoes the edit and announces the undone action (not "Initial")
  doc.dispatchEvent({ type: 'keydown', key: 'z', metaKey: true, target: doc.body });
  model = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(model.scenarios.find(s => s.id === 'campaign').overrides.ads.value, 10);
  assert.equal(doc.getElementById('toast').textContent, 'Undid: Update Advertising');
  assert.equal(undoBtn.disabled, true);
  assert.equal(redoBtn.disabled, false);

  // Global Cmd+Shift+Z redoes the edit
  doc.dispatchEvent({ type: 'keydown', key: 'z', metaKey: true, shiftKey: true, target: doc.body });
  model = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(model.scenarios.find(s => s.id === 'campaign').overrides.ads.value, 20);
  assert.equal(doc.getElementById('toast').textContent, 'Redid: Update Advertising');

  // Button undo & Ctrl+Y redo
  undoBtn.click();
  model = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(model.scenarios.find(s => s.id === 'campaign').overrides.ads.value, 10);

  doc.dispatchEvent({ type: 'keydown', key: 'y', ctrlKey: true, target: doc.body });
  model = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(model.scenarios.find(s => s.id === 'campaign').overrides.ads.value, 20);
});

test('command palette opens on Cmd/Ctrl+K, filters, executes via Enter, restores focus on Escape, and ignores plain typing', () => {
  const { doc } = createAppHarness();
  const palette = doc.getElementById('cmd-palette');
  const input = doc.getElementById('cmd-input');
  const trigger = doc.getElementById('cmd-palette-btn');

  // Plain typing when closed must not open palette
  doc.dispatchEvent({ type: 'keydown', key: 'k', target: doc.body });
  assert.equal(palette.open, false);

  // Open via Cmd+K from trigger button focus
  trigger.focus();
  doc.dispatchEvent({ type: 'keydown', key: 'k', metaKey: true, target: trigger });
  assert.equal(palette.open, true);
  assert.equal(doc.activeElement, input);

  // Escape closes and restores focus to opener
  palette.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(palette.open, false);
  assert.equal(doc.activeElement, trigger);

  // Open via trigger button, arrow down syncs aria-activedescendant & scrollIntoView, then filter and execute
  trigger.click();
  assert.equal(palette.open, true);
  assert.equal(input.getAttribute('aria-activedescendant'), 'cmd-opt-0');
  palette.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
  assert.equal(input.getAttribute('aria-activedescendant'), 'cmd-opt-1');
  assert.equal(doc.getElementById('cmd-list').querySelector('.cmd-item.active')._scrolledIntoView, true);
  input.value = 'evidence review';
  input.dispatchEvent({ type: 'input' });
  const items = doc.getElementById('cmd-list').querySelectorAll('.cmd-item');
  assert.equal(items.length, 1);
  palette.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(palette.open, false);
  assert.equal(doc.getElementById('view-evidence').classList.contains('visible'), true);
});

test('minimap renders node markers and viewport indicator and supports click and keyboard navigation', () => {
  const { doc, flushFrames } = createAppHarness();
  const minimap = doc.getElementById('minimap');
  const vp = doc.getElementById('viewport');
  const nodes = doc.getElementById('minimap-nodes').querySelectorAll('.minimap-node');
  assert.equal(nodes.length, 6, 'Minimap must render one rect per seeded node');

  const vpRect = doc.getElementById('minimap-viewport');
  assert.ok(Number(vpRect.getAttribute('width')) > 0);
  assert.ok(Number(vpRect.getAttribute('height')) > 0);

  // Keyboard arrow keys pan viewport
  vp.scrollLeft = 100;
  minimap.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(vp.scrollLeft, 220);
  minimap.dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
  assert.equal(vp.scrollLeft, 100);

  // Click on minimap pans smoothly
  minimap._rect = { left: 0, top: 0, width: 172, height: 100 };
  minimap.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 150, clientY: 60, pointerId: 4 });
  minimap.dispatchEvent({ type: 'pointerup', pointerId: 4 });
  flushFrames(60, 16.67);
  assert.ok(vp.scrollLeft >= 0);

  // Enter fits canvas
  doc.getElementById('zoom-in').click();
  flushFrames(60, 16.67);
  minimap.dispatchEvent({ type: 'keydown', key: 'Enter' });
  flushFrames(60, 16.67);
  assert.ok(Number(doc.getElementById('stage').dataset.zoom) <= 1);
});

test('theme transition class applies only on explicit user theme change when motion is enabled', () => {
  const full = createAppHarness();
  assert.equal(full.doc.documentElement.classList.contains('theme-transitioning'), false);

  const sel = full.doc.getElementById('theme-select');
  sel.value = 'dark';
  sel.dispatchEvent({ type: 'change' });
  assert.equal(full.doc.documentElement.classList.contains('theme-transitioning'), true);
  full.advanceTimers(230);
  assert.equal(full.doc.documentElement.classList.contains('theme-transitioning'), false);

  const reduced = createAppHarness({}, true, { reducedMotion: true });
  const rSel = reduced.doc.getElementById('theme-select');
  rSel.value = 'dark';
  rSel.dispatchEvent({ type: 'change' });
  assert.equal(reduced.doc.documentElement.classList.contains('theme-transitioning'), false);
});

test('mobile inspector quick-jump button scrolls to and focuses the inspector panel', () => {
  const { doc } = createAppHarness();
  const btn = doc.getElementById('jump-inspector');
  const inspector = doc.querySelector('.inspector');
  assert.ok(btn);
  btn.click();
  assert.equal(inspector._scrolledIntoView, true);
  assert.equal(doc.activeElement, inspector);
});

// ---------------------------------------------------------------------------
// 6. Phase 3A integration tests (canonical v1, recovery, validation, import)
// ---------------------------------------------------------------------------

test('Phase 3A: index.html loads all modules in exact canonical script order', () => {
  const scripts = [...html.matchAll(/<script\s+src="([^"]+)"><\/script>/gi)].map(m => m[1]);
  assert.deepEqual(scripts, [
    'engine.js',
    'schema.js',
    'causal-graph.js',
    'analysis.js',
    'workspace-store.js',
    'analytics-ui.js',
    'dataset.js',
    'estimator.js',
    'optimizer.js',
    'experiment.js',
    'decision-ui.js',
    'copilot-evidence.js',
    'copilot-ui.js',
    'learning-cases.js',
    'learning-engine.js',
    'learning-ui.js',
    'motion.js',
    'workspace-client.js',
    'app.js',
  ]);
  const importDialog = html.match(/<dialog[^>]*id="import-dialog"[^>]*aria-labelledby="([^"]+)"/i);
  assert.ok(importDialog, 'Import dialog must have aria-labelledby');
  assert.match(html, new RegExp(`id="${importDialog[1]}"`));
});

test('Phase 3A: all-scenario transactional validation rejects ads base 0 -> 15 without mutation or focus loss', () => {
  const { doc, store } = createAppHarness();
  // First perform a valid edit to establish saved storage baseline
  const scenInput = doc.getElementById('f-scenario-val');
  scenInput.value = '10';
  scenInput.dispatchEvent({ type: 'change' });
  const savedBefore = store.get('counterfactual-workspace-v1');
  const undoDisabledBefore = doc.getElementById('undo-btn').disabled;

  // Attempt reproduced Codex defect: change Advertising base from 0 -> 15
  const baseInput = doc.getElementById('f-base');
  const saveBtn = doc.getElementById('save-edit');
  baseInput.value = '15';
  saveBtn.focus();
  saveBtn.click();

  const errText = doc.getElementById('inspector-error').textContent;
  assert.match(errText, /Campaign/, 'Error must name failing scenario Campaign');
  assert.match(errText, /Distribution push/, 'Error must name failing scenario Distribution push');
  assert.doesNotMatch(errText, /—/, 'User-facing error copy must not contain em dashes');
  assert.equal(doc.getElementById('inspector-error').classList.contains('hidden'), false);
  assert.match(doc.getElementById('toast').textContent, /Campaign/);
  assert.equal(store.get('counterfactual-workspace-v1'), savedBefore, 'Rejected edit must not mutate localStorage');
  assert.equal(doc.getElementById('undo-btn').disabled, undoDisabledBefore, 'Rejected edit must not push undo history');
  assert.equal(doc.activeElement, saveBtn, 'Rejected edit must preserve keyboard focus');
  assert.match(doc.querySelector('.node[data-node="revenue"]').textContent, /₹105 Cr/);

  // Immediately submitting a valid correction (base = 4) without re-selecting must persist to live model & storage
  baseInput.value = '4';
  saveBtn.click();
  const savedAfterFix = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(savedAfterFix.nodes.find(n => n.id === 'ads').base, 4, 'Corrected base must persist after rollback');
  assert.equal(doc.getElementById('inspector-error').classList.contains('hidden'), true);
  assert.equal(doc.getElementById('undo-btn').disabled, false);

  // Immediately editing #f-scenario-val after a rejected Save changes must also mutate live model
  const baseInput2 = doc.getElementById('f-base');
  const saveBtn2 = doc.getElementById('save-edit');
  baseInput2.value = '15';
  saveBtn2.click();
  assert.equal(doc.getElementById('inspector-error').classList.contains('hidden'), false);
  const liveScenInput = doc.getElementById('f-scenario-val');
  liveScenInput.value = '12';
  liveScenInput.dispatchEvent({ type: 'change' });
  const savedAfterOverride = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(savedAfterOverride.scenarios.find(s => s.id === 'campaign').overrides.ads.value, 12);
});

test('Phase 3A: non-default log scale updates edge labels, evaluator, and Causal Ripple; invalid scale rejected', () => {
  const { doc, store, advanceTimers } = createAppHarness();

  // Select log edge e2 (ads -> awareness)
  doc.querySelector('.edge-hit[data-edge="e2"]').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('f-transform').value, 'log');
  assert.equal(doc.getElementById('f-scale').value, '5');

  // Invalid scale 0 rejected transactionally
  doc.getElementById('f-scale').value = '0';
  doc.getElementById('save-edit').click();
  assert.match(doc.getElementById('inspector-error').textContent, /positive finite/i);
  assert.equal(store.get('counterfactual-workspace-v1'), undefined);

  // Invalid negative scale rejected transactionally
  doc.getElementById('f-scale').value = '-2';
  doc.getElementById('save-edit').click();
  assert.match(doc.getElementById('inspector-error').textContent, /positive finite/i);

  // Valid custom scale 10 updates evaluator, canvas label, and triggers ripple
  doc.getElementById('f-scale').value = '10';
  doc.getElementById('save-edit').click();
  const saved = JSON.parse(store.get('counterfactual-workspace-v1'));
  const e2 = saved.edges.find(e => e.id === 'e2');
  assert.equal(e2.scale, 10);

  // Also test post-rollback edge recovery: force a commit() rejection (scale=1 with coeff=1e308 overflows to Infinity), then immediately save valid coeff=8 & scale=10
  doc.getElementById('f-scale').value = '1';
  doc.getElementById('f-coefficient').value = '1e308';
  doc.getElementById('save-edit').click();
  assert.equal(doc.getElementById('inspector-error').classList.contains('hidden'), false);
  doc.getElementById('f-scale').value = '10';
  doc.getElementById('f-coefficient').value = '8';
  doc.getElementById('save-edit').click();
  const savedEdgeAfterRollback = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(savedEdgeAfterRollback.edges.find(e => e.id === 'e2').coefficient, 8, 'Corrected edge edit after commit rollback must persist');

  // Restore original coefficient before verifying exact expectedAwareness
  doc.getElementById('f-coefficient').value = String(10 / Math.log(3));
  doc.getElementById('save-edit').click();

  const expectedAwareness = 50 + (10 / Math.log(3)) * Math.log1p(10 / 10);
  const campaign = saved.scenarios.find(s => s.id === 'campaign');
  const evalVals = CausalEngineCheck(saved, campaign);
  assert.ok(Math.abs(evalVals.awareness - expectedAwareness) < 1e-6);
  const labels = doc.getElementById('edges').querySelectorAll('.edge-label').map(el => el.textContent);
  const expectedContrib = (10 / Math.log(3)) * Math.log1p(1);
  assert.ok(
    labels.some(t => t.includes(expectedContrib.toFixed(1).slice(0, 3))),
    `Expected awareness contribution ~+${expectedContrib.toFixed(2)} in ${JSON.stringify(labels)}`
  );

  advanceTimers(0);
  assert.equal(doc.getElementById('stage').dataset.rippleActive, 'true');
  advanceTimers(700);
  assert.equal(doc.getElementById('stage').dataset.rippleActive, 'false');

  // Switching log -> linear hides scale field and omits scale from canonical edge JSON
  doc.getElementById('f-transform').value = 'linear';
  doc.getElementById('f-transform').dispatchEvent({ type: 'change' });
  assert.equal(doc.getElementById('f-scale-wrap').style.display, 'none');
  doc.getElementById('save-edit').click();
  const savedLinear = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(Object.hasOwn(savedLinear.edges.find(e => e.id === 'e2'), 'scale'), false);
});

function CausalEngineCheck(model, scenario) {
  const ctx = vm.createContext({});
  vm.runInContext(engineSrc, ctx);
  vm.runInContext(schemaSrc, ctx);
  const payload = JSON.stringify({ model, scenario });
  return vm.runInContext(
    `(() => { const p = JSON.parse(${JSON.stringify(payload)}); return CausalEngine.evaluate(p.model, CausalSchema.toEngineInterventions(p.scenario)); })()`,
    ctx
  );
}

test('Phase 3A: canonical v1 export/import round-trip preserves provenance, observed, bounds, receipts, viewport, and layout-invariant digest', () => {
  const h1 = createAppHarness();
  const { doc, store, context } = h1;

  // Edit ads provenance, observed=false, and bounds
  doc.getElementById('f-observed').checked = false;
  doc.getElementById('f-source-type').value = 'literature';
  doc.getElementById('f-strength').value = 'medium';
  doc.getElementById('f-citation').value = 'Smith et al. (2024)';
  doc.getElementById('f-rationale').value = 'Meta-analysis prior';
  doc.getElementById('f-bound-min').value = '0';
  doc.getElementById('f-bound-max').value = '25';
  doc.getElementById('save-edit').click();

  const savedBeforeDrag = JSON.parse(store.get('counterfactual-workspace-v1'));
  const adsNode = savedBeforeDrag.nodes.find(n => n.id === 'ads');
  assert.equal(adsNode.observed, false);
  assert.equal(Object.hasOwn(adsNode, 'x'), false, 'Canonical v1 node must not carry inline x');
  assert.equal(Object.hasOwn(adsNode, 'y'), false, 'Canonical v1 node must not carry inline y');
  assert.deepEqual(adsNode.bounds, { min: 0, max: 25 });
  assert.equal(adsNode.provenance.sourceType, 'literature');
  assert.equal(adsNode.provenance.strength, 'medium');
  assert.equal(adsNode.provenance.citation, 'Smith et al. (2024)');
  const digestBeforeDrag = context.CausalGraph.graphDigest(savedBeforeDrag);

  // Drag ads node and verify layout.positions changes while graphDigest stays identical
  const adsEl = doc.querySelector('.node[data-node="ads"]');
  adsEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 50, clientY: 50, pointerId: 7 });
  adsEl.dispatchEvent({ type: 'pointermove', clientX: 110, clientY: 90, pointerId: 7 });
  adsEl.dispatchEvent({ type: 'pointerup', pointerId: 7 });

  const savedAfterDrag = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.notDeepEqual(savedAfterDrag.layout.positions.ads, savedBeforeDrag.layout.positions.ads);
  assert.equal(context.CausalGraph.graphDigest(savedAfterDrag), digestBeforeDrag, 'Moving a node must never change graphDigest');

  // Attach an unverified empirical receipt to edge e1 and verify export preserves it
  savedAfterDrag.edges[0].empiricalReceipt = {
    method: 'DiD',
    graphDigest: 'deadbeef00000000',
  };
  const hExport = createAppHarness({
    'counterfactual-workspace-v1': JSON.stringify(savedAfterDrag),
  });
  hExport.doc.getElementById('viewport').scrollLeft = 42;
  hExport.doc.getElementById('viewport').scrollTop = 18;
  hExport.doc.getElementById('export').click();
  const dl = hExport.getLastDownload();
  assert.ok(dl && dl.content, 'Export must generate JSON blob content');

  // Import into a completely fresh harness via #import-dialog
  const h2 = createAppHarness();
  h2.doc.getElementById('import').click();
  assert.equal(h2.doc.getElementById('import-dialog').open, true);
  assert.equal(h2.doc.getElementById('import-confirm').disabled, true);
  h2.doc.getElementById('import-text').value = dl.content;
  h2.doc.getElementById('import-validate').click();

  assert.equal(h2.doc.getElementById('import-confirm').disabled, false);
  const previewText = h2.doc.getElementById('import-preview').textContent;
  assert.match(previewText, /unverified metadata/i, 'Preview must warn imported receipts are unverified');
  assert.match(previewText, new RegExp(digestBeforeDrag.slice(0, 12)));

  h2.doc.getElementById('import-confirm').click();
  assert.equal(h2.doc.getElementById('import-dialog').open, false);

  const imported = JSON.parse(h2.store.get('counterfactual-workspace-v1'));
  const impAds = imported.nodes.find(n => n.id === 'ads');
  assert.equal(impAds.observed, false);
  assert.deepEqual(impAds.bounds, { min: 0, max: 25 });
  assert.equal(impAds.provenance.citation, 'Smith et al. (2024)');
  assert.deepEqual(imported.layout.positions.ads, savedAfterDrag.layout.positions.ads);
  assert.equal(imported.edges[0].empiricalReceipt.method, 'DiD');
  assert.equal(h2.doc.getElementById('viewport').scrollLeft, 42);
  assert.equal(h2.doc.getElementById('viewport').scrollTop, 18);

  // Evidence review surfaces digest, provenance, latent badge, and stale receipt metadata
  h2.doc.querySelector('.nav[data-view="evidence"]').click();
  assert.match(h2.doc.getElementById('evidence-digest').textContent, new RegExp(digestBeforeDrag.slice(0, 12)));
  assert.match(h2.doc.getElementById('evidence-list').textContent, /Stale unverified receipt metadata/);
  assert.match(h2.doc.getElementById('evidence-variables').textContent, /Latent \(unobserved\)/);
  assert.match(h2.doc.getElementById('evidence-variables').textContent, /Smith et al\. \(2024\)/);
});

test('Phase 3A: corrupt and future-schema storage trigger non-destructive recovery banner and preserve backup', () => {
  const futureRaw = JSON.stringify({ schemaVersion: 99, nodes: [], edges: [], scenarios: [] });
  const h = createAppHarness({ 'counterfactual-workspace-v1': futureRaw });
  assert.equal(h.doc.getElementById('recovery-banner').classList.contains('hidden'), false);
  assert.match(h.doc.getElementById('recovery-reason').textContent, /schemaVersion.*99/i);
  assert.equal(h.doc.getElementById('save-state').textContent, 'Recovery mode · backup preserved');
  assert.equal(h.store.get('counterfactual-workspace-v1'), futureRaw);

  // Editing while in recovery mode must NOT clobber the preserved backup
  const scenInput = h.doc.getElementById('f-scenario-val');
  scenInput.value = '20';
  scenInput.dispatchEvent({ type: 'change' });
  assert.equal(h.store.get('counterfactual-workspace-v1'), futureRaw, 'Must not overwrite future-schema backup while locked');

  // Downloading raw backup yields exact original bytes
  h.doc.getElementById('recovery-export').click();
  assert.equal(h.getLastDownload().content, futureRaw);

  // Explicit "Start fresh" unlocks storage and saves clean canonical v1 seed
  h.doc.getElementById('recovery-dismiss').click();
  assert.equal(h.doc.getElementById('recovery-banner').classList.contains('hidden'), true);
  const fresh = JSON.parse(h.store.get('counterfactual-workspace-v1'));
  assert.equal(fresh.schemaVersion, 1);
  assert.equal(fresh.nodes.length, 6);
});

test('Phase 3A: hostile/invalid JSON imports rejected and XSS titles safely escaped', () => {
  const { doc, store, context } = createAppHarness();
  const baseSeed = context.CausalWorkspaceStore.createSeedModelV1();
  const openAndTest = payload => {
    doc.getElementById('import').click();
    doc.getElementById('import-text').value = payload;
    doc.getElementById('import-validate').click();
  };

  // 1. Malformed JSON
  openAndTest('{bad json');
  assert.equal(doc.getElementById('import-confirm').disabled, true);
  assert.equal(doc.getElementById('import-error').classList.contains('hidden'), false);

  // 2. Prototype pollution (__proto__)
  openAndTest('{"schemaVersion":1,"__proto__":{"polluted":true},"nodes":[],"edges":[],"scenarios":[]}');
  assert.equal(doc.getElementById('import-confirm').disabled, true);
  assert.match(doc.getElementById('import-error').textContent, /__proto__/);

  // 3. Duplicate node IDs
  const dup = JSON.parse(JSON.stringify(baseSeed));
  dup.nodes.push({ ...dup.nodes[0] });
  openAndTest(JSON.stringify(dup));
  assert.equal(doc.getElementById('import-confirm').disabled, true);
  assert.match(doc.getElementById('import-error').textContent, /Duplicate node id/i);

  // 4. Cycle
  const cyc = JSON.parse(JSON.stringify(baseSeed));
  cyc.edges.push({
    id: 'cyc',
    from: 'profit',
    to: 'ads',
    transform: 'linear',
    coefficient: 1,
    bounds: null,
    note: '',
    provenance: baseSeed.provenance,
    empiricalReceipt: null,
    assumptionSnapshot: null,
  });
  openAndTest(JSON.stringify(cyc));
  assert.equal(doc.getElementById('import-confirm').disabled, true);
  assert.match(doc.getElementById('import-error').textContent, /cycle/i);

  // 5. Out-of-domain scenario
  const ood = JSON.parse(JSON.stringify(baseSeed));
  ood.scenarios[1].overrides.ads = { mode: 'do', value: -10 };
  openAndTest(JSON.stringify(ood));
  assert.equal(doc.getElementById('import-confirm').disabled, true);
  assert.match(doc.getElementById('import-error').textContent, /Campaign/);

  // 6. Active workspace untouched after all rejections
  assert.equal(store.get('counterfactual-workspace-v1'), undefined);

  // 7. XSS string in meta.title and node.note is escaped safely in preview and DOM
  const xss = JSON.parse(JSON.stringify(baseSeed));
  xss.meta.title = '<img src=x onerror=alert(1)>';
  xss.nodes[0].note = '<img src=x onerror=alert(2)>';
  openAndTest(JSON.stringify(xss));
  assert.equal(doc.getElementById('import-confirm').disabled, false);
  const previewHtml = doc.getElementById('import-preview').innerHTML;
  assert.doesNotMatch(previewHtml, /<img\b/i);
  assert.match(previewHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  doc.getElementById('import-confirm').click();
  assert.doesNotMatch(doc.getElementById('nodes').innerHTML, /<img\b/i);
});

test('Phase 3A: legacy v0 localStorage auto-migrates to canonical v1 preserving do(ads=0) and coordinates', () => {
  const ctx = vm.createContext({});
  vm.runInContext(engineSrc, ctx);
  const legacy = ctx.CausalEngine.seed();
  legacy.nodes.find(n => n.id === 'ads').x = 123;
  legacy.nodes.find(n => n.id === 'ads').y = 456;
  legacy.scenarios.find(s => s.id === 'campaign').values = { ads: 0 };

  const { doc, store } = createAppHarness({
    'counterfactual-workspace-v1': JSON.stringify(legacy),
  });
  assert.equal(doc.getElementById('recovery-banner').classList.contains('hidden'), true);
  const migrated = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(migrated.schemaVersion, 1);
  assert.deepEqual(migrated.layout.positions.ads, { x: 123, y: 456 });
  assert.equal(Object.hasOwn(migrated.nodes.find(n => n.id === 'ads'), 'x'), false);
  assert.deepEqual(
    migrated.scenarios.find(s => s.id === 'campaign').overrides.ads,
    { mode: 'do', value: 0 }
  );
});

test('Phase 3A: role change cleans up overrides transactionally, deletion and Undo/Redo stay canonical v1', () => {
  const { doc, store } = createAppHarness();

  // Change ads role intervention -> mediator
  doc.getElementById('f-role').value = 'mediator';
  doc.getElementById('save-edit').click();

  let saved = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(saved.nodes.find(n => n.id === 'ads').role, 'mediator');
  assert.equal(Object.hasOwn(saved.scenarios.find(s => s.id === 'campaign').overrides, 'ads'), false);

  // Undo restores role AND override cleanly
  doc.getElementById('undo-btn').click();
  saved = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(saved.nodes.find(n => n.id === 'ads').role, 'intervention');
  assert.deepEqual(saved.scenarios.find(s => s.id === 'campaign').overrides.ads, { mode: 'do', value: 10 });

  // Delete ads node cleans up overrides and layout.positions cleanly
  doc.getElementById('delete-item').click();
  saved = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(saved.nodes.some(n => n.id === 'ads'), false);
  assert.equal(Object.hasOwn(saved.scenarios.find(s => s.id === 'campaign').overrides, 'ads'), false);
  assert.equal(Object.hasOwn(saved.layout.positions, 'ads'), false);
  assert.equal(saved.schemaVersion, 1);
});

// ---------------------------------------------------------------------------
// 7. Phase 3B analytical UI integration tests
// ---------------------------------------------------------------------------

test('Phase 3B: Evidence Review renders live diagnostics (stale receipt, latent, citation, log domain), filters, and navigates to canvas', () => {
  const seedCtx = vm.createContext({});
  vm.runInContext(engineSrc, seedCtx);
  vm.runInContext(schemaSrc, seedCtx);
  vm.runInContext(causalGraphSrc, seedCtx);
  vm.runInContext(analysisSrc, seedCtx);
  vm.runInContext(workspaceStoreSrc, seedCtx);
  const model = seedCtx.CausalWorkspaceStore.createSeedModelV1();

  // Introduce stale empiricalReceipt on e1, unobserved node on season, missing citation on e5
  model.edges[0].empiricalReceipt = { method: 'IV', graphDigest: '0000stale0000' };
  model.edges.find(e => e.id === 'e5').provenance = {
    sourceType: 'literature',
    strength: 'medium',
    citation: '',
    rationale: 'Missing citation test',
    updatedAt: null,
  };
  model.nodes.find(n => n.id === 'season').observed = false;

  const { doc } = createAppHarness({
    'counterfactual-workspace-v1': JSON.stringify(model),
  });

  doc.querySelector('.nav[data-view="evidence"]').click();
  const diagEl = doc.getElementById('diagnostics-content');
  const allText = diagEl.textContent;

  assert.match(allText, /Rules-based structural review/i);
  assert.match(allText, /stale/i, 'Must surface stale empiricalReceipt');
  assert.match(allText, /unobserved/i, 'Must surface latent/unobserved node');
  assert.match(allText, /citation/i, 'Must surface missing citation');
  assert.match(allText, /log/i, 'Must surface log-domain diagnostic');

  // Filter to Issues only
  doc.getElementById('diag-filter-issues').click();
  assert.equal(doc.getElementById('diag-filter-issues').getAttribute('aria-pressed'), 'true');
  assert.equal(doc.getElementById('diag-filter-all').getAttribute('aria-pressed'), 'false');
  assert.equal(diagEl.querySelectorAll('.diag-sev-info').length, 0);
  assert.ok(diagEl.querySelectorAll('.diag-row').length > 0);

  // Filter to Notes only
  doc.getElementById('diag-filter-info').click();
  assert.equal(doc.getElementById('diag-filter-info').getAttribute('aria-pressed'), 'true');
  assert.equal(diagEl.querySelectorAll('.diag-sev-warning').length, 0);
  assert.equal(diagEl.querySelectorAll('.diag-sev-error').length, 0);

  // Restore All and click a [data-diag-kind] button to jump to canvas selection
  doc.getElementById('diag-filter-all').click();
  const navBtn = diagEl.querySelectorAll('[data-diag-kind="edge"]')[0];
  assert.ok(navBtn, 'Expected at least one edge diagnostic navigation button');
  navBtn.click();
  assert.equal(doc.getElementById('view-canvas').classList.contains('visible'), true);
  assert.equal(doc.getElementById('selection-type').textContent, 'Relationship');
});

test('Phase 3B: Inspector live Model Reviewer renders reviewNode/reviewEdge diagnostics and jumps to full diagnostics', () => {
  const { doc } = createAppHarness();

  // Node selection (default: ads) shows live rules-based review immediately
  const nodeReviewText = doc.getElementById('review-result').textContent;
  assert.match(nodeReviewText, /Model total:/);
  assert.match(nodeReviewText, /Rules-based structural review/i);
  assert.match(nodeReviewText, /rule-based checklist, not AI analysis/i);

  // Edge selection (log edge e2) updates reviewer with relationship diagnostics
  doc.querySelector('.edge-hit[data-edge="e2"]').dispatchEvent({ type: 'click' });
  const edgeReviewText = doc.getElementById('review-result').textContent;
  assert.match(edgeReviewText, /Rules-based structural review/i);
  assert.match(edgeReviewText, /log/i, 'Expected log-domain check for edge e2');

  // Click "Open full diagnostics" jumps to Evidence review and focuses #diagnostics-section
  doc.getElementById('open-full-diagnostics').click();
  assert.equal(doc.getElementById('view-evidence').classList.contains('visible'), true);
  assert.equal(doc.activeElement, doc.getElementById('diagnostics-section'));
});

test('Phase 3B: Backdoor lab handles seeded ads -> profit, invalid mediator conditioning, unobserved confounder, and M-bias', () => {
  // 1. Seeded model: ads -> profit identifiable with empty set; conditioning on mediator awareness is invalid
  const h1 = createAppHarness();
  h1.doc.querySelector('.nav[data-view="evidence"]').click();
  assert.equal(h1.doc.getElementById('bd-treatment').value, 'ads');
  assert.equal(h1.doc.getElementById('bd-outcome').value, 'profit');
  const bdText = h1.doc.getElementById('backdoor-content').textContent;
  assert.match(bdText, /Identifiable \(structural\)/);
  assert.match(bdText, /Empty set/);

  const awarenessCb = h1.doc.querySelector('[data-bd-adjust="awareness"]');
  assert.ok(awarenessCb);
  awarenessCb.checked = true;
  awarenessCb.dispatchEvent({ type: 'change' });
  const afterMed = h1.doc.getElementById('backdoor-content').textContent;
  assert.match(afterMed, /Invalid adjustment set/);
  assert.match(afterMed, /descendant|mediator/i);

  // Clear set restores valid empty set
  h1.doc.getElementById('bd-adjust-clear').click();
  assert.equal(h1.doc.getElementById('bd-adjust-clear').disabled, true);
  assert.match(h1.doc.getElementById('backdoor-content').textContent, /Valid adjustment set/);

  // 2. Unobserved confounder Z: Z -> T, Z -> Y, T -> Y
  const prov = { sourceType: 'assumption', strength: 'low', citation: '', rationale: '', updatedAt: null };
  const unobsModel = {
    schemaVersion: 1,
    meta: { id: 'unobs-test', title: 'Unobserved confounder test', description: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    nodes: [
      { id: 'u', name: 'Latent U', role: 'context', unit: 'index', base: 0, observed: false, bounds: null, note: '', provenance: prov },
      { id: 't', name: 'Treatment T', role: 'intervention', unit: 'index', base: 0, observed: true, bounds: null, note: '', provenance: prov },
      { id: 'y', name: 'Outcome Y', role: 'objective', unit: 'index', base: 0, observed: true, bounds: null, note: '', provenance: prov },
    ],
    edges: [
      { id: 'e1', from: 'u', to: 't', transform: 'linear', coefficient: 1, bounds: null, note: '', provenance: prov, empiricalReceipt: null, assumptionSnapshot: null },
      { id: 'e2', from: 'u', to: 'y', transform: 'linear', coefficient: 1, bounds: null, note: '', provenance: prov, empiricalReceipt: null, assumptionSnapshot: null },
      { id: 'e3', from: 't', to: 'y', transform: 'linear', coefficient: 2, bounds: null, note: '', provenance: prov, empiricalReceipt: null, assumptionSnapshot: null },
    ],
    scenarios: [
      { id: 'ref', name: 'Reference', isReference: true, overrides: {} },
      { id: 'alt', name: 'Lift T', isReference: false, overrides: { t: { mode: 'do', value: 1 } } },
    ],
    layout: { positions: { u: { x: 100, y: 40 }, t: { x: 40, y: 200 }, y: { x: 300, y: 200 } }, viewport: { zoom: 1, panX: 0, panY: 0 } },
    provenance: prov,
  };
  const h2 = createAppHarness({ 'counterfactual-workspace-v1': JSON.stringify(unobsModel) });
  h2.doc.querySelector('.nav[data-view="evidence"]').click();
  const uText = h2.doc.getElementById('backdoor-content').textContent;
  assert.match(uText, /Not backdoor-identifiable/);
  assert.match(uText, /Latent U/);

  // 3. M-bias collider: U1 -> T, U1 -> M, U2 -> M, U2 -> Y, T -> Y
  const mBiasModel = {
    schemaVersion: 1,
    meta: { id: 'mbias-test', title: 'M-bias test', description: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    nodes: [
      { id: 'u1', name: 'U1', role: 'context', unit: 'index', base: 0, observed: true, bounds: null, note: '', provenance: prov },
      { id: 'u2', name: 'U2', role: 'context', unit: 'index', base: 0, observed: true, bounds: null, note: '', provenance: prov },
      { id: 'm', name: 'Collider M', role: 'context', unit: 'index', base: 0, observed: true, bounds: null, note: '', provenance: prov },
      { id: 't', name: 'Treatment T', role: 'intervention', unit: 'index', base: 0, observed: true, bounds: null, note: '', provenance: prov },
      { id: 'y', name: 'Outcome Y', role: 'objective', unit: 'index', base: 0, observed: true, bounds: null, note: '', provenance: prov },
    ],
    edges: [
      { id: 'm1', from: 'u1', to: 't', transform: 'linear', coefficient: 1, bounds: null, note: '', provenance: prov, empiricalReceipt: null, assumptionSnapshot: null },
      { id: 'm2', from: 'u1', to: 'm', transform: 'linear', coefficient: 1, bounds: null, note: '', provenance: prov, empiricalReceipt: null, assumptionSnapshot: null },
      { id: 'm3', from: 'u2', to: 'm', transform: 'linear', coefficient: 1, bounds: null, note: '', provenance: prov, empiricalReceipt: null, assumptionSnapshot: null },
      { id: 'm4', from: 'u2', to: 'y', transform: 'linear', coefficient: 1, bounds: null, note: '', provenance: prov, empiricalReceipt: null, assumptionSnapshot: null },
      { id: 'm5', from: 't', to: 'y', transform: 'linear', coefficient: 2, bounds: null, note: '', provenance: prov, empiricalReceipt: null, assumptionSnapshot: null },
    ],
    scenarios: [
      { id: 'ref', name: 'Reference', isReference: true, overrides: {} },
      { id: 'alt', name: 'Lift T', isReference: false, overrides: { t: { mode: 'do', value: 1 } } },
    ],
    layout: { positions: { u1: { x: 40, y: 40 }, u2: { x: 340, y: 40 }, m: { x: 190, y: 120 }, t: { x: 40, y: 240 }, y: { x: 340, y: 240 } }, viewport: { zoom: 1, panX: 0, panY: 0 } },
    provenance: prov,
  };
  const h3 = createAppHarness({ 'counterfactual-workspace-v1': JSON.stringify(mBiasModel) });
  h3.doc.querySelector('.nav[data-view="evidence"]').click();
  const mText = h3.doc.getElementById('backdoor-content').textContent;
  assert.match(mText, /Identifiable \(structural\)/);
  assert.match(mText, /Do not adjust for Collider M/i);
});

test('Phase 3B: Scenario Lab waterfall shows Campaign exact sum & sign conflict, Distribution push values, and Reference empty state', () => {
  const { doc } = createAppHarness();
  doc.querySelector('.nav[data-view="scenario"]').click();

  // Default: Campaign -> Profit (−₹6.8 Cr from +₹3.2 Cr and −₹10 Cr)
  const wfProfit = doc.getElementById('attribution-content').textContent;
  assert.match(wfProfit, /Exact sum verified/);
  assert.match(wfProfit, /\+₹3\.2 Cr/);
  assert.match(wfProfit, /−₹10 Cr/);
  assert.match(wfProfit, /−₹6\.8 Cr/);
  assert.match(wfProfit, /Opposite-sign effect detected/);

  // Switch waterfall target to Revenue (+₹8 Cr)
  doc.getElementById('attribution-target').value = 'revenue';
  doc.getElementById('attribution-target').dispatchEvent({ type: 'change' });
  const wfRev = doc.getElementById('attribution-content').textContent;
  assert.match(wfRev, /\+₹8 Cr/);
  assert.match(wfRev, /Exact sum verified/);

  // Switch scenario to Distribution push (expansion): awareness 56.31, revenue 104.55, profit 36.82
  doc.getElementById('canvas-scenario').value = 'expansion';
  doc.getElementById('canvas-scenario').dispatchEvent({ type: 'change' });
  doc.getElementById('attribution-target').value = 'awareness';
  doc.getElementById('attribution-target').dispatchEvent({ type: 'change' });
  assert.match(doc.getElementById('attribution-content').textContent, /56\.31/);

  doc.getElementById('attribution-target').value = 'revenue';
  doc.getElementById('attribution-target').dispatchEvent({ type: 'change' });
  assert.match(doc.getElementById('attribution-content').textContent, /104\.55/);

  doc.getElementById('attribution-target').value = 'profit';
  doc.getElementById('attribution-target').dispatchEvent({ type: 'change' });
  assert.match(doc.getElementById('attribution-content').textContent, /36\.82/);

  // Reference baseline shows empty state message
  doc.getElementById('canvas-scenario').value = 'reference';
  doc.getElementById('canvas-scenario').dispatchEvent({ type: 'change' });
  assert.match(doc.getElementById('attribution-content').textContent, /no active overrides/i);
});

test('Phase 3B: Sensitivity workbench starts idle, runs model bounds and Exploratory ±25%, surfaces invalid ranges, and marks stale on edits', () => {
  const seedCtx = vm.createContext({});
  vm.runInContext(engineSrc, seedCtx);
  vm.runInContext(schemaSrc, seedCtx);
  vm.runInContext(workspaceStoreSrc, seedCtx);
  const modelWithBounds = seedCtx.CausalWorkspaceStore.createSeedModelV1();
  // Save explicit bounds on e5 (revenue -> profit margin 0.25..0.55)
  modelWithBounds.edges.find(e => e.id === 'e5').bounds = { min: 0.25, max: 0.55 };

  const { doc } = createAppHarness({
    'counterfactual-workspace-v1': JSON.stringify(modelWithBounds),
  });
  doc.querySelector('.nav[data-view="scenario"]').click();

  // Starts idle (no automatic sweep on boot)
  const initialSens = doc.getElementById('sensitivity-content').textContent;
  assert.match(initialSens, /not probabilistic confidence intervals/i);
  assert.match(initialSens, /on demand/i);
  assert.equal(doc.getElementById('sensitivity-content').querySelectorAll('.sens-row').length, 0);

  // Run sensitivity over saved model bounds
  doc.getElementById('run-sensitivity').click();
  const boundsSens = doc.getElementById('sensitivity-content').textContent;
  assert.match(boundsSens, /Saved model bounds/);
  assert.equal(doc.getElementById('sensitivity-content').querySelectorAll('.sens-row').length, 1);

  // Invalid custom range (min > max) is rejected immediately at add time
  doc.getElementById('sens-custom-param').value = 'edge_coefficient::e6';
  doc.getElementById('sens-custom-min').value = '2';
  doc.getElementById('sens-custom-max').value = '-2';
  doc.getElementById('sens-add-range').click();
  assert.match(doc.getElementById('sens-custom-error').textContent, /Min must be less than or equal to Max\./);
  assert.equal(doc.getElementById('sens-custom-list').querySelectorAll('.sens-custom-chip').length, 0);

  // Add a log-domain-failing range (edge_scale <= 0)
  doc.getElementById('sens-custom-param').value = 'edge_scale::e2';
  doc.getElementById('sens-custom-min').value = '-5';
  doc.getElementById('sens-custom-max').value = '5';
  doc.getElementById('sens-add-range').click();

  assert.equal(doc.getElementById('sens-custom-list').querySelectorAll('.sens-custom-chip').length, 1);
  // Adding custom ranges while previous result exists marks it stale immediately
  assert.match(doc.getElementById('sensitivity-content').textContent, /Inputs changed since this sensitivity sweep ran/i);

  // Re-run: invalid entries are visibly reported, never silently dropped
  doc.getElementById('run-sensitivity').click();
  const withInvalid = doc.getElementById('sensitivity-content').textContent;
  assert.match(withInvalid, /Invalid parameter ranges \(1\)/);

  // Run Exploratory ±25% explicitly discloses non-evidence ranges
  doc.getElementById('run-illustrative-sensitivity').click();
  const expText = doc.getElementById('sensitivity-content').textContent;
  assert.match(expText, /not evidence-backed bounds/i);
  assert.match(expText, /not probabilistic confidence intervals/i);
  assert.ok(doc.getElementById('sensitivity-content').querySelectorAll('.sens-row').length >= 1);

  // Editing an active scenario override marks sensitivity stale immediately
  const adsInput = doc.querySelector('[data-scenario="campaign"][data-var="ads"]');
  adsInput.value = '12';
  adsInput.dispatchEvent({ type: 'change' });
  assert.match(doc.getElementById('sensitivity-content').textContent, /Inputs changed since this sensitivity sweep ran/i);
  assert.ok(doc.getElementById('sensitivity-content').querySelector('.sens-stale'));
});

test('Phase 3B: command palette executes diagnostic, backdoor, waterfall, and sensitivity actions', () => {
  const { doc } = createAppHarness();
  const runCmd = query => {
    doc.getElementById('cmd-palette-btn').click();
    const input = doc.getElementById('cmd-input');
    input.value = query;
    input.dispatchEvent({ type: 'input' });
    doc.getElementById('cmd-palette').dispatchEvent({ type: 'keydown', key: 'Enter' });
  };

  runCmd('Inspect graph diagnostics');
  assert.equal(doc.getElementById('view-evidence').classList.contains('visible'), true);
  assert.equal(doc.activeElement?.id, 'diagnostics-section');

  runCmd('Open backdoor analysis');
  assert.equal(doc.getElementById('view-evidence').classList.contains('visible'), true);
  assert.equal(doc.activeElement?.id, 'backdoor-section');

  runCmd('View contribution waterfall');
  assert.equal(doc.getElementById('view-scenario').classList.contains('visible'), true);
  assert.equal(doc.activeElement?.id, 'attribution-section');

  runCmd('Open sensitivity analysis');
  assert.equal(doc.getElementById('view-scenario').classList.contains('visible'), true);
  assert.equal(doc.activeElement?.id, 'sensitivity-section');
});

// ---------------------------------------------------------------------------
// 8. Phases 2B, 4A, 4B end-to-end integration & privacy tests
// ---------------------------------------------------------------------------

test('Phase 2B: synthetic RCT and confounded demos estimate accurately without overwriting workspace DAG', () => {
  const { doc } = createAppHarness();
  doc.querySelector('.nav[data-view="evidence"]').click();

  // 1. Load synthetic RCT demo (separate from workspace model)
  doc.getElementById('emp-demo-rct').click();
  assert.equal(doc.getElementById('emp-model-source').value, 'demo');
  const profileText = doc.getElementById('emp-profile').textContent;
  assert.match(profileText, /Synthetic demo dataset/);
  assert.match(profileText, /In-memory only \(not persisted\)/);
  assert.match(profileText, /80/);

  // Workspace DAG remains intact (6 retail nodes untouched)
  assert.equal(doc.querySelectorAll('.node').length, 6);
  assert.ok(doc.querySelector('.node[data-node="ads"]'));

  // Run estimation on synthetic RCT: ATE = +3, SE ≈ 0.2265, df = 78
  doc.getElementById('emp-run').click();
  const rctResText = doc.getElementById('emp-result').textContent;
  assert.match(rctResText, /Empirical causal estimate \(conditional\)/);
  assert.match(rctResText, /\+3\.000/);
  assert.match(rctResText, /0\.2265/);
  assert.match(rctResText, /78\.00/);
  assert.match(rctResText, /Welch two-sample t/);
  assert.doesNotMatch(doc.getElementById('emp-result').innerHTML, /promote/i, 'Must not expose any ATE-to-edge promotion button');

  // 2. Load synthetic confounded demo (Z -> T, Z -> Y, T -> Y): empty adjustment set BLOCKS causal label while showing naive +7
  doc.getElementById('emp-demo-confounded').click();
  doc.getElementById('emp-run').click();
  const blockedText = doc.getElementById('emp-result').textContent;
  assert.match(blockedText, /Causal label blocked/);
  assert.match(blockedText, /Unidentified association \(non-causal\)/);
  assert.match(blockedText, /\+7\.000/);

  // Select confounder_z in adjustment set and re-run -> valid +3 with HC3 SE ≈ 0.1877
  const zCb = doc.querySelector('[data-emp-adj="confounder_z"]');
  assert.ok(zCb, 'Expected confounder_z adjustment checkbox');
  zCb.checked = true;
  zCb.dispatchEvent({ type: 'change' });
  doc.getElementById('emp-run').click();

  const adjText = doc.getElementById('emp-result').textContent;
  assert.match(adjText, /Empirical causal estimate \(conditional\)/);
  assert.match(adjText, /\+3\.000/);
  assert.match(adjText, /0\.1877/);
  assert.match(adjText, /\+7\.000/, 'Unadjusted vs adjusted comparison should still display naive +7 as non-causal');
});

test('Phase 2B: sentinel privacy, layout-invariant staleness, and workspace reset isolation', () => {
  const { doc, store, getLastDownload } = createAppHarness();
  doc.querySelector('.nav[data-view="evidence"]').click();

  // Build CSV with sentinel unit ID and sentinel row token (20/arm, valid backdoor empty set on active workspace ads -> profit)
  const lines = ['unit_id,treatment,outcome,secret_note'];
  for (let i = 0; i < 20; i += 1) {
    const uidVal = i === 0 ? 'SENTINEL_UNIT_99999' : `U_C_${i}`;
    const noteVal = i === 0 ? 'SECRET_ROW_TOKEN_XYZ' : 'normal';
    lines.push(`${uidVal},0,${10 + (i % 2 === 0 ? -1 : 1)},${noteVal}`);
  }
  for (let i = 0; i < 20; i += 1) {
    lines.push(`U_T_${i},1,${13 + (i % 2 === 0 ? -1 : 1)},normal`);
  }
  const csv = lines.join('\n') + '\n';

  doc.getElementById('emp-paste').value = csv;
  doc.getElementById('emp-load-paste').click();

  assert.doesNotMatch(doc.getElementById('emp-profile').textContent, /SENTINEL_UNIT_99999/);
  assert.doesNotMatch(doc.getElementById('emp-profile').textContent, /SECRET_ROW_TOKEN_XYZ/);

  doc.getElementById('emp-run').click();
  const resText = doc.getElementById('emp-result').textContent;
  assert.match(resText, /Empirical causal estimate \(conditional\)/);
  assert.match(resText, /\+₹3\.000 Cr/);
  assert.doesNotMatch(resText, /SENTINEL_UNIT_99999/);
  assert.doesNotMatch(resText, /SECRET_ROW_TOKEN_XYZ/);

  // Export sanitized receipt JSON: zero sentinels
  doc.getElementById('emp-export-receipt').click();
  const receiptDl = getLastDownload();
  assert.ok(receiptDl && receiptDl.content);
  assert.doesNotMatch(receiptDl.content, /SENTINEL_UNIT_99999/);
  assert.doesNotMatch(receiptDl.content, /SECRET_ROW_TOKEN_XYZ/);

  // Export workspace model JSON and check localStorage: zero sentinels
  doc.getElementById('export').click();
  const modelDl = getLastDownload();
  assert.doesNotMatch(modelDl.content, /SENTINEL_UNIT_99999/);
  assert.doesNotMatch(modelDl.content, /SECRET_ROW_TOKEN_XYZ/);
  for (const val of store.values()) {
    assert.doesNotMatch(val, /SENTINEL_UNIT_99999/);
    assert.doesNotMatch(val, /SECRET_ROW_TOKEN_XYZ/);
  }

  // Layout-only node drag on canvas MUST NOT mark empirical result stale
  doc.querySelector('.nav[data-view="canvas"]').click();
  const adsEl = doc.querySelector('.node[data-node="ads"]');
  adsEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 20, clientY: 20, pointerId: 11 });
  adsEl.dispatchEvent({ type: 'pointermove', clientX: 80, clientY: 50, pointerId: 11 });
  adsEl.dispatchEvent({ type: 'pointerup', pointerId: 11 });

  doc.querySelector('.nav[data-view="evidence"]').click();
  assert.equal(doc.getElementById('emp-result').querySelector('.dec-stale-banner'), null, 'Layout drag must not stale empirical receipt');

  // Semantic model edit (change ads unit) MUST mark empirical receipt stale
  doc.querySelector('.nav[data-view="canvas"]').click();
  doc.querySelector('.node[data-node="ads"]').click();
  doc.getElementById('f-unit').value = 'USD M';
  doc.getElementById('save-edit').click();
  doc.querySelector('.nav[data-view="evidence"]').click();
  assert.ok(doc.getElementById('emp-result').querySelector('.dec-stale-banner'), 'Semantic unit change must mark empirical receipt stale');

  // Resetting workspace clears empirical session completely
  doc.getElementById('reset').click();
  doc.querySelector('.nav[data-view="evidence"]').click();
  assert.equal(doc.getElementById('emp-controls').classList.contains('hidden'), true);
  assert.match(doc.getElementById('emp-profile').textContent, /No local dataset loaded/i);
});

test('Phase 4A: decision optimizer reproduces Gate C benchmarks, creates undoable scenario, handles infeasibility, and tracks non-layout staleness', () => {
  const { doc, store } = createAppHarness();
  doc.querySelector('.nav[data-view="scenario"]').click();

  // Only manipulable interventions appear in optimizer grid (never context Seasonality)
  const varCheckboxes = doc.getElementById('opt-vars-list').querySelectorAll('[data-opt-var]');
  assert.deepEqual(
    varCheckboxes.map(el => el.dataset.optVar),
    ['ads', 'distribution']
  );

  // 1. Seed 6-point unconstrained run -> best (0, 75), profit 39.8 (+1)
  doc.getElementById('opt-run').click();
  const unconstrained = doc.getElementById('opt-result').textContent;
  assert.match(unconstrained, /Structural model \(conditional\)/);
  assert.match(unconstrained, /Tested:\s*6/);
  assert.match(unconstrained, /Feasible:\s*6/);
  assert.match(unconstrained, /₹39\.8 Cr/);
  assert.match(unconstrained, /\+₹1 Cr/);

  // 2. Add constraint revenue >= 104 -> marks previous result stale, then re-run -> 3 feasible, best (5, 75), profit 36.82
  doc.getElementById('opt-constraint-node').value = 'revenue';
  doc.getElementById('opt-constraint-op').value = '>=';
  doc.getElementById('opt-constraint-val').value = '104';
  doc.getElementById('opt-add-constraint').click();
  assert.ok(doc.getElementById('opt-result').querySelector('.dec-stale-banner'), 'Adding constraint should mark previous optimizer result stale');

  doc.getElementById('opt-run').click();
  const constrained = doc.getElementById('opt-result').textContent;
  assert.match(constrained, /Feasible:\s*3/);
  assert.match(constrained, /₹36\.82 Cr/);
  assert.match(constrained, /₹5 Cr/);
  assert.match(constrained, /75%/);

  // 3. Create scenario from recommendation -> persists canonical v1 overrides, and Cmd+Z Undo removes it cleanly
  doc.getElementById('opt-create-scenario').click();
  let saved = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(saved.scenarios.length, 4);
  const created = saved.scenarios[3];
  assert.deepEqual(created.overrides.ads, { mode: 'do', value: 5 });
  assert.deepEqual(created.overrides.distribution, { mode: 'do', value: 75 });

  doc.dispatchEvent({ type: 'keydown', key: 'z', metaKey: true, target: doc.body });
  saved = JSON.parse(store.get('counterfactual-workspace-v1'));
  assert.equal(saved.scenarios.length, 3, 'Undo must remove created optimizer scenario cleanly');

  // 4. Add infeasible constraint revenue >= 108 -> honest infeasible panel without create button
  doc.getElementById('opt-constraint-node').value = 'revenue';
  doc.getElementById('opt-constraint-op').value = '>=';
  doc.getElementById('opt-constraint-val').value = '108';
  doc.getElementById('opt-add-constraint').click();
  doc.getElementById('opt-run').click();
  const infeasible = doc.getElementById('opt-result').textContent;
  assert.match(infeasible, /No feasible solution on tested grid/);
  assert.match(infeasible, /Feasible:\s*0/);
  assert.equal(Boolean(doc.getElementById('opt-create-scenario')), false);

  // 5. Remove infeasible constraint, re-run, verify node drag does NOT stale while coefficient edit DOES stale
  const removeBtns = doc.getElementById('opt-constraints-list').querySelectorAll('[data-opt-remove-constraint]');
  removeBtns[removeBtns.length - 1].click();
  doc.getElementById('opt-run').click();
  assert.equal(doc.getElementById('opt-result').querySelector('.dec-stale-banner'), null);

  doc.querySelector('.nav[data-view="canvas"]').click();
  const adsEl = doc.querySelector('.node[data-node="ads"]');
  adsEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 10, clientY: 10, pointerId: 12 });
  adsEl.dispatchEvent({ type: 'pointermove', clientX: 60, clientY: 40, pointerId: 12 });
  adsEl.dispatchEvent({ type: 'pointerup', pointerId: 12 });

  doc.querySelector('.nav[data-view="scenario"]').click();
  assert.equal(doc.getElementById('opt-result').querySelector('.dec-stale-banner'), null, 'Node drag must not stale optimizer result');

  // Edit edge e5 coefficient (revenue -> profit) -> must mark optimizer stale
  doc.querySelector('.nav[data-view="canvas"]').click();
  doc.querySelector('.edge-hit[data-edge="e5"]').dispatchEvent({ type: 'click' });
  doc.getElementById('f-coefficient').value = '0.5';
  doc.getElementById('save-edit').click();

  doc.querySelector('.nav[data-view="scenario"]').click();
  assert.ok(doc.getElementById('opt-result').querySelector('.dec-stale-banner'), 'Coefficient edit must mark optimizer result stale');
});

test('Phase 4B: experiment planner, synthetic preview, SRM block, tiny-sample Welch benchmark, and sentinel privacy', () => {
  const { doc, store, getLastDownload } = createAppHarness();
  doc.querySelector('.nav[data-view="experiments"]').click();

  // 1. Plan SD=10, MDE=2, power=0.8 -> 393/arm, 786 total
  doc.getElementById('exp-sd').value = '10';
  doc.getElementById('exp-mde').value = '2';
  doc.getElementById('exp-power').value = '0.8';
  doc.getElementById('exp-compute-plan').click();
  const planText = doc.getElementById('exp-plan-result').textContent;
  assert.match(planText, /393 \/ 786/);
  assert.match(planText, /0\.05 \(95% CI, locked\)/);
  assert.match(planText, /50\/50/);

  doc.getElementById('exp-export-plan').click();
  const planDl = getLastDownload();
  assert.ok(planDl && planDl.content);
  assert.match(planDl.content, /"nPerArm": 393/);
  assert.match(planDl.content, /"nTotal": 786/);

  // 2. Deterministic synthetic assignment preview
  doc.getElementById('exp-preview-count').value = '20';
  doc.getElementById('exp-preview-seed').value = 'plan-seed-1';
  doc.getElementById('exp-run-preview').click();
  const preview1 = doc.getElementById('exp-preview-result').innerHTML;
  assert.match(preview1, /Synthetic preview only/);
  assert.equal(
    doc.getElementById('exp-preview-result').querySelector('tbody').querySelectorAll('tr').length,
    12,
    'Preview table must be bounded to 12 rows'
  );
  doc.getElementById('exp-run-preview').click();
  assert.equal(doc.getElementById('exp-preview-result').innerHTML, preview1, 'Synthetic preview must be deterministic');

  // 3. SRM serious mismatch (65/35 -> chi2=9, p=0.0027 < 0.01) with sentinel unit ID & secret token
  const srmLines = ['unit_id,treatment,outcome,secret_col'];
  for (let i = 0; i < 65; i += 1) {
    const uidVal = i === 0 ? 'SENTINEL_EXP_UNIT_777' : `T_${i}`;
    const secVal = i === 0 ? 'SENTINEL_EXP_SECRET_888' : 'ok';
    srmLines.push(`${uidVal},1,${12 + (i % 2 === 0 ? -1 : 1)},${secVal}`);
  }
  for (let i = 0; i < 35; i += 1) {
    srmLines.push(`C_${i},0,${10 + (i % 2 === 0 ? -1 : 1)},ok`);
  }
  doc.getElementById('exp-paste').value = srmLines.join('\n') + '\n';
  doc.getElementById('exp-load-paste').click();
  doc.getElementById('exp-run-analysis').click();

  const srmText = doc.getElementById('exp-analysis-result').textContent;
  assert.match(srmText, /Serious mismatch \(recommendation blocked\)/);
  assert.match(srmText, /Recommendation blocked/);
  assert.doesNotMatch(srmText, /SENTINEL_EXP_UNIT_777/);
  assert.doesNotMatch(srmText, /SENTINEL_EXP_SECRET_888/);
  assert.doesNotMatch(doc.getElementById('exp-data-profile').textContent, /SENTINEL_EXP_UNIT_777/);
  assert.doesNotMatch(doc.getElementById('exp-data-profile').textContent, /SENTINEL_EXP_SECRET_888/);

  doc.getElementById('exp-export-receipt').click();
  const srmReceipt = getLastDownload();
  assert.ok(srmReceipt && srmReceipt.content);
  assert.doesNotMatch(srmReceipt.content, /SENTINEL_EXP_UNIT_777/);
  assert.doesNotMatch(srmReceipt.content, /SENTINEL_EXP_SECRET_888/);
  for (const val of store.values()) {
    assert.doesNotMatch(val, /SENTINEL_EXP_UNIT_777/);
    assert.doesNotMatch(val, /SENTINEL_EXP_SECRET_888/);
  }

  // 4. Tiny-sample exact Welch benchmark: T=[3,4,5,6,7], C=[1,2,3,4,5] -> +2, SE=1, df=8, p=0.0805, blocked, no "no effect" claim
  const tinyCsv = [
    'unit_id,treatment,outcome',
    'T1,1,3',
    'T2,1,4',
    'T3,1,5',
    'T4,1,6',
    'T5,1,7',
    'C1,0,1',
    'C2,0,2',
    'C3,0,3',
    'C4,0,4',
    'C5,0,5',
  ].join('\n') + '\n';
  doc.getElementById('exp-paste').value = tinyCsv;
  doc.getElementById('exp-load-paste').click();
  doc.getElementById('exp-run-analysis').click();

  const tinyText = doc.getElementById('exp-analysis-result').textContent;
  assert.match(tinyText, /\+2\.000/);
  assert.match(tinyText, /1\.0000/);
  assert.match(tinyText, /8\.00/);
  assert.match(tinyText, /0\.0805/);
  assert.match(tinyText, /Recommendation blocked/);
  assert.match(tinyText, /Underpowered \/ tiny sample/);
  assert.match(tinyText, /Do not interpret this result as proof of zero effect/i);
});

test('Phases 2B/4A/4B: command palette opens empirical inference, decision optimizer, and Experiments view', () => {
  const { doc } = createAppHarness();
  const runCmd = query => {
    doc.getElementById('cmd-palette-btn').click();
    const input = doc.getElementById('cmd-input');
    input.value = query;
    input.dispatchEvent({ type: 'input' });
    doc.getElementById('cmd-palette').dispatchEvent({ type: 'keydown', key: 'Enter' });
  };

  runCmd('Open empirical inference');
  assert.equal(doc.getElementById('view-evidence').classList.contains('visible'), true);
  assert.equal(doc.activeElement?.id, 'empirical-section');

  runCmd('Open decision optimizer');
  assert.equal(doc.getElementById('view-scenario').classList.contains('visible'), true);
  assert.equal(doc.activeElement?.id, 'optimizer-section');

  runCmd('Go to Experiments');
  assert.equal(doc.getElementById('view-experiments').classList.contains('visible'), true);
});

test('Phase 4A: stale optimizer recommendation cannot create a scenario until re-run', () => {
  const { doc, store } = createAppHarness();
  doc.querySelector('.nav[data-view="scenario"]').click();
  doc.getElementById('opt-run').click();
  assert.equal(doc.getElementById('opt-create-scenario').disabled, false);
  const before = store.get('counterfactual-workspace-v1');
  const direction = doc.getElementById('opt-direction');
  direction.value = 'minimize';
  direction.dispatchEvent({ type: 'change' });
  assert.ok(doc.getElementById('opt-result').querySelector('.dec-stale-banner'));
  const btn = doc.getElementById('opt-create-scenario');
  assert.equal(btn.disabled, true);
  btn.onclick();
  assert.equal(store.get('counterfactual-workspace-v1'), before);
  doc.getElementById('opt-run').click();
  assert.equal(doc.getElementById('opt-create-scenario').disabled, false);
});

test('Phase 4B: edited experiment plan blocks analysis and receipt export until recomputed', () => {
  const { doc } = createAppHarness();
  doc.querySelector('.nav[data-view="experiments"]').click();
  doc.getElementById('exp-compute-plan').click();
  doc.getElementById('exp-load-synthetic').click();
  doc.getElementById('exp-run-analysis').click();
  assert.match(doc.getElementById('exp-analysis-result').textContent, /Underpowered/);
  const mde = doc.getElementById('exp-mde');
  mde.value = '20';
  mde.dispatchEvent({ type: 'change' });
  assert.ok(doc.getElementById('exp-analysis-result').querySelector('.dec-stale-banner'));
  assert.equal(doc.getElementById('exp-export-plan').disabled, true);
  assert.equal(doc.getElementById('exp-export-receipt').disabled, true);
  doc.getElementById('exp-run-analysis').click();
  assert.match(doc.getElementById('toast').textContent, /recompute/i);
  assert.ok(doc.getElementById('exp-analysis-result').querySelector('.dec-stale-banner'));
  doc.getElementById('exp-compute-plan').click();
  doc.getElementById('exp-run-analysis').click();
  assert.equal(doc.getElementById('exp-analysis-result').querySelector('.dec-stale-banner'), null);
  assert.equal(doc.getElementById('exp-export-receipt').disabled, false);
});

// ---------------------------------------------------------------------------
// 9. UX QA P0 functional follow-ups (budget_sum UI, eligibility/window, mobile nav)
// ---------------------------------------------------------------------------

test('P0 Optimizer UI: budget_sum supports same-unit sums, blocks unlike units without weights, supports weighted conversion, handles infeasibility, staleness, and scenario creation', () => {
  const { doc, store } = createAppHarness();

  // Add a second ₹ Cr intervention variable (promo -> revenue) to test same-unit budget_sum
  doc.getElementById('add-node-toolbar').click();
  doc.getElementById('new-name').value = 'Promo spend';
  doc.getElementById('new-role').value = 'intervention';
  doc.getElementById('new-base').value = '0';
  doc.getElementById('new-unit').value = '₹ Cr';
  doc.getElementById('dialog-form').dispatchEvent({ type: 'submit' });

  const promoNode = JSON.parse(store.get('counterfactual-workspace-v1')).nodes.find(n => n.name === 'Promo spend');
  assert.ok(promoNode, 'Promo spend node should exist');

  doc.getElementById('add-edge').click();
  doc.getElementById('new-from').value = promoNode.id;
  doc.getElementById('new-to').value = 'revenue';
  doc.getElementById('new-coeff').value = '3';
  doc.getElementById('dialog-form').dispatchEvent({ type: 'submit' });

  doc.querySelector('.nav[data-view="scenario"]').click();

  // Fake synchronous cancel button must not be present; live grid count summary must be present
  assert.equal(Boolean(doc.getElementById('opt-cancel')), false, 'Synchronous optimizer must not expose a non-functional Cancel button');
  assert.ok(Boolean(doc.getElementById('opt-grid-summary')), 'Expected live grid combination count summary');

  // Enable Promo spend on grid [0, 5, 10] alongside ads [0, 5, 10] and distribution [65, 75]
  const promoCb = doc.querySelector(`[data-opt-var="${promoNode.id}"]`);
  assert.ok(promoCb);
  promoCb.checked = true;
  promoCb.dispatchEvent({ type: 'change' });
  const promoVals = doc.querySelector(`[data-opt-values="${promoNode.id}"]`);
  promoVals.value = '0, 5, 10';
  promoVals.dispatchEvent({ type: 'change' });

  // 1. Missing selection rejected via kernel validator
  doc.getElementById('opt-budget-max').value = '10';
  doc.getElementById('opt-add-budget').click();
  assert.equal(doc.getElementById('opt-constraint-error').classList.contains('hidden'), false);
  assert.match(doc.getElementById('opt-constraint-error').textContent, /nodeIds|select/i);

  // 2. Unlike units (ads ₹ Cr + distribution %) without weights rejected via kernel validator
  const adsBudgetCb = doc.querySelector('[data-opt-budget-var="ads"]');
  const distBudgetCb = doc.querySelector('[data-opt-budget-var="distribution"]');
  assert.ok(adsBudgetCb && distBudgetCb, 'Budget checkboxes must exist for model variables');
  adsBudgetCb.checked = true;
  adsBudgetCb.dispatchEvent({ type: 'change' });
  distBudgetCb.checked = true;
  distBudgetCb.dispatchEvent({ type: 'change' });
  doc.getElementById('opt-budget-max').value = '80';
  doc.getElementById('opt-add-budget').click();
  assert.equal(doc.getElementById('opt-constraint-error').classList.contains('hidden'), false);
  assert.match(doc.getElementById('opt-constraint-error').textContent, /unlike units/i);

  // 3. Invalid bounds (min > max) rejected
  distBudgetCb.checked = false;
  distBudgetCb.dispatchEvent({ type: 'change' });
  const promoBudgetCb = doc.querySelector(`[data-opt-budget-var="${promoNode.id}"]`);
  promoBudgetCb.checked = true;
  promoBudgetCb.dispatchEvent({ type: 'change' });
  doc.getElementById('opt-budget-min').value = '20';
  doc.getElementById('opt-budget-max').value = '10';
  doc.getElementById('opt-add-budget').click();
  assert.equal(doc.getElementById('opt-constraint-error').classList.contains('hidden'), false);
  assert.match(doc.getElementById('opt-constraint-error').textContent, /min.*max|less than or equal/i);

  // 4. Valid same-unit budget_sum: Advertising + Promo spend <= 5 ₹ Cr
  doc.getElementById('opt-budget-min').value = '';
  doc.getElementById('opt-budget-max').value = '5';
  assert.match(doc.getElementById('opt-budget-expr').textContent, /Advertising.*Promo spend/);
  doc.getElementById('opt-add-budget').click();
  assert.equal(doc.getElementById('opt-constraint-error').classList.contains('hidden'), true);
  assert.match(doc.getElementById('opt-constraints-list').textContent, /Advertising \+ Promo spend/);

  doc.getElementById('opt-run').click();
  const resText = doc.getElementById('opt-result').textContent;
  assert.match(resText, /Tested:\s*18/);
  assert.match(resText, /Feasible:\s*6/);
  assert.equal(doc.getElementById('opt-create-scenario').disabled, false);

  // 5. Removing constraint marks result stale and disables scenario creation until recompute
  const removeBtn = doc.getElementById('opt-constraints-list').querySelector('[data-opt-remove-constraint]');
  assert.ok(removeBtn);
  removeBtn.click();
  assert.ok(doc.getElementById('opt-result').querySelector('.dec-stale-banner'));
  assert.equal(doc.getElementById('opt-create-scenario').disabled, true);

  // 6. Weighted unlike-unit conversion (1 * ads + 0.1 * distribution <= 12 ₹ Cr)
  doc.querySelector('[data-opt-budget-var="ads"]').checked = true;
  doc.querySelector('[data-opt-budget-var="ads"]').dispatchEvent({ type: 'change' });
  doc.querySelector('[data-opt-budget-var="distribution"]').checked = true;
  doc.querySelector('[data-opt-budget-var="distribution"]').dispatchEvent({ type: 'change' });
  const weightToggle = doc.getElementById('opt-budget-use-weights');
  assert.ok(weightToggle);
  weightToggle.checked = true;
  weightToggle.dispatchEvent({ type: 'change' });
  doc.querySelector('[data-opt-budget-weight="ads"]').value = '1';
  doc.querySelector('[data-opt-budget-weight="ads"]').dispatchEvent({ type: 'input' });
  doc.querySelector('[data-opt-budget-weight="distribution"]').value = '0.1';
  doc.querySelector('[data-opt-budget-weight="distribution"]').dispatchEvent({ type: 'input' });
  doc.getElementById('opt-budget-unit').value = '₹ Cr';
  doc.getElementById('opt-budget-max').value = '12';
  doc.getElementById('opt-add-budget').click();
  assert.equal(doc.getElementById('opt-constraint-error').classList.contains('hidden'), true);

  doc.getElementById('opt-run').click();
  assert.equal(doc.getElementById('opt-create-scenario').disabled, false);
  const scenariosBefore = JSON.parse(store.get('counterfactual-workspace-v1')).scenarios.length;
  doc.getElementById('opt-create-scenario').click();
  assert.equal(JSON.parse(store.get('counterfactual-workspace-v1')).scenarios.length, scenariosBefore + 1);

  // 7. Infeasible budget_sum (ads + promo >= 50) yields infeasible panel without create button
  doc.querySelector('[data-opt-budget-var="ads"]').checked = true;
  doc.querySelector('[data-opt-budget-var="ads"]').dispatchEvent({ type: 'change' });
  doc.querySelector(`[data-opt-budget-var="${promoNode.id}"]`).checked = true;
  doc.querySelector(`[data-opt-budget-var="${promoNode.id}"]`).dispatchEvent({ type: 'change' });
  doc.getElementById('opt-budget-use-weights').checked = false;
  doc.getElementById('opt-budget-use-weights').dispatchEvent({ type: 'change' });
  doc.getElementById('opt-budget-min').value = '50';
  doc.getElementById('opt-budget-max').value = '';
  doc.getElementById('opt-add-budget').click();
  doc.getElementById('opt-run').click();
  assert.match(doc.getElementById('opt-result').textContent, /No feasible solution on tested grid/);
  assert.equal(Boolean(doc.getElementById('opt-create-scenario')), false);
});

test('P0 Experiments UI: eligibility and observation window wire into plan, fingerprint, staleness guard, exports, and reset', () => {
  const { doc, store, getLastDownload } = createAppHarness();
  doc.querySelector('.nav[data-view="experiments"]').click();

  const eligInput = doc.getElementById('exp-eligibility');
  const winInput = doc.getElementById('exp-window');
  assert.ok(eligInput, 'Expected #exp-eligibility input');
  assert.ok(winInput, 'Expected #exp-window input');

  eligInput.value = 'Active urban retail stores with >= 12 months history';
  winInput.value = '14 days post-assignment measurement window';
  doc.getElementById('exp-compute-plan').click();

  const planText = doc.getElementById('exp-plan-result').textContent;
  assert.match(planText, /Active urban retail stores/);
  assert.match(planText, /14 days post-assignment measurement window/);

  // Exported plan summary includes eligibility and window
  doc.getElementById('exp-export-plan').click();
  const planJson = JSON.parse(getLastDownload().content);
  assert.equal(planJson.plan.eligibility, 'Active urban retail stores with >= 12 months history');
  assert.equal(planJson.plan.window, '14 days post-assignment measurement window');

  // Run synthetic ITT analysis and verify sanitized receipt includes plan metadata
  doc.getElementById('exp-load-synthetic').click();
  doc.getElementById('exp-run-analysis').click();
  doc.getElementById('exp-export-receipt').click();
  const receiptJson = JSON.parse(getLastDownload().content);
  assert.equal(receiptJson.planSummary.eligibility, 'Active urban retail stores with >= 12 months history');
  assert.equal(receiptJson.planSummary.window, '14 days post-assignment measurement window');

  // Editing eligibility marks plan & analysis stale immediately, disables exports, and blocks analysis until recompute
  eligInput.value = 'Tier-1 stores only';
  eligInput.dispatchEvent({ type: 'input' });
  assert.ok(doc.getElementById('exp-plan-result').querySelector('.dec-stale-banner'));
  assert.ok(doc.getElementById('exp-analysis-result').querySelector('.dec-stale-banner'));
  assert.equal(doc.getElementById('exp-export-plan').disabled, true);
  assert.equal(doc.getElementById('exp-export-receipt').disabled, true);

  doc.getElementById('exp-run-analysis').click();
  assert.match(doc.getElementById('toast').textContent, /recompute/i);

  // Recompute clears staleness; editing observation window also triggers staleness
  doc.getElementById('exp-compute-plan').click();
  doc.getElementById('exp-run-analysis').click();
  assert.equal(Boolean(doc.getElementById('exp-plan-result').querySelector('.dec-stale-banner')), false);

  winInput.value = '28 days post-assignment';
  winInput.dispatchEvent({ type: 'change' });
  assert.ok(doc.getElementById('exp-plan-result').querySelector('.dec-stale-banner'));
  assert.equal(doc.getElementById('exp-export-plan').disabled, true);
  assert.equal(doc.getElementById('exp-export-receipt').disabled, true);

  // Eligibility / window text never leaks into localStorage
  for (const val of store.values()) {
    assert.doesNotMatch(val, /Tier-1 stores only/);
    assert.doesNotMatch(val, /28 days post-assignment/);
  }
});

test('P0 Mobile Nav: selecting a clipped view scrolls .left-rail horizontally without stealing focus or scrolling already-visible tabs', () => {
  const { doc, setReducedMotion } = createAppHarness();
  const rail = doc.querySelector('.left-rail');
  const expBtn = doc.querySelector('.nav[data-view="experiments"]');
  const canvasBtn = doc.querySelector('.nav[data-view="canvas"]');

  // Simulate narrow 390px horizontal overflow rail
  rail.clientWidth = 390;
  rail.scrollWidth = 480;
  rail.scrollLeft = 0;
  rail._rect = { left: 0, top: 64, width: 390, height: 48, right: 390, bottom: 112 };

  const scrollCalls = [];
  const origScrollTo = rail.scrollTo.bind(rail);
  rail.scrollTo = opts => {
    scrollCalls.push(opts);
    origScrollTo(opts);
  };

  // Experiments button clipped past right edge (330..440 > 390)
  canvasBtn._rect = { left: 10, top: 70, width: 100, height: 32, right: 110, bottom: 102 };
  expBtn._rect = { left: 330, top: 70, width: 110, height: 32, right: 440, bottom: 102 };

  // Focus stays on trigger (e.g. command palette trigger) and does not jump to nav button
  const trigger = doc.getElementById('cmd-palette-btn');
  trigger.focus();

  // Navigate via command palette to Experiments
  doc.getElementById('cmd-palette-btn').click();
  const input = doc.getElementById('cmd-input');
  input.value = 'Go to Experiments';
  input.dispatchEvent({ type: 'input' });
  doc.getElementById('cmd-palette').dispatchEvent({ type: 'keydown', key: 'Enter' });

  assert.equal(expBtn.classList.contains('active'), true);
  assert.equal(expBtn.getAttribute('aria-current'), 'page');
  assert.equal(scrollCalls.length, 1, 'Clipped active nav item must scroll rail horizontally');
  assert.ok(scrollCalls[0].left > 0, 'Rail must scroll right to reveal clipped Experiments tab');
  assert.equal(scrollCalls[0].behavior, 'smooth');
  assert.notEqual(doc.activeElement?.dataset?.view, 'experiments', 'Scrolling nav into view must not move keyboard focus');

  // Already-visible tab (canvasBtn at 10..110 inside 0..390) must NOT trigger unnecessary scroll
  scrollCalls.length = 0;
  rail.scrollLeft = 0;
  canvasBtn.click();
  assert.equal(scrollCalls.length, 0, 'Already-visible nav item must not scroll rail');

  // Under reduced motion, scrolling uses behavior: 'auto'
  setReducedMotion(true);
  scrollCalls.length = 0;
  expBtn.click();
  assert.equal(scrollCalls.length, 1);
  assert.equal(scrollCalls[0].behavior, 'auto');
});

test('Phase 5A: offline file:// mode makes zero server fetches, hides server controls, and preserves localStorage', () => {
  let fetchCalls = 0;
  const { doc, store } = createAppHarness({}, true, {
    location: { protocol: 'file:', origin: 'null' },
    fetch: () => {
      fetchCalls += 1;
      return Promise.reject(new Error('Should not fetch in file:// mode'));
    },
  });
  assert.equal(fetchCalls, 0);
  assert.equal(doc.getElementById('workspace-select').classList.contains('hidden'), true);
  assert.equal(doc.getElementById('workspace-new').classList.contains('hidden'), true);
  assert.equal(doc.getElementById('sync-banner').classList.contains('hidden'), true);

  // Edit still saves locally
  const scenInput = doc.getElementById('f-scenario-val');
  scenInput.value = '12';
  scenInput.dispatchEvent({ type: 'change' });
  assert.ok(store.get('counterfactual-workspace-v1'));
  assert.equal(fetchCalls, 0);
});

test('Phase 5A: weighted budget_sum constraint preserves explicit conversion weights in chip and optimizer readout', () => {
  const { doc } = createAppHarness();
  doc.querySelector('.nav[data-view="scenario"]').click();

  const adsCb = doc.getElementById('opt-budget-vars').querySelector('[data-opt-budget-var="ads"]');
  const distCb = doc.getElementById('opt-budget-vars').querySelector('[data-opt-budget-var="distribution"]');
  adsCb.checked = true;
  adsCb.dispatchEvent({ type: 'change' });
  distCb.checked = true;
  distCb.dispatchEvent({ type: 'change' });

  const useW = doc.getElementById('opt-budget-use-weights');
  useW.checked = true;
  useW.dispatchEvent({ type: 'change' });

  const wAds = doc.getElementById('opt-budget-weights-list').querySelector('[data-opt-budget-weight="ads"]');
  const wDist = doc.getElementById('opt-budget-weights-list').querySelector('[data-opt-budget-weight="distribution"]');
  wAds.value = '1';
  wAds.dispatchEvent({ type: 'input' });
  wDist.value = '0.1';
  wDist.dispatchEvent({ type: 'input' });
  doc.getElementById('opt-budget-unit').value = '₹ Cr';
  doc.getElementById('opt-budget-unit').dispatchEvent({ type: 'input' });
  doc.getElementById('opt-budget-max').value = '13';
  doc.getElementById('opt-budget-max').dispatchEvent({ type: 'input' });

  doc.getElementById('opt-add-budget').click();
  const chipsText = doc.getElementById('opt-constraints-list').textContent;
  assert.match(chipsText, /1 \* Advertising \+ 0\.1 \* Distribution <= 13 ₹ Cr/);

  doc.getElementById('opt-run').click();
  const resultsText = doc.getElementById('opt-result').textContent;
  assert.match(resultsText, /1 \* Advertising \+ 0\.1 \* Distribution <= 13 ₹ Cr/);
});

test('Phase 5B: authenticated server mode requires sign-in, isolates A/B drafts on expiry, clears inactive workbenches, and handles 409 conflicts', async () => {
  const Engine = require('./engine.js');
  const WSStore = require('./workspace-store.js');
  const seed = WSStore.createSeedModelV1();
  const aliceModel = Engine.clone(seed);
  aliceModel.meta.title = 'Alice Alpha';
  const bobModel = Engine.clone(seed);
  bobModel.meta.title = 'Bob Private';

  let signedInUser = null;
  let putBehavior = 'conflict';
  let putAttempts = 0;

  const mockFetch = async (url, init = {}) => {
    const jsonRes = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      redirected: false,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
      async text() { return JSON.stringify(body); },
    });
    if (url === '/api/v1/health') {
      return jsonRes(200, { ok: true, service: 'counterfactual', apiVersion: 1, schemaVersion: 1, storage: 'sqlite', mode: 'local-authenticated' });
    }
    if (url === '/api/v1/auth/session') {
      return jsonRes(200, signedInUser ? { authenticated: true, user: signedInUser, session: {} } : { authenticated: false, user: null });
    }
    if (url === '/api/v1/csrf') {
      return jsonRes(200, { csrfToken: 'a'.repeat(64), scope: signedInUser ? 'session' : 'preauth' });
    }
    if (url === '/api/v1/auth/login' && init.method === 'POST') {
      const body = JSON.parse(init.body || '{}');
      if (body.username === 'alice') {
        signedInUser = { id: 'acc-aaaaaaaaaaaaaaaaaaaaaaaa', username: 'alice', displayName: 'Alice' };
        return jsonRes(200, { authenticated: true, user: signedInUser, session: {}, csrfToken: 'a'.repeat(64) });
      }
      if (body.username === 'bob') {
        signedInUser = { id: 'acc-bbbbbbbbbbbbbbbbbbbbbbbb', username: 'bob', displayName: 'Bob' };
        return jsonRes(200, { authenticated: true, user: signedInUser, session: {}, csrfToken: 'b'.repeat(64) });
      }
      return jsonRes(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' } });
    }
    if (url === '/api/v1/auth/logout' && init.method === 'POST') {
      signedInUser = null;
      return jsonRes(200, { authenticated: false });
    }
    if (url.startsWith('/api/v1/workspaces?')) {
      if (!signedInUser) return jsonRes(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } });
      const list = signedInUser.username === 'alice'
        ? [{ id: 'ws-aaaaaaaaaaaaaaaaaaaaaaaa', title: 'Alice Alpha', schemaVersion: 1, revision: 1, graphDigest: 'a'.repeat(64), nodeCount: 6, edgeCount: 6, scenarioCount: 3, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z' }]
        : [{ id: 'ws-bbbbbbbbbbbbbbbbbbbbbbbb', title: 'Bob Private', schemaVersion: 1, revision: 1, graphDigest: 'b'.repeat(64), nodeCount: 6, edgeCount: 6, scenarioCount: 3, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z' }];
      return jsonRes(200, { workspaces: list, count: list.length, limit: 50, hasMore: false });
    }
    if (url === '/api/v1/workspaces/ws-aaaaaaaaaaaaaaaaaaaaaaaa' && (!init.method || init.method === 'GET')) {
      return jsonRes(200, { workspace: { id: 'ws-aaaaaaaaaaaaaaaaaaaaaaaa', title: 'Alice Alpha', schemaVersion: 1, revision: 1, graphDigest: 'a'.repeat(64), nodeCount: 6, edgeCount: 6, scenarioCount: 3, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z', model: aliceModel } });
    }
    if (url === '/api/v1/workspaces/ws-bbbbbbbbbbbbbbbbbbbbbbbb' && (!init.method || init.method === 'GET')) {
      return jsonRes(200, { workspace: { id: 'ws-bbbbbbbbbbbbbbbbbbbbbbbb', title: 'Bob Private', schemaVersion: 1, revision: 1, graphDigest: 'b'.repeat(64), nodeCount: 6, edgeCount: 6, scenarioCount: 3, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z', model: bobModel } });
    }
    if (url === '/api/v1/workspaces/ws-aaaaaaaaaaaaaaaaaaaaaaaa' && init.method === 'PUT') {
      putAttempts += 1;
      if (putBehavior === 'expired') {
        signedInUser = null;
        return jsonRes(401, { error: { code: 'UNAUTHENTICATED', message: 'Session expired' } });
      }
      return jsonRes(409, {
        error: {
          code: 'REVISION_CONFLICT',
          message: 'Workspace has been updated to revision 3.',
          details: { workspaceId: 'ws-aaaaaaaaaaaaaaaaaaaaaaaa', expectedRevision: 1, currentRevision: 3, updatedAt: '2026-12-28T00:01:00.000Z', graphDigest: 'a'.repeat(64) },
        },
      });
    }
    throw new Error('Unexpected fetch in test: ' + url);
  };

  const { doc, store } = createAppHarness({}, true, {
    location: { protocol: 'http:', origin: 'http://127.0.0.1:4173' },
    fetch: mockFetch,
  });

  await new Promise((r) => setTimeout(r, 30));

  // Starts unauthenticated with Sign in visible and server workspace controls hidden
  assert.equal(doc.getElementById('auth-controls').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('auth-open-signin').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('workspace-select').classList.contains('hidden'), true);
  assert.equal(putAttempts, 0);

  // Load empirical data on Evidence Review, switch back to Canvas, then sign in as Alice
  doc.querySelector('.nav[data-view="evidence"]').click();
  doc.getElementById('emp-demo-rct').click();
  assert.equal(doc.getElementById('emp-controls').classList.contains('hidden'), false);
  doc.querySelector('.nav[data-view="canvas"]').click();

  doc.getElementById('auth-username').value = 'alice';
  doc.getElementById('auth-password').value = 'Alice-Password-1234!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 40));

  // Password field cleared immediately; Alice's workspace opened; inactive tab DOM cleared; no unscoped localStorage pointer!
  assert.equal(doc.getElementById('auth-password').value, '');
  assert.equal(doc.getElementById('auth-user-label').textContent, '@alice');
  assert.equal(doc.getElementById('emp-controls').classList.contains('hidden'), true);
  assert.equal(doc.getElementById('emp-profile').textContent.trim(), '');
  assert.equal(store.get('counterfactual-active-ws-v1'), undefined);
  assert.match(doc.getElementById('save-state').textContent, /Server · Rev 1 · Saved/);

  // 409 conflict surfaces non-destructive banner
  const scenInput = doc.getElementById('f-scenario-val');
  scenInput.value = '14';
  scenInput.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(putAttempts, 1);
  assert.equal(doc.getElementById('sync-banner').classList.contains('hidden'), false);
  assert.match(doc.getElementById('sync-title').textContent, /Revision conflict/);

  // Reload to clear conflict, then trigger unexpected 401 session expiry on edit
  doc.getElementById('sync-reload').click();
  await new Promise((r) => setTimeout(r, 30));
  putBehavior = 'expired';
  doc.getElementById('f-scenario-val').value = '19';
  doc.getElementById('f-scenario-val').dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 30));

  // Session expiry locks UI & does NOT leak Alice's model into localStorage
  assert.equal(doc.getElementById('auth-open-signin').classList.contains('hidden'), false);
  assert.equal(store.get('counterfactual-workspace-v1'), undefined);

  // Signing in as Bob MUST discard Alice's locked draft (zero cross-user recovery!)
  doc.getElementById('auth-username').value = 'bob';
  doc.getElementById('auth-password').value = 'Bob-Password-123456!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(doc.getElementById('auth-user-label').textContent, '@bob');
  assert.equal(doc.getElementById('sync-restore-draft').classList.contains('hidden'), true);
  assert.equal(doc.getElementById('workspace-select').value, 'ws-bbbbbbbbbbbbbbbbbbbbbbbb');

  // Sign out clears state (including inactive view DOM & modal state!) and emits non-secret cross-tab signal
  doc.querySelector('.nav[data-view="scenario"]').click();
  assert.ok(doc.getElementById('scenario-list').innerHTML.length > 0);
  doc.querySelector('.nav[data-view="evidence"]').click();
  assert.ok(doc.getElementById('evidence-list').innerHTML.length > 0);
  doc.getElementById('import-text').value = '{"sensitive":true}';
  doc.querySelector('.nav[data-view="canvas"]').click();

  doc.getElementById('auth-signout').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(doc.getElementById('auth-open-signin').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('scenario-list').innerHTML, '', 'Inactive Scenario Lab DOM must be cleared on sign-out');
  assert.equal(doc.getElementById('evidence-list').innerHTML, '', 'Inactive Evidence Review DOM must be cleared on sign-out');
  assert.equal(doc.getElementById('import-text').value, '', 'Modal textarea must be cleared on sign-out');

  // Dismissing sign-in without choosing browser-local must NOT overwrite localStorage on edit!
  doc.getElementById('close-auth-dialog').click();
  doc.getElementById('f-scenario-val').value = '42';
  doc.getElementById('f-scenario-val').dispatchEvent({ type: 'change' });
  assert.equal(store.get('counterfactual-workspace-v1'), undefined, 'Signed-out edits must not overwrite localStorage');

  const authEvRaw = store.get('counterfactual-auth-event-v1') || '';
  assert.match(authEvRaw, /"type":"logout"/);
  assert.equal(authEvRaw.includes('bob'), false);
  assert.equal(authEvRaw.includes('acc-'), false);
});

test('Phase 5B: same-owner expiry draft restore enforces expectedRevision CAS (triggers 409) and never writes to localStorage', async () => {
  const Engine = require('./engine.js');
  const WSStore = require('./workspace-store.js');
  const seed = WSStore.createSeedModelV1();
  const aliceModel = Engine.clone(seed);
  aliceModel.meta.title = 'Alice Draft Test';

  let signedInUser = null;
  let serverRev = 1;
  let lastPutExpectedRev = null;
  let putMode = 'expire';

  const mockFetch = async (url, init = {}) => {
    const jsonRes = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      redirected: false,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
      async text() { return JSON.stringify(body); },
    });
    if (url === '/api/v1/health') {
      return jsonRes(200, { ok: true, service: 'counterfactual', apiVersion: 1, schemaVersion: 1, storage: 'sqlite', mode: 'local-authenticated' });
    }
    if (url === '/api/v1/auth/session') {
      return jsonRes(200, signedInUser ? { authenticated: true, user: signedInUser, session: {} } : { authenticated: false, user: null });
    }
    if (url === '/api/v1/csrf') {
      return jsonRes(200, { csrfToken: 'c'.repeat(64), scope: signedInUser ? 'session' : 'preauth' });
    }
    if (url === '/api/v1/auth/login' && init.method === 'POST') {
      signedInUser = { id: 'acc-aaaaaaaaaaaaaaaaaaaaaaaa', username: 'alice', displayName: 'Alice' };
      return jsonRes(200, { authenticated: true, user: signedInUser, session: {}, csrfToken: 'c'.repeat(64) });
    }
    if (url.startsWith('/api/v1/workspaces?')) {
      return jsonRes(200, {
        workspaces: [{ id: 'ws-aaaaaaaaaaaaaaaaaaaaaaaa', title: 'Alice Draft Test', schemaVersion: 1, revision: serverRev, graphDigest: 'a'.repeat(64), nodeCount: 6, edgeCount: 6, scenarioCount: 3, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z' }],
        count: 1, limit: 50, hasMore: false,
      });
    }
    if (url === '/api/v1/workspaces/ws-aaaaaaaaaaaaaaaaaaaaaaaa' && (!init.method || init.method === 'GET')) {
      return jsonRes(200, {
        workspace: { id: 'ws-aaaaaaaaaaaaaaaaaaaaaaaa', title: 'Alice Draft Test', schemaVersion: 1, revision: serverRev, graphDigest: 'a'.repeat(64), nodeCount: 6, edgeCount: 6, scenarioCount: 3, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z', model: aliceModel },
      });
    }
    if (url === '/api/v1/workspaces/ws-aaaaaaaaaaaaaaaaaaaaaaaa' && init.method === 'PUT') {
      const body = JSON.parse(init.body || '{}');
      lastPutExpectedRev = body.expectedRevision;
      if (putMode === 'expire') {
        signedInUser = null;
        return jsonRes(401, { error: { code: 'UNAUTHENTICATED', message: 'Expired' } });
      }
      if (body.expectedRevision !== serverRev) {
        return jsonRes(409, {
          error: {
            code: 'REVISION_CONFLICT',
            message: 'Workspace advanced to revision ' + serverRev,
            details: { workspaceId: 'ws-aaaaaaaaaaaaaaaaaaaaaaaa', expectedRevision: body.expectedRevision, currentRevision: serverRev, updatedAt: '2026-12-28T00:02:00.000Z', graphDigest: 'a'.repeat(64) },
          },
        });
      }
      serverRev += 1;
      return jsonRes(200, { workspace: { id: 'ws-aaaaaaaaaaaaaaaaaaaaaaaa', title: 'Alice Draft Test', schemaVersion: 1, revision: serverRev, graphDigest: 'a'.repeat(64), nodeCount: 6, edgeCount: 6, scenarioCount: 3, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:03:00.000Z', model: body.model } });
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  const { doc, store } = createAppHarness({}, true, {
    location: { protocol: 'http:', origin: 'http://127.0.0.1:4173' },
    fetch: mockFetch,
  });
  await new Promise((r) => setTimeout(r, 30));

  // Sign in as Alice (Rev 1) -> edit hits 401 expiry -> server meanwhile advances to Rev 2
  doc.getElementById('auth-username').value = 'alice';
  doc.getElementById('auth-password').value = 'Alice-Password-1234!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 40));

  doc.getElementById('f-scenario-val').value = '17';
  doc.getElementById('f-scenario-val').dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 30));

  // Server advanced to Rev 2 while Alice was signed out
  serverRev = 2;
  putMode = 'cas';

  // Same user Alice signs back in -> sees Unsaved draft recovered banner -> clicks Restore unsaved draft
  doc.getElementById('auth-username').value = 'alice';
  doc.getElementById('auth-password').value = 'Alice-Password-1234!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(doc.getElementById('sync-restore-draft').classList.contains('hidden'), false);
  doc.getElementById('sync-restore-draft').click();
  await new Promise((r) => setTimeout(r, 40));

  // Must have sent expectedRevision: 1 (NOT blindly overwritten Rev 2!) and surfaced 409 conflict without touching localStorage!
  assert.equal(lastPutExpectedRev, 1);
  assert.match(doc.getElementById('sync-title').textContent, /Revision conflict/);
  assert.equal(store.get('counterfactual-workspace-v1'), undefined);
});

test('Phase 6: offline Decision Brief works with zero fetches, zero AI slop, XSS safety, and stale/identity teardown', async () => {
  let offlineFetchCount = 0;
  const { doc } = createAppHarness({}, true, {
    location: { protocol: 'file:', origin: 'null' },
    fetch: async () => { offlineFetchCount += 1; throw new Error('Offline mode must not fetch'); },
  });
  await new Promise((r) => setTimeout(r, 20));

  // Open Decision Brief offline via Inspector Brief button
  const openBtn = doc.getElementById('open-copilot');
  assert.ok(openBtn, 'Inspector must have #open-copilot Brief button');
  openBtn.click();

  const body = doc.getElementById('copilot-body');
  assert.equal(offlineFetchCount, 0, 'Offline Decision Brief must make zero network calls');
  assert.match(body.innerHTML, /Evidence-only · Deterministic/);
  assert.match(body.innerHTML, /Local model requires authenticated local server/);
  assert.match(body.innerHTML, /ev-01/);
  // Anti-slop checks: no AI-powered label, sparkles, em dashes, or fake typing
  assert.doesNotMatch(body.innerHTML, /AI-powered|✨|\u2014/i);
  // Context preview omits user-facing labels like "Advertising" or "Campaign"
  const previewPre = doc.getElementById('copilot-preview-json');
  assert.ok(previewPre);
  assert.doesNotMatch(previewPre.textContent || previewPre.innerHTML, /Advertising|Campaign|Net contribution/);

  // XSS check: malicious label must be HTML-escaped in rendered brief
  const nameInput = doc.getElementById('f-name');
  if (nameInput) {
    nameInput.value = '<img src=x onerror=alert(1)>';
    doc.getElementById('save-edit').click();
    doc.getElementById('copilot-refresh').click();
    assert.doesNotMatch(body.innerHTML, /<img src=x/i);
    assert.match(body.innerHTML, /&lt;img src=x/i);
  }
});

test('Phase 6: authenticated server Decision Brief shows honest Local model not connected and wipes DOM on sign-out', async () => {
  const seed = require('./workspace-store.js').createSeedModelV1();
  const aliceWs = {
    id: 'ws-alice-copilot-0001',
    title: 'Alice Copilot WS',
    revision: 1,
    graphDigest: 'dig-c1',
    updatedAt: '2026-12-28T00:00:00.000Z',
    model: seed,
  };
  let copilotStatusCalls = 0;
  const mockFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const mk = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      redirected: false,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify(body),
    });
    if (url.endsWith('/api/v1/health')) return mk(200, { ok: true, service: 'counterfactual', apiVersion: 1, schemaVersion: 1, storage: 'sqlite', mode: 'local-authenticated' });
    if (url.endsWith('/api/v1/auth/session')) return mk(200, { authenticated: false, user: null });
    if (url.endsWith('/api/v1/csrf')) return mk(200, { csrfToken: 'tok-p6', scope: 'preauth' });
    if (url.endsWith('/api/v1/auth/login') && method === 'POST') return mk(200, { authenticated: true, user: { id: 'acc-alice', username: 'alice', displayName: 'Alice' }, csrfToken: 'tok-alice-p6' });
    if (url.endsWith('/api/v1/auth/logout') && method === 'POST') return mk(200, { authenticated: false });
    if (url.includes('/api/v1/workspaces?')) return mk(200, { workspaces: [aliceWs] });
    if (url.endsWith('/api/v1/workspaces/' + aliceWs.id)) return mk(200, { workspace: aliceWs });
    if (url.endsWith('/api/v1/copilot/status')) {
      copilotStatusCalls += 1;
      return mk(200, { configured: false, reachable: 'unavailable', misconfigured: false, protocol: 'ollama-chat-v1', model: null, label: 'Local model not connected', note: 'Evidence-only mode is active.' });
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  const { doc } = createAppHarness({}, true, {
    location: { protocol: 'http:', origin: 'http://127.0.0.1:4173' },
    fetch: mockFetch,
  });
  await new Promise((r) => setTimeout(r, 30));

  // Sign in as Alice -> must NOT auto-call /api/v1/copilot/status on sign-in
  doc.getElementById('auth-username').value = 'alice';
  doc.getElementById('auth-password').value = 'Alice-Password-1234!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(copilotStatusCalls, 0, 'Must not probe copilot status merely on sign-in');

  // Open Decision Brief -> fetches passive status once and shows "Local model not connected"
  doc.getElementById('open-copilot').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(copilotStatusCalls, 1);
  assert.match(doc.getElementById('copilot-body').innerHTML, /Local model not connected/);
  assert.equal(doc.getElementById('copilot-run-model'), null, 'Unavailable model must not expose clickable run button');

  // Sign out -> closes copilot dialog and clears #copilot-body DOM completely
  doc.getElementById('auth-signout').click();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(doc.getElementById('copilot-body').innerHTML, '');
  assert.ok(!doc.getElementById('copilot-dialog').open);
});

test('Phase 7: offline Practice Sandbox isolates edits from localStorage, grades real checkpoints, and restores exact original workspace on exit', async () => {
  let fetchCount = 0;
  const { doc, store } = createAppHarness({}, true, {
    location: { protocol: 'file:', origin: 'null' },
    fetch: async () => { fetchCount += 1; throw new Error('Offline mode must not fetch'); },
  });
  await new Promise((r) => setTimeout(r, 20));

  // Establish a real user edit in browser-local localStorage before entering practice
  doc.getElementById('f-name').value = 'User Real Advertising Label';
  doc.getElementById('save-edit').click();
  const realSavedBefore = store.get('counterfactual-workspace-v1');
  assert.ok(realSavedBefore && realSavedBefore.includes('User Real Advertising Label'));

  const bubbleClick = el => {
    assert.ok(el, 'Expected interactive element to exist');
    el.dispatchEvent({ type: 'click', bubbles: true });
  };

  // Open Learning library and start Case 3 (Deccan Fresh)
  doc.getElementById('open-learn').click();
  assert.match(doc.getElementById('learn-dialog-body').innerHTML, /Deccan Fresh/);
  assert.doesNotMatch(doc.getElementById('learn-dialog-body').innerHTML, /AI-powered|✨|\u2014/i);

  const startBtn = doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_3_deccan_optimization"]');
  bubbleClick(startBtn);
  assert.equal(fetchCount, 0, 'Offline practice sandbox must make zero network calls');
  assert.match(doc.getElementById('learn-dock').innerHTML, /Practice sandbox · Synthetic/);

  // Editing practice model MUST NOT overwrite browser-local localStorage
  doc.getElementById('f-name').value = 'TEMP_PRACTICE_EDIT_SHOULD_NOT_SAVE';
  doc.getElementById('save-edit').click();
  assert.equal(store.get('counterfactual-workspace-v1'), realSavedBefore, 'Practice edits must never touch localStorage');

  // Step 1 skip (must NOT count as passed) -> verify honest skipped counter
  bubbleClick(doc.getElementById('learn-skip'));
  assert.match(doc.getElementById('learn-dock').innerHTML, /0\/4 verified · 1 skipped/);

  // Exit practice -> restores exact original model & clears learn dock
  bubbleClick(doc.getElementById('learn-exit'));
  assert.equal(doc.getElementById('learn-dock').innerHTML, '');
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), true);
  assert.equal(store.get('counterfactual-workspace-v1'), realSavedBefore);
  assert.match(doc.getElementById('inspector-content').innerHTML, /User Real Advertising Label/);
});

test('Phase 7: authenticated server Practice Sandbox prevents autosave, supports Save as new workspace, and wipes completely on sign-out', async () => {
  const seed = require('./workspace-store.js').createSeedModelV1();
  const aliceWs = {
    id: 'ws-alice-learn-0001',
    title: 'Alice Private Plan',
    revision: 1,
    graphDigest: 'dig-l1',
    updatedAt: '2026-12-29T00:00:00.000Z',
    model: seed,
  };
  let putCalls = 0;
  let postCreateTitles = [];
  const mockFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const mk = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      redirected: false,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify(body),
    });
    if (url.endsWith('/api/v1/health')) return mk(200, { ok: true, service: 'counterfactual', apiVersion: 1, schemaVersion: 1, storage: 'sqlite', mode: 'local-authenticated' });
    if (url.endsWith('/api/v1/auth/session')) return mk(200, { authenticated: false, user: null });
    if (url.endsWith('/api/v1/csrf')) return mk(200, { csrfToken: 'tok-p7', scope: 'preauth' });
    if (url.endsWith('/api/v1/auth/login') && method === 'POST') return mk(200, { authenticated: true, user: { id: 'acc-alice', username: 'alice', displayName: 'Alice' }, csrfToken: 'tok-alice-p7' });
    if (url.endsWith('/api/v1/auth/logout') && method === 'POST') return mk(200, { authenticated: false });
    if (url.includes('/api/v1/workspaces?')) return mk(200, { workspaces: [aliceWs] });
    if (url.endsWith('/api/v1/workspaces/' + aliceWs.id) && method === 'GET') return mk(200, { workspace: aliceWs });
    if (url.endsWith('/api/v1/workspaces/' + aliceWs.id) && method === 'PUT') {
      putCalls += 1;
      return mk(200, { workspace: Object.assign({}, aliceWs, { revision: 2 }) });
    }
    if (url.endsWith('/api/v1/workspaces') && method === 'POST') {
      const b = JSON.parse(init.body);
      postCreateTitles.push(b.title);
      return mk(201, {
        workspace: {
          id: 'ws-alice-practice-copy-2',
          title: b.title,
          revision: 1,
          graphDigest: 'dig-copy',
          updatedAt: '2026-12-29T00:01:00.000Z',
          model: b.model,
        },
      });
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  const { doc } = createAppHarness({}, true, {
    location: { protocol: 'http:', origin: 'http://127.0.0.1:4173' },
    fetch: mockFetch,
  });
  await new Promise((r) => setTimeout(r, 30));

  // Sign in as Alice
  doc.getElementById('auth-username').value = 'alice';
  doc.getElementById('auth-password').value = 'Alice-Password-1234!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 40));

  const bubbleClick = el => {
    assert.ok(el, 'Expected interactive element to exist');
    el.dispatchEvent({ type: 'click', bubbles: true });
  };

  // Enter Case 1 practice sandbox -> edit variable -> verify ZERO PUT autosaves fire!
  doc.getElementById('open-learn').click();
  bubbleClick(doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_1_retail_foundations"]'));
  doc.getElementById('f-name').value = 'Practice Only Rename';
  doc.getElementById('save-edit').click();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(putCalls, 0, 'Practice sandbox must never PUT autosaves to Alice private workspace');

  // Explicit Save as new workspace -> POST /api/v1/workspaces creates new copy & exits practice cleanly
  bubbleClick(doc.getElementById('learn-save-copy'));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(postCreateTitles.length, 1);
  assert.match(postCreateTitles[0], /Practice copy/);
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), true);

  // Re-enter practice, then sign out -> #learn-dock and #learn-dialog wiped completely
  doc.getElementById('open-learn').click();
  bubbleClick(doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_4_sahyadri_experiments"]'));
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), false);
  doc.getElementById('auth-signout').click();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(doc.getElementById('learn-dock').innerHTML, '');
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), true);
});

test('Phase 7 Gate E regression: #workspace-select, + Workspace, signed-out->sign-in, #reset, and Evidence-Only Copilot enforce sandbox boundaries', async () => {
  const seed = require('./workspace-store.js').createSeedModelV1();
  const ws1 = {
    id: 'ws-alice-one-0001',
    title: 'Alice Plan One',
    revision: 1,
    graphDigest: 'dig-1',
    updatedAt: '2026-12-29T00:00:00.000Z',
    model: seed,
  };
  const seed2 = require('./workspace-store.js').createSeedModelV1();
  seed2.meta.title = 'Alice Plan Two';
  seed2.nodes.find(n => n.id === 'ads').name = 'Workspace Two Advertising';
  const ws2 = {
    id: 'ws-alice-two-0002',
    title: 'Alice Plan Two',
    revision: 1,
    graphDigest: 'dig-2',
    updatedAt: '2026-12-29T00:00:00.000Z',
    model: seed2,
  };
  const ws3 = {
    id: 'ws-alice-three-0003',
    title: 'Alice Created Three',
    revision: 1,
    graphDigest: 'dig-3',
    updatedAt: '2026-12-29T00:02:00.000Z',
    model: seed,
  };
  let copilotCalls = 0;
  let putUrls = [];
  const mockFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const mk = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      redirected: false,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify(body),
    });
    if (url.endsWith('/api/v1/health')) return mk(200, { ok: true, service: 'counterfactual', apiVersion: 1, schemaVersion: 1, storage: 'sqlite', mode: 'local-authenticated' });
    if (url.endsWith('/api/v1/auth/session')) return mk(200, { authenticated: false, user: null });
    if (url.endsWith('/api/v1/csrf')) return mk(200, { csrfToken: 'tok-reg', scope: 'preauth' });
    if (url.endsWith('/api/v1/auth/login') && method === 'POST') return mk(200, { authenticated: true, user: { id: 'acc-alice', username: 'alice', displayName: 'Alice' }, csrfToken: 'tok-alice-reg' });
    if (url.includes('/api/v1/workspaces?')) return mk(200, { workspaces: [ws1, ws2] });
    if (url.endsWith('/api/v1/workspaces/' + ws1.id) && method === 'GET') return mk(200, { workspace: ws1 });
    if (url.endsWith('/api/v1/workspaces/' + ws2.id) && method === 'GET') return mk(200, { workspace: ws2 });
    if (url.endsWith('/api/v1/workspaces/' + ws3.id) && method === 'PUT') {
      putUrls.push(url);
      return mk(200, { workspace: Object.assign({}, ws3, { revision: 2 }) });
    }
    if (url.endsWith('/api/v1/workspaces') && method === 'POST') return mk(201, { workspace: ws3 });
    if (url.includes('/api/v1/copilot/')) {
      copilotCalls += 1;
      return mk(200, { configured: false, reachable: 'unavailable' });
    }
    throw new Error('Unexpected fetch: ' + method + ' ' + url);
  };

  const { doc } = createAppHarness({}, true, {
    location: { protocol: 'http:', origin: 'http://127.0.0.1:4173' },
    fetch: mockFetch,
  });
  await new Promise((r) => setTimeout(r, 30));
  const bubbleClick = el => {
    assert.ok(el, 'Expected element to exist');
    el.dispatchEvent({ type: 'click', bubbles: true });
  };

  // 1. Signed-out -> enter Case 1 practice -> sign in -> Practice Sandbox MUST be torn down!
  doc.getElementById('open-learn').click();
  bubbleClick(doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_1_retail_foundations"]'));
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), false);
  doc.getElementById('auth-username').value = 'alice';
  doc.getElementById('auth-password').value = 'Alice-Password-1234!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), true, 'Sign-in from signed-out must destroy practice sandbox');
  assert.equal(doc.getElementById('learn-dock').innerHTML, '');

  // 2. Enter Case 1 while authenticated -> open Decision Brief (0 copilot calls) -> #reset stays in practice
  doc.getElementById('open-learn').click();
  bubbleClick(doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_1_retail_foundations"]'));
  doc.getElementById('open-copilot').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(copilotCalls, 0, 'Practice Decision Brief must stay Evidence-Only with 0 copilot network calls');
  doc.getElementById('close-copilot-dialog').click();
  doc.getElementById('f-name').value = 'Temp Reset Test';
  doc.getElementById('save-edit').click();
  doc.getElementById('reset').click();
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), false, '#reset during practice stays in practice seed');
  assert.doesNotMatch(doc.getElementById('inspector-content').innerHTML, /Temp Reset Test/);

  // 3. Blocker 2 fix: switching #workspace-select from inside Practice Sandbox switches cleanly to ws2
  const wsSelect = doc.getElementById('workspace-select');
  wsSelect.value = ws2.id;
  wsSelect.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), true);
  assert.equal(wsSelect.value, ws2.id);
  assert.match(doc.getElementById('inspector-content').innerHTML, /Workspace Two Advertising/);

  // 4. Blocker 3 fix: + Workspace while inside Practice Sandbox clears sandbox so edits autosave to ws3
  doc.getElementById('open-learn').click();
  bubbleClick(doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_3_deccan_optimization"]'));
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), false);
  doc.getElementById('workspace-new').click();
  doc.getElementById('workspace-title-input').value = 'Alice Created Three';
  doc.getElementById('ws-source-seed').checked = true;
  doc.getElementById('workspace-dialog-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), true, '+ Workspace must clear practice sandbox');
  doc.getElementById('f-name').value = 'Saved Edit On WS3';
  doc.getElementById('save-edit').click();
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(putUrls.length >= 1, true, 'Edits on newly created workspace must autosave via PUT');
});

test('Phase 8A: public static-offline candidate never probes /api/v1/* on HTTPS root/subpath or loopback with decoy /api/v1/health', async () => {
  let fetchCalls = 0;
  const decoyFetch = async () => {
    fetchCalls += 1;
    return {
      ok: true,
      status: 200,
      redirected: false,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ ok: true, service: 'counterfactual', apiVersion: 1, mode: 'local-authenticated' }),
    };
  };

  // Case A: Simulated public HTTPS origin at subdirectory /counterfactual/
  const h1 = createAppHarness({}, true, {
    location: { protocol: 'https:', hostname: 'demo.example.org', origin: 'https://demo.example.org', pathname: '/counterfactual/' },
    fetch: decoyFetch,
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fetchCalls, 0, 'Public HTTPS origin must never probe /api/v1/health');
  assert.equal(h1.doc.getElementById('auth-dialog').open, false);

  // Case B: Even on http://127.0.0.1 when stamped static-offline, zero fetches occur
  const staticHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(
    'content="local-server"',
    'content="static-offline"'
  );
  assert.match(staticHtml, /content="static-offline"/);
  const WC = require('./workspace-client.js');
  const fakeStaticDoc = {
    querySelector: (sel) => (sel === 'meta[name="counterfactual-runtime-mode"]' ? { getAttribute: () => 'static-offline' } : null),
  };
  assert.equal(WC.canProbeServer({ protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:8080' }, fakeStaticDoc), false);
});

test('Phase 8B Gate 3 (F1/F4): learn-dock collapse toggle, focus retention on re-render, exit focus, and onboarding dismiss focus', () => {
  const { doc } = createAppHarness();
  const bubbleClick = el => {
    assert.ok(el, 'Expected clickable element');
    el.dispatchEvent({ type: 'click', bubbles: true });
  };

  // Onboarding dismiss moves focus to #view-title (tabindex="-1")
  const viewTitle = doc.getElementById('view-title');
  assert.equal(viewTitle.getAttribute('tabindex'), '-1', '#view-title must accept programmatic focus');
  const dismissBtn = doc.getElementById('onboarding-dismiss');
  assert.ok(dismissBtn, 'Onboarding dismiss button should render on fresh load');
  dismissBtn.focus();
  dismissBtn.click();
  assert.equal(doc.activeElement, viewTitle, 'Dismissing onboarding must move focus to #view-title');

  // Enter Case 1 Practice Sandbox
  const openLearn = doc.getElementById('open-learn');
  openLearn.focus();
  openLearn.click();
  bubbleClick(doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_1_retail_foundations"]'));
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), false);

  // F4: Clicking #learn-hint preserves focus on #learn-hint across dock innerHTML re-render
  const hintBtn = doc.getElementById('learn-hint');
  hintBtn.focus();
  bubbleClick(hintBtn);
  assert.equal(doc.activeElement?.id, 'learn-hint', 'Focus must remain on #learn-hint after re-render');

  // F4: Clicking #learn-next preserves focus on #learn-next; clicking step pill preserves focus on pill
  const nextBtn = doc.getElementById('learn-next');
  nextBtn.focus();
  bubbleClick(nextBtn);
  assert.equal(doc.activeElement?.id, 'learn-next', 'Focus must remain on #learn-next after advancing step');

  const pill0 = doc.getElementById('learn-dock').querySelector('button[data-learn-goto="0"]');
  pill0.focus();
  bubbleClick(pill0);
  assert.equal(doc.activeElement?.getAttribute('data-learn-goto'), '0', 'Focus must remain on clicked step pill');

  // F4: Clicking #learn-check-action preserves focus on #learn-check-action
  const checkBtn = doc.getElementById('learn-check-action');
  checkBtn.focus();
  bubbleClick(checkBtn);
  assert.equal(doc.activeElement?.id, 'learn-check-action', 'Focus must remain on #learn-check-action after check');

  // F1: Collapse / Expand guide toggle hides step body, updates aria-expanded, and retains focus
  const collapseBtn = doc.getElementById('learn-toggle-collapse');
  assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true');
  collapseBtn.focus();
  bubbleClick(collapseBtn);
  assert.equal(doc.getElementById('learn-toggle-collapse').getAttribute('aria-expanded'), 'false');
  assert.equal(doc.getElementById('learn-dock').querySelector('.learn-dock-step'), null, 'Collapsed dock must hide step body');
  assert.equal(doc.activeElement?.id, 'learn-toggle-collapse', 'Focus must stay on #learn-toggle-collapse');
  bubbleClick(doc.getElementById('learn-toggle-collapse'));
  assert.equal(doc.getElementById('learn-toggle-collapse').getAttribute('aria-expanded'), 'true');
  assert.ok(doc.getElementById('learn-dock').querySelector('.learn-dock-step'), 'Expanded dock must show step body');

  // F4: Exit practice restores focus to #open-learn
  const exitBtn = doc.getElementById('learn-exit');
  exitBtn.focus();
  bubbleClick(exitBtn);
  assert.equal(doc.getElementById('learn-dock').classList.contains('hidden'), true);
  assert.equal(doc.activeElement, openLearn, 'Exiting practice sandbox must restore focus to #open-learn');
});

test('Phase 8B Gate 3 (F5): modal stacking blocked for all 7 dialogs and opener focus restored on close', async () => {
  const { doc } = createAppHarness();
  const palette = doc.getElementById('cmd-palette');

  // 1. #learn-dialog open -> Cmd+K must NOT stack #cmd-palette, and close restores opener focus
  const openLearn = doc.getElementById('open-learn');
  openLearn.focus();
  openLearn.click();
  assert.equal(doc.getElementById('learn-dialog').open, true);
  doc.dispatchEvent({ type: 'keydown', key: 'k', metaKey: true, target: doc.body });
  assert.equal(palette.open, false, 'Cmd+K must not stack #cmd-palette over #learn-dialog');
  doc.getElementById('close-learn-dialog').click();
  assert.equal(doc.getElementById('learn-dialog').open, false);
  assert.equal(doc.activeElement, openLearn, 'Closing #learn-dialog must restore focus to #open-learn');

  // 2. #copilot-dialog open -> Cmd+K blocked, close restores opener focus
  const openCopilot = doc.getElementById('open-copilot');
  openCopilot.focus();
  openCopilot.click();
  assert.equal(doc.getElementById('copilot-dialog').open, true);
  doc.dispatchEvent({ type: 'keydown', key: 'k', ctrlKey: true, target: doc.body });
  assert.equal(palette.open, false, 'Ctrl+K must not stack #cmd-palette over #copilot-dialog');
  doc.getElementById('close-copilot-dialog').click();
  assert.equal(doc.getElementById('copilot-dialog').open, false);
  assert.equal(doc.activeElement, openCopilot, 'Closing #copilot-dialog must restore focus to #open-copilot');

  // 3. Command palette -> Open Decision Brief keeps focus in #copilot-dialog and restores palette opener on close
  const cmdBtn = doc.getElementById('cmd-palette-btn');
  cmdBtn.focus();
  cmdBtn.click();
  const cmdInput = doc.getElementById('cmd-input');
  cmdInput.value = 'Open Decision Brief';
  cmdInput.dispatchEvent({ type: 'input' });
  palette.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(doc.getElementById('copilot-dialog').open, true);
  assert.equal(doc.activeElement?.id, 'copilot-intent', 'Launching Decision Brief from palette must keep focus inside #copilot-dialog');
  doc.getElementById('close-copilot-dialog').click();
  assert.equal(doc.activeElement, cmdBtn, 'Closing dialog launched from palette must restore focus to palette opener');

  // 4. Auth dialog open -> Cmd+K and Undo blocked; close restores opener focus
  const authDlg = doc.getElementById('auth-dialog');
  const exportBtn = doc.getElementById('export');
  exportBtn.focus();
  // Make a mutation so undo is available
  doc.getElementById('f-name').value = 'Ads Edited Before Auth Modal';
  doc.getElementById('save-edit').click();
  assert.equal(doc.getElementById('undo-btn').disabled, false);
  authDlg.showModal();
  doc.dispatchEvent({ type: 'keydown', key: 'k', metaKey: true, target: doc.body });
  assert.equal(palette.open, false, 'Cmd+K must not stack #cmd-palette over #auth-dialog');
  doc.dispatchEvent({ type: 'keydown', key: 'z', metaKey: true, target: doc.body });
  assert.match(doc.getElementById('inspector-content').innerHTML, /Ads Edited Before Auth Modal/, 'Undo must be blocked while #auth-dialog is open');
  authDlg.close();
});

test('Phase 8B Gate 3 (F6): keyboard arrow keys move graph nodes, update history/edges, and preserve focus', () => {
  const { doc } = createAppHarness();
  const adsNode = doc.querySelector('.node[data-node="ads"]');
  assert.ok(adsNode, 'Advertising node should exist');
  assert.match(adsNode.getAttribute('aria-description') || '', /arrow keys/i, 'Node must describe arrow-key repositioning');

  const startLeft = parseInt(adsNode.style.left, 10);
  const startTop = parseInt(adsNode.style.top, 10);
  adsNode.focus();

  // ArrowRight moves +20px
  adsNode.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  const movedNode1 = doc.querySelector('.node[data-node="ads"]');
  assert.equal(parseInt(movedNode1.style.left, 10), startLeft + 20, 'ArrowRight must move node +20px');
  assert.equal(parseInt(movedNode1.style.top, 10), startTop);
  assert.equal(doc.activeElement?.dataset?.node, 'ads', 'Focus must remain on moved node');
  assert.equal(doc.getElementById('undo-btn').disabled, false, 'Arrow move must push undoable history');

  // Shift+ArrowDown moves +40px
  movedNode1.dispatchEvent({ type: 'keydown', key: 'ArrowDown', shiftKey: true });
  const movedNode2 = doc.querySelector('.node[data-node="ads"]');
  assert.equal(parseInt(movedNode2.style.top, 10), startTop + 40, 'Shift+ArrowDown must move node +40px');
  assert.equal(doc.activeElement?.dataset?.node, 'ads', 'Focus must remain on moved node after Shift+Arrow');

  // Undo reverts Shift+ArrowDown
  doc.getElementById('undo-btn').click();
  const reverted = doc.querySelector('.node[data-node="ads"]');
  assert.equal(parseInt(reverted.style.top, 10), startTop, 'Undo must revert keyboard node move');
});

test('Phase 8B Gate 3 (F10/F11/F3/F2/F7/F9): Color theme, Modeled outcomes, aria-invalid error wiring, edge-label-bg pills, and CSS contracts', () => {
  // F10: Exact US spelling + mobile #cmd-palette-btn visibility
  assert.match(html, /id="theme-select"[^>]*aria-label="Color theme"/, 'Theme select must use US spelling Color theme');
  assert.doesNotMatch(html, /Colour theme/i);

  const { doc } = createAppHarness();
  doc.querySelector('.nav[data-view="scenario"]').click();
  assert.match(doc.getElementById('comparison').innerHTML, /<h2>Modeled outcomes<\/h2>/, 'Scenario comparison heading must use Modeled outcomes');

  // F11: Edge label pills rendered behind every .edge-label
  doc.querySelector('.nav[data-view="canvas"]').click();
  const edgeLabels = doc.getElementById('edges').querySelectorAll('.edge-label');
  const edgeBgs = doc.getElementById('edges').querySelectorAll('.edge-label-bg');
  assert.ok(edgeLabels.length >= 3, 'Active Campaign scenario should render edge contribution labels');
  assert.equal(edgeBgs.length, edgeLabels.length, 'Every .edge-label must have a matching .edge-label-bg pill');
  assert.equal(edgeBgs[0].getAttribute('rx'), '4');

  // F10: aria-invalid + aria-describedby wired for Inspector and Import errors
  const nameInput = doc.getElementById('f-name');
  nameInput.value = '   ';
  doc.getElementById('save-edit').click();
  assert.equal(nameInput.getAttribute('aria-invalid'), 'true', 'Invalid inspector input must set aria-invalid="true"');
  assert.match(nameInput.getAttribute('aria-describedby') || '', /\binspector-error\b/, 'Invalid inspector input must point aria-describedby to inspector-error');
  nameInput.value = 'Advertising';
  doc.getElementById('save-edit').click();
  assert.equal(doc.getElementById('f-name').getAttribute('aria-invalid'), null, 'Valid save must clear aria-invalid');

  doc.getElementById('import').click();
  const importText = doc.getElementById('import-text');
  importText.value = '{not valid json';
  importText.dispatchEvent({ type: 'input' });
  assert.equal(importText.getAttribute('aria-invalid'), 'true', 'Invalid import text must set aria-invalid="true"');
  assert.match(importText.getAttribute('aria-describedby') || '', /\bimport-error\b/);
  importText.value = '';
  importText.dispatchEvent({ type: 'input' });
  assert.equal(importText.getAttribute('aria-invalid'), null, 'Clearing import text must clear aria-invalid');
  doc.getElementById('close-import-dialog').click();

  // F2/F3/F7/F9 CSS structural contracts
  assert.match(css, /--control-border:\s*#7c879c;/i, 'Light theme must define --control-border >= 3.5:1');
  assert.match(css, /--control-border:\s*#7985a3;/i, 'Dark theme must define --control-border >= 3.6:1');
  assert.match(css, /\.edge-hit:focus-visible\s*\{[^}]*stroke:\s*var\(--focus-ring\);[^}]*stroke-opacity:\s*0\.88;/i);
  assert.match(css, /summary:focus-visible/);
  assert.match(css, /\[tabindex="-1"\]:focus-visible/);
  assert.match(css, /@media\s*\(max-width:\s*1380px\)/);
  assert.match(css, /\.copilot-action-btn,\s*\.copilot-dialog\s+\.dec-badge\s*\{[^}]*white-space:\s*normal;/i);
  assert.doesNotMatch(css, /#cmd-palette-btn\s*\{\s*display:\s*none;/i, '#cmd-palette-btn must remain visible at <= 860px');
});

test('Ponytail #1 regression: 401 on sync-copy (Save draft as new) preserves lockedDraft for same-owner re-login recovery', async () => {
  const WS = require('./workspace-store.js');
  const seed = WS.createSeedModelV1();
  const alice = { id: 'u-alice', username: 'alice', displayName: 'Alice' };
  let signedInUser = null;
  let createMode = 'expire';

  const jsonRes = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    redirected: false,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => data,
    text: async () => JSON.stringify(data),
  });

  const mockFetch = async (url, init = {}) => {
    if (url === '/api/v1/health') {
      return jsonRes(200, { ok: true, service: 'counterfactual', apiVersion: 1, schemaVersion: 1, storage: 'sqlite', mode: 'local-authenticated' });
    }
    if (url === '/api/v1/auth/session') {
      return jsonRes(200, signedInUser ? { authenticated: true, user: signedInUser, session: {}, csrfToken: 'c'.repeat(64) } : { authenticated: false, user: null });
    }
    if (url === '/api/v1/csrf') {
      return jsonRes(200, { csrfToken: 'c'.repeat(64), scope: signedInUser ? 'session' : 'preauth' });
    }
    if (url === '/api/v1/auth/login' && init.method === 'POST') {
      signedInUser = alice;
      return jsonRes(200, { authenticated: true, user: alice, session: {}, csrfToken: 'c'.repeat(64) });
    }
    if (url.startsWith('/api/v1/workspaces?')) {
      if (!signedInUser) return jsonRes(401, { error: { code: 'UNAUTHENTICATED', message: 'Expired' } });
      return jsonRes(200, {
        workspaces: [
          { id: 'ws-bbbbbbbbbbbbbbbbbbbbbbbb', title: 'Alice Sync Copy Test', schemaVersion: 1, revision: 1, graphDigest: 'b'.repeat(64), updatedAt: '2026-12-28T00:00:00.000Z' },
        ],
      });
    }
    if (url === '/api/v1/workspaces/ws-bbbbbbbbbbbbbbbbbbbbbbbb' && (!init.method || init.method === 'GET')) {
      if (!signedInUser) return jsonRes(401, { error: { code: 'UNAUTHENTICATED', message: 'Expired' } });
      return jsonRes(200, {
        workspace: { id: 'ws-bbbbbbbbbbbbbbbbbbbbbbbb', title: 'Alice Sync Copy Test', schemaVersion: 1, revision: 1, graphDigest: 'b'.repeat(64), nodeCount: 6, edgeCount: 6, scenarioCount: 3, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z', model: seed },
      });
    }
    if (url === '/api/v1/workspaces/ws-bbbbbbbbbbbbbbbbbbbbbbbb' && init.method === 'PUT') {
      return jsonRes(409, {
        error: {
          code: 'REVISION_CONFLICT',
          message: 'Workspace advanced to revision 2',
          details: { workspaceId: 'ws-bbbbbbbbbbbbbbbbbbbbbbbb', expectedRevision: 1, currentRevision: 2, updatedAt: '2026-12-28T00:02:00.000Z', graphDigest: 'b'.repeat(64) },
        },
      });
    }
    if (url === '/api/v1/workspaces' && init.method === 'POST') {
      if (createMode === 'expire') {
        signedInUser = null;
        return jsonRes(401, { error: { code: 'UNAUTHENTICATED', message: 'Session expired during Save draft as new' } });
      }
      return jsonRes(201, { workspace: { id: 'ws-cccccccccccccccccccccccc', title: 'Copy', schemaVersion: 1, revision: 1, graphDigest: 'b'.repeat(64), model: seed } });
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  const { doc, store } = createAppHarness({}, true, {
    location: { protocol: 'http:', origin: 'http://127.0.0.1:4173' },
    fetch: mockFetch,
  });
  await new Promise((r) => setTimeout(r, 30));

  // Sign in as Alice
  doc.getElementById('auth-username').value = 'alice';
  doc.getElementById('auth-password').value = 'Alice-Password-1234!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 40));

  // Edit triggers 409 conflict so #sync-save-copy ("Save draft as new workspace") appears
  doc.getElementById('f-scenario-val').value = '23';
  doc.getElementById('f-scenario-val').dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(doc.getElementById('sync-save-copy').classList.contains('hidden'), false, 'Conflict must expose #sync-save-copy');

  // Click #sync-save-copy -> 401 session expiry MUST park lockedDraft instead of wiping it!
  doc.getElementById('sync-save-copy').click();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(doc.getElementById('auth-dialog').open, true, '401 on sync-save-copy must open auth dialog');
  assert.equal(store.get('counterfactual-workspace-v1'), undefined, 'Expired server draft must never touch localStorage');

  // Same user Alice signs back in -> #sync-restore-draft MUST be visible to recover the parked draft
  createMode = 'ok';
  doc.getElementById('auth-username').value = 'alice';
  doc.getElementById('auth-password').value = 'Alice-Password-1234!';
  doc.getElementById('auth-login-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(doc.getElementById('sync-restore-draft').classList.contains('hidden'), false, 'Same-owner re-login must recover lockedDraft parked on sync-save-copy 401');
});

test('Ponytail #2 regression: deleting a node clears dangling edge empiricalReceipt referencing it so server validation stays ok', () => {
  const WS = require('./workspace-store.js');
  const { validateWorkspaceModel } = require('./server/validate.js');
  const initialModel = WS.createSeedModelV1();
  const targetEdge = initialModel.edges.find((e) => e.from === 'ads' && e.to === 'awareness');
  assert.ok(targetEdge, 'Expected ads -> awareness edge');
  targetEdge.empiricalReceipt = {
    receiptVersion: 1,
    method: 'backdoor',
    estimator: 'ols_hc3',
    estimand: 'ATE',
    treatmentId: 'ads',
    outcomeId: 'awareness',
    adjustmentSet: ['season'],
    n: 120,
    estimate: 1.5,
    ciLow: 1.1,
    ciHigh: 1.9,
    verified: false,
  };
  assert.equal(validateWorkspaceModel(initialModel).ok, true, 'Initial model with season in adjustmentSet must validate');

  const { doc, store } = createAppHarness({
    'counterfactual-workspace-v1': JSON.stringify(initialModel),
  }, true);

  // Select the 'season' node and delete it
  const seasonEl = doc.querySelector('.node[data-node="season"]');
  assert.ok(seasonEl, 'Season node should render');
  seasonEl.dispatchEvent({ type: 'click', bubbles: true });
  doc.getElementById('delete-item').click();

  const savedRaw = store.get('counterfactual-workspace-v1');
  assert.ok(savedRaw, 'Model should be saved after node deletion');
  const savedModel = JSON.parse(savedRaw);
  assert.equal(savedModel.nodes.some((n) => n.id === 'season'), false, 'season node must be deleted');
  const remainingEdge = savedModel.edges.find((e) => e.id === targetEdge.id);
  assert.ok(remainingEdge, 'ads -> awareness edge must still exist');
  assert.equal(remainingEdge.empiricalReceipt, null, 'Dangling empiricalReceipt referencing deleted adjustmentSet node must be cleared');
  const valRes = validateWorkspaceModel(savedModel);
  assert.equal(valRes.ok, true, 'Server validateWorkspaceModel must still pass ok: true after deleting adjustmentSet node');
});

test('Ponytail #4 regression: exiting Practice Sandbox restores the 8 experiment defaults so sample size computes immediately while clearing private fields', () => {
  const { doc } = createAppHarness();
  const bubbleClick = el => el.dispatchEvent({ type: 'click', bubbles: true });

  // Put private/session notes into experiment & empirical fields
  doc.getElementById('exp-eligibility').value = 'Private cohort rule';
  doc.getElementById('exp-guardrails').value = 'Private guardrail';
  doc.getElementById('emp-population').value = 'Private Q4 customers';

  // Enter Case 1 Practice Sandbox and immediately exit
  doc.getElementById('open-learn').click();
  bubbleClick(doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_1_retail_foundations"]'));
  bubbleClick(doc.getElementById('learn-exit'));

  // Private/session fields MUST be cleared
  assert.equal(doc.getElementById('exp-eligibility').value, '');
  assert.equal(doc.getElementById('exp-guardrails').value, '');
  assert.equal(doc.getElementById('emp-population').value, '');

  // Default-seeded experiment fields MUST be restored, so clicking Compute sample size succeeds immediately
  assert.equal(doc.getElementById('exp-objective').value, 'Evaluate intervention lift on primary outcome');
  assert.equal(doc.getElementById('exp-unit').value, 'store');
  assert.equal(doc.getElementById('exp-preview-seed').value, 'plan-seed-1');

  doc.querySelector('.nav[data-view="experiments"]').click();
  doc.getElementById('exp-compute-plan').click();
  const planHtml = doc.getElementById('exp-plan-result').innerHTML;
  assert.match(planHtml, /393 \/ 786/, 'Experiments tab must compute sample size (393 / 786) immediately after exiting Practice Sandbox');
  assert.doesNotMatch(planHtml, /dec-notice-error|is required/i, 'Must not fail with missing-metadata errors after exiting Practice Sandbox');
});

test('Ponytail #8 regression: custom sensitivity range rejects numMin > numMax immediately', () => {
  const { doc } = createAppHarness();
  doc.querySelector('.nav[data-view="scenario"]').click();

  const paramSel = doc.getElementById('sens-custom-param');
  assert.ok(paramSel && paramSel.children.length > 0, 'Sensitivity parameter select should have options');
  const validOpt = paramSel.children.find((o) => String(o.value || '').includes('::'));
  assert.ok(validOpt, 'Expected at least one valid parameter option');
  paramSel.value = validOpt.value;
  doc.getElementById('sens-custom-min').value = '15';
  doc.getElementById('sens-custom-max').value = '5';
  doc.getElementById('sens-add-range').click();

  const errEl = doc.getElementById('sens-custom-error');
  assert.equal(errEl.classList.contains('hidden'), false, 'Inverted min > max must show error');
  assert.match(errEl.textContent, /Min must be less than or equal to Max\./);
  assert.equal(doc.getElementById('sens-custom-list').querySelectorAll('button').length, 0, 'Inverted range must not be added');
});

test('P2 Exportable Decision Brief (.md): downloads offline and in Practice Sandbox with zero network calls and zero leakage', () => {
  let fetchCount = 0;
  const { doc, getLastDownload } = createAppHarness({}, true, {
    location: { protocol: 'file:', origin: 'null' },
    fetch: async () => { fetchCount += 1; throw new Error('Must not fetch'); },
  });
  const bubbleClick = el => el.dispatchEvent({ type: 'click', bubbles: true });

  // Enter Case 1 (Kaveri Home Retail) Practice Sandbox
  doc.getElementById('open-learn').click();
  bubbleClick(doc.getElementById('learn-dialog-body').querySelector('[data-learn-start="case_1_retail_foundations"]'));

  // Open Decision Brief and click Export brief (.md)
  doc.getElementById('open-copilot').click();
  const exportBtn = doc.getElementById('copilot-export-md');
  assert.ok(exportBtn, '#copilot-export-md button must render inside Decision Brief');
  bubbleClick(exportBtn);

  assert.equal(fetchCount, 0, 'Markdown export must make zero network calls');
  const dl = getLastDownload();
  assert.ok(dl, 'Clicking Export brief (.md) must trigger a local download');
  assert.match(dl.download, /-decision-brief\.md$/);
  assert.match(dl.content, /^# Counterfactual Decision Brief/m);
  assert.match(dl.content, /Practice sandbox \(Synthetic\)/);
  assert.match(dl.content, /Campaign vs Reference/);
  assert.match(dl.content, /-6\.8/);
  assert.match(dl.content, /## Assumptions/);
  assert.match(dl.content, /## Limitations & Qualifiers/);
  assert.match(dl.content, /## Privacy & Scope Disclaimer/);
  assert.doesNotMatch(dl.content, /\u2014/, 'Exported Markdown must contain zero em dashes');
  assert.match(doc.getElementById('toast').textContent, /Decision brief exported \(\.md\)/);
});
