// Bundle Monaco locally (instead of loading it from a CDN) so Tandem works
// offline. Most languages (Python, SQL, Markdown, …) only need the base
// editor worker; JSON, CSS, HTML and JavaScript/TypeScript have their own
// language workers (validation, completion), loaded when such a file opens.
import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices.js';
import { IStorageService } from 'monaco-editor/platform/storage/common/storage.js';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { countPointerClicks, editorTakesPointerDown } from './pointerClicks.js';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

// On iPad: double and triple clicks with a trackpad or mouse (pointerClicks.js).
if (typeof window !== 'undefined' && editorTakesPointerDown()) countPointerClicks(window);

monaco.editor.defineTheme('tandem-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6B7280', fontStyle: 'italic' },
    { token: 'keyword', foreground: '7C3AED' },
    { token: 'string', foreground: '15803D' },
    { token: 'number', foreground: 'B45309' },
  ],
  colors: {
    'editor.background': '#FFFFFF',
    'editor.foreground': '#202124',
    'editorLineNumber.foreground': '#A3A8B1',
    'editorLineNumber.activeForeground': '#202124',
    'editor.lineHighlightBackground': '#F8F9FB',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#CFE0FF',
    'editor.inactiveSelectionBackground': '#E3ECFB',
    'editorCursor.foreground': '#2563EB',
    'editorIndentGuide.background1': '#ECEEF2',
    'editorGutter.background': '#FFFFFF',
    'diffEditor.insertedLineBackground': '#EAF6EE',
    'diffEditor.insertedTextBackground': '#D3EEDC',
    'diffEditor.removedLineBackground': '#FBEAEA',
    'diffEditor.removedTextBackground': '#F6D3D3',
    'scrollbarSlider.background': '#20212418',
    'scrollbarSlider.hoverBackground': '#20212430',
    'focusBorder': '#2563EB',
  },
});

// Calm syntax colours on the near-black workspace: desaturated hues, one
// accent blue for the cursor and selection.
monaco.editor.defineTheme('tandem-dusk', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: 'DFE2E8' },
    { token: 'comment', foreground: '939AA7', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'B9A2E6' },
    { token: 'string', foreground: 'A3CDA6' },
    { token: 'string.escape', foreground: 'D9B98A' },
    { token: 'number', foreground: 'DDB07E' },
    { token: 'delimiter', foreground: 'A4ABB6' },
    { token: 'type', foreground: '8FB0E6' },
  ],
  colors: {
    'editor.background': '#00000000',
    'editor.foreground': '#DFE2E8',
    'editorLineNumber.foreground': '#858C9A',
    'editorLineNumber.activeForeground': '#C9CED8',
    'editor.lineHighlightBackground': '#FFFFFF06',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#809BDC4D',
    'editor.inactiveSelectionBackground': '#809BDC26',
    'editor.selectionHighlightBackground': '#809BDC1F',
    'editor.wordHighlightBackground': '#FFFFFF0F',
    'editorCursor.foreground': '#A9BCEB',
    'editorBracketHighlight.foreground1': '#C9B98F',
    'editorBracketHighlight.foreground2': '#B7A6DA',
    'editorBracketHighlight.foreground3': '#93AEDB',
    'editorBracketMatch.background': '#FFFFFF10',
    'editorBracketMatch.border': '#FFFFFF30',
    'editorIndentGuide.background1': '#FFFFFF0F',
    'editorIndentGuide.activeBackground1': '#FFFFFF24',
    'editorGutter.background': '#00000000',
    'editorWidget.background': '#242831',
    'editorWidget.border': '#FFFFFF1A',
    'editorHoverWidget.background': '#242831',
    'editorHoverWidget.border': '#FFFFFF1A',
    'editorSuggestWidget.background': '#242831',
    'editorSuggestWidget.border': '#FFFFFF1A',
    'editorSuggestWidget.selectedBackground': '#809BDC33',
    'diffEditor.insertedLineBackground': '#6FBF8E12',
    'diffEditor.insertedTextBackground': '#6FBF8E14',
    'diffEditor.removedLineBackground': '#E5776F14',
    'diffEditor.removedTextBackground': '#E5776F1C',
    'diffEditorGutter.insertedLineBackground': '#6FBF8E2E',
    'diffEditorGutter.removedLineBackground': '#E5776F2E',
    'diffEditor.diagonalFill': '#FFFFFF0D',
    'scrollbarSlider.background': '#FFFFFF17',
    'scrollbarSlider.hoverBackground': '#FFFFFF26',
    'scrollbarSlider.activeBackground': '#FFFFFF33',
    'scrollbar.shadow': '#00000000',
    'minimap.background': '#00000000',
    'focusBorder': '#809BDC',
  },
});

loader.config({ monaco });

// JetBrains Mono loads asynchronously; re-measure once it arrives so the
// cursor and selection line up with the glyphs.
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => monaco.editor.remeasureFonts());
}

// A suggestion's notes (signature and documentation) show beside the list, as
// in VS Code once they are opened; hiding them (Ctrl+Space or the arrow on a
// suggestion) is remembered. Monaco keeps that choice only until Tandem closes.
const NOTES_KEY = 'tandem.suggestionNotes';
let notesSet = false;
monaco.editor.onDidCreateEditor(() => {
  if (notesSet) return;
  notesSet = true;
  try {
    const storage = StandaloneServices.get(IStorageService);
    let shown = true;
    try {
      shown = localStorage.getItem(NOTES_KEY) !== 'hidden';
    } catch {}
    storage.store('expandSuggestionDocs', shown, 0 /* profile */, 0 /* user */);
    storage.onDidChangeValue(0, 'expandSuggestionDocs')(() => {
      try {
        localStorage.setItem(NOTES_KEY, storage.getBoolean('expandSuggestionDocs', 0, true) ? 'shown' : 'hidden');
      } catch {}
    });
  } catch {
    // An internal of Monaco moved: the notes open with Ctrl+Space instead.
  }
});

export { monaco };
