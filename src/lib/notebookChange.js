// The assistant's changes to a notebook: new code for some cells, and new
// code cells, written in its answer as cell blocks:
//
//   <tandem-cell path="study.ipynb" cell="3">
//   ...the complete new code of cell 3...
//   </tandem-cell>
//   <tandem-cell path="study.ipynb" cell="new" after="3">
//   ...a new code cell after cell 3 (after="0": at the top)...
//   </tandem-cell>
//
// Cells are numbered from 1, markdown cells too, as the assistant is shown
// them. The change is reviewed as a diff of those cells only and applied to
// the cells themselves (NotebookSession.applyCode), never as a rewrite of the
// notebook file: outputs, other cells and teammates' typing stay as they are.

const BLOCK = /(?:```[\w-]*[ \t]*\n)?<tandem-cell\b([^>]*)>\n?([\s\S]*?)\n?<\/tandem-cell>(?:[ \t]*\n```)?/g;

const attr = (attrs, name) => new RegExp(`\\b${name}\\s*=\\s*["']([^"'\\n]*)["']`).exec(attrs)?.[1]?.trim();

// The code as the model meant it: without a ``` fence written inside the block.
function clean(code) {
  const lines = code.split('\n');
  if (lines.length >= 2 && /^\s*```[\w-]*\s*$/.test(lines[0]) && lines.at(-1).trim() === '```') return lines.slice(1, -1).join('\n');
  return code;
}

// The cell blocks in an answer: [{ path, cell: n | 'new', after: n | null, code }] and the text around them.
export function cellBlocks(text) {
  const blocks = [];
  let first = -1;
  let last = 0;
  for (const m of text.matchAll(BLOCK)) {
    const cell = attr(m[1], 'cell') || '';
    const after = attr(m[1], 'after');
    blocks.push({
      path: (attr(m[1], 'path') || '').replace(/^\.\//, ''),
      cell: /^new$/i.test(cell) ? 'new' : /^\d{1,4}$/.test(cell) ? Number(cell) : null,
      after: after != null && /^\d{1,4}$/.test(after) ? Number(after) : null,
      code: clean(m[2]),
      start: m.index,
      end: m.index + m[0].length,
    });
    if (first < 0) first = m.index;
    last = m.index + m[0].length;
  }
  return { blocks, before: first < 0 ? text : text.slice(0, first), after: first < 0 ? '' : text.slice(last) };
}

const header = (c) =>
  c.type === 'new' ? (c.afterNumber ? `# New cell after cell ${c.afterNumber}` : '# New cell at the top') : `# Cell ${c.number}${c.kind === 'markdown' ? ' (Markdown)' : ''}`;

// The cells of a change as one text, for the review's diff: each cell under a
// "# Cell 3" line, with its code before (side 'old') or after ('code').
export function changeText(changes, side) {
  return `${changes.map((c) => `${header(c)}\n${(side === 'old' ? c.old : c.code) ?? ''}`.trimEnd()).join('\n\n')}\n`;
}

// What those cells hold now, in the same form (to tell whether the notebook
// changed since: before accepting, `inserted` is empty and new cells count as
// empty, as in changeText(changes, 'old')).
export function currentText(changes, cells, inserted = []) {
  const byId = new Map((cells || []).map((c) => [c.id, c]));
  let added = 0;
  return changeText(
    changes.map((c) => {
      if (c.type === 'new') {
        const id = inserted[added++];
        return { ...c, old: id ? (byId.get(id)?.source ?? '\0removed') : '' };
      }
      return { ...c, old: byId.has(c.id) ? byId.get(c.id).source : '\0removed' };
    }),
    'old'
  );
}

// An answer with cell blocks for one notebook → a proposal (or an answer that
// shows the code, when it can't be one). `cells`: the notebook's cells now
// ([{ id, cell_type, source }]), or null when it isn't in the project.
export function notebookReply(text, cells) {
  const { blocks, before, after } = cellBlocks(text);
  if (!blocks.length) return null;
  const path = blocks[0].path;
  const summary = after
    .split('\n')
    .filter((l) => /^\s*[-*] /.test(l))
    .map((l) => l.replace(/^\s*[-*] /, '').trim())
    .slice(0, 8);
  const extra = after
    .split('\n')
    .filter((l) => !/^\s*[-*] /.test(l))
    .join('\n')
    .trim();
  const shown = () => ({
    kind: 'answer',
    text: [
      before.trim(),
      ...blocks.map((b) => `${b.cell === 'new' ? `New cell${b.after ? ` after cell ${b.after}` : ''}` : b.cell ? `New code for cell ${b.cell}` : 'New code'}:\n\n\`\`\`python\n${b.code}\n\`\`\``),
      after.trim(),
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
  if (!cells || blocks.some((b) => b.path !== path || (b.cell !== 'new' && !(b.cell >= 1 && b.cell <= cells.length)))) return shown();
  const changes = [];
  const order = (c) => (c.type === 'new' ? (c.afterNumber ?? cells.length) + 0.5 : c.number);
  for (const b of blocks) {
    if (b.cell === 'new') {
      const afterNumber = Math.min(Math.max(b.after ?? cells.length, 0), cells.length);
      changes.push({ type: 'new', afterNumber, afterId: afterNumber ? cells[afterNumber - 1].id : null, old: '', code: b.code });
    } else {
      const cell = cells[b.cell - 1];
      const existing = changes.find((c) => c.type === 'edit' && c.id === cell.id);
      if (existing) existing.code = b.code;
      else changes.push({ type: 'edit', number: b.cell, id: cell.id, kind: cell.cell_type, old: cell.source, code: b.code });
    }
  }
  const real = changes
    .map((c, i) => ({ c, i }))
    .sort((a, b) => order(a.c) - order(b.c) || a.i - b.i)
    .map(({ c }) => c)
    .filter((c) => c.type === 'new' || c.code !== c.old);
  if (!real.length) {
    return { kind: 'answer', text: `${[before.trim(), extra].filter(Boolean).join('\n\n')}\n\n(The suggested cells are the same as yours, so there is nothing to apply.)`.trim() };
  }
  const numbers = real.map((c) => (c.type === 'new' ? 'a new cell' : `cell ${c.number}`));
  return {
    kind: 'proposal',
    notebook: true,
    path,
    changes: real,
    baseContent: changeText(real, 'old'),
    newContent: changeText(real, 'code'),
    text: before.trim() || `Proposed change to ${numbers.join(', ')} of ${path}.`,
    summary,
  };
}
