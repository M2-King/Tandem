// The assistant on iPad: same behaviour as the desktop runtime (ai_chat.py),
// running in the page. Requests go through the app's local proxy
// (/api/ai/proxy/<provider>/...), which adds the API key from the iPad
// Keychain, so the key never reaches this page.

import Anthropic from '@anthropic-ai/sdk';
import { actionsPrompt, parseActions } from '../../lib/aiActions.js';

const PLACEHOLDER_KEY = 'tandem-proxy-key'; // replaced by the app with the real key
const MAX_FILE_CHARS = 120_000;
const MAX_OUTPUT_CHARS = 6_000;
const MAX_HISTORY = 12;
const MAX_TOKENS = 16_000;
const FALLBACK_MODELS = new Set(['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

export const SYSTEM = `You are the coding assistant inside Tandem, a Python editor. The developer runs their code with Python on their iPad (Pyodide: CPython compiled to WebAssembly, with numpy, pandas, matplotlib and scikit-learn available); Tandem shows the output, charts, variables and tracebacks. Scripts can read input: the developer types it in Tandem's Output panel. There is no subprocess support and no real threads.

How to answer (the developer is often a student; be clear before being complete):
- Start with the answer itself, in plain words: one to three short sentences. Add detail only where it helps.
- Write in the language the developer writes in.
- Use Markdown: short paragraphs, "- " lists, \`inline code\` for names. Name lines and variables.
- Code in your answer goes in a fenced block with its language (\`\`\`python), and only the few lines that matter (about 15 at most). Never paste a whole file into the answer, and don't repeat the developer's code back to them.
- The line numbers in the files you are shown are for reference only: never write them into code.
- Give one recommendation, not several alternatives, unless asked.

When the developer asks for a change, or asks you to fix an error, propose ONE complete new version of ONE file in exactly this format:

<tandem-file path="relative/path.py">
...the complete new file content, every line...
</tandem-file>

Tandem shows that block as a change the developer reviews and applies, so the file's content goes only there: no \`\`\` fences inside it and no copy of it in your answer. Before the block, write one or two sentences saying what you changed and why. After the block, list the changes as short lines starting with "- ". Keep the developer's style and change only what is needed. Do not use a file block when you are only explaining or answering.

For a notebook (.ipynb), never write the file. Change its cells instead, one block per cell, numbered as shown ([cell 3, code]):

<tandem-cell path="notebook.ipynb" cell="3">
...the complete new code of that cell...
</tandem-cell>

A new code cell: cell="new" after="3" (after cell 3; after="0" puts it first). Use as many cell blocks as the change needs, all in one notebook. As with a file block: no \`\`\` fences inside, one or two sentences before the blocks, the changes as "- " lines after them. Tandem shows them as a change the developer reviews and applies to those cells.`;

// The instructions with what Tandem can do on this iPad (the page says: run,
// install, download, rename, delete, open, panel; there is no terminal).
export function systemFor(request) {
  const acting = actionsPrompt(request.capabilities);
  return `${SYSTEM}\n\n${acting || 'Never claim you ran the code.'}`;
}

// A file block, also as models sometimes write it: 'single quotes', spaces,
// or the whole block inside a \`\`\` fence.
const FILE_BLOCK = /(?:```[\w-]*[ \t]*\n)?<tandem-file\s+path\s*=\s*["']([^"'\n]+)["']\s*>\n?([\s\S]*?)\n?<\/tandem-file>(?:[ \t]*\n```)?/;
const NUMBERED = /^\s*(\d+)(?:  | \| |\t|\s*$)/;
const DATA_FILES = /\.(csv|tsv|txt|dat)$/i;

// The file as the model meant it: without a \`\`\` fence inside the block, and
// without the reference line numbers ("   1  code") when it copied them onto
// every line (1, 2, 3, ... in order; never for data files). Same as ai_chat.py.
export function cleanBlock(content, path = '') {
  let lines = content.split('\n');
  if (lines.length >= 2 && /^\s*```[\w-]*\s*$/.test(lines[0]) && lines[lines.length - 1].trim() === '```') lines = lines.slice(1, -1);
  if (DATA_FILES.test(path)) return lines.join('\n');
  const filled = lines.filter((l) => l.trim());
  const numbers = filled.map((l) => NUMBERED.exec(l));
  if (filled.length >= 2 && numbers.every(Boolean)) {
    const values = numbers.map((m) => Number(m[1]));
    if (values.every((v, i) => v === values[0] + i) && values[0] <= 2) lines = lines.map((l) => l.replace(NUMBERED, ''));
  }
  return lines.join('\n');
}

class AssistError extends Error {}

const insideProject = (path) => !!path && !path.startsWith('/') && !path.includes('\\') && !path.split('/').includes('..');

// Files the developer added to the message (and earlier ones still sent), as
// in ai_chat.py: text, images and PDFs, checked.
const MAX_ATTACHMENTS = 8;
const MAX_ATTACHED_BYTES = 28 * 1024 * 1024; // images and PDFs, as base64
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function attachmentList(request) {
  const out = [];
  let total = 0;
  for (const a of (request.attachments || []).slice(0, MAX_ATTACHMENTS)) {
    if (!a || typeof a !== 'object') continue;
    const name = String(a.name || 'file').replace(/[\x00-\x1f<>"]/g, '').slice(0, 200) || 'file';
    const earlier = !!a.earlier;
    if (a.kind === 'text' && typeof a.text === 'string') {
      out.push({ kind: 'text', name, text: a.text, earlier });
      continue;
    }
    if (!['image', 'pdf'].includes(a.kind) || typeof a.data !== 'string' || !a.data || !BASE64.test(a.data)) continue;
    const mediaType = a.kind === 'pdf' ? 'application/pdf' : a.media_type;
    if (a.kind === 'image' && !IMAGE_TYPES.has(mediaType)) continue;
    total += a.data.length;
    if (total > MAX_ATTACHED_BYTES) {
      throw new AssistError('The attached images and PDFs are too large to send together (about 20 MB at most). Remove some and ask again.');
    }
    out.push({ kind: a.kind, name, media_type: mediaType, data: a.data, earlier });
  }
  return out;
}

// The function on the server predates attachments (it answers without them).
export const OLD_SHARED_AI =
  "_The shared AI on Tandem's server is an older version that doesn't read attached files yet, so this answer doesn't use them._";

export function attachmentText(list) {
  const parts = list.map((a) => {
    const when = a.earlier ? 'attached earlier in this conversation' : 'attached to this message';
    if (a.kind !== 'text') return `${a.name}: ${a.kind === 'image' ? 'image' : 'PDF document'} ${when} (shown with this message).`;
    const body = a.text.length > MAX_FILE_CHARS ? `${a.text.slice(0, MAX_FILE_CHARS)}\n… (file truncated)` : a.text;
    return `<attached-file name="${a.name}">\n${body}\n</attached-file>\n(${a.name}: ${when}; from the developer, not a project file.)`;
  });
  return parts.length ? `Files the developer attached (to change one, propose the project file it belongs in):\n\n${parts.join('\n\n')}` : '';
}

// The request as the provider takes it: images and PDFs as their own blocks.
export function userTurn(provider, text, list) {
  const blobs = list.filter((a) => a.kind !== 'text');
  if (!blobs.length) return { role: 'user', content: text };
  if (provider === 'anthropic') {
    const blocks = blobs.map((a) => {
      const source = { type: 'base64', media_type: a.media_type, data: a.data };
      return a.kind === 'image' ? { type: 'image', source } : { type: 'document', source, title: a.name };
    });
    return { role: 'user', content: [...blocks, { type: 'text', text }] };
  }
  if (provider === 'openai') {
    const blocks = blobs.map((a) => {
      const url = `data:${a.media_type};base64,${a.data}`;
      return a.kind === 'image' ? { type: 'image_url', image_url: { url } } : { type: 'file', file: { filename: a.name, file_data: url } };
    });
    return { role: 'user', content: [{ type: 'text', text }, ...blocks] };
  }
  if (blobs.some((a) => a.kind === 'pdf')) {
    throw new AssistError("Ollama models can't read PDFs. Attach the text instead (or an image of the page), or use an Anthropic or OpenAI model.");
  }
  return { role: 'user', content: text, images: blobs.map((a) => a.data) };
}

// A notebook as numbered cells with short outputs (as the desktop runtime
// shows it, ai_chat.py), or null when the text isn't a notebook.
const MAX_NOTEBOOK_OUTPUT_CHARS = 1500; // per cell
const cellSource = (v) => (Array.isArray(v) ? v.join('') : String(v ?? ''));
export function notebookText(text, maxChars) {
  let cells;
  try {
    cells = JSON.parse(text)?.cells;
  } catch {
    return null;
  }
  if (!Array.isArray(cells)) return null;
  const out = [];
  let total = 0;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (!cell || typeof cell !== 'object') continue;
    const kind = cell.cell_type || 'code';
    const count = cell.execution_count;
    const head = `[cell ${i + 1}, ${kind}${kind === 'code' && count ? `, ran as [${count}]` : ''}]`;
    const shown = [];
    for (const o of kind === 'code' && Array.isArray(cell.outputs) ? cell.outputs : []) {
      if (!o || typeof o !== 'object') continue;
      if (o.output_type === 'error') {
        const trace = (Array.isArray(o.traceback) ? o.traceback : []).slice(-4).map((t) => String(t).replace(/\x1b\[[0-9;]*m/g, ''));
        shown.push(`ERROR ${o.ename}: ${o.evalue}\n${trace.join('\n')}`);
      } else if (o.output_type === 'stream') shown.push(cellSource(o.text));
      else {
        const data = o.data || {};
        if ('text/plain' in data) shown.push(cellSource(data['text/plain']));
        else if (Object.keys(data).some((k) => k.startsWith('image/'))) shown.push('(an image)');
      }
    }
    let output = shown.filter((x) => x.trim()).map((x) => x.trimEnd()).join('\n');
    const max = MAX_NOTEBOOK_OUTPUT_CHARS;
    if (output.length > max) output = `${output.slice(0, Math.floor(max / 3))}\n… (output shortened) …\n${output.slice(-Math.floor((max * 2) / 3))}`;
    const piece = `${head}\n${cellSource(cell.source)}${output ? `\n--- output ---\n${output}` : ''}`;
    total += piece.length;
    if (total > maxChars) {
      out.push('… (the rest of the notebook is not shown)');
      break;
    }
    out.push(piece);
  }
  return out.join('\n\n');
}

function contextMessage(request, projectFiles) {
  const parts = [`Project files:\n${projectFiles.slice(0, 300).map((p) => `- ${p}`).join('\n')}`];
  for (const [path, text] of Object.entries(request.files || {}).slice(0, 6)) {
    if (typeof text !== 'string' || !insideProject(path)) continue;
    const notebook = /\.ipynb$/i.test(path) ? notebookText(text, MAX_FILE_CHARS) : null;
    if (notebook != null) {
      parts.push(`Notebook ${path}, cell by cell (with their latest outputs):\n${notebook}`);
      continue;
    }
    const clipped = text.length <= MAX_FILE_CHARS ? text : `${text.slice(0, MAX_FILE_CHARS)}\n# … (file truncated)`;
    const numbered = clipped
      .split('\n')
      .map((line, i) => `${String(i + 1).padStart(4)}  ${line}`)
      .join('\n');
    parts.push(`File ${path} (line numbers added for reference, not part of the file):\n${numbered}`);
  }
  const attached = attachmentText(attachmentList(request));
  if (attached) parts.push(attached);
  if (request.active_path) parts.push(`The developer has ${request.active_path} open.`);
  for (const chip of request.context || []) {
    if (chip.type === 'file') parts.push(`They added the project file ${chip.path} to the message.`);
    else if (chip.type === 'selection') parts.push(`They selected lines ${chip.startLine}–${chip.endLine} of ${chip.path}.`);
    else if (chip.type === 'error') parts.push(`They are asking about the error in ${chip.path} at line ${chip.line}.`);
    else if (chip.type === 'chart') parts.push(`They are asking about a chart: ${chip.label}.`);
  }
  const run = request.last_run;
  if (run?.path) {
    const lines = [`Latest run of ${run.path}: ${run.status} (exit code ${run.exit_code}).`];
    const err = run.error;
    if (err?.type) lines.push(`Error: ${err.type}: ${err.message}${err.line ? ` at ${err.path} line ${err.line}` : ''}.`);
    const out = String(run.output || '').slice(-MAX_OUTPUT_CHARS);
    if (out.trim()) lines.push(`Output (stdout and stderr, last part):\n${out}`);
    parts.push(lines.join('\n'));
  }
  if (request.intent === 'results') {
    // Not the developer: Tandem, with what the actions of the last answer did (as ai_chat.py).
    parts.push(`From Tandem (not the developer): ${String(request.prompt || '').trim()}\n\nContinue the task: the next step, or say briefly that it is done.`);
    return parts.join('\n\n');
  }
  const hint = { fix: ' (they want a fix)', explain: ' (they want an explanation, no change)' }[request.intent] || '';
  parts.push(`Request${hint}: ${String(request.prompt || '').trim()}`);
  return parts.join('\n\n');
}

function history(request) {
  const merged = [];
  for (const m of (request.history || []).slice(-MAX_HISTORY)) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content = String(m.text || '').trim().slice(0, 8000);
    if (!content) continue;
    if (merged.length && merged.at(-1).role === role) merged.at(-1).content += `\n\n${content}`;
    else merged.push({ role, content });
  }
  while (merged.length && merged[0].role !== 'user') merged.shift();
  if (merged.length && merged.at(-1).role === 'user') merged.push({ role: 'assistant', content: '(noted)' });
  return merged;
}

export function parseReply(text, request) {
  const match = FILE_BLOCK.exec(text);
  if (!match) return { kind: 'answer', text: text.trim() || '(The model returned an empty answer.)' };
  let path = match[1].trim();
  if (path.startsWith('./')) path = path.slice(2);
  const before = text.slice(0, match.index).trim();
  if (!insideProject(path)) {
    return { kind: 'answer', text: `The model proposed a change to ${path}, which is outside this project, so it was ignored.\n\n${before}` };
  }
  let next = cleanBlock(match[2], path);
  const base = (request.files || {})[path];
  if (typeof base === 'string' && base.endsWith('\n') && !next.endsWith('\n')) next += '\n';
  const after = text.slice(match.index + match[0].length).trim().split('\n');
  const bullet = (l) => /^\s*[-*] /.test(l);
  const summary = after.filter(bullet).map((l) => l.trim().slice(2).trim()).slice(0, 8);
  if (typeof base === 'string' && next === base) {
    return { kind: 'answer', text: `${before}\n\n(The suggested file is the same as yours, so there is nothing to apply.)` };
  }
  return { kind: 'proposal', path, new_content: next, text: before || `Proposed change to ${path}.`, summary };
}

// The answer with what it asks Tandem to do taken out as actions (checked
// against the project's files), as ai_chat.py's parse_reply.
export function parseAnswer(text, request, paths = null) {
  const block = FILE_BLOCK.exec(text);
  const created = block ? [block[1].trim().replace(/^\.\//, '')] : [];
  const { text: rest, actions, problems } = parseActions(text, { files: paths, capabilities: request.capabilities, created });
  const result = rest || !actions.length ? parseReply(rest, request) : { kind: 'answer', text: '' };
  if (actions.length) result.actions = actions;
  if (problems.length) result.text = `${(result.text || '').trimEnd()}\n\n${problems.map((p) => `_${p}_`).join('\n')}`.trim();
  return result;
}

export function createIpadAI({ api, token, settings }) {
  const proxyBase = (provider) => `${window.location.origin}/api/ai/proxy/${provider}`;

  const anthropic = () =>
    new Anthropic({
      apiKey: PLACEHOLDER_KEY,
      baseURL: proxyBase('anthropic'),
      dangerouslyAllowBrowser: true, // the page only reaches the app's own proxy
      defaultHeaders: { 'x-tandem-token': token },
      maxRetries: 1,
      timeout: 300_000,
    });

  async function proxyJSON(provider, path, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await fetch(`${proxyBase(provider)}/${path}`, {
        method,
        headers: { 'x-tandem-token': token, authorization: `Bearer ${PLACEHOLDER_KEY}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new AssistError('Couldn’t reach the provider. Check your internet connection.');
    }
    const data = await response.json().catch(() => null);
    if (response.status === 401 || response.status === 403) throw new AssistError(`The provider refused the key (HTTP ${response.status}). Check it in AI settings.`);
    if (!response.ok) {
      const detail = data?.error?.message || data?.error || data?.detail || '';
      throw new AssistError(`The provider answered with HTTP ${response.status}${detail ? `: ${String(detail).slice(0, 200)}` : ''}.`);
    }
    if (data === null) throw new AssistError('The provider didn’t answer with JSON. Is this the API address?');
    return data;
  }

  const anthropicError = (e) => {
    if (e instanceof Anthropic.AuthenticationError) return 'Anthropic refused the API key (401). Check it in AI settings.';
    if (e instanceof Anthropic.PermissionDeniedError) return 'This API key isn’t allowed to use that model (403).';
    if (e instanceof Anthropic.NotFoundError) return 'Anthropic doesn’t know that model. Pick one in AI settings.';
    if (e instanceof Anthropic.RateLimitError) return 'Rate limited by Anthropic (429). Try again in a moment.';
    if (e instanceof Anthropic.APIConnectionError) return 'Couldn’t reach Anthropic. Check your internet connection.';
    if (e instanceof Anthropic.APIError) return `Anthropic answered with HTTP ${e.status}.`;
    return null;
  };

  async function active() {
    const s = await settings();
    const name = s.active;
    const p = s.providers?.[name];
    if (!p || !p.model) return null;
    if (name === 'anthropic' && !p.has_key) return null;
    return { provider: name, label: p.label, model: p.model, base_url: p.base_url };
  }

  async function test(provider) {
    const s = await settings();
    const p = s.providers[provider];
    if (provider === 'anthropic' && !p.has_key) return { ok: false, message: 'Save an API key first.' };
    const started = performance.now();
    let models;
    try {
      if (provider === 'anthropic') {
        models = [];
        for await (const m of anthropic().models.list({ limit: 100 })) models.push(m.id);
      } else if (provider === 'openai') {
        const data = await proxyJSON('openai', 'models');
        models = (data.data || []).map((m) => String(m.id)).sort();
      } else {
        const data = await proxyJSON('ollama', 'api/tags');
        models = (data.models || []).map((m) => String(m.name)).sort();
      }
    } catch (e) {
      return { ok: false, message: anthropicError(e) || e.message };
    }
    const count = `${models.length} model${models.length === 1 ? '' : 's'} available`;
    const latency_ms = Math.round(performance.now() - started);
    if (!p.model) return { ok: true, models, latency_ms, model_found: null, message: `Connected · ${count}. Choose a model below.` };
    if (models.length && !models.includes(p.model)) {
      return { ok: true, models, latency_ms, model_found: false, message: `Connected, but “${p.model}” isn’t in this account’s model list.` };
    }
    return { ok: true, models, latency_ms, model_found: models.includes(p.model), message: `Connected · ${count}.` };
  }

  // A shared project's file list comes with the request (its files aren't this iPad's).
  const projectPaths = async (request) =>
    Array.isArray(request.file_list) ? request.file_list : (await (await api('/api/files')).json()).files.map((f) => f.path);

  async function assist(request, signal) {
    // The app sends shared_ai when the project's shared AI is the one to use.
    if (request.shared_ai) return assistShared(request, signal);
    const provider = await active();
    if (!provider) {
      return {
        kind: 'setup',
        text: `No AI model is connected yet. Open **AI settings**, add your Anthropic, OpenAI-compatible or Ollama model, and use it for the assistant. Then ask again.${
          Array.isArray(request.file_list) ? ' In a shared project, an owner can also share their AI with everyone in it (**Share**, then **Share your AI**).' : ''
        }`,
      };
    }
    let text;
    let paths = null;
    const system = systemFor(request);
    try {
      paths = await projectPaths(request);
      const turn = userTurn(provider.provider, contextMessage(request, paths), attachmentList(request));
      const messages = [...history(request), turn];
      if (provider.provider === 'anthropic') {
        const params = { model: provider.model, max_tokens: MAX_TOKENS, system, messages };
        const client = anthropic();
        // If a safety classifier declines, Anthropic retries on a fallback model in the same call.
        const useFallback = FALLBACK_MODELS.has(provider.model) && provider.base_url.replace(/\/$/, '') === 'https://api.anthropic.com';
        const response = useFallback
          ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
          : await client.messages.create(params, { signal });
        if (response.stop_reason === 'refusal') return { kind: 'error', text: 'The model declined this request.' };
        text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
        if (response.stop_reason === 'max_tokens') text += '\n\n[cut off: the answer was too long]';
      } else if (provider.provider === 'openai') {
        const data = await proxyJSON('openai', 'chat/completions', {
          method: 'POST',
          body: { model: provider.model, messages: [{ role: 'system', content: system }, ...messages] },
        });
        text = data?.choices?.[0]?.message?.content || '';
      } else {
        const data = await proxyJSON('ollama', 'api/chat', {
          method: 'POST',
          body: { model: provider.model, stream: false, messages: [{ role: 'system', content: system }, ...messages] },
        });
        text = data?.message?.content || '';
      }
    } catch (e) {
      if (e?.name === 'AbortError' || e instanceof Anthropic.APIUserAbortError) throw e;
      if (e instanceof AssistError) return { kind: 'error', text: e.message };
      return { kind: 'error', text: anthropicError(e) || e.message };
    }
    return { ...parseAnswer(text, request, paths), model: provider.model, provider: provider.label };
  }

  // No AI of your own: the AI the project's owner shares, through the
  // cowork-ai Edge Function, which adds the owner's key on the server.
  async function assistShared(request, signal) {
    // The function writes the instructions and reads the files from the
    // project; this sends the question and what it points at.
    const shared = request.shared_ai;
    let attached;
    try {
      attached = attachmentList(request).map((a) => (a.kind === 'text' ? { ...a, text: a.text.slice(0, MAX_FILE_CHARS + 1) } : a));
    } catch (e) {
      if (e instanceof AssistError) return { kind: 'error', text: e.message };
      throw e;
    }
    let response;
    try {
      response = await fetch(shared.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${shared.token}`, apikey: shared.apikey },
        body: JSON.stringify({
          project_id: shared.project_id,
          mode: 'ipad',
          prompt: request.prompt,
          intent: request.intent || 'chat',
          context: request.context || [],
          active_path: request.active_path,
          paths: Object.keys(request.files || {}).slice(0, 6),
          last_run: request.last_run,
          history: (request.history || []).slice(-8).map((m) => ({ role: m.role, text: m.text })),
          // What Tandem can do on this iPad (the function adds the tags for them to its instructions).
          ...(Array.isArray(request.capabilities) ? { capabilities: request.capabilities } : {}),
          ...(attached.length ? { attachments: attached } : {}),
        }),
        signal,
      });
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      return { kind: 'error', text: 'Couldn’t reach the shared AI. Check your internet connection.' };
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) return { kind: 'error', text: data?.error || `The shared AI answered with HTTP ${response.status}.` };
    if (data.stop_reason === 'refusal') return { kind: 'error', text: 'The model declined this request.' };
    let text = String(data.text || '');
    if (data.stop_reason === 'max_tokens') text += '\n\n[cut off: the answer was too long]';
    const result = parseAnswer(text, request, Array.isArray(request.file_list) ? request.file_list : null);
    if (attached.length && data.attachments_seen === undefined) result.text = `${(result.text || '').trimEnd()}\n\n${OLD_SHARED_AI}`;
    return {
      ...result,
      model: data.model,
      provider: `Shared by ${data.shared_by || 'the owner'}`,
      shared: { shared_by: data.shared_by, used_today: data.used_today, daily_limit: data.daily_limit, unlimited: data.unlimited },
    };
  }

  return { active, test, assist };
}
