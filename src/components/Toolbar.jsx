import { useEffect, useRef, useState } from 'react';
import {
  ImagePlus,
  PanelLeft,
  PanelBottom,
  PanelRight,
  MoreHorizontal,
  Check,
  Loader2,
  AlertTriangle,
  Minus,
  Plus,
  RotateCcw,
  Rows2,
  Columns2,
  Sparkles,
  FolderOpen,
  Upload,
  Code2,
  Database,
  Users,
  Server,
  Unplug,
  RefreshCw,
  Download,
  Eye,
} from 'lucide-react';
import IconButton from './IconButton.jsx';
import TandemMark from './TandemMark.jsx';
import { GLASS_PRESETS } from '../lib/glass.js';
import Menu, { MenuItem } from './Menu.jsx';
import RunControl from './RunControl.jsx';
import WindowControls from './WindowControls.jsx';
import { MATERIAL_LABELS } from '../state/useDesktop.js';
import { shownVersion, updateStatusText } from '../state/useUpdates.js';
import { IS_IPAD } from '../runtime/config.js';

// The SSH server this project is on, and the round trip to it (the page →
// the app → SSH → Tandem there and back): slow when it's half a second or more.
const SLOW_MS = 500;
function RemoteChip({ remote, client }) {
  const [ms, setMs] = useState(client?.latency ?? null);
  useEffect(() => client?.onLatency?.(setMs), [client]);
  const slow = ms !== null && ms >= SLOW_MS;
  const trip = ms === null ? '' : ` Round trip: ${ms} ms${slow ? ' (slow: the network or a VPN on the way)' : ''}.`;
  return (
    <span className={`remote-chip ${slow ? 'is-slow' : ''}`} tabIndex={0} data-tooltip={`On ${remote.label}, in ${remote.folder}. Code runs on that server.${trip}`}>
      <Server size={12} aria-hidden="true" />
      <span className="remote-chip-text">{remote.label}</span>
      {ms !== null && <span className="remote-chip-ms">{ms} ms</span>}
    </span>
  );
}

function SaveStatus({ state, onDisk }) {
  if (state === 'failed') {
    return (
      <span
        className="save-status save-failed"
        data-tooltip={
          onDisk
            ? 'A file couldn’t be written to disk. See the message for the reason.'
            : 'This browser blocked local storage. Changes will be lost on reload.'
        }
      >
        <AlertTriangle size={14} aria-hidden="true" /> Not saved
      </span>
    );
  }
  return (
    <span
      className="save-status"
      data-tooltip={onDisk ? 'Files are saved to your project folder.' : 'Files and settings are saved in this browser only.'}
      tabIndex={0}
    >
      {state === 'saving' ? (
        <Loader2 size={14} className="spin" aria-hidden="true" />
      ) : (
        <Check size={14} aria-hidden="true" />
      )}
      {state === 'saving' ? 'Saving…' : onDisk ? 'Saved to disk' : 'Saved locally'}
    </span>
  );
}

// The installed version and, in the staging build, its updates.
function AppVersion({ desktop, updates, close, onRestartToUpdate }) {
  const s = updates?.state;
  const name = s?.name || desktop.info?.name || 'Tandem';
  const version = s?.version || desktop.info?.version;
  if (!version) return null;
  const busy = s && ['checking', 'downloading'].includes(s.status);
  return (
    <>
      <div className="menu-sep" role="separator" />
      <div className="menu-label">
        {name} <span className="mono">{shownVersion(version)}</span>
      </div>
      {s?.staging && (
        <>
          {s.status === 'ready' ? (
            <MenuItem close={close} icon={Download} label="Restart to update" onSelect={onRestartToUpdate} />
          ) : (
            // Stays open so the status below shows the result.
            <MenuItem icon={RefreshCw} label="Check for updates" disabled={!s.enabled || busy} onSelect={updates.check} />
          )}
          {desktop.info?.platform === 'win32' && updates.preview && (
            <MenuItem close={close} icon={Eye} label="Preview the update window" onSelect={updates.preview} />
          )}
          <div className={`menu-update-status ${s.status === 'error' ? 'is-error' : ''}`} role="status" aria-live="polite">
            {updateStatusText(s)}
          </div>
        </>
      )}
    </>
  );
}

const swatch = (className, style) =>
  function Swatch() {
    return <span className={`wallpaper-swatch ${className}`} style={style} aria-hidden="true" />;
  };
const DuskSwatch = swatch('wallpaper-swatch-dusk');
const PlainSwatch = swatch('wallpaper-swatch-plain');

function GlassSlider({ label, from, to, value, onChange }) {
  return (
    <label className="glass-slider">
      <span className="glass-slider-label">{label}</span>
      <span className="glass-slider-end" aria-hidden="true">
        {from}
      </span>
      <input
        type="range"
        min="0"
        max="100"
        step="1"
        data-menu-item=""
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={`${label} ${value} of 100`}
      />
      <span className="glass-slider-end" aria-hidden="true">
        {to}
      </span>
    </label>
  );
}

