// A pinch makes the text bigger or smaller (as ⌘+ and ⌘− do), instead of the
// page zooming or the code scrolling.
//
// Browsers and Electron send a touchpad's pinch as scrolling with Ctrl held:
// many small steps, outwards (deltaY < 0) for bigger. A mouse wheel with Ctrl
// held arrives the same way, in large steps: one notch is one size. Safari on
// a Mac also sends its own gesture events, with the pinch's scale.
//
// `step(+1 | -1)` changes the size; with `step` null, Ctrl + scrolling only
// stops (it doesn't scroll the code). `gestures: false` leaves gesture events
// alone. Both for the iPad app, which recognises pinches itself (on the
// screen and on a Magic Keyboard's trackpad) and where the page never zooms.

const NOTCH = 50; // a mouse wheel's step, in pixels (Chrome: 100, Firefox: 3 lines)
const PINCH = 14; // a touchpad's: about 15% bigger or smaller per size
const SCALE = 1.15;

export function installPinchZoom(step, { gestures = true, target = window } = {}) {
  let sum = 0;
  let last = 0;
  const onWheel = (e) => {
    if (!e.ctrlKey || e.altKey || e.shiftKey) return;
    // Not the page's (it would zoom) nor the editor's (it would scroll).
    e.preventDefault();
    e.stopPropagation();
    if (!step) return undefined;
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    if (Math.abs(dy) >= NOTCH) {
      sum = 0;
      return step(dy < 0 ? 1 : -1);
    }
    const now = e.timeStamp || performance.now();
    if (now - last > 300) sum = 0; // a new pinch
    last = now;
    sum += dy;
    while (sum <= -PINCH) {
      sum += PINCH;
      step(1);
    }
    while (sum >= PINCH) {
      sum -= PINCH;
      step(-1);
    }
    return undefined;
  };
  let base = 1;
  const onGestureStart = (e) => {
    e.preventDefault();
    base = 1;
  };
  const onGestureChange = (e) => {
    e.preventDefault();
    if (e.scale / base >= SCALE) {
      base = e.scale;
      step(1);
    } else if (e.scale / base <= 1 / SCALE) {
      base = e.scale;
      step(-1);
    }
  };
  const options = { capture: true, passive: false };
  target.addEventListener('wheel', onWheel, options);
  if (gestures) {
    target.addEventListener('gesturestart', onGestureStart, options);
    target.addEventListener('gesturechange', onGestureChange, options);
  }
  return () => {
    target.removeEventListener('wheel', onWheel, options);
    target.removeEventListener('gesturestart', onGestureStart, options);
    target.removeEventListener('gesturechange', onGestureChange, options);
  };
}
