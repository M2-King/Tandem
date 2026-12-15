import { useCallback, useEffect, useRef } from 'react';
import { MAX_STEPS } from './useAssistant.js';
import { actionLabel } from '../lib/aiActions.js';

// What the assistant may do on its own (the mode is chosen in its panel):
//   ask   every action and every change waits for a click
//   safe  changes to project files are applied, and runs, downloads and
//         opening files or panels go ahead (Undo stays); installs, renames
//         wait for a click
//   auto  everything goes ahead
// Deleting a file and terminal commands always wait for a click.
export const AI_MODES = {
  ask: { label: 'Ask each time', short: 'Ask first', note: 'Every change, install, run and file action waits for your click.' },
  safe: {
    label: 'Auto for safe actions',
    short: 'Auto: safe',
    note: 'Changes are applied, and runs, downloads and opening files go ahead (you can undo). Installs, renames, deletes and terminal commands ask.',
  },
  auto: {
    label: 'Auto for everything',
    short: 'Auto: all',
    note: 'Changes, installs, runs and renames go ahead. Deleting files and terminal commands still ask. It stops after 8 steps.',
  },
};
export const AI_MODE_ORDER = ['ask', 'safe', 'auto'];

const ALWAYS_ASK = new Set(['delete', 'terminal']);
const SAFE = new Set(['run', 'download', 'zip', 'open', 'panel']);
export const autoAllowed = (mode, action) => !ALWAYS_ASK.has(action.type) && (mode === 'auto' || (mode === 'safe' && SAFE.has(action.type)));

const FINAL = new Set(['done', 'failed', 'skipped']);
const clip = (text, max) => (text.length > max ? `…${text.slice(-max)}` : text);

