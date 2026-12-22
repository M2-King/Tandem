// Search in the project's files (the Search panel): every text file the
// editor holds, and a notebook's cells (by cell, not its JSON). Plain text by
// default; match case, whole word and regular expressions on request.

const MAX_PREVIEW = 140; // characters of a line shown around a match

// The query as a regular expression (g, and i unless match case), or an
// error message for an invalid regular expression.
export function matcher(query, { matchCase = false, wholeWord = false, regex = false } = {}) {
  if (!query) return { re: null };
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  try {
    return { re: new RegExp(source, `g${matchCase ? '' : 'i'}u`) };
  } catch (e) {
    if (!regex) {
      // (Without the u flag, for a plain search Unicode-aware escaping can't break.)
      return { re: new RegExp(source.replace(/\\p\{L\}\\p\{N\}/g, '\\w'), `g${matchCase ? '' : 'i'}`) };
    }
    return { error: `That isn’t a valid regular expression: ${String(e.message).replace(/^Invalid regular expression: /, '')}` };
  }
}

// One line's text around a match: { before, match, after } (cut with … when long).
export function preview(line, column, length) {
  const start = column;
  const end = column + length;
  let from = 0;
  let to = line.length;
  if (line.length > MAX_PREVIEW) {
    from = Math.max(0, start - 40);
    to = Math.min(line.length, Math.max(end + 40, from + MAX_PREVIEW));
  }
  const lead = line.slice(from, start).replace(/^\s+/, '');
  return {
    before: (from > 0 ? '…' : '') + lead,
    match: line.slice(start, end),
    after: line.slice(end, to) + (to < line.length ? '…' : ''),
  };
}

// The matches in a text: [{ line (from 1), column (from 0), length, preview }].
export function searchText(text, re, max = Infinity) {
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const line = lines[i].replace(/\r$/, '');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line)) && out.length < max) {
      if (!m[0].length) {
        re.lastIndex += 1; // (an empty match: move on)
        if (re.lastIndex > line.length) break;
        continue;
      }
      out.push({ line: i + 1, column: m.index, length: m[0].length, preview: preview(line, m.index, m[0].length) });
    }
  }
  return out;
}

const sourceOf = (cell) => (Array.isArray(cell.source) ? cell.source.join('') : String(cell.source || ''));

// Every file at once: { groups: [{ path, matches, more }], total, files, truncated, error }.
// files: { path: text } (files the editor can't show as text are left out);
// a notebook's matches carry its cell number (from 1).
export function searchFiles(files, query, options = {}, { limit = 2000, perFile = 200 } = {}) {
  const { re, error } = matcher(query, options);
  if (error) return { groups: [], total: 0, files: 0, truncated: false, error };
  if (!re) return { groups: [], total: 0, files: 0, truncated: false };
  const groups = [];
  let total = 0;
  let truncated = false;
  for (const [path, text] of Object.entries(files)) {
    if (typeof text !== 'string') continue;
    if (total >= limit) {
      truncated = true;
      break;
    }
    const room = Math.min(perFile, limit - total);
    let matches = [];
    let more = false;
    let cells = null;
    if (/\.ipynb$/i.test(path)) {
      try {
        cells = JSON.parse(text).cells;
      } catch {
        cells = null;
      }
    }
    if (Array.isArray(cells)) {
      for (let i = 0; i < cells.length && matches.length <= room; i++) {
        for (const m of searchText(sourceOf(cells[i]), re, room + 1 - matches.length)) matches.push({ ...m, cell: i + 1 });
      }
    } else {
      matches = searchText(text, re, room + 1);
    }
    if (matches.length > room) {
      matches = matches.slice(0, room);
      more = true;
      truncated = true;
    }
    if (matches.length) {
      groups.push({ path, matches, more });
      total += matches.length;
    }
  }
  return { groups, total, files: groups.length, truncated };
}
