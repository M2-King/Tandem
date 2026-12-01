import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSqlEngine } from '../sql/sqlEngine.js';
import { ORACLE, createOracleDatabase } from '../sql/oracle.js';
import { PRACTICE_DB, PRACTICE_EXERCISES, PRACTICE_SCHEMA, PRACTICE_SQL } from '../sql/practice.js';
import { isDatabase } from '../lib/fileTypes.js';
import { loadJSON, saveJSON } from '../lib/storage.js';

// The SQL workspace: one database open at a time, SQL from the editor run
// against it, and the results.
//   - A SQLite database: a .db file in the project. Every change a statement
//     makes is saved to the file straight away, so Python code (sqlite3) and
//     other tools see the same data. Oracle-style SQL works too (oracleCompat.js).
//   - An Oracle database (oracle.js), when the app keeps a connection to one:
//     chosen as "oracle:<id>". The app sends the SQL; Oracle keeps the data.
const ORACLE_PREFIX = 'oracle:';
export const isOracle = (choice) => typeof choice === 'string' && choice.startsWith(ORACLE_PREFIX);

export function useSqlWorkspace({ backend, ws, notify, active }) {
  const engine = useMemo(() => createSqlEngine(), []);
  useEffect(() => () => engine.close(), [engine]);
  const projectKey = ws.project ? `tandem.sql.db:${ws.project.root}` : null;
  const databases = useMemo(() => (ws.fileOrder || []).filter(isDatabase), [ws.fileOrder]);
  const [connections, setConnections] = useState([]);
  const [connectionsReady, setConnectionsReady] = useState(!ORACLE);
  const [dbPath, setDbPath] = useState(null);
  const [opened, setOpened] = useState(null); // the database open now: a .db path or oracle:<id>
  const [tables, setTables] = useState([]);
  const [status, setStatus] = useState('idle'); // idle | opening | running
  const [result, setResult] = useState(null); // { sql, results, changed, stopped, error, at, ms, database, engine }
  const [history, setHistory] = useState([]);
  const busy = useRef(false);
  const failed = useRef(null); // a database that couldn't be opened: not tried again by itself
  const runId = useRef(0); // an Oracle run whose answer is still wanted

  const connectionsNow = useRef([]); // the latest list, for callbacks made before it arrived
  const connectionOf = useCallback(
    (choice) => (isOracle(choice) ? (connections.length ? connections : connectionsNow.current).find((c) => ORACLE_PREFIX + c.id === choice) || null : null),
    [connections]
  );
  const findConnection = (choice) => (isOracle(choice) ? connectionsNow.current.find((c) => ORACLE_PREFIX + c.id === choice) || null : null);
  const labelOf = useCallback((choice) => connectionOf(choice)?.name || choice, [connectionOf]);
  const oracleDb = useMemo(() => {
    const connection = connectionOf(opened);
    return connection && ORACLE ? createOracleDatabase(ORACLE, connection) : null;
  }, [connectionOf, opened]);

  const loadConnections = useCallback(async () => {
    if (!ORACLE) return [];
    try {
      const list = await ORACLE.list();
      connectionsNow.current = list;
      setConnections(list);
      return list;
    } catch {
      return [];
    } finally {
      setConnectionsReady(true);
    }
  }, []);
  useEffect(() => {
    loadConnections();
  }, [loadConnections]);

  // The database chosen last time in this project, else the first one there is.
  useEffect(() => {
    if (!projectKey || !connectionsReady) return;
    const saved = loadJSON(projectKey, null);
    const choices = [...databases, ...connections.map((c) => ORACLE_PREFIX + c.id)];
    setDbPath((current) => current || (saved && choices.includes(saved) ? saved : choices[0] || null));
  }, [projectKey, databases, connections, connectionsReady]);

  const open = useCallback(
    async (path, { auto = false } = {}) => {
      if (!auto) failed.current = null;
      setDbPath(path); // shown as chosen while it opens
      setStatus('opening');
      try {
        const connection = findConnection(path);
        if (isOracle(path)) {
          if (!connection) throw new Error('that Oracle connection isn’t on this device any more.');
          setTables(await createOracleDatabase(ORACLE, connection).schema());
        } else {
          const bytes = path ? await backend.readRaw(path) : null;
          setTables(await engine.open(bytes));
        }
        setOpened(path);
        setDbPath(path);
        if (projectKey) saveJSON(projectKey, path);
      } catch (e) {
        failed.current = path;
        setDbPath(path);
        notify(`Couldn't open ${findConnection(path)?.name || path}: ${e.message}`);
        setOpened(null);
        setTables([]);
      } finally {
        setStatus('idle');
      }
    },
    [backend, engine, notify, projectKey]
  );

  // Open the chosen database when the SQL workspace is shown.
  useEffect(() => {
    if (active && dbPath && dbPath !== opened && dbPath !== failed.current && status === 'idle') open(dbPath, { auto: true });
  }, [active, dbPath, opened, status, open]);

  const save = useCallback(async () => {
    const bytes = await engine.export();
    await backend.writeRaw(opened, bytes);
  }, [engine, backend, opened]);

  const run = useCallback(
    async (sql, { label } = {}) => {
      if (busy.current) return;
      if (!opened) {
        notify(dbPath && failed.current === dbPath ? `${labelOf(dbPath)} isn't open: click Reload (↻) in Database to try again.` : 'Choose a database first (or create the practice database).');
        return;
      }
      if (!sql.trim()) return;
      busy.current = true;
      setStatus('running');
      const started = performance.now();
      const id = ++runId.current;
      const kind = oracleDb ? 'oracle' : 'sqlite';
      const database = labelOf(opened);
      try {
        const out = oracleDb ? await oracleDb.run(sql) : await engine.run(sql);
        if (id !== runId.current) return; // stopped meanwhile
        if (!oracleDb && out.changed) await save();
        if (oracleDb) {
          if (out.changed) await oracleDb.schema().then(setTables, () => {});
        } else {
          setTables(await engine.schema());
        }
        const entry = { sql, label, ...out, at: Date.now(), ms: Math.round(performance.now() - started), database, engine: kind };
        setResult(entry);
        setHistory((h) => [{ sql, label, at: entry.at, ok: !out.results.some((r) => r.error), statements: out.results.length }, ...h].slice(0, 30));
      } catch (e) {
        if (id !== runId.current) return;
        const stopped = e.message === 'Stopped.';
        setResult({ sql, label, results: [], stopped, error: stopped ? null : e.message, at: Date.now(), database, engine: kind });
      } finally {
        if (id === runId.current) {
          busy.current = false;
          setStatus('idle');
        }
      }
    },
    [engine, notify, opened, dbPath, save, oracleDb, labelOf]
  );

  const stop = useCallback(async () => {
    if (oracleDb) {
      // The request can't be taken back: stop waiting for its answer.
      runId.current += 1;
      busy.current = false;
      setStatus('idle');
      setResult({ sql: '', results: [], stopped: true, at: Date.now(), database: labelOf(opened), engine: 'oracle' });
      return;
    }
    try {
      setTables(await engine.stop());
    } finally {
      busy.current = false;
      setStatus('idle');
    }
  }, [engine, oracleDb, labelOf, opened]);

  // A new, empty database file.
  const create = useCallback(
    async (path) => {
      await engine.open(null);
      const bytes = await engine.export();
      await backend.writeRaw(path, bytes);
      ws.noteFile(path);
      await open(path);
      notify(`Created ${path}`);
    },
    [engine, backend, ws, open, notify]
  );

  // The practice school database and its exercises file.
  const createPractice = useCallback(async () => {
    if (!databases.includes(PRACTICE_DB)) {
      await engine.open(null);
      await engine.run(PRACTICE_SCHEMA);
      await backend.writeRaw(PRACTICE_DB, await engine.export());
      ws.noteFile(PRACTICE_DB);
    }
    if (ws.files[PRACTICE_SQL] === undefined) await ws.createFile(PRACTICE_SQL, PRACTICE_EXERCISES);
    else ws.openFile(PRACTICE_SQL);
    await open(PRACTICE_DB);
    notify('Practice database ready: open practice.sql and run a query.');
  }, [databases, engine, backend, ws, open, notify]);

  const preview = useCallback(
    (table) =>
      run(oracleDb ? oracleDb.previewSql(table) : `SELECT * FROM "${table.replace(/"/g, '""')}" LIMIT 100;`, { label: `Preview of ${table}` }),
    [run, oracleDb]
  );

  // Oracle connections, kept by the app (with their passwords, which the page never gets back).
  const saveConnection = useCallback(
    async (fields) => {
      const answer = await ORACLE.save(fields);
      if (answer.ok) {
        await loadConnections();
        failed.current = null;
      }
      return answer;
    },
    [loadConnections]
  );

  const removeConnection = useCallback(
    async (id) => {
      await ORACLE.remove(id);
      const list = await loadConnections();
      if (opened === ORACLE_PREFIX + id || dbPath === ORACLE_PREFIX + id) {
        setOpened(null);
        setTables([]);
        const next = databases[0] || (list[0] ? ORACLE_PREFIX + list[0].id : null);
        setDbPath(next);
        if (projectKey) saveJSON(projectKey, next);
      }
    },
    [loadConnections, opened, dbPath, databases, projectKey]
  );

  return {
    databases,
    connections,
    oracleAvailable: !!ORACLE,
    dbPath: opened,
    choosing: dbPath,
    engine: oracleDb ? 'oracle' : 'sqlite',
    connection: connectionOf(opened || dbPath),
    label: labelOf(opened || dbPath),
    tables,
    status,
    result,
    history,
    open,
    run,
    stop,
    create,
    createPractice,
    preview,
    saveConnection,
    removeConnection,
    reload: () => (opened || dbPath) && open(opened || dbPath),
  };
}
