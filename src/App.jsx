import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Toolbar from './components/Toolbar.jsx';
import FileSidebar from './components/FileSidebar.jsx';
import NavRail from './components/NavRail.jsx';
import EditorPane from './components/EditorPane.jsx';
import AssistantPanel from './components/AssistantPanel.jsx';
import ResultsPanel from './components/ResultsPanel.jsx';
import ResultsDialog from './components/ResultsDialog.jsx';
import Resizer from './components/Resizer.jsx';
import Dialog from './components/Dialog.jsx';
import TooltipLayer from './components/Tooltip.jsx';
import Toasts, { useToasts } from './components/Toasts.jsx';
import { usePrefs } from './state/usePrefs.js';
import { useWallpaper } from './state/useWallpaper.js';
import { useDesktop } from './state/useDesktop.js';
import { useUpdates } from './state/useUpdates.js';
import UpdateBanner, { UpdatingOverlay } from './components/UpdateBanner.jsx';
import { DESKTOP } from './runtime/desktop.js';
import { applyGlass } from './lib/glass.js';
import { useWorkspace } from './state/useWorkspace.js';
import { requestedFile, useDiskWorkspace } from './state/useDiskWorkspace.js';
import { useRuntimeStatus } from './state/useRuntimeStatus.js';
import { IPAD_SHELL, IS_IPAD, IS_LOCAL, REMOTE, RUNTIME_CONFIG } from './runtime/config.js';
import { SSH } from './runtime/sshBridge.js';
import { setupIpadShell } from './runtime/ipadShell.js';
import { createLocalBackend } from './runtime/localBackend.js';
import { createIpadBackend } from './runtime/ipadBackend.js';
import { RuntimeStatus, DemoBadge } from './components/RuntimeStatus.jsx';
import NewFileDialog from './components/NewFileDialog.jsx';
import QuickOpen from './components/QuickOpen.jsx';
import { MAX_ATTACHMENTS, readAttachment } from './lib/attachments.js';
import EnvironmentDialog from './components/EnvironmentDialog.jsx';
import DatabasePanel from './components/DatabasePanel.jsx';
import OracleDialog from './components/OracleDialog.jsx';
import SqlResults from './components/SqlResults.jsx';
import { useSqlWorkspace } from './state/useSqlWorkspace.js';
import { registerPythonLanguage } from './lib/pythonLanguage.js';
import { isSqlFile } from './lib/fileTypes.js';
import { isNotebook } from './lib/notebook.js';
import { closeNotebookSession, notebookSession } from './state/notebookSession.js';
import { currentText as notebookChangeNow } from './lib/notebookChange.js';
import AISettingsDialog from './components/AISettingsDialog.jsx';
import AIChoiceDialog from './cowork/AIChoiceDialog.jsx';
import ProjectsDialog from './components/ProjectsDialog.jsx';
import { createRealAssistant } from './services/realAI.js';
import { useAssistantActions } from './state/useAssistantActions.js';
import { useAssistant } from './state/useAssistant.js';
import { useExecution } from './state/useExecution.js';
import { useViewportWidth } from './state/useViewport.js';
import { runTargetFor } from './services/executionService.js';
import { TRACE, EXECUTABLE_LINES } from './services/traceService.js';
import { DEMO_PROMPTS } from './services/aiService.js';
import { DEBUG_FILE, PROJECT_NAME } from './data/sampleProject.js';
import { diffStats } from './lib/diff.js';
import { buildRunAnalysis, proposalForRun } from './services/analysisService.js';
import { shortHash } from './lib/text.js';
import { RunModeContext, COWORK_LIVE_RUN_MODE, COWORK_RUN_MODE, DEMO_RUN_MODE } from './lib/runMode.js';
import { useCowork } from './cowork/useCowork.js';
import { useCoworkLive } from './cowork/live/useCoworkLive.js';
import { COWORK_LIVE } from './cowork/live/api.js';
import { createCoworkBackend } from './cowork/coworkBackend.js';
import { createSharedBackend } from './cowork/live/sharedBackend.js';
import { Loader2 } from 'lucide-react';
import { useSharedPython } from './cowork/useSharedPython.js';
import { useSharedAI } from './cowork/live/useSharedAI.js';
import PreparePythonDialog from './cowork/PreparePythonDialog.jsx';
import { CursorReportContext, LiveTextContext } from './cowork/cursorReport.js';
import { AvatarStack, BackupsButton, CoworkTitle, DeviceChip, LiveStatus, PreviewMenu, SettingsButton, ShareButton, SyncStatus } from './cowork/CoworkBits.jsx';
import VersionsDialog from './cowork/VersionsDialog.jsx';
import { useVersions } from './cowork/live/useVersions.js';
import ProjectSettingsDialog from './cowork/ProjectSettingsDialog.jsx';
import { RemoveFileDialog, RenameFileDialog } from './cowork/FileDialogs.jsx';
import SharedProjectsPage from './cowork/SharedProjectsPage.jsx';
import SignInPage from './cowork/SignInPage.jsx';
import ShareDialog from './cowork/ShareDialog.jsx';
import NewSharedProjectDialog from './cowork/NewSharedProjectDialog.jsx';
import { installPinchZoom } from './lib/pinchZoom.js';
import { fileBlob, fileName, saveBlob } from './lib/download.js';
import { filesIn, makeZip, zipName } from './lib/zip.js';
import ZipDialog from './components/ZipDialog.jsx';
import SearchPanel from './components/SearchPanel.jsx';

const DATA_FILE = 'data/housing.csv';

// Real mode talks to the local runtime; Demo mode never does. Decided once.
setupIpadShell();
const backend = IS_IPAD ? createIpadBackend(RUNTIME_CONFIG) : IS_LOCAL ? createLocalBackend(RUNTIME_CONFIG) : null;

// Cowork: the sample preview (UI review) or live mode (Supabase), chosen
// when the app is built (VITE_COWORK_MODE). Fixed for the page's life, so
// the hook order is stable.
const useCoworkMode = COWORK_LIVE ? useCoworkLive : useCowork;
// Live mode runs shared projects with this device's own Python (the desktop
// runtime or Pyodide on iPad); a page without either can't.
const NO_DEVICE_PYTHON = 'Shared projects run with the Tandem app’s Python on Windows or iPad. This page has none.';

// Rows and columns of the sample CSV, read from the file as it is now.
// The block of code that draws figure `index` in a script: each figure ends
// at a plt.show(), and its code is the unbroken block above it.
function figureLines(text, index) {
  const lines = text.split('\n');
  const shows = lines.map((l, i) => (/\bplt\.show\(\)/.test(l) ? i : -1)).filter((i) => i >= 0);
  const end = shows[index];
  if (end == null) return null;
  let start = end;
  while (start > 0 && lines[start - 1].trim() !== '' && start - 1 !== shows[index - 1]) start--;
  return { start: start + 1, end: end + 1 };
}

function datasetStats(text) {
  if (!text) return null;
  const lines = text.trim().split('\n').filter(Boolean);
  return { path: DATA_FILE, rows: Math.max(0, lines.length - 1), cols: lines[0] ? lines[0].split(',').length : 0 };
}

const MIN_EDITOR_WIDTH = 480;

// Cowork live: the bar on a file a teammate changed while it had an edit here.
function conflictBar(cowork, path) {
  const c = path && cowork.conflicts?.[path];
  if (!c) return null;
  const choose = (choice) => () => cowork.resolveConflict(path, choice);
  if (c.kind === 'pending') {
    return { path, tone: 'warning', title: 'Someone else saved this file first.', text: 'Getting their version…' };
  }
  if (c.kind === 'removed') {
    return {
      path,
      tone: 'warning',
      title: 'A teammate removed this file.',
      text: 'Your edits are only on this device.',
      actions: [
        { label: 'Use theirs', onClick: choose('theirs') },
        { label: 'Keep mine', onClick: choose('mine'), primary: true },
      ],
    };
  }
  return {
    path,
    tone: 'warning',
    title: `${c.by || 'A teammate'} saved a newer version.`,
    text: 'Your edits here aren’t saved yet. Use theirs replaces your edits; Keep mine saves your text over theirs.',
    actions: [
      { label: 'Use theirs', onClick: choose('theirs') },
      { label: 'Keep mine', onClick: choose('mine'), primary: true },
    ],
  };
}

const lineLabel = (start, end) => (start === end ? `Line ${start}` : `Lines ${start}–${end}`);

// Names of variables whose value differs from the previous step.
function changedVariables(step, prev) {
  if (!prev) return [];
  const before = new Map([...(prev.globals || []), ...(prev.locals || [])].map((v) => [v.name, v.value]));
  return [...(step.globals || []), ...(step.locals || [])]
    .filter((v) => before.get(v.name) !== v.value)
    .map((v) => v.name);
}

