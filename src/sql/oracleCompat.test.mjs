// node --test src/sql/oracleCompat.test.mjs
// Oracle-style SQL on SQLite: the rewrites, the functions, and a class-style
// script run end to end on a real (sql.js) SQLite database.
import test from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import { translate } from './oracleCompat.js';
import { prepareDatabase, run } from './sqliteRun.js';

const SQL = await initSqlJs();
const fresh = () => {
  const db = new SQL.Database();
  prepareDatabase(db);
  return db;
};
const one = (db, sql) => {
  const { results } = run(db, sql);
  const last = results[results.length - 1];
  assert.ok(!last.error, `${sql}: ${last.error}`);
  return last.rows[0][0];
};

test('translate keeps every line where it was', () => {
  const sql = "SET SERVEROUTPUT ON\nDROP TABLE t\n  CASCADE CONSTRAINTS;\nSELECT *\nFROM t\nFETCH FIRST\n 5 ROWS ONLY;\n/\nDESC t\nSELECT 'MINUS SYSDATE' FROM dual MINUS SELECT x FROM y;\n";
  const out = translate(sql);
  assert.equal(out.split('\n').length, sql.split('\n').length);
  assert.match(out, /^\nDROP TABLE t \/\*tandem:cascade\*\/\n;/);
  assert.match(out, /LIMIT 5\n;/);
  assert.match(out, /pragma_table_info\('t'\) \/\*tandem:desc t\*\/;/);
  assert.match(out, /'MINUS SYSDATE' FROM dual EXCEPT SELECT/, 'strings are left alone');
});

test('translate leaves SQLite SQL alone', () => {
  const sql = "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);\nINSERT INTO notes (body) VALUES ('hi'), ('there');\nSELECT count(*) AS n FROM notes ORDER BY n DESC LIMIT 3;\n-- DESC notes\n/* SET x */ SELECT \"minus\" FROM notes;";
  assert.equal(translate(sql), sql);
});

