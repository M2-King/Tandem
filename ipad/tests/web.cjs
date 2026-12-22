// End-to-end check of Tandem for iPad: the real UI, real Python (Pyodide),
// through the app's local API. Runs against the reference server
// (ipad/devserver.py) in Chromium, or against the iPad app in the simulator
// in WebKit.
//
//   node ipad/tests/web.cjs <base url> [chromium|webkit] [--full]
//
// --full: Pyodide's packages are available (numpy, matplotlib).

const playwright = require('playwright');
const http = require('node:http');
const path = require('node:path');
const { ORACLE_LAB, checkOracle } = require(path.join(__dirname, '..', '..', 'packaging', 'oracle-flow.cjs'));
const trackpad = require(path.join(__dirname, '..', '..', 'e2e', 'touchpadChecks.cjs'));

const [base, engine = 'chromium'] = process.argv.slice(2);
let currentPage = null; // for the failure report
const FULL = process.argv.includes('--full');
const KEY = 'sk-ant-test-0123456789abcdef';

// A failed check ends the test and shows the results panel (see the catch below).
function check(ok, message) {
  if (!ok) throw new Error(message);
  console.log(`ok   ${message}`);
}

// A fake Anthropic API: checks the key the app added, returns a fix.
function fakeAnthropic() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const auth = [req.headers['x-api-key'], String(req.headers.authorization || '').replace(/^Bearer /, '')];
      seen.push({ path: req.url, auth, body });
      const json = (code, data) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (!auth.includes(KEY)) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } });
      if (req.method === 'GET') {
        return json(200, { data: [{ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'claude-opus-5-5', last_id: 'claude-opus-5-5' });
      }
      const asked = JSON.parse(body).messages?.at(-1)?.content;
      const turn = typeof asked === 'string' ? asked : (asked || []).map((b) => b.text || '').join('');
      // The assistant acting on iPad: rename and run go through; a terminal command can't (there is none).
      if (turn.includes('Results of what you asked Tandem to do')) return answer('Done on iPad.');
      if (turn.includes('Request: tidy for iPad')) {
        return answer('Tidying.\n<tandem-rename path="tidy_me.py" to="lib/tidy_me.py"/>\n<tandem-terminal>ls</tandem-terminal>\n<tandem-run path="lib/tidy_me.py"/>');
      }
      const text = 'Loop until DONE.\n\n<tandem-file path="ask.py">\nwhile True:\n    raw = input("Number or DONE: ")\n    if raw == "DONE":\n        break\n    print(float(raw) * 2)\n</tandem-file>\n\n- Loop until DONE\n';
      answer(text);
      function answer(reply) {
        json(200, { id: 'msg_1', type: 'message', role: 'assistant', model: JSON.parse(body).model, content: [{ type: 'text', text: reply }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
      }
    });
  });
  return new Promise((resolve) => server.listen(18092, '127.0.0.1', () => resolve({ server, seen })));
}

