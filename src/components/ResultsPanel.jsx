import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { REMOTE } from '../runtime/config.js';
import { importKey } from '../runtime/ipad/packages.js';
import { X, Play, Loader2, AlertCircle, RotateCcw, MessageSquarePlus, Wrench, Maximize2, ArrowRight, Info, GitCompare, Code2, ChevronRight, Package, Square } from 'lucide-react';
import IconButton from './IconButton.jsx';
import FigureView from './FigureView.jsx';
import { MetricsList, ModelHeading } from './MetricsTable.jsx';
import { RunStatus, runTitle, formatTime, formatDuration } from './runFormat.jsx';
import { useRunMode } from '../lib/runMode.js';

const version = (run) => (run.versionLabel ? ` · ${run.versionLabel}` : '');

const TABS = ['Output', 'Variables', 'Charts', 'Runs'];
const loadTerminal = () => import('./TerminalView.jsx');
const TerminalView = lazy(loadTerminal);
// On an SSH server, the terminal's code is loaded ahead (it comes from the
// app, but a slow connection can keep the page's requests busy): opening
// the Terminal then waits only for the server.
if (REMOTE) setTimeout(loadTerminal, 2000);

function Empty({ title, text, children }) {
  return (
    <div className="results-empty">
      <p className="empty-title">{title}</p>
      {text && <p className="empty-text">{text}</p>}
      {children}
    </div>
  );
}

// The run's file is a link back to the code. If the file has changed since
// the run, say so: the output belongs to the earlier version.
function RunFile({ run, actions }) {
  const current = actions.isCodeCurrent(run);
  return (
    <>
      <button type="button" className="run-file-link" onClick={() => actions.onOpenRunFile(run)} title={`Open ${run.path}`}>
        {run.path}
      </button>
      {!current && (
        <span className="run-meta-note" data-tooltip="The output below came from the earlier version of the file.">
          edited since this run
        </span>
      )}
    </>
  );
}

function RunMeta({ run, actions }) {
  const mode = useRunMode();
  return (
    <div className="run-meta">
      <span className="run-meta-title">
        Run #{run.number} · <RunFile run={run} actions={actions} />
      </span>
      <span className="run-meta-detail" data-tooltip="Fingerprint of the code this run used. Later edits don't change it.">
        snapshot {run.snapshotHash}
        {version(run)}
      </span>
      <RunStatus status={run.status} />
      <span className="run-meta-detail">
        {formatDuration(run.durationMs)}
        {mode.real ? (run.exitCode != null ? ` · exit code ${run.exitCode}` : '') : ' (simulated)'}
        {mode.real && mode.sample}
      </span>
    </div>
  );
}

// A traceback is mostly context; only its last line (the error itself) is red.
const FRAME_LINE = /^(\s*File ")(.+?)(", line )(\d+)(.*)$/;

// A traceback line (File "…", line N) of a project file: a link to that line.
function FrameLink({ text, actions }) {
  const m = FRAME_LINE.exec(text);
  const path = m && actions?.frameFile?.(m[2]);
  if (!path) return text || ' ';
  const line = Number(m[4]);
  return (
    <>
      {m[1]}
      <button type="button" className="frame-link" onClick={() => actions.onGoToLine(path, line)} data-tooltip={`Go to ${path}, line ${line}`}>
        {m[2]}
        {m[3]}
        {m[4]}
      </button>
      {m[5]}
    </>
  );
}

function OutputLines({ lines, partial = '', dropped = 0, actions = null }) {
  const lastErr = lines.map((l) => l.kind).lastIndexOf('err');
  return (
    <pre className="output-lines">
      {dropped > 0 && (
        <div className="line-dropped">
          … {dropped.toLocaleString()} earlier line{dropped === 1 ? '' : 's'} not shown (the last {lines.length.toLocaleString()} are kept)
        </div>
      )}
      {lines.map((l, i) => (
        <div key={i} className={l.kind === 'err' ? (i === lastErr ? 'line-err line-err-final' : 'line-err') : l.kind === 'note' ? 'line-note' : undefined}>
          {l.typed != null ? (
            <>
              {l.text.slice(0, l.text.length - l.typed.length)}
              <span className="line-typed">{l.typed}</span>
            </>
          ) : l.kind === 'err' && actions ? (
            <FrameLink text={l.text} actions={actions} />
          ) : (
            l.text || ' '
          )}
        </div>
      ))}
      {partial && <div className="line-partial">{partial}</div>}
    </pre>
  );
}

