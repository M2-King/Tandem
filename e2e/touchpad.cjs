// A touchpad (a laptop's, or the trackpad of an iPad's Magic Keyboard), end
// to end: the built app served by the real runtime.
//
//   npm run build && node e2e/touchpad.cjs <runtime python> <screenshot dir> [chromium|webkit] [--ipad]
//
// --ipad: the page sees what it sees in the iPad app (a "Macintosh" with a
// touch screen), so the code editor takes its iPad path, where a trackpad is a
// mouse and fingers on the screen are touches.
//
// A touchpad sends many small scroll steps, sideways ones too; a pinch is a
// scroll with Ctrl held (how browsers and Electron deliver it); a two-finger
// click is a right click. Checks: two-finger scrolling in the code, sideways
// along a long line, in a notebook over its cells (the cells don't swallow it),
// along a wide table and in the Files list; a pinch changes the text size (not
// the page, and the code doesn't scroll); the two-finger click's menu (Go to
// Definition, Rename Symbol); ⌘/Ctrl-click goes to a definition; pointing at
// a name shows its notes; click and drag selects; dragging a panel's edge resizes it; a sideways swipe at the
// edge of the page can't leave the app (browsers' back gesture).

const playwright = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(2);
const IPAD = args.includes('--ipad');
const [PY, OUT = os.tmpdir(), ENGINE = 'chromium'] = args.filter((a) => !a.startsWith('--'));
const ROOT = path.resolve(__dirname, '..');
const MAC = IPAD || process.platform === 'darwin';
let failures = 0;
const check = (ok, msg) => {
  console.log((ok ? 'ok   ' : 'FAILED: ') + msg);
  if (!ok) failures++;
};

