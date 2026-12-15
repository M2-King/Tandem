// What the assistant asks Tandem to do (aiActions.js).
//   node --test src/lib/aiActions.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { actionsPrompt, cellNumbers, parseActions, safeTarget } from './aiActions.js';

const ALL = ['install', 'run', 'download', 'rename', 'delete', 'open', 'panel', 'terminal'];
const FILES = ['main.py', 'data/sales.csv', 'notes.ipynb', 'old.py'];

test('every kind of action, in order, installs first', () => {
  const text = [
    'I tidied the project.',
    '<tandem-rename path="old.py" to="src/helpers.py"/>',
    '<tandem-download path="data/sales.csv" as="sales-2026.csv"/>',
    '<tandem-delete path="main.py"/>',
    '<tandem-open path="src/helpers.py" line="12"/>',
    '<tandem-panel name="Terminal"/>',
    '<tandem-terminal>\ngit status --short\n</tandem-terminal>',
    '<tandem-install packages="requests, numpy<2"/>',
    '<tandem-run path="notes.ipynb" cells="2-3"/>',
  ].join('\n');
  const { text: left, actions, problems } = parseActions(text, { files: FILES, capabilities: ALL });
  assert.equal(left, 'I tidied the project.');
  assert.deepEqual(problems, []);
  assert.deepEqual(actions, [
    { type: 'install', packages: ['requests', 'numpy<2'] },
    { type: 'rename', path: 'old.py', to: 'src/helpers.py' },
    { type: 'download', path: 'data/sales.csv', as: 'sales-2026.csv' },
    { type: 'delete', path: 'main.py' },
    { type: 'open', path: 'src/helpers.py', line: 12 },
    { type: 'panel', name: 'terminal' },
    { type: 'terminal', command: 'git status --short' },
    { type: 'run', path: 'notes.ipynb', cells: [2, 3] },
  ]);
});

test('later actions see earlier renames and deletes, and a file the answer creates', () => {
  const ok = parseActions('<tandem-rename path="old.py" to="new.py"/>\n<tandem-run path="new.py"/>', { files: FILES, capabilities: ALL });
  assert.deepEqual(ok.actions.map((a) => a.type), ['rename', 'run']);
  const gone = parseActions('<tandem-delete path="old.py"/>\n<tandem-run path="old.py"/>', { files: FILES, capabilities: ALL });
  assert.deepEqual(gone.actions.map((a) => a.type), ['delete']);
  assert.match(gone.problems[0], /isn’t a file in this project/);
  const made = parseActions('<tandem-run path="fresh.py"/>', { files: FILES, capabilities: ALL, created: ['fresh.py'] });
  assert.deepEqual(made.actions, [{ type: 'run', path: 'fresh.py' }]);
});

test('only what this device can do: the iPad has no terminal', () => {
  const ipad = ALL.filter((c) => c !== 'terminal');
  const r = parseActions('<tandem-terminal command="ls"/>\n<tandem-panel name="terminal"/>\n<tandem-open path="main.py"/>', { files: FILES, capabilities: ipad });
  assert.deepEqual(r.actions, [{ type: 'open', path: 'main.py' }]);
  assert.equal(r.problems.length, 2);
  assert.match(r.problems[0], /terminal commands/);
  assert.doesNotMatch(actionsPrompt(ipad), /tandem-terminal/);
  assert.match(actionsPrompt(ALL), /tandem-terminal/);
  assert.equal(actionsPrompt([]), '');
  // An older page that doesn't say: installs and runs, as before.
  assert.deepEqual(parseActions('<tandem-delete path="main.py"/>', { files: FILES }).actions, []);
});

test('tags in code (a fence, a file block, a cell block) are code, not actions', () => {
  const text = 'Use it like this:\n```\n<tandem-delete path="main.py"/>\n```\n<tandem-file path="main.py">\nx = "<tandem-run path=\\"main.py\\"/>"\n</tandem-file>';
  const r = parseActions(text, { files: FILES, capabilities: ALL });
  assert.deepEqual(r.actions, []);
  assert.equal(r.text, text);
});

test('names that would leave the project or hide a file are refused', () => {
  for (const bad of ['/etc/passwd', '../x.py', 'a/../../x.py', '.env', 'src/.hidden/x.py', 'C:/x.py', '']) assert.equal(safeTarget(bad), null, bad);
  assert.equal(safeTarget('./src\\x.py'), 'src/x.py');
  const r = parseActions('<tandem-rename path="old.py" to="../evil.py"/>\n<tandem-rename path="old.py" to="main.py"/>', { files: FILES, capabilities: ALL });
  assert.deepEqual(r.actions, []);
  assert.equal(r.problems.length, 2);
  // A download's name is only a name.
  assert.deepEqual(parseActions('<tandem-download path="main.py" as="../../x.py"/>', { files: FILES, capabilities: ALL }).actions, [
    { type: 'download', path: 'main.py', as: 'x.py' },
  ]);
});

test('one run and one terminal command per answer; odd packages left out', () => {
  const r = parseActions(
    '<tandem-run path="main.py"/>\n<tandem-run path="old.py"/>\n<tandem-terminal>ls</tandem-terminal>\n<tandem-terminal>pwd</tandem-terminal>\n<tandem-install packages="good rm -rf"/>',
    { files: FILES, capabilities: ALL }
  );
  assert.deepEqual(r.actions, [{ type: 'install', packages: ['good', 'rm'] }, { type: 'run', path: 'main.py' }, { type: 'terminal', command: 'ls' }]);
  assert.equal(r.problems.length, 3);
});

test('a .zip of files and folders, with the download ability', () => {
  const files = ['main.py', 'data/a.csv', 'data/raw/b.csv', 'notes.ipynb'];
  const r = parseActions('Zipped.\n<tandem-zip paths="main.py data/ nope" as="../bundle"/>\n<tandem-zip paths="*"/>', { files, capabilities: ALL });
  assert.deepEqual(r.actions, [{ type: 'zip', paths: ['main.py', 'data'], as: 'bundle.zip' }, { type: 'zip', paths: ['.'] }]);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /nope isn’t a file or folder/);
  assert.match(actionsPrompt(['download']), /<tandem-zip /);
  assert.doesNotMatch(actionsPrompt(['run']), /<tandem-zip /);
  assert.deepEqual(parseActions('<tandem-zip paths="main.py"/>', { files, capabilities: ['run'] }).actions, []);
});

test('cell numbers', () => {
  assert.deepEqual(cellNumbers('1, 4, 7-8'), [1, 4, 7, 8]);
  assert.equal(cellNumbers('x'), null);
  assert.equal(cellNumbers(''), null);
});

test("shared projects' assistant gives the same instructions", () => {
  // The function is one file (pasted into Supabase): its copy sits between markers.
  const source = fs.readFileSync(new URL('../../supabase/functions/cowork-ai/index.ts', import.meta.url), 'utf8');
  const region = /\/\/ --- Acting in Tandem[^\n]*\n([\s\S]*?)\/\/ --- end of acting in Tandem ---/.exec(source)?.[1];
  assert.ok(region, 'the copy in supabase/functions/cowork-ai/index.ts');
  const theirs = new Function(`${region}\nreturn actionsPrompt;`)();
  for (const caps of [ALL, ALL.filter((c) => c !== 'terminal'), ['run'], [], undefined]) assert.equal(theirs(caps), actionsPrompt(caps), JSON.stringify(caps));
});
