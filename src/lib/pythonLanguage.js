// Python in the editor, as in VS Code: every name as you type (filtered as
// you type, with its signature and notes), parameter hints inside a call,
// notes when the pointer rests on a name, go to definition (Cmd/Ctrl+click or
// F12; library code opens in a peek), the other places a name is used
// highlighted, rename (F2) and problems underlined as you type.
//
// The answers come from the language engine (runtime/tandem_runtime/pylang.py:
// Jedi and pyflakes) in the project's Python on this computer or over SSH, or
// in the Python built into Tandem on iPad. Nothing in the project runs.
//
// Each editor model says where its code belongs (setPythonContext): a .py file
// is itself; a notebook cell is read with the code cells above it (so names
// defined there are known), and a rename reaches every cell.
import { monaco } from './monacoSetup.js';

const OWNER = 'tandem-python';
const CHECK_DELAY = 500; // ms after the last keystroke before problems are checked
const NEIGHBOURS_DELAY = 1200; // the notebook cells below one that changed

let backend = null;
let hooks = {};
const contexts = new Map(); // model URI → { get, model, subscriptions }

// ------------------------------------------------------------------ where code belongs

export function setPythonContext(model, getContext) {
  if (!model) return () => {};
  const key = model.uri.toString();
  contexts.get(key)?.subscriptions.forEach((s) => s.dispose());
  const entry = { get: getContext, model, subscriptions: [] };
  const forget = () => {
    if (contexts.get(key) !== entry) return;
    entry.subscriptions.forEach((s) => s.dispose());
    contexts.delete(key);
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (!model.isDisposed()) monaco.editor.setModelMarkers(model, OWNER, []);
  };
  entry.subscriptions.push(
    model.onDidChangeContent(() => changed(entry)),
    model.onWillDispose(forget),
    model.onDidChangeLanguage(() => schedule(model, 0))
  );
  contexts.set(key, entry);
  schedule(model, 50);
  return forget;
}

const cellUri = (path, id) => monaco.Uri.parse(`${path}#${id}`); // as @monaco-editor/react names a cell's model

// The code the engine reads for this model, and how its lines map back to
// this model (and, in a notebook, to the other cells). `around`: the cells
// below too (for occurrences and rename).
function where(model, around = false) {
  const ctx = contexts.get(model.uri.toString())?.get?.();
  if (!ctx?.path) return null;
  const prefix = ctx.prefix || '';
  const offset = prefix ? prefix.split('\n').length - 1 : 0;
  const own = model.getLineCount();
  const suffix = around && ctx.after?.length ? `\n${ctx.suffix || ''}` : '';
  const cells = [];
  if (ctx.cell) {
    let line = 1;
    for (const c of ctx.before || []) {
      cells.push({ uri: cellUri(ctx.path, c.id), start: line, lines: c.lines });
      line += c.lines;
    }
    line += own;
    for (const c of ctx.after || []) {
      cells.push({ uri: cellUri(ctx.path, c.id), start: line, lines: c.lines });
      line += c.lines;
    }
  }
  return { ctx, offset, own, cells, text: prefix + model.getValue() + suffix };
}

// A line of the script (from 1) as { uri, line } in this model or another cell.
function locate(w, model, line) {
  if (line > w.offset && line <= w.offset + w.own) return { uri: model.uri, line: line - w.offset };
  const cell = w.cells.find((c) => line >= c.start && line < c.start + c.lines);
  return cell ? { uri: cell.uri, line: line - cell.start + 1 } : null;
}

const request = (w, position, extra) => ({
  path: w.ctx.path,
  text: w.text,
  line: (position?.lineNumber ?? 1) + w.offset,
  column: (position?.column ?? 1) - 1,
  first_line: w.offset + 1,
  ...extra,
});

