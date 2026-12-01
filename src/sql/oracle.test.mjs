// node --test src/sql/oracle.test.mjs
// Oracle through ORDS REST-Enabled SQL: addresses, Oracle's documented
// answers, and a whole conversation with the ORDS stand-in (mock-ords.mjs)
// through the same code the desktop app and the iPad app use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionName, createOracleDatabase, httpError, ordsUrl, readAnswer } from './oracle.js';
import { startMockOrds } from '../../packaging/mock-ords.mjs';

test('addresses: the ORDS one, Database Actions, the full one; https only', () => {
  const host = 'https://abc123xyz-mydb.adb.ap-singapore-1.oraclecloudapps.com';
  assert.equal(ordsUrl(`${host}/ords/`, 'ADMIN'), `${host}/ords/admin/_/sql`);
  assert.equal(ordsUrl(`${host}/ords/sql-developer`, 'ADMIN'), `${host}/ords/admin/_/sql`);
  assert.equal(ordsUrl(`${host}/ords/student1/_sdw/?nav=worksheet`, 'STUDENT1'), `${host}/ords/student1/_/sql`);
  assert.equal(ordsUrl(`${host}/ords/hr/_/sql`, 'ADMIN'), `${host}/ords/hr/_/sql`);
  assert.equal(ordsUrl('abc123xyz-mydb.adb.ap-singapore-1.oraclecloudapps.com', 'Admin'), `${host}/ords/admin/_/sql`);
  assert.equal(ordsUrl('http://127.0.0.1:8080/ords/', 'DEMO'), 'http://127.0.0.1:8080/ords/demo/_/sql');
  assert.throws(() => ordsUrl('http://db.example.com/ords/', 'DEMO'), /https/);
  assert.throws(() => ordsUrl('', 'DEMO'), /address/);
  assert.equal(connectionName(`${host}/ords/admin/_/sql`, 'admin'), 'ADMIN @ mydb');
});

test("Oracle's documented answers read as results", () => {
  // From Oracle's REST-Enabled SQL documentation.
  const query = {
    env: { defaultTimeZone: 'Europe/London' },
    items: [
      {
        statementId: 1,
        statementType: 'query',
        statementPos: { startLine: 1, endLine: 1 },
        statementText: "SELECT TO_DATE('01-01-1976','dd-mm-yyyy') FROM dual",
        response: [],
        result: 0,
        resultSet: {
          metadata: [{ columnName: "TO_DATE('01-01-1976','DD-MM-YYYY')", jsonColumnName: "to_date('01-01-1976','dd-mm-yyyy')", columnTypeName: 'DATE', precision: 0, scale: 0, isNullable: 1 }],
          items: [{ "to_date('01-01-1976','dd-mm-yyyy')": '1976-01-01T00:00:00Z' }],
          hasMore: false,
          limit: 1500,
          offset: 0,
          count: 1,
        },
      },
    ],
  };
  const { results, changed } = readAnswer(200, JSON.stringify(query));
  assert.equal(changed, false);
  assert.deepEqual(results[0].columns, ["TO_DATE('01-01-1976','DD-MM-YYYY')"]);
  assert.deepEqual(results[0].rows, [['1976-01-01']]);

  const script = {
    items: [
      { statementId: 1, statementType: 'ddl', statementPos: { startLine: 1, endLine: 1 }, statementText: 'CREATE TABLE T1 (col1 INT)', response: ['\nTable T1 created.\n\n'], result: 0 },
      { statementId: 2, statementType: 'dml', statementPos: { startLine: 2, endLine: 2 }, statementText: 'INSERT INTO T1 VALUES(1)', response: ['\n1 row inserted.\n\n'], result: 1 },
      { statementId: 3, statementType: 'ignore', statementPos: { startLine: 3, endLine: 3 }, statementText: '-- note', response: [], result: 0 },
      { statementId: 4, statementType: 'dml', statementPos: { startLine: 4, endLine: 4 }, statementText: ['insert into t1 values(2)', 'update t1 set col1=3'], response: [], result: [1, 2] },
      { statementId: 5, statementType: 'query', statementPos: { startLine: 5, endLine: 5 }, statementText: 'select * from nope', response: ['\nError starting at line : 5 in command -\nselect * from nope\nError at Command Line : 5 Column : 15\nError report -\nSQL Error: ORA-00942: table or view does not exist\n'], result: 0 },
    ],
  };
  const out = readAnswer(200, JSON.stringify(script));
  assert.equal(out.results.length, 4, 'comments (ignore) leave no result');
  assert.equal(out.results[0].message, 'Table T1 created.');
  assert.equal(out.results[1].modified, 1);
  assert.equal(out.results[2].modified, 3);
  assert.match(out.results[3].error, /^ORA-00942: table or view does not exist/);
  assert.equal(out.results[3].line, 5);
  assert.ok(out.changed);
});

test('HTTP failures say what to do', () => {
  assert.match(httpError(401, '{"code":"Unauthorized","message":"Unauthorized"}'), /user name or password/);
  assert.match(httpError(404, ''), /REST-enabled/);
  assert.match(httpError(503, ''), /7 days/);
  assert.throws(() => readAnswer(401, ''), /user name or password/);
});

test('a whole conversation with the ORDS stand-in', async () => {
  const mock = await startMockOrds();
  try {
    const bridge = {
      async run(id, body) {
        const res = await fetch(mock.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${mock.user}:${mock.password}`).toString('base64')}` }, body });
        return { status: res.status, text: await res.text() };
      },
    };
    const db = createOracleDatabase(bridge, { id: 'x', url: mock.url, name: 'DEMO @ mock' });
    const out = await db.run(`DROP TABLE dept CASCADE CONSTRAINTS;
CREATE TABLE dept (deptno NUMBER(2) PRIMARY KEY, dname VARCHAR2(14) NOT NULL);
INSERT INTO dept VALUES (10, 'ACCOUNTING');
INSERT INTO dept VALUES (20, 'RESEARCH');
SELECT dname FROM dept ORDER BY deptno;`);
    assert.match(out.results[0].error, /ORA-00942/, 'the first DROP: no table yet; the rest still runs');
    assert.equal(out.results[1].message, 'Table DEPT created.');
    assert.equal(out.results[2].message, '1 row inserted.');
    assert.deepEqual(out.results[4].columns, ['DNAME']);
    assert.deepEqual(out.results[4].rows, [['ACCOUNTING'], ['RESEARCH']]);
    assert.equal(out.results[4].line, 5);
    const tables = await db.schema();
    assert.deepEqual(tables, [
      { name: 'DEPT', type: 'table', count: 2, columns: [{ name: 'DEPTNO', type: 'NUMBER(2)', notnull: true, pk: true }, { name: 'DNAME', type: 'VARCHAR2(14)', notnull: true, pk: false }] },
    ]);
    const preview = await db.run(db.previewSql('DEPT'));
    assert.equal(preview.results[0].rows.length, 2);
  } finally {
    await mock.close();
  }
});
