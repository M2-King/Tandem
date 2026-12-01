// A real Oracle database for the SQL workspace, through Oracle REST Data
// Services (ORDS) "REST-Enabled SQL": the SQL goes in a POST to
// https://<host>/ords/<schema>/_/sql and the results come back as JSON. An
// Oracle Cloud Always Free Autonomous Database has it switched on.
//
// The app (desktop main process, or the iPad app) keeps the connections and
// their passwords and sends the requests: the page never gets a password
// back. Without the app (a browser), there is no Oracle.
//
//   list()                         [{ id, name, url, user }]
//   save({ id?, name, url, user, password? })   tries it, then keeps it:
//                                  { ok, connection?, status, text }
//   remove(id)
//   run(id, body)                  { status, text }: ORDS's answer as it came

import { DESKTOP } from '../runtime/desktop.js';
import { IPAD_SHELL, RUNTIME_CONFIG } from '../runtime/config.js';

export const MAX_ROWS = 1000;

function ipadBridge() {
  const call = async (method, path, body) => {
    const res = await fetch(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-tandem-token': RUNTIME_CONFIG.token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || `The iPad app couldn't do that (${res.status}).`);
    return data;
  };
  return {
    list: async () => (await call('GET', '/api/oracle/connections')).connections || [],
    save: (connection) => call('POST', '/api/oracle/connections', connection),
    remove: (id) => call('DELETE', `/api/oracle/connections?id=${encodeURIComponent(id)}`),
    run: (id, body) => call('POST', '/api/oracle/run', { id, body }),
  };
}

// The desktop app's calls, with its errors as plain sentences.
function desktopBridge(oracle) {
  const plain = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      throw new Error(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };
  return { list: plain(oracle.list), save: plain(oracle.save), remove: plain(oracle.remove), run: plain(oracle.run) };
}

// The iPad app answers /api/oracle itself, in its own projects and in a project on an SSH server.
export const ORACLE = DESKTOP?.oracle ? desktopBridge(DESKTOP.oracle) : IPAD_SHELL ? ipadBridge() : null;

// ---------------------------------------------------------------- addresses

const NOT_A_SCHEMA = new Set(['sql-developer', '_sdw', 'f', 'r', 'apex', 'landing', '_', 'database-actions', 'admin-console', 'oauth']);

// The REST-Enabled SQL address from what the person pasted: the database's
// ORDS address (…/ords/), its Database Actions address, or the full …/_/sql.
export function ordsUrl(input, user) {
  let text = String(input || '').trim();
  if (!text) throw new Error('Paste the database’s ORDS address.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('That isn’t a web address.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('Use the https:// address: the password must not travel unencrypted.');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 2] === '_' && parts[parts.length - 1] === 'sql') {
    return `${url.origin}/${parts.join('/')}`;
  }
  const at = parts.indexOf('ords');
  const base = at >= 0 ? parts.slice(0, at + 1) : ['ords'];
  const next = at >= 0 ? parts[at + 1] : null;
  const schema = next && /^[A-Za-z0-9_$#-]+$/.test(next) && !NOT_A_SCHEMA.has(next.toLowerCase()) ? next : String(user || '').trim().toLowerCase();
  if (!schema) throw new Error('Enter the user name too.');
  return `${url.origin}/${[...base, schema, '_', 'sql'].join('/')}`;
}

// "ADMIN @ mydb": the user and the database's short name.
export function connectionName(url, user) {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // the name is only for show
  }
  const plain = /^[\d.]+$|^\[|^localhost$/.test(host); // an address, not a name
  let label = plain ? host : host.split('.')[0] || 'oracle';
  const adb = /^[a-z0-9]+-([a-z0-9]+)$/i.exec(label);
  if (adb && host.includes('oraclecloudapps')) label = adb[1];
  return `${String(user).toUpperCase()} @ ${label}`;
}

// ---------------------------------------------------------------- answers

const ERROR_LINE = /^(?:.*?\b)?((?:ORA|PLS|SP2)-\d{4,5}:?.*)$/m;

function responseText(item) {
  const text = (item.response || []).join('');
  return text.replace(/^\n+|\n+$/g, '');
}

// Oracle DATE / TIMESTAMP values come as ISO text: shown as 2024-01-31, or with the time when there is one.
function cellValue(value, column) {
  if (value === null || value === undefined) return null;
  const type = String(column.columnTypeName || '').toUpperCase();
  if (typeof value === 'string' && (type === 'DATE' || type.startsWith('TIMESTAMP'))) {
    const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d(?:\.\d+)?)Z?$/.exec(value);
    if (m) return m[2] === '00:00:00' && type === 'DATE' ? m[1] : `${m[1]} ${m[2]}`;
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

function itemError(item) {
  if (item.errorMessage || item.errorCode) {
    const message = String(item.errorMessage || `ORA-${String(item.errorCode).padStart(5, '0')}`).trim();
    return message;
  }
  const text = responseText(item);
  if (/Error (report|starting at line)|^ORA-\d{5}|\bSP2-\d{4}/m.test(text)) {
    return ERROR_LINE.exec(text)?.[1]?.trim() || text.split('\n').find((l) => l.trim()) || 'Oracle reported an error.';
  }
  return null;
}

// What an HTTP failure means, in words.
export function httpError(status, text, url) {
  let message = '';
  try {
    const body = JSON.parse(text);
    message = body.message || body.title || '';
  } catch {
    message = '';
  }
  if (status === 401 || status === 403) return 'Oracle refused the user name or password.';
  if (status === 404) return `There is no REST-Enabled SQL at ${url || 'that address'}. Check the address, and that this user is REST-enabled (see the Oracle guide in Tandem's docs).`;
  if (status === 555) return `Oracle couldn't run that${message ? `: ${message}` : ''}. Check the SQL.`;
  if (status === 502 || status === 503 || status === 504) {
    return `The Oracle database didn't answer (HTTP ${status}). An Always Free database stops after 7 days without use: start it again in the Oracle Cloud console.`;
  }
  return `Oracle answered HTTP ${status}${message ? `: ${message}` : ''}.`;
}

// ORDS's answer → the SQL workspace's results (the same shape as SQLite's).
export function readAnswer(status, text, url) {
  if (status !== 200) throw new Error(httpError(status, text, url));
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('Oracle’s answer wasn’t JSON: is the address the REST-Enabled SQL one (…/ords/<user>/_/sql)?');
  }
  const results = [];
  for (const item of body.items || []) {
    if (item.statementType === 'ignore') continue;
    const sql = Array.isArray(item.statementText) ? item.statementText.join(';\n') : String(item.statementText || '');
    const line = item.statementPos?.startLine ?? null;
    const error = itemError(item);
    if (error) {
      results.push({ error, sql, line, detail: responseText(item) || null });
      continue;
    }
    const rs = item.resultSet;
    if (rs && Array.isArray(rs.metadata)) {
      const rows = (rs.items || []).map((row) => rs.metadata.map((m) => cellValue(row[m.jsonColumnName], m)));
      results.push({
        sql,
        line,
        columns: rs.metadata.map((m) => m.columnName),
        rows,
        total: rows.length,
        truncated: !!rs.hasMore,
        more: !!rs.hasMore,
        modified: 0,
        ms: null,
      });
      continue;
    }
    const counts = Array.isArray(item.result) ? item.result : [item.result];
    const modified = item.statementType === 'dml' ? counts.reduce((a, b) => a + (Number(b) || 0), 0) : 0;
    results.push({ sql, line, columns: [], rows: [], total: 0, modified, message: responseText(item) || null, ms: null, kind: item.statementType });
  }
  const changed = results.some((r) => !r.error && r.columns.length === 0 && r.kind !== 'sqlplus');
  return { results, changed };
}

// ---------------------------------------------------------------- the database

const TYPES_WITH_LENGTH = new Set(['VARCHAR2', 'NVARCHAR2', 'CHAR', 'NCHAR', 'VARCHAR', 'RAW']);

const SCHEMA_SQL = `SELECT c.table_name, o.object_type, c.column_name, c.data_type, c.char_length, c.data_length, c.data_precision, c.data_scale, c.nullable,
  CASE WHEN EXISTS (SELECT 1 FROM user_constraints k JOIN user_cons_columns cc ON cc.constraint_name = k.constraint_name
                    WHERE k.constraint_type = 'P' AND k.table_name = c.table_name AND cc.column_name = c.column_name) THEN 1 ELSE 0 END AS pk
FROM user_tab_columns c JOIN user_objects o ON o.object_name = c.table_name AND o.object_type IN ('TABLE', 'VIEW')
WHERE c.table_name NOT LIKE 'BIN$%'
ORDER BY o.object_type, c.table_name, c.column_id;
SELECT table_name, XMLCAST(XMLQUERY('/ROWSET/ROW/C/text()' PASSING XMLTYPE(DBMS_XMLGEN.GETXML('SELECT COUNT(*) C FROM "' || table_name || '"')) RETURNING CONTENT) AS NUMBER) AS row_count
FROM user_tables WHERE table_name NOT LIKE 'BIN$%';`;

function typeText(c) {
  const type = c.DATA_TYPE;
  if (TYPES_WITH_LENGTH.has(type)) return `${type}(${c.CHAR_LENGTH || c.DATA_LENGTH})`;
  if (type === 'NUMBER' && c.DATA_PRECISION != null) return c.DATA_SCALE ? `NUMBER(${c.DATA_PRECISION},${c.DATA_SCALE})` : `NUMBER(${c.DATA_PRECISION})`;
  return type;
}

export function readSchema(status, text, url) {
  const { results } = readAnswer(status, text, url);
  const [columns, counts] = results;
  if (!columns || columns.error) throw new Error(columns?.error || 'Oracle didn’t list the tables.');
  const named = (r) => r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
  const countOf = new Map(counts && !counts.error ? named(counts).map((r) => [r.TABLE_NAME, r.ROW_COUNT]) : []);
  const tables = new Map();
  for (const c of named(columns)) {
    if (!tables.has(c.TABLE_NAME)) {
      tables.set(c.TABLE_NAME, { name: c.TABLE_NAME, type: c.OBJECT_TYPE === 'VIEW' ? 'view' : 'table', columns: [], count: countOf.get(c.TABLE_NAME) ?? null });
    }
    tables.get(c.TABLE_NAME).columns.push({ name: c.COLUMN_NAME, type: typeText(c), notnull: c.NULLABLE === 'N', pk: !!c.PK });
  }
  return [...tables.values()];
}

const quoteId = (name) => `"${String(name).replace(/"/g, '""')}"`;

export function createOracleDatabase(bridge, connection) {
  const ask = async (statementText, limit = MAX_ROWS) => {
    const { status, text } = await bridge.run(connection.id, JSON.stringify({ statementText, limit }));
    return { status, text };
  };
  return {
    async run(sql) {
      const { status, text } = await ask(sql);
      return readAnswer(status, text, connection.url);
    },
    async schema() {
      const { status, text } = await ask(SCHEMA_SQL, 5000);
      return readSchema(status, text, connection.url);
    },
    previewSql: (table) => `SELECT * FROM ${quoteId(table)} FETCH FIRST 100 ROWS ONLY`,
  };
}
