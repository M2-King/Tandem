import { useCallback, useEffect, useRef, useState } from 'react';
import { loadJSON, saveJSON } from '../lib/storage.js';

const SAVE_DELAY = 400;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// A name that is safe as a project file: no folders, no leading dot (hidden
// files aren't listed), no characters file systems refuse.
export function safeFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop();
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^[.\s]+/, '').trim();
  return cleaned.slice(0, 120) || 'file';
}

// data.csv → data (2).csv, data (3).csv, … when the name is taken.
// `taken` holds lower-case names when the file system ignores case (Windows,
// macOS): Data.csv and data.csv are then the same file.
export function uniqueFileName(name, taken, { ignoreCase = false } = {}) {
  const has = (n) => taken.has(ignoreCase ? n.toLowerCase() : n);
  if (!has(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!has(candidate)) return candidate;
  }
}

// Windows and macOS file systems ignore case by default.
const IGNORE_CASE = typeof navigator !== 'undefined' && /Win|Mac/i.test(navigator.platform || navigator.userAgent || '');

// The project on disk, through the local runtime. Same shape as
// useWorkspace (files, openTabs, activePath, breakpoints, …) so the editor,
// tabs and file list work unchanged.
//
// Edits are written to disk shortly after typing. A write carries the hash
// of the version it replaces; if the file changed on disk in between, the
// write is refused and the person is told, instead of silently overwriting.
const WHY_UNREADABLE = {
  'too-large': 'it is too large to edit here',
  binary: 'it isn’t a text file',
  'not-utf8': 'it isn’t UTF-8 text',
  locked: 'another program has it open, or it may not be read',
  unreadable: 'it couldn’t be read (if it is in OneDrive, it may be online only)',
  error: 'it couldn’t be read',
};

// A file the desktop app was asked to open ("Open with Tandem"), once.
export function requestedFile() {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('open');
}

