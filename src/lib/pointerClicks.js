// Double and triple clicks in the code editor on iPad (the Magic Keyboard's
// trackpad, or a mouse).
//
// On iPad the editor (Monaco) takes clicks from `pointerdown` and cancels it,
// so the `mousedown` that would follow, which says how many clicks in a row
// (`detail`), never comes; a pointerdown's own `detail` is 0. Monaco's own
// note: "pointerdown events can't be used to determine if there's a double
// click, or triple click because their e.detail is always 0". A double click
// then didn't select the word, nor a triple click the line. Here the clicks
// are counted as mousedown counts them (quick, in about the same place) and
// the count is put on the pointerdown, before the editor sees it. Touches
// are the editor's own (taps); a pointerdown that has a count keeps it.

const INTERVAL = 500; // ms between clicks of one double click
const SLOP = 5; // px the pointer may move between them

// What Monaco takes for an iPad (its isIOS): iPadOS's desktop-class browsing
// says "Macintosh", with a touch screen.
export const editorTakesPointerDown = (nav = globalThis.navigator) =>
  !!nav && /Macintosh|iPad|iPhone/.test(nav.userAgent || '') && nav.maxTouchPoints > 0;

export function countPointerClicks(target = globalThis.window) {
  let last = null;
  const onDown = (e) => {
    if (e.pointerType === 'touch' || e.isPrimary === false || e.button !== 0) return;
    const now = e.timeStamp;
    const near = last && now - last.time < INTERVAL && Math.abs(e.clientX - last.x) <= SLOP && Math.abs(e.clientY - last.y) <= SLOP;
    const count = near ? last.count + 1 : 1;
    last = { time: now, x: e.clientX, y: e.clientY, count };
    if (e.detail) return;
    try {
      Object.defineProperty(e, 'detail', { value: count, configurable: true });
    } catch {
      // (an event that can't be changed keeps its own)
    }
  };
  target.addEventListener('pointerdown', onDown, true);
  return () => target.removeEventListener('pointerdown', onDown, true);
}
