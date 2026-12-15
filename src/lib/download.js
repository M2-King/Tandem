// Download a project file: a copy saved where the person chooses. In a
// browser and the desktop app, the usual download (or Save As); on iPad, the
// app takes the file and asks where to save it (WebView.swift, DownloadSaver).

const TEXT_TYPES = {
  ipynb: 'application/x-ipynb+json',
  json: 'application/json',
  csv: 'text/csv',
  html: 'text/html',
  md: 'text/markdown',
};

export const fileName = (path) => path.split('/').pop() || 'download';

// The file as a Blob. text: what the editor holds for it (unsaved edits too),
// or undefined; readRaw(path): its bytes from the project (ArrayBuffer, or null
// if it doesn't exist), where there is a project on disk.
export async function fileBlob(path, { text, readRaw } = {}) {
  if (typeof text === 'string') {
    const ext = path.includes('.') ? path.split('.').pop().toLowerCase() : '';
    return new Blob([text], { type: `${TEXT_TYPES[ext] || 'text/plain'};charset=utf-8` });
  }
  if (!readRaw) throw new Error(`${path} can't be downloaded here.`);
  const bytes = await readRaw(path);
  if (!bytes) throw new Error(`${path} doesn't exist any more.`);
  return new Blob([bytes], { type: 'application/octet-stream' });
}

// Hands the Blob over as a download named `name`.
export function saveBlob(name, blob, doc = globalThis.document) {
  const url = URL.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = url;
  link.download = name;
  link.style.display = 'none';
  doc.body.appendChild(link);
  link.click();
  link.remove();
  // (Kept a while: the browser, or the iPad app, reads it after the click.)
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
