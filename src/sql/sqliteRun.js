// Running SQL on an open sql.js database, for the SQLite worker (and its tests).
//
// Every statement runs in order, as written for SQLite or in Oracle's style
// (oracleCompat.js). The run stops at the first error, except after a DROP:
// as in Oracle's SQL Developer, a script that starts by dropping its tables
// carries on when one isn't there yet.

import { CASCADE_MARK, addFunctions, hintFor, shownSql, skipComments, statementEnd, translate } from './oracleCompat.js';

export const MAX_ROWS = 1000; // shown per statement; the full count is still reported

const quoteId = (name) => `"${String(name).replace(/"/g, '""')}"`;

function cell(value) {
  if (value instanceof Uint8Array) return { blob: value.length };
  return value;
}

const lineAt = (sql, offset) => sql.slice(0, offset).split('\n').length;

// The statement starting at `from`: its text, for messages.
function statementAt(sql, from) {
  const end = statementEnd(sql, from);
  return sql.slice(from, end < 0 ? sql.length : end).trim().slice(0, 300);
}

const isDrop = (statement) => /^DROP\s/i.test(statement);

const NOTHING_TO = {
  COMMIT: 'Committed. (SQLite saves each statement as soon as it runs.)',
  END: 'Committed. (SQLite saves each statement as soon as it runs.)',
  ROLLBACK: 'Nothing to roll back: SQLite saved each statement as it ran. (In Oracle, ROLLBACK undoes the changes since the last COMMIT.)',
};

// Foreign keys checked, Oracle's functions and DUAL there.
export function prepareDatabase(db) {
  db.exec('PRAGMA foreign_keys = ON;');
  addFunctions(db);
}

// A DROP of something that isn't there yet: what the note says instead of an error.
function nothingToDrop(message) {
  const m = /^no such (table|view|index|trigger): (?:main\.)?(.+)$/i.exec(message);
  if (!m) return null;
  return `${m[2]} isn’t there yet: nothing to drop. (Oracle reports ORA-00942 here and carries on.)`;
}

// keepGoing: carry on after every error, and report a DROP of a table that
// isn't there as the error it is (as ORDS does; packaging/mock-ords.mjs).
export function run(db, source, { keepGoing = false } = {}) {
  const sql = translate(source);
  const results = [];
  let changed = false;
  let from = 0; // where the statements still to run start in `sql`

  for (;;) {
    const chunk = sql.slice(from);
    const iterator = db.iterateStatements(chunk);
    let restart = -1;
    for (;;) {
      const remaining = iterator.getRemainingSQL();
      const at = from + chunk.length - remaining.length;
      const start = skipComments(sql, at);
      if (start >= sql.length) return { results, changed };
      const text = statementAt(sql, start);
      const line = lineAt(sql, start);
      // DROP TABLE … CASCADE CONSTRAINTS: the foreign keys pointing at it don't stop it.
      const cascade = text.includes(CASCADE_MARK);
      if (cascade) db.exec('PRAGMA foreign_keys = OFF;');
      const fail = (e) => {
        const message = String(e?.message || e);
        const shown = shownSql(text);
        const hint = hintFor(message, shown);
        results.push({ error: message, hint, sql: shown, line });
      };
      try {
        let next;
        try {
          next = iterator.next();
        } catch (e) {
          // SQLite couldn't read the statement: carry on after it only for a DROP.
          const note = !keepGoing && isDrop(text) ? nothingToDrop(String(e?.message || e)) : null;
          if (note) results.push({ sql: shownSql(text), line, columns: [], rows: [], total: 0, modified: 0, message: note, note: true, ms: 0 });
          else fail(e);
          const end = statementEnd(sql, start);
          if ((keepGoing || isDrop(text)) && end > 0) restart = end;
          break;
        }
        if (next.done) return { results, changed };
        const stmt = next.value;
        const started = performance.now();
        const columns = stmt.getColumnNames();
        const rows = [];
        let total = 0;
        try {
          while (stmt.step()) {
            total += 1;
            if (rows.length < MAX_ROWS) rows.push(stmt.get().map(cell));
          }
        } catch (e) {
          const word = /^\s*(\w+)/.exec(text)?.[1]?.toUpperCase();
          if (NOTHING_TO[word] && /no transaction is active/i.test(String(e?.message || e))) {
            results.push({ sql: text, line, columns: [], rows: [], total: 0, modified: 0, message: NOTHING_TO[word], ms: 0 });
            continue;
          }
          fail(e);
          if (keepGoing || isDrop(text)) continue;
          return { results, changed };
        }
        const writes = columns.length === 0;
        if (writes) changed = true;
        results.push({
          sql: shownSql(stmt.getSQL()),
          line,
          columns,
          rows,
          total,
          truncated: total > rows.length,
          modified: writes ? db.getRowsModified() : 0,
          ms: Math.round((performance.now() - started) * 10) / 10,
        });
      } finally {
        if (cascade) db.exec('PRAGMA foreign_keys = ON;');
      }
    }
    if (restart < 0) return { results, changed };
    from = restart;
  }
}

export function schema(db) {
  const list = db.exec("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type DESC, name");
  return (list[0]?.values || []).map(([name, type]) => {
    const columns = (db.exec(`PRAGMA table_info(${quoteId(name)})`)[0]?.values || []).map(([, col, colType, notnull, , pk]) => ({
      name: col,
      type: colType,
      notnull: !!notnull,
      pk: !!pk,
    }));
    let count = null;
    try {
      count = db.exec(`SELECT count(*) FROM ${quoteId(name)}`)[0].values[0][0];
    } catch {
      // A view that fails (e.g. refers to a dropped table): no count.
    }
    return { name, type, columns, count };
  });
}
