/**
 * CodeMirror 6 setup: python highlighting, bracket matching, autocompletion,
 * search, folding. Colours come from CSS variables so the theme switch is free.
 */

import { EditorState, Compartment, StateEffect, StateField, RangeSet } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  GutterMarker,
  lineNumberMarkers,
  Decoration,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { python } from '@codemirror/lang-python';
import {
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  foldGutter,
  foldKeymap,
  indentUnit,
} from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches, search } from '@codemirror/search';
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
} from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';

/* ---- the failing line, marked in the gutter and on the row ---- */
const setErrorLine = StateEffect.define();

const errorLineField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setErrorLine)) return effect.value;
    }
    if (tr.docChanged && value) return null;
    return value;
  },
});

class ErrorNumberMarker extends GutterMarker {
  elementClass = 'cm-errGutterLine';
}
const errorNumberMarker = new ErrorNumberMarker();

const errorNumberMarkers = lineNumberMarkers.compute([errorLineField], (state) => {
  const lineNumber = state.field(errorLineField);
  if (!lineNumber || lineNumber < 1 || lineNumber > state.doc.lines) return RangeSet.empty;
  return RangeSet.of([errorNumberMarker.range(state.doc.line(lineNumber).from)]);
});

const errorLineDecorations = EditorView.decorations.compute([errorLineField], (state) => {
  const lineNumber = state.field(errorLineField);
  if (!lineNumber || lineNumber < 1 || lineNumber > state.doc.lines) return Decoration.none;
  return Decoration.set([Decoration.line({ class: 'cm-errorLine' }).range(state.doc.line(lineNumber).from)]);
});

const highlight = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syn-com)', fontStyle: 'italic' },
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: 'var(--syn-kw)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syn-fn)' },
  { tag: [t.className, t.typeName, t.namespace], color: 'var(--syn-fn)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--syn-str)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--syn-num)' },
  { tag: [t.operator, t.punctuation, t.separator], color: 'var(--syn-op)' },
  { tag: [t.variableName, t.propertyName, t.attributeName], color: 'var(--c-text)' },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: 'var(--c-text)' },
  { tag: t.self, color: 'var(--syn-self)' },
  { tag: t.annotation, color: 'var(--syn-decorator)' },
  { tag: t.meta, color: 'var(--c-faint)' },
  { tag: t.invalid, color: 'var(--c-red)' },
]);

const theme = EditorView.theme({
  '&': {
    color: 'var(--c-text)',
    backgroundColor: 'transparent',
    height: '100%',
    fontSize: '13.2px',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.65',
    overflow: 'auto',
  },
  '.cm-content': {
    caretColor: 'var(--c-pink)',
    padding: '12px 0 45vh',
  },
  '.cm-line': { padding: '0 16px 0 4px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--c-pink)', borderLeftWidth: '2px' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'color-mix(in oklab, var(--c-lilac) 26%, transparent)',
  },
  '.cm-activeLine': { backgroundColor: 'color-mix(in oklab, var(--c-text) 3.5%, transparent)' },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--c-faint)',
    border: 'none',
    paddingRight: '2px',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--c-text-2)',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 2px 0 12px',
    minWidth: '26px',
    fontSize: '11.5px',
  },
  '.cm-foldGutter .cm-gutterElement': { padding: '0 4px', color: 'var(--c-faint)' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--c-surface-3)',
    border: '1px solid var(--c-line)',
    color: 'var(--c-text-2)',
    borderRadius: '5px',
    padding: '0 5px',
    margin: '0 2px',
  },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'color-mix(in oklab, var(--c-mint) 18%, transparent)',
    outline: '1px solid color-mix(in oklab, var(--c-mint) 40%, transparent)',
    borderRadius: '3px',
  },
  '.cm-nonmatchingBracket': { color: 'var(--c-red)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--c-surface-3)',
    border: '1px solid var(--c-line-strong)',
    borderRadius: '10px',
    boxShadow: 'var(--shadow-2)',
    overflow: 'hidden',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily: 'var(--font-mono)',
    fontSize: '12.5px',
    maxHeight: '16em',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '4px 8px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--c-pink-soft)',
    color: 'var(--c-text)',
  },
  '.cm-completionIcon': { opacity: '.6' },
  '.cm-panels': {
    backgroundColor: 'var(--c-surface-2)',
    color: 'var(--c-text)',
    border: 'none',
    borderBottom: '1px solid var(--c-line)',
  },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--c-line)' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': {
    fontFamily: 'var(--font-ui)',
    fontSize: '12px',
  },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in oklab, var(--c-amber) 26%, transparent)',
    borderRadius: '3px',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in oklab, var(--c-amber) 50%, transparent)',
  },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in oklab, var(--c-mint) 16%, transparent)' },
  '.cm-placeholder': { color: 'var(--c-faint)' },
});

export function createEditor({ parent, doc = '', onChange = () => {}, onRun = () => {}, onCursor = () => {} }) {
  const editable = new Compartment();
  const wrapping = new Compartment();
  const state = EditorState.create({
    doc,
    extensions: [
      lineNumbers(),
      errorNumberMarkers,
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      indentOnInput(),
      indentUnit.of('    '),
      bracketMatching(),
      closeBrackets(),
      autocompletion({ activateOnTyping: true }),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      python(),
      syntaxHighlighting(highlight),
      editable.of(EditorView.editable.of(true)),
      theme,
      errorLineField,
      errorLineDecorations,
      wrapping.of(EditorView.lineWrapping),
      keymap.of([
        {
          key: 'Mod-Enter',
          run: () => {
            onRun();
            return true;
          },
        },
        {
          key: 'Shift-Mod-Enter',
          run: () => {
            onRun();
            return true;
          },
        },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) onChange(update.state.doc.toString());
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          onCursor({ line: line.number, col: head - line.from + 1 });
        }
      }),
    ],
  });

  const view = new EditorView({ state, parent });

  return {
    view,
    focus: () => view.focus(),
    getDoc: () => view.state.doc.toString(),
    setDoc(next) {
      const current = view.state.doc.toString();
      if (current === next) return;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
        selection: { anchor: Math.min(view.state.selection.main.head, next.length) },
      });
    },
    setErrorLine(lineNumber) {
      view.dispatch({ effects: setErrorLine.of(lineNumber || null) });
    },
    jumpTo(lineNumber) {
      if (!lineNumber || lineNumber < 1 || lineNumber > view.state.doc.lines) return;
      const line = view.state.doc.line(lineNumber);
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
      });
      view.focus();
    },
    setWrap(on) {
      view.dispatch({
        effects: wrapping.reconfigure(on ? EditorView.lineWrapping : []),
      });
    },
    setReadOnly(readOnly) {
      view.dispatch({
        effects: editable.reconfigure(EditorView.editable.of(!readOnly)),
      });
    },
    destroy: () => view.destroy(),
  };
}
