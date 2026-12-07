// A pinch changes the text size (pinchZoom.js).
//   node --test src/lib/pinchZoom.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { installPinchZoom } from './pinchZoom.js';

// A stand-in for window: delivers events to the listeners, as a browser would.
function fakeWindow() {
  const listeners = {};
  return {
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
    removeEventListener: (type, fn) => (listeners[type] = (listeners[type] || []).filter((f) => f !== fn)),
    send(type, fields) {
      const e = { ...fields, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
      for (const fn of listeners[type] || []) fn(e);
      return e;
    },
  };
}
const wheel = (deltaY, more = {}) => ({ deltaY, deltaMode: 0, ctrlKey: true, altKey: false, shiftKey: false, timeStamp: 1000, ...more });

test("a touchpad's pinch: many small steps, one size for about 15%", () => {
  const win = fakeWindow();
  const steps = [];
  installPinchZoom((d) => steps.push(d), { target: win });
  // Out (bigger): Chrome sends about 100 × ln(scale) per step, negative.
  let t = 1000;
  for (let i = 0; i < 10; i++) win.send('wheel', wheel(-3, { timeStamp: (t += 16) }));
  assert.deepEqual(steps, [1, 1]);
  const e = win.send('wheel', wheel(-3, { timeStamp: (t += 16) }));
  assert.ok(e.prevented && e.stopped, "the page doesn't zoom and the editor doesn't scroll");
  // In (smaller), a moment later: a new pinch.
  steps.length = 0;
  t += 1000;
  for (let i = 0; i < 10; i++) win.send('wheel', wheel(3, { timeStamp: (t += 16) }));
  assert.deepEqual(steps, [-1, -1]);
});

test('Ctrl + a mouse wheel: one notch, one size (pixels or lines)', () => {
  const win = fakeWindow();
  const steps = [];
  installPinchZoom((d) => steps.push(d), { target: win });
  win.send('wheel', wheel(-100));
  win.send('wheel', wheel(100, { timeStamp: 1010 }));
  win.send('wheel', wheel(-3, { deltaMode: 1, timeStamp: 1020 }));
  assert.deepEqual(steps, [1, -1, 1]);
});

test('scrolling without Ctrl, or with Shift or Alt, is left alone', () => {
  const win = fakeWindow();
  const steps = [];
  installPinchZoom((d) => steps.push(d), { target: win });
  for (const more of [{ ctrlKey: false }, { shiftKey: true }, { altKey: true }]) {
    const e = win.send('wheel', wheel(-100, more));
    assert.equal(e.prevented, false);
  }
  assert.deepEqual(steps, []);
});

test("Safari's pinch (gesture events): a size for every 15% of scale", () => {
  const win = fakeWindow();
  const steps = [];
  installPinchZoom((d) => steps.push(d), { target: win });
  assert.ok(win.send('gesturestart', { scale: 1 }).prevented, "Safari doesn't zoom the page");
  for (const scale of [1.05, 1.1, 1.16, 1.25, 1.34, 1.2]) win.send('gesturechange', { scale });
  assert.deepEqual(steps, [1, 1]);
  win.send('gesturestart', { scale: 1 });
  for (const scale of [0.95, 0.86, 0.8, 0.74]) win.send('gesturechange', { scale });
  assert.deepEqual(steps, [1, 1, -1, -1]);
});

test('in the iPad app the page only keeps Ctrl + scrolling from scrolling the code', () => {
  const win = fakeWindow();
  const stop = installPinchZoom(null, { gestures: false, target: win });
  assert.ok(win.send('wheel', wheel(-100)).prevented);
  assert.equal(win.send('gesturestart', { scale: 1 }).prevented, false);
  stop();
  assert.equal(win.send('wheel', wheel(-100)).prevented, false);
});