const MAIN = [
  'from helper import greet',
  '',
  'total = 0',
  'for value in [1, 2, 3]:',
  '    total += value',
  'print(greet("Ada"), total)',
  `wide = ${JSON.stringify(Array.from({ length: 60 }, (_, i) => `column_${i}`))}`,
  ...Array.from({ length: 120 }, (_, i) => `line_${i} = ${i} * total`),
  '',
].join('\n');
const HELPER = 'def greet(name):\n    """Say hello to someone."""\n    return f"Hello {name}"\n';
const WIDE = `<table>${'<tr>' + Array.from({ length: 80 }, (_, i) => `<td>value_${i}</td>`).join('') + '</tr>'}</table>`;
const cell = (src, id, outputs = []) => ({ cell_type: 'code', id, metadata: {}, execution_count: outputs.length ? 1 : null, outputs, source: [src] });

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-touchpad-'));
  fs.writeFileSync(path.join(project, 'main.py'), MAIN);
  fs.writeFileSync(path.join(project, 'helper.py'), HELPER);
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(project, `notes_${String(i).padStart(2, '0')}.txt`), `${i}\n`);
  fs.writeFileSync(
    path.join(project, 'study.ipynb'),
    JSON.stringify({
      cells: [
        cell('import math\nscores = [3, 4, 5]', 'c0', [{ output_type: 'display_data', metadata: {}, data: { 'text/html': [WIDE], 'text/plain': ['table'] } }]),
        ...Array.from({ length: 14 }, (_, i) => cell(`step_${i} = ${i}\nprint(step_${i} * 2)\nvalue_${i} = math.sqrt(${i})\nprint(value_${i})`, `s${i}`)),
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    })
  );
  const runtime = spawn(PY, ['-m', 'tandem_runtime', 'serve', project, '--port', '0', '--ui', path.join(ROOT, 'dist'), '--print-url'], {
    cwd: path.join(ROOT, 'runtime'),
    env: { ...process.env, TANDEM_CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-touchpad-cfg-')) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const url = await new Promise((resolve, reject) => {
    runtime.stdout.on('data', (d) => {
      const m = /(http:\/\/127\.0\.0\.1:\d+\/\S*)/.exec(String(d));
      if (m) resolve(m[1]);
    });
    setTimeout(() => reject(new Error('runtime did not start')), 60000);
  });

  const browser = await playwright[ENGINE].launch();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    ...(IPAD
      ? {
          hasTouch: true,
          userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
        }
      : {}),
  });
  if (IPAD) await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 }));
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  globalThis.lastPage = page;
  // (Monaco's clipboard help for Safari cancels its last write on each click: in
  // Chromium dressed as an iPad, that shows up as an unhandled "Canceled".)
  page.on('pageerror', (e) => e.message !== 'Canceled' && console.log('page error:', e.message));
  // (Staging builds open on the shared projects page; this device's project is at #/device.)
  await page.goto(url + '#/device');
  const mod = MAC ? 'Meta' : 'Control';
  if (IPAD) check(await page.evaluate(() => navigator.maxTouchPoints === 5 && /Macintosh/.test(navigator.userAgent)), 'the page sees an iPad (a Macintosh with a touch screen)');

  // A touchpad's scroll: many small steps.
  const swipe = async (x, y, dx, dy, steps = 16) => {
    await page.mouse.move(x, y);
    for (let i = 0; i < steps; i++) {
      await page.mouse.wheel(dx / steps, dy / steps);
      await page.waitForTimeout(12);
    }
    await page.waitForTimeout(250);
  };
  const pinch = async (x, y, dy) => {
    await page.mouse.move(x, y);
    await page.keyboard.down('Control');
    for (let i = 0; i < 10; i++) {
      await page.mouse.wheel(0, dy / 10);
      await page.waitForTimeout(12);
    }
    await page.keyboard.up('Control');
    await page.waitForTimeout(400);
  };
  const center = async (locator) => {
    const b = await locator.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  await page.locator('.file-row', { hasText: 'main.py' }).click();
  const editor = page.locator('.monaco-editor').first();
  await editor.locator('.view-lines').waitFor();
  await page.waitForTimeout(800);
  const scrolled = () => editor.evaluate((el) => {
    const c = el.querySelector('.lines-content');
    return { top: -parseFloat(c.style.top || '0'), left: -parseFloat(c.style.left || '0') };
  });
  const fontSize = () => editor.evaluate((el) => parseFloat(getComputedStyle(el.querySelector('.view-lines')).fontSize));
  const box = await center(editor);

  // Two-finger scroll down the code, then sideways along the long line.
  await swipe(box.x, box.y, 0, 400);
  check((await scrolled()).top > 200, `two-finger scroll moves down the code (${(await scrolled()).top}px)`);
  await swipe(box.x, box.y, 0, -2000);
  const wideLine = await editor.evaluate((el) => {
    const line = [...el.querySelectorAll('.view-line')].find((l) => l.textContent.replace(/\u00a0/g, ' ').includes('wide ='));
    const b = line.getBoundingClientRect();
    return { x: b.left + 300, y: b.top + b.height / 2 };
  });
  await swipe(wideLine.x, wideLine.y, 600, 0);
  check((await scrolled()).left > 200, `a sideways swipe moves along a long line (${(await scrolled()).left}px)`);
  await swipe(wideLine.x, wideLine.y, -900, 0);

  // Pinch: the text gets bigger, then smaller; the page itself doesn't zoom and the code doesn't scroll.
  const size0 = await fontSize();
  const top0 = (await scrolled()).top;
  await pinch(box.x, box.y, -120);
  const size1 = await fontSize();
  check(size1 > size0, `pinching out makes the text bigger (${size0}px → ${size1}px)`);
  check(Math.abs((await scrolled()).top - top0) < 1, 'pinching doesn\'t scroll the code');
  await pinch(box.x, box.y, 120);
  check((await fontSize()) < size1, `pinching in makes it smaller again (${await fontSize()}px)`);
  check(Math.abs((await scrolled()).top - top0) < 1, 'pinching in doesn\'t scroll the code either');
  // Ctrl + a mouse's wheel: one notch, one size.
  const notch = async (dy) => {
    await page.mouse.move(box.x, box.y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, dy);
    await page.keyboard.up('Control');
    await page.waitForTimeout(300);
  };
  const size2 = await fontSize();
  await notch(-100);
  const size3 = await fontSize();
  await notch(100);
  check(size3 === size2 + 1 && (await fontSize()) === size2, `Ctrl + a mouse wheel notch: one size (${size2} → ${size3} → ${await fontSize()}px)`);
  check(await page.evaluate(() => (window.visualViewport ? window.visualViewport.scale === 1 : true)), 'the page itself is never zoomed');

  // Pointing at a name shows its notes (no click).
  const word = async (text) => editor.evaluate((el, text) => {
    for (const line of el.querySelectorAll('.view-line')) {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const i = node.data.search(new RegExp(`(?<![\\w])${text}(?![\\w])`));
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(node, i);
        r.setEnd(node, i + text.length);
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
    }
    return null;
  }, text);
  const greetAt = await word('greet');
  await page.mouse.move(greetAt.x, greetAt.y + 40);
  await page.mouse.move(greetAt.x, greetAt.y, { steps: 4 });
  const hover = page.locator('.monaco-hover:not(.hidden)').last();
  check(await hover.waitFor({ timeout: 30000 }).then(() => true, () => false) && /Say hello/.test(await hover.innerText()), 'pointing at a name shows its notes');
  await page.mouse.move(5, 5);
  // (The notes close a moment after the pointer leaves; until then they cover the lines below.)
  await page.keyboard.press('Escape');
  await page.locator('.monaco-hover:not(.hidden)').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

  // Click and drag selects.
  const totalAt = await word('total');
  await page.mouse.move(totalAt.x, totalAt.y);
  await page.mouse.down();
  await page.mouse.move(totalAt.x + 80, totalAt.y, { steps: 6 });
  await page.mouse.up();
  check(await editor.locator('.selected-text').first().waitFor({ timeout: 3000 }).then(() => true, () => false), 'click and drag selects text');

  // Two-finger click on a name: the editor's menu, with Go to Definition and Rename Symbol.
  await page.mouse.click(totalAt.x, totalAt.y);
  await page.mouse.click(totalAt.x, totalAt.y, { button: 'right' });
  const menu = page.locator('.monaco-menu').last();
  const menuOpen = await menu.waitFor({ timeout: 10000 }).then(() => true, () => false);
  const menuText = menuOpen ? await menu.innerText() : '';
  check(/Go to Definition/.test(menuText) && /Rename Symbol/.test(menuText), `a two-finger click opens the editor's menu (${menuText.split('\n').filter(Boolean).slice(0, 4).join(', ')}…)`);
  await page.screenshot({ path: path.join(OUT, `touchpad-menu${IPAD ? '-ipad' : ''}.png`) });
  if (menuOpen) {
    await menu.getByText('Rename Symbol').click();
    const rename = page.locator('.rename-box input, .rename-input').first();
    check(await rename.waitFor({ timeout: 15000 }).then(() => true, () => false), 'Rename Symbol from that menu works');
    await page.keyboard.press('Escape');
  }

  // ⌘-click (Ctrl-click) on a name goes to its definition: helper.py opens.
  await page.keyboard.down(mod);
  await page.mouse.move(greetAt.x, greetAt.y, { steps: 3 });
  await page.waitForTimeout(500);
  await page.mouse.click(greetAt.x, greetAt.y);
  await page.keyboard.up(mod);
  check(await page.locator('.tab.is-active, [role="tab"][aria-selected="true"]', { hasText: 'helper.py' }).first().waitFor({ timeout: 20000 }).then(() => true, () => false), `${MAC ? '⌘' : 'Ctrl'}-click goes to the definition (helper.py opens)`);

  // The Files list: two-finger scroll.
  const list = page.locator('.file-row', { hasText: 'notes_10.txt' });
  const listBox = await center(list);
  const listTop = () => page.evaluate(() => {
    let el = [...document.querySelectorAll('.file-row')].find((r) => r.textContent.includes('notes_10.txt'));
    while (el && !(el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    return el ? el.scrollTop : -1;
  });
  await swipe(listBox.x, listBox.y, 0, 300);
  check((await listTop()) > 50, `two-finger scroll moves the Files list (${await listTop()}px)`);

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

  // A notebook: two-finger scrolling over its cells moves the notebook; the wide table scrolls sideways.
  await page.locator('.file-row', { hasText: 'study.ipynb' }).click();
  await page.locator('.nb-cell').nth(5).waitFor();
  await page.waitForTimeout(800);
  const cellsTop = () => page.locator('.nb-cells').evaluate((el) => el.scrollTop);
  const overCell = await center(page.locator('.nb-cell .monaco-editor').nth(1));
  await swipe(overCell.x, overCell.y, 0, 500);
  check((await cellsTop()) > 200, `two-finger scroll over a cell's code moves the notebook (${await cellsTop()}px)`);
  await swipe(overCell.x, overCell.y, 0, -2000);
  const table = page.locator('.nb-html').first();
  const tableAt = await center(table);
  const tableLeft = () => table.evaluate((el) => {
    for (let n = el; n; n = n.parentElement) if (n.scrollLeft > 0) return n.scrollLeft;
    return 0;
  });
  await swipe(tableAt.x, tableAt.y, 500, 0);
  check((await tableLeft()) > 100, `a sideways swipe moves along a wide table (${await tableLeft()}px)`);
  await page.screenshot({ path: path.join(OUT, `touchpad-notebook${IPAD ? '-ipad' : ''}.png`) });

  // Nothing above changed the code.
  check(fs.readFileSync(path.join(project, 'main.py'), 'utf8') === MAIN, 'none of this changed the code');

  // Browsers' swipe back: a sideways swipe at the edge doesn't leave the app.
  const overscroll = await page.evaluate(() => [getComputedStyle(document.documentElement).overscrollBehaviorX, getComputedStyle(document.body).overscrollBehaviorX]);
  check(overscroll.includes('none'), `a sideways swipe at the edge can't go back a page (overscroll-behavior-x: ${overscroll.join(', ')})`);

  await browser.close();
  runtime.kill();
  console.log(failures ? `${failures} FAILED` : 'All touchpad checks passed.');
  process.exit(failures ? 1 : 0);
})().catch(async (e) => {
  console.error('FAILED:', e);
  await globalThis.lastPage?.screenshot({ path: path.join(OUT, 'touchpad-failed.png') }).catch(() => {});
  process.exit(1);
});
