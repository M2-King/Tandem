import { useEffect, useMemo, useRef, useState } from 'react';
import { FileArchive, Folder } from 'lucide-react';
import Dialog from './Dialog.jsx';
import { zipName } from '../lib/zip.js';

// Download several project files as one .zip: tick files (a folder ticks
// everything in it), name the .zip, download. Opens with what was picked in
// the Files list (⌘/Ctrl-click, Shift-click) or the file its menu came from.
function Box({ checked, mixed = false, onChange, label, children, className = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <label className={`zip-row ${className}`}>
      <input ref={ref} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      {children}
    </label>
  );
}

export default function ZipDialog({ paths, initial = [], projectName, onDownload, onClose }) {
  const [chosen, setChosen] = useState(() => new Set(initial.length ? initial : paths));
  const [name, setName] = useState(() => zipName('', projectName || 'files'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const list = useRef(null);
  // The first ticked file in view (what was picked may be far down the list).
  useEffect(() => {
    if (!initial.length) return;
    const row = [...(list.current?.querySelectorAll('.zip-row:not(.zip-all)') || [])].find((r) => r.querySelector('input')?.checked);
    row?.scrollIntoView({ block: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Top-level files, then folders (by their first part) with what is in them.
  const groups = useMemo(() => {
    const top = [];
    const folders = new Map();
    for (const p of paths) {
      const slash = p.indexOf('/');
      if (slash < 0) top.push(p);
      else {
        const folder = p.slice(0, slash);
        if (!folders.has(folder)) folders.set(folder, []);
        folders.get(folder).push(p);
      }
    }
    return { top, folders: [...folders.entries()] };
  }, [paths]);

  const set = (list, on) =>
    setChosen((c) => {
      const next = new Set(c);
      for (const p of list) (on ? next.add(p) : next.delete(p));
      return next;
    });
  const all = chosen.size === paths.length && paths.length > 0;
  const count = paths.filter((p) => chosen.has(p)).length;

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDownload(
        paths.filter((p) => chosen.has(p)),
        zipName(name, projectName)
      );
      onClose();
    } catch (e) {
      setError(e.message || String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog title="Download as .zip" onClose={onClose} className="dialog-confirm dialog-zip">
      <h2 className="dialog-title">Download as .zip</h2>
      <p className="dialog-text">Choose the files to put in it. A folder takes everything in it.</p>
      <div ref={list} className="zip-list" role="group" aria-label="Files in the .zip">
        <Box checked={all} mixed={!all && count > 0} onChange={(on) => set(paths, on)} label="All files" className="zip-all">
          <span>All files</span>
          <span className="zip-count">
            {count} of {paths.length}
          </span>
        </Box>
        {groups.top.map((p) => (
          <Box key={p} checked={chosen.has(p)} onChange={(on) => set([p], on)} label={p}>
            <span className="zip-name">{p}</span>
          </Box>
        ))}
        {groups.folders.map(([folder, inside]) => {
          const n = inside.filter((p) => chosen.has(p)).length;
          return (
            <div key={folder} className="zip-folder">
              <Box checked={n === inside.length} mixed={n > 0 && n < inside.length} onChange={(on) => set(inside, on)} label={`Folder ${folder}`}>
                <Folder size={14} aria-hidden="true" />
                <span className="zip-name">{folder}</span>
                <span className="zip-count">{inside.length}</span>
              </Box>
              {inside.map((p) => (
                <Box key={p} checked={chosen.has(p)} onChange={(on) => set([p], on)} label={p} className="zip-child">
                  <span className="zip-name">{p.slice(folder.length + 1)}</span>
                </Box>
              ))}
            </div>
          );
        })}
      </div>
      <label className="zip-file-name">
        <span className="field-label">Name</span>
        <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} aria-label="Name of the .zip" />
      </label>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={download} disabled={!count || busy} data-autofocus>
          <FileArchive size={14} aria-hidden="true" />
          {busy ? 'Making the .zip…' : `Download .zip (${count} file${count === 1 ? '' : 's'})`}
        </button>
      </div>
    </Dialog>
  );
}
