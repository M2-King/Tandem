// The Oracle part of the SQL workspace, checked in the real page: shared by
// the desktop app's test (packaging/oracle-e2e.cjs) and the iPad's
// (ipad/tests/web.cjs, the reference server and the app in the simulator).
//
// Needs: the page open on a project with lab.sql (ORACLE_LAB below) and the
// ORDS stand-in running (packaging/mock-ords.mjs).

const ORACLE_LAB = `-- Oracle practice
DROP TABLE dept CASCADE CONSTRAINTS;
CREATE TABLE dept (
  deptno NUMBER(2) PRIMARY KEY,
  dname  VARCHAR2(14) NOT NULL
);
INSERT INTO dept VALUES (10, 'ACCOUNTING');
INSERT INTO dept VALUES (20, 'RESEARCH');
SELECT dname FROM dept ORDER BY deptno;
`;

// readSecret(): what the page can read from the app's other secure store (must not be the password).
// listed(): the connections as the app gives them to the page.
async function checkOracle(page, { mock, check, readSecret, listed }) {
  await page.getByRole('radio', { name: 'SQL' }).click();
  const empty = page.getByRole('button', { name: 'Connect to Oracle…' });
  if (await empty.isVisible().catch(() => false)) await empty.click();
  else await page.locator('.db-choose select').selectOption('__oracle__');
  const dialog = page.locator('.dialog-oracle');
  await dialog.waitFor({ timeout: 10000 });

  // A wrong password: Oracle refuses, nothing is kept.
  await dialog.getByLabel('Address (ORDS)').fill(mock.address);
  await dialog.getByLabel('User').fill('demo');
  await dialog.getByLabel('Password').fill('wrong');
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await dialog.locator('.field-error').waitFor({ timeout: 30000 });
  const refused = await dialog.locator('.field-error').innerText();
  check(/user name or password/.test(refused), `Oracle: a wrong password is refused (${refused})`);
  check((await listed()).length === 0, 'Oracle: a refused connection isn’t kept');

  await dialog.getByLabel('Password').fill(mock.password);
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 30000 });
  await page.locator('.db-tables[aria-label="Tables in DEMO @ 127.0.0.1"]').waitFor({ timeout: 30000 });
  const chosen = await page.locator('.db-choose select option:checked').innerText();
  check(chosen === 'DEMO @ 127.0.0.1', `Oracle: connected and chosen in Database (${chosen})`);

  const connections = await listed();
  check(connections.length === 1 && !('password' in connections[0]) && !JSON.stringify(connections).includes(mock.password), 'Oracle: the page gets the connection without its password');
  const secret = await readSecret();
  check(!String(secret ?? '').includes(mock.password), 'Oracle: the page’s secure store can’t read the password');

  // A class-style script: the first DROP fails (no table yet) and the rest still runs, as in Oracle.
  await page.getByRole('treeitem', { name: 'lab.sql' }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.locator('.sql-grid tbody tr').first().waitFor({ timeout: 30000 });
  const errors = await page.locator('.sql-statement .callout-error').allInnerTexts();
  const done = await page.locator('.sql-done').allInnerTexts();
  const rows = await page.locator('.sql-grid tbody tr').allInnerTexts();
  check(errors.length === 1 && /ORA-00942/.test(errors[0]) && /line 2/.test(errors[0]), `Oracle: the DROP's error is shown with its line (${errors.join(' | ').replace(/\s+/g, ' ')})`);
  check(done.some((t) => t.includes('Table DEPT created.')) && done.filter((t) => t.includes('1 row inserted.')).length === 2, `Oracle: Oracle's messages are shown (${done.join(' | ')})`);
  check(rows.length === 2 && rows[0].includes('ACCOUNTING') && rows[1].includes('RESEARCH'), `Oracle: the query's rows (${rows.join(' | ').replace(/\s+/g, ' ')})`);
  const summary = await page.locator('.sql-summary').innerText();
  check(summary.includes('DEMO @ 127.0.0.1'), `Oracle: the run says where it ran (${summary})`);

  // The tables, from Oracle's own catalogue.
  await page.locator('.db-table-name', { hasText: 'DEPT' }).waitFor({ timeout: 30000 });
  const count = await page.locator('.db-table-name', { hasText: 'DEPT' }).locator('.db-count').innerText();
  check(count === '2', `Oracle: DEPT is listed with its 2 rows (${count})`);
  await page.locator('.db-table-name', { hasText: 'DEPT' }).click();
  await page.locator('.sql-summary', { hasText: 'Preview of DEPT' }).waitFor({ timeout: 30000 });
  check((await page.locator('.sql-grid tbody tr').count()) === 2, 'Oracle: clicking DEPT shows its rows');
  check(mock.log.some((sql) => /FETCH FIRST 100 ROWS ONLY/.test(sql)), 'Oracle: the preview asks Oracle for the first 100 rows');

  // After a reload the project still uses Oracle, with the saved password.
  await page.reload();
  await page.getByRole('radio', { name: 'SQL' }).click({ timeout: 60000 });
  await page.locator('.db-table-name', { hasText: 'DEPT' }).waitFor({ timeout: 60000 });
  check(true, 'Oracle: after a reload the project opens the same Oracle connection');
}

module.exports = { ORACLE_LAB, checkOracle };
