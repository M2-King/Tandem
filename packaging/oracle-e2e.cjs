// End-to-end check of Oracle in the desktop app's SQL workspace, against the
// ORDS stand-in (packaging/mock-ords.mjs): connecting (a wrong password is
// refused), the password kept by the app out of the page's reach, a
// class-style script, the tables from Oracle's catalogue, a table's rows,
// and the connection still there after the app restarts.
//
//   node packaging/oracle-e2e.cjs <app: Tandem executable, or the desktop/ folder to run with Electron> [screenshot.png]
//
// Environment, for the unpackaged app: TANDEM_RUNTIME, TANDEM_UI (as for packaging/ssh-e2e.cjs).
const { _electron: electron } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ORACLE_LAB, checkOracle } = require('./oracle-flow.cjs');

const appPath = path.resolve(process.argv[2]);
const screenshot = process.argv[3];
const IS_LINUX = process.platform === 'linux';
const check = (ok, message) => {
  if (!ok) throw new Error(message);
  console.log(`ok   ${message}`);
};

async function launch(userData, project) {
  const isDir = fs.statSync(appPath).isDirectory();
  return electron.launch({
    executablePath: isDir ? require(path.join(appPath, 'node_modules', 'electron')) : appPath,
    args: [...(isDir ? [appPath] : []), `--user-data-dir=${userData}`, ...(IS_LINUX ? ['--no-sandbox'] : [])],
    env: { ...process.env, TANDEM_OPEN_FOLDER: project },
    timeout: 120000,
  });
}

// Staging builds open on sign-in / the projects page; this computer's project is at #/device.
// A wide window, so the Database panel isn't folded away on a small CI screen.
async function deviceProject(win) {
  await win.setViewportSize({ width: 1280, height: 800 });
  await win.locator('.runtime-status, #signin-username, .shared-page').first().waitFor({ timeout: 120000 });
  if (!(await win.locator('.runtime-status').count())) await win.evaluate(() => { window.location.hash = '#/device'; });
  await win.locator('.runtime-status').first().waitFor({ timeout: 120000 });
}

(async () => {
  const { startMockOrds } = await import('./mock-ords.mjs');
  const mock = await startMockOrds();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-oracle-'));
  const project = path.join(work, 'project');
  const userData = path.join(work, 'user-data');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'lab.sql'), ORACLE_LAB);
  let app = await launch(userData, project);
  let win = await app.firstWindow();
  try {
    await deviceProject(win);
    await checkOracle(win, {
      mock,
      check,
      readSecret: () => win.evaluate(() => window.tandemDesktop.secure.get('oracle.connections')),
      listed: () => win.evaluate(() => window.tandemDesktop.oracle.list()),
    });
    const file = path.join(userData, 'oracle-connections.json');
    if (!fs.existsSync(file) && IS_LINUX) {
      // Linux without a keyring can't encrypt: the app keeps the connection until it closes.
      console.log('skip Oracle: kept across restarts (this Linux has no keyring to encrypt with)');
    } else {
      check(!fs.readFileSync(file, 'utf8').includes(mock.password), 'Oracle: the password is stored encrypted');
      // The app again: the connection is still there, with its password.
      await app.close();
      app = await launch(userData, project);
      win = await app.firstWindow();
      await deviceProject(win);
      await win.getByRole('radio', { name: 'SQL' }).click();
      await win.locator('.db-table-name', { hasText: 'DEPT' }).waitFor({ timeout: 60000 });
      check(true, 'Oracle: after the app restarts, the project opens the same Oracle connection');
    }

    // Removing it: the app forgets it.
    await win.getByRole('button', { name: 'Oracle connection…' }).click();
    await win.locator('.dialog-oracle').getByRole('button', { name: 'Remove' }).click();
    await win.locator('.dialog-oracle').waitFor({ state: 'detached', timeout: 10000 });
    check((await win.evaluate(() => window.tandemDesktop.oracle.list())).length === 0, 'Oracle: Remove forgets the connection');
    console.log('Oracle in the desktop app: all checks passed');
  } catch (e) {
    console.error(`FAILED: ${e.message}`);
    if (screenshot) await win.screenshot({ path: screenshot }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await app.close().catch(() => {});
    await mock.close();
  }
})();
