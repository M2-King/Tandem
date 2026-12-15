// What the assistant may ask Tandem to do: tags on their own lines at the end
// of its answer. One description of them (the instructions the model gets, and
// reading them back), used by the iPad's assistant (src/runtime/ipad/ai.js)
// and by shared projects' assistant (supabase/functions/cowork-ai/index.ts
// has the instructions, between markers: a test checks they match); the
// desktop runtime's (runtime/tandem_runtime/ai_chat.py) says and reads the same.
//
// Nothing here does anything: the page carries the actions out
// (useAssistantActions), asking first as the person chose. Deleting a file and
// terminal commands always ask.
//
// capabilities: what this device can do (the page says, with each request):
//   install, run, download, rename (and move), delete, open, panel, terminal.

export const CAPABILITIES = ['install', 'run', 'download', 'rename', 'delete', 'open', 'panel', 'terminal'];
export const PANELS = ['output', 'variables', 'charts', 'runs', 'terminal', 'files', 'python', 'sql'];
const MAX_ACTIONS = 10;
const MAX_PACKAGES = 20;
const MAX_COMMAND = 2000;
const PACKAGE_SPEC =
  /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?(?:\[[A-Za-z0-9._-]+(?:,[A-Za-z0-9._-]+)*\])?(?:\s*(?:==|>=|<=|~=|!=|>|<)\s*[A-Za-z0-9.*+!_-]{1,40}(?:\s*,\s*(?:==|>=|<=|~=|!=|>|<)\s*[A-Za-z0-9.*+!_-]{1,40})*)?$/;

const LINES = {
  install: `<tandem-install packages="torch scikit-learn"/>
  installs packages into the project's environment (names as on PyPI; a version is allowed, like "numpy<2").`,
  run: `<tandem-run path="main.py"/>
  runs a Python file. For a notebook it runs its cells: all of them, or some with cells="2-5" (numbered from 1).`,
  download: `<tandem-download path="results.csv" as="results-final.csv"/>
  saves a copy of a project file on the developer's device (they choose where); as="…" names the copy (optional).`,
  zip: `<tandem-zip paths="main.py data" as="project.zip"/>
  saves several project files as one .zip on the developer's device: files and folders (a folder takes everything in it; "." is the whole project); as="…" names the .zip (optional).`,
  rename: `<tandem-rename path="old.py" to="new.py"/>
  renames or moves a project file (to="data/new.csv" moves it into a folder). Code that uses the old name isn't changed: change it with a file block.`,
  delete: `<tandem-delete path="scratch.py"/>
  deletes a project file. It always waits for the developer's click.`,
  open: `<tandem-open path="main.py" line="40"/>
  opens a file in the editor, at a line (optional), to show the developer something.`,
  panel: `<tandem-panel name="terminal"/>
  shows a part of Tandem: output, variables, charts or runs (the results panel), terminal, files (the file list), python or sql (the workspace).`,
  terminal: `<tandem-terminal>
git status
</tandem-terminal>
  runs a command in the project folder, with the project's environment active, and sends you its output. It always waits for the developer's click. Nothing interactive (there is no input) and nothing that runs for long; at most one per answer.`,
};

const known = (capabilities) => (Array.isArray(capabilities) ? CAPABILITIES.filter((c) => capabilities.includes(c)) : ['install', 'run']);

// The instructions for the tags this device can carry out ('' for none).
export function actionsPrompt(capabilities) {
  const can = known(capabilities);
  if (!can.length) return '';
  return [
    'Acting in Tandem: you can ask Tandem to do things by putting these tags on their own lines at the end of your answer. Tandem carries them out in order (asking the developer first if they chose that) and sends you the results in the next message, so you can continue:',
    '',
    ...can.flatMap((c) => (c === 'download' ? [LINES.download, LINES.zip] : [LINES[c]])),
    '',
    'Use these instead of telling the developer to type commands or click through menus. ' +
      (can.includes('install') ? 'Install only what is missing, and only into the project’s environment; installs come before a run. ' : '') +
      'At most one run per answer. When results come back: if something failed, fix it and try again; if it worked, say so in a sentence and stop. Don’t start long training or anything slow unless the developer asked for it. Never put these tags inside a code block, and never claim you did any of it yourself: Tandem does it and shows you the results.',
  ].join('\n');
}

