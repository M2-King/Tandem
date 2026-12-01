// A stand-in for Oracle's ORDS REST-Enabled SQL, for Tandem's tests: the same
// address shape (/ords/<schema>/_/sql), Basic sign-in, request and answer
// JSON as Oracle documents them, with SQLite (and Tandem's Oracle-style
// rewrites) underneath. It is not Oracle: it checks that Tandem talks ORDS.
//
//   node packaging/mock-ords.mjs [port]      user DEMO, password demo-pass
import http from 'node:http';
import initSqlJs from 'sql.js';
import { prepareDatabase, run } from '../src/sql/sqliteRun.js';
import { skipComments } from '../src/sql/oracleCompat.js';

const KIND = [
  [/^(SELECT|WITH)\b/i, 'query'],
  [/^(INSERT|UPDATE|DELETE|MERGE)\b/i, 'dml'],
  [/^(CREATE|DROP|ALTER|TRUNCATE|COMMENT|GRANT|REVOKE|RENAME)\b/i, 'ddl'],
  [/^(DECLARE|BEGIN)\b/i, 'plsql'],
  [/^(COMMIT|ROLLBACK|SAVEPOINT)\b/i, 'transaction-control'],
];
const kindOf = (sql) => KIND.find(([re]) => re.test(sql.trim()))?.[1] || 'other';

function ddlMessage(sql) {
  const m = /^\s*(CREATE|DROP|ALTER|TRUNCATE)\s+(?:OR\s+REPLACE\s+)?(\w+)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?("?[\w$#]+"?)/i.exec(sql);
  if (!m) return 'Done.';
  const done = { CREATE: 'created', DROP: 'dropped', ALTER: 'altered', TRUNCATE: 'truncated' }[m[1].toUpperCase()];
  const what = m[2][0].toUpperCase() + m[2].slice(1).toLowerCase();
  return `${what} ${m[3].replace(/"/g, '').toUpperCase()} ${done}.`;
}

function dmlMessage(sql, n) {
  const verb = { INSERT: 'inserted', UPDATE: 'updated', DELETE: 'deleted', MERGE: 'merged' }[/^\s*(\w+)/.exec(sql)[1].toUpperCase()];
  return `${n} row${n === 1 ? '' : 's'} ${verb}.`;
}

function oraError(message) {
  if (/no such table/i.test(message)) return [942, 'ORA-00942: table or view does not exist'];
  if (/UNIQUE constraint failed|PRIMARY KEY/i.test(message)) return [1, 'ORA-00001: unique constraint violated'];
  if (/FOREIGN KEY constraint failed/i.test(message)) return [2291, 'ORA-02291: integrity constraint violated - parent key not found'];
  if (/NOT NULL constraint failed/i.test(message)) return [1400, 'ORA-01400: cannot insert NULL'];
  if (/no such column/i.test(message)) return [904, `ORA-00904: invalid identifier (${message})`];
  return [900, `ORA-00900: ${message}`];
}

function resultSet(columns, rows, limit) {
  const json = columns.map((c) => String(c).toLowerCase());
  const shown = rows.slice(0, limit);
  return {
    metadata: columns.map((c, i) => ({ columnName: String(c).toUpperCase(), jsonColumnName: json[i], columnTypeName: 'VARCHAR2', precision: 0, scale: 0, isNullable: 1 })),
    items: shown.map((row) => Object.fromEntries(json.map((name, i) => [name, row[i]]))),
    hasMore: rows.length > limit,
    limit,
    offset: 0,
    count: shown.length,
  };
}

