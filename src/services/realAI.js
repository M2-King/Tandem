import { attachmentsForRequest } from '../lib/attachments.js';
import { cellBlocks, notebookReply } from '../lib/notebookChange.js';

// The real assistant: the local runtime asks the AI model chosen in AI
// settings. Same result shapes as the demo service (aiService.js), so the
// review → accept → undo flow is unchanged. Nothing is written or run here:
// the actions it asks for are carried out by the app (useAssistantActions).

const lineText = (l) => (typeof l === 'string' ? l : l?.text ?? '');

// getShared (shared projects): () => Promise<{ file_list, shared_ai } | null>:
// the project's file list, and the owner's shared AI if there is one (used
// when this device has no AI of its own). onShared: how much of it is used.
// getNotebookCells(path): a notebook's cells now (for changes to its cells).
// getCapabilities(): what Tandem can do here for the assistant (aiActions.js):
// it is told only those, and asks for nothing else.
export function createRealAssistant({ backend, getLastRun, getModelLabel, getShared, onShared, getNotebookCells, getCapabilities }) {
  return async function sendRealAssistantRequest({ prompt, intent, context, files, activePath, history, earlierAttachments = [], signal, onStage }) {
    // The files the request is about: the open file, plus any file a context chip names.
    const paths = new Set([activePath, ...context.map((c) => c.path)].filter((p) => p && typeof files[p] === 'string'));
    const sent = Object.fromEntries([...paths].map((p) => [p, files[p]]));
    const target = context.find((c) => c.path && c.type !== 'file')?.path || activePath;
    const run = getLastRun(target);
    // Files added from the computer (or a project's images and PDFs).
    const current = context.filter((c) => c.type === 'attachment');
    const { attachments, left } = attachmentsForRequest(current, earlierAttachments);
    if (left.length) {
      const error = new Error('attachments missing');
      error.userMessage = `${left.join(', ')} ${left.length === 1 ? 'is' : 'are'} no longer here (the page was reloaded since, or there is too much to send at once). Add ${left.length === 1 ? 'it' : 'them'} again. No files were changed.`;
      throw error;
    }

    const reading = [...paths, ...current.map((c) => c.name)];
    onStage?.(reading.length ? `Reading ${reading.join(', ')}` : 'Reading the project');
    onStage?.(`Asking ${getModelLabel() || 'the AI model'}`);
    const shared = (await getShared?.().catch(() => null)) || {};
    const result = await backend.assist(
      {
        prompt,
        intent,
        context: context.filter((c) => c.type !== 'attachment'),
        attachments,
        files: sent,
        active_path: activePath,
        history: history.slice(-12),
        capabilities: getCapabilities?.() || ['install', 'run'],
        ...shared,
        last_run: run
          ? {
              path: run.path,
              status: run.status,
              exit_code: run.exitCode ?? null,
              error: run.error || null,
              output: (run.output || []).map(lineText).join('\n').slice(-6000),
            }
          : null,
      },
      signal
    );

    if (result.shared) onShared?.(result.shared);
    // What it asks Tandem to do (install, run, download, rename, delete, open, show, a command).
    const actions = Array.isArray(result.actions) ? result.actions : [];
    if (result.kind === 'proposal' && typeof files[result.path] !== 'string') {
      // Review works on files that exist; show a new file as code to create.
      return { kind: 'answer', actions, text: `${result.text}\n\nNew file **${result.path}**:\n\n\`\`\`python\n${result.new_content}\`\`\`` };
    }
    if (result.kind === 'proposal' && /\.ipynb$/i.test(result.path)) {
      // A notebook is changed cell by cell, never rewritten as a file.
      return {
        kind: 'answer',
        actions,
        text: `${result.text}\n\n_The model wrote ${result.path} as a whole file instead of changing its cells, so there is nothing to apply. Ask again for the change to the cells._`,
      };
    }
    if (result.kind === 'proposal') {
      onStage?.('Preparing changes');
      return { kind: 'proposal', path: result.path, newContent: result.new_content, text: result.text, summary: result.summary, actions };
    }
    if (result.kind === 'setup') {
      return { kind: 'answer', text: result.text, action: { type: 'open-ai-settings', label: 'Open AI settings' } };
    }
    if (result.kind === 'error') {
      const error = new Error(result.text);
      error.userMessage = `${result.text} No files were changed.`;
      throw error;
    }
    // Changes to a notebook's cells (cell blocks): reviewed and applied cell by cell.
    if (/<tandem-cell\b/.test(result.text || '')) {
      const path = cellBlocks(result.text).blocks[0]?.path;
      const reply = notebookReply(result.text, path && typeof files[path] === 'string' ? (getNotebookCells?.(path) ?? null) : null);
      if (reply?.kind === 'proposal') {
        onStage?.('Preparing changes');
        return { ...reply, actions };
      }
      if (reply) return { ...reply, actions };
    }
    return { kind: 'answer', text: result.text, actions };
  };
}
