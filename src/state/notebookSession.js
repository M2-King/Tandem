import { appendOutput, newCell, parse, serialize } from '../lib/notebook.js';
import { textDiff } from '../cowork/live/liveText.js';

// One open notebook: its cells, its kernel and what is running. It lives
// outside the notebook view, so a running cell keeps streaming into the
// notebook while another tab is shown, and the kernel (with its variables)
// survives tab switches. Closing the notebook's tab ends it.
//
// Every change is saved through `save(text)` (the project's normal, debounced
// file saving) in the standard .ipynb format.
//
// Shared projects (live typing): attachLive() keeps the notebook in step with
// its live document (cowork/live/liveText.js). Changes made here go into it at
// once (outputs at most every 300 ms); typing in a cell goes in through the
// cell's editor; teammates' changes come back through external().

const SAVE_DELAY = 350;
const OUTPUT_SYNC_DELAY = 300;
const EXTERNAL_DELAY = 60; // coalesce a burst of teammates' keystrokes

export class NotebookSession {
  constructor({ path, text, backend, save }) {
    this.path = path;
    this.backend = backend;
    this.save = save;
    this.listeners = new Set();
    const parsed = parse(text);
    this.error = parsed.error || null;
    this.nb = parsed.notebook || null;
    this.kernel = null;
    // ipywidgets: the kernel's widget models by id ({ state }), and which
    // Output widget captures the output of which request (msg_id).
    this.widgets = new Map();
    this.widgetVersion = 0;
    this.captures = new Map(); // msg_id -> Output widget's model id
    this.kernelState = 'none'; // none | starting | idle | busy | restarting | dead | shutdown
    this.kernelProblem = null; // { message, code }
    this.python = null;
    this.running = {}; // cell id -> 'queued' | 'running'
    this.input = null; // { cell, prompt, password }
    this.pendingClear = new Set();
    this.selected = this.nb?.cells[0]?.id || null;
    this.editing = null; // markdown cell being edited
    this.reveal = 0; // bumped when the selection moves by keyboard (scroll it into view)
    // Keyboard, as in Jupyter and Colab: command mode (Escape) selects cells
    // without an editor focused; focus asks the selected cell's editor to take
    // the keyboard (Enter, or arrowing past a cell's first or last line).
    this.command = false;
    this.focus = { tick: 0, id: null, at: 'start' }; // the cell whose editor takes the caret; at its 'start' or 'end'
    this.snapshot = this.makeSnapshot();
  }

  // ---------------------------------------------------------------- store
  subscribe = (fn) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.snapshot;

  makeSnapshot() {
    return {
      error: this.error,
      cells: this.nb?.cells || [],
      kernelState: this.kernelState,
      kernelProblem: this.kernelProblem,
      python: this.python,
      running: this.running,
      input: this.input,
      selected: this.selected,
      editing: this.editing,
      reveal: this.reveal,
      command: this.command,
      focus: this.focus,
    };
  }

