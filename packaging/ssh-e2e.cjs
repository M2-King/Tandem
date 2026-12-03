// End-to-end check of projects on an SSH server in the Tandem desktop app.
//
//   node packaging/ssh-e2e.cjs <app: Tandem executable, or the desktop/ folder to run with Electron> <screenshot dir>
//
// Environment:
//   SSH_HOST, SSH_PORT, SSH_USER         a test server (Linux or macOS) with sshd
//   SSH_PASSWORD                         that user's password
//   SSH_KEY                              a private key file the server accepts (no passphrase)
//   SSH_FOLDER                           a project folder there (main.py imports helper.py; a .venv with ipykernel)
//   SSH_FINGERPRINT                      the server's host key, SHA256:… (what the first connection must show)
//   DEVICE_PROJECT                       a project folder on this computer
//   TANDEM_RUNTIME, TANDEM_UI, TANDEM_REMOTE_DIR   for the unpackaged app (desktop/ with Electron)
//
// Checks: first connection shows the host key and connects only once it's
// trusted; without "Also install notebooks and the debugger", nothing is
// installed (the server's python3 runs lite.py): the window shows the
// server, Run and the Terminal run there, notebooks say they need the full
// tools; the assistant and Shared projects aren't offered; Disconnect
// returns to this computer's project and Tandem stops on the server; a
// second connection with the SSH key needs no confirmation and, with the
// box ticked, installs the full tools: Step through and a notebook cell run
// there; a changed host key is refused.

const { _electron: electron } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [appPath, out] = process.argv.slice(2);
const E = process.env;
const IS_LINUX = process.platform === 'linux';
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAILED:'} ${msg}`);
  if (!ok) failures++;
};

// A command on the server, as the test user.
function onServer(command, input) {
  const args = ['-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', '-o', 'StrictHostKeyChecking=no', '-o', `UserKnownHostsFile=${os.devNull}`, '-i', E.SSH_KEY, '-p', E.SSH_PORT, `${E.SSH_USER}@${E.SSH_HOST}`, command];
  return execFileSync('ssh', args, { encoding: 'utf8', input });
}

// Drops the user's SSH connections on the server, as a network change or
// sleep would (root locally; sudo on CI).
function dropConnections() {
  // OpenSSH 9.8 and newer (recent macOS) name them sshd-session: user@…
  const pattern = `sshd(-session)?: ${E.SSH_USER}`;
  const argv = process.getuid?.() === 0 ? ['pkill', '-f', pattern] : ['sudo', '-n', 'pkill', '-f', pattern];
  try {
    execFileSync(argv[0], argv.slice(1));
  } catch {
    // pkill: 1 when nothing matched
  }
}

// Tandem processes running on the server for this user.
function serverRuntimes() {
  const args = ['-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', '-o', 'StrictHostKeyChecking=no', '-o', `UserKnownHostsFile=${os.devNull}`, '-i', E.SSH_KEY, '-p', E.SSH_PORT, `${E.SSH_USER}@${E.SSH_HOST}`, 'ps -u "$(id -u)" -o args= | grep -cE "[t]andem serve|[l]ite\\.py" || true'];
  try {
    return Number(execFileSync('ssh', args, { encoding: 'utf8' }).trim()) || 0;
  } catch {
    return -1;
  }
}

async function launch(userData) {
  const isDir = fs.statSync(appPath).isDirectory();
  return electron.launch({
    executablePath: isDir ? require(path.join(appPath, 'node_modules', 'electron')) : appPath,
    args: [...(isDir ? [appPath] : []), `--user-data-dir=${userData}`, ...(IS_LINUX ? ['--no-sandbox'] : [])],
    env: { ...process.env, TANDEM_OPEN_FOLDER: E.DEVICE_PROJECT },
    timeout: 120000,
  });
}

async function openConnectWindow(app, win) {
  await win.getByRole('button', { name: 'More options' }).click();
  const [connect] = await Promise.all([app.waitForEvent('window'), win.getByRole('menuitem', { name: /Connect to SSH server/ }).click()]);
  await connect.waitForLoadState('domcontentloaded');
  await connect.locator('#host').waitFor();
  return connect;
}

async function fillTarget(connect) {
  await connect.locator('#host').fill(E.SSH_HOST);
  await connect.locator('#port').fill(String(E.SSH_PORT));
  await connect.locator('#username').fill(E.SSH_USER);
  await connect.locator('#folder').fill(E.SSH_FOLDER);
}