// The results the assistant reads next (as the next message of the conversation).
export function resultsText(actions) {
  const lines = ['Results of what you asked Tandem to do:'];
  for (const a of actions) {
    const what = actionLabel(a);
    if (a.status === 'skipped') lines.push(`- ${what}: not done (the developer skipped it).`);
    else if (a.type === 'install') {
      if (a.status === 'done') lines.push(`- ${what}: installed.`);
      else lines.push(`- ${what}: failed. ${a.result?.message || ''}${a.result?.log ? `\npip's last lines:\n${clip(a.result.log, 2500)}` : ''}`);
    } else {
      lines.push(`- ${what}: ${a.result?.summary || (a.status === 'done' ? 'done.' : 'failed.')}${a.result?.detail ? `\n${clip(a.result.detail, 4000)}` : ''}`);
    }
  }
  return lines.join('\n');
}

// Carries out the assistant's actions, on its own or when clicked, as the
// mode says; when every action of an answer has ended, sends the results
// back so the assistant can take the next step (at most MAX_STEPS in a row).
//
// perform: { install(packages, onLog) → { ok, message, log }, run(action) →
// { ok, summary, detail }, act(action, onLog) → { ok, summary, detail } (the
// other actions), stop(action) } (App: the runtime's installer, the script
// runner, the notebook's kernel, the project's files, the terminal).
export function useAssistantActions({ assistant, mode, accept, perform, send }) {
  const latest = useRef({});
  latest.current = { assistant, mode, accept, perform, send };
  const running = useRef(null); // { messageId, actionId, stopped }
  const queue = useRef(Promise.resolve());

  const messageOf = (id) => latest.current.assistant.messages.find((m) => m.id === id);

  // Every action has ended: send the results, unless the person stopped or
  // skipped everything, or the chain is long enough.
  const finish = useCallback((messageId, actions) => {
    const message = messageOf(messageId);
    if (!actions.length || !actions.every((a) => FINAL.has(a.status))) return;
    if (actions.every((a) => a.status === 'skipped') || actions.some((a) => a.stopped)) return;
    const step = (message?.step || 0) + 1;
    if (step > MAX_STEPS) {
      latest.current.assistant.markLimit?.(messageId, resultsText(actions));
      return;
    }
    latest.current.send({ prompt: resultsText(actions), kind: 'results', step });
  }, []);

  const execute = useCallback(async (messageId, actionId) => {
    const { assistant: a, perform: p } = latest.current;
    const action = messageOf(messageId)?.actions?.find((x) => x.id === actionId);
    if (!action || action.status !== 'pending') return null;
    running.current = { messageId, actionId, stopped: false };
    a.updateAction(messageId, actionId, { status: 'running', startedAt: Date.now() });
    let result;
    const onLog = (log) => a.updateAction(messageId, actionId, { log: clip(log, 4000) });
    try {
      result =
        action.type === 'install' ? await p.install(action.packages, onLog) : action.type === 'run' ? await p.run(action) : await p.act(action, onLog);
    } catch (e) {
      result = { ok: false, message: e?.message || String(e), summary: `failed: ${e?.message || e}` };
    }
    const stopped = running.current?.stopped;
    running.current = null;
    const patch = { status: result.ok ? 'done' : 'failed', result, stopped: !!stopped, endedAt: Date.now() };
    a.updateAction(messageId, actionId, patch);
    return { ...action, ...patch };
  }, []);

  // Go through an answer's actions in order: run what may run on its own (or
  // what was just clicked), stop at the first that waits for a click.
  const advance = useCallback(
    (messageId, clicked = null) => {
      queue.current = queue.current.then(async () => {
        const message = messageOf(messageId);
        if (!message?.actions?.length) return;
        const done = new Map();
        for (const action of message.actions) {
          const now = done.get(action.id) || messageOf(messageId)?.actions?.find((x) => x.id === action.id) || action;
          if (FINAL.has(now.status)) continue;
          if (now.status === 'running') return;
          if (now.id !== clicked && !autoAllowed(latest.current.mode, now)) return; // waits for a click
          const ended = await execute(messageId, now.id);
          if (ended) done.set(now.id, ended);
          if (ended?.stopped) break;
          // Let the page catch up (a rename, a delete) before the next action looks at the files.
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        const actions = (messageOf(messageId)?.actions || []).map((x) => done.get(x.id) || x);
        finish(messageId, actions);
      });
      return queue.current;
    },
    [execute, finish]
  );

  // A new answer: apply its change if the mode allows, then its actions.
  const onAnswer = useCallback(
    (res) => {
      if (!res?.messageId) return;
      if (res.proposalId && latest.current.mode !== 'ask') latest.current.accept(res.proposalId);
      if (res.actions?.length) setTimeout(() => advance(res.messageId), 0); // after the answer is in the conversation
    },
    [advance]
  );

  // Clicked: "Install", "Run" (applying the answer's change first, if it waits).
  const approve = useCallback(
    (messageId, actionId) => {
      const message = messageOf(messageId);
      const action = message?.actions?.find((x) => x.id === actionId);
      if (action?.type === 'run' && message.proposalId) {
        const proposal = latest.current.assistant.proposals[message.proposalId];
        if (proposal?.status === 'pending') latest.current.accept(message.proposalId);
      }
      return advance(messageId, actionId);
    },
    [advance]
  );

  const skip = useCallback(
    (messageId, actionId) => {
      latest.current.assistant.updateAction(messageId, actionId, { status: 'skipped' });
      setTimeout(() => advance(messageId), 0);
    },
    [advance]
  );

  const stop = useCallback(() => {
    if (!running.current) return;
    running.current.stopped = true;
    const message = messageOf(running.current.messageId);
    const action = message?.actions?.find((x) => x.id === running.current.actionId);
    if (action) latest.current.perform.stop(action);
  }, []);

  // A new request from the person: what earlier answers still wait for is skipped.
  const skipWaiting = useCallback(() => {
    for (const m of latest.current.assistant.messages) {
      for (const a of m.actions || []) {
        if (a.status === 'pending') latest.current.assistant.updateAction(m.id, a.id, { status: 'skipped', note: 'Skipped: you asked something new.' });
      }
    }
  }, []);

  // Switching to a more automatic mode lets what waits go ahead.
  const previousMode = useRef(mode);
  useEffect(() => {
    if (previousMode.current === mode) return;
    previousMode.current = mode;
    const last = [...latest.current.assistant.messages].reverse().find((m) => m.role === 'assistant');
    if (last?.actions?.some((a) => a.status === 'pending')) advance(last.id);
  }, [mode, advance]);

  // After the step limit: the person looked and wants it to go on.
  const continueChain = useCallback((message) => {
    if (!message?.limitPrompt) return;
    latest.current.assistant.patchLimit?.(message.id);
    latest.current.send({ prompt: message.limitPrompt, kind: 'results', step: 1 });
  }, []);

  return { onAnswer, approve, skip, stop, skipWaiting, continueChain, isRunning: () => !!running.current };
}
