import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileCode2, FileSpreadsheet, FileText, Folder, FolderOpen, ChevronRight, ChevronLeft, ChevronsDownUp, Layers, Plus, Upload, NotebookText, FileDatabase, FileBraces, FileImage, Users, MoreHorizontal, Pencil, Trash2, Download, FileArchive, X, Search } from 'lucide-react';
import { MenuItem } from './Menu.jsx';
import IconButton from './IconButton.jsx';
import { typeOf } from '../lib/fileTypes.js';

const CODE = new Set(['python', 'javascript', 'typescript', 'shell', 'r', 'java', 'c', 'cpp', 'html', 'css', 'sql']);
const iconFor = (path) => {
  const type = typeOf(path)?.id;
  if (type === 'notebook') return NotebookText;
  if (type === 'database') return FileDatabase;
  if (type === 'csv') return FileSpreadsheet;
  if (type === 'json' || type === 'yaml' || type === 'toml' || type === 'xml') return FileBraces;
  if (CODE.has(type)) return FileCode2;
  if (/\.(png|jpe?g|gif|svg|webp)$/i.test(path)) return FileImage;
  return FileText;
};

// Builds a one-level tree: top-level files, then folders with their files.
function buildTree(paths) {
  const root = [];
  const folders = new Map();
  for (const path of paths) {
    const parts = path.split('/');
    if (parts.length === 1) root.push({ type: 'file', path, name: path });
    else {
      const folder = parts[0];
      if (!folders.has(folder)) {
        folders.set(folder, { type: 'folder', name: folder, children: [] });
        root.push(folders.get(folder));
      }
      folders.get(folder).children.push({ type: 'file', path, name: parts.slice(1).join('/') });
    }
  }
  return root;
}

// Every row has the same columns: disclosure arrow (empty for files), icon,
// name. Depth only moves the row right, so icons and names line up.
// Teammates in a file (Cowork): small coloured dots after its name.
function PeerDots({ peers }) {
  if (!peers?.length) return null;
  return (
    <span className="file-peers" aria-label={`${peers.map((p) => p.name).join(', ')} here`}>
      {peers.map((p) => (
        <span key={p.id} className="file-peer" style={{ '--peer-hue': p.hue }} data-tooltip={`${p.name} is in this file`} />
      ))}
    </span>
  );
}