export default function App() {
  const viewportWidth = useViewportWidth();
  const { toasts, notify, dismiss, clear: clearToasts } = useToasts();
  const [saveState, setSaveState] = useState('saved');
  const onSave = useCallback((state) => setSaveState(state), []);

  const { prefs, update, setSidebarWidth, setAssistantWidth, setResultsHeight, changeFontSize, reset: resetPrefs } =
    usePrefs();
  const wall = useWallpaper(notify, IS_IPAD ? backend : null);
  const desktop = useDesktop(notify);
  const updates = useUpdates({ notify });
  const [updateConfirm, setUpdateConfirm] = useState(null); // reasons to confirm before restarting
  // In the desktop app the glass sits over the person's own wallpaper; its brightness comes from the system.
  const backdropLuminance = desktop.active ? (desktop.luminance ?? 0.3) : wall.luminance;
  useEffect(() => applyGlass(prefs.glass, prefs.frost, backdropLuminance), [prefs.glass, prefs.frost, backdropLuminance]);
  // IS_LOCAL never changes while the page is open, so the hook order is stable.
  const deviceWs = IS_LOCAL ? useDiskWorkspace(onSave, backend, { notify }) : useWorkspace(onSave);
  const deviceExec = useExecution({ onSave, backend });
  const runtime = useRuntimeStatus(backend);
  const deviceProjectName = IS_LOCAL ? deviceWs.project?.name || runtime.status?.project?.name || 'Project' : PROJECT_NAME;

  // Cowork preview: shared projects (sample data). A shared project uses the
  // same layout with its own files, and runs on "this device" (sample results).
  const cowork = useCoworkMode({ notify });
  const inCowork = cowork.screen === 'project';
  const onSharedHome = ['home', 'signin', 'opening', 'restoring'].includes(cowork.screen);
  const coworkRef = useRef(cowork);
  coworkRef.current = cowork;
  // The first run in a shared project on this device asks first.
  const [trustAsk, setTrustAsk] = useState(null); // { project, resolve }
  const coworkBackend = useMemo(
    () =>
      COWORK_LIVE
        ? createSharedBackend({
            device: backend,
            getProject: () => coworkRef.current.project,
            getFiles: () => coworkRef.current.workspace?.files || {},
            confirmTrust: (project) => new Promise((resolve) => setTrustAsk({ project, resolve })),
          })
        : createCoworkBackend({
            getProjectId: () => coworkRef.current.project?.id,
            getFiles: () => coworkRef.current.workspace?.files || {},
          }),
    []
  );
  const answerTrust = (yes) => {
    trustAsk?.resolve(yes);
    setTrustAsk(null);
  };
  const coworkExec = useExecution({ onSave, backend: coworkBackend, real: true });
  // Getting this computer ready to run shared projects ("Preparing Python").
  const pythonPrep = useSharedPython({ backend, enabled: !!cowork.live && IS_LOCAL });
  // Tandem's Python environment for all projects on this computer (the one
  // shared projects use): set up once from the environment dialog, then every
  // project without an environment of its own runs with it.
  const everywherePrep = useSharedPython({ backend, enabled: IS_LOCAL && !REMOTE && !IPAD_SHELL });
  const preparePython = (title = 'Preparing Python') => pythonPrep.ensure({ title });
  // A shared project's run that couldn't start for lack of Python: offer to prepare it.
  const coworkNotice = coworkExec.notice;
  useEffect(() => {
    if (cowork.live && IS_LOCAL && /No Python interpreter/i.test(coworkNotice?.detail || '')) {
      notify('Shared projects need Python on this computer.', { label: 'Prepare Python', onClick: () => preparePython() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coworkNotice]);
  const ws = inCowork ? cowork.workspace : deviceWs;
  const exec = inCowork ? coworkExec : deviceExec;
  const projectName = inCowork ? cowork.project.name : deviceProjectName;
  const [shareOpen, setShareOpen] = useState(false);
  const [newSharedOpen, setNewSharedOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [renaming, setRenaming] = useState(null); // file path
  const [removing, setRemoving] = useState(null); // file path
  const [zipChoice, setZipChoice] = useState(null); // files picked for a .zip (the dialog is open)
  const notebookKey = (path) => (inCowork ? `cowork:${cowork.project.id}/${path}` : path);

  // Opening a shared project fades its workspace in.
  const [entering, setEntering] = useState(false);
  useEffect(() => {
    if (!cowork.project?.id) return undefined;
    setEntering(true);
    const timer = setTimeout(() => setEntering(false), 700);
    return () => clearTimeout(timer);
  }, [cowork.project?.id]);

  // Leaving a shared project ends its notebooks' kernels and its runs.
  const coworkProjectId = cowork.project?.id || null;
  const lastShared = useRef(null);
  useEffect(() => {
    const left = lastShared.current;
    lastShared.current = coworkProjectId ? { id: coworkProjectId, paths: Object.keys(cowork.workspace.files) } : null;
    if (left && left.id !== coworkProjectId) {
      left.paths.filter(isNotebook).forEach((path) => closeNotebookSession(`cowork:${left.id}/${path}`));
      if (coworkExec.session && !coworkExec.session.finished) coworkExec.stop();
      coworkExec.reset();
      if (COWORK_LIVE) backend?.shared?.close(left.id); // its runs and kernels on this device
      setShareOpen(false);
      setSettingsOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coworkProjectId]);

  // Shared projects' Python on this device (one choice for all of them).
  const [sharedPython, setSharedPython] = useState(null);
  const [sharedEnvTick, setSharedEnvTick] = useState(0);
  const liveShared = inCowork && cowork.live && !!backend?.forScope;
  useEffect(() => {
    if (!liveShared) return undefined;
    let live = true;
    backend
      .forScope('shared', coworkProjectId)
      .envs()
      .then(
        (r) => live && setSharedPython(r.current),
        () => live && setSharedPython(null)
      );
    return () => {
      live = false;
    };
  }, [liveShared, coworkProjectId, sharedEnvTick, runtime.connection]);

  const runBlocked = inCowork
    ? cowork.live
      ? !backend
        ? NO_DEVICE_PYTHON
        : runtime.connection !== 'connected'
          ? 'The Tandem runtime is disconnected'
          : null
      : null
    : !IS_LOCAL
    ? null
    : runtime.connection !== 'connected'
      ? 'The Tandem runtime is disconnected'
      : runtime.status && !runtime.status.python?.ok
        ? 'No Python interpreter found for this project'
        : null;
  const [newFileOpen, setNewFileOpen] = useState(null); // null, or the kind of file to start with
  const [quickOpen, setQuickOpen] = useState(false); // ⌘P
  const [oracleDialog, setOracleDialog] = useState(null); // { editing } while the Oracle connection dialog is open
  const [envDialog, setEnvDialog] = useState(null); // { tab, focusModule }
  // Add files…: copy files from elsewhere (any kind) into the project.
  const addFiles = ws.addFiles;
  const handleAddFiles = useCallback(
    async (list) => {
      const chosen = Array.from(list || []);
      if (!chosen.length || !addFiles) return;
      const { added, failed } = await addFiles(chosen);
      if (added.length) notify(added.length === 1 ? `Added ${added[0]} to the project.` : `Added ${added.length} files: ${added.join(', ')}.`);
      if (failed.length) notify(`Couldn't add ${failed.join('; ')}.`);
    },
    [addFiles, notify]
  );
  const [aiSettingsOpen, setAISettingsOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);

  // Refs give async callbacks (AI requests, toasts) the latest state.
  const filesRef = useRef(ws.files);
  filesRef.current = ws.files;
  const activeRef = useRef(ws.activePath);
  activeRef.current = ws.activePath;
  // In Real mode the assistant asks the AI model chosen in AI settings.
  const [aiActive, setAIActive] = useState(null);
  const aiActiveRef = useRef(aiActive);
  aiActiveRef.current = aiActive;
  const runsRef = useRef(exec.runs);
  runsRef.current = exec.runs;
  const refreshAI = useCallback(() => {
    if (IS_LOCAL) backend.aiActive().then(setAIActive, () => {});
  }, []);
  useEffect(() => refreshAI(), [refreshAI]);
  // A live shared project: the AI an owner shares with it, used when this
  // device has no AI of its own (cowork-ai Edge Function; the key stays there).
  const sharedAI = useSharedAI({ projectId: cowork.live && inCowork ? cowork.project.id : null });
  // Backups and restore of the open shared project (and its automatic backups).
  const versions = useVersions({ cowork, projectId: cowork.live && inCowork ? cowork.project.id : null });
  const [backupsOpen, setBackupsOpen] = useState(false);
  const sharedAIRef = useRef(sharedAI);
  sharedAIRef.current = sharedAI;
  const realRequest = useMemo(
    () =>
      REMOTE
        ? // On an SSH server: AI keys stay on this device, so the assistant isn't there yet.
          async () => {
            const error = new Error('The assistant isn’t available in projects on an SSH server yet.');
            error.userMessage = 'The assistant isn’t available in projects on an SSH server yet: its API keys stay on this device. No files were changed.';
            throw error;
          }
        : IS_LOCAL
        ? createRealAssistant({
            backend,
            getLastRun: (path) => runsRef.current.filter((r) => r.path === path).at(-1) || null,
            getModelLabel: () =>
              sharedAIRef.current.usesShared(!!aiActiveRef.current) ? sharedAIRef.current.share.model : aiActiveRef.current?.model,
            getShared: async () => {
              const s = sharedAIRef.current;
              if (!s.available) return null;
              const useShared = s.usesShared(!!aiActiveRef.current);
              // The shared AI reads the files from the project: save edits still waiting first.
              if (useShared) await coworkRef.current.flushSaves?.().catch(() => {});
              const shared_ai = useShared ? await s.access() : null;
              return { file_list: Object.keys(filesRef.current), ...(shared_ai ? { shared_ai } : {}) };
            },
            onShared: (used) => sharedAIRef.current.noteUse(used),
            getNotebookCells: (path) => notebookCellsRef.current?.(path) ?? null,
            getCapabilities: () => aiCapabilitiesRef.current?.() ?? null,
          })
        : undefined,
    []
  );
  const share = sharedAI.share;
  const assistantModel =
    (sharedAI.usesShared(!!aiActive)
      ? {
          label: `Shared by ${share.shared_by_me ? 'you' : share.shared_by}`,
          model: share.model,
          shared: true,
          note: share.shared_by_me
            ? 'You share this AI with the project. Your own requests have no limit.'
            : `${share.used_today} of ${share.daily_limit} requests used today.`,
        }
      : null) || aiActive;
  // In a shared project with a shared AI, "AI settings" first asks which AI to use here.
  const [aiChoiceOpen, setAIChoiceOpen] = useState(false);
  const openAISettings = useCallback(() => (sharedAIRef.current.share ? setAIChoiceOpen(true) : setAISettingsOpen(true)), []);
  const assistant = useAssistant({
    getFiles: useCallback(() => filesRef.current, []),
    getActivePath: useCallback(() => activeRef.current, []),
    onSave,
    request: realRequest,
  });
  const proposalsRef = useRef(assistant.proposals);
  proposalsRef.current = assistant.proposals;
  const sessionRef = useRef(exec.session);
  sessionRef.current = exec.session;

  /* ---------- layout ---------- */

  // On narrow windows the assistant becomes an overlay, then the sidebar.
  const narrow = viewportWidth - prefs.assistantWidth < MIN_EDITOR_WIDTH;
  const assistantDocked = !narrow && prefs.assistantOpen;
  const compact =
    viewportWidth - prefs.sidebarWidth - (assistantDocked ? prefs.assistantWidth : 0) < MIN_EDITOR_WIDTH;
  const [sidebarOverlay, setSidebarOverlay] = useState(false);
  const [assistantOverlay, setAssistantOverlay] = useState(false);
  const sidebarVisible = compact ? sidebarOverlay : prefs.sidebarOpen;
  const assistantVisible = narrow ? assistantOverlay : prefs.assistantOpen;

  const [resultsOpen, setResultsOpen] = useState(false);
  const [resultsTab, setResultsTab] = useState('Output');
  const [newCharts, setNewCharts] = useState(false);
  const [reviewingId, setReviewingId] = useState(null);
  const [flash, setFlash] = useState(null);
  const [revealRequest, setRevealRequest] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const [confirmReset, setConfirmReset] = useState(false);

  // Restart into a downloaded update. Edits are saved first; anything that
  // would be lost (a failed save, a shared file not yet saved, running code)
  // is confirmed. The desktop app then stops the Python runtime, installs
  // silently and reopens.
  const restartToUpdate = async (confirmed = false) => {
    const reasons = [];
    if (exec.session && !exec.session.finished) reasons.push('The code that is running will stop.');
    if (saveState === 'failed') reasons.push('A file couldn’t be saved to disk, so its latest changes will be lost.');
    if (['unsaved', 'saving', 'offline', 'conflict'].includes(cowork.sync)) reasons.push('A shared file has changes that aren’t saved yet. Copy them first if the save keeps failing.');
    if (!confirmed && reasons.length) {
      setUpdateConfirm(reasons);
      return;
    }
    setUpdateConfirm(null);
    try {
      await deviceWs.flush?.();
    } catch {
      // the save status shows the failure
    }
    const started = await updates.install().catch(() => false);
    if (!started) notify('The update isn’t ready to install. Try Check for updates in the ⋯ menu.');
  };
  const composerRef = useRef(null);
  const assistantToggleRef = useRef(null);
  const centerRef = useRef(null);

  // Moving between shared projects and this device closes the drawers.
  useEffect(() => {
    setSidebarOverlay(false);
    setAssistantOverlay(false);
  }, [cowork.screen, cowork.project?.id]);

  const toggleFiles = () => (compact ? setSidebarOverlay((o) => !o) : update({ sidebarOpen: !prefs.sidebarOpen }));
  const toggleAssistant = () =>
    narrow ? setAssistantOverlay((o) => !o) : update({ assistantOpen: !prefs.assistantOpen });
  const closeAssistant = () => {
    if (narrow) setAssistantOverlay(false);
    else update({ assistantOpen: false });
    assistantToggleRef.current?.focus();
  };
  const showAssistant = useCallback(() => {
    if (narrow) setAssistantOverlay(true);
    else update({ assistantOpen: true });
  }, [narrow, update]);
  const focusComposer = useCallback(() => setTimeout(() => composerRef.current?.focus(), 40), []);

  // Escape closes overlays and returns focus to their toggle.
  useEffect(() => {
    if (!sidebarOverlay && !assistantOverlay) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape' || document.querySelector('.dialog, .menu')) return;
      if (assistantOverlay) {
        setAssistantOverlay(false);
        assistantToggleRef.current?.focus();
      } else setSidebarOverlay(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sidebarOverlay, assistantOverlay]);

  const openFile = (path) => {
    ws.openFile(path);
    if (compact) setSidebarOverlay(false);
  };

  /* ---------- search in files (the sidebar shows it in place of the files) ---------- */
  const [sidebarView, setSidebarView] = useState('files'); // 'files' | 'search'
  const [search, setSearch] = useState({ query: '', matchCase: false, wholeWord: false, regex: false });
  const [searchTick, setSearchTick] = useState(0); // focuses the search box
  const showSidebar = () => (compact ? setSidebarOverlay(true) : update({ sidebarOpen: true }));
  const openSearch = () => {
    setSidebarView('search');
    showSidebar();
    setSearchTick((t) => t + 1);
  };
  const toggleSearch = () => (sidebarVisible && sidebarView === 'search' ? toggleFiles() : openSearch());
  const filesButton = () => {
    if (sidebarVisible && sidebarView !== 'files') return setSidebarView('files');
    setSidebarView('files');
    return toggleFiles();
  };
  // A result: its file, at the match (selected); a notebook at its cell.
  const openMatch = (path, m) => {
    openFile(path);
    setReviewingId(null);
    if (!m.cell) {
      setRevealRequest({ path, line: m.line, column: m.column + 1, length: m.length, key: Date.now() });
      return;
    }
    setTimeout(() => {
      if (typeof ws.files[path] !== 'string') return;
      const session = notebookSession(notebookKey(path), {
        text: ws.files[path],
        backend: inCowork ? coworkBackend : backend,
        save: (text) => ws.setFile(path, text),
      });
      const cell = session.nb?.cells?.[m.cell - 1];
      if (cell) session.select(cell.id);
      document.querySelector(`.nb-cell[data-cell="${m.cell}"]`)?.scrollIntoView({ block: 'center' });
    }, 80);
  };

  /* ---------- AI requests and proposals ---------- */

  // options.kind 'results': Tandem sending back what the assistant's actions
  // did (useAssistantActions), step: how many automatic steps so far.
  const aiActionsRef = useRef(null);
  const aiCapabilitiesRef = useRef(null);
  const aiModeRef = useRef(prefs.aiMode || 'ask');
  aiModeRef.current = prefs.aiMode || 'ask';
  const sendPrompt = useCallback(
    async (prompt, options = {}) => {
      if (assistant.busy) return;
      if (!options.kind) aiActionsRef.current?.skipWaiting(); // a new request: what still waits is skipped
      const context = options.context ?? assistant.draftContext;
      // Only files, no words: ask about them.
      const attachedCount = context.filter((c) => c.type === 'attachment' || c.type === 'file').length;
      if (!prompt.trim() && attachedCount) prompt = attachedCount === 1 ? 'Have a look at the attached file.' : 'Have a look at the attached files.';
      if (!options.context) assistant.clearContext();
      showAssistant();
      const result = await assistant.send({ prompt, intent: options.kind === 'results' ? 'results' : options.intent, context, kind: options.kind, step: options.step });
      if (result?.proposalId && aiModeRef.current === 'ask') {
        // Show the diff in the editor as soon as the change is ready.
        setReviewingId(result.proposalId);
        ws.openFile(result.path);
      }
      aiActionsRef.current?.onAnswer(result);
    },
    [assistant, showAssistant, ws]
  );
  const sendPromptRef = useRef(sendPrompt);
  sendPromptRef.current = sendPrompt;

  // Files added to the next message (📎, dropped on the assistant, pasted):
  // from this computer, or a project file dragged from the Files list.
  const [attaching, setAttaching] = useState(false);
  const attachFiles = async (files) => {
    const room = MAX_ATTACHMENTS - assistant.draftContext.filter((c) => c.type === 'attachment' || c.type === 'file').length;
    if (room <= 0) return notify(`At most ${MAX_ATTACHMENTS} files per message.`);
    if (files.length > room) notify(`Only ${room} more file${room === 1 ? '' : 's'} fit in this message.`);
    setAttaching(true);
    try {
      for (const file of files.slice(0, room)) {
        const { chip, error } = await readAttachment(file);
        if (error) notify(error);
        else assistant.addContext(chip);
      }
    } finally {
      setAttaching(false);
      composerRef.current?.focus();
    }
  };
  const attachPath = async (path) => {
    if (assistant.draftContext.filter((c) => c.type === 'attachment' || c.type === 'file').length >= MAX_ATTACHMENTS) {
      return notify(`At most ${MAX_ATTACHMENTS} files per message.`);
    }
    const name = path.split('/').pop();
    if (typeof ws.files[path] === 'string') {
      // A project file: the assistant reads it from the project, as it is now.
      assistant.addContext({ type: 'file', path, label: path });
      return composerRef.current?.focus();
    }
    setAttaching(true);
    try {
      const bytes = await backend?.readRaw?.(path);
      if (!bytes) return notify(`Couldn't read ${name}. Drag it in from your computer instead.`);
      const { chip, error } = await readAttachment(new Blob([bytes]), { name, source: 'project' });
      if (error) notify(error);
      else assistant.addContext(chip);
    } catch (e) {
      notify(`Couldn't read ${name}: ${e.message}`);
    } finally {
      setAttaching(false);
      composerRef.current?.focus();
    }
  };
  const canAttach = IS_LOCAL && !REMOTE;

  // A notebook's session (its cells as they are now), opened if it isn't yet.
  const openNotebook = (path) => {
    if (typeof filesRef.current[path] !== 'string') return null;
    const session = notebookSession(notebookKey(path), {
      text: filesRef.current[path],
      backend: inCowork ? coworkBackend : backend,
      save: (text) => ws.setFile(path, text),
    });
    return session.error || !session.nb ? null : session;
  };
  const notebookCellsRef = useRef(null);
  notebookCellsRef.current = (path) => openNotebook(path)?.nb.cells || null;
  // What a proposal's file holds now: for a notebook, the cells it changes
  // (as notebookChange.js writes them), so running cells doesn't make it stale.
  const proposalNow = (p) =>
    p.notebook ? notebookChangeNow(p.changes, openNotebook(p.path)?.nb.cells || [], p.inserted || []) : filesRef.current[p.path];

  const acceptNotebook = (id, p) => {
    const session = openNotebook(p.path);
    if (!session) return notify(`${p.path} can't be read as a notebook, so the change wasn't applied.`);
    const inserted = session.applyCode({
      edits: p.changes.filter((c) => c.type === 'edit').map((c) => ({ id: c.id, code: c.code })),
      add: p.changes.filter((c) => c.type === 'new').map((c) => ({ afterId: c.afterId, code: c.code })),
    });
    assistant.updateProposal(id, { status: 'accepted', appliedAt: Date.now(), inserted });
    setReviewingId(null);
    ws.openFile(p.path);
    notify(`Applied change to ${p.path}`, { label: 'Undo', onClick: () => undo(id, { fromToast: true }) });
  };

  const accept = (id, { force = false } = {}) => {
    const p = proposalsRef.current[id];
    if (!p || p.status !== 'pending') return;
    if (proposalNow(p) !== p.baseContent) {
      notify(`${p.path} changed after this proposal was created. Regenerate it instead.`);
      return;
    }
    // Never change the code an active run or debug session represents.
    if (!force && sessionRef.current?.path === p.path) return;
    if (p.notebook) return acceptNotebook(id, p);
    ws.setFile(p.path, p.newContent);
    assistant.updateProposal(id, { status: 'accepted', appliedAt: Date.now() });
    setReviewingId(null);
    ws.openFile(p.path);
    setFlash({ path: p.path, lines: diffStats(p.baseContent, p.newContent).changedLines, key: Date.now() });
    notify(`Applied change to ${p.path}`, { label: 'Undo', onClick: () => undo(id, { fromToast: true }) });
  };

  const undo = (id, { fromToast = false } = {}) => {
    const p = proposalsRef.current[id];
    if (!p || p.status !== 'accepted') return;
    if (sessionRef.current?.path === p.path) {
      notify(`Stop the current session before undoing changes to ${p.path}.`);
      return;
    }
    if (fromToast && proposalNow(p) !== p.newContent) {
      // Edited since: ask for confirmation in the assistant instead.
      showAssistant();
      notify(`${p.path} was edited after the change. Use Undo in the assistant to confirm.`);
      return;
    }
    if (p.notebook) {
      const session = openNotebook(p.path);
      if (!session) return notify(`${p.path} can't be read as a notebook, so the change wasn't undone.`);
      session.applyCode({
        edits: p.changes.filter((c) => c.type === 'edit').map((c) => ({ id: c.id, code: c.old })),
        remove: p.inserted || [],
      });
      assistant.updateProposal(id, { status: 'undone' });
      ws.openFile(p.path);
      return notify(`Undid change to ${p.path}`);
    }
    ws.setFile(p.path, p.baseContent);
    assistant.updateProposal(id, { status: 'undone' });
    ws.openFile(p.path);
    setFlash({ path: p.path, lines: diffStats(p.newContent, p.baseContent).changedLines, key: Date.now() });
    notify(`Undid change to ${p.path}`);
  };

  const proposalHandlers = {
    onReview: (id) => {
      const p = proposalsRef.current[id];
      setReviewingId((current) => (current === id ? null : id));
      if (p) ws.openFile(p.path);
    },
    onAccept: (id) => accept(id),
    onReject: (id) => {
      assistant.updateProposal(id, { status: 'rejected' });
      setReviewingId((current) => (current === id ? null : current));
    },
    onDiscard: (id) => {
      assistant.updateProposal(id, { status: 'discarded' });
      setReviewingId((current) => (current === id ? null : current));
    },
    onRegenerate: (id) => {
      const p = proposalsRef.current[id];
      assistant.updateProposal(id, { status: 'discarded' });
      setReviewingId(null);
      if (p) sendPrompt(p.request.prompt, { intent: p.request.intent, context: p.request.context });
    },
    onUndo: (id) => undo(id),
    // From an applied change back to the code it touched.
    onOpenFile: (id) => {
      const p = proposalsRef.current[id];
      if (!p) return;
      setReviewingId(null);
      openFile(p.path);
      setFlash({ path: p.path, lines: diffStats(p.baseContent, p.newContent).changedLines, key: Date.now() });
    },
    onStopAndApply: (id) => {
      exec.stop();
      accept(id, { force: true });
    },
  };

  const proposalView = (id) => {
    const p = assistant.proposals[id];
    if (!p) return null;
    const current = p.notebook ? proposalNow(p) : ws.files[p.path];
    const latestAccepted = Object.values(assistant.proposals)
      .filter((q) => q.path === p.path && q.status === 'accepted')
      .sort((a, b) => b.appliedAt - a.appliedAt)[0];
    return {
      proposal: p,
      stale: p.status === 'pending' && current !== p.baseContent,
      blockedBy: exec.session && exec.session.path === p.path ? exec.session : null,
      canUndo: p.status === 'accepted' && latestAccepted?.id === p.id,
      editedSinceApply: p.status === 'accepted' && current !== p.newContent,
      reviewing: reviewingId === id,
    };
  };

  /* ---------- what the assistant asks Tandem to do ---------- */

  // Installs go through Tandem's own installer (into the project's
  // environment), runs through the Run button's runner or the notebook's
  // kernel, so they show where the person's own would.
  const actionStops = useRef({});
  const aiPerform = {
    install: (packages, onLog) =>
      new Promise((resolve) => {
        const target = inCowork && cowork.live ? backend.forScope('shared', cowork.project.id) : backend;
        let log = '';
        const handle = target.startJob(
          { kind: 'install', packages },
          {
            onOutput: (text) => {
              log = (log + text).slice(-40_000);
              onLog(log);
            },
            onFinish: (result) => {
              delete actionStops.current.install;
              if (result.status === 'success') {
                runtime.refresh();
                setSharedEnvTick((n) => n + 1);
              }
              resolve({ ok: result.status === 'success', message: result.status === 'cancelled' ? 'Stopped.' : result.message, log });
            },
          }
        );
        actionStops.current.install = () => handle.cancel();
      }),
    run: (action) => (isNotebook(action.path) ? runNotebookForAI(action) : runScriptForAI(action)),
    act: (action, onLog) => actForAI(action, onLog),
    stop: (action) => {
      if (action.type === 'install') actionStops.current.install?.();
      else if (action.type === 'terminal') actionStops.current.terminal?.();
      else if (action.type !== 'run') return;
      else if (isNotebook(action.path)) actionStops.current.notebook?.();
      else exec.stop();
    },
  };
  // What Tandem can do here for the assistant: it is told only these
  // (src/lib/aiActions.js). Deleting and terminal commands always ask first.
  const aiCapabilities = () => {
    const can = ['install', 'run', 'download', 'open', 'panel'];
    if (ws.renameFile) can.push('rename');
    if (ws.removeFile && (!inCowork || cowork.can(cowork.project, 'removeFiles'))) can.push('delete');
    if (terminalAvailable && !IS_IPAD) can.push('terminal');
    return can;
  };
  aiCapabilitiesRef.current = aiCapabilities;
  const RESULT_TABS = { output: 'Output', variables: 'Variables', charts: 'Charts', runs: 'Runs', terminal: 'Terminal' };
  // The other actions: a copy to download, renaming, deleting (kept in
  // .tandem/trash here), opening a file or a panel, one terminal command.
  const actForAI = async (action, onLog) => {
    const busy = exec.session && !exec.session.finished && exec.session.path === action.path;
    switch (action.type) {
      case 'download':
        await saveFileCopy(action.path, action.as);
        return { ok: true, summary: `a copy was handed to the device to save as ${action.as} (the developer chooses where).` };
      case 'zip': {
        const all = ws.fileOrder || [];
        const chosen = action.paths.includes('.') ? all : filesIn(action.paths, all);
        if (!chosen.length) return { ok: false, summary: 'didn’t make the .zip: none of those are files in the project.' };
        const made = await saveZip(chosen, action.as || projectName);
        const listed = `${chosen.slice(0, 8).join(', ')}${chosen.length > 8 ? `, and ${chosen.length - 8} more` : ''}`;
        return {
          ok: true,
          summary: `a .zip of ${made.count} file${made.count === 1 ? '' : 's'} (${listed}) was handed to the device to save as ${made.name}${made.skipped.length ? `; left out: ${made.skipped.join(', ')}` : ''}.`,
        };
      }
      case 'rename': {
        if (!ws.renameFile) return { ok: false, summary: 'didn’t rename: files can’t be renamed here.' };
        if (busy) return { ok: false, summary: 'didn’t rename: that file is running. Stop it first.' };
        const error = await ws.renameFile(action.path, action.to);
        return error ? { ok: false, summary: `didn’t rename: ${error}` } : { ok: true, summary: `renamed to ${action.to}.` };
      }
      case 'delete': {
        if (!ws.removeFile) return { ok: false, summary: 'didn’t delete: files can’t be deleted here.' };
        if (busy) return { ok: false, summary: 'didn’t delete: that file is running. Stop it first.' };
        if (inCowork && !cowork.can(cowork.project, 'removeFiles')) return { ok: false, summary: 'didn’t delete: only owners remove files in this shared project.' };
        const r = await ws.removeFile(action.path);
        if (r?.error) return { ok: false, summary: `didn’t delete: ${r.error}` };
        return { ok: true, summary: r?.kept ? `deleted (kept in ${r.kept}, where it can be got back).` : 'deleted.' };
      }
      case 'open': {
        if (typeof ws.files[action.path] !== 'string') return { ok: false, summary: `didn’t open: ${action.path} can’t be shown in the editor.` };
        ws.openFile(action.path);
        setReviewingId(null);
        if (action.line) setRevealRequest({ path: action.path, line: action.line, column: 1, key: Date.now() });
        return { ok: true, summary: `opened${action.line ? ` at line ${action.line}` : ''}.` };
      }
      case 'panel': {
        const tab = RESULT_TABS[action.name];
        if (tab === 'Terminal' && !terminalAvailable) return { ok: false, summary: 'not shown: there is no terminal here.' };
        if (tab) {
          setResultsOpen(true);
          setResultsTab(tab);
        } else if (action.name === 'files') {
          if (compact) setSidebarOverlay(true);
          else update({ sidebarOpen: true });
        } else if (action.name === 'python' || action.name === 'sql') {
          if (!IS_LOCAL || inCowork) return { ok: false, summary: 'not shown: the SQL workspace is only in this device’s project.' };
          setWorkspace(action.name);
        }
        return { ok: true, summary: 'shown.' };
      }
      case 'terminal': {
        const target = inCowork && cowork.live ? backend.forScope('shared', cowork.project.id) : backend;
        if (!terminalAvailable || IS_IPAD || !target?.startJob) return { ok: false, summary: 'didn’t run: there is no terminal here.' };
        return new Promise((resolve) => {
          let log = '';
          const handle = target.startJob(
            { kind: 'shell', command: action.command },
            {
              onOutput: (text) => {
                log = (log + text).slice(-40_000);
                onLog(log);
              },
              onFinish: (result) => {
                delete actionStops.current.terminal;
                const detail = log.trim() ? `Output (last part):\n${log.slice(-4000)}` : 'No output.';
                if (result.status === 'success') resolve({ ok: true, summary: 'finished (exit code 0).', detail });
                else if (result.status === 'cancelled') resolve({ ok: false, summary: 'was stopped.', detail });
                else resolve({ ok: false, summary: `failed: ${result.message || `exit code ${result.exitCode ?? '?'}`}`, detail });
              },
            }
          );
          actionStops.current.terminal = () => handle.cancel();
        });
      }
      default:
        return { ok: false, summary: 'Tandem doesn’t know that action.' };
    }
  };
  const runScriptForAI = (action) =>
    new Promise((resolve) => {
      if (exec.session && !exec.session.finished) {
        resolve({ ok: false, summary: 'didn’t start: another run is still going. Stop it first.' });
        return;
      }
      ws.openFile(action.path);
      setResultsOpen(true);
      setResultsTab('Output');
      exec.run(action.path, ws.files, ws.flush, {
        onDone: (r) => {
          if (r.status === 'rejected') return resolve({ ok: false, summary: `didn’t start: ${r.message}` });
          const output = (r.output || []).map((l) => (typeof l === 'string' ? l : l?.text ?? '')).join('\n');
          const err = r.error;
          const summary =
            r.status === 'success'
              ? `finished (exit code 0) in ${Math.max(1, Math.round((r.durationMs || 0) / 1000))} s.`
              : r.status === 'stopped'
                ? 'was stopped before it finished.'
                : err?.type
                  ? `failed with ${err.type}: ${err.message}${err.line ? ` (${err.path || action.path}, line ${err.line})` : ''}.`
                  : `failed (exit code ${r.exitCode ?? '?'}).`;
          resolve({ ok: r.status === 'success', summary, detail: output.trim() ? `Output (last part):\n${output.slice(-4000)}` : 'No output.' });
        },
      });
    });
  const runNotebookForAI = (action) =>
    new Promise((resolve) => {
      const path = action.path;
      if (typeof ws.files[path] !== 'string') return resolve({ ok: false, summary: `didn’t start: ${path} isn’t open in this project.` });
      ws.openFile(path);
      const session = notebookSession(notebookKey(path), {
        text: ws.files[path],
        backend: inCowork ? coworkBackend : backend,
        save: (text) => ws.setFile(path, text),
      });
      if (session.error || !session.nb) return resolve({ ok: false, summary: `didn’t start: the notebook can’t be read (${session.error || 'no cells'}).` });
      const cells = session.nb.cells;
      const numbered = (action.cells || cells.map((_, i) => i + 1)).map((n) => ({ n, cell: cells[n - 1] })).filter((x) => x.cell);
      const ids = numbered.map((x) => x.cell.id);
      if (!ids.length) return resolve({ ok: false, summary: 'didn’t start: there are no such cells.' });
      let off = null;
      const end = () => {
        off?.();
        delete actionStops.current.notebook;
        const now = new Map(session.nb.cells.map((c, i) => [c.id, { cell: c, n: i + 1 }]));
        let firstError = null;
        const parts = [];
        for (const id of ids) {
          const here = now.get(id);
          if (!here || here.cell.cell_type !== 'code') continue;
          const text = (here.cell.outputs || [])
            .map((o) => {
              if (o.output_type === 'error') {
                firstError ??= { n: here.n, ename: o.ename, evalue: o.evalue };
                return `${o.ename}: ${o.evalue}`;
              }
              if (o.output_type === 'stream') return Array.isArray(o.text) ? o.text.join('') : o.text || '';
              const data = o.data || {};
              if (data['text/plain']) return Array.isArray(data['text/plain']) ? data['text/plain'].join('') : data['text/plain'];
              return Object.keys(data).some((k) => k.startsWith('image/')) ? '(an image)' : '';
            })
            .join('')
            .trim();
          if (text) parts.push(`cell ${here.n}:\n${text.slice(-600)}`);
        }
        const problem = session.kernelProblem?.message;
        const ok = !firstError && !problem;
        resolve({
          ok,
          summary: problem
            ? `couldn’t run: ${problem}`
            : firstError
              ? `stopped with an error in cell ${firstError.n}: ${firstError.ename}: ${firstError.evalue}`
              : `ran ${ids.length} cell${ids.length === 1 ? '' : 's'} without errors.`,
          detail: parts.length ? `Outputs:\n${parts.join('\n\n').slice(-4000)}` : 'No output.',
        });
      };
      const settled = () =>
        !ids.some((id) => session.running[id]) && !['starting', 'restarting'].includes(session.kernelState);
      for (const id of ids) session.run(id);
      actionStops.current.notebook = () => session.interrupt();
      if (session.kernelProblem && settled()) return end();
      off = session.subscribe(() => {
        if (settled() || session.kernelProblem) end();
      });
    });
  const setAIMode = useCallback((aiMode) => update({ aiMode }), [update]);
  const aiActions = useAssistantActions({
    assistant,
    mode: prefs.aiMode || 'ask',
    accept: (id) => accept(id),
    perform: aiPerform,
    send: ({ prompt, kind, step }) => sendPromptRef.current(prompt, { kind, step, context: [] }),
  });
  aiActionsRef.current = aiActions;

  const reviewProposal = reviewingId ? assistant.proposals[reviewingId] : null;
  const review = reviewProposal && reviewProposal.status === 'pending' ? proposalView(reviewingId) : null;

  const selectionChip = (sel) => ({
    type: 'selection',
    path: sel.path,
    label: `${sel.path} · ${lineLabel(sel.startLine, sel.endLine)}`,
    text: sel.text,
    startLine: sel.startLine,
    endLine: sel.endLine,
  });

  const askAboutSelection = (sel) => {
    if (!sel) return;
    assistant.addContext(selectionChip(sel));
    showAssistant();
    focusComposer();
  };

  const askToFixRun = (run) => {
    const { path, line, type } = run.error;
    sendPrompt(`Fix the ${type} in ${path}.`, {
      intent: 'fix',
      context: [{ type: 'error', path, line, label: `${path} · ${type} on line ${line}` }],
    });
  };

  const askToModifyChart = (run, figure) => {
    assistant.addContext({ type: 'chart', runId: run.id, label: `Chart · ${figure.title} · run #${run.number}` });
    setExpanded(null);
    showAssistant();
    focusComposer();
  };

  const resetFile = (path) => {
    ws.resetFile(path);
    exec.setNotice(null);
    ws.openFile(path);
    notify(`Restored ${path} to the sample version.`);
  };

  /* ---------- execution ---------- */

  const runTarget = inCowork
    ? ws.activePath?.endsWith('.py')
      ? ws.activePath
      : ws.fileOrder.find((p) => p.endsWith('.py')) || ws.activePath
    : runTargetFor(ws.activePath);
  // The open notebook (a session per notebook tab keeps its kernel and outputs).
  const activeNotebook =
    (IS_LOCAL || inCowork) && isNotebook(ws.activePath) && ws.files[ws.activePath] !== undefined
      ? notebookSession(notebookKey(ws.activePath), {
          text: ws.files[ws.activePath],
          backend: inCowork ? coworkBackend : backend,
          save: ((path) => (text) => ws.setFile(path, text))(ws.activePath),
        })
      : null;
  // Shared projects: the open notebook follows its live document both ways
  // (cells typed live, cells added, moved and removed, outputs).
  const liveNotebookEntry = activeNotebook && inCowork && cowork.live ? cowork.liveText?.entry(ws.activePath) || null : null;
  useEffect(() => {
    if (!activeNotebook || !liveNotebookEntry) return undefined;
    const path = ws.activePath;
    return activeNotebook.attachLive({ entry: liveNotebookEntry, sync: (text) => coworkRef.current.liveText?.setText(path, text) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNotebook, liveNotebookEntry]);
  // SQL workspace (the Python | SQL switch in the toolbar).
  const sqlMode = IS_LOCAL && !inCowork && prefs.workspace === 'sql';
  const sql = useSqlWorkspace({ backend, ws, notify, active: sqlMode });
  const caretRef = useRef({ path: null, text: null }); // the editor's last selection
  const runSql = (selected) => {
    const path = ws.activePath;
    if (!isSqlFile(path)) {
      notify('Open a .sql file to run SQL, or create one with + (choose SQL).');
      return;
    }
    const chosen = selected ?? (caretRef.current.path === path ? caretRef.current.text : null);
    sql.run(chosen || ws.files[path] || '', { label: chosen ? `Selection in ${path}` : null });
    setResultsOpen(true);
  };
  const setWorkspace = (workspace) => update({ workspace });
  // A file opened from Explorer ("Open with Tandem") shows in its own
  // workspace: SQL files in SQL, Python files and notebooks in Python.
  const workspaceFor = (path) => (isSqlFile(path) ? 'sql' : /\.(py|pyw|ipynb)$/i.test(path) ? 'python' : null);
  useEffect(() => {
    const opened = IS_LOCAL ? requestedFile() : null;
    if (opened && workspaceFor(opened)) update({ workspace: workspaceFor(opened) });
  }, []);
  // Files from Explorer belong to this device's project (never a shared one):
  // leave a shared project or the shared projects page for it.
  const openFromOutside = deviceWs.openFromOutside;
  const goLocal = cowork.go;
  useEffect(
    () =>
      DESKTOP?.onOpenFile?.(async (path) => {
        goLocal('local');
        if (!(await openFromOutside(path))) return;
        if (workspaceFor(path)) update({ workspace: workspaceFor(path) });
      }),
    [openFromOutside, goLocal, update]
  );
  // Python in the editor, as in VS Code: suggestions, parameter hints, hover
  // notes, go to definition, rename and problems (Jedi and pyflakes in the
  // runtime, or inside Python on iPad). A definition in another project file
  // opens that file at its line.
  const pythonHooks = useRef(null);
  pythonHooks.current = {
    openFile: (path, line, column) => {
      ws.openFile(path);
      setReviewingId(null);
      setRevealRequest({ path, line, column, key: Date.now() });
    },
    sharedProject: () => inCowork,
  };
  useEffect(() => {
    if (IS_LOCAL)
      registerPythonLanguage(backend, {
        openFile: (...args) => pythonHooks.current.openFile(...args),
        sharedProject: () => pythonHooks.current.sharedProject(),
      });
  }, []);

  // Stop from anywhere: Ctrl/Cmd+F2 (as in PyCharm) or Ctrl/Cmd+. — press
  // again to end the run at once.
  const stopKeys = useRef(null);
  stopKeys.current = () => {
    if (sqlMode && sql.status === 'running') return sql.stop();
    if (exec.session && !exec.session.finished) exec.stop();
    return undefined;
  };
  // Ctrl+` (as in VS Code): the Terminal tab, in this device's project or
  // in a shared project's working copy on this computer (desktop only).
  const terminalBackend =
    IS_IPAD || !backend?.startTerminal ? null : !inCowork ? backend : cowork.live && coworkBackend.startTerminal ? coworkBackend : null;
  const terminalAvailable = !!terminalBackend;
  useEffect(() => {
    if (!terminalAvailable) setResultsTab((t) => (t === 'Terminal' ? 'Output' : t));
  }, [terminalAvailable]);
  useEffect(() => {
    if (!terminalAvailable) return undefined;
    const onKey = (e) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '`' || e.code === 'Backquote')) {
        e.preventDefault();
        setResultsOpen(true);
        setResultsTab('Terminal');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [terminalAvailable]);
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === 'F2' || e.key === '.')) {
        e.preventDefault();
        e.stopPropagation();
        stopKeys.current?.();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const closeTab = (path) => {
    if (isNotebook(path)) closeNotebookSession(notebookKey(path));
    ws.closeTab(path);
  };
  const debugBreakpoints = ws.breakpoints[DEBUG_FILE] || [];

  const handleRun = () => {
    if (sqlMode) return runSql();
    if (activeNotebook) return activeNotebook.runAll(); // Run on a notebook: run all its cells
    if (exec.session || runBlocked) return;
    exec.run(runTarget, ws.files, ws.flush);
    setResultsOpen(true);
    setResultsTab('Output');
  };
  // Every breakpoint in the project, for the real debugger.
  const allBreakpoints = (bps = ws.breakpoints) =>
    Object.entries(bps).flatMap(([path, lines]) => (lines || []).map((line) => ({ path, line })));

  const handleTrace = (mode) => {
    if (IS_LOCAL) {
      if (runBlocked) return;
      if (exec.session && !exec.session.finished) return;
      if (exec.session?.finished) exec.stop();
      setReviewingId(null);
      exec.startTrace(mode, ws.files, null, { path: runTarget, flush: ws.flush, breakpointList: allBreakpoints() });
      setResultsOpen(true);
      setResultsTab(mode === 'step' ? 'Variables' : 'Output');
      return;
    }
    if (exec.session?.mode === 'run') exec.stop();
    ws.openFile(DEBUG_FILE);
    setReviewingId(null);
    const ok = exec.startTrace(mode, ws.files, debugBreakpoints);
    setResultsOpen(true);
    setResultsTab(ok ? 'Variables' : 'Output');
  };

  // The iPad app's menus and keyboard shortcuts (a Magic Keyboard): the app
  // registers them itself, so holding ⌘ lists them and iPadOS's menu bar
  // shows them, and sends each here as a tandem:command event.
  const commandRef = useRef(null);
  commandRef.current = (name) => {
    const tabs = ws.openTabs || [];
    const at = tabs.indexOf(ws.activePath);
    switch (name) {
      case 'run':
        return handleRun();
      case 'step':
        return IS_LOCAL ? handleTrace('step') : undefined;
      case 'escape': {
        // ⌘. (Magic Keyboards often have no Esc key): in the Terminal, Escape
        // for the shell; else Stop while something runs; else Escape (closes
        // menus, dialogs, the editor's find and suggestions).
        const active = document.activeElement;
        if (active?.closest?.('.terminal-host')) {
          import('./components/TerminalView.jsx').then((m) => m.typeInTerminal('\x1b'));
          return undefined;
        }
        if ((sqlMode && sql.status === 'running') || (exec.session && !exec.session.finished)) return stopKeys.current?.();
        const event = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
        // keyCode too: the editor (Monaco) reads it.
        Object.defineProperty(event, 'keyCode', { get: () => 27 });
        Object.defineProperty(event, 'which', { get: () => 27 });
        (active && active !== document.body ? active : document).dispatchEvent(event);
        return undefined;
      }
      case 'new-file':
        return IS_LOCAL || inCowork ? setNewFileOpen(sqlMode ? 'sql' : 'python') : undefined;
      case 'close-tab':
        return ws.activePath ? closeTab(ws.activePath) : undefined;
      case 'next-tab':
      case 'previous-tab':
        if (tabs.length > 1) ws.openFile(tabs[(at + (name === 'next-tab' ? 1 : tabs.length - 1)) % tabs.length]);
        return undefined;
      case 'toggle-files':
        return toggleFiles();
      case 'toggle-results':
        return setResultsOpen((open) => !open);
      case 'terminal':
        if (!terminalAvailable) return undefined;
        setResultsOpen(true);
        return setResultsTab('Terminal');
      case 'toggle-assistant':
        toggleAssistant();
        // Opened from the keyboard: straight into the question box.
        if (!assistantVisible) focusComposer();
        return undefined;
      case 'quick-open':
        return ws.fileOrder.length ? setQuickOpen(true) : undefined;
      case 'search':
        return openSearch();
      case 'font-bigger':
        return changeFontSize(1);
      case 'font-smaller':
        return changeFontSize(-1);
      case 'font-reset':
        return changeFontSize(14 - prefs.fontSize);
      default:
        if (name.startsWith('tab-')) {
          // ⌘1–⌘8 the tab at that place, ⌘9 the last, as in browsers.
          const n = Number(name.slice(4));
          const path = n === 9 ? tabs.at(-1) : tabs[n - 1];
          if (path) ws.openFile(path);
        }
        return undefined;
    }
  };
  useEffect(() => {
    const onCommand = (e) => commandRef.current?.(String(e.detail || ''));
    window.addEventListener('tandem:command', onCommand);
    return () => window.removeEventListener('tandem:command', onCommand);
  }, []);
  // A pinch on a touchpad (or Ctrl + the mouse wheel) changes the text size,
  // as ⌘+ and ⌘− do. In the iPad app, the app itself turns pinches (on the
  // screen and on a Magic Keyboard's trackpad) into text sizes, so the page
  // only keeps Ctrl + scrolling from scrolling the code.
  useEffect(() => installPinchZoom(IPAD_SHELL ? null : changeFontSize, { gestures: !IPAD_SHELL }), [changeFontSize]);
  // iPad: the app says if a download couldn't be kept (WebView.swift, DownloadSaver).
  useEffect(() => {
    const onDownload = (e) => e.detail?.error && notify(`Couldn't download: ${e.detail.error}`);
    window.addEventListener('tandem:download', onDownload);
    return () => window.removeEventListener('tandem:download', onDownload);
  }, [notify]);
  // The same keys from the page, for the desktop app and a keyboard on the
  // iPad: Ctrl/⌘+P opens a file by name, Ctrl/⌘+Shift+F searches in the
  // files, Ctrl+Tab and Ctrl+Shift+Tab go to
  // the next and previous tab, and Ctrl/⌘+1–9 to a tab by its place.
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.altKey || document.querySelector('.dialog')) return;
      const mod = e.metaKey || e.ctrlKey;
      let command = null;
      // (Ctrl+P in the Terminal stays the shell's: the previous command.)
      const inShell = e.ctrlKey && !e.metaKey && document.activeElement?.closest?.('.terminal-host');
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'p' && !inShell) command = 'quick-open';
      else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') command = 'search';
      else if (e.ctrlKey && !e.metaKey && e.key === 'Tab') command = e.shiftKey ? 'previous-tab' : 'next-tab';
      else if (mod && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) command = `tab-${e.code.slice(5)}`;
      if (!command) return;
      e.preventDefault();
      e.stopPropagation();
      commandRef.current?.(command);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // Point out new charts without switching tabs on the user.
  const runCount = exec.runs.length;
  useEffect(() => {
    const last = exec.runs.at(-1);
    if (last && last.figures.length) setNewCharts(true);
    // When the run used a change Tandem made, the assistant summarises the result.
    if (last && proposalForRun(last, proposalsRef.current)) {
      const analysis = buildRunAnalysis(last);
      if (analysis) assistant.addAnalysis(analysis);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runCount]);
  useEffect(() => {
    if (resultsTab === 'Charts' && resultsOpen) setNewCharts(false);
  }, [resultsTab, resultsOpen]);

  const session = exec.session;
  const traceSession = session && session.mode !== 'run' ? session : null;
  const traceView = useMemo(() => {
    if (!traceSession) return null;
    if (traceSession.real) {
      const p = traceSession.paused;
      const output = [...traceSession.output.map((l) => l.text), ...(traceSession.partial ? [traceSession.partial] : [])];
      if (traceSession.finished || !p) {
        return { finished: !!traceSession.finished, running: !traceSession.finished, globals: p?.globals || [], locals: null, output, changed: [], stepKey: 'end', real: true };
      }
      return {
        line: p.line,
        path: p.path,
        scope: p.function === '<module>' ? 'module' : `${p.function}()`,
        globals: p.globals,
        locals: p.locals,
        stack: p.stack,
        output,
        changed: changedVariables(p, traceSession.prevPaused),
        stepKey: p.count,
        finished: false,
        running: traceSession.running,
        real: true,
      };
    }
    if (traceSession.finished) {
      return {
        finished: true,
        globals: TRACE.finalGlobals,
        locals: null,
        output: TRACE.finalOutput,
        changed: [],
        stepKey: 'end',
      };
    }
    const step = TRACE.steps[traceSession.index];
    const prev = traceSession.prevIndex != null ? TRACE.steps[traceSession.prevIndex] : null;
    return { ...step, finished: false, changed: changedVariables(step, prev), stepKey: traceSession.index };
  }, [traceSession]);

  const execLine = traceSession?.real
    ? traceSession.paused && !traceSession.running && !traceSession.finished && traceSession.paused.path === ws.activePath
      ? traceSession.paused.line
      : null
    : traceSession && !traceSession.finished && traceSession.path === ws.activePath
      ? TRACE.steps[traceSession.index].line
      : null;

  // When the debugger stops in another file (a step into an imported
  // function), show that file.
  const pausedKey = traceSession?.real && traceSession.paused ? `${traceSession.paused.path}:${traceSession.paused.count}` : null;
  useEffect(() => {
    const p = sessionRef.current?.paused;
    if (pausedKey && p && p.path !== activeRef.current && filesRef.current[p.path] !== undefined) ws.openFile(p.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pausedKey]);

  const toggleBreakpoint = (line) => {
    if (IS_LOCAL) {
      const path = ws.activePath;
      const current = ws.breakpoints[path] || [];
      const next = current.includes(line) ? current.filter((l) => l !== line) : [...current, line];
      ws.toggleBreakpoint(path, line);
      // A running debug session picks up the change right away.
      if (exec.session?.real && !exec.session.finished) exec.updateBreakpoints(allBreakpoints({ ...ws.breakpoints, [path]: next }));
      return;
    }
    if (!EXECUTABLE_LINES.has(line)) {
      notify(`Line ${line} has no code to pause on.`);
      return;
    }
    ws.toggleBreakpoint(DEBUG_FILE, line);
  };

  const selectedRun = exec.runs.find((r) => r.id === exec.selectedRunId) || exec.runs.at(-1) || null;

  // Debugger keys while a real Step through / Debug session is paused.
  const pausedNow = !!(traceSession?.real && traceSession.paused && !traceSession.running && !traceSession.finished);
  useEffect(() => {
    if (!pausedNow) return undefined;
    const onKey = (e) => {
      const action =
        e.key === 'F10' ? exec.next : e.key === 'F11' ? (e.shiftKey ? exec.stepOut : exec.stepIn) : e.key === 'F5' ? () => exec.continueTrace() : null;
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pausedNow, exec]);

  const restartRef = useRef(null);
  const traceFinished = !!traceSession?.finished;
  useEffect(() => {
    if (traceFinished && restartRef.current) {
      const mode = restartRef.current;
      restartRef.current = null;
      handleTrace(mode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [traceFinished]);

  const resultsActions = {
    onInput: exec.sendInput,
    onEndInput: exec.endInput,
    onRun: handleRun,
    onAskFix: askToFixRun,
    onStop: IS_LOCAL || inCowork ? () => exec.stop() : null,
    onInstallModule: IS_LOCAL ? (module) => setEnvDialog({ tab: 'packages', focusModule: module }) : null,
    onGoToLine: (path, line) => {
      ws.openFile(path);
      setReviewingId(null);
      setRevealRequest({ path, line, key: Date.now() });
      setFlash({ path, lines: [line], key: Date.now() });
    },
    // A traceback's File "…", line N in the output: the project file it is
    // (paths there are absolute: the project folder or a shared project's
    // working copy on this computer), or null for library code.
    frameFile: (absolute) => {
      const given = absolute.replace(/\\/g, '/').toLowerCase();
      const found = ws.fileOrder
        .filter((p) => given === p.toLowerCase() || given.endsWith(`/${p.toLowerCase()}`))
        .sort((a, b) => b.length - a.length)[0];
      return found || null;
    },
    onResetFile: resetFile,
    isCodeCurrent: (run) => shortHash(ws.files[run.path] ?? '') === run.snapshotHash,
    onOpenRunFile: (run) => {
      setReviewingId(null);
      openFile(run.path);
    },
    // From a chart to the lines that draw it, in the file as it is now.
    onShowFigureCode: (run, index) => {
      const text = ws.files[run.path] ?? '';
      const range = figureLines(text, index);
      setReviewingId(null);
      openFile(run.path);
      if (!range) {
        notify(`${run.path} no longer has the code for this chart.`);
        return;
      }
      const lines = [];
      for (let l = range.start; l <= range.end; l++) lines.push(l);
      setRevealRequest({ path: run.path, line: range.start, key: Date.now() });
      setFlash({ path: run.path, lines, key: Date.now() });
      if (shortHash(text) !== run.snapshotHash) notify(`${run.path} has changed since run #${run.number}. Showing the current code.`);
    },
    onDismissNotice: () => exec.setNotice(null),
    onExpand: (a, b) => setExpanded({ a, b }),
    onAskModify: askToModifyChart,
    onSelectRun: (id) => {
      exec.setSelectedRunId(id);
      setResultsTab('Output');
    },
  };

  /* ---------- reset ---------- */

  const resetDemo = () => {
    exec.reset();
    assistant.reset();
    ws.reset();
    resetPrefs();
    setResultsOpen(false);
    setResultsTab('Output');
    setReviewingId(null);
    setExpanded(null);
    setNewCharts(false);
    setSidebarOverlay(false);
    setAssistantOverlay(false);
    setConfirmReset(false);
    clearToasts();
    notify('Demo reset. The sample project is restored.');
  };

  const composerSuggestions = assistant.draftContext.some((c) => c.type === 'chart') ? [DEMO_PROMPTS.sameChart] : [];

  // Cowork: who is here and where. Teammates aren't shown while reconnecting.
  const offline = cowork.sync === 'reconnecting';
  const peers = inCowork && !offline ? cowork.presence : [];
  const cursorOf = (p) => ({ id: p.person, name: p.name, hue: p.hue, path: p.path, step: p.step });
  const remoteCursors = peers.filter((p) => !p.cell).map(cursorOf);
  const notebookPresence = {};
  peers.filter((p) => p.cell && p.path === ws.activePath).forEach((p) => (notebookPresence[p.cell] ||= []).push(cursorOf(p)));
  const filePresence = {};
  peers.forEach((p) => (filePresence[p.path] ||= []).push(cursorOf(p)));
  // You first, then everyone else in the project.
  const peopleEntries = inCowork
    ? [...cowork.project.members].sort((a, b) => (b.id === cowork.viewer.id) - (a.id === cowork.viewer.id)).map((m) => {
        const here = cowork.presence.find((p) => p.person === m.id);
        return { person: cowork.people[m.id], you: m.id === cowork.viewer.id, online: m.id === cowork.viewer.id || !!here, where: offline ? null : here?.path };
      })
    : [];
  const openShare = () => {
    setShareOpen(true);
    cowork.refreshPeople?.(); // live: who joined since the project was opened
  };
  // You, just joined: your avatar arrives in the people list.
  const arrivingId = inCowork && cowork.arrival?.project === cowork.project.id ? cowork.arrival.person : null;
  const coworkControls = inCowork && (
    <>
      <AvatarStack entries={peopleEntries} onClick={openShare} offline={offline} arrivingId={arrivingId} />
      <SyncStatus sync={cowork.sync} />
      {cowork.live && <LiveStatus state={cowork.presenceState} reason={cowork.presenceReason} />}
      {cowork.live && <BackupsButton onClick={() => setBackupsOpen(true)} />}
      <ShareButton onClick={openShare} />
      <SettingsButton onClick={() => setSettingsOpen(true)} />
    </>
  );
  // Every file downloads: what the editor holds for it (unsaved edits too), else
  // its bytes from the project (images, databases). In a shared project,
  // everyone renames too; owners remove.
  const saveFileCopy = async (path, name = fileName(path)) => {
    const raw = !inCowork && backend?.readRaw ? (p) => backend.readRaw(p) : null;
    saveBlob(name, await fileBlob(path, { text: ws.files?.[path], readRaw: raw }));
  };
  // Several files as one .zip: as the editor holds them, or their bytes.
  const MAX_ZIP_BYTES = 300 * 1024 * 1024;
  const saveZip = async (paths, name) => {
    const raw = !inCowork && backend?.readRaw;
    const entries = [];
    const skipped = [];
    let total = 0;
    for (const path of paths) {
      let data = ws.files?.[path];
      if (typeof data !== 'string') {
        const bytes = raw ? await backend.readRaw(path) : null;
        if (!bytes) {
          skipped.push(path);
          continue;
        }
        data = new Uint8Array(bytes);
      }
      total += typeof data === 'string' ? data.length : data.byteLength;
      if (total > MAX_ZIP_BYTES) throw new Error('That is more than 300 MB: choose fewer files.');
      entries.push({ name: path, data });
    }
    if (!entries.length) throw new Error('None of those files could be read.');
    const zipped = zipName(name, projectName);
    saveBlob(zipped, await makeZip(entries));
    if (skipped.length) notify(`Left out of ${zipped}: ${skipped.join(', ')} (couldn’t be read).`);
    return { name: zipped, count: entries.length, skipped };
  };
  const downloadFile = async (path) => {
    try {
      await saveFileCopy(path);
    } catch (e) {
      notify(`Couldn't download ${path}: ${e.message}`);
    }
  };
  const fileActions = inCowork
    ? {
        onDownload: downloadFile,
        canRemove: cowork.can(cowork.project, 'removeFiles'),
        onRename: (path) => setRenaming(path),
        onRemove: (path) => setRemoving(path),
      }
    : { onDownload: downloadFile };
  const inertProps = (hidden) => (hidden ? { inert: '', 'aria-hidden': true } : {});

  return (
    <RunModeContext.Provider value={inCowork ? (cowork.live ? COWORK_LIVE_RUN_MODE : COWORK_RUN_MODE) : DEMO_RUN_MODE}>
    <CursorReportContext.Provider value={inCowork && cowork.live ? cowork.reportCursor : null}>
    <LiveTextContext.Provider value={inCowork && cowork.live ? cowork.liveText || null : null}>
    <div className={`app ${inCowork || onSharedHome ? 'is-cowork' : ''}`}>
      <Toolbar
        titleSlot={
          inCowork || onSharedHome ? (
            <CoworkTitle cowork={cowork}>{inCowork && <span className="cowork-inline">{coworkControls}</span>}</CoworkTitle>
          ) : undefined
        }
        beforeRun={
          inCowork && !cowork.live ? (
            <span className="toolbar-device">
              <DeviceChip />
            </span>
          ) : liveShared ? (
            <span className="toolbar-device shared-python" data-tooltip="Shared projects run here, with this device’s Python. Everyone runs on their own device.">
              <RuntimeStatus
                connection={runtime.connection}
                status={{ python: sharedPython ? { ok: true, ...sharedPython } : runtime.status?.python }}
                error={runtime.error}
                onOpenEnv={(tab) => setEnvDialog({ tab, scope: 'shared' })}
              />
            </span>
          ) : null
        }
        hideWork={onSharedHome}
        onSharedProjects={onSharedHome || REMOTE ? null : () => cowork.go('home')}
        remote={REMOTE}
        remoteClient={REMOTE ? backend.client : null}
        onConnectSsh={SSH && !inCowork && !onSharedHome ? () => SSH.connect() : null}
        onDisconnectSsh={SSH && REMOTE ? () => SSH.disconnect() : null}
        projectName={projectName}
        modeBadge={IS_LOCAL ? <RuntimeStatus {...runtime} onOpenEnv={(tab) => setEnvDialog({ tab })} /> : <DemoBadge />}
        savesToDisk={IS_LOCAL}
        saveState={saveState}
        run={
          inCowork && !cowork.live
            ? {
                session,
                runTarget: activeNotebook ? ws.activePath : runTarget,
                simple: true,
                blockedReason: runBlocked,
                runTooltip: activeNotebook ? 'Run all cells on this device' : `Run ${runTarget} on this device`,
                onRun: handleRun,
                onStop: exec.stop,
              }
            : sqlMode
            ? {
                session: sql.status === 'running' ? { mode: 'run', path: 'SQL', finished: false } : null,
                runTarget: ws.activePath,
                simple: true,
                runTooltip: 'Run the SQL file, or only the selected part (Ctrl/Cmd+Enter)',
                onRun: handleRun,
                onStop: sql.stop,
              }
            : {
                session,
                runTarget,
                blockedReason: runBlocked,
                traceNote: null,
                onRun: handleRun,
                onStep: () => handleTrace('step'),
                onDebug: () => handleTrace('debug'),
                onStop: exec.stop,
              }
        }
        workspace={IS_LOCAL && !inCowork ? prefs.workspace || 'python' : null}
        onWorkspace={IS_LOCAL && !inCowork ? setWorkspace : null}
        panels={{
          files: { open: sidebarVisible, toggle: toggleFiles },
          results: { open: resultsOpen, toggle: () => setResultsOpen((o) => !o) },
          assistant: { open: assistantVisible, toggle: toggleAssistant, toggleRef: assistantToggleRef },
        }}
        fontSize={prefs.fontSize}
        onFontSize={changeFontSize}
        diffInline={prefs.diffInline}
        onDiffInline={(inline) => update({ diffInline: inline })}
        onReset={IS_LOCAL || inCowork || onSharedHome ? null : () => setConfirmReset(true)}
        onAISettings={IS_LOCAL && !REMOTE ? openAISettings : null}
        onAddFiles={IS_LOCAL && !inCowork ? handleAddFiles : null}
        desktop={{ ...desktop, setMaterial: (m) => desktop.setMaterial(m, { busy: !!exec.session }) }}
        onOpenFolder={
          inCowork || onSharedHome
            ? null
            : IS_IPAD
            ? async () => {
                await ws.flush?.();
                setProjectsOpen(true);
              }
            : DESKTOP
            ? async () => {
                await ws.flush?.(); // save edits before switching projects
                await DESKTOP.openFolder();
              }
            : null
        }
        glass={prefs.glass}
        onGlass={(glass) => update({ glass })}
        frost={prefs.frost}
        onFrost={(frost) => update({ frost })}
        wallpaper={wall.wallpaper}
        onWallpaper={wall.choose}
        onWallpaperFile={wall.pickImage}
        updates={updates.supported ? updates : null}
        onRestartToUpdate={() => restartToUpdate()}
      />
      {updates.banner && (
        <UpdateBanner
          kind={updates.banner}
          state={updates.state}
          onLater={updates.later}
          onDismiss={updates.dismiss}
          onRestart={() => restartToUpdate()}
        />
      )}
      {updates.installing && <UpdatingOverlay name={updates.state?.name || 'Tandem'} version={updates.installing} />}

      {inCowork && (
        // Narrow windows: the project's people, status and Share sit under the toolbar.
        <div className="cowork-strip" role="region" aria-label={`${cowork.project.name}: people and status`}>
          <AvatarStack entries={peopleEntries} onClick={openShare} offline={offline} arrivingId={arrivingId} />
          <SyncStatus sync={cowork.sync} />
          {cowork.live && <LiveStatus state={cowork.presenceState} reason={cowork.presenceReason} />}
          {!cowork.live && <PreviewMenu cowork={cowork} inProject />}
          {!cowork.live && <DeviceChip />}
          {cowork.live && <BackupsButton onClick={() => setBackupsOpen(true)} />}
          <ShareButton onClick={openShare} />
          <SettingsButton onClick={() => setSettingsOpen(true)} />
        </div>
      )}
      {onSharedHome ? (
        <div className="workspace">
          <NavRail shared={{ active: true, onOpen: () => {} }} home />
          <main className="center shared-center">
            {cowork.screen === 'signin' ? (
              <SignInPage cowork={cowork} localName={deviceProjectName} notify={notify} />
            ) : cowork.screen === 'restoring' ? (
              <div className="shared-page">
                <div className="shared-inner">
                  <p className="shared-opening" role="status">
                    <Loader2 size={14} className="spin" aria-hidden="true" /> Signing in…
                  </p>
                </div>
              </div>
            ) : (
              <SharedProjectsPage
                cowork={cowork}
                prepare={(name, then) =>
                  pythonPrep.ensure({ title: `Getting ready for ${name}`, quiet: true, final: then ? { label: `Opening “${name}”`, run: then } : null })
                }
                localName={deviceProjectName}
                onOpenLocal={() => cowork.go('local')}
                onNew={() => setNewSharedOpen(true)}
              />
            )}
          </main>
        </div>
      ) : (
      <div className={`workspace ${entering ? 'cw-enter' : ''}`}>
        <NavRail
          shared={REMOTE ? null : { active: false, onOpen: () => cowork.go('home'), badge: cowork.invitations.length > 0 }}
          filesOpen={sidebarVisible && sidebarView === 'files'}
          onToggleFiles={filesButton}
          searchOpen={sidebarVisible && sidebarView === 'search'}
          onSearch={toggleSearch}
          resultsOpen={resultsOpen}
          resultsTab={resultsTab}
          newCharts={newCharts}
          onResultsView={(tab) => {
            if (resultsOpen && resultsTab === tab) setResultsOpen(false);
            else {
              setResultsTab(tab);
              setResultsOpen(true);
            }
          }}
        />
        <aside
          className={`sidebar ${compact ? 'is-overlay' : ''} ${sidebarVisible ? 'is-open' : 'is-closed'}`}
          style={{ '--w': `${prefs.sidebarWidth}px` }}
          {...inertProps(!sidebarVisible)}
        >
          <div className="sidebar-stack" style={{ '--w': `${prefs.sidebarWidth}px` }}>
          {sqlMode && (
            <DatabasePanel
              sql={sql}
              onNewDatabase={() => setNewFileOpen('database')}
              onOracle={(editing) => setOracleDialog({ editing })}
              onPreview={(table) => {
                sql.preview(table);
                setResultsOpen(true);
              }}
            />
          )}
          {sidebarView === 'search' ? (
            <SearchPanel
              files={ws.files}
              paths={ws.fileOrder}
              search={search}
              onSearch={(patch) => setSearch((q) => ({ ...q, ...patch }))}
              onOpenMatch={openMatch}
              onOpenFile={openFile}
              onClose={() => setSidebarView('files')}
              focusTick={searchTick}
            />
          ) : (
          <FileSidebar
            paths={ws.fileOrder}
            activePath={ws.activePath}
            onOpen={openFile}
            projectName={projectName}
            runCount={exec.runs.length}
            onNewFile={IS_LOCAL || inCowork ? () => setNewFileOpen(sqlMode ? 'sql' : 'python') : null}
            onAddFiles={inCowork ? ws.uploadFiles : IS_LOCAL ? handleAddFiles : null}
            addFilesLabel={inCowork ? 'Upload files…' : null}
            fileActions={fileActions}
            onZip={(picked) => setZipChoice(picked)}
            onSearch={compact ? openSearch : null}
            presence={filePresence}
            projectNav={{ label: 'Shared projects', back: inCowork, onClick: () => cowork.go('home') }}
            footerMeta={inCowork ? `${cowork.project.members.length} people` : null}
          />
          )}
          </div>
        </aside>
        {!compact && sidebarVisible && (
          <Resizer
            orientation="vertical"
            label="Resize files panel"
            value={prefs.sidebarWidth}
            onResize={(start, delta) => setSidebarWidth(start + delta)}
          />
        )}

        <main className="center" ref={centerRef}>
          <EditorPane
            openTabs={ws.openTabs}
            activePath={ws.activePath}
            files={ws.files}
            onSelectTab={ws.openFile}
            onCloseTab={closeTab}
            notebook={activeNotebook}
            onInstallPackage={(name) => setEnvDialog({ tab: 'packages', focusModule: name })}
            onRunShortcut={sqlMode && isSqlFile(ws.activePath) ? (selected) => runSql(selected) : undefined}
            onCaret={(path, text) => {
              caretRef.current = { path, text };
            }}
            remoteCursors={remoteCursors}
            notebookPresence={notebookPresence}
            kernelNote={inCowork ? (cowork.live ? 'this device' : 'this device · preview') : null}
            fileBar={inCowork ? conflictBar(cowork, ws.activePath) : null}
            onOpenDatabase={
              IS_LOCAL && !inCowork
                ? (path) => {
                    setWorkspace('sql');
                    sql.open(path);
                  }
                : null
            }
            onChange={ws.setFile}
            onOpenFile={openFile}
            fontSize={prefs.fontSize}
            diffInline={prefs.diffInline}
            breakpoints={IS_LOCAL ? ws.breakpoints[ws.activePath] || [] : ws.activePath === DEBUG_FILE ? debugBreakpoints : []}
            glyphEnabled={IS_LOCAL ? /\.py$/.test(ws.activePath || '') : ws.activePath === DEBUG_FILE}
            onToggleBreakpoint={toggleBreakpoint}
            execLine={execLine}
            readOnlyMessage={
              traceSession && traceSession.path === ws.activePath
                ? 'Editing is paused while stepping through. Stop to edit.'
                : null
            }
            flash={flash}
            revealRequest={revealRequest}
            review={review}
            reviewHandlers={{
              onAccept: () => accept(reviewingId),
              onReject: () => proposalHandlers.onReject(reviewingId),
              onClose: () => setReviewingId(null),
              onRegenerate: () => proposalHandlers.onRegenerate(reviewingId),
              onDiscard: () => proposalHandlers.onDiscard(reviewingId),
              onStopAndApply: () => proposalHandlers.onStopAndApply(reviewingId),
            }}
            session={session}
            sessionHandlers={{
              onNext: exec.next,
              onStepIn: exec.stepIn,
              onStepOut: exec.stepOut,
              onContinue: () => exec.continueTrace(debugBreakpoints),
              onRestart: () => {
                if (!traceSession) return;
                if (traceSession.real && !traceSession.finished) {
                  // Stop first; the run restarts once Python has ended.
                  restartRef.current = traceSession.mode;
                  exec.stop();
                } else handleTrace(traceSession.mode);
              },
              onStop: exec.stop,
            }}
            notice={exec.notice}
            onResetFile={resetFile}
            onDismissNotice={() => exec.setNotice(null)}
            onAskAI={askAboutSelection}
            onExplain={(sel) =>
              sel &&
              sendPrompt(`Explain ${lineLabel(sel.startLine, sel.endLine).toLowerCase()} of ${sel.path}.`, {
                intent: 'explain',
                context: [selectionChip(sel)],
              })
            }
            onFix={(sel) =>
              sel &&
              sendPrompt(`Fix ${lineLabel(sel.startLine, sel.endLine).toLowerCase()} of ${sel.path}.`, {
                intent: 'fix',
                context: [selectionChip(sel)],
              })
            }
          />
          <div
            className={`results ${resultsOpen ? 'is-open' : 'is-closed'}`}
            style={{ '--h': `${prefs.resultsHeight}px` }}
            {...inertProps(!resultsOpen)}
          >
            {resultsOpen && (
              <Resizer
                orientation="horizontal"
                label="Resize results panel"
                value={prefs.resultsHeight}
                onResize={(start, delta) =>
                  setResultsHeight(start - delta, (centerRef.current?.clientHeight || 600) - 180)
                }
              />
            )}
            {sqlMode ? (
              <SqlResults sql={sql} onClose={() => setResultsOpen(false)} onRerun={(text) => sql.run(text)} notify={notify} />
            ) : (
            <ResultsPanel
              tab={resultsTab}
              onTab={setResultsTab}
              terminalBackend={terminalBackend}
              terminalScope={inCowork ? cowork.project.id : 'device'}
              session={session}
              traceView={traceView}
              notice={exec.notice}
              runs={exec.runs}
              run={selectedRun}
              runTarget={runTarget}
              newCharts={newCharts}
              actions={resultsActions}
              onClose={() => setResultsOpen(false)}
            />
            )}
          </div>
        </main>

        {!narrow && assistantVisible && (
          <Resizer
            orientation="vertical"
            label="Resize assistant panel"
            value={prefs.assistantWidth}
            onResize={(start, delta) => setAssistantWidth(start - delta)}
          />
        )}
        <aside
          className={`assistant ${narrow ? 'is-overlay' : ''} ${assistantVisible ? 'is-open' : 'is-closed'}`}
          style={{ '--w': `${prefs.assistantWidth}px` }}
          {...inertProps(!assistantVisible)}
        >
          <AssistantPanel
            messages={assistant.messages}
            busy={assistant.busy}
            proposalView={proposalView}
            handlers={proposalHandlers}
            draftContext={assistant.draftContext}
            onRemoveContext={assistant.removeContext}
            onSend={(text) => sendPrompt(text)}
            onCancel={assistant.cancel}
            onSuggestion={(text) => sendPrompt(text)}
            onAction={(action) =>
              action.type === 'reset-file' ? resetFile(action.path) : action.type === 'open-ai-settings' && openAISettings()
            }
            aiModel={assistantModel}
            aiMode={prefs.aiMode || 'ask'}
            onAIMode={IS_LOCAL ? setAIMode : null}
            actionHandlers={IS_LOCAL ? aiActions : null}
            onRetry={(r) => sendPrompt(r.prompt, { intent: r.intent, context: r.context })}
            onAttach={canAttach ? attachFiles : null}
            onAttachPath={canAttach ? attachPath : null}
            attaching={attaching}
            composerRef={composerRef}
            onClose={closeAssistant}
            onConnectAI={IS_LOCAL && !REMOTE ? openAISettings : null}
            composerSuggestions={composerSuggestions}
            onGoToCode={(chip) => {
              ws.openFile(chip.path);
              setReviewingId(null);
              const lines = [];
              for (let l = chip.startLine; l <= chip.endLine; l++) lines.push(l);
              setRevealRequest({ path: chip.path, line: chip.startLine, key: Date.now() });
              setFlash({ path: chip.path, lines, key: Date.now() });
            }}
            onShowResults={(tab) => {
              setResultsTab(tab);
              setResultsOpen(true);
            }}
            project={{
              name: projectName,
              files: IS_LOCAL || inCowork ? ws.fileOrder : null,
              activePath: ws.activePath,
              activeLines: ws.activePath ? (ws.files[ws.activePath] || '').split('\n').length : 0,
              dataset: datasetStats(ws.files[DATA_FILE]),
              lastRun: exec.runs.at(-1) || null,
            }}
          />
        </aside>

        {((compact && sidebarOverlay) || (narrow && assistantOverlay)) && (
          <div
            className="scrim"
            aria-hidden="true"
            onPointerDown={() => {
              setSidebarOverlay(false);
              setAssistantOverlay(false);
            }}
          />
        )}
      </div>
      )}

      <Toasts toasts={toasts} dismiss={dismiss} />
      <TooltipLayer />

      {expanded && exec.runs.length > 0 && (
        <ResultsDialog
          runs={exec.runs}
          initialA={expanded.a}
          initialB={expanded.b}
          onClose={() => setExpanded(null)}
          onAskModify={askToModifyChart}
        />
      )}

      {projectsOpen && <ProjectsDialog backend={backend} onClose={() => setProjectsOpen(false)} />}

      {backupsOpen && inCowork && cowork.live && (
        <VersionsDialog
          versions={versions}
          project={cowork.project}
          isOwner={cowork.roleIn(cowork.project) === 'owner'}
          me={cowork.viewer?.id}
          files={ws.files}
          notify={notify}
          onClose={() => setBackupsOpen(false)}
        />
      )}
      {aiChoiceOpen && share && (
        <AIChoiceDialog
          share={share}
          projectName={projectName}
          usingShared={sharedAI.usesShared(!!aiActive)}
          ownAI={aiActive}
          onUseShared={() => {
            sharedAI.choose('shared');
            setAIChoiceOpen(false);
            notify(`${projectName} uses the shared AI on this device.`);
          }}
          onUseOwn={() => {
            sharedAI.choose('own');
            setAIChoiceOpen(false);
            setAISettingsOpen(true);
          }}
          onClose={() => setAIChoiceOpen(false)}
        />
      )}
      {aiSettingsOpen && (
        <AISettingsDialog
          backend={backend}
          onClose={() => {
            setAISettingsOpen(false);
            refreshAI();
          }}
          onSaved={(message) => notify(message)}
        />
      )}

      {envDialog && backend && (
        <EnvironmentDialog
          backend={envDialog.scope === 'shared' ? backend.forScope('shared', coworkProjectId) : backend}
          initialTab={envDialog.tab}
          focusModule={envDialog.focusModule}
          runActive={!!exec.session && !exec.session.finished}
          onClose={() => setEnvDialog(null)}
          onChanged={() => {
            runtime.refresh();
            setSharedEnvTick((n) => n + 1);
          }}
          onSetUpEverywhere={
            envDialog.scope === 'shared' || REMOTE || IPAD_SHELL || !IS_LOCAL
              ? null
              : () =>
                  everywherePrep.ensure({
                    title: 'Setting up Python for all projects',
                    ownEnv: true,
                    note: {
                      text: 'One environment, made once: every project without its own runs with it.',
                      done: 'Projects without an environment of their own now run with it.',
                    },
                  })
          }
        />
      )}
      {oracleDialog && (
        <OracleDialog
          sql={sql}
          editing={oracleDialog.editing}
          onClose={() => setOracleDialog(null)}
          onConnected={(connection, { remembered }) => {
            setOracleDialog(null);
            sql.open(`oracle:${connection.id}`);
            notify(
              remembered
                ? `Connected to ${connection.name}`
                : `Connected to ${connection.name}. This computer can’t encrypt the password, so Tandem forgets it when it closes.`
            );
          }}
        />
      )}
      {quickOpen && <QuickOpen paths={ws.fileOrder} onOpen={(path) => openFile(path)} onClose={() => setQuickOpen(false)} />}
      {newFileOpen && (
        <NewFileDialog
          existing={ws.fileOrder}
          initialType={newFileOpen}
          onClose={() => setNewFileOpen(null)}
          onCreate={async (path, { text, type }) => {
            if (type === 'database' && inCowork) {
              notify('SQLite databases aren’t part of the Cowork preview yet.');
              return;
            }
            if (type === 'database') {
              // A SQLite database: a real (empty) database file, opened in the SQL workspace.
              await sql.create(path);
              setWorkspace('sql');
            } else {
              await ws.createFile(path, text);
              notify(`Created ${path}`);
            }
            setNewFileOpen(null);
          }}
        />
      )}

      {shareOpen && inCowork && (
        <ShareDialog cowork={cowork} project={cowork.project} presence={cowork.presence} onClose={() => setShareOpen(false)} notify={notify} sharedAI={sharedAI} />
      )}
      {settingsOpen && inCowork && (
        <ProjectSettingsDialog cowork={cowork} project={cowork.project} onClose={() => setSettingsOpen(false)} notify={notify} />
      )}
      {renaming && inCowork && (
        <RenameFileDialog
          path={renaming}
          onClose={() => setRenaming(null)}
          onRename={async (to) => {
            const from = renaming;
            const problem = await ws.renameFile(from, to);
            if (!problem && to.trim() !== from) {
              if (isNotebook(from)) closeNotebookSession(notebookKey(from));
              notify(`Renamed ${from} to ${to.trim()}.`);
            }
            return problem;
          }}
        />
      )}
      {removing && inCowork && (
        <RemoveFileDialog
          path={removing}
          projectName={cowork.project.name}
          onClose={() => setRemoving(null)}
          onRemove={() => {
            if (isNotebook(removing)) closeNotebookSession(notebookKey(removing));
            ws.removeFile(removing);
          }}
        />
      )}
      {newSharedOpen && (
        <NewSharedProjectDialog
          existing={cowork.projects}
          onClose={() => setNewSharedOpen(false)}
          startsEmpty={!!cowork.live}
          onCreate={async (name) => {
            setNewSharedOpen(false);
            // Get this computer ready (once), then create the project.
            let id = null;
            const ok = await pythonPrep.ensure({
              title: `Setting up ${name}`,
              final: {
                label: `Creating “${name}”`,
                run: async () => {
                  id = await cowork.createProject(name);
                  return !!id;
                },
                failed: 'The project couldn’t be created. Try again.',
              },
            });
            if (ok && id) notify(`Created ${name}. Invite people from Share.`);
          }}
        />
      )}

      <PreparePythonDialog prep={pythonPrep.state} onRetry={pythonPrep.retry} onSkip={pythonPrep.skip} onCancel={pythonPrep.cancel} />
      <PreparePythonDialog prep={everywherePrep.state} onRetry={everywherePrep.retry} onSkip={everywherePrep.skip} onCancel={everywherePrep.cancel} />

      {trustAsk && (
        <Dialog title="Run shared code on this device" onClose={() => answerTrust(false)} className="dialog-confirm">
          <h2 className="dialog-title">Run code from {trustAsk.project.name}?</h2>
          <p className="dialog-text">
            Code in {trustAsk.project.name} runs on this device with your permissions. Run it only if you trust its members.
          </p>
          <p className="dialog-text">Tandem asks once for each shared project on this device.</p>
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={() => answerTrust(false)} data-autofocus>
              Don’t run
            </button>
            <button type="button" className="btn btn-primary" onClick={() => answerTrust(true)}>
              Run on this device
            </button>
          </div>
        </Dialog>
      )}

      {updateConfirm && (
        <Dialog title="Restart to update" onClose={() => setUpdateConfirm(null)} className="dialog-confirm">
          <h2 className="dialog-title">Restart to update now?</h2>
          {updateConfirm.map((r) => (
            <p key={r} className="dialog-text">
              {r}
            </p>
          ))}
          <p className="dialog-text">Choose Later to keep working; the update installs when you quit Tandem.</p>
          <div className="dialog-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setUpdateConfirm(null);
                updates.later();
              }}
              data-autofocus
            >
              Later
            </button>
            <button type="button" className="btn btn-primary" onClick={() => restartToUpdate(true)}>
              Restart anyway
            </button>
          </div>
        </Dialog>
      )}

      {zipChoice && (
        <ZipDialog paths={ws.fileOrder} initial={zipChoice} projectName={projectName} onDownload={saveZip} onClose={() => setZipChoice(null)} />
      )}

      {confirmReset && (
        <Dialog title="Reset demo" onClose={() => setConfirmReset(false)} className="dialog-confirm">
          <h2 className="dialog-title">Reset the demo?</h2>
          <p className="dialog-text">
            This restores the sample files and clears the conversation, runs, and layout settings saved in this
            browser.
          </p>
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmReset(false)} data-autofocus>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={resetDemo}>
              Reset demo
            </button>
          </div>
        </Dialog>
      )}
    </div>
    </LiveTextContext.Provider>
    </CursorReportContext.Provider>
    </RunModeContext.Provider>
  );
}
