// The assistant changing a notebook's cells, end to end: the built app
// served by the real runtime, and a stand-in AI model (OpenAI-compatible)
// that answers with cell blocks.
//
//   npm run build && node e2e/assistant-notebook.cjs <runtime python> <screenshot dir>
//
// Checks: the model is shown the notebook cell by cell and told how to change
// cells; its answer becomes a change to review (a diff of those cells only);
// Accept puts the new code into cell 3 and adds a cell after it (saved to the
// notebook, the other cells and outputs untouched); Undo restores both.

const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const [PY, OUT = os.tmpdir()] = process.argv.slice(2);
const ROOT = path.resolve(__dirname, '..');
let failures = 0;
const check = (ok, msg) => {
  console.log((ok ? 'ok   ' : 'FAILED: ') + msg);
  if (!ok) failures++;
};

const ANSWER = `Cell 3 divides by zero; divide by the number of values instead.

<tandem-cell path="study.ipynb" cell="3">
mean = sum(values) / len(values)
print("mean", mean)
</tandem-cell>

<tandem-cell path="study.ipynb" cell="new" after="3">
print("done")
</tandem-cell>

- Divide by \`len(values)\`
- A cell that says it finished`;

const seen = [];
const model = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const data = JSON.parse(body || '{}');
    seen.push(data);
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: ANSWER } }] }));
    }, 200);
  });
});

const code = (src, id, outputs = []) => ({ cell_type: 'code', id, metadata: {}, execution_count: outputs.length ? 1 : null, outputs, source: [src] });

(async () => {
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  const modelUrl = `http://127.0.0.1:${model.address().port}/v1`;
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-ai-nb-'));
  const nbPath = path.join(project, 'study.ipynb');
  fs.writeFileSync(
    nbPath,
    JSON.stringify({
      cells: [
        code('values = [3, 4, 5]', 'c1', [{ output_type: 'stream', name: 'stdout', text: ['kept output\n'] }]),
        { cell_type: 'markdown', id: 'm1', metadata: {}, source: ['## The mean'] },
        code('mean = sum(values) / 0\nprint(mean)', 'c3'),
        code('print("last")', 'c4'),
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    })
  );
  const runtime = spawn(PY, ['-m', 'tandem_runtime', 'serve', project, '--port', '0', '--ui', path.join(ROOT, 'dist'), '--print-url'], {
    cwd: path.join(ROOT, 'runtime'),
    env: { ...process.env, TANDEM_CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-ai-nb-cfg-')) },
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  globalThis.lastPage = page;
  page.on('pageerror', (e) => console.log('page error:', e.message));
  await page.goto(url);
  await page.waitForSelector('.assistant-inner', { timeout: 30000 });
  const saved = await page.evaluate(async (base) => {
    const token = JSON.parse(document.getElementById('tandem-runtime').textContent).token;
    const r = await fetch('/api/ai/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-tandem-token': token },
      body: JSON.stringify({ provider: 'openai', base_url: base, api_key: 'sk-test-0123456789abcdef', model: 'stand-in', activate: true }),
    });
    return r.status;
  }, modelUrl);
  check(saved === 200, 'the stand-in model is connected');
  await page.reload();
  await page.locator('.file-row', { hasText: 'study.ipynb' }).click();
  await page.waitForSelector('.nb-cell');
  const cellText = async (i) => (await page.locator('.nb-cell').nth(i).innerText()).replace(/\u00a0/g, ' ');

  const composer = page.locator('.assistant-inner textarea');
  await composer.fill('Fix the division by zero in cell 3');
  await composer.press('Enter');
  const head = page.locator('.proposal-head', { hasText: 'study.ipynb' });
  await head.waitFor({ timeout: 60000 });
  const sent = JSON.stringify(seen.at(-1));
  check(sent.includes('[cell 3, code]') && sent.includes('[cell 2, markdown]'), 'the model is shown the notebook cell by cell');
  check(sent.includes('<tandem-cell path=') && sent.includes('cell=\\"new\\" after='), 'the model is told how to change cells and add one');
  check((await head.innerText()).includes('+'), `a change to review for study.ipynb (${(await head.innerText()).replace(/\s+/g, ' ')})`);

  // The review: a diff of the cells it changes, nothing else of the notebook.
  if (!(await page.locator('.banner-review').count())) await head.click();
  const diff = page.locator('.monaco-diff-editor');
  await diff.waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  const diffText = (await diff.innerText()).replace(/\u00a0/g, ' ');
  check(/# Cell 3/.test(diffText) && /# New cell after cell 3/.test(diffText) && /len\(values\)/.test(diffText), 'the review shows cell 3 and the new cell');
  check(!/"cell_type"|outputs|kept output/.test(diffText), 'the review shows code, not the notebook file');
  await page.screenshot({ path: path.join(OUT, 'ai-notebook-review.png') });

  // Accept: the new code goes into cell 3; a cell is added after it.
  await page.locator('.banner-review').getByRole('button', { name: 'Accept' }).click();
  await page.waitForSelector('.nb-cell');
  await page.waitForFunction(() => document.querySelectorAll('.nb-cell').length === 5, null, { timeout: 15000 }).catch(() => {});
  check((await page.locator('.nb-cell').count()) === 5, 'Accept added one cell');
  // (The cells' editors are laid out again after the review closes: a frame.)
  await page.waitForFunction(() => /len\(values\)/.test((document.querySelectorAll('.nb-cell')[2]?.innerText || '').replace(/\u00a0/g, ' ')), null, { timeout: 10000 }).catch(() => {});
  check(/len\(values\)/.test(await cellText(2)), 'Accept: cell 3 has the new code');
  check(/print\("done"\)/.test(await cellText(3)) && /print\("last"\)/.test(await cellText(4)), 'Accept: the new cell is after cell 3, before the last one');
  check(/kept output/.test(await cellText(0)), 'the other cells and their outputs are as they were');
  await page.screenshot({ path: path.join(OUT, 'ai-notebook-applied.png') });
  // Saved to the notebook file.
  let disk = null;
  for (let i = 0; i < 40; i++) {
    disk = JSON.parse(fs.readFileSync(nbPath, 'utf8'));
    if (disk.cells.length === 5) break;
    await page.waitForTimeout(250);
  }
  const src = (c) => (Array.isArray(c.source) ? c.source.join('') : c.source);
  check(disk.cells.length === 5 && /len\(values\)/.test(src(disk.cells[2])) && src(disk.cells[3]) === 'print("done")', 'the notebook file is saved with the change');
  check(JSON.stringify(disk.cells[0].outputs).includes('kept output'), 'the saved notebook keeps the outputs');

  // Undo: cell 3 as before, the added cell gone.
  await page.locator('.proposal-card').last().getByRole('button', { name: 'Undo' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.nb-cell').length === 4, null, { timeout: 15000 }).catch(() => {});
  check((await page.locator('.nb-cell').count()) === 4 && /sum\(values\) \/ 0/.test(await cellText(2)), 'Undo: cell 3 as before and the added cell removed');

  await browser.close();
  runtime.kill();
  model.close();
  console.log(failures ? `${failures} FAILED` : 'All notebook change checks passed.');
  process.exit(failures ? 1 : 0);
})().catch(async (e) => {
  console.error('FAILED:', e);
  await globalThis.lastPage?.screenshot({ path: path.join(OUT, 'ai-notebook-failed.png') }).catch(() => {});
  process.exit(1);
});
