// The assistant's changes to a notebook's cells (notebookChange.js).
//   node --test src/lib/notebookChange.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { cellBlocks, changeText, currentText, notebookReply } from './notebookChange.js';

const CELLS = [
  { id: 'a', cell_type: 'code', source: 'values = [3, 4, 5]' },
  { id: 'b', cell_type: 'markdown', source: '## The mean' },
  { id: 'c', cell_type: 'code', source: 'mean = sum(values) / 0\nprint(mean)' },
  { id: 'd', cell_type: 'code', source: 'print("last")' },
];

const ANSWER = `Cell 3 divides by zero.

<tandem-cell path="study.ipynb" cell="3">
mean = sum(values) / len(values)
print(mean)
</tandem-cell>

<tandem-cell path='./study.ipynb' cell="new" after="3">
print("done")
</tandem-cell>

- Divide by \`len(values)\`
- A cell that says it finished`;

test('cell blocks: their cell, path and code; quotes and ./ as models write them', () => {
  const { blocks, before, after } = cellBlocks(ANSWER);
  assert.deepEqual(
    blocks.map(({ path, cell, after: a, code }) => ({ path, cell, after: a, code })),
    [
      { path: 'study.ipynb', cell: 3, after: null, code: 'mean = sum(values) / len(values)\nprint(mean)' },
      { path: 'study.ipynb', cell: 'new', after: 3, code: 'print("done")' },
    ]
  );
  assert.equal(before.trim(), 'Cell 3 divides by zero.');
  assert.match(after, /- Divide by/);
});

test('a ``` fence around or inside a block is not part of the code', () => {
  const fenced = '```python\n<tandem-cell path="n.ipynb" cell="1">\n```python\nx = 1\n```\n</tandem-cell>\n```';
  const { blocks } = cellBlocks(fenced);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].code, 'x = 1');
});

test('an answer with cell blocks becomes a change to review, cell by cell', () => {
  const reply = notebookReply(ANSWER, CELLS);
  assert.equal(reply.kind, 'proposal');
  assert.equal(reply.notebook, true);
  assert.equal(reply.path, 'study.ipynb');
  assert.equal(reply.text, 'Cell 3 divides by zero.');
  assert.deepEqual(reply.summary, ['Divide by `len(values)`', 'A cell that says it finished']);
  assert.deepEqual(reply.changes, [
    { type: 'edit', number: 3, id: 'c', kind: 'code', old: 'mean = sum(values) / 0\nprint(mean)', code: 'mean = sum(values) / len(values)\nprint(mean)' },
    { type: 'new', afterNumber: 3, afterId: 'c', old: '', code: 'print("done")' },
  ]);
  assert.equal(reply.baseContent, '# Cell 3\nmean = sum(values) / 0\nprint(mean)\n\n# New cell after cell 3\n');
  assert.equal(reply.newContent, '# Cell 3\nmean = sum(values) / len(values)\nprint(mean)\n\n# New cell after cell 3\nprint("done")\n');
});

test('what the cells hold now: unchanged before accepting, the new code after', () => {
  const { changes, baseContent, newContent } = notebookReply(ANSWER, CELLS);
  assert.equal(currentText(changes, CELLS), baseContent);
  const after = [CELLS[0], CELLS[1], { ...CELLS[2], source: changes[0].code }, { id: 'n1', cell_type: 'code', source: 'print("done")' }, CELLS[3]];
  assert.equal(currentText(changes, after, ['n1']), newContent);
  // Edited since, or a cell removed: no longer the same.
  assert.notEqual(currentText(changes, [CELLS[0], { ...CELLS[2], source: 'x' }]), baseContent);
  assert.notEqual(currentText(changes, [CELLS[0], CELLS[1], CELLS[3]]), baseContent);
});

test('new cells: at the top, at the end, and several after one cell in order', () => {
  const text = [
    '<tandem-cell path="s.ipynb" cell="new" after="0">\nimport math\n</tandem-cell>',
    '<tandem-cell path="s.ipynb" cell="new">\nprint("end")\n</tandem-cell>',
    '<tandem-cell path="s.ipynb" cell="new" after="1">\nfirst = 1\n</tandem-cell>',
    '<tandem-cell path="s.ipynb" cell="new" after="1">\nsecond = 2\n</tandem-cell>',
  ].join('\n');
  const { changes } = notebookReply(text, CELLS);
  assert.deepEqual(
    changes.map((c) => [c.afterNumber, c.afterId, c.code]),
    [
      [0, null, 'import math'],
      [1, 'a', 'first = 1'],
      [1, 'a', 'second = 2'],
      [4, 'd', 'print("end")'],
    ]
  );
  assert.match(changeText(changes, 'code'), /^# New cell at the top\nimport math\n/);
});

test('the same code as now: nothing to apply', () => {
  const same = '<tandem-cell path="s.ipynb" cell="1">\nvalues = [3, 4, 5]\n</tandem-cell>';
  const reply = notebookReply(`Nothing to change.\n\n${same}`, CELLS);
  assert.equal(reply.kind, 'answer');
  assert.match(reply.text, /nothing to apply/);
});

test("a cell that isn't there, or a notebook that isn't in the project: the code is shown instead", () => {
  const wrong = notebookReply('Fix:\n<tandem-cell path="s.ipynb" cell="9">\nx = 1\n</tandem-cell>', CELLS);
  assert.equal(wrong.kind, 'answer');
  assert.match(wrong.text, /New code for cell 9:\n\n```python\nx = 1\n```/);
  const missing = notebookReply(ANSWER, null);
  assert.equal(missing.kind, 'answer');
  assert.match(missing.text, /New cell after cell 3:/);
  assert.equal(notebookReply('No blocks here.', CELLS), null);
});

test('a Markdown cell can be changed too', () => {
  const reply = notebookReply('<tandem-cell path="s.ipynb" cell="2">\n## The average\n</tandem-cell>', CELLS);
  assert.equal(reply.changes[0].kind, 'markdown');
  assert.match(reply.newContent, /^# Cell 2 \(Markdown\)\n## The average/);
});
