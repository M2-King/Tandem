// Search in the project's files (search.js).
//   node --test src/lib/search.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { matcher, preview, searchFiles } from './search.js';

const FILES = {
  'main.py': 'total = 0\nfor value in data:\n    total += value\nprint("Total:", total)\n',
  'data/notes.txt': 'The totally new plan.\nNothing here.\n',
  'analysis.ipynb': JSON.stringify({
    cells: [
      { cell_type: 'markdown', source: ['# Totals\n', 'We add things up.'] },
      { cell_type: 'code', source: 'x = 1\ntotal = x + 2\n' },
    ],
  }),
  'logo.png': null,
};

test('plain text, any case: every match with its line and column', () => {
  const r = searchFiles(FILES, 'total');
  assert.deepEqual(r.groups.map((g) => [g.path, g.matches.length]), [
    ['main.py', 4],
    ['data/notes.txt', 1],
    ['analysis.ipynb', 2],
  ]);
  assert.equal(r.total, 7);
  assert.equal(r.files, 3);
  const first = r.groups[0].matches[0];
  assert.deepEqual([first.line, first.column, first.length], [1, 0, 5]);
  assert.deepEqual(r.groups[0].matches[1].preview, { before: '', match: 'total', after: ' += value' });
});

test('a notebook is searched by cell, not as JSON', () => {
  const nb = searchFiles(FILES, 'total').groups.find((g) => g.path === 'analysis.ipynb');
  assert.deepEqual(nb.matches.map((m) => [m.cell, m.line, m.column]), [
    [1, 1, 2],
    [2, 2, 0],
  ]);
  assert.equal(searchFiles(FILES, 'cell_type').total, 0, 'not the JSON keys');
});

test('match case, whole word, regular expression', () => {
  assert.equal(searchFiles(FILES, 'Total', { matchCase: true }).total, 2); // "Total:" and "Totals"
  assert.equal(searchFiles(FILES, 'total', { wholeWord: true }).total, 5); // not "totally", not "Totals"
  assert.equal(searchFiles(FILES, 't[a-z]+l\\b', { regex: true }).total, 5); // not "totally", not "Totals"
  const bad = searchFiles(FILES, '(', { regex: true });
  assert.match(bad.error, /isn’t a valid regular expression/);
  // Special characters are plain text unless it's a regular expression.
  assert.equal(searchFiles({ 'a.py': 'x = (1 + 2) * 3\n' }, '(1 + 2)').total, 1);
  assert.equal(searchFiles({ 'a.py': 'naïve café\n' }, 'café', { wholeWord: true }).total, 1);
});

test('limits: per file and in all', () => {
  const many = { 'a.txt': 'x\n'.repeat(500), 'b.txt': 'x\n'.repeat(500) };
  const r = searchFiles(many, 'x', {}, { limit: 300, perFile: 200 });
  assert.equal(r.total, 300);
  assert.equal(r.groups[0].matches.length, 200);
  assert.equal(r.groups[0].more, true);
  assert.equal(r.truncated, true);
});

test('nothing to look for, and a long line shown around its match', () => {
  assert.equal(searchFiles(FILES, '').total, 0);
  assert.equal(matcher('').re, null);
  const line = 'a'.repeat(200) + 'needle' + 'b'.repeat(200);
  const p = preview(line, 200, 6);
  assert.equal(p.match, 'needle');
  assert.ok(p.before.startsWith('…') && p.after.endsWith('…') && p.before.length + p.after.length < 160);
});
