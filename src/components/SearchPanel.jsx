import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, FileText, Search, X } from 'lucide-react';
import IconButton from './IconButton.jsx';
import { rankFiles } from './QuickOpen.jsx';
import { searchFiles } from '../lib/search.js';

const MOD = typeof navigator !== 'undefined' && /Mac|iPad|iPhone/.test(navigator.userAgent) ? '⌘⇧F' : 'Ctrl+Shift+F';

// Search in the project's files (in place of the Files list): files by name,
// and the text in them (a notebook by its cells). A result opens its file at
// that line (a notebook at that cell). search: { query, matchCase, wholeWord,
// regex }, kept by the app so it is still there after looking at a file.
export default function SearchPanel({ files, paths, search, onSearch, onOpenMatch, onOpenFile, onClose, focusTick }) {
  const input = useRef(null);
  const [folded, setFolded] = useState({});
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusTick]);

  // (Typing stays quick in a big project: the results follow a moment later.)
  const wanted = useDeferredValue(search);
  const found = useMemo(() => searchFiles(files, wanted.query, wanted), [files, wanted]);
  const named = useMemo(() => (wanted.query.trim() && !wanted.regex ? rankFiles(paths, wanted.query, 8) : []), [paths, wanted]);
  const first = found.groups[0];

  const option = (key, label, title) => (
    <button type="button" className="search-opt" aria-pressed={!!search[key]} aria-label={title} data-tooltip={title} onClick={() => onSearch({ [key]: !search[key] })}>
      {label}
    </button>
  );

  return (
    <nav className="sidebar-inner search-panel" aria-label="Search in files">
      <div className="panel-header">
        <span className="panel-title">Search</span>
        <IconButton icon={X} label="Back to the files" className="icon-btn-sm push-right" onClick={onClose} />
      </div>
      <div className="search-box">
        <Search size={14} aria-hidden="true" className="search-icon" />
        <input
          ref={input}
          type="search"
          enterKeyHint="search"
          placeholder={`Search in files (${MOD})`}
          aria-label="Search in files"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={search.query}
          onChange={(e) => onSearch({ query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (first) onOpenMatch(first.path, first.matches[0]);
              else if (named[0]) onOpenFile(named[0]);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              if (search.query) onSearch({ query: '' });
              else onClose();
            }
          }}
        />
        <div className="search-opts">
          {option('matchCase', 'Aa', 'Match case')}
          {option('wholeWord', <u>ab</u>, 'Whole word')}
          {option('regex', '.*', 'Regular expression')}
        </div>
      </div>
      <p className="search-summary" role="status">
        {found.error
          ? found.error
          : !search.query.trim()
            ? 'Type to search the names and text of this project’s files.'
            : found.total
              ? `${found.total}${found.truncated ? '+' : ''} result${found.total === 1 ? '' : 's'} in ${found.files} file${found.files === 1 ? '' : 's'}`
              : named.length
                ? 'No text matches; files by name below.'
                : 'Nothing found.'}
      </p>
      <div className="search-results">
        {named.length > 0 && (
          <section aria-label="Files by name">
            <h3 className="search-heading">Files by name</h3>
            <ul>
              {named.map((p) => (
                <li key={p}>
                  <button type="button" className="search-hit search-named" onClick={() => onOpenFile(p)}>
                    <FileText size={14} aria-hidden="true" />
                    <span className="search-text">{p}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {found.groups.length > 0 && (
          <section aria-label="In files">
            {named.length > 0 && <h3 className="search-heading">In files</h3>}
            {found.groups.map((g) => {
              const slash = g.path.lastIndexOf('/');
              return (
                <div key={g.path} className="search-group">
                  <button
                    type="button"
                    className="search-file"
                    aria-expanded={!folded[g.path]}
                    onClick={() => setFolded((f) => ({ ...f, [g.path]: !f[g.path] }))}
                  >
                    <ChevronRight size={13} className={`folder-chevron ${folded[g.path] ? '' : 'is-open'}`} aria-hidden="true" />
                    <span className="search-file-name">{g.path.slice(slash + 1)}</span>
                    {slash > 0 && <span className="search-file-dir">{g.path.slice(0, slash)}</span>}
                    <span className="search-count">
                      {g.matches.length}
                      {g.more ? '+' : ''}
                    </span>
                  </button>
                  {!folded[g.path] && (
                    <ul>
                      {g.matches.map((m, i) => (
                        <li key={i}>
                          <button
                            type="button"
                            className="search-hit"
                            onClick={() => onOpenMatch(g.path, m)}
                            aria-label={`${g.path}, ${m.cell ? `cell ${m.cell}, ` : ''}line ${m.line}: ${m.preview.before}${m.preview.match}${m.preview.after}`}
                          >
                            <span className="search-line">{m.cell ? `[${m.cell}] ${m.line}` : m.line}</span>
                            <span className="search-text">
                              {m.preview.before}
                              <mark>{m.preview.match}</mark>
                              {m.preview.after}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
            {found.truncated && <p className="search-note">Only the first results are shown: make the search narrower to see the rest.</p>}
          </section>
        )}
      </div>
    </nav>
  );
}