// This computer's project: the runtime is connected (whether or not it found a Python here).
const DEVICE_READY = '.runtime-status.tone-up, .runtime-status.tone-warn';
// Staging builds open on sign-in / the projects page (VITE_COWORK_START=shared);
// this computer's project is then at #/device.
async function deviceProject(w, timeout) {
  await w.locator('.runtime-status, #signin-username, .shared-page').first().waitFor({ timeout });
  if (!(await w.locator('.runtime-status').count())) await w.evaluate(() => { window.location.hash = '#/device'; });
  await w.locator(DEVICE_READY).first().waitFor({ timeout });
}
// On a small screen Tandem folds the file list away; this opens it. Folded,
// the list is moved off to the side and inert: its file names still count as
// "visible" to Playwright, so the list's own state says whether it is open.
async function showFiles(w) {
  await w.locator('aside.sidebar').first().waitFor({ state: 'attached', timeout: 30000 });
  if (!(await w.locator('aside.sidebar.is-open').count())) await w.locator('button[aria-label="Show files"]:visible').first().click();
  await w.locator('aside.sidebar.is-open [role=treeitem]').first().waitFor({ timeout: 10000 });
}
// …and folds it away again (on a small screen it covers the editor).
async function hideFiles(w) {
  const scrim = w.locator('.scrim:visible');
  if (!(await scrim.count())) return;
  await w.keyboard.press('Escape');
  if (await scrim.count()) await w.locator('button[aria-label="Hide files"]:visible').first().click();
  await scrim.first().waitFor({ state: 'hidden', timeout: 10000 });
}
let electronApp = null; // for screenshots of every window if a check fails // the Tandem window, for a screenshot if a check fails
// The runtime's /api/status, as the page sees it.
const runtimeStatus = (p) =>
  p.evaluate(async () => {
    const { token } = JSON.parse(document.getElementById('tandem-runtime').textContent);
    return (await fetch('/api/status', { headers: { 'x-tandem-token': token } })).json();
  });
const editorText = (p) => p.evaluate(() => document.querySelector('.output-lines')?.innerText || '');