// What the person types goes to the program's input() (its standard input).
function InputBox({ prompt, onInput, onEndInput }) {
  const [text, setText] = useState('');
  const ref = useRef(null);
  // A prompt without a newline usually means input() is waiting.
  useEffect(() => {
    if (prompt) ref.current?.focus({ preventScroll: true });
  }, [prompt]);
  return (
    <form
      className="run-input"
      onSubmit={(e) => {
        e.preventDefault();
        onInput(text);
        setText('');
      }}
    >
      <ChevronRight size={14} aria-hidden="true" className="run-input-icon" />
      <input
        ref={ref}
        className="run-input-field mono"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={prompt ? 'Type your answer and press Enter' : 'Input for the program (press Enter to send)'}
        aria-label="Input for the program"
        spellCheck={false}
        autoComplete="off"
      />
      <button type="button" className="btn btn-ghost btn-sm" onClick={onEndInput} data-tooltip="Send end of input (EOF), like Ctrl+D">
        End input
      </button>
    </form>
  );
}

function NoticeCallout({ notice, onResetFile, onDismiss }) {
  return (
    <div className="callout callout-warning" role="status">
      <Info size={16} aria-hidden="true" />
      <div className="callout-body">
        <p className="callout-title">{notice.title}</p>
        <p>{notice.detail}</p>
        <div className="callout-actions">
          {notice.resetPath && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onResetFile(notice.resetPath)}>
              <RotateCcw size={16} aria-hidden="true" /> Reset {notice.resetPath.split('/').pop()} to sample
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}

function OutputView({ session, traceView, notice, run, runTarget, actions }) {
  const mode = useRunMode();
  if (session?.real && !session.finished) {
    const paused = session.paused && !session.running;
    const title = session.mode === 'run' ? `Running ${session.path}` : session.path;
    return (
      <div className="results-scroll">
        <div className="run-meta">
          <span className="run-meta-title">{title}</span>
          {paused ? (
            <span className="run-meta-detail">
              Paused at {session.paused.path}:{session.paused.line}
            </span>
          ) : (
            <span className="run-state status-running">
              <Loader2 size={16} className="spin" aria-hidden="true" /> Running
            </span>
          )}
          {actions.onStop && (
            <button
              type="button"
              className={`btn btn-sm push-right ${session.stopping ? 'btn-danger' : 'btn-secondary'}`}
              onClick={() => actions.onStop()}
              data-tooltip={session.stopping ? 'End it now' : 'Stop (Ctrl+F2 or Ctrl+.); press again to force'}
            >
              <Square size={12} fill="currentColor" aria-hidden="true" /> {session.stopping ? 'Force stop' : 'Stop'}
            </button>
          )}
        </div>
        <OutputLines lines={session.output} partial={session.partial} dropped={session.dropped} actions={actions} />
        {!paused && <InputBox prompt={session.partial} onInput={actions.onInput} onEndInput={actions.onEndInput} />}
      </div>
    );
  }
  if (session?.mode === 'run') {
    return (
      <div className="results-scroll">
        <div className="run-meta">
          <span className="run-meta-title">Running {session.path}</span>
          <span className="run-state status-running">
            <Loader2 size={16} className="spin" aria-hidden="true" /> {mode.running}
          </span>
        </div>
        <OutputLines lines={session.output} />
      </div>
    );
  }
  if (traceView) {
    return (
      <div className="results-scroll">
        <div className="run-meta">
          <span className="run-meta-title">{session.path}</span>
          <span className="run-meta-detail">
            {traceView.finished ? 'Finished' : 'Paused'}
            {traceView.real ? ' · full results in Runs' : ' · simulated trace'}
          </span>
        </div>
        {traceView.output.length ? (
          <OutputLines lines={traceView.output.map((text) => ({ text }))} />
        ) : (
          <p className="muted-text pad">{traceView.real ? 'No output.' : 'No output yet. The print calls are at lines 19–20.'}</p>
        )}
      </div>
    );
  }
  return (
    <div className="results-scroll">
      {notice && <NoticeCallout notice={notice} onResetFile={actions.onResetFile} onDismiss={actions.onDismissNotice} />}
      {notice ? (
        run && <p className="muted-text pad">Earlier results are kept in the Runs tab.</p>
      ) : run ? (
        <>
          <RunMeta run={run} actions={actions} />
          {run.error && (
            <div className="callout callout-error" role="alert">
              <AlertCircle size={16} aria-hidden="true" />
              <div className="callout-body">
                <p className="callout-title">
                  {run.error.type}
                  {run.error.path ? ` in ${run.error.path}, line ${run.error.line}` : ''}
                </p>
                <p>{run.error.explanation}</p>
                {misspeltModule(run.error) && (
                  <p className="callout-hint">
                    {misspeltModule(run.error).parent} is installed, but it has no module {misspeltModule(run.error).name}: check the spelling.
                    Installing won’t help.
                  </p>
                )}
                {(run.error.path || (missingModule(run.error) && actions.onInstallModule)) && (
                  <div className="callout-actions">
                    {missingModule(run.error) && actions.onInstallModule && (
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => actions.onInstallModule(missingModule(run.error))}>
                        <Package size={16} aria-hidden="true" /> Install {missingModule(run.error)}…
                      </button>
                    )}
                    {run.error.path && (
                      <>
                        <button
                          type="button"
                          className={`btn ${missingModule(run.error) && actions.onInstallModule ? 'btn-secondary' : 'btn-primary'} btn-sm`}
                          onClick={() => actions.onAskFix(run)}
                        >
                          <Wrench size={16} aria-hidden="true" /> Ask AI to fix
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => actions.onGoToLine(run.error.path, run.error.line)}
                        >
                          Go to line {run.error.line}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
          {run.status === 'stopped' && (
            <p className="muted-text pad">Stopped before finishing. Output above is partial.</p>
          )}
          <OutputLines lines={run.output} dropped={run.droppedLines} actions={actions} />
        </>
      ) : (
        <Empty title="No output yet" text={`Run ${runTarget} to see its output here.`}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={actions.onRun}>
            <Play size={16} fill="currentColor" aria-hidden="true" /> Run {runTarget}
          </button>
        </Empty>
      )}
    </div>
  );
}

function VariableTable({ variables, changed = [], stepKey }) {
  return (
    <table className="var-table">
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col">Type</th>
          <th scope="col">Value</th>
        </tr>
      </thead>
      <tbody>
        {variables.map((v) => {
          const isChanged = changed.includes(v.name);
          return (
            <tr key={isChanged ? `${v.name}-${stepKey}` : v.name} className={isChanged ? 'is-changed' : undefined}>
              <td className="var-name">
                {v.name}
                {isChanged && <span className="changed-mark">changed</span>}
              </td>
              <td className="var-type">{v.type}</td>
              <td className="var-value">{v.value}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function VariablesView({ traceView, run, actions }) {
  const mode = useRunMode();
  // A finished real session: the run record has the final variables.
  if (traceView?.real && traceView.finished && run) traceView = null;
  if (traceView?.real && !traceView.line) {
    return (
      <div className="results-scroll">
        <div className="run-meta">
          <span className="run-meta-title">Running</span>
          <span className="run-state status-running">
            <Loader2 size={16} className="spin" aria-hidden="true" /> Variables appear when the program pauses
          </span>
        </div>
      </div>
    );
  }
  if (traceView) {
    return (
      <div className="results-scroll">
        <div className="run-meta">
          <span className="run-meta-title">
            {traceView.finished ? 'Variables at the end' : `Before line ${traceView.line} runs`}
          </span>
          <span className="run-meta-detail">
            {traceView.real
              ? traceView.stack?.length
                ? `Call stack: ${traceView.stack.map((f) => `${f.function === '<module>' ? f.path : `${f.function}()`}:${f.line}`).join(' ← ')}`
                : traceView.path
              : 'simulated trace of price_stats.py'}
          </span>
        </div>
        {traceView.locals && (
          <div className="var-group">
            <div className="var-group-title">Locals · {traceView.scope}</div>
            <VariableTable variables={traceView.locals} changed={traceView.changed} stepKey={traceView.stepKey} />
          </div>
        )}
        <div className="var-group">
          <div className="var-group-title">Globals</div>
          {traceView.globals.length ? (
            <VariableTable variables={traceView.globals} changed={traceView.changed} stepKey={traceView.stepKey} />
          ) : (
            <p className="muted-text pad">No variables yet.</p>
          )}
        </div>
      </div>
    );
  }
  if (!run) {
    return <Empty title="No variables yet" text="Variables appear after a run, or while stepping through code." />;
  }
  return (
    <div className="results-scroll">
      <div className="run-meta">
        <span className="run-meta-title">Variables at the end of run #{run.number}</span>
        <span className="run-meta-detail">
          <RunFile run={run} actions={actions} />
          {mode.sample}
        </span>
      </div>
      {run.variables.length ? (
        <VariableTable variables={run.variables} />
      ) : (
        <p className="muted-text pad">This run stopped before any variables were recorded.</p>
      )}
    </div>
  );
}

// The figure fills the panel; its controls live in the results header
// (see ChartControls) so there is one row of chrome, not two.
function ChartsView({ run, figure }) {
  if (!run) return <Empty title="No charts yet" text="Charts appear here when a run creates plots." />;
  if (!figure) {
    return (
      <Empty
        title={`Run #${run.number} didn’t create any charts`}
        text={run.path === 'main.py' ? undefined : 'Run main.py to see its charts.'}
      />
    );
  }
  return (
    <div className="charts-body">
      <FigureView figure={figure} />
      {run.metrics && (
        <aside className="charts-metrics" aria-label="Metrics">
          <MetricsList metrics={run.metrics} />
        </aside>
      )}
    </div>
  );
}

function ChartControls({ run, runs, figure, index, onIndex, actions }) {
  const mode = useRunMode();
  const others = runs.filter((r) => r.id !== run.id && r.figures.length > 0);
  return (
    <div className="results-actions">
      <span className="results-run-label" data-tooltip={`${figure.title}${mode.sample}`}>
        Run #{run.number}
      </span>
      {run.figures.length > 1 && (
        <div className="segmented" role="tablist" aria-label="Figures">
          {run.figures.map((f, i) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={i === index}
              className={i === index ? 'is-active' : ''}
              onClick={() => onIndex(i)}
              data-tooltip={f.title}
            >
              {i + 1}
            </button>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <label className="compare-select" data-tooltip="Compare with another run">
          <GitCompare size={16} aria-hidden="true" />
          <select
            value=""
            onChange={(e) => e.target.value && actions.onExpand(run.id, e.target.value)}
            aria-label="Compare with another run"
          >
            <option value="">Compare with…</option>
            {others.map((r) => (
              <option key={r.id} value={r.id}>
                Run #{r.number}
                {version(r)}
              </option>
            ))}
          </select>
        </label>
      )}
      <IconButton icon={Code2} label="Show the code for this chart" onClick={() => actions.onShowFigureCode(run, index)} />
      <IconButton icon={MessageSquarePlus} label="Ask AI to modify this chart" onClick={() => actions.onAskModify(run, figure)} />
      <IconButton icon={Maximize2} label="Expand results" onClick={() => actions.onExpand(run.id, null)} />
    </div>
  );
}

// R² per model for one run, with the chart marks, so runs compare at a glance.
function RunScores({ metrics }) {
  const models = Object.entries(metrics || {}).filter(([, m]) => m?.r2 != null);
  if (!models.length) return <span className="muted-text">—</span>;
  return (
    <span className="run-scores">
      {models.map(([name, m]) => (
        <span key={name} className="run-score" title={`${name}: R² ${m.r2.toFixed(3)}`}>
          <ModelHeading model={name} /> <span className="run-score-value">{m.r2.toFixed(3)}</span>
        </span>
      ))}
    </span>
  );
}

function RunsView({ runs, selectedRunId, onSelect, onCompare }) {
  const [picked, setPicked] = useState([]);
  if (!runs.length) return <Empty title="No runs yet" text="Each run is recorded with its code snapshot and results." />;
  const toggle = (id) =>
    setPicked((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id].slice(-2)));
  return (
    <div className="results-scroll">
      <div className="runs-toolbar">
        <span className="muted-text">Select two runs to compare them.</span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={picked.length !== 2}
          onClick={() => onCompare(picked[0], picked[1])}
        >
          <GitCompare size={16} aria-hidden="true" /> Compare
        </button>
      </div>
      <table className="runs-table">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Compare</span>
            </th>
            <th scope="col">Run</th>
            <th scope="col">Code snapshot</th>
            <th scope="col">Status</th>
            <th scope="col" className="num">
              R² <span className="th-hint">on test data</span>
            </th>
            <th scope="col">Time</th>
            <th scope="col">
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {[...runs].reverse().map((run) => (
            <tr key={run.id} className={run.id === selectedRunId ? 'is-selected' : undefined}>
              <td>
                <input
                  type="checkbox"
                  checked={picked.includes(run.id)}
                  onChange={() => toggle(run.id)}
                  aria-label={`Select run #${run.number} to compare`}
                />
              </td>
              <td className="run-cell-title">{runTitle(run)}</td>
              <td className="muted-text">
                <code>{run.snapshotHash}</code>
                {version(run)}
              </td>
              <td>
                <RunStatus status={run.status} />
              </td>
              <td className="num">
                <RunScores metrics={run.metrics} />
              </td>
              <td className="muted-text">{formatTime(run.createdAt)}</td>
              <td>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSelect(run.id)}>
                  {run.id === selectedRunId ? 'Showing' : 'Show'} <ArrowRight size={16} aria-hidden="true" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


// The module to install for a ModuleNotFoundError, when installing helps.
// "No module named 'sklearn.dataset'": Python imports sklearn first, so
// sklearn is there and the name after it is wrong (misspeltModule):
// nothing to install. Namespaces whose parts come from different packages
// (google.protobuf) aside.
function missingModule(error) {
  if (error?.type !== 'ModuleNotFoundError') return null;
  const match = /No module named '([^']+)'/.exec(error.message || '');
  if (!match) return null;
  const name = match[1];
  if (!name.includes('.')) return name;
  const key = importKey(name);
  return key.includes('.') ? key : null;
}

// { parent, name } for a module that isn't part of an installed package (a misspelling).
function misspeltModule(error) {
  if (error?.type !== 'ModuleNotFoundError' || missingModule(error)) return null;
  const match = /No module named '([^']+\.[^']+)'/.exec(error.message || '');
  return match ? { name: match[1], parent: match[1].split('.').slice(0, -1).join('.') } : null;
}

// terminalBackend: for the Terminal tab (this device's project, or a shared
// project's working copy on this computer); terminalScope: which project.
export default function ResultsPanel({ tab, onTab, session, traceView, notice, runs, run, runTarget, newCharts, actions, onClose, terminalBackend, terminalScope }) {
  const tabs = terminalBackend ? [...TABS, 'Terminal'] : TABS;
  const [terminalShown, setTerminalShown] = useState(tab === 'Terminal');
  useEffect(() => {
    if (tab === 'Terminal') setTerminalShown(true);
  }, [tab]);
  const mode = useRunMode();
  const [figureIndex, setFigureIndex] = useState(null);
  useEffect(() => setFigureIndex(null), [run?.id]);
  const figures = run?.figures || [];
  const index = Math.min(figureIndex ?? figures.length - 1, figures.length - 1); // newest figure first
  const figure = figures[index] || null;

  return (
    <section className="results-inner" aria-label="Results">
      <div className="results-header">
        <div className="results-tabs" role="tablist" aria-label="Results">
          {tabs.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              className={`results-tab ${tab === name ? 'is-active' : ''}`}
              onClick={() => onTab(name)}
            >
              {name}
              {name === 'Charts' && newCharts && tab !== 'Charts' && (
                <span className="new-dot" aria-label="new charts" />
              )}
              {name === 'Charts' && figures.length > 0 && <span className="count-badge">{figures.length}</span>}
              {name === 'Runs' && runs.length > 0 && <span className="count-badge">{runs.length}</span>}
            </button>
          ))}
        </div>
        {mode.tag && (
          <span className="sim-tag" data-tooltip={mode.tagTip}>
            {mode.tag}
          </span>
        )}
        <div className="push-right results-header-end">
          {tab === 'Charts' && figure && (
            <ChartControls run={run} runs={runs} figure={figure} index={index} onIndex={setFigureIndex} actions={actions} />
          )}
          <IconButton icon={X} label="Hide results" onClick={onClose} tooltipSide="left" />
        </div>
      </div>
      <div className="results-content" role="tabpanel" aria-label={tab}>
        {tab === 'Output' && (
          <OutputView session={session} traceView={traceView} notice={notice} run={run} runTarget={runTarget} actions={actions} />
        )}
        {tab === 'Variables' && <VariablesView traceView={traceView} run={run} actions={actions} />}
        {tab === 'Charts' && <ChartsView run={run} figure={figure} />}
        {tab === 'Runs' && (
          <RunsView runs={runs} selectedRunId={run?.id} onSelect={actions.onSelectRun} onCompare={actions.onExpand} />
        )}
        {terminalBackend && terminalShown && (
          <div className="terminal-tab" hidden={tab !== 'Terminal'}>
            <Suspense fallback={<p className="terminal-note">Starting the terminal…</p>}>
              <TerminalView backend={terminalBackend} scope={terminalScope} visible={tab === 'Terminal'} />
            </Suspense>
          </div>
        )}
      </div>
    </section>
  );
}