(async () => {
  const fake = await fakeAnthropic();
  // A stand-in for Oracle's ORDS REST-Enabled SQL, for the SQL workspace's Oracle connections.
  const { startMockOrds } = await import(require('node:url').pathToFileURL(path.join(__dirname, '..', '..', 'packaging', 'mock-ords.mjs')).href);
  const ords = await startMockOrds();
  const browser = await playwright[engine].launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
  currentPage = page;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const bodies = [];
  page.on('response', async (r) => {
    try {
      bodies.push(await r.text());
    } catch {}
  });
  // Staging builds open on the projects page; this device's project is at #/device.
  await page.goto(base + '#/device');
  const token = await page.evaluate(() => JSON.parse(document.getElementById('tandem-runtime').textContent).token);
  const api = (path, method = 'GET', body) =>
    page.evaluate(
      async ([path, method, body, token]) => {
        const r = await fetch(path, { method, headers: { 'x-tandem-token': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return r.json();
      },
      [path, method, body, token]
    );

  check(await page.evaluate(() => crossOriginIsolated), 'page is cross-origin isolated (shared memory for input and the debugger)');
  // A fresh project for this test.
  const name = `Test ${Date.now() % 100000}`;
  await api('/api/projects', 'POST', { name, create: true });
  const put = (path, text) => api('/api/file', 'POST', { path, text });
  await put('ask.py', "n = float(input('Your number: '))\nprint(n * 2)\n");
  await put('stats.py', 'def average(xs):\n    total = sum(xs)\n    return total / len(xs)\n\nprices = [120, 95, 140]\nmean = average(prices)\nprint(f"Mean: {mean}")\n');
  await put('writes.py', "open('out.txt', 'w').write('from python')\nprint('wrote')\n");
  await put('loop.py', 'i = 0\nwhile True:\n    i += 1\n');
  await put('pkgs.py', "import numpy\nimport stats\nfrom tabulate import tabulate\nprint(tabulate([['KL', 120]], headers=['city', 'price']))\n");
  const nbCells = [
    'x = 10',
    'print(x * 2.0)',
    "name = input('Name? ')\nprint('hi', name)",
    "from IPython.display import HTML\nHTML('<b>bold</b> text')",
    'i = 0\nwhile True:\n    i += 1',
    "import numpy as np\nimport pandas as pd\nimport matplotlib.pyplot as plt\ndf = pd.DataFrame({'x': np.arange(3), 'y': [2, 4, 6]})\nplt.plot(df.x, df.y)\nplt.show()\ndf",
  ];
  await put('nb.ipynb', JSON.stringify({
    cells: nbCells.map((source, i) => ({ id: `cell${i}`, cell_type: 'code', metadata: {}, source, execution_count: null, outputs: [] })),
    metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' } },
    nbformat: 4,
    nbformat_minor: 5,
  }));
  await put('keys.ipynb', JSON.stringify({
    cells: ['a = 1', 'b = 2\nc = 3', "print('third', a + b)"].map((source, i) => ({ id: `key${i}`, cell_type: 'code', metadata: {}, source, execution_count: null, outputs: [] })),
    metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' } },
    nbformat: 4,
    nbformat_minor: 5,
  }));
  await put('complete.py', "clean = ' Python '.strip()\n");
  for (const [file, text] of Object.entries(trackpad.FILES)) await put(file, text);
  await put('typo.py', 'import json.decodr\n');
  await put('tidy_me.py', "print('tidied')\n");
  await put('lab.sql', ORACLE_LAB);
  await put('q.sql', "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);\nINSERT INTO notes (body) VALUES ('hi'), ('there');\nSELECT count(*) AS n FROM notes;\n");
  await put('readdb.py', "import sqlite3\nc = sqlite3.connect('practice.db')\nprint('students', c.execute('select count(*) from students').fetchone()[0], 'notes', c.execute('select count(*) from notes').fetchone()[0])\n");
  await put('readcsv.py', "import csv\nrows = list(csv.reader(open('data.csv')))\nprint('rows', len(rows), rows[1])\n");
  if (FULL) await put('chart.py', 'import numpy as np\nimport pandas as pd\nimport matplotlib.pyplot as plt\ndata = pd.DataFrame({"x": np.arange(1, 6), "y": [2, 4, 6, 8, 10]})\nprint(data)\nplt.plot(data["x"], data["y"])\nplt.title("Runtime Test")\nplt.show()\n');
  await page.reload();
  await page.locator('.runtime-status.tone-up').waitFor({ timeout: 120000 });
  check((await page.locator('.runtime-status').innerText()).startsWith('Python 3.'), `runtime: ${await page.locator('.runtime-status').innerText()}`);

  const run = page.getByRole('button', { name: 'Run', exact: true });
  const output = () => page.locator('.output-lines').first().innerText();

  await page.getByRole('treeitem', { name: 'ask.py' }).click();
  await run.click();
  await page.locator('.line-partial', { hasText: 'Your number' }).waitFor({ timeout: 60000 });
  await page.locator('.run-input-field').fill('21');
  await page.keyboard.press('Enter');
  await run.waitFor({ timeout: 60000 });
  // The last lines can land just after the Run button comes back.
  let text = '';
  for (let i = 0; i < 40; i++) {
    text = await output();
    if (text.includes('Your number: 21') && text.includes('42.0')) break;
    await page.waitForTimeout(250);
  }
  check(text.includes('Your number: 21') && text.includes('42.0'), `input(): typed 21, printed 42.0 (output: ${JSON.stringify(text)})`);

  await run.click();
  await page.getByRole('button', { name: 'End input' }).click();
  await page.getByRole('button', { name: 'Ask AI to fix' }).waitFor({ timeout: 60000 });
  check((await page.locator('.callout-error').innerText()).includes('EOFError in ask.py, line 1'), 'End input: real EOFError with its line');

  // A misspelt module of an installed package (sklearn.dataset): the closest real
  // name, and no Install button (installing wouldn't help).
  await page.getByRole('treeitem', { name: 'typo.py' }).click();
  await run.click();
  await page.locator('.callout-error', { hasText: 'ModuleNotFoundError' }).waitFor({ timeout: 60000 });
  const typo = await page.locator('.callout-error').innerText();
  check(
    typo.includes("Did you mean 'json.decoder'?") && typo.includes('Installing won’t help') && !(await page.locator('.callout-error').getByRole('button', { name: /^Install/ }).count()),
    `A misspelt module: a suggestion and no Install button (${typo.replace(/\s+/g, ' ').slice(0, 220)})`
  );

  await page.getByRole('treeitem', { name: 'writes.py' }).click();
  await run.click();
  await run.waitFor({ timeout: 60000 });
  await page.waitForTimeout(500);
  const files = (await api('/api/files')).files.map((f) => f.path);
  check(files.includes('out.txt'), 'files the program writes are saved to the project');

  await page.getByRole('treeitem', { name: 'loop.py' }).click();
  await run.click();
  await page.waitForTimeout(2000);
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Stop' }).first().click();
  await run.waitFor({ timeout: 15000 });
  // Generous: CI simulators can be slow; Stop always ends the run within 1.5 s of reaching the app.
  // STOP_BUDGET_MS: the iPad simulator on GitHub's Macs needs more (10-12 s seen).
  const budget = Number(process.env.STOP_BUDGET_MS) || 10000;
  check(Date.now() - t0 < budget, `Stop ended an endless loop in ${Date.now() - t0} ms (allowed ${budget} ms)`);

  await page.getByRole('treeitem', { name: 'stats.py' }).click();
  await page.getByRole('button', { name: 'More ways to run' }).click();
  await page.getByRole('menuitem', { name: /Step through/ }).click();
  const bar = page.locator('.banner-session');
  const at = (n) => bar.getByText(new RegExp(`Next line: ${n}\\b|line ${n}\\b`)).waitFor({ timeout: 60000 });
  await at(1);
  await bar.getByRole('button', { name: 'Next' }).click();
  await at(5);
  await bar.getByRole('button', { name: 'Next' }).click();
  await at(6);
  await bar.getByRole('button', { name: 'Into' }).click();
  await at(2);
  await bar.getByRole('button', { name: 'Next' }).click();
  await at(3);
  await page.getByRole('tab', { name: /Variables/ }).click();
  check((await page.locator('.var-group').first().innerText()).includes('355'), 'Step through: into average(), local total = 355');
  await bar.getByRole('button', { name: 'Out' }).click();
  await at(7);
  await bar.getByRole('button', { name: 'Continue' }).click();
  await bar.getByText(/Finished/).waitFor({ timeout: 60000 });
  check(true, 'Step through: out and continue to the end');
  await bar.getByRole('button', { name: 'Close' }).click();

  if (FULL) {
    await page.getByRole('tab', { name: 'Output' }).click();
    await page.getByRole('treeitem', { name: 'chart.py' }).click();
    await run.click();
    await run.waitFor({ timeout: 180000 });
    check((await output()).includes('4  5  10'), 'numpy + pandas: DataFrame printed');
    await page.getByRole('tab', { name: /Charts/ }).click();
    await page.locator('.figure-image').first().waitFor({ timeout: 20000 });
    check(true, 'matplotlib: real chart shown');
  }

  // Wallpaper: the person's photo is kept by the app and drawn lined up with
  // the screen, following the window (the app reports where it is).
  await page.evaluate(async (token) => {
    const c = document.createElement('canvas');
    c.width = 200;
    c.height = 150;
    c.getContext('2d').fillRect(0, 0, 200, 150);
    const image = c.toDataURL('image/jpeg');
    await fetch('/api/wallpaper', { method: 'PUT', headers: { 'x-tandem-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ image, name: 'wall.jpg', luminance2: 0.1, width: 200, height: 150 }) });
  }, token);
  await page.reload();
  const place = (g) => page.evaluate((g) => { window.__tandemScreen = g; window.dispatchEvent(new Event('tandem-screen')); }, g);
  await place({ sw: 1180, sh: 820, x: 150, y: 120, w: 900, h: 600 });
  await page.waitForFunction(() => document.body.dataset.wallpaperFit === 'screen', null, { timeout: 20000 });
  const wallVars = () => page.evaluate(() => [document.body.style.getPropertyValue('--wallpaper-size'), document.body.style.getPropertyValue('--wallpaper-position')]);
  check(JSON.stringify(await wallVars()) === JSON.stringify(['1180px 885px', '-150px -152.5px']), 'wallpaper photo kept by the app, lined up with the screen');
  await place({ sw: 1180, sh: 820, x: 0, y: 0, w: 1180, h: 820 });
  check((await wallVars())[1] === '0px -32.5px' && (await page.evaluate(() => document.documentElement.dataset.windowed)) === 'false', 'wallpaper follows the window (full screen)');

  // Add files…: files from elsewhere (any kind) are copied into the project.
  const picker = page.locator('.sidebar-inner input[type=file]');
  const csv = 'city,price\nKL,120\nPenang,95\n';
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  await picker.setInputFiles([
    { name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
    { name: 'logo.png', mimeType: 'image/png', buffer: png },
  ]);
  await page.getByRole('treeitem', { name: 'logo.png' }).waitFor({ timeout: 20000 });
  check((await api('/api/file?path=data.csv')).text === csv, 'Add files…: a CSV is copied into the project, byte for byte');
  check((await api('/api/files')).files.some((f) => f.path === 'logo.png'), 'Add files…: an image is added too');
  await picker.setInputFiles([{ name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from('other') }]);
  await page.getByRole('treeitem', { name: 'data (2).csv' }).waitFor({ timeout: 20000 });
  check((await api('/api/file?path=data.csv')).text === csv, 'Add files…: a taken name becomes data (2).csv, nothing is overwritten');
  await page.getByRole('treeitem', { name: 'readcsv.py' }).click();
  await run.click();
  await run.waitFor({ timeout: 60000 });
  let csvOut = '';
  for (let i = 0; i < 40 && !csvOut.includes('rows 3'); i++) {
    csvOut = await output();
    await page.waitForTimeout(250);
  }
  check(csvOut.includes("rows 3 ['KL', '120']"), `Python reads the added CSV (output: ${JSON.stringify(csvOut)})`);

  // Notebooks: one Python per notebook, so state carries over between cells.
  await page.getByRole('treeitem', { name: 'nb.ipynb' }).click();
  await page.locator('.notebook .nb-cell').first().waitFor({ timeout: 20000 });
  const cellOut = (n) => page.locator('.nb-cell').nth(n).locator('.nb-outputs');
  const runCell = (n) => page.getByRole('button', { name: `Run cell ${n + 1}`, exact: true }).click();
  await runCell(0);
  await runCell(1);
  await cellOut(1).getByText('20.0').waitFor({ timeout: 120000 });
  check(true, 'notebook: x = 10, then print(x * 2.0) → 20.0');
  await page.getByRole('button', { name: 'Restart', exact: true }).click();
  await page.locator('.nb-kernel.is-idle').waitFor({ timeout: 120000 });
  await runCell(1);
  await cellOut(1).getByText(/NameError/).waitFor({ timeout: 60000 });
  check(true, 'notebook: after Restart, x is gone (NameError)');
  await runCell(0);
  await runCell(1);
  await cellOut(1).getByText('20.0').waitFor({ timeout: 60000 });
  check(true, 'notebook: run cell 1 again → 20.0');
  await runCell(2);
  await page.locator('.nb-input input').waitFor({ timeout: 60000 });
  await page.locator('.nb-input input').fill('Ada');
  await page.keyboard.press('Enter');
  await cellOut(2).getByText('hi Ada').waitFor({ timeout: 60000 });
  check((await cellOut(2).innerText()).includes('Name? Ada'), 'notebook: input() asks in the notebook');
  await runCell(3);
  await cellOut(3).locator('.nb-html b').waitFor({ timeout: 60000 });
  check(true, 'notebook: rich HTML output (IPython.display)');
  await runCell(4);
  await page.locator('.nb-cell').nth(4).locator('.nb-count', { hasText: '[*]' }).waitFor({ timeout: 30000 }).catch(async () => {
    throw new Error(`loop cell didn't start: kernel "${await page.locator('.nb-kernel').innerText()}", counts ${JSON.stringify(await page.locator('.nb-count').allInnerTexts())}`);
  });
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: 'Interrupt' }).click();
  await cellOut(4).getByText(/KeyboardInterrupt/).waitFor({ timeout: 20000 });
  check(true, 'notebook: Interrupt stops an endless loop');
  if (FULL) {
    await runCell(5);
    await cellOut(5).locator('table').waitFor({ timeout: 180000 }).catch(async () => {
      throw new Error(`no table; cell output: ${(await cellOut(5).innerText().catch(() => '(none)')).slice(0, 1500)}`);
    });
    await cellOut(5).locator('img').waitFor({ timeout: 30000 });
    check(true, 'notebook: pandas table and matplotlib chart below the cell');
  }
  await page.waitForTimeout(1500);
  const savedNb = JSON.parse((await api('/api/file?path=nb.ipynb')).text);
  check(savedNb.nbformat === 4 && savedNb.cells[1].outputs.some((o) => String(o.text).includes('20.0')), 'notebook: saved as .ipynb with its outputs');

  // A Magic Keyboard in a notebook, as in Jupyter and Colab.
  await page.getByRole('treeitem', { name: 'keys.ipynb' }).click();
  await page.locator('.nb-cell[data-cell="3"]').waitFor({ timeout: 20000 });
  const where = () =>
    page.evaluate(() => {
      const c = document.querySelector('.nb-cell.is-selected');
      const a = document.activeElement;
      return {
        cell: Number(c?.dataset.cell),
        command: !!c?.hasAttribute('data-command'),
        editing: !!(c && a?.closest('.monaco-editor') && c.contains(a)),
        cells: document.querySelectorAll('.nb-cell').length,
        markdown: !!c?.classList.contains('is-markdown'),
      };
    });
  const expectAt = async (want, label) => {
    let now = await where();
    for (let i = 0; i < 20 && Object.entries(want).some(([k, v]) => now[k] !== v); i++) {
      await page.waitForTimeout(100);
      now = await where();
    }
    check(Object.entries(want).every(([k, v]) => now[k] === v), `${label} (${JSON.stringify(now)})`);
  };
  const keyCell = (n) => page.locator(`.nb-cell[data-cell="${n}"]`);
  await keyCell(1).locator('.view-lines').click();
  await expectAt({ cell: 1, editing: true, command: false }, 'keyboard: click into cell 1 to type');
  await page.keyboard.press('ArrowDown');
  await expectAt({ cell: 2, editing: true }, 'keyboard: ↓ on the last line goes into the cell below');
  await page.keyboard.press('ArrowDown');
  await expectAt({ cell: 2, editing: true }, 'keyboard: ↓ inside a two-line cell stays in it');
  await page.keyboard.press('ArrowDown');
  await expectAt({ cell: 3, editing: true }, 'keyboard: ↓ again goes on to cell 3');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expectAt({ cell: 2, editing: true }, 'keyboard: ↑ comes back into cell 2 at its end (one more ↑ stays in it)');
  await page.keyboard.press('ArrowUp');
  await expectAt({ cell: 1, editing: true }, 'keyboard: ↑ on the first line goes into the cell above');
  await page.keyboard.press('Escape');
  await expectAt({ cell: 1, command: true, editing: false }, 'keyboard: Escape leaves the cell (command mode)');
  await page.keyboard.press('b');
  await expectAt({ cell: 2, cells: 4, command: true }, 'keyboard: B adds a cell below');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expectAt({ cell: 2, cells: 3, command: true }, 'keyboard: D D deletes it');
  await page.keyboard.press('k');
  await expectAt({ cell: 1, command: true }, 'keyboard: K selects the cell above');
  await page.keyboard.press('a');
  await expectAt({ cell: 1, cells: 4, command: true }, 'keyboard: A adds a cell above');
  await page.keyboard.press('m');
  await expectAt({ cell: 1, markdown: true, command: true }, 'keyboard: M makes it Markdown');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await page.keyboard.press('j');
  await expectAt({ cell: 2, cells: 3, command: true }, 'keyboard: D D, then J selects the cell below');
  await page.keyboard.press('Enter');
  await expectAt({ cell: 2, editing: true, command: false }, 'keyboard: Enter edits the selected cell');
  await page.keyboard.press('Shift+Enter');
  await expectAt({ cell: 3, command: true, editing: false }, 'keyboard: Shift+Enter runs it and selects the next cell');
  await keyCell(2).locator('.nb-count', { hasText: /\[\d+\]/ }).waitFor({ timeout: 60000 });
  check((await keyCell(3).locator('.nb-count').innerText()).trim() === '[ ]' && (await keyCell(1).locator('.nb-count').innerText()).trim() === '[ ]', 'keyboard: Shift+Enter ran that cell and no other');
  await page.keyboard.press('Shift+Enter');
  await expectAt({ cell: 4, cells: 4, editing: true }, 'keyboard: Shift+Enter on the last cell adds a cell to type in');
  await keyCell(3).getByText(/NameError/).waitFor({ timeout: 60000 });
  check(true, "keyboard: and ran the last cell (NameError: cell 1, a = 1, wasn't run)");

  // ⌘P (Ctrl+P), tabs by keyboard, text size from the iPad's menu.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+p');
  await page.locator('.quick-open input').waitFor({ timeout: 5000 });
  // (Typing goes to the box once it has the focus; a moment earlier, to the notebook.)
  await page.waitForFunction(() => document.activeElement?.matches?.('.quick-open input'), null, { timeout: 5000 });
  await page.keyboard.type('typ');
  const firstFound = await page.locator('.quick-open [role="option"]').first().innerText();
  check(firstFound.startsWith('typo.py'), `Ctrl/⌘+P: typing part of a name finds the file (${firstFound.split('\n')[0]})`);
  await page.keyboard.press('Enter');
  const activeTab = () => page.locator('.tab-label[aria-selected="true"]').innerText();
  await page.waitForFunction(() => document.querySelector('.tab-label[aria-selected="true"]')?.textContent.includes('typo.py'));
  check(!(await page.locator('.quick-open').count()), 'Ctrl/⌘+P: Enter opens it and closes the list');
  await page.keyboard.press('Control+Tab');
  const afterTab = await activeTab();
  check(!afterTab.includes('typo.py'), `Ctrl+Tab: the next tab (${afterTab.trim()})`);
  await page.keyboard.press('Control+Shift+Tab');
  check((await activeTab()).includes('typo.py'), 'Ctrl+Shift+Tab: back to the previous tab');
  await page.keyboard.press('Control+1');
  const tabs = await page.locator('.tab-label').allInnerTexts();
  check((await activeTab()) === tabs[0], `Ctrl/⌘+1: the first tab (${tabs[0].trim()})`);
  const editorFont = () => page.evaluate(() => getComputedStyle(document.querySelector('.monaco-editor .view-lines')).fontSize);
  const menu = (name) => page.evaluate((n) => window.dispatchEvent(new CustomEvent('tandem:command', { detail: n })), name);
  const before = await editorFont();
  await menu('font-bigger');
  await page.waitForFunction((b) => getComputedStyle(document.querySelector('.monaco-editor .view-lines')).fontSize !== b, before);
  const bigger = await editorFont();
  await menu('font-reset');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.monaco-editor .view-lines')).fontSize === '14px');
  check(parseFloat(bigger) === parseFloat(before) + 1, `⌘= / ⌘0 (iPad menu): text ${before} → ${bigger} → 14px`);

  await page.getByRole('treeitem', { name: 'stats.py' }).click();

  // Packages: what the code imports, what Pyodide provides, and pure-Python
  // packages from PyPI kept with the project.
  await page.locator('.runtime-status').click();
  await page.getByRole('button', { name: 'Packages…' }).click();
  await page.getByText('Imported by your code, but not installed').waitFor({ timeout: 60000 });
  const missingText = await page.locator('.env-missing').allInnerTexts();
  check(missingText.length === 1 && missingText[0].includes('tabulate'), `Packages: tabulate is missing; numpy (Pyodide) and stats (the project's own) aren't (${JSON.stringify(missingText)})`);
  check((await page.locator('.env-packages').innerText()).includes('numpy'), 'Packages: numpy is listed as included with Pyodide');
  // A name as code imports it is the package that provides it: sklearn is scikit-learn.
  await page.getByLabel('Package name').fill('sklearn');
  await page.getByRole('button', { name: 'Install…' }).click();
  await page.locator('.env-command').waitFor({ timeout: 10000 });
  const sk = await page.locator('.env-approval').innerText();
  check(
    (await page.locator('.env-command').innerText()) === 'micropip.install(["scikit-learn"])' && sk.includes('sklearn is the name you import'),
    `Packages: typing sklearn installs scikit-learn (${sk.replace(/\s+/g, ' ').slice(0, 200)})`
  );
  await page.locator('.env-approval').getByRole('button', { name: 'Cancel' }).click();
  await page.getByLabel('Package name').fill('');
  if (FULL) {
    await page.locator('.env-missing input').first().check();
    await page.getByRole('button', { name: 'Install selected…' }).click();
    check((await page.locator('.env-command').innerText()) === 'micropip.install(["tabulate"])', 'Packages: the exact install is shown before it runs');
    await page.getByRole('button', { name: 'Install', exact: true }).click();
    await page.locator('.env-job-head').getByText(/Installed tabulate\.|didn’t|couldn’t|failed|PyPI|compiled/).waitFor({ timeout: 240000 });
    const jobText = await page.locator('.env-job-head').innerText();
    check(jobText.includes('Installed tabulate.'), `Packages: tabulate installed from PyPI (${jobText} / ${(await page.locator('.env-log').innerText().catch(() => '')).slice(-600)})`);
    const kept = JSON.parse((await api('/api/file?path=.tandem/packages.json')).text);
    check(kept.pypi.length === 1 && kept.pypi[0].name === 'tabulate' && kept.pypi[0].file.endsWith('.whl'), `Packages: only the tabulate wheel is kept with the project (${JSON.stringify(kept).slice(0, 300)})`);
    check(kept.pyodide.length === 0, `Packages: no Pyodide packages recorded for a pure-Python install (${JSON.stringify(kept.pyodide).slice(0, 200)})`);
    await page.locator('.dialog-env [aria-label=Close]').click();
    await page.getByRole('treeitem', { name: 'pkgs.py' }).click();
    await run.click();
    await run.waitFor({ timeout: 60000 });
    let pkgOut = '';
    for (let i = 0; i < 40 && !pkgOut.includes('KL'); i++) {
      pkgOut = await output();
      await page.waitForTimeout(250);
    }
    check(pkgOut.includes('city') && pkgOut.includes('KL') && !pkgOut.includes("couldn't load"), `Python uses the installed package in a fresh run (output: ${JSON.stringify(pkgOut)})`);
  } else {
    await page.locator('.dialog-env [aria-label=Close]').click();
  }

  // Code completion (Jedi inside Python on iPad): what can follow "clean.", with notes.
  if (FULL) {
    // Its own file: typing here doesn't change files other checks use.
    await page.getByRole('treeitem', { name: 'complete.py' }).click();
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('clean.');
    await page.locator('.suggest-widget.visible .monaco-list-row').first().waitFor({ timeout: 120000 });
    const rows = (await page.locator('.suggest-widget.visible .monaco-list-row').allInnerTexts()).join(' | ');
    // The list is alphabetical and only the visible rows exist on the page.
    check(/capitalize|casefold|center|count/.test(rows), `completion: str methods after "clean." (${rows.slice(0, 160)})`);
    await page.keyboard.press('Escape');
    // Parameter hints inside the call: str.split's arguments.
    await page.keyboard.type('split(');
    const hints = page.locator('.parameter-hints-widget.visible');
    await hints.waitFor({ timeout: 60000 });
    const hintText = await hints.innerText();
    check(/sep/.test(hintText) && /maxsplit/.test(hintText), `parameter hints: split(sep, maxsplit) (${hintText.replace(/\s+/g, ' ').slice(0, 80)})`);
    await page.keyboard.press('Escape');
    // Problems as you type: a name that isn't defined is underlined.
    await page.keyboard.press('End');
    await page.keyboard.type('\nprint(nowhere');
    await page.locator('.monaco-editor .squiggly-warning, .monaco-editor .squiggly-error').first().waitFor({ timeout: 60000 }).then(
      () => check(true, 'problems: a name that is not defined is underlined'),
      () => check(false, 'problems: a name that is not defined is underlined')
    );
  }

  // SQL workspace: real SQLite in the page; the database is a file in the project.
  await page.getByRole('radio', { name: 'SQL' }).click();
  await page.getByRole('button', { name: 'Create the practice database' }).click();
  await page.locator('.db-table-name', { hasText: 'students' }).waitFor({ timeout: 60000 });
  await page.locator('.db-table-name', { hasText: 'students' }).click();
  await page.locator('.sql-grid tbody tr').first().waitFor({ timeout: 20000 });
  check((await page.locator('.sql-grid tbody tr').count()) === 12, 'SQL: practice database created; students table shows its 12 rows');
  await page.getByRole('treeitem', { name: 'q.sql' }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.locator('.db-table-name', { hasText: 'notes' }).waitFor({ timeout: 20000 });
  const metas = await page.locator('.sql-meta').allInnerTexts();
  check(metas.length === 3 && metas[1].startsWith('2 rows changed') && metas[2].startsWith('1 row'), `SQL: CREATE, INSERT and SELECT ran (${metas.join(' ; ')})`);
  await page.getByRole('radio', { name: 'Python' }).click();
  await page.getByRole('treeitem', { name: 'readdb.py' }).click();
  await run.click();
  await run.waitFor({ timeout: 60000 });
  let dbOut = '';
  for (let i = 0; i < 40 && !dbOut.includes('students'); i++) {
    dbOut = await output();
    await page.waitForTimeout(250);
  }
  check(dbOut.includes('students 12 notes 2'), `SQL: Python's sqlite3 reads the saved database (output: ${JSON.stringify(dbOut)})`);

  // Oracle: the app keeps the connection (password in the Keychain) and sends the SQL.
  await checkOracle(page, {
    mock: ords,
    check,
    readSecret: async () => (await api('/api/secure?name=connections')).value,
    listed: async () => (await api('/api/oracle/connections')).connections,
  });
  await api(`/api/oracle/connections?id=${(await api('/api/oracle/connections')).connections[0].id}`, 'DELETE');
  check((await api('/api/oracle/connections')).connections.length === 0, 'Oracle: removing the connection forgets it');
  await page.reload();
  await page.locator('.runtime-status.tone-up').waitFor({ timeout: 120000 });
  await page.getByRole('radio', { name: 'Python' }).click();

  // AI: the app adds the key; the page never sees it.
  await api('/api/ai/settings', 'PUT', { provider: 'anthropic', base_url: 'http://127.0.0.1:18092', api_key: KEY, model: 'claude-opus-5-5', activate: true });
  await page.reload();
  await page.locator('.ai-model-tag').waitFor({ timeout: 60000 });
  await page.getByRole('treeitem', { name: 'ask.py' }).click();
  await run.click();
  await page.getByRole('button', { name: 'End input' }).click();
  await page.getByRole('button', { name: 'Ask AI to fix' }).click();
  await page.getByRole('button', { name: /^Accept/ }).first().waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: /^Accept/ }).first().click();
  await page.waitForTimeout(1500);
  const fixed = await api('/api/file?path=ask.py');
  check(fixed.text.includes('Number or DONE'), 'Ask AI to fix → review → accept: file updated');

  // Files in the chat: 📎 from this device, a project file dragged from the Files list.
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await page.locator('.composer input[type="file"]').setInputFiles([
    { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Type DONE to stop.\n') },
  ]);
  await page.locator('.attachment-chip').nth(1).waitFor({ timeout: 10000 });
  check(
    (await page.locator('.attachment-chip').count()) === 2 && (await page.locator('.attachment-chip .attachment-thumb').count()) === 1,
    'chat: 📎 adds an image (with a preview) and a text file to the message'
  );
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('application/x-tandem-path', 'stats.py');
    const el = document.querySelector('.assistant-inner');
    el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.locator('.composer .context-chip', { hasText: 'stats.py' }).waitFor({ timeout: 5000 });
  check(true, 'chat: a project file dropped from the Files list is added too');
  const seenBefore = fake.seen.length;
  await page.getByRole('textbox', { name: 'Message the assistant' }).fill('What do these show?');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 100 && fake.seen.length === seenBefore; i++) await page.waitForTimeout(200);
  const sentTurn = JSON.parse(fake.seen.at(-1)?.body || '{}').messages?.at(-1);
  const blocks = Array.isArray(sentTurn?.content) ? sentTurn.content : [];
  const sentText = blocks.find((b) => b.type === 'text')?.text || '';
  check(
    blocks[0]?.type === 'image' && blocks[0].source?.data === PNG && sentText.includes('<attached-file name="notes.txt">\nType DONE to stop.') &&
      sentText.includes('File stats.py') && sentText.includes('What do these show?'),
    `chat: the model got the image, the text file and the project file (${blocks.map((b) => b.type).join(', ')})`
  );
  check((await page.locator('.msg-user .attachment-chip').count()) === 2 && !(await page.locator('.composer .context-chip').count()), 'chat: the files show in the sent message and leave the composer');
  // The assistant acting on iPad (Ask first): rename, then run; no terminal here.
  await page.getByRole('button', { name: 'Send' }).waitFor({ timeout: 60000 }); // the answer before is in
  await page.getByRole('textbox', { name: 'Message the assistant' }).fill('tidy for iPad');
  await page.keyboard.press('Enter');
  const actCard = (name) => page.locator('.ai-action', { hasText: name }).last();
  await actCard('Move tidy_me.py to lib').locator('button', { hasText: 'Move' }).waitFor({ timeout: 60000 });
  const told = JSON.parse(fake.seen.at(-1).body).system || '';
  check(told.includes('<tandem-rename') && told.includes('<tandem-download') && !told.includes('<tandem-terminal>'), 'iPad: the assistant is told it can rename and download here, and that there is no terminal');
  check((await page.locator('.msg-assistant .msg-body', { hasText: 'can’t run terminal commands' }).count()) >= 1, 'iPad: a terminal command it asks for anyway is left out, and it says so');
  await actCard('Move tidy_me.py to lib').locator('button', { hasText: 'Move' }).click();
  await actCard('Run tidy_me.py').locator('button', { hasText: 'Run' }).waitFor({ timeout: 30000 });
  const listed = (await api('/api/files')).files.map((f) => f.path);
  check(listed.includes('lib/tidy_me.py') && !listed.includes('tidy_me.py'), 'iPad: Move put the file in its folder in the project');
  await actCard('Run tidy_me.py').locator('button', { hasText: 'Run' }).click();
  await page.locator('.msg-assistant .msg-body', { hasText: 'Done on iPad.' }).waitFor({ timeout: 120000 });
  const back = JSON.parse(fake.seen.at(-1).body).messages.at(-1).content;
  const backText = typeof back === 'string' ? back : back.map((b) => b.text || '').join('');
  check(/^From Tandem \(not the developer\): Results/m.test(backText) && /Move tidy_me\.py to lib\/tidy_me\.py: renamed/.test(backText) && /tidied/.test(backText),
    'iPad: it ran the file where it is now, and the results went back to the model as Tandem’s');

  check(fake.seen.some((s) => s.path.startsWith('/v1/messages') && s.auth.includes(KEY)), 'the app sent the key to the provider');
  check(!bodies.some((b) => b.includes(KEY)), 'the key never reached the page');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);

  // The Magic Keyboard's trackpad, on this page as the iPad shows it (a
  // "Macintosh" with a touch screen, so the editor takes its iPad path): two-
  // finger scrolling, clicks (double, triple, Shift, ⌥, two-finger, ⌘), dragging,
  // and a pinch, which the app turns into ⌘+ / ⌘− (e2e/touchpadChecks.cjs).
  {
    // A file that isn't text, as bytes (Download from its menu gives the same bytes back).
    await page.evaluate(
      ([token, name, bytes]) => fetch(`/api/raw?path=${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'x-tandem-token': token }, body: new Uint8Array(bytes) }),
      [token, trackpad.PNG_NAME, [...trackpad.PNG]]
    );
    const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, ...trackpad.IPAD_CONTEXT });
    await trackpad.asIpad(context);
    const pad = await context.newPage();
    currentPage = pad;
    const padErrors = [];
    // (Monaco's clipboard help for Safari cancels its last write on each click: in
    // Chromium dressed as an iPad, an unhandled "Canceled".)
    pad.on('pageerror', (e) => e.message !== 'Canceled' && padErrors.push(e.message));
    await pad.goto(base + '#/device');
    await pad.locator('.runtime-status.tone-up').waitFor({ timeout: 120000 });
    await trackpad.touchpadChecks(pad, { check: (ok, message) => check(ok, `trackpad: ${message}`), mac: true, pinch: 'app', definitions: FULL,
      // (Kept with the simulator's screenshots when the iPad app's job runs this.)
      shot: (name) => pad.screenshot({ path: `ipad-simulator-trackpad-${name}.png` }) });
    // A finger on the screen: Run takes a tap a little outside the drawn button
    // (touch screens get a taller target; the top bar is below the status bar).
    if (await pad.evaluate(() => matchMedia('(any-pointer: coarse)').matches)) {
      await pad.getByRole('treeitem', { name: 'pad_helper.py', exact: true }).click();
      const run = await pad.locator('.split-main').boundingBox();
      await pad.touchscreen.tap(run.x + run.width / 2, run.y - 7);
      const ran = await pad.locator('.run-control-active').waitFor({ timeout: 30000 }).then(() => true, () => false);
      check(ran, 'finger: a tap just above the Run button runs the file');
      await pad.getByRole('button', { name: 'Close' }).click({ timeout: 60000 }).catch(() => {});
    } else console.log('(finger: this browser has no touch screen to tap with)');
    check(padErrors.length === 0, `trackpad: no page errors${padErrors.length ? `: ${padErrors.join(' | ')}` : ''}`);
    await context.close();
  }
  await browser.close();
  fake.server.close();
  await ords.close();
  console.log('\nAll iPad checks passed.');
})().catch(async (e) => {
  console.error('FAILED:', e.message.split('\n').slice(0, 3).join(' / '));
  if (currentPage) {
    // (Kept with the simulator's screenshots when the iPad app's job runs this.)
    await currentPage.screenshot({ path: 'ipad-simulator-web-failed.png' }).catch(() => {});
    await currentPage.getByRole('tab', { name: 'Output' }).click({ timeout: 3000 }).catch(() => {});
    console.error('--- results panel ---\n' + (await currentPage.locator('.results').innerText({ timeout: 3000 }).catch(() => '(none)')).slice(0, 3000));
  }
  process.exit(1);
});