// Download (every project), Rename / Remove (shared projects) for one file.
// The menu floats above the page (the file list scrolls, and would cut it off).
function FileActionsMenu({ path, anchor, actions, onClose }) {
  const ref = useRef(null);
  const rect = anchor.getBoundingClientRect();
  const width = 240;
  // Opens from the button towards the editor; kept on screen.
  const left = Math.max(8, Math.min(rect.left - 8, window.innerWidth - width - 8));
  // Below the button if it fits there (measured once drawn), else above it.
  const [height, setHeight] = useState(null);
  useLayoutEffect(() => setHeight(ref.current?.offsetHeight ?? 0), []);
  // (Always a top: .menu's own top would otherwise put it off the screen.)
  const below = height === null || rect.bottom + 6 + height + 8 <= window.innerHeight || rect.top - 6 - height < 8;
  const top = below ? Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - (height || 0) - 8)) : rect.top - 6 - height;
  const style = { left, width, top, bottom: 'auto', ...(height === null ? { visibility: 'hidden' } : {}) };
  const close = (returnFocus = true) => {
    onClose();
    if (returnFocus) anchor.focus();
  };
  useEffect(() => {
    const items = () => [...ref.current.querySelectorAll('[role="menuitem"]:not([disabled])')];
    items()[0]?.focus();
    const onDown = (e) => {
      if (!ref.current?.contains(e.target) && !anchor.contains(e.target)) onClose();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const list = items();
        const i = list.indexOf(document.activeElement);
        list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
      } else if (e.key === 'Tab') onClose();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return createPortal(
    <div ref={ref} className="menu file-actions-menu" role="menu" aria-label={`Actions for ${path}`} style={style} tabIndex={-1}>
      <MenuItem close={() => close(false)} icon={Download} label="Download" description="Save a copy" onSelect={() => actions.onDownload(path)} />
      {actions.onZip && (
        <MenuItem close={() => close(false)} icon={FileArchive} label="Download as .zip…" description="With other files" onSelect={() => actions.onZip(path)} />
      )}
      {actions.onRename && (
        <>
          <MenuItem close={() => close(false)} icon={Pencil} label="Rename…" description="F2" onSelect={() => actions.onRename(path)} />
          <MenuItem
            close={() => close(false)}
            icon={Trash2}
            label="Remove…"
            description={actions.canRemove ? 'Delete' : 'Only owners can remove files'}
            disabled={!actions.canRemove}
            onSelect={() => actions.onRemove(path)}
          />
        </>
      )}
    </div>,
    document.body
  );
}

function FileRow({ node, depth, active, onOpen, peers, actions, picked = false, onPick }) {
  const Icon = iconFor(node.path);
  const [menuAnchor, setMenuAnchor] = useState(null);
  const more = useRef(null);
  return (
    <li role="none" className={actions ? 'file-item has-actions' : undefined}>
      <button
        type="button"
        role="treeitem"
        aria-selected={active}
        aria-level={depth + 1}
        className={`file-row ${active ? 'is-active' : ''} ${picked ? 'is-picked' : ''}`}
        style={{ '--depth': depth }}
        data-path={node.path}
        data-picked={picked || undefined}
        // ⌘/Ctrl-click picks a file (or unpicks it), Shift-click the files
        // between: for a .zip of several. A plain click opens it.
        onMouseDown={(e) => onPick && e.shiftKey && e.preventDefault()}
        onClick={(e) => (onPick && (e.metaKey || e.ctrlKey || e.shiftKey) ? onPick(node.path, e) : onOpen(node.path))}
        // Right-click, or a two-finger click on a trackpad: the same menu as ⋯.
        onContextMenu={
          actions
            ? (e) => {
                e.preventDefault();
                if (more.current) setMenuAnchor(more.current);
              }
            : undefined
        }
        // Dragged onto the assistant: added to the message.
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-tandem-path', node.path);
          e.dataTransfer.setData('text/plain', node.path);
          e.dataTransfer.effectAllowed = 'copy';
        }}
      >
        <span className="file-twisty" aria-hidden="true" />
        <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="file-icon" />
        <span className="file-name">{node.name}</span>
        <PeerDots peers={peers} />
      </button>
      {actions && (
        <button
          ref={more}
          type="button"
          className={`icon-btn icon-btn-sm file-more ${menuAnchor ? 'is-open' : ''}`}
          aria-label={`More actions for ${node.name}`}
          aria-haspopup="menu"
          aria-expanded={!!menuAnchor}
          data-tooltip={actions.onRename ? 'Download, rename or remove' : 'Download'}
          onClick={(e) => setMenuAnchor(menuAnchor ? null : e.currentTarget)}
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </button>
      )}
      {menuAnchor && <FileActionsMenu path={node.path} anchor={menuAnchor} actions={actions} onClose={() => setMenuAnchor(null)} />}
    </li>
  );
}

// Up/Down move between visible rows, Left/Right close/open folders,
// Home/End jump to the ends. Tab still reaches every row.
function handleTreeKeys(e, setCollapsed) {
  const rows = [...e.currentTarget.querySelectorAll('[role="treeitem"]')];
  const index = rows.indexOf(document.activeElement);
  if (index === -1) return;
  const row = rows[index];
  const focus = (i) => rows[Math.max(0, Math.min(rows.length - 1, i))]?.focus();
  const folder = row.dataset.folder;
  switch (e.key) {
    case 'ArrowDown':
      focus(index + 1);
      break;
    case 'ArrowUp':
      focus(index - 1);
      break;
    case 'Home':
      focus(0);
      break;
    case 'End':
      focus(rows.length - 1);
      break;
    case 'ArrowRight':
      if (folder && row.getAttribute('aria-expanded') === 'false') setCollapsed((c) => ({ ...c, [folder]: false }));
      else if (folder) focus(index + 1);
      else return;
      break;
    case 'ArrowLeft':
      if (folder && row.getAttribute('aria-expanded') === 'true') setCollapsed((c) => ({ ...c, [folder]: true }));
      else if (!folder && row.getAttribute('aria-level') === '2') {
        // Jump to the parent folder.
        const parent = rows.slice(0, index).findLast((r) => r.dataset.folder);
        parent?.focus();
      } else return;
      break;
    default:
      return;
  }
  e.preventDefault();
}