async function ask(kind, body) {
  if (!backend?.python) return null;
  try {
    const answer = await backend.python(kind, body);
    // { light: true }: an SSH computer without Tandem's Python tools; { error }: one odd request.
    return answer && !answer.light && !answer.error ? answer : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ suggestions

const K = monaco.languages.CompletionItemKind;
const TYPE_LABEL = {
  function: 'function',
  class: 'class',
  module: 'module',
  instance: 'variable',
  statement: 'variable',
  param: 'parameter',
  property: 'property',
  keyword: 'keyword',
  path: 'path',
  string: 'key',
};

function kindOf(item, member) {
  const constant = /^[A-Z][A-Z0-9_]+$/.test(item.name);
  switch (item.type) {
    case 'function':
      return member ? K.Method : K.Function;
    case 'class':
      return K.Class;
    case 'module':
      return K.Module;
    case 'instance':
    case 'statement':
      return constant ? K.Constant : member ? K.Field : K.Variable;
    case 'param':
      return K.Variable;
    case 'property':
      return K.Property;
    case 'keyword':
      return K.Keyword;
    case 'path':
      return item.name.endsWith('/') ? K.Folder : K.File;
    case 'string':
      return K.Constant; // a dict's key
    default:
      return K.Field;
  }
}

// As Pylance orders them: a call's keyword arguments first, then names, then
// _private ones, then __dunder__ ones.
function sortKey(item) {
  const name = item.name;
  const group = (item.type === 'param' && name.endsWith('=')) || item.type === 'string' ? 0 : /^__.*__$/.test(name) ? 3 : name.startsWith('_') ? 2 : 1;
  return `${group}${name.toLowerCase()}`;
}

// "strip(chars: str | None = None, /) -> str" → "(chars: str | None = None, /) -> str"
const paramsOf = (signature, name) => (signature && signature.startsWith(name) ? signature.slice(name.length) : '');

const completionProvider = {
  // '[' and quotes: a dict's keys (d[ → 'apple', d[" → apple").
  triggerCharacters: ['.', '[', '"', "'"],

  async provideCompletionItems(model, position, context, token) {
    const w = where(model);
    if (!w) return { suggestions: [] };
    const body = request(w, position);
    const result = await ask('complete', body);
    if (!result || token.isCancellationRequested) return { suggestions: [] };
    let items = result.items || [];
    const typedTrigger = context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter;
    if (typedTrigger && context.triggerCharacter !== '.') items = items.filter((i) => i.type === 'string');
    const lineText = model.getLineContent(position.lineNumber);
    const word = model.getWordUntilPosition(position);
    const whole = model.getWordAtPosition(position);
    const line = position.lineNumber;
    const range = {
      insert: new monaco.Range(line, word.startColumn, line, position.column),
      replace: new monaco.Range(line, word.startColumn, line, Math.max(position.column, whole?.endColumn ?? position.column)),
    };
    const member = /\.\s*$/.test(lineText.slice(0, word.startColumn - 1));
    const next = lineText[position.column - 1];
    return {
      suggestions: items.map((item) => {
        let insert = item.insert ?? item.name;
        // d["ap|"] → apple, not apple"" (the closing quote is already there).
        if (item.insert && /["']$/.test(insert) && next === insert.at(-1)) insert = insert.slice(0, -1);
        return {
          label: { label: item.name, detail: paramsOf(item.signature, item.name) || undefined, description: TYPE_LABEL[item.type] || item.type },
          kind: kindOf(item, member),
          insertText: insert,
          filterText: item.insert ? insert.replace(/["']$/, '') : item.name,
          range,
          sortText: sortKey(item),
          tandem: { body, name: item.name, type: item.type },
        };
      }),
    };
  },

  // The notes of the suggestion in focus: its signature and documentation.
  async resolveCompletionItem(item) {
    if (!item.tandem) return item;
    const d = await ask('detail', { ...item.tandem.body, name: item.tandem.name });
    if (!d) return item;
    const label = TYPE_LABEL[d.type || item.tandem.type];
    item.detail = d.signature || (label ? `(${label}) ${item.tandem.name}` : item.detail);
    if (d.doc) item.documentation = { value: d.doc };
    return item;
  },
};

// ------------------------------------------------------------------ parameter hints

const signatureProvider = {
  signatureHelpTriggerCharacters: ['(', ','],
  signatureHelpRetriggerCharacters: [')', '='],

  async provideSignatureHelp(model, position, token) {
    const w = where(model);
    if (!w) return null;
    const result = await ask('signatures', request(w, position));
    const list = result?.signatures || [];
    if (!list.length || token.isCancellationRequested) return null;
    const active = Math.min(Math.max(result.active ?? 0, 0), list.length - 1);
    return {
      value: {
        signatures: list.map((s) => ({
          label: s.label,
          documentation: s.doc ? { value: s.doc } : undefined,
          parameters: (s.params || []).map((p) => ({ label: p.label, documentation: p.doc ? { value: p.doc } : undefined })),
          activeParameter: s.active ?? -1,
        })),
        activeSignature: active,
        activeParameter: list[active].active ?? -1,
      },
      dispose() {},
    };
  },
};

// ------------------------------------------------------------------ hover

const hoverProvider = {
  async provideHover(model, position, token) {
    const w = where(model);
    if (!w) return null;
    const h = (await ask('hover', request(w, position)))?.hover;
    if (!h || token.isCancellationRequested) return null;
    const contents = [{ value: `\`\`\`python\n${h.code}\n\`\`\`` }];
    if (h.doc) contents.push({ value: h.doc });
    return { contents, range: new monaco.Range(position.lineNumber, h.start + 1, position.lineNumber, h.end + 1) };
  },
};

// ------------------------------------------------------------------ go to definition

// Where a definition outside this model is: a project file (opened in its tab)
// or library code (shown in a peek). Keyed by the model URI of its text.
const targets = new Map();
const sourceModels = new Map(); // key → a read-only model with the file's text, for peeks
const MAX_SOURCE_MODELS = 24;

function sourceModel(key, loc, text) {
  const library = !!loc.library;
  let uri;
  if (!library) {
    const open = monaco.editor.getModel(monaco.Uri.parse(key)); // the file is open in a tab
    if (open) {
      targets.set(open.uri.toString(), { path: key });
      return open.uri;
    }
  }
  let model = sourceModels.get(key)?.model;
  if (!model || model.isDisposed()) {
    if (text == null) return null;
    const ext = /\.pyi$/.test(key) ? '.pyi' : '.py';
    const path = library && loc.module ? `/${loc.module.replace(/\./g, '/')}${ext}` : `/${key.replace(/\\/g, '/').replace(/^\/+/, '')}`;
    uri = monaco.Uri.from({ scheme: 'tandem-def', authority: library ? 'library' : 'project', path });
    model = monaco.editor.getModel(uri) || monaco.editor.createModel(text, 'python', uri);
    sourceModels.set(key, { model });
    trimSourceModels();
  } else if (text != null && model.getValue() !== text) {
    model.setValue(text);
  }
  sourceModels.delete(key); // most recently used last
  sourceModels.set(key, { model });
  targets.set(model.uri.toString(), library ? { library: true } : { path: key });
  return model.uri;
}

function trimSourceModels() {
  const shown = new Set(monaco.editor.getEditors().map((e) => e.getModel()));
  for (const [key, { model }] of sourceModels) {
    if (sourceModels.size <= MAX_SOURCE_MODELS) break;
    if (shown.has(model)) continue;
    sourceModels.delete(key);
    targets.delete(model.uri.toString());
    if (!model.isDisposed()) model.dispose();
  }
}

const definitionProvider = {
  async provideDefinition(model, position, token) {
    const w = where(model);
    if (!w) return null;
    const result = await ask('definition', request(w, position));
    if (!result?.locations?.length || token.isCancellationRequested) return null;
    const out = [];
    for (const loc of result.locations) {
      const at = (line) => new monaco.Range(line, loc.column + 1, line, loc.end_column + 1);
      if (loc.here) {
        const place = locate(w, model, loc.line);
        if (place) out.push({ uri: place.uri, range: at(place.line) });
        continue;
      }
      const key = loc.path || loc.library;
      const uri = key && sourceModel(key, loc, result.sources?.[key]);
      if (uri) out.push({ uri, range: at(loc.line) });
    }
    return out;
  },
};

// Going to a definition in another model: another notebook cell (scrolled to
// and focused), a project file (opened in its tab), or library code (a peek,
// as there is no tab for it).
const opener = {
  openCodeEditor(source, resource, selection) {
    const key = resource.toString();
    const line = selection ? (selection.startLineNumber ?? selection.lineNumber) : 1;
    const column = selection ? (selection.startColumn ?? selection.column) : 1;
    const shown = monaco.editor.getEditors().find((e) => e !== source && e.getModel()?.uri.toString() === key && e.getDomNode()?.isConnected);
    if (shown && !targets.get(key)?.library) {
      shown.getDomNode()?.scrollIntoView?.({ block: 'center' });
      shown.setPosition({ lineNumber: line, column });
      shown.revealPositionInCenterIfOutsideViewport({ lineNumber: line, column });
      shown.focus();
      return true;
    }
    const target = targets.get(key);
    if (target?.path && hooks.openFile) {
      hooks.openFile(target.path, line, column);
      return true;
    }
    if (target) {
      setTimeout(() => source.trigger('tandem', 'editor.action.peekDefinition', null), 0);
      return true;
    }
    return false;
  },
};

// ------------------------------------------------------------------ occurrences and rename

// Where a name is used, kept a few seconds: a click on a name asks (to
// highlight it), and Rename asks again for the same place a moment later. On
// iPad the engine is a Python worker that may be busy with other requests, so
// the rename box then opens at once (Rename gives up quietly if the cursor
// moves while it waits).
const recentOccurrences = new Map(); // request -> { at, answer }
function occurrences(w, position) {
  const body = request(w, position);
  const key = JSON.stringify(body);
  const now = Date.now();
  for (const [k, v] of recentOccurrences) if (now - v.at > 5000) recentOccurrences.delete(k);
  let hit = recentOccurrences.get(key);
  if (!hit) {
    const answer = ask('occurrences', body).then((a) => {
      if (!a) recentOccurrences.delete(key); // (no answer: ask again next time)
      return a;
    });
    hit = { at: now, answer };
    recentOccurrences.set(key, hit);
    if (recentOccurrences.size > 4) recentOccurrences.delete(recentOccurrences.keys().next().value);
  }
  return hit.answer;
}

const highlightProvider = {
  async provideDocumentHighlights(model, position, token) {
    const w = where(model, true);
    if (!w) return null;
    const result = await occurrences(w, position);
    if (!result || token.isCancellationRequested) return null;
    const own = model.uri.toString();
    const Kind = monaco.languages.DocumentHighlightKind;
    return (result.items || []).flatMap((item) => {
      const place = locate(w, model, item.line);
      if (!place || place.uri.toString() !== own) return [];
      return [{ range: new monaco.Range(place.line, item.column + 1, place.line, item.column + 1 + item.length), kind: item.definition ? Kind.Write : Kind.Read }];
    });
  },
};

const KEYWORDS = new Set(
  'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' ')
);
const IDENTIFIER = /^[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}]*$/u;

const renameProvider = {
  async resolveRenameLocation(model, position) {
    const word = model.getWordAtPosition(position);
    const range = word
      ? new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
      : new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column);
    if (!word || KEYWORDS.has(word.word)) return { range, text: word?.word || '', rejectReason: 'Put the cursor on a name to rename it.' };
    const w = where(model, true);
    const result = w ? await occurrences(w, position) : null;
    if (!result) return { range, text: word.word, rejectReason: "Rename isn't available here." };
    if (!result.renamable) return { range, text: word.word, rejectReason: result.why || "This name can't be renamed here." };
    return { range, text: word.word };
  },

  async provideRenameEdits(model, position, newName) {
    const name = newName.trim();
    if (!IDENTIFIER.test(name) || KEYWORDS.has(name)) return { edits: [], rejectReason: `"${name}" isn't a valid Python name.` };
    const w = where(model, true);
    const result = w ? await occurrences(w, position) : null;
    if (!result?.renamable) return { edits: [], rejectReason: result?.why || "This name can't be renamed here." };
    const edits = [];
    for (const item of result.items || []) {
      const place = locate(w, model, item.line);
      const target = place && monaco.editor.getModel(place.uri);
      if (!target) continue;
      edits.push({
        resource: place.uri,
        versionId: target.getVersionId(),
        textEdit: { range: new monaco.Range(place.line, item.column + 1, place.line, item.column + 1 + item.length), text: name },
      });
    }
    return { edits };
  },
};

// ------------------------------------------------------------------ problems

const timers = new Map(); // model URI → pending check
const neighbourTimers = new Map(); // notebook path → pending check of its other cells

function schedule(model, delay = CHECK_DELAY) {
  const key = model.uri.toString();
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      check(model);
    }, delay)
  );
}

function changed(entry) {
  schedule(entry.model);
  // In a notebook, a name defined (or removed) here changes the cells below.
  const ctx = entry.get?.();
  if (!ctx?.cell) return;
  clearTimeout(neighbourTimers.get(ctx.path));
  neighbourTimers.set(
    ctx.path,
    setTimeout(async () => {
      neighbourTimers.delete(ctx.path);
      for (const other of [...contexts.values()]) {
        if (other === entry || other.model.isDisposed()) continue;
        const c = other.get?.();
        if (c?.path === ctx.path && c.before?.some((b) => b.id === ctx.cell)) await check(other.model);
      }
    }, NEIGHBOURS_DELAY)
  );
}

const SEVERITY = { error: 8, warning: 4, info: 2, hint: 1 };

async function check(model) {
  if (!backend || model.isDisposed()) return;
  if (model.getLanguageId() !== 'python') return monaco.editor.setModelMarkers(model, OWNER, []);
  const w = where(model);
  if (!w) return;
  const version = model.getVersionId();
  const result = await ask('problems', request(w, null));
  if (!result || model.isDisposed() || model.getVersionId() !== version) return; // a newer check follows
  const shared = hooks.sharedProject?.(); // a shared project's modules aren't in this computer's project
  const lines = model.getLineCount();
  const markers = [];
  for (const p of result.items || []) {
    if (shared && /^Import "/.test(p.message)) continue;
    const start = p.line - w.offset;
    if (start < 1 || start > lines) continue;
    const end = Math.min(Math.max((p.end_line ?? p.line) - w.offset, start), lines);
    markers.push({
      severity: SEVERITY[p.severity] ?? SEVERITY.warning,
      message: p.message,
      source: 'Python',
      startLineNumber: start,
      startColumn: p.column + 1,
      endLineNumber: end,
      endColumn: Math.max((p.end_column ?? p.column + 1) + 1, end === start ? p.column + 2 : 1),
      tags: p.unnecessary ? [monaco.MarkerTag.Unnecessary] : undefined,
    });
  }
  monaco.editor.setModelMarkers(model, OWNER, markers);
}

// ------------------------------------------------------------------ registration

let registered = false;

// hooks.openFile(path, line, column): open a project file at a place (go to
// definition); hooks.sharedProject(): true while a shared project is open.
export function registerPythonLanguage(languageBackend, languageHooks = {}) {
  if (registered || !languageBackend?.python) return;
  registered = true;
  backend = languageBackend;
  hooks = languageHooks;
  const L = monaco.languages;
  L.registerCompletionItemProvider('python', completionProvider);
  L.registerSignatureHelpProvider('python', signatureProvider);
  L.registerHoverProvider('python', hoverProvider);
  L.registerDefinitionProvider('python', definitionProvider);
  L.registerDocumentHighlightProvider('python', highlightProvider);
  L.registerRenameProvider('python', renameProvider);
  monaco.editor.registerEditorOpener(opener);
  // Library code shown in a peek is for reading.
  monaco.editor.onDidCreateEditor((editor) => {
    const lock = () => {
      const model = editor.getModel();
      if (model?.uri.scheme === 'tandem-def') editor.updateOptions({ readOnly: true, readOnlyMessage: { value: 'This is the definition, for reading. Open the file to change it.' } });
    };
    editor.onDidChangeModel(lock);
    lock();
  });
  for (const { model } of contexts.values()) schedule(model, 50); // editors opened before this
}

// For tests: what a model's problems are now.
export const pythonMarkers = (model) => monaco.editor.getModelMarkers({ owner: OWNER, resource: model.uri });
