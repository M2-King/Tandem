// Packages for Tandem on iPad: what the project's code imports, what Pyodide
// provides, and the pure-Python packages from PyPI the project keeps in
// .tandem/packages (listed in .tandem/packages.json).

export const PACKAGES_FILE = '.tandem/packages.json';

// Import name → the package that provides it, where they differ. The same as
// IMPORT_TO_PACKAGE in runtime/tandem_runtime/envs.py (a test keeps them equal).
export const IMPORT_TO_PACKAGE = {
  sklearn: 'scikit-learn',
  skimage: 'scikit-image',
  cv2: 'opencv-python',
  PIL: 'pillow',
  yaml: 'pyyaml',
  bs4: 'beautifulsoup4',
  dateutil: 'python-dateutil',
  dotenv: 'python-dotenv',
  Crypto: 'pycryptodome',
  serial: 'pyserial',
  attr: 'attrs',
  jwt: 'PyJWT',
  OpenGL: 'PyOpenGL',
  docx: 'python-docx',
  pptx: 'python-pptx',
  magic: 'python-magic',
  usb: 'pyusb',
  wx: 'wxPython',
  gi: 'PyGObject',
  fitz: 'PyMuPDF',
  mpl_toolkits: 'matplotlib',
  Levenshtein: 'python-Levenshtein',
  sentencepiece: 'sentencepiece',
  'google.protobuf': 'protobuf',
  'google.genai': 'google-genai',
  'google.generativeai': 'google-generativeai',
  jose: 'python-jose',
  multipart: 'python-multipart',
  socks: 'PySocks',
  win32api: 'pywin32',
  win32con: 'pywin32',
  pythoncom: 'pywin32',
};

// Lower-case lookups too ("pil" for PIL), except where the lower-case name is
// a different package on PyPI ("crypto").
const IMPORT_TO_PACKAGE_LOWER = Object.fromEntries(
  Object.entries(IMPORT_TO_PACKAGE)
    .filter(([k]) => k.toLowerCase() !== 'crypto')
    .map(([k, v]) => [k.toLowerCase(), v])
);

// The packages to install for names as code imports them: "sklearn" is
// scikit-learn (the "sklearn" package on PyPI only fails). Extras and
// versions are kept. { specs, notes } (notes: the names changed). Same as
// runtime/tandem_runtime/envs.py package_names.
export function packageNames(specs) {
  const notes = [];
  const out = specs.map((spec) => {
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)([\s\S]*)$/.exec(spec.trim());
    if (!m) return spec;
    const [, name, rest] = m;
    const real = IMPORT_TO_PACKAGE[name] || IMPORT_TO_PACKAGE_LOWER[name.toLowerCase()];
    if (real && real.toLowerCase() !== name.toLowerCase()) {
      notes.push(`${name} is the name you import; the package is ${real}.`);
      return real + rest;
    }
    return spec;
  });
  return { specs: out, notes };
}

// A package name, optional extras and an optional version: nothing else
// (no pip/micropip options, no URLs).
export const PACKAGE_SPEC =
  /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?(?:\[[A-Za-z0-9._-]+(?:,[A-Za-z0-9._-]+)*\])?(?:\s*(?:==|>=|<=|~=|!=|>|<)\s*[A-Za-z0-9.*+!_-]{1,40}(?:\s*,\s*(?:==|>=|<=|~=|!=|>|<)\s*[A-Za-z0-9.*+!_-]{1,40})*)?$/;

export const normName = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

// The name an import is known by: its top-level module, or two parts for a
// namespace whose parts come from different packages (google.protobuf).
export function importKey(full) {
  const parts = full.split('.');
  const two = parts.slice(0, 2).join('.');
  return parts.length > 1 && two in IMPORT_TO_PACKAGE ? two : parts[0];
}

// Imports in Python source, with line numbers (`line`: a number, or what to
// show, e.g. "cell 3"). Relative imports (from . import x) are the project's own.
export function scanImports(text, place = (n) => n) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    const plain = /^\s*import\s+(.+)$/.exec(line);
    if (plain) {
      for (const part of plain[1].split('#')[0].split(',')) {
        const name = part.trim().split(/\s+/)[0];
        if (/^[A-Za-z_][\w.]*$/.test(name)) out.push({ module: importKey(name), top: name.split('.')[0], line: place(i + 1) });
      }
      return;
    }
    const from = /^\s*from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(line);
    if (from) out.push({ module: importKey(from[1]), top: from[1].split('.')[0], line: place(i + 1) });
  });
  return out;
}

// A notebook's imports, cell by cell ("cell 3"), as for the desktop
// (runtime/tandem_runtime/envs.py). IPython lines (%magic, !shell) aren't Python.
export function scanNotebookImports(text) {
  let cells = [];
  try {
    cells = JSON.parse(text).cells || [];
  } catch {
    return [];
  }
  const out = [];
  cells.forEach((cell, i) => {
    if (cell?.cell_type !== 'code') return;
    const source = Array.isArray(cell.source) ? cell.source.join('') : String(cell.source || '');
    const code = source
      .split('\n')
      .map((l) => (/^\s*[%!?]/.test(l) ? '' : l))
      .join('\n');
    out.push(...scanImports(code, () => `cell ${i + 1}`));
  });
  return out;
}

// { pypi: [{ name, version, file, imports }], pyodide: [names] }
export function mergePackages(current, added) {
  const pypi = new Map((current?.pypi || []).map((p) => [normName(p.name), p]));
  for (const p of added.pypi) pypi.set(normName(p.name), p);
  const pyodide = [...new Set([...(current?.pyodide || []), ...added.pyodide])].sort();
  return { pypi: [...pypi.values()].sort((a, b) => a.name.localeCompare(b.name)), pyodide };
}