export default function Toolbar({
  projectName,
  modeBadge,
  savesToDisk,
  saveState,
  run,
  panels,
  fontSize,
  onFontSize,
  diffInline,
  onDiffInline,
  onReset,
  onAISettings,
  desktop,
  onOpenFolder,
  onAddFiles,
  workspace,
  onWorkspace,
  glass,
  onGlass,
  frost,
  onFrost,
  wallpaper,
  onWallpaper,
  onWallpaperFile,
  titleSlot,
  beforeRun,
  hideWork = false,
  onSharedProjects,
  updates,
  onRestartToUpdate,
  remote,
  remoteClient,
  onConnectSsh,
  onDisconnectSsh,
}) {
  const fileInput = useRef(null);
  const addInput = useRef(null);
  const custom = wallpaper.custom;
  return (
    <header className="toolbar">
      <div className="toolbar-left">
        <span className="app-mark" aria-hidden="true">
          <TandemMark size={18} />
        </span>
        <span className="app-name">Tandem</span>
        {titleSlot ?? (
          <>
            <span className="toolbar-sep" aria-hidden="true">
              /
            </span>
            <span className="project-name">{projectName}</span>
            {remote && <RemoteChip remote={remote} client={remoteClient} />}
            {modeBadge}
            <SaveStatus state={saveState} onDisk={savesToDisk} />
          </>
        )}
      </div>

      <div className="toolbar-right">
        {onWorkspace && !hideWork && (
          <div className="segmented workspace-switch" role="radiogroup" aria-label="Workspace">
            {[
              ['python', 'Python', Code2],
              ['sql', 'SQL', Database],
            ].map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={workspace === id}
                className={workspace === id ? 'is-active' : ''}
                onClick={() => onWorkspace(id)}
                data-tooltip={id === 'sql' ? 'SQL workspace: query SQLite databases' : 'Python workspace: scripts and notebooks'}
              >
                <Icon size={14} aria-hidden="true" />
                <span className="workspace-label">{label}</span>
              </button>
            ))}
          </div>
        )}
        {!hideWork && beforeRun}
        {!hideWork && <RunControl {...run} />}
        <div className="toolbar-tools">
          {!hideWork && (
          <div className="toolbar-group" role="group" aria-label="Panels">
            <IconButton
              icon={PanelLeft}
              size={18}
              className="toolbar-files-toggle"
              label={panels.files.open ? 'Hide files' : 'Show files'}
              pressed={panels.files.open}
              onClick={panels.files.toggle}
            />
            <IconButton
              icon={PanelBottom}
              size={18}
              label={panels.results.open ? 'Hide results' : 'Show results'}
              pressed={panels.results.open}
              onClick={panels.results.toggle}
            />
            <IconButton
              icon={PanelRight}
              size={18}
              label={panels.assistant.open ? 'Hide assistant' : 'Show assistant'}
              pressed={panels.assistant.open}
              onClick={panels.assistant.toggle}
              ref={panels.assistant.toggleRef}
            />
          </div>
          )}
          <Menu
            label="More options"
            renderTrigger={(props) => (
              <IconButton icon={MoreHorizontal} size={18} label="More options" tooltipSide="left" {...props} />
            )}
          >
            {(close) => (
              <>
                {onSharedProjects && (
                  <MenuItem
                    close={close}
                    icon={Users}
                    label="Shared projects"
                    description="Projects you work on with your team"
                    onSelect={onSharedProjects}
                  />
                )}
                {onOpenFolder && (
                  <MenuItem
                    close={close}
                    icon={FolderOpen}
                    label={IS_IPAD ? 'Projects…' : 'Open folder…'}
                    description="Switch to another project"
                    onSelect={onOpenFolder}
                  />
                )}
                {onConnectSsh && !remote && (
                  <MenuItem close={close} icon={Server} label="Connect to SSH server…" description="Open a folder on a server; code runs there" onSelect={onConnectSsh} />
                )}
                {onDisconnectSsh && (
                  <MenuItem close={close} icon={Unplug} label={`Disconnect from ${remote.label}`} description="Back to this device" onSelect={onDisconnectSsh} />
                )}
                {onAddFiles && (
                  <MenuItem
                    close={close}
                    icon={Upload}
                    label="Add files…"
                    description={IS_IPAD ? 'From Files, iCloud Drive or Downloads' : 'Copy files into this project'}
                    onSelect={() => addInput.current?.click()}
                  />
                )}
                {onAISettings && (
                  <>
                    <MenuItem
                      close={close}
                      icon={Sparkles}
                      label="AI settings…"
                      description="Provider, model and API key"
                      onSelect={onAISettings}
                    />
                    <div className="menu-sep" role="separator" />
                  </>
                )}
                <div className="menu-row" role="group" aria-label="Editor text size">
                  <span className="menu-row-label">Editor text size</span>
                  <div className="stepper">
                    <button
                      type="button"
                      role="menuitem"
                      className="icon-btn icon-btn-sm"
                      aria-label="Decrease text size"
                      onClick={() => onFontSize(-1)}
                    >
                      <Minus size={14} aria-hidden="true" />
                    </button>
                    <span className="stepper-value" aria-live="polite">
                      {fontSize}px
                    </span>
                    <button
                      type="button"
                      role="menuitem"
                      className="icon-btn icon-btn-sm"
                      aria-label="Increase text size"
                      onClick={() => onFontSize(1)}
                    >
                      <Plus size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="menu-label">Change review layout</div>
                <MenuItem
                  close={close}
                  role="menuitemradio"
                  checked={diffInline}
                  icon={Rows2}
                  label="Inline"
                  onSelect={() => onDiffInline(true)}
                />
                <MenuItem
                  close={close}
                  role="menuitemradio"
                  checked={!diffInline}
                  icon={Columns2}
                  label="Side by side"
                  onSelect={() => onDiffInline(false)}
                />
                <div className="menu-sep" role="separator" />
                <div className="menu-glass" role="group" aria-labelledby="glass-label">
                  <div className="menu-row">
                    <span className="menu-row-label" id="glass-label">
                      Glass
                    </span>
                    <div className="segmented" role="group" aria-label="Glass preset">
                      {GLASS_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={glass === p.level}
                          className={glass === p.level ? 'is-active' : ''}
                          onClick={() => onGlass(p.level)}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <GlassSlider label="Opacity" from="Clear" to="Solid" value={glass} onChange={onGlass} />
                  {!desktop?.active && <GlassSlider label="Frost" from="Light" to="Heavy" value={frost} onChange={onFrost} />}
                  <p className="menu-footnote">
                    {desktop?.active
                      ? 'The glass sits over your own desktop and adapts to your wallpaper’s brightness. Your wallpaper is never changed.'
                      : IS_IPAD
                        ? 'iPadOS doesn’t let apps see the Home Screen behind them, so choose the photo you use as your wallpaper: Tandem lines it up with your screen, and Clear glass then looks through to it.'
                        : 'Glass adapts to your wallpaper’s brightness. The wallpaper itself is never changed.'}
                  </p>
                </div>
                {desktop?.active ? (
                  <>
                    <div className="menu-label">Window glass</div>
                    {(desktop.info?.materials || []).map((m) => (
                      <MenuItem
                        key={m}
                        close={close}
                        role="menuitemradio"
                        checked={desktop.info?.material === m}
                        label={MATERIAL_LABELS[m]?.label ?? m}
                        description={MATERIAL_LABELS[m]?.description}
                        onSelect={() => desktop.setMaterial(m)}
                      />
                    ))}
                    <AppVersion desktop={desktop} updates={updates} close={close} onRestartToUpdate={onRestartToUpdate} />
                  </>
                ) : (
                <>
                <div className="menu-label">Wallpaper</div>
                <MenuItem
                  close={close}
                  role="menuitemradio"
                  checked={wallpaper.kind === 'dusk' || (wallpaper.kind === 'custom' && !custom)}
                  icon={DuskSwatch}
                  label="Dusk"
                  onSelect={() => onWallpaper('dusk')}
                />
                <MenuItem
                  close={close}
                  role="menuitemradio"
                  checked={wallpaper.kind === 'plain'}
                  icon={PlainSwatch}
                  label="Plain"
                  onSelect={() => onWallpaper('plain')}
                />
                {custom && (
                  <MenuItem
                    close={close}
                    role="menuitemradio"
                    checked={wallpaper.kind === 'custom'}
                    icon={swatch('', {
                      backgroundImage: `url("${custom.image}")`,
                    })}
                    label={IS_IPAD ? 'Your wallpaper' : 'Your image'}
                    description={IS_IPAD ? 'Lined up with your screen' : custom.name}
                    onSelect={() => onWallpaper('custom')}
                  />
                )}
                <MenuItem
                  close={close}
                  icon={ImagePlus}
                  label={
                    IS_IPAD
                      ? custom
                        ? 'Choose another wallpaper photo…'
                        : 'Use your wallpaper photo…'
                      : custom
                        ? 'Choose another image…'
                        : 'Use your own image…'
                  }
                  description={IS_IPAD ? 'The photo you set as your iPad wallpaper' : 'Saved in this browser only'}
                  onSelect={() => fileInput.current?.click()}
                />
                </>
                )}
                {onReset && (
                  <>
                    <div className="menu-sep" role="separator" />
                    <MenuItem
                      close={close}
                      icon={RotateCcw}
                      label="Reset demo…"
                      description="Restore the sample project"
                      onSelect={onReset}
                    />
                  </>
                )}
              </>
            )}
          </Menu>
        </div>
        {desktop?.active && desktop.info?.material === 'clear' && <WindowControls maximized={desktop.maximized} />}
        {onAddFiles && (
          <input
            ref={addInput}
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
        )}
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          hidden
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            onWallpaperFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
    </header>
  );
}
