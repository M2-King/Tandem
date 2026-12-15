// A touchpad (a laptop's, or the trackpad of an iPad's Magic Keyboard), end
// to end: the built app served by the real runtime. The checks themselves are
// in touchpadChecks.cjs (ipad/tests/web.cjs runs them on the iPad app's page).
//
//   npm run build && node e2e/touchpad.cjs <runtime python> <screenshot dir> [chromium|webkit] [--ipad]
//
// --ipad: the page sees what it sees in the iPad app (a "Macintosh" with a
// touch screen), so the code editor takes its iPad path, where a trackpad is a
// mouse and fingers on the screen are touches.

const playwright = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FILES, PAD, PNG, PNG_NAME, touchpadChecks, IPAD_CONTEXT, asIpad } = require('./touchpadChecks.cjs');

const args = process.argv.slice(2);
const IPAD = args.includes('--ipad');
const [PY, OUT = os.tmpdir(), ENGINE = 'chromium'] = args.filter((a) => !a.startsWith('--'));
const ROOT = path.resolve(__dirname, '..');
let failures = 0;
const check = (ok, msg) => {
  console.log((ok ? 'ok   ' : 'FAILED: ') + msg);
  if (!ok) failures++;
};

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-touchpad-'));
  for (const [name, text] of Object.entries(FILES)) fs.writeFileSync(path.join(project, name), text);
  fs.writeFileSync(path.join(project, PNG_NAME), PNG);
  // Enough files for the Files list to scroll.
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(project, `notes_${String(i).padStart(2, '0')}.txt`), `${i}\n`);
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
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...(IPAD ? IPAD_CONTEXT : {}) });
  if (IPAD) await asIpad(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  globalThis.lastPage = page;
  // (Monaco's clipboard help for Safari cancels its last write on each click: in
  // Chromium dressed as an iPad, that shows up as an unhandled "Canceled".)
  page.on('pageerror', (e) => e.message !== 'Canceled' && console.log('page error:', e.message));
  // (Staging builds open on the shared projects page; this device's project is at #/device.)
  await page.goto(url + '#/device');
  if (IPAD) check(await page.evaluate(() => navigator.maxTouchPoints === 5 && /Macintosh/.test(navigator.userAgent)), 'the page sees an iPad (a Macintosh with a touch screen)');

  await touchpadChecks(page, {
    check,
    mac: IPAD || process.platform === 'darwin',
    pinch: 'page',
    filesList: true,
    shot: (name) => page.screenshot({ path: path.join(OUT, `touchpad-${name}${IPAD ? '-ipad' : ''}.png`) }),
  });
  // Nothing above changed the code.
  check(fs.readFileSync(path.join(project, 'pad.py'), 'utf8') === PAD, 'none of this changed the code');

  await browser.close();
  runtime.kill();
  console.log(failures ? `${failures} FAILED` : 'All touchpad checks passed.');
  process.exit(failures ? 1 : 0);
})().catch(async (e) => {
  console.error('FAILED:', e);
  await globalThis.lastPage?.screenshot({ path: path.join(OUT, 'touchpad-failed.png') }).catch(() => {});
  process.exit(1);
});