  // changed: true (cells, types, runs), 'source' (typing: its editor sends it
  // live), 'output' (a running cell's output: sent live at most every 300 ms).
  emit({ changed = false } = {}) {
    this.snapshot = this.makeSnapshot();
    this.listeners.forEach((fn) => fn());
    if (changed && this.nb) {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY);
      if (this.live && changed !== 'source') {
        if (changed === 'output') {
          this.outputTimer ??= setTimeout(() => this.syncLive(), OUTPUT_SYNC_DELAY);
        } else this.syncLive();
      }
    }
  }

  // ---------------------------------------------------------------- live
  syncLive() {
    clearTimeout(this.outputTimer);
    this.outputTimer = null;
    if (this.live && this.nb) this.live.sync(serialize(this.withLiveSources()));
  }

  // { entry, sync(text) }: the live document of this notebook, and how to set
  // it. Returns a function that detaches.
  attachLive({ entry, sync }) {
    this.detachLive?.();
    this.live = { entry, sync };
    const onTransaction = (tr) => {
      if (tr.origin === 'local' || !tr.changed.size) return;
      clearTimeout(this.externalTimer);
      this.externalTimer = setTimeout(() => this.live && this.external(this.live.entry.content()), EXTERNAL_DELAY);
    };
    entry.doc.on('afterTransaction', onTransaction);
    // What is here and not yet in the document goes in now; then take the merged result.
    this.syncLive();
    this.external(entry.content());
    const detach = () => {
      entry.doc.off('afterTransaction', onTransaction);
      if (this.detachLive !== detach) return; // attached again since: that one stays
      clearTimeout(this.externalTimer);
      clearTimeout(this.outputTimer);
      this.outputTimer = null;
      this.live = null;
      this.detachLive = null;
    };
    this.detachLive = detach;
    return detach;
  }

  // The notebook as it is now in the live document (teammates' changes merged
  // with ours). Cells running here keep their outputs; nothing is saved for it.
  external(text) {
    if (!text) return;
    const parsed = parse(text);
    if (parsed.error) return;
    const incoming = parsed.notebook;
    const mine = new Map((this.nb?.cells || []).map((c) => [c.id, c]));
    const cells = incoming.cells.map((c) => {
      const here = mine.get(c.id);
      return here && this.running[c.id] ? { ...c, outputs: here.outputs, execution_count: here.execution_count } : c;
    });
    this.nb = { ...incoming, cells };
    this.error = null;
    if (!cells.some((c) => c.id === this.selected)) this.selected = cells[0]?.id || null;
    if (this.editing && !cells.some((c) => c.id === this.editing)) this.editing = null;
    this.snapshot = this.makeSnapshot();
    this.listeners.forEach((fn) => fn());
  }

  flush() {
    clearTimeout(this.saveTimer);
    if (this.nb) this.save(serialize(this.withLiveSources()));
  }

  // While live, each cell's text is the one in the live document: typed there
  // directly (by its editor, or a teammate's), it is always the newest. The
  // notebook here can trail it by a moment, and saving that would take back
  // letters just typed.
  withLiveSources() {
    const entry = this.live?.entry;
    if (!entry?.cellText) return this.nb;
    return {
      ...this.nb,
      cells: this.nb.cells.map((c) => {
        const text = entry.cellText(c.id);
        return text ? { ...c, source: text.toString() } : c;
      }),
    };
  }

  updateCell(id, fn) {
    this.nb = { ...this.nb, cells: this.nb.cells.map((c) => (c.id === id ? fn(c) : c)) };
  }

  // The notebook's code as one script, for the Python language features
  // (pythonLanguage.js): the code cells above this one (prefix; IPython lines
  // such as %magic and !shell left blank) and below it (suffix), and how many
  // lines each of those cells has, so a line of the script can be found in its
  // cell again.
  codeAround(id) {
    const code = (this.nb?.cells || []).filter((c) => c.cell_type === 'code');
    const at = code.findIndex((c) => c.id === id);
    const text = (c) => c.source.replace(/^\s*[%!].*$/gm, '');
    const part = (cells) => ({ text: cells.map(text).join('\n'), cells: cells.map((c) => ({ id: c.id, lines: c.source.split('\n').length })) });
    const before = part(at < 0 ? [] : code.slice(0, at));
    const after = part(at < 0 ? [] : code.slice(at + 1));
    return { prefix: before.cells.length ? `${before.text}\n` : '', suffix: after.text, before: before.cells, after: after.cells };
  }

  // ---------------------------------------------------------------- editing
  select(id) {
    this.selected = id;
    this.emit();
  }

  setEditing(id) {
    this.editing = id;
    this.emit();
  }

  // ---------------------------------------------------------------- keyboard
  // Command mode on (Escape in a cell) or off (typing in one).
  commandMode(on = true) {
    if (this.command === on) return;
    this.command = on;
    if (on) this.editing = null;
    this.emit();
  }

  // Into the selected cell's editor, the caret at its start or end.
  editSelected(at = 'start') {
    const cell = this.nb?.cells.find((c) => c.id === this.selected);
    if (!cell) return;
    this.command = false;
    if (cell.cell_type === 'markdown') this.editing = cell.id;
    this.focus = { tick: this.focus.tick + 1, id: cell.id, at };
    this.reveal += 1;
    this.emit();
  }

  // The cell above (-1) or below (+1): selected, or edited (the caret where
  // the arrow came from). False at the first or last cell.
  selectBy(delta, { edit = false } = {}) {
    const cells = this.nb?.cells || [];
    const i = cells.findIndex((c) => c.id === this.selected);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= cells.length) return false;
    this.selected = cells[j].id;
    this.reveal += 1;
    if (this.editing && this.editing !== this.selected) this.editing = null;
    if (edit) this.editSelected(delta < 0 ? 'end' : 'start');
    else this.emit();
    return true;
  }

  setSource(id, source) {
    const cell = this.nb.cells.find((c) => c.id === id);
    if (!cell || cell.source === source) return;
    this.updateCell(id, (c) => ({ ...c, source }));
    this.emit({ changed: 'source' });
  }

  // Code from the assistant, accepted (or undone): new code for cells (by id),
  // new code cells (after a cell, or at the top with afterId null; several
  // after one cell keep their order) and cells to remove. While live, a cell's
  // text changes in the live document, so its editor and teammates follow.
  // Returns the ids of the cells added.
  applyCode({ edits = [], add = [], remove = [] }) {
    if (!this.nb) return [];
    const live = this.live?.entry;
    for (const { id, code } of edits) {
      const text = live?.cellText?.(id);
      if (text) {
        const d = textDiff(text.toString(), code);
        if (d)
          live.doc.transact(() => {
            if (d.remove) text.delete(d.index, d.remove);
            if (d.insert) text.insert(d.index, d.insert);
          }, 'assistant');
      }
      this.updateCell(id, (c) => ({ ...c, source: code }));
    }
    const added = [];
    const lastAfter = new Map(); // anchor → the last cell added after it
    for (const { afterId, code } of add) {
      const cells = [...this.nb.cells];
      const anchor = lastAfter.get(afterId ?? '') ?? afterId;
      const at = anchor ? cells.findIndex((c) => c.id === anchor) : -1;
      const cell = newCell('code', code);
      cells.splice(anchor ? (at < 0 ? cells.length : at + 1) : 0, 0, cell);
      this.nb = { ...this.nb, cells };
      lastAfter.set(afterId ?? '', cell.id);
      added.push(cell.id);
    }
    const gone = new Set(remove.filter((id) => !this.running[id]));
    if (gone.size) {
      const cells = this.nb.cells.filter((c) => !gone.has(c.id));
      this.nb = { ...this.nb, cells: cells.length ? cells : [newCell('code')] };
    }
    const shown = added[0] || edits.find((e) => this.nb.cells.some((c) => c.id === e.id))?.id;
    if (shown) this.selected = shown;
    else if (!this.nb.cells.some((c) => c.id === this.selected)) this.selected = this.nb.cells[0]?.id || null;
    this.reveal += 1;
    this.emit({ changed: true });
    return added;
  }

  insert(type, { after = this.selected, before = null } = {}) {
    const cell = newCell(type);
    const cells = [...this.nb.cells];
    const anchor = before ?? after;
    let index = anchor ? cells.findIndex((c) => c.id === anchor) : cells.length - 1;
    if (index < 0) index = cells.length - 1;
    cells.splice(before ? index : index + 1, 0, cell);
    this.nb = { ...this.nb, cells };
    this.selected = cell.id;
    this.reveal += 1;
    if (type === 'markdown') this.editing = cell.id;
    this.emit({ changed: true });
    return cell.id;
  }

  remove(id) {
    if (this.running[id]) return;
    const index = this.nb.cells.findIndex((c) => c.id === id);
    const cells = this.nb.cells.filter((c) => c.id !== id);
    this.nb = { ...this.nb, cells: cells.length ? cells : [newCell('code')] };
    this.selected = this.nb.cells[Math.min(index, this.nb.cells.length - 1)]?.id || null;
    this.emit({ changed: true });
  }

  move(id, delta) {
    const cells = [...this.nb.cells];
    const i = cells.findIndex((c) => c.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= cells.length) return;
    [cells[i], cells[j]] = [cells[j], cells[i]];
    this.nb = { ...this.nb, cells };
    this.emit({ changed: true });
  }

  setType(id, type) {
    this.updateCell(id, (c) => {
      const next = { id: c.id, cell_type: type, metadata: c.metadata || {}, source: c.source };
      if (type === 'code') Object.assign(next, { execution_count: null, outputs: [] });
      return next;
    });
    this.emit({ changed: true });
  }

  clearOutputs() {
    this.nb = {
      ...this.nb,
      cells: this.nb.cells.map((c) => (c.cell_type === 'code' && !this.running[c.id] ? { ...c, outputs: [], execution_count: null } : c)),
    };
    this.emit({ changed: true });
  }

  // ---------------------------------------------------------------- kernel
  ensureKernel() {
    if (this.kernel && !['dead', 'shutdown'].includes(this.kernelState)) return this.kernel;
    this.kernelProblem = null;
    this.kernelState = 'starting';
    this.kernel = this.backend.startKernel(this.path, {
      onStatus: (state, info) => {
        if (info?.python) this.python = info.python;
        if (state === 'starting' || state === 'restarting' || state === 'dead' || state === 'shutdown') this.dropWidgets();
        if (state === 'dead' || state === 'shutdown') {
          this.abortAll();
          this.kernelState = state;
          if (state === 'dead') this.kernelProblem = { message: info?.lost ? 'The connection to the runtime was lost.' : 'The kernel stopped (it may have run out of memory). Run a cell to start a new one.' };
          this.kernel = null;
        } else if (state === 'starting' || state === 'restarting') {
          this.kernelState = state;
        } else if (info?.restarted) {
          this.kernelState = 'idle';
        } else if (this.kernelState !== 'restarting') {
          // busy/idle: busy while any cell of this notebook runs.
          this.kernelState = state === 'busy' || Object.keys(this.running).length ? 'busy' : 'idle';
        }
        this.emit();
      },
      onCount: (cell, count) => {
        this.running = { ...this.running, [cell]: 'running' };
        this.updateCell(cell, (c) => ({ ...c, execution_count: count }));
        this.emit({ changed: true });
      },
      onComm: (e) => this.onComm(e),
      onOutput: (cell, output, parent) => {
        if (this.capture(parent, output)) return;
        this.updateCell(cell, (c) => {
          const base = this.pendingClear.has(cell) ? [] : c.outputs || [];
          this.pendingClear.delete(cell);
          return { ...c, outputs: appendOutput(base, output) };
        });
        this.emit({ changed: 'output' });
      },
      onClear: (cell, wait, parent) => {
        if (this.capture(parent, null, { clear: true, wait })) return;
        if (wait) this.pendingClear.add(cell);
        else this.updateCell(cell, (c) => ({ ...c, outputs: [] }));
        this.emit({ changed: 'output' });
      },
      onInput: (cell, prompt, password) => {
        this.input = { cell, prompt, password };
        this.emit();
      },
      onDone: (cell, status, count) => {
        const rest = { ...this.running };
        delete rest[cell];
        this.running = rest;
        if (this.input?.cell === cell) this.input = null;
        this.pendingClear.delete(cell);
        if (!Object.keys(rest).length && this.kernelState === 'busy') this.kernelState = 'idle';
        if (count != null) this.updateCell(cell, (c) => ({ ...c, execution_count: count }));
        this.emit({ changed: true });
      },
      onRejected: (message, code) => {
        this.abortAll();
        this.kernel = null;
        this.kernelState = 'none';
        this.kernelProblem = { message, code };
        this.emit();
      },
      onError: (message) => {
        this.kernelProblem = { message };
        this.emit();
      },
    });
    this.emit();
    return this.kernel;
  }

  // ---------------------------------------------------------------- widgets
  // ipywidgets, from the kernel's comm messages (widget protocol 2): models
  // open with their state and change with "update"; the notebook draws them
  // (WidgetView) and sends changes back, so Python sees what was chosen.
  onComm(e) {
    if (e.msg_type === 'comm_open') {
      if (e.target_name !== 'jupyter.widget') return;
      this.widgets.set(e.comm_id, { id: e.comm_id, state: { ...(e.data?.state || {}) }, cell: e.cell || null });
      this.watchCapture(e.comm_id);
    } else if (e.msg_type === 'comm_msg') {
      const model = this.widgets.get(e.comm_id);
      const method = e.data?.method;
      if (!model || (method !== 'update' && method !== 'echo_update')) return;
      let incoming = e.data.state || {};
      if (method === 'echo_update') {
        // The kernel repeating a change made here: while newer changes of
        // the same keys are on their way, it is out of date (as Jupyter does).
        incoming = Object.fromEntries(
          Object.entries(incoming).filter(([key]) => {
            const sent = model.inFlight?.[key] || 0;
            if (sent > 0) model.inFlight[key] = sent - 1;
            return sent <= 1;
          })
        );
      }
      model.state = { ...model.state, ...incoming };
      this.watchCapture(e.comm_id);
    } else if (e.msg_type === 'comm_close') {
      if (!this.widgets.delete(e.comm_id)) return;
    } else return;
    this.widgetChanged();
  }

  // An Output widget whose msg_id is set captures that request's output.
  watchCapture(id) {
    const model = this.widgets.get(id);
    if (model?.state._model_name !== 'OutputModel') return;
    for (const [msgId, owner] of this.captures) if (owner === id) this.captures.delete(msgId);
    if (model.state.msg_id) this.captures.set(model.state.msg_id, id);
  }

  // Output (or a clear) for a request an Output widget captures: it goes there.
  capture(parent, output, { clear = false, wait = false } = {}) {
    const id = parent && this.captures.get(parent);
    const model = id && this.widgets.get(id);
    if (!model) return false;
    if (clear) {
      if (wait) model.clearNext = true;
      else model.state = { ...model.state, outputs: [] };
    } else {
      const base = model.clearNext ? [] : model.state.outputs || [];
      model.clearNext = false;
      model.state = { ...model.state, outputs: appendOutput(base, output) };
    }
    this.widgetChanged();
    return true;
  }

  widgetChanged() {
    this.widgetVersion += 1;
    this.listeners.forEach((fn) => fn());
  }

  getWidgetVersion = () => this.widgetVersion;

  // The person changed a control (patch: { value } or { index }…).
  setWidget(id, patch, cell) {
    const model = this.widgets.get(id);
    if (!model) return;
    model.state = { ...model.state, ...patch };
    model.inFlight ??= {};
    for (const key of Object.keys(patch)) model.inFlight[key] = (model.inFlight[key] || 0) + 1;
    this.widgetChanged();
    this.kernel?.comm?.(id, { method: 'update', state: patch, buffer_paths: [] }, cell);
  }

  // A control's event (a button's click).
  widgetEvent(id, content, cell) {
    this.kernel?.comm?.(id, { method: 'custom', content }, cell);
  }

  dropWidgets() {
    if (!this.widgets.size) return;
    this.widgets = new Map();
    this.captures = new Map();
    this.widgetChanged();
  }

  abortAll() {
    this.running = {};
    this.input = null;
    this.pendingClear.clear();
  }

  run(id) {
    const cell = this.nb.cells.find((c) => c.id === id);
    if (!cell) return;
    if (cell.cell_type !== 'code') {
      if (this.editing === id) this.editing = null;
      this.emit();
      return;
    }
    if (this.running[id]) return;
    const kernel = this.ensureKernel();
    this.updateCell(id, (c) => ({ ...c, outputs: [], execution_count: null }));
    this.running = { ...this.running, [id]: 'queued' };
    this.emit({ changed: true });
    kernel.execute(id, cell.source);
  }

  // Run this cell, then select the next one (adding one at the end, like Jupyter).
  runAndAdvance(id) {
    this.run(id);
    const cells = this.nb.cells;
    const i = cells.findIndex((c) => c.id === id);
    if (i === cells.length - 1) {
      this.command = false;
      this.insert('code', { after: id });
    } else {
      this.reveal += 1;
      this.command = true; // the keyboard stays on the notebook: Enter edits the cell, Shift+Enter runs it
      this.editing = null;
      this.select(cells[i + 1].id);
    }
  }

  runAll() {
    for (const cell of this.nb.cells) this.run(cell.id);
  }

  sendInput(text) {
    if (!this.input || !this.kernel) return;
    const { cell, prompt, password } = this.input;
    // As Jupyter shows it: the prompt and what was typed.
    this.updateCell(cell, (c) => ({
      ...c,
      outputs: appendOutput(c.outputs || [], { output_type: 'stream', name: 'stdout', text: `${prompt || ''}${password ? '••••' : text}\n` }),
    }));
    this.input = null;
    this.emit({ changed: true });
    this.kernel.input(text);
  }

  interrupt() {
    this.kernel?.interrupt();
  }

  restart({ runAll = false } = {}) {
    if (!this.kernel) {
      if (runAll) this.runAll();
      return;
    }
    this.abortAll();
    this.kernelState = 'restarting';
    this.emit();
    this.kernel.restart();
    if (runAll) {
      const wait = this.subscribe(() => {
        if (this.kernelState === 'idle') {
          wait();
          this.runAll();
        }
      });
    }
  }

  close() {
    this.detachLive?.();
    this.flush();
    this.kernel?.shutdown();
    this.kernel = null;
    this.listeners.clear();
  }
}

// Sessions by path, for the open notebook tabs.
const sessions = new Map();

export function notebookSession(path, { text, backend, save }) {
  let session = sessions.get(path);
  if (!session) {
    session = new NotebookSession({ path, text, backend, save });
    sessions.set(path, session);
  }
  return session;
}

export function closeNotebookSession(path) {
  sessions.get(path)?.close();
  sessions.delete(path);
}

export const hasNotebookSession = (path) => sessions.has(path);
