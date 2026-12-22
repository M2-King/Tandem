// A touchpad (a laptop's, or an iPad's Magic Keyboard trackpad), checked on a
// page showing a project with FILES in it. Shared by e2e/touchpad.cjs (the
// desktop runtime) and ipad/tests/web.cjs (the iPad app's own page).
//
// A touchpad sends many small scroll steps, sideways ones too; a two-finger
// click is a right click. A pinch arrives in browsers and Electron as
// scrolling with Ctrl held; the iPad app recognises pinches itself and sends
// the page the same command as ⌘+ / ⌘− (pinch: 'app').

const fs = require('node:fs');
const zlib = require('node:zlib');

const HELPER = 'def greet(name):\n    """Say hello to someone."""\n    return f"Hello {name}"\n';
const PAD = [
  'from pad_helper import greet',
  '',
  'total = 0',
  'for value in [1, 2, 3]:',
  '    total += value',
  'print(greet("Ada"), total)',
  `wide = ${JSON.stringify(Array.from({ length: 60 }, (_, i) => `column_${i}`))}`,
  ...Array.from({ length: 120 }, (_, i) => `line_${i} = ${i} * total`),
  '',
].join('\n');
const WIDE = `<table><tr>${Array.from({ length: 80 }, (_, i) => `<td>value_${i}</td>`).join('')}</tr></table>`;
const cell = (src, id, outputs = []) => ({ cell_type: 'code', id, metadata: {}, execution_count: outputs.length ? 1 : null, outputs, source: [src] });
const NOTEBOOK = JSON.stringify({
  cells: [
    cell('import math\nscores = [3, 4, 5]', 'p0', [{ output_type: 'display_data', metadata: {}, data: { 'text/html': [WIDE], 'text/plain': ['table'] } }]),
    ...Array.from({ length: 14 }, (_, i) => cell(`step_${i} = ${i}\nprint(step_${i} * 2)\nvalue_${i} = math.sqrt(${i})\nprint(value_${i})`, `p${i + 1}`)),
  ],
  metadata: {},
  nbformat: 4,
  nbformat_minor: 5,
});
const FILES = { 'pad.py': PAD, 'pad_helper.py': HELPER, 'pad.ipynb': NOTEBOOK };
// A file that isn't text (a 1×1 PNG): downloaded as its bytes. Put in the
// project by the caller, as bytes.
const PNG_NAME = 'pad_logo.png';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// mac: ⌘ is the modifier (Mac, iPad); pinch: 'page' | 'app'; definitions: hover
// notes and ⌘-click (the Python engine is there); filesList: the Files list is
// long enough to scroll; shot(name): a screenshot.
async function touchpadChecks(page, { check, mac, pinch = 'page', definitions = true, filesList = false, shot = async () => {} }) {
  const mod = mac ? 'Meta' : 'Control';
  const swipe = async (x, y, dx, dy, steps = 16) => {
    await page.mouse.move(x, y);
    for (let i = 0; i < steps; i++) {
      await page.mouse.wheel(dx / steps, dy / steps);
      await page.waitForTimeout(12);
    }
    await page.waitForTimeout(250);
  };
  const ctrlScroll = async (x, y, dy, steps = 10) => {
    await page.mouse.move(x, y);
    await page.keyboard.down('Control');
    for (let i = 0; i < steps; i++) {
      await page.mouse.wheel(0, dy / steps);
      await page.waitForTimeout(12);
    }
    await page.keyboard.up('Control');
    await page.waitForTimeout(400);
  };
  const center = async (locator) => {
    const b = await locator.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const open = async (name) => {
    await page.getByRole('treeitem', { name, exact: true }).click();
    await page.locator('.tab-label[aria-selected="true"]', { hasText: name }).waitFor();
  };
  const ok = (promise) => promise.then(() => true, () => false);

  await open('pad.py');
  const editor = page.locator('.editor-pane .monaco-editor, .monaco-editor').first();
  await editor.locator('.view-lines').waitFor();
  await page.waitForFunction(() => /wide/.test(document.querySelector('.monaco-editor .view-lines')?.textContent || ''));
  await page.waitForTimeout(500);
  const scrolled = () => editor.evaluate((el) => {
    const c = el.querySelector('.lines-content');
    return { top: -parseFloat(c.style.top || '0'), left: -parseFloat(c.style.left || '0') };
  });
  const fontSize = () => editor.evaluate((el) => parseFloat(getComputedStyle(el.querySelector('.view-lines')).fontSize));
  const word = (text, n = 0) => editor.evaluate((el, [text, n]) => {
    let seen = 0;
    const lines = [...el.querySelectorAll('.view-line')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    for (const line of lines) {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const re = new RegExp(`(?<![\\w])${text}(?![\\w])`, 'g');
        for (let m = re.exec(node.data); m; m = re.exec(node.data)) {
          if (seen++ !== n) continue;
          const r = document.createRange();
          r.setStart(node, m.index);
          r.setEnd(node, m.index + text.length);
          const b = r.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2, left: b.left, right: b.right };
        }
      }
    }
    return null;
  }, [text, n]);
  const box = await center(editor);

  // Two-finger scroll down the code, then sideways along the long line.
  await swipe(box.x, box.y, 0, 400);
  check((await scrolled()).top > 200, `two-finger scroll moves down the code (${(await scrolled()).top}px)`);
  await swipe(box.x, box.y, 0, -2000);
  const wideLine = await editor.evaluate((el) => {
    const line = [...el.querySelectorAll('.view-line')].find((l) => l.textContent.replace(/ /g, ' ').includes('wide ='));
    const b = line.getBoundingClientRect();
    return { x: b.left + 300, y: b.top + b.height / 2 };
  });
  await swipe(wideLine.x, wideLine.y, 600, 0);
  check((await scrolled()).left > 200, `a sideways swipe moves along a long line (${(await scrolled()).left}px)`);
  await swipe(wideLine.x, wideLine.y, -900, 0);

  // Pinch.
  const size0 = await fontSize();
  const top0 = (await scrolled()).top;
  if (pinch === 'page') {
    // The text gets bigger, then smaller; the code doesn't scroll.
    await ctrlScroll(box.x, box.y, -120);
    const size1 = await fontSize();
    check(size1 > size0, `pinching out makes the text bigger (${size0}px → ${size1}px)`);
    check(Math.abs((await scrolled()).top - top0) < 1, "pinching doesn't scroll the code");
    await ctrlScroll(box.x, box.y, 120);
    check((await fontSize()) < size1, `pinching in makes it smaller again (${await fontSize()}px)`);
    check(Math.abs((await scrolled()).top - top0) < 1, "pinching in doesn't scroll the code either");
    // Ctrl + a mouse's wheel: one notch, one size.
    const size2 = await fontSize();
    await ctrlScroll(box.x, box.y, -100, 1);
    const size3 = await fontSize();
    await ctrlScroll(box.x, box.y, 100, 1);
    check(size3 === size2 + 1 && (await fontSize()) === size2, `Ctrl + a mouse wheel notch: one size (${size2} → ${size3} → ${await fontSize()}px)`);
  } else {
    // The app turns a pinch into the ⌘+ / ⌘− command; the page itself leaves
    // Ctrl + scrolling alone (no second size change), and the code doesn't scroll.
    await ctrlScroll(box.x, box.y, 120);
    check((await fontSize()) === size0 && Math.abs((await scrolled()).top - top0) < 1, `Ctrl + scrolling neither scrolls the code nor changes the size twice (${size0}px)`);
    const command = (name) => page.evaluate((n) => window.dispatchEvent(new CustomEvent('tandem:command', { detail: n })), name);
    await command('font-bigger');
    await command('font-bigger');
    await page.waitForTimeout(300);
    const bigger = await fontSize();
    await command('font-smaller');
    await command('font-smaller');
    await page.waitForTimeout(300);
    check(bigger === size0 + 2 && (await fontSize()) === size0, `the app's pinch (⌘+ / ⌘−): ${size0} → ${bigger} → ${await fontSize()}px`);
  }
  check(await page.evaluate(() => (window.visualViewport ? window.visualViewport.scale === 1 : true)), 'the page itself is never zoomed');

  // Click and drag selects; a double click selects a word; Shift-click extends.
  const selected = async () => editor.locator('.selected-text').count();
  const clear = async () => {
    await page.mouse.click(box.x, box.y + 200);
    await page.waitForTimeout(150);
  };
  const totalAt = await word('total');
  await page.mouse.move(totalAt.x, totalAt.y);
  await page.mouse.down();
  await page.mouse.move(totalAt.x + 80, totalAt.y, { steps: 6 });
  await page.mouse.up();
  check(await ok(editor.locator('.selected-text').first().waitFor({ timeout: 3000 })), 'click and drag selects text');
  await clear();
  // (What the browser itself counted on each pointerdown, when the page records it: asIpad.)
  const raw = () => page.evaluate(() => (window.__pointerDownDetail || []).splice(0).join(','));
  await raw();
  const valueAt = await word('value');
  // (The highlight is drawn a moment later: slower in WebKit on a busy machine.
  // The editor also drops a double click whose second press it handles more
  // than 400 ms after the first, by its clock, not the events': a stalled
  // machine can do that, so one more double click is allowed, as a person
  // would, and the check says so.)
  let wordSel = null;
  let counted = '';
  let tries = 0;
  while (!wordSel && tries < 2) {
    tries += 1;
    if (tries > 1) await clear();
    await page.mouse.dblclick(valueAt.x, valueAt.y);
    await editor.locator('.selected-text').first().waitFor({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
    wordSel = await editor.locator('.selected-text').first().boundingBox().catch(() => null);
    counted = await raw();
  }
  check(!!wordSel && Math.abs(wordSel.width - (valueAt.right - valueAt.left)) < 4, `a double click selects the word (${wordSel ? Math.round(wordSel.width) : 0}px for "value"${counted ? `; the browser's own count on pointerdown: ${counted}` : ''}${tries > 1 ? '; on the second double click' : ''})`);
  await clear();
  await page.mouse.click(totalAt.x, totalAt.y, { clickCount: 3 }); // (three presses)
  await editor.locator('.selected-text').first().waitFor({ timeout: 2000 }).catch(() => {});
  await page.waitForTimeout(200);
  // The line, and only it (its end of line too, so the highlight reaches the next line's start).
  const lineSel = await editor.evaluate((el, y) => {
    const rects = [...el.querySelectorAll('.selected-text')].map((n) => n.getBoundingClientRect()).filter((r) => r.width > 0);
    const on = rects.filter((r) => r.top <= y && r.bottom >= y);
    return { width: on.reduce((w, r) => Math.max(w, r.width), 0), lines: new Set(rects.map((r) => Math.round(r.top))).size, below: rects.filter((r) => r.top > y + 2).map((r) => Math.round(r.width)) };
  }, totalAt.y);
  check(lineSel.width > (totalAt.right - totalAt.left) * 1.6 && lineSel.below.every((w) => w < 12), `a triple click selects the line (${Math.round(lineSel.width)}px; ${lineSel.lines} line(s) highlighted, below: ${lineSel.below.join(',') || 'none'})`);
  await clear();
  const total2 = await word('total', 1);
  await page.mouse.click(totalAt.x, totalAt.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(total2.x, total2.y);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(200);
  check((await selected()) >= 2, `Shift-click extends the selection over lines (${await selected()} lines)`);
  await clear();
  // ⌥-click (Alt-click) adds a second cursor.
  await page.mouse.click(totalAt.x, totalAt.y);
  await page.keyboard.down('Alt');
  await page.mouse.click(total2.x, total2.y);
  await page.keyboard.up('Alt');
  await page.waitForTimeout(200);
  const cursors = await editor.locator('.cursors-layer .cursor').count();
  check(cursors >= 2, `${mac ? '⌥' : 'Alt'}-click adds a cursor (${cursors} cursors)`);
  await page.keyboard.press('Escape');
  await clear();

  // Pointing at a name shows its notes (no click).
  const greetAt = await word('greet');
  if (definitions) {
    await page.mouse.move(greetAt.x, greetAt.y + 40);
    await page.mouse.move(greetAt.x, greetAt.y, { steps: 4 });
    const hover = page.locator('.monaco-hover:not(.hidden)').last();
    check((await ok(hover.waitFor({ timeout: 90000 }))) && /Say hello/.test(await hover.innerText()), 'pointing at a name shows its notes');
    await page.mouse.move(5, 5);
    // (The notes close a moment after the pointer leaves; until then they cover the lines below.)
    await page.keyboard.press('Escape');
    await page.locator('.monaco-hover:not(.hidden)').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  // Two-finger click on a name: the editor's menu, with Go to Definition and Rename Symbol.
  await page.mouse.click(totalAt.x, totalAt.y);
  await page.mouse.click(totalAt.x, totalAt.y, { button: 'right' });
  const menu = page.locator('.monaco-menu').last();
  const menuOpen = await ok(menu.waitFor({ timeout: 10000 }));
  const menuText = menuOpen ? await menu.innerText() : '';
  check(/Go to Definition/.test(menuText) && /Rename Symbol/.test(menuText), `a two-finger click opens the editor's menu (${menuText.split('\n').filter(Boolean).slice(0, 4).join(', ')}…)`);
  await shot('menu');
  if (menuOpen) {
    await menu.getByText('Rename Symbol').click();
    // The rename box, or the editor's note on why not.
    const box = page.locator('.rename-box input, .rename-input').first();
    const note = page.locator('.monaco-editor-overlaymessage').first();
    await Promise.race([box.waitFor({ timeout: 30000 }), note.waitFor({ timeout: 30000 })]).catch(() => {});
    let why = '';
    if (!(await box.isVisible())) {
      why = (await note.isVisible()) ? `the editor said: ${await note.innerText()}` : `nothing came; menu still open: ${await menu.isVisible()}`;
      await shot('rename');
      // With the keyboard (F2), to tell the menu from the rename itself.
      await page.keyboard.press('Escape');
      await page.mouse.click(totalAt.x, totalAt.y);
      await page.keyboard.press('F2');
      why += `; with F2: ${await ok(box.waitFor({ timeout: 30000 })) ? 'the box opens' : 'no box either'}`;
    }
    check(!why, `Rename Symbol from that menu works${why ? ` (${why})` : ''}`);
    await page.keyboard.press('Escape');
  }

  // ⌘-click (Ctrl-click) on a name goes to its definition: pad_helper.py opens.
  if (definitions) {
    await page.keyboard.down(mod);
    await page.mouse.move(greetAt.x, greetAt.y, { steps: 3 });
    await page.waitForTimeout(500);
    await page.mouse.click(greetAt.x, greetAt.y);
    await page.keyboard.up(mod);
    check(await ok(page.locator('.tab-label[aria-selected="true"]', { hasText: 'pad_helper.py' }).waitFor({ timeout: 60000 })), `${mac ? '⌘' : 'Ctrl'}-click goes to the definition (pad_helper.py opens)`);
  }

  // The Files list: two-finger scroll.
  if (filesList) {
    const tree = page.locator('[role="tree"]').first();
    const listTop = () => tree.evaluate((el) => {
      for (let n = el; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n.scrollTop;
      return -1;
    });
    const at = await center(page.getByRole('treeitem').nth(3));
    await swipe(at.x, at.y, 0, 300);
    check((await listTop()) > 50, `two-finger scroll moves the Files list (${await listTop()}px)`);
  }

  // A file's menu (⋯, or a two-finger click on the file): Download saves a copy,
  // as the editor holds it (text) or as its bytes (an image).
  for (const [name, expected] of [['pad_helper.py', Buffer.from(FILES['pad_helper.py'])], [PNG_NAME, PNG]]) {
    await page.getByRole('treeitem', { name, exact: true }).click({ button: 'right' });
    const item = page.locator('.file-actions-menu [role="menuitem"]', { hasText: 'Save a copy' });
    if (!(await ok(item.waitFor({ timeout: 5000 })))) {
      check(false, `a two-finger click on ${name} opens its menu`);
      continue;
    }
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), item.click()]);
    const saved = fs.readFileSync(await download.path());
    check(download.suggestedFilename() === name && saved.equals(expected), `Download from a file's menu saves ${name} (${saved.length} bytes)`);
  }

  // Search in the files: the rail's Search, a phrase, a result opens its file
  // with the match selected; in a notebook, at its cell. Then the shortcut.
  await page.locator('.rail').getByRole('button', { name: 'Search in files' }).click();
  const searchBox = page.getByRole('searchbox', { name: 'Search in files' });
  check(await ok(searchBox.waitFor({ timeout: 5000 })) && (await searchBox.evaluate((el) => el === document.activeElement)), 'the rail’s Search opens the search box, ready to type in');
  await searchBox.fill('Say hello');
  const helloHit = page.locator('.search-hit', { hasText: 'Say hello' }).first();
  await helloHit.waitFor({ timeout: 5000 });
  const summary = await page.locator('.search-summary').innerText();
  await shot('search');
  await helloHit.click();
  await page.locator('.tab.is-active', { hasText: 'pad_helper.py' }).waitFor({ timeout: 10000 });
  // (The match is selected: the editor draws a selection on line 2.)
  const selectedOn = await page
    .locator('.monaco-editor .selected-text')
    .first()
    .waitFor({ timeout: 5000 })
    .then(() => page.evaluate(() => {
      // (Monaco draws spaces as no-break spaces.)
      const line = [...document.querySelectorAll('.monaco-editor .view-line')].find((l) => /Say hello/.test(l.textContent.replace(/\u00a0/g, ' ')));
      const top = line?.getBoundingClientRect().top;
      return top != null && [...document.querySelectorAll('.monaco-editor .selected-text')].some((n) => Math.abs(n.getBoundingClientRect().top - top) < 4);
    }), () => false);
  check(/1 result in 1 file/.test(summary) && selectedOn, `a search result opens its file with the match selected (“${summary}”)`);
  await page.keyboard.press(`${mod}+Shift+KeyF`);
  await searchBox.waitFor({ timeout: 5000 });
  await searchBox.fill('math.sqrt(10)');
  const cellHit = page.locator('.search-hit', { hasText: 'math.sqrt(10)' }).first();
  await cellHit.waitFor({ timeout: 5000 });
  const cellLabel = await cellHit.locator('.search-line').innerText();
  await cellHit.click();
  check(
    cellLabel === '[12] 3' && (await ok(page.locator('.nb-cell.is-selected[data-cell="12"]').waitFor({ timeout: 10000 }))),
    `${mac ? '⌘⇧F' : 'Ctrl+Shift+F'} searches again; a notebook's match opens it at that cell (cell 12, line 3)`
  );
  await page.locator('.rail').getByRole('button', { name: 'Show files' }).click();
  check(await ok(page.getByRole('treeitem', { name: 'pad.py', exact: true }).waitFor({ timeout: 5000 })), 'the rail’s Files brings the file list back');
  await page.getByRole('treeitem', { name: 'pad.py', exact: true }).click();

  // Several files as one .zip: ⌘/Ctrl-click picks them, "Download .zip", a name.
  await page.getByRole('treeitem', { name: 'pad_helper.py', exact: true }).click({ modifiers: [mod] });
  await page.getByRole('treeitem', { name: PNG_NAME, exact: true }).click({ modifiers: [mod] });
  const bar = page.locator('.file-picked-bar');
  check(await ok(bar.waitFor({ timeout: 5000 })) && /2 selected/.test(await bar.innerText()), `${mac ? '⌘' : 'Ctrl'}-click picks two files in the Files list`);
  await bar.getByRole('button', { name: /as \.zip/ }).click();
  const zipDialog = page.locator('.dialog-zip');
  await zipDialog.waitFor({ timeout: 5000 });
  const go = zipDialog.getByRole('button', { name: /^Download \.zip/ });
  check(/\(2 files\)/.test(await go.innerText()), 'the .zip dialog opens with those two ticked');
  await page.waitForTimeout(400); // (it fades in)
  await shot('zip');
  await zipDialog.getByLabel('Name of the .zip').fill('pad-bundle');
  const [zipped] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), go.click()]);
  const inside = readZip(fs.readFileSync(await zipped.path()));
  check(
    zipped.suggestedFilename() === 'pad-bundle.zip' &&
      Object.keys(inside).join(',') === `pad_helper.py,${PNG_NAME}` &&
      inside['pad_helper.py'].equals(Buffer.from(FILES['pad_helper.py'])) &&
      inside[PNG_NAME].equals(PNG),
    `Download .zip: pad-bundle.zip with ${Object.keys(inside).join(' and ')}, byte for byte`
  );
  await page.getByRole('button', { name: 'Clear the selection' }).click();

  // Dragging a panel's edge resizes it.
  const resizer = page.locator('.resizer-vertical').first();
  const rb = await resizer.boundingBox();
  const sidebar = page.locator('.sidebar').first();
  const w0 = (await sidebar.boundingBox()).width;
  await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2);
  await page.mouse.down();
  await page.mouse.move(rb.x + rb.width / 2 + 70, rb.y + rb.height / 2, { steps: 8 });
  await page.mouse.up();
  const w1 = (await sidebar.boundingBox()).width;
  check(Math.abs(w1 - w0 - 70) < 12, `dragging a panel's edge resizes it (${Math.round(w0)} → ${Math.round(w1)}px)`);
  // (Back as it was, for whatever runs next.)
  const rb2 = await resizer.boundingBox();
  await page.mouse.move(rb2.x + rb2.width / 2, rb2.y + rb2.height / 2);
  await page.mouse.down();
  await page.mouse.move(rb2.x + rb2.width / 2 - (w1 - w0), rb2.y + rb2.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  check(!(await page.evaluate(() => document.body.classList.contains('is-resizing'))), "the panels' transitions are back on after a drag");

  // A notebook: two-finger scrolling over its cells moves the notebook; the wide table
  // scrolls sideways; a click in a cell puts the cursor there.
  await open('pad.ipynb');
  await page.locator('.nb-cell').nth(5).waitFor();
  await page.waitForTimeout(800);
  const cellsTop = () => page.locator('.nb-cells').evaluate((el) => el.scrollTop);
  const overCell = await center(page.locator('.nb-cell .monaco-editor').nth(1));
  await swipe(overCell.x, overCell.y, 0, 500);
  check((await cellsTop()) > 200, `two-finger scroll over a cell's code moves the notebook (${await cellsTop()}px)`);
  await swipe(overCell.x, overCell.y, 0, -3000);
  const table = page.locator('.nb-html').first();
  const tableAt = await center(table);
  const tableLeft = () => table.evaluate((el) => {
    for (let n = el; n; n = n.parentElement) if (n.scrollLeft > 0) return n.scrollLeft;
    return 0;
  });
  await swipe(tableAt.x, tableAt.y, 500, 0);
  check((await tableLeft()) > 100, `a sideways swipe moves along a wide table (${await tableLeft()}px)`);
  const second = page.locator('.nb-cell').nth(2);
  await second.locator('.view-lines').click();
  check(await ok(page.locator('.nb-cell.is-selected').nth(0).filter({ has: page.locator('.monaco-editor.focused') }).waitFor({ timeout: 5000 })), 'a click in a cell puts the cursor there');
  await page.keyboard.press('Escape');
  await shot('notebook');

  // Browsers' swipe back: a sideways swipe at the edge doesn't leave the app.
  const overscroll = await page.evaluate(() => [getComputedStyle(document.documentElement).overscrollBehaviorX, getComputedStyle(document.body).overscrollBehaviorX]);
  check(overscroll.includes('none'), `a sideways swipe at the edge can't go back a page (overscroll-behavior-x: ${overscroll.join(', ')})`);
}

// A page that sees what it sees in the iPad app: a "Macintosh" with a touch
// screen (iPadOS's desktop-class browsing), so the editor takes its iPad path.
const IPAD_CONTEXT = {
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
};
const asIpad = (context) =>
  context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 });
    // The browser's own click count on each pointerdown, before the page's code sees it.
    window.__pointerDownDetail = [];
    window.addEventListener('pointerdown', (e) => e.pointerType !== 'touch' && window.__pointerDownDetail.push(e.detail), true);
  });

// A .zip's files (name → bytes), read with its central directory, as unzip does.
function readZip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const out = {};
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + size);
    out[buf.subarray(at + 46, at + 46 + nameLength).toString('utf8')] = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
    at += 46 + nameLength;
  }
  return out;
}

module.exports = { FILES, PAD, PNG, PNG_NAME, touchpadChecks, IPAD_CONTEXT, asIpad, readZip };