test('dates: TO_DATE, TO_CHAR, ADD_MONTHS, MONTHS_BETWEEN, LAST_DAY, TRUNC, EXTRACT, DATE literals', () => {
  const db = fresh();
  assert.equal(one(db, "SELECT TO_DATE('15/01/2024', 'DD/MM/YYYY') FROM dual;"), '2024-01-15');
  assert.equal(one(db, "SELECT TO_DATE('15-JAN-24') FROM dual;"), '2024-01-15');
  assert.equal(one(db, "SELECT TO_DATE('2024-01-15 13:05', 'YYYY-MM-DD HH24:MI') FROM dual;"), '2024-01-15 13:05:00');
  assert.equal(one(db, "SELECT TO_CHAR(DATE '2024-03-05', 'DD-MON-YYYY') FROM dual;"), '05-MAR-2024');
  assert.equal(one(db, "SELECT TO_CHAR(DATE '2024-03-05', 'fmDay, DD Month YYYY') FROM dual;"), 'Tuesday, 5 March 2024');
  assert.equal(one(db, "SELECT TO_CHAR(TO_DATE('2024-03-05 15:04:09', 'YYYY-MM-DD HH24:MI:SS'), 'HH:MI:SS PM') FROM dual;"), '03:04:09 PM');
  assert.equal(one(db, "SELECT ADD_MONTHS('2024-01-31', 1) FROM dual;"), '2024-02-29');
  assert.equal(one(db, "SELECT MONTHS_BETWEEN('2024-03-15', '2024-01-15') FROM dual;"), 2);
  assert.equal(one(db, "SELECT LAST_DAY('2023-02-10') FROM dual;"), '2023-02-28');
  assert.equal(one(db, "SELECT TRUNC(TO_DATE('2024-05-17 10:00', 'YYYY-MM-DD HH24:MI'), 'MM') FROM dual;"), '2024-05-01');
  assert.equal(one(db, "SELECT EXTRACT(YEAR FROM DATE '2021-07-01') FROM dual;"), 2021);
  assert.match(one(db, 'SELECT SYSDATE FROM dual;'), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(one(db, "SELECT TO_CHAR(SYSDATE, 'YYYY') FROM dual;"), String(new Date().getFullYear()));
});

test("Oracle's date text ('15-MAR-25') is a date", () => {
  const db = fresh();
  run(db, "CREATE TABLE d (x DATE);\nINSERT INTO d VALUES ('15-MAR-2025');\nINSERT INTO d VALUES ('01-jan-99');\nINSERT INTO d VALUES (TO_DATE('2024-12-31', 'YYYY-MM-DD'));");
  assert.deepEqual(run(db, 'SELECT x FROM d ORDER BY x;').results[0].rows, [['1999-01-01'], ['2024-12-31'], ['2025-03-15']]);
  assert.equal(one(db, "SELECT COUNT(*) FROM d WHERE x > '01-JAN-2024';"), 2);
  assert.equal(one(db, "SELECT TO_CHAR(x, 'DD-MON-YYYY') FROM d WHERE x = '15-MAR-25';"), '15-MAR-2025');
  assert.equal(one(db, "SELECT TO_CHAR('20-FEB-2024', 'YYYY') FROM dual;"), '2024');
  assert.equal(one(db, "SELECT 'MAR-15' || '-x' FROM dual;"), 'MAR-15-x', 'other text is left alone');
});

test('numbers and text: TO_CHAR, MOD, TRUNC, NVL, NVL2, DECODE, INITCAP, LPAD, INSTR, SUBSTR, GREATEST', () => {
  const db = fresh();
  assert.equal(one(db, "SELECT TO_CHAR(1234.5, '9,999.99') FROM dual;"), ' 1,234.50');
  assert.equal(one(db, "SELECT TO_CHAR(7, 'FM000') FROM dual;"), '007');
  assert.equal(one(db, "SELECT TO_CHAR(-3.14159, 'FM990.00') FROM dual;"), '-3.14');
  assert.equal(one(db, 'SELECT MOD(-7, 3) FROM dual;'), -1);
  assert.equal(one(db, 'SELECT TRUNC(15.79, 1) FROM dual;'), 15.7);
  assert.equal(one(db, "SELECT NVL(NULL, 'none') FROM dual;"), 'none');
  assert.equal(one(db, "SELECT NVL2(NULL, 'set', 'empty') FROM dual;"), 'empty');
  assert.equal(one(db, "SELECT DECODE(2, 1, 'one', 2, 'two', 'other') FROM dual;"), 'two');
  assert.equal(one(db, "SELECT DECODE(9, 1, 'one', 'other') FROM dual;"), 'other');
  assert.equal(one(db, "SELECT INITCAP('hello wORLD') FROM dual;"), 'Hello World');
  assert.equal(one(db, "SELECT LPAD('7', 3, '0') FROM dual;"), '007');
  assert.equal(one(db, "SELECT INSTR('banana', 'a', 1, 2) FROM dual;"), 4);
  assert.equal(one(db, "SELECT SUBSTR('Oracle', 0, 3) FROM dual;"), 'Ora');
  assert.equal(one(db, "SELECT SUBSTR('Oracle', -3) FROM dual;"), 'cle');
  assert.equal(one(db, 'SELECT GREATEST(3, 9, 4) FROM dual;'), 9);
});

test('a class-style Oracle script runs: drops, DESC, inserts, MINUS, FETCH FIRST, COMMIT', () => {
  const db = fresh();
  const script = `SET LINESIZE 200
DROP TABLE enrol CASCADE CONSTRAINTS;
DROP TABLE student CASCADE CONSTRAINTS PURGE;

CREATE TABLE student (
  stud_id   NUMBER(5) CONSTRAINT student_pk PRIMARY KEY,
  name      VARCHAR2(40) NOT NULL,
  born      DATE
);
CREATE TABLE enrol (
  stud_id NUMBER(5) REFERENCES student(stud_id),
  course  CHAR(6)
);

INSERT INTO student VALUES (1, 'Ali', TO_DATE('12-03-2004', 'DD-MM-YYYY'));
INSERT INTO student VALUES (2, 'Mei', DATE '2005-07-30');
INSERT INTO student VALUES (3, 'Ravi', NULL);
INSERT INTO enrol VALUES (1, 'CS101');
COMMIT;

DESC student
SELECT name, NVL(TO_CHAR(born, 'DD-MON-YYYY'), 'unknown') AS born FROM student ORDER BY stud_id FETCH FIRST 2 ROWS ONLY;
SELECT stud_id FROM student MINUS SELECT stud_id FROM enrol;
ROLLBACK;
`;
  const { results, changed } = run(db, script);
  // The first run: the two tables aren't there yet: a note each (not an error), and the script carries on.
  assert.deepEqual(results.filter((r) => r.error), []);
  const notes = results.filter((r) => r.note);
  assert.equal(notes.length, 2, JSON.stringify(results.slice(0, 3)));
  assert.match(notes[0].message, /^enrol isn’t there yet: nothing to drop/);
  assert.equal(notes[0].line, 2);
  assert.equal(notes[0].sql, 'DROP TABLE enrol;');
  assert.ok(changed);
  const desc = results.find((r) => r.columns?.[0] === 'Name');
  assert.equal(desc.sql, 'DESC student');
  assert.deepEqual(desc.rows.map((r) => r[0]), ['stud_id', 'name', 'born']);
  assert.deepEqual(desc.rows[1], ['name', 'NOT NULL', 'VARCHAR2(40)']);
  const names = results.find((r) => r.columns?.join() === 'name,born');
  assert.deepEqual(names.rows, [['Ali', '12-MAR-2004'], ['Mei', '30-JUL-2005']]);
  const minus = results.find((r) => r.columns?.join() === 'stud_id' && r.sql.includes('EXCEPT'));
  assert.deepEqual(minus.rows, [[2], [3]]);
  assert.match(results[results.length - 1].message, /Nothing to roll back/);
  assert.match(results.find((r) => /^COMMIT/.test(r.sql || '')).message, /^Committed/);

  // The second run drops the tables (enrol points at student) and makes them again.
  const again = run(db, script);
  assert.deepEqual(again.results.filter((r) => r.error), []);
});

test('the first error still stops the run, with a hint for Oracle-only SQL', () => {
  const db = fresh();
  const { results } = run(db, 'CREATE TABLE t (x NUMBER);\nSELECT * FROM t WHERE ROWNUM <= 3;\nINSERT INTO t VALUES (1);');
  assert.equal(results.length, 2);
  assert.equal(results[1].line, 2);
  assert.match(results[1].hint, /FETCH FIRST/);
  const plsql = run(db, "BEGIN\n  DBMS_OUTPUT.PUT_LINE('hi');\nEND;\n/");
  assert.match(plsql.results[0].hint, /PL\/SQL/);
});
