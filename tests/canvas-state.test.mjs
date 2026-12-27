/*
    Issue #6: canvas-gauges 2.1.7 leaves canvas states on the context's save stack on
    every draw. Browsers keep them all (memory grows until the page is reloaded); a
    canvas backend with a stack limit loses the centre origin once it is reached, and
    the gauge draws a displaced square and freezes.
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCard, makeHass, sensor, canvasState, window, RADIAL } from "./helpers/env.mjs";

const LINEAR = { type: "linear-gauge", width: 120, height: 320, minValue: -500, maxValue: 500 };
const GAUGES = {
  radial: { ...RADIAL, minValue: -500, maxValue: 500, animation: false },
  "plate-mode radial": { ...RADIAL, minValue: -500, maxValue: 500, animation: false, animationTarget: "plate" },
  linear: { ...LINEAR, animation: false },
};
const valueAt = (i) => ((i * 37) % 1000) - 500;

async function setState(card, value) {
  card.hass = makeHass({ "sensor.a": sensor(value) });
  await card.updateComplete;
}

// The origin init() sets: the canvas centre, nothing else
function origin(gauge) {
  return [1, 0, 0, 1, gauge.canvas.drawX, gauge.canvas.drawY];
}

for (const [name, gauge] of Object.entries(GAUGES)) {
  test(`#6: a ${name} gauge leaves no canvas states behind`, async () => {
    const card = await makeCard({ gauge });
    for (let i = 0; i < 100; i++) await setState(card, valueAt(i));
    for (let i = 0; i < 1100; i++) {
      card._gauge.options.value = valueAt(i);
      card._gauge.draw();
    }
    const state = canvasState(card._gauge.canvas.context);
    assert.equal(state.depth, 1, "only init()'s base state is saved");
    assert.deepEqual(state.m, origin(card._gauge));
    card.remove();
  });

  test(`#6: every draw of a ${name} gauge starts as its first draw did`, async () => {
    // A plate-mode draw restores once more than it saves; removing the leftover states
    // without a spare made that restore pop a rotated mid-draw state
    const card = await makeCard({ gauge });
    const context = card._gauge.canvas.context;
    const draw = card._gauge.draw.bind(card._gauge);
    const starts = [];
    card._gauge.draw = () => {
      starts.push(JSON.stringify(canvasState(context)));
      return draw();
    };
    for (let i = 0; i < 20; i++) await setState(card, valueAt(i));
    assert.equal(starts.length >= 20, true);
    assert.equal(new Set(starts).size, 1, starts.find((s) => s !== starts[0]));
    card.remove();
  });
}

test("#6: a redraw (resize, pixel ratio change) leaves no canvas states behind", async () => {
  // The constructor binds the unwrapped draw for redraws
  const card = await makeCard({ gauge: GAUGES.linear });
  await setState(card, 10);
  card._gauge.update({});
  assert.equal(canvasState(card._gauge.canvas.context).depth, 1);
  await setState(card, 20);
  assert.equal(canvasState(card._gauge.canvas.context).depth, 1);
  card.remove();
});

test("#6: at a device pixel ratio of 2 the off-screen copy keeps no canvas states", async () => {
  const native = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
  Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
  try {
    const card = await makeCard({ gauge: GAUGES.radial });
    await setState(card, 1);
    const after = canvasState(card._gauge.canvas.contextClone).depth;
    for (let i = 0; i < 50; i++) await setState(card, valueAt(i));
    assert.equal(canvasState(card._gauge.canvas.contextClone).depth, after);
    assert.deepEqual(canvasState(card._gauge.canvas.context).m, origin(card._gauge), "no scale on the visible canvas");
    card.remove();
  } finally {
    if (native) Object.defineProperty(window, "devicePixelRatio", native);
    else delete window.devicePixelRatio;
  }
});

test("#6: an animated gauge leaves no canvas states behind", async () => {
  const card = await makeCard({ gauge: { ...RADIAL, animation: true, animationDuration: 60 } });
  const frames = { count: 0 };
  const context = card._gauge.canvas.context;
  const clear = context.clearRect;
  context.clearRect = (...args) => { frames.count++; return clear(...args); };
  for (const value of [90, 10, 70]) {
    await setState(card, value);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.equal(frames.count > 6, true, "animation frames were drawn");
  assert.equal(canvasState(context).depth, 1);
  assert.deepEqual(canvasState(context).m, origin(card._gauge));
  card.remove();
});
