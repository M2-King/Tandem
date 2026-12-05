// Files added to an assistant message (📎, dragged in, pasted): text and code,
// images and PDFs. The chip in the conversation keeps only the name and a
// small preview; the content stays in memory for this session (never in the
// browser's storage) and goes to the AI model with the request.
import { uid } from './id.js';

export const MAX_ATTACHMENTS = 8; // per message
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024; // as given; it is made smaller before sending
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_SENT_BYTES = 20 * 1024 * 1024; // all attachments of one request, as sent (base64)
const IMAGE_EDGE = 1568; // longest side sent: what the models look at anyway
const IMAGE_SENT_BYTES = 3.5 * 1024 * 1024;
const MODEL_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const TEXT_EXTENSIONS = new Set(
  'py pyi ipynb txt md markdown rst csv tsv json jsonl ndjson yaml yml toml ini cfg conf env sql r rmd jl js mjs cjs jsx ts tsx html htm css scss xml svg sh bash zsh bat ps1 c h cpp hpp cc java kt swift go rs rb php pl lua dart scala m tex bib log out err gitignore dockerfile makefile'.split(' ')
);
const IMAGE_EXTENSIONS = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp' };

const store = new Map(); // id → { kind, name, media_type, text | data }

export const attachmentContent = (id) => store.get(id) || null;

const extensionOf = (name) => {
  const base = name.split('/').pop().toLowerCase();
  if (!base.includes('.')) return base; // Makefile, Dockerfile
  return base.slice(base.lastIndexOf('.') + 1);
};

export const formatSize = (bytes) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

function base64Of(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => resolve({ img, done: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('not an image this browser can open'));
    };
    img.src = url;
  });
}

const canvasBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

function draw(img, edge) {
  const scale = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// An image as the models take it: PNG, JPEG, GIF or WebP, at most IMAGE_EDGE
// on its longest side and a few MB (a phone photo, a HEIC from the iPad, a
// big screenshot are redrawn), plus a small preview for the chip.
async function prepareImage(blob, mediaType) {
  const { img, done } = await loadImage(blob);
  try {
    const big = Math.max(img.naturalWidth, img.naturalHeight) > IMAGE_EDGE;
    let out = blob;
    let type = mediaType;
    if (big || !MODEL_IMAGES.has(mediaType) || blob.size > IMAGE_SENT_BYTES) {
      const canvas = draw(img, IMAGE_EDGE);
      type = mediaType === 'image/png' ? 'image/png' : 'image/jpeg';
      out = await canvasBlob(canvas, type, 0.88);
      if (!out || out.size > IMAGE_SENT_BYTES) {
        type = 'image/jpeg';
        out = await canvasBlob(canvas, type, 0.8);
      }
      if (!out) throw new Error('could not be converted');
    }
    const thumb = draw(img, 96).toDataURL('image/jpeg', 0.7);
    return { data: await base64Of(out), media_type: type, thumb, sentBytes: out.size };
  } finally {
    done();
  }
}

// Text, if the bytes are UTF-8 text (a file with an unknown extension).
async function asText(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// A File (or a Blob with a name) → { chip } or { error }. `source`: 'computer' or 'project'.
export async function readAttachment(file, { name = file.name || 'pasted', source = 'computer' } = {}) {
  const ext = extensionOf(name);
  const type = (file.type || '').toLowerCase();
  const id = uid('att');
  const base = { type: 'attachment', id, name, label: name, size: file.size, source };
  try {
    if (type.startsWith('image/') || IMAGE_EXTENSIONS[ext]) {
      if (file.size > MAX_IMAGE_BYTES) return { error: `${name} is too large (${formatSize(file.size)}; images up to ${formatSize(MAX_IMAGE_BYTES)}).` };
      const image = await prepareImage(file, type || IMAGE_EXTENSIONS[ext]);
      store.set(id, { kind: 'image', name, media_type: image.media_type, data: image.data });
      return { chip: { ...base, kind: 'image', thumb: image.thumb, sentBytes: image.sentBytes } };
    }
    if (type === 'application/pdf' || ext === 'pdf') {
      if (file.size > MAX_PDF_BYTES) return { error: `${name} is too large (${formatSize(file.size)}; PDFs up to ${formatSize(MAX_PDF_BYTES)}).` };
      const data = await base64Of(file);
      store.set(id, { kind: 'pdf', name, media_type: 'application/pdf', data });
      return { chip: { ...base, kind: 'pdf', sentBytes: file.size } };
    }
    const known = TEXT_EXTENSIONS.has(ext) || type.startsWith('text/') || /json|xml|javascript|x-python|x-sh|sql|yaml/.test(type);
    if (file.size > MAX_TEXT_BYTES) {
      return { error: known ? `${name} is too large to attach (${formatSize(file.size)}; text files up to 1 MB).` : `${name} isn't a file the assistant can read.` };
    }
    const text = await asText(file);
    if (text === null) {
      const hint = ['xlsx', 'xls', 'ods', 'numbers'].includes(ext)
        ? ' Save the sheet as CSV and attach that.'
        : ['docx', 'doc', 'pages', 'pptx', 'key'].includes(ext)
          ? ' Save it as PDF and attach that.'
          : '';
      return { error: `${name} isn't text, an image or a PDF, so the assistant can't read it.${hint}` };
    }
    store.set(id, { kind: 'text', name, media_type: 'text/plain', text });
    return { chip: { ...base, kind: 'text', lines: text.replace(/\r?\n$/, '').split('\n').length, sentBytes: text.length } };
  } catch (e) {
    return { error: `Couldn't read ${name}: ${e.message}` };
  }
}

// What goes to the model: this message's attachments, then those of earlier
// messages still in memory (newest first), within the limits. Returns
// { attachments, left } (left: names that didn't fit or are gone).
export function attachmentsForRequest(current, earlier = []) {
  const out = [];
  const left = [];
  let bytes = 0;
  const add = (chip, isEarlier) => {
    const content = store.get(chip.id);
    if (!content) {
      if (!isEarlier) left.push(chip.name);
      return;
    }
    const size = content.data ? content.data.length : content.text.length;
    if (out.length >= MAX_ATTACHMENTS || bytes + size > MAX_SENT_BYTES) {
      if (!isEarlier) left.push(chip.name);
      return;
    }
    bytes += size;
    out.push({ ...content, ...(isEarlier ? { earlier: true } : {}) });
  };
  for (const chip of current) add(chip, false);
  const seen = new Set(current.map((c) => c.id));
  for (const chip of earlier) {
    if (seen.has(chip.id)) continue;
    seen.add(chip.id);
    add(chip, true);
  }
  return { attachments: out, left };
}

// For tests: forget everything.
export const clearAttachments = () => store.clear();