// "2-5", "3", "1, 4, 7-8" → cell numbers (from 1); null for all (or nonsense).
export function cellNumbers(spec) {
  if (!spec || !String(spec).trim()) return null;
  const numbers = [];
  for (const part of String(spec).replace(/\s/g, '').split(',')) {
    const m = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a || b - a > 500) return null;
    for (let n = a; n <= b; n++) if (!numbers.includes(n)) numbers.push(n);
  }
  return numbers.length ? numbers : null;
}

const attributes = (text) => {
  const out = {};
  for (const m of String(text || '').matchAll(/([a-zA-Z]+)\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)')/g)) out[m[1].toLowerCase()] = (m[2] ?? m[3]).trim();
  return out;
};

// A project-relative path an action may write: no absolute paths, no "..",
// no hidden folders or files (Tandem doesn't list them).
export function safeTarget(path) {
  const p = String(path || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.length > 240) return null;
  const parts = p.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || s.startsWith('.') || /[\u0000-\u001f<>:"|?*]/.test(s))) return null;
  return parts.join('/');
}

const TAG = /<tandem-(install|run|download|zip|rename|move|delete|open|panel)\b([^>]*?)\/?>(?:\s*<\/tandem-\1>)?|<tandem-terminal\b([^>]*?)(?:\/>|>([\s\S]*?)<\/tandem-terminal>)/g;
// Where tags don't count: code fences, file blocks and cell blocks (code that
// mentions a tag is code).
const QUOTED = /```[\s\S]*?(?:```|$)|<tandem-file\b[\s\S]*?<\/tandem-file>|<tandem-cell\b[\s\S]*?<\/tandem-cell>/g;

// The tags in an answer → { text (without them), actions, problems }.
// files: the project's file list (null if unknown); created: files the answer
// creates (its file block). Later actions see earlier renames and deletes.
export function parseActions(text, { files = null, capabilities, created = [] } = {}) {
  const can = new Set(known(capabilities));
  const held = [];
  const outside = String(text || '').replace(QUOTED, (m) => `\u0000${held.push(m) - 1}\u0000`);
  const present = files ? new Set([...files, ...created]) : null;
  const exists = (p) => (present ? present.has(p) : true);
  const actions = [];
  const problems = [];
  const packages = [];
  let runs = 0;
  let commands = 0;
  const NO = {
    install: 'install packages',
    run: 'run code',
    download: 'download files',
    zip: 'download files',
    rename: 'rename or move files',
    delete: 'delete files',
    open: 'open files',
    panel: 'show panels',
    terminal: 'run terminal commands',
  };

  for (const m of outside.matchAll(TAG)) {
    const kind = m[1] === 'move' ? 'rename' : m[1] || 'terminal';
    const a = attributes(m[1] ? m[2] : m[3]);
    if (!can.has(kind === 'zip' ? 'download' : kind)) {
      const note = `Tandem can’t ${NO[kind]} here${kind === 'terminal' ? ' (there is no terminal)' : ''}, so that was left out.`;
      if (!problems.includes(note)) problems.push(note);
      continue;
    }
    if (kind === 'install') {
      for (const name of (a.packages || '').replace(/,/g, ' ').split(/\s+/).filter(Boolean)) {
        if (!PACKAGE_SPEC.test(name)) problems.push(`“${name}” isn’t a package name Tandem installs, so it was left out.`);
        else if (!packages.some((p) => p.toLowerCase() === name.toLowerCase())) packages.push(name);
      }
      continue;
    }
    if (actions.length >= MAX_ACTIONS) {
      problems.push(`Only the first ${MAX_ACTIONS} actions were kept.`);
      break;
    }
    if (kind === 'terminal') {
      const command = (m[4] ?? a.command ?? '').trim();
      if (!command) continue;
      if (command.length > MAX_COMMAND) problems.push('A terminal command longer than 2000 characters was left out.');
      else if (commands++) problems.push('Only the first terminal command was kept (one per answer).');
      else actions.push({ type: 'terminal', command });
      continue;
    }
    if (kind === 'zip') {
      const paths = [];
      for (const raw of (a.paths || '').replace(/,/g, ' ').split(/\s+/).filter(Boolean)) {
        const p = raw === '*' ? '.' : raw.replace(/^\.\//, '').replace(/\/+$/, '') || '.';
        const there = p === '.' || !present || present.has(p) || [...present].some((f) => f.startsWith(`${p}/`));
        if (!there) problems.push(`${p} isn’t a file or folder in this project, so it isn’t in the .zip.`);
        else if (!paths.includes(p)) paths.push(p);
      }
      if (!paths.length) {
        problems.push('The model asked for a .zip without any files in it.');
        continue;
      }
      const name = safeTarget((a.as || '').split(/[\\/]/).pop());
      actions.push({ type: 'zip', paths, ...(name ? { as: /\.zip$/i.test(name) ? name : `${name}.zip` } : {}) });
      continue;
    }
    if (kind === 'panel') {
      const name = (a.name || '').toLowerCase();
      if (!PANELS.includes(name) || (name === 'terminal' && !can.has('terminal'))) problems.push(`Tandem has no “${a.name || ''}” panel to show here.`);
      else actions.push({ type: 'panel', name });
      continue;
    }
    const path = (a.path || '').trim().replace(/^\.\//, '');
    if (!path || !exists(path)) {
      problems.push(`The model asked to ${kind} ${path || 'a file'}, which isn’t a file in this project.`);
      continue;
    }
    if (kind === 'run') {
      if (!/\.(py|ipynb)$/i.test(path)) problems.push(`The model asked to run ${path}; Tandem runs Python files and notebooks.`);
      else if (runs++) problems.push('Only the first run was kept (one run at a time).');
      else {
        const cells = /\.ipynb$/i.test(path) ? cellNumbers(a.cells) : null;
        actions.push(cells ? { type: 'run', path, cells } : { type: 'run', path });
      }
    } else if (kind === 'download') {
      const name = safeTarget((a.as || '').split(/[\\/]/).pop()) || path.split('/').pop();
      actions.push({ type: 'download', path, as: name });
    } else if (kind === 'rename') {
      const to = safeTarget(a.to);
      if (!to) problems.push(`“${a.to || ''}” isn’t a name Tandem gives a project file (no hidden or outside folders), so ${path} wasn’t renamed.`);
      else if (to === path) continue;
      else if (present?.has(to)) problems.push(`${to} already exists, so ${path} wasn’t renamed.`);
      else {
        actions.push({ type: 'rename', path, to });
        present?.delete(path);
        present?.add(to);
      }
    } else if (kind === 'delete') {
      actions.push({ type: 'delete', path });
      present?.delete(path);
    } else if (kind === 'open') {
      const line = Number.parseInt(a.line, 10);
      actions.push(line > 0 ? { type: 'open', path, line } : { type: 'open', path });
    }
  }
  if (packages.length) actions.unshift({ type: 'install', packages: packages.slice(0, MAX_PACKAGES) });

  const cleaned = outside
    .replace(TAG, '')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => held[Number(i)])
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text: cleaned, actions, problems };
}

// An action in a few words (the conversation, the results).
export function actionLabel(a) {
  switch (a.type) {
    case 'install':
      return `Install ${a.packages.join(', ')}`;
    case 'run':
      return `Run ${a.path}${a.cells ? ` (cells ${a.cells.join(', ')})` : ''}`;
    case 'download':
      return `Download ${a.path}${a.as && a.as !== a.path.split('/').pop() ? ` as ${a.as}` : ''}`;
    case 'zip':
      return `Download ${a.paths.map((p) => (p === '.' ? 'the whole project' : p)).join(', ')} as ${a.as || 'a .zip'}`;
    case 'rename':
      return `${a.path.split('/').pop() === a.to.split('/').pop() ? 'Move' : 'Rename'} ${a.path} to ${a.to}`;
    case 'delete':
      return `Delete ${a.path}`;
    case 'open':
      return `Open ${a.path}${a.line ? ` at line ${a.line}` : ''}`;
    case 'panel':
      return `Show ${a.name}`;
    case 'terminal':
      return `Terminal: ${a.command}`;
    default:
      return a.type;
  }
}
