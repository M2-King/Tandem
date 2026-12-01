// SQLite for the SQL workspace (sql.js: the real SQLite engine compiled to
// WebAssembly). It runs in its own worker, so a slow or endless query never
// freezes Tandem, and Stop can end it by ending the worker.
//
// Messages (each answered with { id, ok, result | error }):
//   open { bytes? }   open a database (no bytes: a new, empty one)
//   run { sql }       run every statement in order (sqliteRun.js)
//   schema            tables and views, their columns and row counts
//   export            the database file as bytes

import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { prepareDatabase, run, schema } from './sqliteRun.js';

const ready = initSqlJs({ locateFile: () => wasmUrl });
let db = null;

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    const SQL = await ready;
    let result = null;
    let transfer = [];
    if (type === 'open') {
      db?.close();
      db = new SQL.Database(e.data.bytes ? new Uint8Array(e.data.bytes) : undefined);
      prepareDatabase(db);
      result = schema(db);
    } else if (!db) {
      throw new Error('No database is open.');
    } else if (type === 'run') {
      result = run(db, String(e.data.sql || ''));
    } else if (type === 'schema') {
      result = schema(db);
    } else if (type === 'export') {
      result = db.export();
      // export() may reopen the database: foreign keys, functions and DUAL again.
      prepareDatabase(db);
      transfer = [result.buffer];
    }
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