(async () => {
  // A program that runs for a while, for the dropped connection.
  onServer(`cat > ${E.SSH_FOLDER}/drop.py`, 'import time\nfor i in range(16):\n    print("tick %d" % i, flush=True)\n    time.sleep(0.5)\n');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-ssh-e2e-'));
  const app = await launch(userData);
  let win = await app.firstWindow();
  electronApp = app;
  await deviceProject(win, 90000);
  check(true, 'the app opened this computer’s project');

  // ---- first connection: password, host key confirmed
  let connect = await openConnectWindow(app, win);
  await fillTarget(connect);
  await connect.locator('#password').fill(E.SSH_PASSWORD);
  await connect.locator('#connect').click();
  await connect.locator('#hostkey').waitFor({ state: 'visible', timeout: 30000 });
  const shown = (await connect.locator('#hk-fp').innerText()).trim();
  check(shown === E.SSH_FINGERPRINT, `first connection shows the server’s key: ${shown}`);
  await connect.screenshot({ path: path.join(out, 'ssh-1-host-key.png') });
  await connect.locator('#hk-yes').click();
  const t0 = Date.now();
  await win.locator('.remote-chip').waitFor({ timeout: 60000 });
  check(true, `connected without installing anything (${Math.round((Date.now() - t0) / 1000)} s)`);
  const light = await runtimeStatus(win);
  check(light.runtime?.light === true && light.python?.ok, `the server's own Python runs it: ${light.python?.version} (${light.python?.path})`);
  await win.locator('.runtime-status.tone-up').waitFor({ timeout: 60000 });
  const chip = (await win.locator('.remote-chip-text').innerText()).trim();
  check(chip === `${E.SSH_USER}@${E.SSH_HOST}${E.SSH_PORT !== '22' ? `:${E.SSH_PORT}` : ''}`, `the window shows the server: ${chip}`);
  await win.locator('.remote-chip-ms').waitFor({ timeout: 30000 });
  const trip = (await win.locator('.remote-chip-ms').innerText()).trim();
  check(/^\d+ ms$/.test(trip), `…and the round trip to it: ${trip}`);
  check(serverRuntimes() === 1, 'one Tandem runtime runs on the server');
  const pagePassword = await win.evaluate((pw) => document.documentElement.outerHTML.includes(pw), E.SSH_PASSWORD);
  check(!pagePassword, 'the password never reached the Tandem page');

  // Run: a script that imports another file of the server's project.
  await showFiles(win);
  await win.getByRole('treeitem', { name: 'main.py' }).click();
  await win.locator('.run-control .split-main').click();
  await win.waitForFunction(() => /from the server/.test(document.querySelector('.output-lines')?.innerText || ''), null, { timeout: 90000 });
  check(true, `Run on the server: ${(await editorText(win)).trim().split('\n').pop()}`);
  await win.screenshot({ path: path.join(out, 'ssh-2-run.png') });

  // Notebooks need the full tools.
  await showFiles(win);
  await win.getByRole('button', { name: 'New file' }).click();
  await win.locator('.dialog-newfile .newfile-name input').fill('light_nb.ipynb');
  await win.keyboard.press('Enter');
  await win.locator('.nb-cell').first().waitFor({ timeout: 30000 });
  await hideFiles(win);
  await win.locator('.nb-cell').first().locator('.view-lines').click();
  await win.keyboard.type('1 + 1');
  await win.keyboard.press('Shift+Enter');
  const needsFull = await win
    .waitForFunction(() => /full tools/.test(document.body.innerText), null, { timeout: 30000 })
    .then(() => true, () => false);
  check(needsFull, 'a notebook says it needs the full tools on the server');

  // The Terminal.
  await win.getByRole('tab', { name: 'Terminal' }).click();
  await win.locator('.terminal-host .xterm').waitFor({ timeout: 30000 });
  await win.waitForTimeout(1500);
  await win.locator('.terminal-host').click();
  await win.keyboard.type('echo WHO=$(whoami) WHERE=$(pwd)\n');
  await win.waitForFunction((u) => new RegExp(`WHO=${u}`).test(document.querySelector('.terminal-host')?.innerText || ''), E.SSH_USER, { timeout: 20000 });
  check(true, `the Terminal is a shell on the server: ${(await win.locator('.terminal-host').innerText()).match(/WHO=\S+ WHERE=\S+/g)?.pop()}`);
  await win.screenshot({ path: path.join(out, 'ssh-3-terminal.png') });

  // ---- the connection drops (sleep, a network change): the app reconnects by
  // itself, the page carries on, the run and the shell carried on on the server.
  await win.locator('.terminal-host').click();
  await win.keyboard.type('echo SHELL=$$\n');
  await win.waitForFunction(() => /SHELL=\d+/.test(document.querySelector('.terminal-host')?.innerText || ''), null, { timeout: 20000 });
  const shellBefore = (await win.locator('.terminal-host').innerText()).match(/SHELL=(\d+)/)[1];
  await win.evaluate(() => {
    window.__beforeDrop = true;
  });
  await showFiles(win);
  await win.getByRole('treeitem', { name: 'drop.py' }).click();
  await hideFiles(win);
  await win.locator('.run-control .split-main').click();
  await win.waitForFunction(() => /tick 2\b/.test(document.querySelector('.output-lines')?.innerText || ''), null, { timeout: 60000 });
  dropConnections();
  const tDrop = Date.now();
  await win.waitForFunction(() => /tick 15\b/.test(document.querySelector('.output-lines')?.innerText || ''), null, { timeout: 120000 });
  const ran = await editorText(win);
  const ticks = ran.match(/tick \d+/g) || [];
  check(
    ticks.length === 16 && ticks.every((t, i) => t === `tick ${i}`),
    `after the connection dropped, the run carried on: every tick once (${ticks.length}), back in ${Math.round((Date.now() - tDrop) / 1000)} s`
  );
  check(/carries on on the server/.test(ran), 'the run said the connection dropped and it carried on');
  check(await win.evaluate(() => window.__beforeDrop === true), 'the page carried on (not reloaded)');
  await win.getByRole('tab', { name: 'Terminal' }).click();
  await win.locator('.terminal-host').click();
  await win.keyboard.type('echo SHELL-AGAIN=$$\n');
  const shellAfter = await win
    .waitForFunction(() => (document.querySelector('.terminal-host')?.innerText || '').match(/SHELL-AGAIN=(\d+)/)?.[1], null, { timeout: 30000 })
    .then((h) => h.jsonValue(), () => null);
  check(shellAfter === shellBefore, `the Terminal is the same shell after reconnecting (PID ${shellBefore} → ${shellAfter})`);
  await win.screenshot({ path: path.join(out, 'ssh-3b-reconnected.png') });

  // Stays on this computer.
  check((await win.getByRole('button', { name: 'Shared projects' }).count()) === 0, 'Shared projects isn’t offered on a server');
  const ai = await win.evaluate(async () => (await fetch('/api/ai/settings')).status);
  check(ai === 403, 'the AI settings (and keys) can’t be reached on a server');

  // Disconnect: back to this computer's project; Tandem stops on the server.
  await win.getByRole('button', { name: 'More options' }).click();
  await win.getByRole('menuitem', { name: /Disconnect from/ }).click();
  await win.waitForFunction(() => !document.querySelector('.remote-chip'), null, { timeout: 60000 });
  await deviceProject(win, 60000);
  const back = await showFiles(win)
    .then(() => win.waitForFunction(() => [...document.querySelectorAll('[role=treeitem]')].some((el) => el.textContent.includes('local.py')), null, { timeout: 30000 }))
    .then(() => true, () => false);
  check(back, 'Disconnect: back to this computer’s project');
  let left = 1;
  for (let i = 0; i < 20 && left; i++) {
    await new Promise((r) => setTimeout(r, 500));
    left = serverRuntimes();
  }
  check(left === 0, 'Tandem stopped on the server');

  // ---- second connection: the SSH key; the server is known, so no question
  connect = await openConnectWindow(app, win);
  await fillTarget(connect);
  await connect.locator('#use-key').click();
  await connect.locator('#key-path').fill(E.SSH_KEY);
  await connect.locator('#full-tools').check();
  const t1 = Date.now();
  await connect.locator('#connect').click();
  await win.locator('.remote-chip').waitFor({ timeout: 300000 });
  check(true, `connected again with the SSH key, without confirming the key again; the full tools installed (${Math.round((Date.now() - t1) / 1000)} s)`);
  await win.locator('.runtime-status.tone-up').waitFor({ timeout: 60000 });
  check((await runtimeStatus(win)).runtime?.light !== true, 'Tandem’s full runtime runs on the server');
  await showFiles(win);
  await win.getByRole('treeitem', { name: 'main.py' }).click();

  // Step through.
  await win.locator('.run-control .split-toggle').click();
  await win.getByRole('menuitem', { name: /Step through/ }).click();
  await win.waitForFunction(() => /Next line: 1\b/.test(document.querySelector('.banner-session')?.innerText || ''), null, { timeout: 60000 });
  check(true, 'Step through pauses on line 1 on the server');
  await win.locator('.banner-session').getByRole('button', { name: /Stop|Close/ }).click();

  // A notebook cell.
  await showFiles(win);
  await win.getByRole('button', { name: 'New file' }).click();
  await win.locator('.dialog-newfile .newfile-name input').fill('remote_nb.ipynb');
  await win.keyboard.press('Enter');
  await win.locator('.nb-cell').first().waitFor({ timeout: 30000 });
  await hideFiles(win);
  await win.locator('.nb-cell').first().locator('.view-lines').click();
  await win.keyboard.type('import socket, getpass; print(getpass.getuser())');
  await win.keyboard.press('Shift+Enter');
  await win.locator('.nb-outputs').first().waitFor({ timeout: 120000 });
  const cell = (await win.locator('.nb-outputs').first().innerText()).trim();
  check(cell === E.SSH_USER, `a notebook cell runs as ${cell} on the server`);

  await win.getByRole('button', { name: 'More options' }).click();
  await win.getByRole('menuitem', { name: /Disconnect from/ }).click();
  await win.waitForFunction(() => !document.querySelector('.remote-chip'), null, { timeout: 60000 });
  await deviceProject(win, 60000);

  // ---- a changed host key is refused
  const known = path.join(userData, 'ssh-known-hosts.json');
  const hosts = JSON.parse(fs.readFileSync(known, 'utf8'));
  for (const k of Object.keys(hosts)) hosts[k].fingerprint = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  fs.writeFileSync(known, JSON.stringify(hosts));
  connect = await openConnectWindow(app, win);
  await fillTarget(connect);
  await connect.locator('#use-key').click();
  await connect.locator('#key-path').fill(E.SSH_KEY);
  await connect.locator('#connect').click();
  await connect.waitForFunction(() => /identity changed/.test(document.querySelector('#status')?.innerText || ''), null, { timeout: 30000 });
  check(true, `a changed host key is refused: “${(await connect.locator('#status').innerText()).slice(0, 80)}…”`);
  check((await win.locator('.remote-chip').count()) === 0, '…and the window stays on this computer');
  await connect.screenshot({ path: path.join(out, 'ssh-4-changed-key.png') });
  await connect.close();

  await app.close();
  console.log(failures ? `\n${failures} SSH check(s) FAILED` : '\nAll SSH checks passed.');
  process.exit(failures ? 1 : 0);
})().catch(async (e) => {
  console.error('FAILED:', e.message);
  for (const [i, w] of (electronApp?.windows() || []).entries()) {
    await w.screenshot({ path: path.join(out, `ssh-failed-${i + 1}.png`) }).catch(() => {});
    console.error(`window ${i + 1}: ${await w.title().catch(() => '?')}`);
  }
  process.exit(1);
});
