// Python in the editor, end to end, as in VS Code: the built app served by the
// real runtime, a project .venv with pandas and numpy.
//
//   npm run build && node e2e/python-editor.cjs <runtime python> <screenshot dir>
//
// Checks: problems underlined as you type (an unused import faded, a name
// that isn't defined); hover notes; parameter hints for pandas' read_csv with
// sep and header; header= offered with its notes beside the list; members of
// a DataFrame; go to definition in another project file (its tab opens) and
// in pandas (a peek); occurrences highlighted and rename; and in a notebook,
// names from the cells above, problems in a cell, and going to a definition
// in another cell.

const { chromium } = require('playwright');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [PY, OUT = os.tmpdir()] = process.argv.slice(2);
const ROOT = path.resolve(__dirname, '..');
let failures = 0;
const check = (ok, msg) => {
  console.log((ok ? 'ok   ' : 'FAILED: ') + msg);
  if (!ok) failures++;
};

const MAIN = `import os
import pandas as pd
from helper import greet

total = 0
for value in [1, 2, 3]:
    total += value
print(greet("Ada"), total, missing_name)
`;
const HELPER = `def greet(name):
    """Say hello to someone."""
    return f"Hello {name}"
`;
const code = (src, id) => ({ cell_type: 'code', id, metadata: {}, execution_count: null, outputs: [], source: [src] });

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-pyedit-'));
  execFileSync(PY, ['-m', 'venv', path.join(project, '.venv')]);
  const venvPy = path.join(project, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  execFileSync(venvPy, ['-m', 'pip', 'install', '-q', 'pandas'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(project, 'main.py'), MAIN);
  fs.writeFileSync(path.join(project, 'helper.py'), HELPER);
  fs.writeFileSync(path.join(project, 'data.csv'), 'a,b\n1,2\n');
  fs.writeFileSync(
    path.join(project, 'study.ipynb'),
    JSON.stringify({
      cells: [code('import numpy as np\nscores = [3, 4, 5]', 'c1'), code('print(np.mean(scores), not_here)', 'c2')],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    })
  );
  const runtime = spawn(PY, ['-m', 'tandem_runtime', 'serve', project, '--port', '0', '--ui', path.join(ROOT, 'dist'), '--print-url'], {
    cwd: path.join(ROOT, 'runtime'),
    env: { ...process.env, TANDEM_CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-pecfg-')) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const url = await new Promise((resolve, reject) => {
    runtime.stdout.on('data', (d) => {
      const m = /(http:\/\/127\.0\.0\.1:\d+\/\S*)/.exec(String(d));
      if (m) resolve(m[1]);
    });
    setTimeout(() => reject(new Error('runtime did not start')), 60000);
  });

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  globalThis.lastPage = page;
  page.on('pageerror', (e) => console.log('page error:', e.message));
  await page.goto(url);
  await page.locator('.file-row', { hasText: 'main.py' }).click();
  const editor = page.locator('.editor-pane .monaco-editor, .monaco-editor').first();
  await editor.locator('.view-lines').waitFor();
  // Where the nth whole-word `word` is on screen in an editor (Monaco merges
  // tokens of one colour into one span, so the text is searched, not spans).
  const wordAt = (root, word, n = 0) => ({
    async point() {
      const p = await root.evaluate(
        (el, [word, n]) => {
          const lines = [...el.querySelectorAll('.view-line')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
          let seen = 0;
          for (const line of lines) {
            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const re = new RegExp(`(?<![\\w])${word}(?![\\w])`, 'g');
              for (let m = re.exec(node.data); m; m = re.exec(node.data)) {
                if (seen++ !== n) continue;
                const r = document.createRange();
                r.setStart(node, m.index);
                r.setEnd(node, m.index + word.length);
                const b = r.getBoundingClientRect();
                return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
              }
            }
          }
          return null;
        },
        [word, n]
      );
      if (!p) throw new Error(`"${word}" (${n}) isn't on screen`);
      return p;
    },
    async click() {
      const { x, y } = await this.point();
      await page.mouse.click(x, y);
    },
    async hover() {
      const { x, y } = await this.point();
      await page.mouse.move(x, y);
    },
  });
  const token = (text, n = 0) => wordAt(editor, text, n);
  const hoverText = async (target) => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(200);
    await target.hover();
    const hover = page.locator('.monaco-hover:not(.hidden)').last();
    await hover.waitFor({ timeout: 30000 });
    await page.waitForTimeout(800); // the engine's part arrives after the problem's
    return hover.innerText();
  };

  // Problems as you type: `os` is never used (faded), missing_name isn't defined.
  await editor.locator('.squiggly-inline-unnecessary').first().waitFor({ timeout: 90000 }).then(
    () => check(true, 'an unused import is faded'),
    () => check(false, 'an unused import is faded')
  );
  await editor.locator('.squiggly-warning, .squiggly-error').first().waitFor({ timeout: 30000 }).then(
    () => check(true, 'a name that is not defined is underlined'),
    () => check(false, 'a name that is not defined is underlined')
  );
  const missing = await hoverText(token('missing_name'));
  check(/"missing_name" is not defined/.test(missing), `its problem on hover (“${missing.replace(/\s+/g, ' ').slice(0, 80)}”)`);
  await page.screenshot({ path: path.join(OUT, 'pyedit-problems.png') });

  // Hover notes: kind, signature and documentation.
  const greetHover = await hoverText(token('greet', 1));
  check(/\(function\) def greet\(name\)/.test(greetHover) && greetHover.includes('Say hello to someone.'), `hover on greet (“${greetHover.replace(/\s+/g, ' ').slice(0, 90)}”)`);

  // Parameter hints in pandas.read_csv, with sep and header (pandas hides them in **kwds).
  await editor.locator('.view-lines').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('df = pd.read_csv("data.csv", ', { delay: 20 });
  const hints = page.locator('.parameter-hints-widget.visible');
  await hints.waitFor({ timeout: 60000 }).catch(() => {});
  const hintText = (await hints.count()) ? await hints.innerText() : '';
  check(/sep/.test(hintText) && /header/.test(hintText), `parameter hints show read_csv's sep and header (“${hintText.replace(/\s+/g, ' ').slice(0, 100)}”)`);
  await page.screenshot({ path: path.join(OUT, 'pyedit-hints.png') });

  // Typing "he" offers header=, its notes beside the list.
  await page.keyboard.type('he', { delay: 40 });
  const suggest = page.locator('.suggest-widget.visible');
  await suggest.locator('.monaco-list-row').first().waitFor({ timeout: 30000 });
  const rows = (await suggest.locator('.monaco-list-row').allInnerTexts()).join(' | ');
  check(/header=/.test(rows), `header= offered (${rows.replace(/\s+/g, ' ').slice(0, 120)})`);
  const details = page.locator('.suggest-details-container .suggest-details');
  await page.waitForTimeout(1200);
  const notes = (await details.count()) ? await details.first().innerText() : '';
  check(/row number|column names|header/i.test(notes), `its notes beside the list (“${notes.replace(/\s+/g, ' ').slice(0, 100)}”)`);
  await page.screenshot({ path: path.join(OUT, 'pyedit-suggest.png') });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.type('ader=0)\ndf.', { delay: 20 });
  await suggest.locator('.monaco-list-row').first().waitFor({ timeout: 60000 });
  await page.keyboard.type('gro', { delay: 40 });
  await page.waitForTimeout(400);
  const members = (await suggest.locator('.monaco-list-row').allInnerTexts()).join(' | ');
  check(/groupby/.test(members), `a DataFrame's members after "df." (${members.replace(/\s+/g, ' ').slice(0, 100)})`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');

  // Occurrences: the cursor on total highlights where it is used.
  await page.mouse.move(0, 0);
  await token('total').click();
  await page.waitForTimeout(1500);
  const marks = await editor.locator('.wordHighlight, .wordHighlightStrong, .wordHighlightText').count();
  check(marks >= 3, `occurrences of total highlighted (${marks})`);

  // Rename (F2): every total becomes grand_total.
  await page.keyboard.press('F2');
  const renameInput = page.locator('.rename-box input, .rename-input');
  await renameInput.first().waitFor({ timeout: 15000 });
  await renameInput.first().fill('grand_total');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1500);
  const after = await editor.locator('.view-lines').innerText();
  check((after.match(/grand_total/g) || []).length === 3 && !/\btotal\b/.test(after.replace(/grand_total/g, '')), 'rename: total → grand_total in all three places');

  // Go to definition in pandas: a peek at its source.
  await token('read_csv').click();
  await page.keyboard.press('F12');
  const peek = page.locator('.peekview-widget');
  await peek.first().waitFor({ timeout: 60000 }).catch(() => {});
  const peekTitle = (await peek.count()) ? await peek.first().locator('.peekview-title').innerText() : '';
  check(/readers\.py/.test(peekTitle), `F12 on read_csv peeks at pandas (${peekTitle.replace(/\s+/g, ' ')})`);
  await page.screenshot({ path: path.join(OUT, 'pyedit-peek.png') });
  await page.keyboard.press('Escape');

  // Go to definition in another project file: its tab opens.
  await token('greet', 1).click();
  await page.keyboard.press('F12');
  await page.waitForFunction(() => document.querySelector('.tab.is-active')?.innerText.includes('helper.py'), null, { timeout: 30000 }).then(
    () => check(true, 'F12 on greet opens helper.py'),
    () => check(false, 'F12 on greet opens helper.py')
  );

  // A notebook: the cells above are known; problems and definitions per cell.
  await page.locator('.file-row', { hasText: 'study.ipynb' }).click();
  await page.waitForSelector('.nb-cell');
  const cell = (i) => page.locator('.nb-cell').nth(i);
  await cell(1).locator('.squiggly-warning, .squiggly-error').first().waitFor({ timeout: 60000 }).then(
    () => check(true, 'notebook: a name not defined in cell 2 is underlined'),
    () => check(false, 'notebook: a name not defined in cell 2 is underlined')
  );
  check((await cell(0).locator('.squiggly-warning, .squiggly-error').count()) === 0, 'notebook: cell 1 has no problems');
  const cellToken = (i, text) => wordAt(cell(i), text);
  const scoresHover = await hoverText(cellToken(1, 'scores'));
  check(/\(variable\) scores: list/.test(scoresHover), `notebook: hover knows scores from cell 1 (“${scoresHover.replace(/\s+/g, ' ').slice(0, 60)}”)`);
  await cell(1).locator('.view-lines').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\nnp.me', { delay: 40 });
  await suggest.locator('.monaco-list-row').first().waitFor({ timeout: 60000 });
  const npRows = (await suggest.locator('.monaco-list-row').allInnerTexts()).join(' | ');
  check(/mean/.test(npRows) && /median/.test(npRows), `notebook: numpy from cell 1 completes (${npRows.replace(/\s+/g, ' ').slice(0, 80)})`);
  await page.keyboard.press('Escape');
  await cellToken(1, 'scores').click();
  await page.keyboard.press('F12');
  await page.waitForFunction(() => document.querySelectorAll('.nb-cell')[0]?.contains(document.activeElement), null, { timeout: 30000 }).then(
    () => check(true, 'notebook: F12 on scores goes to cell 1'),
    () => check(false, 'notebook: F12 on scores goes to cell 1')
  );
  await page.screenshot({ path: path.join(OUT, 'pyedit-notebook.png') });

  await browser.close();
  runtime.kill();
  console.log(failures ? `${failures} FAILED` : 'All Python editor checks passed.');
  process.exit(failures ? 1 : 0);
})().catch(async (e) => {
  console.error('FAILED:', e);
  await globalThis.lastPage?.screenshot({ path: path.join(OUT, 'pyedit-failed.png') }).catch(() => {});
  process.exit(1);
});
