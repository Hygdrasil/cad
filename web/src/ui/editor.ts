import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { python } from "@codemirror/lang-python";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";

export interface EditorHandlers {
  onChange: () => void;
  onSave: () => void;
  onRun: () => void;
}

/** CodeMirror 6 wrapper: read-only by default, editable when the server allows it. */
export class Editor {
  private readonly view: EditorView;
  private readonly editable = new Compartment();
  private loading = false;

  constructor(parent: HTMLElement, handlers: EditorHandlers) {
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "",
        extensions: [
          basicSetup,
          python(),
          oneDark,
          EditorState.tabSize.of(4),
          this.editable.of([EditorState.readOnly.of(true), EditorView.editable.of(false)]),
          Prec.highest(
            keymap.of([
              { key: "Mod-s", preventDefault: true, run: () => (handlers.onSave(), true) },
              { key: "Mod-Enter", preventDefault: true, run: () => (handlers.onRun(), true) },
            ]),
          ),
          keymap.of([indentWithTab, ...defaultKeymap]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !this.loading) handlers.onChange();
          }),
        ],
      }),
    });
  }

  /** Replace the whole document without reporting a change. */
  setDoc(text: string) {
    this.loading = true;
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: text }, selection: { anchor: 0 } });
    this.loading = false;
    this.view.scrollDOM.scrollTop = 0;
  }

  getDoc(): string {
    return this.view.state.doc.toString();
  }

  /** Insert text at the cursor (replacing the selection). */
  insertText(text: string) {
    const sel = this.view.state.selection.main;
    this.view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: text },
      selection: { anchor: sel.from + text.length },
      scrollIntoView: true,
    });
  }

  setEditable(on: boolean) {
    this.view.dispatch({
      effects: this.editable.reconfigure(on ? [] : [EditorState.readOnly.of(true), EditorView.editable.of(false)]),
    });
  }

  /** call after the container became visible or was resized */
  refresh() {
    this.view.requestMeasure();
  }

  focus() {
    this.view.focus();
  }
}
