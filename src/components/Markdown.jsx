import { useCallback } from 'react';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';

// The assistant's answers: Markdown as models write it (GitHub style):
// paragraphs, headings, lists (numbered too), tables, quotes, links, and
// code blocks: in their own box with the language and a Copy button; a long
// one folded, so the answer reads first. Sanitized like notebook Markdown:
// no scripts, no event handlers, no styles.

const LONG_CODE = 18; // lines: longer blocks start folded

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const md = new Marked({
  gfm: true,
  breaks: true, // a single line break in an answer is a line break
  renderer: {
    code({ text, lang }) {
      const code = String(text || '').replace(/\n+$/, '');
      const language = String(lang || '').trim().split(/\s+/)[0];
      const lines = code.split('\n').length;
      const head =
        `<div class="md-code-head"><span class="md-code-lang">${escape(language || 'code')}</span>` +
        `<button type="button" class="md-copy" aria-label="Copy the code">Copy</button></div>`;
      const block = `<div class="md-code">${head}<pre><code>${escape(code)}</code></pre></div>`;
      if (lines <= LONG_CODE) return block;
      return `<details class="md-code-long"><summary>${escape(language || 'Code')} · ${lines} lines</summary>${block}</details>`;
    },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      const safe = /^https?:\/\//i.test(href || '') ? href : null;
      if (!safe) return inner;
      return `<a href="${escape(safe)}"${title ? ` title="${escape(title)}"` : ''} target="_blank" rel="noopener noreferrer">${inner}</a>`;
    },
    html({ text }) {
      return escape(text); // raw HTML in an answer is shown, not used
    },
  },
});

const clean = (html) =>
  DOMPurify.sanitize(html, { FORBID_TAGS: ['style', 'iframe', 'form', 'img', 'input'], FORBID_ATTR: ['style'], ADD_ATTR: ['target'] });

export function markdownHtml(text) {
  return clean(md.parse(String(text || '')));
}

export default function Markdown({ text }) {
  // Copy: the code of the block the button is in.
  const onClick = useCallback((e) => {
    const button = e.target.closest?.('.md-copy');
    if (!button) return;
    const code = button.closest('.md-code')?.querySelector('pre code')?.textContent ?? '';
    navigator.clipboard?.writeText(code).then(
      () => {
        button.textContent = 'Copied';
        setTimeout(() => (button.textContent = 'Copy'), 1500);
      },
      () => {
        button.textContent = 'Couldn’t copy';
      }
    );
  }, []);
  return <div className="md md-rendered md-chat" onClick={onClick} dangerouslySetInnerHTML={{ __html: markdownHtml(text) }} />;
}

// One line of a change's summary (ProposalCard): `code` and **bold** only.
export function formatInline(text, keyPrefix) {
  const parts = String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
  return parts.map((part, i) => {
    const key = `${keyPrefix}-${i}`;
    if (part.startsWith('**')) return <strong key={key}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`')) return <code key={key}>{part.slice(1, -1)}</code>;
    return part;
  });
}
