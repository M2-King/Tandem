// The iPad app connected to an SSH server (CI: the simulator, launched with
// TANDEM_SSH_TEST; see .github/workflows/ipad.yml). Drives the app's page
// from WebKit on the Mac, as ipad/tests/web.cjs does.
//
//   node ipad/tests/ssh.cjs http://127.0.0.1:47831/ <ssh user> [quick]
//
// quick: only that the app signed in and Run works on the server (for each
// further kind of key).
const { webkit } = require('playwright');
const { execFileSync } = require('node:child_process');

const [url, user, mode] = process.argv.slice(2);
let failures = 0;
let unfinished = () => 'none';
let runtimeShown = async () => '';
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAILED:'} ${msg}`);
  if (!ok) failures++;
};

(async () => {
  const browser = await webkit.launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Requests still waiting, shown if a check fails (what the page waits for).
  const pending = new Map();
  page.on('request', (r) => pending.set(r, Date.now()));
  page.on('requestfinished', (r) => pending.delete(r));
  page.on('requestfailed', (r) => pending.delete(r));
  runtimeShown = () =>
    page.evaluate(() => {
      const el = document.querySelector('.runtime-status');
      return el ? `${el.className}: ${el.innerText.replace(/\s+/g, ' ')}` : 'no runtime status';
    });
  unfinished = () =>
    [...pending].map(([r, t]) => `${r.method()} ${r.url()} (${Math.round((Date.now() - t) / 1000)} s)`).join('\n  ') || 'none';
  // The app connects at launch; the page then shows the server.
  // (Just after a launch the app's own server may not be listening yet: try again.)
  for (let i = 0; i < 60; i++) {
    const opened = await page.goto(url, { waitUntil: 'domcontentloaded' }).then(() => true, (e) => (/Could not connect|ECONNREFUSED/i.test(e.message) ? false : Promise.reject(e)));
    if (opened && (await page.locator('.remote-chip').count())) break;
    await page.waitForTimeout(opened ? 5000 : 1000);
  }
  await page.locator('.remote-chip').waitFor({ timeout: 10000 });
  check(true, `the page shows the server: ${(await page.locator('.remote-chip-text').innerText()).trim()}`);
  await page.locator('.remote-chip-ms').waitFor({ timeout: 30000 });
  check(true, `…and the round trip to it: ${(await page.locator('.remote-chip-ms').innerText()).trim()}`);
  check((await page.evaluate(() => document.documentElement.dataset.shell)) === 'ipad', 'in the iPad layout');
  await page.locator('.runtime-status.tone-up').waitFor({ timeout: 120000 });
  check(true, `the server's Python: ${(await page.locator('.runtime-status').innerText()).trim()}`);

  // The file list can be folded away (portrait, small windows); open it first.
  // Folded, it is moved aside and inert, its names still "visible" to
  // Playwright: the list's own state says whether it is open.
  const showFiles = async () => {
    await page.locator('aside.sidebar').first().waitFor({ state: 'attached', timeout: 30000 });
    if (!(await page.locator('aside.sidebar.is-open').count())) await page.locator('button[aria-label="Show files"]:visible').first().click();
    await page.locator('aside.sidebar.is-open [role=treeitem]').first().waitFor({ timeout: 10000 });
  };
  await showFiles();
  await page.getByRole('treeitem', { name: 'main.py' }).click();
  if (await page.locator('.scrim:visible').count()) await page.keyboard.press('Escape');
  await page.locator('.run-control .split-main').click();
  await page.waitForFunction(() => /from the server/.test(document.querySelector('.output-lines')?.innerText || ''), null, { timeout: 120000 });
  check(true, `Run on the server: ${(await page.locator('.output-lines').innerText()).trim().split('\n').pop()}`);
  if (mode === 'quick') {
    await browser.close();
    console.log(failures ? `\n${failures} iPad SSH check(s) FAILED` : '\nSigned in, and Run works on the server.');
    process.exit(failures ? 1 : 0);
  }

  await page.getByRole('tab', { name: 'Terminal' }).click();
  await page.locator('.terminal-host .xterm').waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.locator('.terminal-host').click();
  await page.keyboard.type('echo WHO=$(whoami)\n');
  const who = await page
    .waitForFunction((u) => new RegExp(`WHO=${u}\\b`).test(document.querySelector('.terminal-host')?.innerText || ''), user, { timeout: 30000 })
    .then(() => true, () => false);
  check(who, `the Terminal is a shell on the server as ${user}`);

  // ---- the connection drops (the iPad put away, a network change): the app
  // reconnects by itself; the page, the run and the shell carry on.
  await page.locator('.terminal-host').click();
  await page.keyboard.type('echo SHELL=$$\n');
  await page.waitForFunction(() => /SHELL=\d+/.test(document.querySelector('.terminal-host')?.innerText || ''), null, { timeout: 20000 });
  const shellBefore = (await page.locator('.terminal-host').innerText()).match(/SHELL=(\d+)/)[1];
  await page.evaluate(() => {
    window.__beforeDrop = true;
  });
  await showFiles();
  await page.getByRole('treeitem', { name: 'drop.py' }).click();
  if (await page.locator('.scrim:visible').count()) await page.keyboard.press('Escape');
  await page.locator('.run-control .split-main').click();
  await page.waitForFunction(() => /tick 2\b/.test(document.querySelector('.output-lines')?.innerText || ''), null, { timeout: 60000 });
  try {
    // Every SSH connection of that user, on the server (OpenSSH 9.8 and newer: sshd-session: user@…).
    execFileSync('sudo', ['-n', 'pkill', '-f', `sshd(-session)?: ${user}`]);
  } catch {
    // pkill: 1 when nothing matched
  }
  const tDrop = Date.now();
  await page.waitForFunction(() => /tick 15\b/.test(document.querySelector('.output-lines')?.innerText || ''), null, { timeout: 120000 });
  const ticks = (await page.locator('.output-lines').innerText()).match(/tick \d+/g) || [];
  check(
    ticks.length === 16 && ticks.every((t, i) => t === `tick ${i}`),
    `after the connection dropped, the app reconnected and the run carried on: every tick once (${ticks.length}), back in ${Math.round((Date.now() - tDrop) / 1000)} s`
  );
  check(await page.evaluate(() => window.__beforeDrop === true), 'the page carried on (not reloaded)');
  await page.getByRole('tab', { name: 'Terminal' }).click();
  await page.locator('.terminal-host').click();
  await page.keyboard.type('echo SHELL-AGAIN=$$\n');
  const shellAfter = await page
    .waitForFunction(() => (document.querySelector('.terminal-host')?.innerText || '').match(/SHELL-AGAIN=(\d+)/)?.[1], null, { timeout: 30000 })
    .then((h) => h.jsonValue(), () => null);
  check(shellAfter === shellBefore, `the Terminal is the same shell after reconnecting (PID ${shellBefore} → ${shellAfter})`);

  const ai = await page.evaluate(async () => (await fetch('/api/ai/settings')).status);
  check(ai === 403, 'AI settings stay on the iPad');
  check(errors.length === 0, `no page errors ${errors.join('; ')}`);
  await browser.close();
  console.log(failures ? `\n${failures} iPad SSH check(s) FAILED` : '\nAll iPad SSH checks passed.');
  process.exit(failures ? 1 : 0);
})().catch(async (e) => {
  console.error('FAILED:', e.message);
  console.error(`requests still waiting:\n  ${unfinished()}`);
  console.error(`runtime status: ${await runtimeShown().catch(() => '?')}`);
  process.exit(1);
});