// Tandem's table list (src/sql/oracle.js asks USER_TAB_COLUMNS and USER_TABLES): from SQLite's own.
function schemaAnswer(db, limit) {
  const tables = db.exec("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name")[0]?.values || [];
  const columns = [];
  const counts = [];
  for (const [name, type] of tables) {
    const info = db.exec(`PRAGMA table_info("${name}")`)[0]?.values || [];
    for (const [, col, colType, notnull, , pk] of info) {
      const m = /^(\w+)(?:\((\d+)(?:,\s*(\d+))?\))?/.exec(String(colType || 'VARCHAR2'));
      const base = m[1].toUpperCase();
      const number = base === 'NUMBER' || base === 'INTEGER';
      columns.push([name.toUpperCase(), type.toUpperCase(), col.toUpperCase(), number ? 'NUMBER' : base, number ? 0 : +(m[2] || 0), +(m[2] || 22), number && m[2] ? +m[2] : null, number && m[3] ? +m[3] : null, notnull || pk ? 'N' : 'Y', pk ? 1 : 0]);
    }
    if (type === 'table') counts.push([name.toUpperCase(), db.exec(`SELECT count(*) FROM "${name}"`)[0].values[0][0]]);
  }
  return [
    { statementId: 1, statementType: 'query', statementPos: { startLine: 1, endLine: 6 }, statementText: 'SELECT … FROM user_tab_columns', response: [], result: 0, resultSet: resultSet(['TABLE_NAME', 'OBJECT_TYPE', 'COLUMN_NAME', 'DATA_TYPE', 'CHAR_LENGTH', 'DATA_LENGTH', 'DATA_PRECISION', 'DATA_SCALE', 'NULLABLE', 'PK'], columns, limit) },
    { statementId: 2, statementType: 'query', statementPos: { startLine: 7, endLine: 8 }, statementText: 'SELECT … FROM user_tables', response: [], result: 0, resultSet: resultSet(['TABLE_NAME', 'ROW_COUNT'], counts, limit) },
  ];
}

export async function startMockOrds({ port = 0, user = 'DEMO', password = 'demo-pass', schema = 'demo' } = {}) {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  prepareDatabase(db);
  const log = [];
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
      res.end(text);
    };
    if (req.method !== 'POST' || req.url !== `/ords/${schema}/_/sql`) return send(404, { code: 'NotFound', message: 'Not Found' });
    const auth = /^Basic (.+)$/.exec(req.headers.authorization || '');
    const [u, ...p] = auth ? Buffer.from(auth[1], 'base64').toString().split(':') : [];
    if (u !== user || p.join(':') !== password) return send(401, { code: 'Unauthorized', message: 'Unauthorized' });
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let statementText = raw;
      let limit = 1500;
      if (/json/.test(req.headers['content-type'] || '')) {
        const body = JSON.parse(raw);
        statementText = body.statementText;
        limit = Math.min(body.limit || 1500, 1500);
      }
      log.push(statementText);
      if (/user_tab_columns/i.test(statementText)) return send(200, { env: { defaultTimeZone: 'UTC' }, items: schemaAnswer(db, limit) });
      if (/^\s*SELECT\s+USER\s+FROM\s+dual\s*;?\s*$/i.test(statementText)) {
        return send(200, { env: { defaultTimeZone: 'UTC' }, items: [{ statementId: 1, statementType: 'query', statementPos: { startLine: 1, endLine: 1 }, statementText, response: [], result: 0, resultSet: resultSet(['USER'], [[user]], limit) }] });
      }
      // ORDS runs every statement and reports each one, errors included.
      const { results } = run(db, statementText, { keepGoing: true });
      const items = results.map((r, i) => {
        const sql = r.sql || '';
        const text = sql.slice(skipComments(sql)).replace(/;\s*$/, '');
        const startLine = r.line || 1;
        const item = { statementId: i + 1, statementType: kindOf(text), statementPos: { startLine, endLine: startLine + text.split('\n').length - 1 }, statementText: text, response: [], result: 0 };
        if (r.error) {
          const [code, message] = oraError(r.error);
          Object.assign(item, { errorCode: code, errorLine: 1, errorColumn: 1, errorMessage: message, errorDetails: `https://docs.oracle.com/error-help/db/ora-${String(code).padStart(5, '0')}/`, response: [`\nError starting at line : ${startLine} in command -\n${text}\nError report -\n${message}\n\n`] });
        } else if (r.columns.length) {
          item.resultSet = resultSet(r.columns, r.rows, limit);
        } else if (item.statementType === 'dml') {
          item.result = r.modified;
          item.response = [`\n${dmlMessage(text, r.modified)}\n\n`];
        } else if (item.statementType === 'ddl') {
          item.response = [`\n${ddlMessage(text)}\n\n`];
        } else if (r.message) {
          item.response = [`\n${r.message}\n\n`];
        }
        return item;
      });
      send(200, { env: { defaultTimeZone: 'UTC' }, items });
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${server.address().port}/ords/${schema}/`;
  return { address, url: `${address}_/sql`, user, password, log, close: () => new Promise((r) => server.close(r)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mock = await startMockOrds({ port: Number(process.argv[2] || 0) });
  console.log(`mock ORDS at ${mock.address} (user ${mock.user}, password ${mock.password})`);
}
