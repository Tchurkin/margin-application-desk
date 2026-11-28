// @vitest-environment jsdom
import { Editor, Extension } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { essayStarterKit } from "@/lib/editor/kit";
import { HeldSelection } from "@/lib/editor/held-selection";
import { Rewrites } from "@/lib/editor/rewrites";
import { UndoCaret } from "@/lib/editor/undo-caret";
import { Fragment, Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { suggestKey, suggestPlugin, type SuggestOptions } from "./plugin";
import { SuggestionStore, type SuggestionBackend } from "./store";

/*
 * Someone suggesting can copy, cut, paste, drag and delete as they would in any editor: each
 * change becomes a suggestion, and the essay itself never changes.
 */

const backend: SuggestionBackend = {
  list: async () => [],
  put: async () => "ok",
  remove: async () => "ok",
  resolve: async () => "ok",
  putBack: async () => "ok",
};

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  document.body.innerHTML = "";
});

function suggesting(text: string) {
  const store = new SuggestionStore("p1", backend, null, "c1", { flushDelayMs: 60_000 });
  const opts: SuggestOptions = { store, mode: "suggest", me: { id: "u1", name: "Mom" }, pieceId: "p1" };
  const ydoc = new Y.Doc();
  ydoc.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
  (ydoc.getXmlFragment("default").get(0) as Y.XmlElement).insert(0, [new Y.XmlText(text)]);
  const element = document.createElement("div");
  document.body.appendChild(element);
  // The essay editor's own extensions, so another one taking a key or a paste first shows up here.
  editor = new Editor({
    element,
    extensions: [
      essayStarterKit(),
      Collaboration.configure({ document: ydoc, field: "default" }),
      UndoCaret,
      HeldSelection,
      Rewrites("p1"),
      Extension.create({ name: "suggestions", addProseMirrorPlugins: () => [suggestPlugin(opts)] }),
    ],
  });
  return { ed: editor, view: editor.view, store };
}

const props = (view: EditorView) => suggestKey.get(view.state)!.props;
/** Select text inside the first paragraph, by character offsets (positions are offset + 1). */
const select = (view: EditorView, from: number, to: number) =>
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from + 1, to + 1)));
const textSlice = (view: EditorView, text: string) => new Slice(Fragment.from(view.state.schema.text(text)), 0, 0);
const key = (k: string, extra: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: k, ctrlKey: true, ...extra });
/** A paste as the browser sends it, with the clipboard's text (and HTML, when copied from a page). */
function paste(view: EditorView, text: string, html = "") {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  const data = { "text/plain": text, "text/html": html } as Record<string, string>;
  Object.defineProperty(e, "clipboardData", { value: { getData: (t: string) => data[t] ?? "", types: Object.keys(data), files: [] } });
  view.dom.dispatchEvent(e);
  return e;
}

describe("clipboard while suggesting", () => {
  it("lets cut, copy and paste shortcuts through to the browser", () => {
    const { view } = suggesting("The cat sat.");
    const down = (e: KeyboardEvent) => props(view).handleKeyDown!.call(suggestKey.get(view.state)!, view, e);
    expect(down(key("c"))).toBeFalsy();
    expect(down(key("x"))).toBeFalsy();
    expect(down(key("v"))).toBeFalsy();
    expect(down(key("V", { shiftKey: true }))).toBeFalsy();
    // Formatting still can't change the text.
    expect(down(key("b"))).toBe(true);
  });

  it("lets Ctrl+V reach the browser through every key handler in the essay", () => {
    const { view } = suggesting("The cat sat.");
    for (const e of [key("v"), key("V", { shiftKey: true }), key("x"), key("c")]) {
      view.dom.dispatchEvent(e);
      expect(e.defaultPrevented, e.key).toBe(false);
    }
  });

  it("pastes over a selection as a suggested replacement", () => {
    const { view, store, ed } = suggesting("The cat sat.");
    select(view, 4, 7);
    expect(paste(view, "dog").defaultPrevented).toBe(true);
    const [s] = store.open();
    expect(s).toMatchObject({ kind: "replace", quote: "cat", body: "dog" });
    expect(ed.getText()).toBe("The cat sat.");
  });

  it("pastes at the caret as a suggested addition, from plain text or a web page", () => {
    const { view, store, ed } = suggesting("The cat sat.");
    select(view, 7, 7);
    paste(view, " and dog");
    expect(store.open()[0]).toMatchObject({ kind: "insert", body: " and dog" });
    const other = suggesting("The cat sat.");
    select(other.view, 3, 3);
    paste(other.view, " big", "<meta charset='utf-8'><span style='color:red'> <b>big</b></span>");
    expect(other.store.open()[0]).toMatchObject({ kind: "insert", body: " big" });
    expect(ed.getText()).toBe("The cat sat.");
    expect(other.ed.getText()).toBe("The cat sat.");
  });

  it("cuts as a suggested deletion, after the editor has copied it", async () => {
    const { view, store, ed } = suggesting("The cat sat.");
    select(view, 3, 7);
    const handled = props(view).handleDOMEvents!.cut!.call(suggestKey.get(view.state)!, view, new Event("cut") as ClipboardEvent);
    expect(handled).toBe(false);
    // Still selected while the editor copies it.
    expect(view.state.selection.empty).toBe(false);
    await Promise.resolve();
    const [s] = store.open();
    expect(s).toMatchObject({ kind: "delete", quote: " cat" });
    expect(ed.getText()).toBe("The cat sat.");
  });

  it("deletes from the menu or a phone's keyboard as a suggestion", () => {
    const { view, store, ed } = suggesting("The cat sat.");
    select(view, 3, 7);
    let prevented = false;
    const e = Object.assign(new Event("beforeinput"), {
      inputType: "deleteContentBackward",
      getTargetRanges: () => [],
      preventDefault: () => (prevented = true),
    }) as unknown as InputEvent;
    props(view).handleDOMEvents!.beforeinput!.call(suggestKey.get(view.state)!, view, e);
    expect(prevented).toBe(true);
    expect(store.open()[0]).toMatchObject({ kind: "delete", quote: " cat" });
    expect(ed.getText()).toBe("The cat sat.");
  });

  it("drops text as a suggested insertion, and a move also suggests taking it out where it was", () => {
    const { view, store, ed } = suggesting("The cat sat.");
    select(view, 3, 7);
    // jsdom has no layout: the drop lands just before the full stop.
    view.posAtCoords = () => ({ pos: 12, inside: -1 });
    const drop = new Event("drop") as DragEvent;
    expect(props(view).handleDrop!.call(suggestKey.get(view.state)!, view, drop, textSlice(view, " cat"), true)).toBe(true);
    const kinds = store.open().map((s) => [s.kind, s.kind === "insert" ? s.body : s.quote]);
    expect(kinds).toEqual(expect.arrayContaining([["insert", " cat"], ["delete", " cat"]]));
    expect(ed.getText()).toBe("The cat sat.");
  });
});
