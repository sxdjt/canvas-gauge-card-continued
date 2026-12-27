/*
    Test environment: a jsdom window with the globals Lit and canvas-gauges need, a 2D
    canvas context stand-in that records calls, then the built bundle
    (.test-build/canvas-gauge-card.js, made by `npm test`) - the same code HA loads.
    See ../README.md. Never pass DOM nodes to assert.
*/

import { JSDOM } from "jsdom";

const dom = new JSDOM("<!DOCTYPE html><body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
const { window } = dom;

for (const key of [
  "window", "document", "HTMLElement", "HTMLCanvasElement", "customElements", "Document",
  "CSSStyleSheet", "Node", "Event", "CustomEvent", "KeyboardEvent", "MutationObserver",
  "localStorage", "requestAnimationFrame", "cancelAnimationFrame", "DOMParser",
]) {
  globalThis[key] = window[key];
}

// jsdom has no CSS.supports; answer for the color syntaxes the card checks.
const NAMED = new Set(["red", "green", "blue", "white", "black", "transparent", "orange", "yellow"]);
window.CSS = globalThis.CSS = {
  supports(property, value) {
    if (property !== "color" || typeof value !== "string") return false;
    const v = value.trim().toLowerCase();
    return /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(v)
      || /^rgba?\([^()]*\)$/.test(v)
      || /^hsla?\([^()]*\)$/.test(v)
      || /^var\(--[\w-]+\)$/.test(v)
      || NAMED.has(v);
  },
};

/*
    2D context stand-in. Every method records its name and arguments; gradients take
    color stops; measureText returns a width. Property writes are kept. Like a browser
    context it keeps a save/restore stack of the transform and a few style properties
    (restore() on an empty stack does nothing), and setting the canvas width or height
    resets it. canvasState(context) reads it.
*/
export const canvasCalls = [];
const STYLE = { strokeStyle: "#000000", fillStyle: "#000000", lineWidth: 1 };
const fresh = () => ({ m: [1, 0, 0, 1, 0, 0], ...STYLE });
const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const STATE_OPS = {
  save(c) { c.__stack.push({ ...c.__state }); },
  restore(c) { if (c.__stack.length) c.__state = c.__stack.pop(); },
  translate(c, x, y) { c.__state.m = multiply(c.__state.m, [1, 0, 0, 1, x, y]); },
  scale(c, x, y) { c.__state.m = multiply(c.__state.m, [x, 0, 0, y, 0, 0]); },
  rotate(c, a) { c.__state.m = multiply(c.__state.m, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]); },
  setTransform(c, ...m) { c.__state.m = m; },
};
function makeContext(canvas) {
  const target = {
    canvas,
    __state: fresh(),
    __stack: [],
    measureText: (text) => ({ width: String(text).length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    getImageData: () => ({ data: [] }),
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in STYLE) return obj.__state[prop];
      if (prop in obj) return obj[prop];
      return (...args) => {
        canvasCalls.push([prop, args]);
        STATE_OPS[prop]?.(obj, ...args);
      };
    },
    set(obj, prop, value) {
      if (prop in STYLE) obj.__state[prop] = value;
      else obj[prop] = value;
      return true;
    },
  });
}
window.HTMLCanvasElement.prototype.getContext = function () {
  this.__context ??= makeContext(this);
  return this.__context;
};
for (const key of ["width", "height"]) {
  const native = Object.getOwnPropertyDescriptor(window.HTMLCanvasElement.prototype, key);
  Object.defineProperty(window.HTMLCanvasElement.prototype, key, {
    configurable: true,
    get() { return native.get.call(this); },
    set(value) {
      native.set.call(this, value);
      if (this.__context) { this.__context.__state = fresh(); this.__context.__stack = []; }
    },
  });
}

// Stack depth, transform and style of a stand-in context
export function canvasState(context) {
  const { m, strokeStyle, lineWidth } = context.__state;
  return { depth: context.__stack.length, m: m.map((v) => Math.round(v * 1e9) / 1e9), strokeStyle, lineWidth };
}

const bundle = await import("../../.test-build/canvas-gauge-card.js");
export const { CanvasGaugeCard, hasConfigOrEntityChanged } = bundle;
export const CanvasGaugeCardEditor = window.customElements.get("canvas-gauge-card-editor");
export { window };

/* --- fixtures ----------------------------------------------------------------- */

export function sensor(state, attributes = {}) {
  return { state: String(state), attributes };
}

export function makeHass(states = {}) {
  return { states, language: "en", locale: { language: "en" } };
}

export const RADIAL = { type: "radial-gauge", width: 220, height: 220, minValue: 0, maxValue: 100 };

/*
    A card set up in HA's order: setConfig, hass, then connected. Resolves after Lit's
    first render and updated(). `events` records hass-more-info.
*/
export async function makeCard(config, hass = makeHass({ "sensor.a": sensor(42, { friendly_name: "A", unit_of_measurement: "%" }) })) {
  const card = document.createElement("canvas-gauge-card");
  card.events = [];
  card.setConfig({ entity: "sensor.a", gauge: { ...RADIAL }, ...config });
  card.hass = hass;
  document.body.appendChild(card);
  await card.updateComplete;
  card.shadowRoot.addEventListener("hass-more-info", (e) => card.events.push(e.detail));
  return card;
}

export function text(el) {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

export async function makeEditor(config, hass = makeHass({ "sensor.a": sensor(1) })) {
  const editor = document.createElement("canvas-gauge-card-editor");
  editor.hass = hass;
  editor.setConfig(config);
  editor.fired = [];
  editor.addEventListener("config-changed", (e) => editor.fired.push(e.detail.config));
  document.body.appendChild(editor);
  await editor.updateComplete;
  return editor;
}

// The ha-form the editor rendered, and a way to fire its value-changed.
export function form(editor) {
  return editor.shadowRoot.querySelector("ha-form");
}

export async function formChange(editor, value) {
  form(editor).dispatchEvent(new CustomEvent("value-changed", { detail: { value }, bubbles: true, composed: true }));
  await editor.updateComplete;
  return editor.fired.at(-1);
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