export function useDiskWorkspace(onSave, backend, { notify } = {}) {
  const [files, setFiles] = useState({});
  const [fileOrder, setFileOrder] = useState([]);
  const [unreadable, setUnreadable] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [project, setProject] = useState(null);
  const [ui, setUi] = useState({ openTabs: [], activePath: null, breakpoints: {} });
  const hashes = useRef({});
  const pending = useRef(new Map()); // path -> timer
  const latest = useRef({});
  latest.current = files;
  const orderRef = useRef([]);
  orderRef.current = fileOrder;
  const uiKey = project ? `tandem.local.ui.v1:${project.root}` : null;
  const requested = useRef(requestedFile());

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const status = await backend.status();
      const list = await backend.listFiles();
      const loaded = {};
      const skipped = {};
      // One file that can't be read doesn't stop the project from opening: it
      // stays in the list, as one Tandem can't show.
      await Promise.all(
        list.map(async ({ path }) => {
          const file = await backend.readFile(path).catch(() => ({ text: null, reason: 'error' }));
          if (file.text == null) skipped[path] = file.reason;
          else {
            loaded[path] = file.text;
            hashes.current[path] = file.hash;
          }
        })
      );
      setProject(status.project);
      setFiles(loaded);
      setUnreadable(skipped);
      setFileOrder(list.map((f) => f.path));
      const saved = loadJSON(`tandem.local.ui.v1:${status.project.root}`, null);
      let openTabs = (saved?.openTabs || []).filter((p) => p in loaded);
      const firstPy = list.find((f) => f.path.endsWith('.py'))?.path || null;
      let activePath = openTabs.includes(saved?.activePath) ? saved.activePath : openTabs[0] || firstPy;
      if (!openTabs.length && firstPy) openTabs = [firstPy];
      // Opened from Explorer: that file is the one shown.
      const want = requested.current;
      requested.current = null;
      if (want) {
        window.history.replaceState(null, '', window.location.pathname + window.location.hash); // keeps #/device
        if (want in loaded) {
          if (!openTabs.includes(want)) openTabs = [...openTabs, want];
          activePath = want;
        } else {
          notify?.(`Tandem can't open ${want}: ${WHY_UNREADABLE[skipped[want]] || 'it isn’t in the project’s file list'}.`);
        }
      }
      setUi({ openTabs, activePath, breakpoints: saved?.breakpoints || {} });
    } catch (e) {
      setLoadError(e.message);
      notify?.(`Couldn't load the project's files: ${e.message}`, { label: 'Try again', onClick: () => load() });
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend]);

  useEffect(() => {
    load();
  }, [load]);

  // Tabs, the active file and breakpoints are remembered per project.
  useEffect(() => {
    if (uiKey) saveJSON(uiKey, ui);
  }, [uiKey, ui]);

  const writeNow = useCallback(
    async (path) => {
      pending.current.delete(path);
      const text = latest.current[path];
      if (text == null) return;
      try {
        const result = await backend.writeFile(path, text, hashes.current[path]);
        hashes.current[path] = result.hash;
        if (!pending.current.size) onSave?.('saved');
      } catch (e) {
        onSave?.('failed');
        notify?.(`Couldn't save ${path}: ${e.message}`);
      }
    },
    [backend, onSave, notify]
  );

  const setFile = useCallback(
    (path, content) => {
      setFiles((f) => (f[path] === content ? f : { ...f, [path]: content }));
      latest.current = { ...latest.current, [path]: content };
      clearTimeout(pending.current.get(path));
      onSave?.('saving');
      pending.current.set(path, setTimeout(() => writeNow(path), SAVE_DELAY));
    },
    [writeNow, onSave]
  );

  // Write every pending edit now (before a run, so it runs what you see).
  const flush = useCallback(async () => {
    const paths = [...pending.current.keys()];
    paths.forEach((p) => clearTimeout(pending.current.get(p)));
    await Promise.all(paths.map((p) => writeNow(p)));
  }, [writeNow]);

  const createFile = useCallback(
    async (path, text = '') => {
      const result = await backend.createFile(path, text);
      hashes.current[path] = result.hash;
      setFiles((f) => ({ ...f, [path]: text }));
      setFileOrder((order) => [...order, path].sort());
      setUi((u) => ({ ...u, openTabs: u.openTabs.includes(path) ? u.openTabs : [...u.openTabs, path], activePath: path }));
    },
    [backend]
  );

  // Files brought in from elsewhere (Add files…, drag and drop): any kind,
  // copied into the project folder. A taken name gets " (2)"; nothing is
  // overwritten. The first readable one opens. A name the folder already has
  // although the list doesn't show it (another case of the same name on
  // Windows, a file the list left out) also gets " (2)": adding never fails
  // over a name.
  const addFiles = useCallback(
    async (list) => {
      const key = (n) => (IGNORE_CASE ? n.toLowerCase() : n);
      const taken = new Set(orderRef.current.map(key));
      const added = [];
      const failed = [];
      for (const file of list) {
        if (file.size > MAX_UPLOAD_BYTES) {
          failed.push(`${file.name} is larger than 25 MB`);
          continue;
        }
        const data = await file.arrayBuffer();
        for (let attempt = 0; ; attempt++) {
          const path = uniqueFileName(safeFileName(file.name), taken, { ignoreCase: IGNORE_CASE });
          try {
            await backend.uploadFile(path, data);
            taken.add(key(path));
            added.push(path);
          } catch (e) {
            if (/already exists/i.test(e.message) && attempt < 50) {
              taken.add(key(path));
              continue;
            }
            failed.push(`${file.name}: ${e.message}`);
          }
          break;
        }
      }
      const loaded = {};
      const skipped = {};
      await Promise.all(
        added.map(async (path) => {
          const file = await backend.readFile(path).catch(() => ({ text: null, reason: 'unreadable' }));
          if (file.text == null) skipped[path] = file.reason;
          else {
            loaded[path] = file.text;
            hashes.current[path] = file.hash;
          }
        })
      );
      setFiles((f) => ({ ...f, ...loaded }));
      setUnreadable((u) => ({ ...u, ...skipped }));
      setFileOrder((order) => [...new Set([...order, ...added])].sort());
      const first = added.find((p) => p in loaded);
      if (first) {
        setUi((u) => ({ ...u, openTabs: u.openTabs.includes(first) ? u.openTabs : [...u.openTabs, first], activePath: first }));
      }
      return { added, failed };
    },
    [backend]
  );

  // Rename or move a file (the assistant's, after the person allowed it); its
  // tab, breakpoints and text follow it. Returns an error message, or null.
  const renameFile = useCallback(
    async (from, to) => {
      await flush();
      try {
        await backend.renameFile(from, to);
      } catch (e) {
        return e.message;
      }
      const move = (o) => {
        if (!(from in o)) return o;
        const { [from]: value, ...rest } = o;
        return { ...rest, [to]: value };
      };
      latest.current = move(latest.current);
      hashes.current = move(hashes.current);
      setFiles(move);
      setUnreadable(move);
      setFileOrder((order) => [...new Set(order.map((p) => (p === from ? to : p)))].sort());
      setUi((u) => ({
        ...u,
        openTabs: u.openTabs.map((p) => (p === from ? to : p)),
        activePath: u.activePath === from ? to : u.activePath,
        breakpoints: move(u.breakpoints),
      }));
      return null;
    },
    [backend, flush]
  );

  // Delete a file (kept in .tandem/trash). Returns { error } or { kept }.
  const removeFile = useCallback(
    async (path) => {
      clearTimeout(pending.current.get(path));
      pending.current.delete(path);
      let result;
      try {
        result = await backend.removeFile(path);
      } catch (e) {
        return { error: e.message };
      }
      const drop = (o) => {
        if (!(path in o)) return o;
        const { [path]: _gone, ...rest } = o;
        return rest;
      };
      latest.current = drop(latest.current);
      hashes.current = drop(hashes.current);
      setFiles(drop);
      setUnreadable(drop);
      setFileOrder((order) => order.filter((p) => p !== path));
      setUi((u) => {
        const index = u.openTabs.indexOf(path);
        const openTabs = u.openTabs.filter((p) => p !== path);
        const activePath = u.activePath === path ? openTabs[Math.min(index, openTabs.length - 1)] || null : u.activePath;
        return { ...u, openTabs, activePath, breakpoints: drop(u.breakpoints) };
      });
      return { kept: result?.kept };
    },
    [backend]
  );

  // A file created outside the editor (a database the SQL workspace saved): list it.
  const noteFile = useCallback((path) => setFileOrder((order) => (order.includes(path) ? order : [...order, path].sort())), []);

  const openFile = useCallback(
    (path) =>
      setUi((u) => ({
        ...u,
        openTabs: u.openTabs.includes(path) ? u.openTabs : [...u.openTabs, path],
        activePath: path,
      })),
    []
  );

  // Open a file the desktop app was handed while this project is open; it
  // may be newer than the file list.
  const openFromOutside = useCallback(
    async (path) => {
      if (!(path in latest.current)) {
        const file = await backend.readFile(path).catch((e) => ({ text: null, error: e.message }));
        if (file.text == null) {
          notify?.(`Tandem can't open ${path}: ${WHY_UNREADABLE[file.reason] || file.error?.replace(/\.$/, '') || 'it couldn’t be read'}.`);
          return false;
        }
        hashes.current[path] = file.hash;
        latest.current = { ...latest.current, [path]: file.text };
        setFiles((f) => ({ ...f, [path]: file.text }));
        setFileOrder((order) => (order.includes(path) ? order : [...order, path].sort()));
      }
      openFile(path);
      return true;
    },
    [backend, notify, openFile]
  );

  const closeTab = useCallback(
    (path) =>
      setUi((u) => {
        const index = u.openTabs.indexOf(path);
        const openTabs = u.openTabs.filter((p) => p !== path);
        const activePath = u.activePath === path ? openTabs[Math.min(index, openTabs.length - 1)] || null : u.activePath;
        return { ...u, openTabs, activePath };
      }),
    []
  );

  const toggleBreakpoint = useCallback(
    (path, line) =>
      setUi((u) => {
        const current = u.breakpoints[path] || [];
        const next = current.includes(line) ? current.filter((l) => l !== line) : [...current, line].sort((a, b) => a - b);
        return { ...u, breakpoints: { ...u.breakpoints, [path]: next } };
      }),
    []
  );

  // Flush on close so a pending edit isn't lost.
  useEffect(() => {
    const onHide = () => {
      flush();
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [flush]);

  return {
    files,
    openTabs: ui.openTabs,
    activePath: ui.activePath,
    breakpoints: ui.breakpoints,
    fileOrder,
    unreadable,
    loading,
    loadError,
    project,
    reload: load,
    openFile,
    openFromOutside,
    closeTab,
    setFile,
    toggleBreakpoint,
    createFile,
    addFiles,
    renameFile,
    removeFile,
    noteFile,
    flush,
    resetFile: () => {},
    reset: () => {},
  };
}
