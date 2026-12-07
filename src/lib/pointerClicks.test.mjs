// Double and triple clicks in the code editor on iPad (pointerClicks.js).
//   node --test src/lib/pointerClicks.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { countPointerClicks, editorTakesPointerDown } from './pointerClicks.js';

function fakeWindow() {
  const listeners = [];
  return {
    addEventListener: (type, fn) => type === 'pointerdown' && listeners.push(fn),
    removeEventListener: (type, fn) => listeners.splice(listeners.indexOf(fn), 1),
    // A pointerdown as WebKit and Chromium send it: detail 0 unless given.
    down(fields) {
      const e = { pointerType: 'mouse', isPrimary: true, button: 0, detail: 0, clientX: 100, clientY: 50, timeStamp: 0, ...fields };
      for (const fn of listeners) fn(e);
      return e.detail;
    },
  };
}

test('quick clicks in one place count 1, 2, 3, as mousedown counts them', () => {
  const win = fakeWindow();
  countPointerClicks(win);
  assert.deepEqual([0, 120, 240].map((t) => win.down({ timeStamp: t })), [1, 2, 3]);
});

test('a slow second click, or one somewhere else, starts again', () => {
  const win = fakeWindow();
  countPointerClicks(win);
  assert.equal(win.down({ timeStamp: 0 }), 1);
  assert.equal(win.down({ timeStamp: 700 }), 1);
  assert.equal(win.down({ timeStamp: 800, clientX: 140 }), 1);
  assert.equal(win.down({ timeStamp: 900, clientX: 143, clientY: 52 }), 2);
});

test("touches, other buttons and a browser's own count are left alone", () => {
  const win = fakeWindow();
  countPointerClicks(win);
  assert.equal(win.down({ pointerType: 'touch', timeStamp: 0 }), 0);
  assert.equal(win.down({ button: 2, timeStamp: 10 }), 0);
  assert.equal(win.down({ detail: 2, timeStamp: 20 }), 2);
});

test('only where the editor takes clicks from pointerdown (an iPad)', () => {
  const ipad = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', maxTouchPoints: 5 };
  assert.equal(editorTakesPointerDown(ipad), true);
  assert.equal(editorTakesPointerDown({ ...ipad, maxTouchPoints: 0 }), false); // a Mac
  assert.equal(editorTakesPointerDown({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 10 }), false); // a Windows touch screen
});

test('stops counting when removed', () => {
  const win = fakeWindow();
  const stop = countPointerClicks(win);
  stop();
  assert.equal(win.down({}), 0);
});