// Files dragged in from outside (Finder, Explorer, the iPad Files app).
const carriesFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');

export default function FileSidebar({ paths, activePath, onOpen, projectName, runCount, onNewFile, onAddFiles, presence = {}, projectNav, footerMeta, fileActions, addFilesLabel, onZip, onSearch }) {
  const [collapsed, setCollapsed] = useState({});
  const [dropping, setDropping] = useState(false);
  const picker = useRef(null);
  // Files picked for a .zip (⌘/Ctrl-click, Shift-click), in the list's order.
  const [pickedRaw, setPicked] = useState([]);
  const picked = pickedRaw.filter((p) => paths.includes(p));
  const anchor = useRef(null);
  const dropProps = onAddFiles
    ? {
        onDragOver: (e) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setDropping(true);
        },
        onDragLeave: (e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setDropping(false);
        },
        onDrop: (e) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          setDropping(false);
          onAddFiles(e.dataTransfer.files);
        },
      }
    : {};
  const tree = buildTree(paths);
  const folders = tree.filter((n) => n.type === 'folder');
  const anyOpen = folders.some((f) => !collapsed[f.name]);
  const shown = tree.flatMap((n) => (n.type === 'file' ? [n.path] : collapsed[n.name] ? [] : n.children.map((c) => c.path)));
  const pick = onZip
    ? (path, e) => {
        const from = anchor.current ? shown.indexOf(anchor.current) : -1;
        const to = shown.indexOf(path);
        if (e.shiftKey && from >= 0 && to >= 0) {
          const range = shown.slice(Math.min(from, to), Math.max(from, to) + 1);
          setPicked((p) => [...new Set([...p, ...range])]);
          return;
        }
        setPicked((p) => (p.includes(path) ? p.filter((x) => x !== path) : [...p, path]));
        anchor.current = path;
      }
    : null;
  const rowActions = fileActions && { ...fileActions, onZip: onZip ? (path) => onZip(picked.includes(path) ? picked : [path]) : null };

  return (
    <nav className={`sidebar-inner ${dropping ? 'is-drop-target' : ''}`} aria-label="Project files" {...dropProps}>
      {projectNav && (
        // Phones have no rail: the way to Shared projects is here.
        <button type="button" className="sidebar-projects" onClick={projectNav.onClick}>
          {projectNav.back ? <ChevronLeft size={16} aria-hidden="true" /> : <Users size={16} aria-hidden="true" />}
          <span>{projectNav.label}</span>
          {!projectNav.back && <ChevronRight size={14} aria-hidden="true" className="push-right" />}
        </button>
      )}
      <div className="panel-header">
        <span className="panel-title">Files</span>
        {folders.length > 0 && (
          <IconButton
            icon={ChevronsDownUp}
            label={anyOpen ? 'Collapse folders' : 'Expand folders'}
            className="icon-btn-sm panel-header-action push-right"
            onClick={() => setCollapsed(Object.fromEntries(folders.map((f) => [f.name, anyOpen])))}
          />
        )}
        {onSearch && (
          <IconButton icon={Search} label="Search in files" className={`icon-btn-sm ${folders.length > 0 ? '' : 'push-right'}`} onClick={onSearch} />
        )}
        {onZip && (
          <IconButton
            icon={FileArchive}
            label="Download as .zip…"
            className={`icon-btn-sm ${folders.length > 0 || onSearch ? '' : 'push-right'}`}
            onClick={() => onZip(picked)}
          />
        )}
        {onAddFiles && (
          <>
            <IconButton
              icon={Upload}
              label={addFilesLabel || 'Add files…'}
              className={`icon-btn-sm ${folders.length > 0 || onZip ? '' : 'push-right'}`}
              onClick={() => picker.current?.click()}
            />
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                onAddFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </>
        )}
        {onNewFile && (
          <IconButton
            icon={Plus}
            label="New file"
            className={`icon-btn-sm ${folders.length > 0 || onAddFiles || onZip ? '' : 'push-right'}`}
            onClick={onNewFile}
          />
        )}
      </div>
      {dropping && <div className="drop-hint" aria-hidden="true">Drop to add to {projectName}</div>}
      {onZip && picked.length > 0 && (
        <div className="file-picked-bar" role="status">
          <span>{picked.length} selected</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onZip(picked)}
            aria-label="Download the selected files as .zip"
            data-tooltip="Download as .zip"
          >
            <FileArchive size={13} aria-hidden="true" /> Zip
          </button>
          <IconButton icon={X} label="Clear the selection" className="icon-btn-sm" onClick={() => setPicked([])} />
        </div>
      )}
      <ul
        className="file-tree"
        role="tree"
        aria-label="Files"
        onKeyDown={(e) => {
          // F2 renames and Delete removes the focused file (where allowed); Escape lets go of picked files.
          const path = document.activeElement?.dataset?.path;
          if (e.key === 'Escape' && picked.length) {
            e.preventDefault();
            return setPicked([]);
          }
          if (fileActions?.onRename && path && e.key === 'F2') {
            e.preventDefault();
            return fileActions.onRename(path);
          }
          if (fileActions?.canRemove && path && (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)))) {
            e.preventDefault();
            return fileActions.onRemove(path);
          }
          return handleTreeKeys(e, setCollapsed);
        }}
      >
        {tree.map((node) =>
          node.type === 'file' ? (
            <FileRow key={node.path} node={node} depth={0} active={node.path === activePath} onOpen={onOpen} peers={presence[node.path]} actions={rowActions} picked={picked.includes(node.path)} onPick={pick} />
          ) : (
            <li key={node.name} role="none">
              <button
                type="button"
                role="treeitem"
                aria-level={1}
                aria-expanded={!collapsed[node.name]}
                data-folder={node.name}
                className="file-row folder-row"
                style={{ '--depth': 0 }}
                onClick={() => setCollapsed((c) => ({ ...c, [node.name]: !c[node.name] }))}
              >
                <span className="file-twisty" aria-hidden="true">
                  <ChevronRight size={14} className={`folder-chevron ${collapsed[node.name] ? '' : 'is-open'}`} />
                </span>
                {collapsed[node.name] ? (
                  <Folder size={16} strokeWidth={1.75} aria-hidden="true" className="file-icon" />
                ) : (
                  <FolderOpen size={16} strokeWidth={1.75} aria-hidden="true" className="file-icon" />
                )}
                <span className="file-name">{node.name}</span>
              </button>
              {!collapsed[node.name] && (
                <ul role="group" className="file-group">
                  {node.children.map((child) => (
                    <FileRow key={child.path} node={child} depth={1} active={child.path === activePath} onOpen={onOpen} peers={presence[child.path]} actions={rowActions} picked={picked.includes(child.path)} onPick={pick} />
                  ))}
                </ul>
              )}
            </li>
          )
        )}
      </ul>
      <div className="sidebar-footer">
        <Layers size={16} aria-hidden="true" className="sidebar-footer-icon" />
        <div className="sidebar-footer-text">
          <span className="sidebar-footer-name">{projectName}</span>
          <span className="sidebar-footer-meta">
            {paths.length} files · {runCount === 0 ? 'no runs yet' : `${runCount} run${runCount === 1 ? '' : 's'}`}
            {footerMeta ? ` · ${footerMeta}` : ''}
          </span>
        </div>
      </div>
    </nav>
  );
}
