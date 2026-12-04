import { useMemo, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import Dialog from './Dialog.jsx';

// ⌘P / Ctrl+P: open a file by typing part of its name. The letters can be
// spread out ("dfcl" finds data/frame_clean.py); a match in the file's own
// name ranks before one in its folders.
export function rankFiles(paths, query, limit = 50) {
  const q = query.trim().toLowerCase().replace(/\s+/g, '');
  if (!q) return paths.slice(0, limit);
  const scored = [];
  for (const path of paths) {
    const lower = path.toLowerCase();
    const name = lower.slice(lower.lastIndexOf('/') + 1);
    let score = null;
    if (name.startsWith(q)) score = 0;
    else if (name.includes(q)) score = 1;
    else if (lower.includes(q)) score = 2;
    else if (spread(name, q)) score = 3;
    else if (spread(lower, q)) score = 4;
    if (score !== null) scored.push({ path, score });
  }
  scored.sort((a, b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((s) => s.path);
}

function spread(text, q) {
  let at = 0;
  for (const ch of q) {
    at = text.indexOf(ch, at);
    if (at < 0) return false;
    at += 1;
  }
  return true;
}

export default function QuickOpen({ paths, onOpen, onClose }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef(null);
  const found = useMemo(() => rankFiles(paths, query), [paths, query]);
  const current = Math.min(index, Math.max(found.length - 1, 0));

  const move = (delta) => {
    if (!found.length) return;
    const next = (current + delta + found.length) % found.length;
    setIndex(next);
    list.current?.children[next]?.scrollIntoView?.({ block: 'nearest' });
  };
  const open = (path) => {
    if (!path) return;
    onClose();
    onOpen(path);
  };

  return (
    <Dialog title="Open file" onClose={onClose} className="quick-open">
      <input
        className="field-input quick-open-input"
        data-autofocus
        value={query}
        placeholder="Type part of a file name"
        aria-label="File name"
        role="combobox"
        aria-expanded="true"
        aria-controls="quick-open-list"
        aria-activedescendant={found.length ? `quick-open-${current}` : undefined}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
            e.preventDefault();
            move(1);
          } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
            e.preventDefault();
            move(-1);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            open(found[current]);
          }
        }}
      />
      <ul className="quick-open-list" id="quick-open-list" role="listbox" aria-label="Files" ref={list}>
        {found.map((path, i) => {
          const slash = path.lastIndexOf('/');
          return (
            <li
              key={path}
              id={`quick-open-${i}`}
              role="option"
              aria-selected={i === current}
              className={i === current ? 'is-current' : ''}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => open(path)}
            >
              <FileText size={14} aria-hidden="true" />
              <span className="quick-open-name">{path.slice(slash + 1)}</span>
              {slash > 0 && <span className="quick-open-dir">{path.slice(0, slash)}</span>}
            </li>
          );
        })}
        {!found.length && <li className="quick-open-none">{paths.length ? 'No file matches.' : 'This project has no files yet.'}</li>}
      </ul>
    </Dialog>
  );
}
