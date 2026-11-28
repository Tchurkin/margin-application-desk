/*
 * Suggestions in the editor.
 *
 * In Suggesting mode (and for people who may only suggest), typing, deleting, pasting and Enter
 * become suggestions (rows in the store), and any other change to the document is refused,
 * except the student's own deliberate ones (DIRECT_EDIT: accepting, restoring a version). Suggestions are drawn over the text with decorations: deletions struck
 * through, insertions as a marked widget.
 *
 * Comments are anchored and drawn the same way (the words they cover, underlined), and change
 * nothing.
 *
 * Every suggestion is anchored with Yjs relative positions, so it stays on the same letters
 * however the document changes around it, and so does everyone's caret.
 */

import { isChangeOrigin } from "@tiptap/extension-collaboration";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { insertLines } from "@/lib/editor/insert-lines";
import { fillParagraphs } from "@/lib/editor/paragraph-text";
import { CONTEXT_CHARS } from "./anchor-text";
import { docText, textBetweenPos, type DocText } from "./doc-text";
import { findText, loosen } from "./loose";
import { fromBase64, toBase64 } from "@/lib/sync/base64";
import type { Suggestion, SuggestionStore } from "./store";

export type SuggestMode = "owner" | "suggest" | "view";

export interface SuggestOptions {
  store: SuggestionStore;
  mode: SuggestMode;
  me: { id: string; name: string };
  pieceId: string;
  /** Called when a suggestion is clicked. */
  onPick?: (id: string) => void;
}

/**
 * Changing your own suggested text in place: the caret is inside that suggestion's text, `offset`
 * characters in. Suggested text isn't part of the essay, so the browser's caret can't go there;
 * the plugin draws one and makes the edits itself.
 */
export interface EditingOwn {
  id: string;
  offset: number;
}

interface SuggestState {
  tick: number;
  picked: string | null;
  editing: EditingOwn | null;
}

export const suggestKey = new PluginKey<SuggestState>("suggest");

/**
 * Marks a transaction as the student's own deliberate change (accepting a suggestion, restoring
 * a version), which goes into the text even while they are in Suggesting mode.
 */
export const DIRECT_EDIT = "desk:direct-edit";

// ─── anchors ────────────────────────────────────────────────────────────────

interface YCtx {
  doc: Y.Doc;
  type: Y.XmlFragment;
  mapping: Map<unknown, unknown>;
}

function yctx(state: EditorState): YCtx | null {
  const ys = ySyncPluginKey.getState(state) as
    | { doc: Y.Doc; type: Y.XmlFragment; binding: { mapping: Map<unknown, unknown> } | null }
    | undefined;
  if (!ys || !ys.binding) return null;
  return { doc: ys.doc, type: ys.type, mapping: ys.binding.mapping };
}

/**
 * A relative position for `pos`. assoc -1 sticks to the character before it (an insertion
 * point, or the end of a range); assoc 0 sticks to the character after it (a range's start).
 */
export function anchorAt(state: EditorState, pos: number, assoc: -1 | 0): string {
  const y = yctx(state);
  if (!y) throw new Error("editor is not bound to the document yet");
  let rel = absolutePositionToRelativePosition(pos, y.type, y.mapping as never);
  if (assoc === 0) {
    const abs = Y.createAbsolutePositionFromRelativePosition(rel, y.doc);
    if (abs) rel = Y.createRelativePositionFromTypeIndex(abs.type, abs.index, 0);
  }
  return toBase64(Y.encodeRelativePosition(rel));
}

/** Where an anchor is now, as a position inside text, or null if its text is gone. */
export function resolveAnchor(state: EditorState, anchor: string): number | null {
  const y = yctx(state);
  if (!y) return null;
  let pos: number | null;
  try {
    const rel = Y.decodeRelativePosition(fromBase64(anchor));
    // y-prosemirror discards any text position that lands at the very start of the document
    // as "misresolved" (a guard meant for carets), which would lose an anchor on the first
    // word. When it gives up, resolve through the document structure instead.
    pos = relativePositionToAbsolutePosition(y.doc, y.type, rel, y.mapping as never) ?? resolveInText(state, y, rel);
  } catch {
    return null;
  }
  if (pos === null) return null;
  return clampToText(state.doc, pos);
}

/** A position inside a paragraph's text, found through the paragraph's node. */
function resolveInText(state: EditorState, y: YCtx, rel: Y.RelativePosition): number | null {
  const abs = Y.createAbsolutePositionFromRelativePosition(rel, y.doc);
  if (!abs || !(abs.type instanceof Y.XmlText)) return null;
  const parent = abs.type.parent;
  if (!(parent instanceof Y.XmlElement)) return null;
  const node = y.mapping.get(parent);
  if (!node) return null;
  let nodePos = -1;
  state.doc.descendants((n, p) => {
    if (nodePos >= 0) return false;
    if (n === node) {
      nodePos = p;
      return false;
    }
    return true;
  });
  if (nodePos < 0) return null;
  let offset = 0;
  for (const k of parent.toArray()) {
    if (k === abs.type) break;
    if (k instanceof Y.XmlText) offset += k.length;
    else {
      const mapped = y.mapping.get(k) as PMNode | undefined;
      if (!mapped) return null;
      offset += mapped.nodeSize;
    }
  }
  return nodePos + 1 + offset + abs.index;
}

/** An empty document has no text node yet: put positions inside the first paragraph. */
function clampToText(doc: PMNode, pos: number): number {
  const max = doc.content.size;
  const p = Math.max(0, Math.min(pos, max));
  const $p = doc.resolve(p);
  if ($p.parent.inlineContent) return p;
  return Selection.near($p, 1).from;
}

export interface Resolved {
  s: Suggestion;
  /** Deletion range (delete/replace). */
  from: number | null;
  to: number | null;
  /** Where inserted text goes (insert/replace). */
  at: number | null;
  /** The text it deletes has been edited since it was suggested. */
  stale: boolean;
  /** Its text is gone entirely. */
  gone: boolean;
}

/**
 * Where an anchor is now, and whether the character it is tied to still exists. When
 * paragraphs are joined, split or restructured, y-prosemirror re-creates the moved text as new
 * characters; anchors tied to the old ones still resolve, but to wherever the old text was.
 */
function resolveLive(state: EditorState, y: YCtx, anchor: string): { pos: number; alive: boolean } | null {
  let rel: Y.RelativePosition;
  try {
    rel = Y.decodeRelativePosition(fromBase64(anchor));
  } catch {
    return null;
  }
  let pos: number | null;
  try {
    pos = relativePositionToAbsolutePosition(y.doc, y.type, rel, y.mapping as never) ?? resolveInText(state, y, rel);
  } catch {
    pos = null;
  }
  if (pos === null) return null;
  return { pos: clampToText(state.doc, pos), alive: anchorAlive(y.doc, rel) };
}

function anchorAlive(doc: Y.Doc, rel: Y.RelativePosition): boolean {
  try {
    const id = rel.item ?? rel.type;
    return id ? !Y.getItem(doc.store, id).deleted : true;
  } catch {
    return false;
  }
}

/**
 * An insertion's letter (the one just before it) was deleted, but the text right after that
 * letter is still there: the insertion was at the end of words that were replaced (accepting
 * "cat" to "dog" just before ", quietly,"). It belongs just before that text, after the new
 * words: where that is, or "end" when the words ended their paragraph. Null when its words were
 * deleted on both sides of it (it was inside what went).
 */
function edgeAfterDeleted(state: EditorState, y: YCtx, anchor: string, deadAt: number): number | null {
  try {
    const rel = Y.decodeRelativePosition(fromBase64(anchor));
    if (!rel.item || rel.assoc >= 0) return null;
    const item = Y.getItem(y.doc.store, rel.item) as Y.Item;
    if (!item.deleted) return null;
    // The letter is the last of its run, and what follows the run still stands.
    if (rel.item.clock !== item.id.clock + item.length - 1) return null;
    const after = (it: Y.Item) => {
      let n = it.right as Y.Item | null;
      while (n && !n.countable) n = n.right as Y.Item | null;
      return n;
    };
    let next = after(item);
    if (next && next.deleted) return null;
    // Skip what was written straight after it (the new words, when "cat" became "dog"): it
    // belongs after them, before the text that was already there.
    let last = { client: item.id.client, clock: item.id.clock + item.length - 1 };
    while (next && next.origin && next.origin.client === last.client && next.origin.clock === last.clock) {
      last = { client: next.id.client, clock: next.id.clock + next.length - 1 };
      next = after(next);
      while (next && next.deleted) next = after(next);
    }
    if (!next) {
      // The end of its paragraph.
      const $p = state.doc.resolve(clampToText(state.doc, deadAt));
      return $p.parent.inlineContent ? $p.end() : null;
    }
    const before = Y.createRelativePositionFromJSON({ item: { client: next.id.client, clock: next.id.clock }, assoc: 0 });
    const pos = relativePositionToAbsolutePosition(y.doc, y.type, before, y.mapping as never) ?? resolveInText(state, y, before);
    return pos === null ? null : clampToText(state.doc, pos);
  } catch {
    return null;
  }
}

/**
 * A passage whose words were partly edited: its quote's opening and closing words found near
 * `near`, in order, spanning roughly the quote's length.
 */
function findByEnds(dt: DocText, quote: string, near: number | undefined): { from: number; to: number } | null {
  if (quote.length < 16) return null;
  const sizes = [40, 24, 14, 8, 6].filter((k) => k * 2 <= quote.length);
  for (const h of sizes) {
    const head = findText(dt.hay, quote.slice(0, h), near);
    if (!("start" in head)) continue;
    for (const t of sizes) {
      const tail = findText(dt.hay, quote.slice(-t), head.start + quote.length);
      if (!("start" in tail) || tail.start < head.end) continue;
      const span = tail.end - head.start;
      if (span < quote.length * 0.5 || span > quote.length * 1.5 + 40) continue;
      return { from: dt.posFrom(head.start), to: dt.posTo(tail.end) };
    }
  }
  return null;
}

/** Whether `text` ends with `tail`, allowing for curly quotes and whitespace differences. */
function endsWithLoosely(text: string, tail: string): boolean {
  const t = loosen(tail).text;
  return loosen(text.slice(-(tail.length * 2 + 16))).text.endsWith(t);
}

/**
 * Where a suggestion applies now. Its anchors are trusted while the characters they are tied
 * to exist and the text still matches; otherwise it is found again by its quoted words (or,
 * for an insertion, the words just before it), nearest to where the anchor points. It is gone
 * only when those words are gone.
 */
export function resolveSuggestion(state: EditorState, s: Suggestion): Resolved {
  const quote = s.quote ?? "";
  const context = s.context ?? "";
  const gone: Resolved = { s, from: null, to: null, at: null, stale: true, gone: true };
  const y = yctx(state);
  if (!y) return gone;
  const dt = docText(state.doc);

  if (s.kind === "insert") {
    const a = resolveLive(state, y, s.anchor_from);
    const fits = (pos: number) => !context || endsWithLoosely(dt.text.slice(0, dt.offsetOf(pos)), context);
    if (a && a.alive && fits(a.pos)) return { s, from: null, to: null, at: a.pos, stale: false, gone: false };
    if (context.trim()) {
      // The words before the insertion point; if some of them were edited, the last few still place it.
      const near = a ? dt.offsetOf(a.pos) : undefined;
      for (const len of [context.length, 60, 30]) {
        if (len > context.length) continue;
        const f = findText(dt.hay, context.slice(-len), near);
        if ("start" in f) return { s, from: null, to: null, at: clampToText(state.doc, dt.posTo(f.end)), stale: len < context.length, gone: false };
      }
    }
    // Its anchor holds but the words before it changed: the student decides. A loose anchor
    // whose words are gone points nowhere trustworthy, unless it was at the end of words that
    // were replaced (then it goes just after the new ones).
    if (a && (a.alive || !context.trim())) return { s, from: null, to: null, at: a.pos, stale: true, gone: false };
    const edge = a ? edgeAfterDeleted(state, y, s.anchor_from, a.pos) : null;
    return edge !== null ? { s, from: null, to: null, at: edge, stale: true, gone: false } : gone;
  }

  const a = resolveLive(state, y, s.anchor_from);
  const b = s.anchor_to ? resolveLive(state, y, s.anchor_to) : null;
  const trusted = !!(a && b && a.alive && b.alive && b.pos > a.pos);
  if (trusted && textBetweenPos(dt, a!.pos, b!.pos) === quote) {
    return { s, from: a!.pos, to: b!.pos, at: s.kind === "replace" ? b!.pos : null, stale: false, gone: false };
  }
  if (quote) {
    const f = findText(dt.hay, quote, a ? dt.offsetOf(a.pos) : undefined);
    if ("start" in f) {
      const from = dt.posFrom(f.start);
      const to = dt.posTo(f.end);
      return { s, from, to, at: s.kind === "replace" ? to : null, stale: false, gone: false };
    }
  }
  // The quoted words were edited, but the anchors still hold: the student decides.
  if (trusted) return { s, from: a!.pos, to: b!.pos, at: s.kind === "replace" ? b!.pos : null, stale: true, gone: false };
  // Edited words and loose anchors together: find the passage by how its quote starts and ends.
  const span = findByEnds(dt, quote, a ? dt.offsetOf(a.pos) : undefined);
  if (span) return { s, from: span.from, to: span.to, at: s.kind === "replace" ? span.to : null, stale: true, gone: false };
  return gone;
}

// ─── decorations ────────────────────────────────────────────────────────────

function widget(s: Suggestion, mine: boolean, picked: boolean, caret: number | null) {
  return () => {
    const el = document.createElement("span");
    el.className = `sugg-ins${mine ? " sugg-mine" : ""}${picked ? " sugg-picked" : ""}${caret !== null ? " sugg-editing" : ""}`;
    el.dataset.sugg = s.id;
    el.title = mine ? "Your suggestion: click into it to change it" : `${s.author_name || "Someone"} suggests adding this`;
    if (caret === null) fillParagraphs(el, s.body ?? "");
    else fillWithCaret(el, s.body ?? "", caret);
    return el;
  };
}

/** Like fillParagraphs, with a caret drawn `caret` characters in. */
function fillWithCaret(el: HTMLElement, text: string, caret: number) {
  const at = Math.max(0, Math.min(caret, text.length));
  let start = 0;
  text.split("\n").forEach((line, i) => {
    const box = i === 0 ? el : document.createElement("span");
    if (i > 0) {
      box.className = "widget-para";
      el.appendChild(box);
    }
    if (at >= start && at <= start + line.length) {
      box.appendChild(document.createTextNode(line.slice(0, at - start)));
      const mark = document.createElement("span");
      mark.className = "sugg-caret";
      mark.setAttribute("aria-hidden", "true");
      box.appendChild(mark);
      box.appendChild(document.createTextNode(line.slice(at - start) || (i > 0 && !line ? "\u00a0" : "")));
    } else {
      box.appendChild(document.createTextNode(line || (i > 0 ? "\u00a0" : "")));
      if (i > 0 && !line) box.dataset.empty = "1";
    }
    start += line.length + 1;
  });
}

/** How many characters into a suggestion's text a point in its drawn text is. */
function offsetInWidget(el: HTMLElement, node: Node, nodeOffset: number): number {
  const lines: HTMLElement[] = [el, ...Array.from(el.querySelectorAll<HTMLElement>(":scope > .widget-para"))];
  const lineOf = (n: Node) => (n.parentElement?.closest(".widget-para") as HTMLElement | null) ?? el;
  const target = lineOf(node.nodeType === Node.TEXT_NODE ? node : (node.firstChild ?? node));
  let before = 0;
  for (const line of lines) {
    const own = (n: Node) => (line === el ? n.parentNode === el : line.contains(n));
    const texts = Array.from(line.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE && own(n));
    const len = line.dataset.empty ? 0 : texts.reduce((a, t) => a + (t.textContent ?? "").length, 0);
    if (line === target) {
      let inLine = 0;
      for (const t of texts) {
        if (t === node) return before + inLine + Math.min(nodeOffset, (t.textContent ?? "").length);
        inLine += (t.textContent ?? "").length;
      }
      return before + len;
    }
    before += len + 1;
  }
  return Math.max(0, before - 1);
}

function decorations(state: EditorState, opts: SuggestOptions): DecorationSet {
  const picked = suggestKey.getState(state)?.picked ?? null;
  const editing = suggestKey.getState(state)?.editing ?? null;
  const decos: Decoration[] = [];
  for (const s of opts.store.open()) {
    const r = resolveSuggestion(state, s);
    if (r.gone && r.at === null) continue;
    const mine = s.author_id === opts.me.id;
    const cls = `${mine ? " sugg-mine" : ""}${picked === s.id ? " sugg-picked" : ""}${r.stale ? " sugg-stale" : ""}`;
    if (s.kind === "comment") {
      if (r.from !== null && r.to !== null && r.to > r.from) {
        decos.push(
          Decoration.inline(r.from, r.to, {
            class: `sugg-comment${cls}`,
            "data-sugg": s.id,
            title: `${s.author_name || "Someone"}: ${s.body ?? ""}`.slice(0, 300),
          }),
        );
      }
      continue;
    }
    if (r.from !== null && r.to !== null && r.to > r.from) {
      decos.push(
        Decoration.inline(r.from, r.to, {
          class: `sugg-del${cls}`,
          "data-sugg": s.id,
          title: `${s.author_name || "Someone"} suggests deleting this`,
        }),
      );
      if ((s.quote ?? "").includes("\n")) {
        decos.push(Decoration.widget(r.from, widgetMark(s.id, "¶", `sugg-del${cls}`), { side: 1, key: `${s.id}:para` }));
      }
    }
    if (r.at !== null && s.body) {
      const caret = editing?.id === s.id && mine ? editing.offset : null;
      // side -1: drawn before a caret sitting at the same spot, so typing continues after it.
      decos.push(
        Decoration.widget(r.at, widget(s, mine, picked === s.id, caret), {
          side: -1,
          key: `${s.id}:${s.version}:${picked === s.id}:${caret ?? ""}`,
          marks: [],
        }),
      );
    }
  }
  return DecorationSet.create(state.doc, decos);
}

function widgetMark(id: string, text: string, cls: string) {
  return () => {
    const el = document.createElement("span");
    el.className = cls;
    el.dataset.sugg = id;
    el.textContent = text;
    return el;
  };
}

// ─── suggesting ─────────────────────────────────────────────────────────────

function newId() {
  return crypto.randomUUID();
}

function base(opts: SuggestOptions, kind: Suggestion["kind"]): Suggestion {
  return {
    id: newId(),
    piece_id: opts.pieceId,
    author_id: opts.me.id,
    author_name: opts.me.name,
    source: "person",
    kind,
    anchor_from: "",
    anchor_to: null,
    quote: "",
    body: "",
    status: "open",
    version: 0,
    created_at: new Date().toISOString(),
  };
}

function mine(opts: SuggestOptions) {
  return opts.store.open().filter((s) => s.author_id === opts.me.id);
}

/** My insertion (or replacement) whose text goes in at `pos`, newest first. */
function myInsertAt(state: EditorState, opts: SuggestOptions, pos: number): Suggestion | null {
  const found = mine(opts)
    .filter((s) => s.kind === "insert" || s.kind === "replace")
    .filter((s) => resolveSuggestion(state, s).at === pos)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return found[0] ?? null;
}

function myDeleteWhere(state: EditorState, opts: SuggestOptions, test: (r: Resolved) => boolean): Suggestion | null {
  for (const s of mine(opts)) {
    if (s.kind !== "delete") continue;
    const r = resolveSuggestion(state, s);
    if (!r.gone && test(r)) return s;
  }
  return null;
}

function moveCaret(view: EditorView, pos: number) {
  const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, pos));
  view.dispatch(tr.setMeta("addToHistory", false).setMeta(suggestKey, { refresh: true }));
}

/**
 * The caret as the browser has it right now. ProseMirror learns about caret moves from
 * "selectionchange" events, which can arrive after the next keystroke; suggest mode never lets
 * the browser change the text, so it must not act on a stale caret.
 */
export function liveSelection(view: EditorView): { from: number; to: number } {
  const fallback = { from: view.state.selection.from, to: view.state.selection.to };
  const root = view.root as Document | ShadowRoot;
  const sel = "getSelection" in root && root.getSelection ? root.getSelection() : null;
  if (!sel || !sel.anchorNode || !sel.focusNode || !view.dom.contains(sel.anchorNode)) return fallback;
  try {
    const a = view.posAtDOM(sel.anchorNode, sel.anchorOffset);
    const b = view.posAtDOM(sel.focusNode, sel.focusOffset);
    return { from: Math.min(a, b), to: Math.max(a, b) };
  } catch {
    return fallback;
  }
}

/** Bring ProseMirror's selection up to date with the browser's before acting on it. */
function syncSelection(view: EditorView) {
  const { from, to } = liveSelection(view);
  const cur = view.state.selection;
  if (cur.from === from && cur.to === to) return;
  try {
    const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to));
    view.dispatch(tr.setMeta("addToHistory", false));
  } catch {
    // A position outside text: leave the selection alone.
  }
}

/** In test builds, a record of each suggesting keystroke (see e2e/). */
function trace(entry: Record<string, unknown>) {
  if (process.env.NEXT_PUBLIC_E2E !== "1" || typeof window === "undefined") return;
  const w = window as unknown as { __suggestLog?: unknown[] };
  (w.__suggestLog ??= []).push(entry);
}

export function suggestText(view: EditorView, opts: SuggestOptions, from: number, to: number, text: string) {
  const { state } = view;
  const { store } = opts;
  trace({
    text,
    from,
    to,
    sel: [state.selection.from, state.selection.to],
    size: state.doc.content.size,
    mine: mine(opts).map((s) => ({ body: s.body, kind: s.kind, at: resolveSuggestion(state, s).at })),
  });
  if (from === to) {
    const s = myInsertAt(state, opts, from);
    if (s) {
      store.put({ ...s, body: s.body + text });
    } else if (startsParagraph(state, from)) {
      // At the start of a paragraph: tied to its first letter, which it stays in front of
      // whatever is added or split before it. (Tied to the break before it, as other
      // insertions are tied to the letter before them, it went wherever that break went.)
      store.put({ ...base(opts, "insert"), anchor_from: anchorAt(state, from, 0), body: text, context: "" });
    } else {
      store.put({ ...base(opts, "insert"), anchor_from: anchorAt(state, from, -1), body: text, context: textBefore(state, from) });
    }
    // The text doesn't change, so the caret stays; say so, so a redraw can't move it.
    moveCaret(view, from);
    return;
  }
  store.put({
    ...base(opts, "replace"),
    anchor_from: anchorAt(state, from, 0),
    anchor_to: anchorAt(state, to, -1),
    quote: textBetweenPos(docText(state.doc), from, to),
    body: text,
  });
  moveCaret(view, to);
}

function suggestDelete(view: EditorView, opts: SuggestOptions, from: number, to: number, caret: number) {
  const { state } = view;
  if (to <= from) return;
  opts.store.put({
    ...base(opts, "delete"),
    anchor_from: anchorAt(state, from, 0),
    anchor_to: anchorAt(state, to, -1),
    quote: textBetweenPos(docText(state.doc), from, to),
  });
  moveCaret(view, caret);
}

/** `pos` is the start of a paragraph that has text after it. */
function startsParagraph(state: EditorState, pos: number): boolean {
  const $p = state.doc.resolve(pos);
  return $p.parent.inlineContent && $p.parentOffset === 0 && $p.parent.content.size > 0;
}

/** The text just before `pos`, kept with an insertion so it can be found again. */
function textBefore(state: EditorState, pos: number): string {
  const dt = docText(state.doc);
  const off = dt.offsetOf(pos);
  return dt.text.slice(Math.max(0, off - CONTEXT_CHARS), off);
}

/** The position one character (or one paragraph break) before or after `pos`. */
function step(state: EditorState, pos: number, dir: -1 | 1): number | null {
  const $p = state.doc.resolve(pos);
  if (dir < 0 && $p.parentOffset > 0) {
    const before = state.doc.textBetween(pos - 2 >= $p.start() ? pos - 2 : pos - 1, pos);
    return /[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(before) ? pos - 2 : pos - 1;
  }
  if (dir > 0 && $p.parentOffset < $p.parent.content.size) {
    const after = state.doc.textBetween(pos, Math.min(pos + 2, $p.end()));
    return /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(after) ? pos + 2 : pos + 1;
  }
  // Across a paragraph boundary.
  const edge = dir < 0 ? $p.before() : $p.after();
  if (edge <= 0 || edge >= state.doc.content.size) return null;
  const next = Selection.findFrom(state.doc.resolve(edge), dir, true);
  return next ? next.from : null;
}

export function suggestBackspace(view: EditorView, opts: SuggestOptions) {
  const { state } = view;
  const sel = state.selection;
  trace({ key: "Backspace", sel: [sel.from, sel.to], size: state.doc.content.size });
  if (!sel.empty) return suggestDelete(view, opts, sel.from, sel.to, sel.from);
  const pos = sel.from;
  const ins = myInsertAt(state, opts, pos);
  if (ins && ins.body) {
    const body = Array.from(ins.body).slice(0, -1).join("");
    if (body) opts.store.put({ ...ins, body });
    else if (ins.kind === "insert") opts.store.remove(ins.id);
    else opts.store.put({ ...ins, kind: "delete", body: "" });
    return;
  }
  const prev = step(state, pos, -1);
  if (prev === null) return;
  const d = myDeleteWhere(state, opts, (r) => r.from === pos);
  if (d) {
    opts.store.put({
      ...d,
      anchor_from: anchorAt(state, prev, 0),
      quote: textBetweenPos(docText(state.doc), prev, pos) + (d.quote ?? ""),
    });
    moveCaret(view, prev);
    return;
  }
  suggestDelete(view, opts, prev, pos, prev);
}

export function suggestForwardDelete(view: EditorView, opts: SuggestOptions) {
  const { state } = view;
  const sel = state.selection;
  if (!sel.empty) return suggestDelete(view, opts, sel.from, sel.to, sel.to);
  const pos = sel.from;
  const next = step(state, pos, 1);
  if (next === null) return;
  const d = myDeleteWhere(state, opts, (r) => r.to === pos);
  if (d) {
    opts.store.put({
      ...d,
      anchor_to: anchorAt(state, next, -1),
      quote: (d.quote ?? "") + textBetweenPos(docText(state.doc), pos, next),
    });
    moveCaret(view, next);
    return;
  }
  suggestDelete(view, opts, pos, next, next);
}

// ─── changing your own suggested text ───────────────────────────────────────

function editingOf(state: EditorState): EditingOwn | null {
  return suggestKey.getState(state)?.editing ?? null;
}

function setEditing(view: EditorView, editing: EditingOwn | null) {
  view.dispatch(view.state.tr.setMeta(suggestKey, { editing }).setMeta("addToHistory", false));
}

/** Start changing my suggestion `id` with the caret `offset` characters in (its text stays where it is). */
export function startEditing(view: EditorView, opts: SuggestOptions, id: string, offset: number): boolean {
  const s = opts.store.get(id);
  if (!s || s.status !== "open" || s.author_id !== opts.me.id || !s.body || (s.kind !== "insert" && s.kind !== "replace")) return false;
  const r = resolveSuggestion(view.state, s);
  if (r.at === null) return false;
  // The essay's caret waits just after the suggestion, where it goes back to.
  const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, r.at));
  view.dispatch(tr.setMeta(suggestKey, { editing: { id, offset: Math.max(0, Math.min(offset, s.body.length)) }, pick: id }).setMeta("addToHistory", false));
  return true;
}

/** Characters (not halves of one) before and after `at` in `text`. */
function charBefore(text: string, at: number) {
  return at >= 2 && /[\uDC00-\uDFFF]/.test(text[at - 1]) && /[\uD800-\uDBFF]/.test(text[at - 2]) ? 2 : at >= 1 ? 1 : 0;
}
function charAfter(text: string, at: number) {
  return at + 1 < text.length && /[\uD800-\uDBFF]/.test(text[at]) && /[\uDC00-\uDFFF]/.test(text[at + 1]) ? 2 : at < text.length ? 1 : 0;
}

/**
 * One change to the suggestion being changed: typed text, Backspace, Delete, or a move. Emptied,
 * an insertion is withdrawn and a replacement becomes a deletion.
 */
export function editOwn(
  view: EditorView,
  opts: SuggestOptions,
  change: { type: "text"; text: string } | { type: "backspace" } | { type: "delete" } | { type: "move"; by: -1 | 1 } | { type: "to"; at: "start" | "end" },
): void {
  const ed = editingOf(view.state);
  const s = ed && opts.store.get(ed.id);
  if (!ed || !s || s.status !== "open") return setEditing(view, null);
  const body = s.body ?? "";
  const off = Math.min(ed.offset, body.length);
  let next = body;
  let at = off;
  if (change.type === "text") {
    next = body.slice(0, off) + change.text + body.slice(off);
    at = off + change.text.length;
  } else if (change.type === "backspace") {
    const n = charBefore(body, off);
    next = body.slice(0, off - n) + body.slice(off);
    at = off - n;
  } else if (change.type === "delete") {
    next = body.slice(0, off) + body.slice(off + charAfter(body, off));
  } else if (change.type === "move") {
    // Off its start: just before it in the essay. Off its end: back in the essay, right after it.
    if (change.by < 0 && off === 0) {
      setEditing(view, null);
      const prev = step(view.state, view.state.selection.from, -1);
      if (prev !== null) moveCaret(view, prev);
      return;
    }
    if (change.by > 0 && off >= body.length) return setEditing(view, null);
    at = change.by < 0 ? off - charBefore(body, off) : off + charAfter(body, off);
  } else {
    at = change.at === "start" ? 0 : body.length;
  }
  if (next !== body) {
    if (!next) {
      if (s.kind === "insert") opts.store.remove(s.id);
      else opts.store.put({ ...s, kind: "delete", body: "" });
      return setEditing(view, null);
    }
    opts.store.put({ ...s, body: next });
  }
  setEditing(view, { id: s.id, offset: at });
}

// ─── commenting ─────────────────────────────────────────────────────────────

/** A comment on the words from `from` to `to`, anchored like a suggestion, with nothing to say yet. */
export function commentOn(state: EditorState, from: number, to: number, who: { id: string; name: string }, pieceId: string): Suggestion | null {
  if (to <= from) return null;
  const quote = textBetweenPos(docText(state.doc), from, to);
  if (!quote.trim()) return null;
  return {
    id: newId(),
    piece_id: pieceId,
    author_id: who.id,
    author_name: who.name,
    source: "person",
    kind: "comment",
    anchor_from: anchorAt(state, from, 0),
    anchor_to: anchorAt(state, to, -1),
    quote,
    body: "",
    status: "open",
    version: 0,
    created_at: new Date().toISOString(),
  };
}

// ─── accepting (the student) ────────────────────────────────────────────────

/**
 * Apply a suggestion to the text as the student's own edit. Returns false if its text is gone.
 */
export function acceptInto(view: EditorView, s: Suggestion): boolean {
  if (s.kind === "comment") return false;
  const r = resolveSuggestion(view.state, s);
  const tr = view.state.tr;
  let placed: { from: number; to: number } | null = null;
  if (s.kind === "insert") {
    if (r.at === null) return false;
    const at = afterOlder(view.state, s, r.at);
    placed = { from: at, to: insertLines(tr, at, s.body) };
  } else {
    if (r.from === null || r.to === null) return false;
    tr.delete(r.from, r.to);
    if (s.kind === "replace" && s.body) {
      const at = clampToText(tr.doc, tr.mapping.map(r.from, -1));
      insertLines(tr, at, s.body);
    }
  }
  // Text the document can't take where it points (between paragraphs, say) is dropped by the
  // editor without a word: then it isn't accepted.
  if (!tr.docChanged) return false;
  view.dispatch(tr.setMeta(DIRECT_EDIT, true));
  if (placed && placed.to > placed.from) remember(view.state, s, placed);
  return true;
}

/*
 * Insertions accepted at one spot keep their order. Two suggested at the same place (two additions
 * after the same word) are tied to the same letter, so the second accepted would go in before the
 * first. Each accepted insertion's text is remembered (for this page), and a later one at its start
 * goes in after it; an earlier one still goes before it.
 */
const acceptedHere = new WeakMap<Y.Doc, { created: string; from: string; to: string }[]>();

function afterOlder(state: EditorState, s: Suggestion, at: number): number {
  const y = yctx(state);
  const list = y ? acceptedHere.get(y.doc) : undefined;
  if (!y || !list?.length) return at;
  for (let moved = true, n = 0; moved && n < 50; n++) {
    moved = false;
    for (const a of list) {
      if (a.created > s.created_at) continue;
      const from = resolveLive(state, y, a.from);
      const to = resolveLive(state, y, a.to);
      if (from && to && from.alive && to.alive && from.pos === at && to.pos > at) {
        at = to.pos;
        moved = true;
      }
    }
  }
  return at;
}

function remember(state: EditorState, s: Suggestion, placed: { from: number; to: number }) {
  const y = yctx(state);
  if (!y) return;
  try {
    const list = acceptedHere.get(y.doc) ?? [];
    list.push({ created: s.created_at, from: anchorAt(state, placed.from, 0), to: anchorAt(state, placed.to, -1) });
    acceptedHere.set(y.doc, list.slice(-200));
  } catch {
    // Not remembered: a later one at the same spot goes before it, as before.
  }
}

// ─── the plugin ─────────────────────────────────────────────────────────────

export function suggestPlugin(opts: SuggestOptions): Plugin {
  const suggesting = opts.mode === "suggest";
  return new Plugin({
    key: suggestKey,
    state: {
      init: (): SuggestState => ({ tick: 0, picked: null, editing: null }),
      apply(tr, value) {
        const meta = tr.getMeta(suggestKey) as { refresh?: boolean; pick?: string | null; editing?: EditingOwn | null } | undefined;
        if (!meta) return value;
        return {
          tick: value.tick + 1,
          picked: meta.pick !== undefined ? meta.pick : value.picked,
          editing: meta.editing !== undefined ? meta.editing : value.editing,
        };
      },
    },
    view(view) {
      const unsubscribe = opts.store.subscribe(() => {
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(suggestKey, { refresh: true }).setMeta("addToHistory", false));
      });
      return { destroy: unsubscribe };
    },
    // In suggest and view modes, only other people's edits (arriving through Yjs) reach the text.
    filterTransaction(tr) {
      if (opts.mode === "owner" || !tr.docChanged || tr.getMeta(DIRECT_EDIT)) return true;
      return isChangeOrigin(tr);
    },
    props: {
      decorations: (state) => decorations(state, opts),
      editable: () => opts.mode !== "view",
      handleTextInput(view, from, to, text) {
        if (!suggesting) return opts.mode === "view";
        if (editingOf(view.state)) editOwn(view, opts, { type: "text", text });
        else suggestText(view, opts, from, to, text);
        return true;
      },
      handleKeyDown(view, event) {
        if (opts.mode === "owner") return false;
        const mod = event.metaKey || event.ctrlKey;
        if (!suggesting) return !isNavigation(event, mod);
        // Changing my own suggested text: the keys act inside it.
        if (editingOf(view.state)) {
          const plain = !mod && !event.altKey;
          let handled = true;
          if (event.key === "Backspace" && plain) editOwn(view, opts, { type: "backspace" });
          else if (event.key === "Delete" && plain) editOwn(view, opts, { type: "delete" });
          else if (event.key === "Enter" && plain) editOwn(view, opts, { type: "text", text: "\n" });
          else if (event.key === "ArrowLeft" && plain && !event.shiftKey) editOwn(view, opts, { type: "move", by: -1 });
          else if (event.key === "ArrowRight" && plain && !event.shiftKey) editOwn(view, opts, { type: "move", by: 1 });
          else if (event.key === "Home" && plain && !event.shiftKey) editOwn(view, opts, { type: "to", at: "start" });
          else if (event.key === "End" && plain && !event.shiftKey) editOwn(view, opts, { type: "to", at: "end" });
          else if (event.key === "Escape") setEditing(view, null);
          // Copy, and paste into the suggestion (the paste arrives as a paste event, below).
          else if (mod && !event.altKey && ["c", "v"].includes(event.key.toLowerCase())) return false;
          // Typing (it arrives as text, which goes into the suggestion) and keys that only set up typing.
          else if ((event.key.length === 1 && !mod) || ["Shift", "Control", "Meta", "Alt", "Dead", "Process", "Unidentified", "CapsLock"].includes(event.key)) return false;
          else {
            // Anything else (another way of moving, undo, a shortcut): back in the essay, then as usual.
            setEditing(view, null);
            handled = false;
          }
          if (handled) {
            event.preventDefault();
            return true;
          }
        }
        // Just after my own suggested text, ← steps back into it. (Where the caret really is: the
        // editor can be a keystroke behind the browser, after Ctrl+End say.)
        if (event.key === "ArrowLeft" && !mod && !event.altKey && !event.shiftKey) syncSelection(view);
        if (event.key === "ArrowLeft" && !mod && !event.altKey && !event.shiftKey && view.state.selection.empty) {
          const own = myInsertAt(view.state, opts, view.state.selection.from);
          if (own?.body && startEditing(view, opts, own.id, own.body.length - charBefore(own.body, own.body.length))) {
            event.preventDefault();
            return true;
          }
        }
        syncSelection(view);
        if (mod && event.key.toLowerCase() === "z") {
          event.preventDefault();
          if (event.shiftKey) opts.store.redo();
          else opts.store.undo();
          return true;
        }
        if (mod && event.key.toLowerCase() === "y") {
          event.preventDefault();
          opts.store.redo();
          return true;
        }
        if (event.key === "Backspace") {
          suggestBackspace(view, opts);
          return true;
        }
        if (event.key === "Delete") {
          suggestForwardDelete(view, opts);
          return true;
        }
        if (event.key === "Enter") {
          const { from, to } = view.state.selection;
          suggestText(view, opts, from, to, "\n");
          return true;
        }
        // Cut and paste go to the browser, which sends them back as cut and paste events (below).
        if (isClipboard(event, mod)) return false;
        // Formatting shortcuts would change the text.
        if (mod && !isNavigation(event, mod)) return true;
        return false;
      },
      handleDOMEvents: {
        // Take typed text before the browser puts it in the page: the page's text must not change.
        beforeinput(view, event) {
          if (opts.mode === "owner") return false;
          const e = event as InputEvent;
          if (e.inputType.startsWith("delete") && e.inputType !== "deleteByCut") {
            // Deleting without a key the editor saw (the menu's Delete, a phone's keyboard).
            e.preventDefault();
            if (suggesting) suggestDeleteInput(view, opts, e);
            return true;
          }
          if (e.inputType !== "insertText" && e.inputType !== "insertReplacementText") return false;
          e.preventDefault();
          if (!suggesting) return true;
          const text = e.data ?? e.dataTransfer?.getData("text/plain") ?? "";
          if (text && editingOf(view.state)) return editOwn(view, opts, { type: "text", text }), true;
          const { from, to } = liveSelection(view);
          if (text) suggestText(view, opts, from, to, text);
          return true;
        },
        // Clicking into my own suggested text puts the caret there; clicking anywhere else, or
        // leaving the essay, goes back to it.
        mousedown(view, event) {
          if (!suggesting) return false;
          const el = (event.target as HTMLElement | null)?.closest?.(".sugg-ins[data-sugg]") as HTMLElement | null;
          const s = el?.dataset.sugg ? opts.store.get(el.dataset.sugg) : undefined;
          if (!el || !s || s.author_id !== opts.me.id) {
            if (editingOf(view.state)) setEditing(view, null);
            return false;
          }
          event.preventDefault();
          const doc = el.ownerDocument as Document & {
            caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
          };
          let offset = (s.body ?? "").length;
          const pos = doc.caretPositionFromPoint?.(event.clientX, event.clientY);
          const range = pos ? null : doc.caretRangeFromPoint?.(event.clientX, event.clientY);
          const node = pos?.offsetNode ?? range?.startContainer;
          if (node && el.contains(node)) offset = offsetInWidget(el, node, pos?.offset ?? range?.startOffset ?? 0);
          if (!view.hasFocus()) view.focus();
          startEditing(view, opts, s.id, offset);
          return true;
        },
        blur(view) {
          if (editingOf(view.state)) setEditing(view, null);
          return false;
        },
        // Cut: the editor copies the selection as usual (its removal never reaches the text),
        // and the removal becomes a suggested deletion.
        cut(view) {
          if (!suggesting) return false;
          if (editingOf(view.state)) setEditing(view, null);
          syncSelection(view);
          const { from, to } = view.state.selection;
          if (from === to) return false;
          queueMicrotask(() => {
            if (!view.isDestroyed) suggestDelete(view, opts, from, to, from);
          });
          return false;
        },
      },
      handlePaste(view, event, slice) {
        if (opts.mode === "owner") return false;
        if (!suggesting) return true;
        // A suggestion is plain text: the clipboard's own (read from a page's HTML instead, the
        // spaces at its ends are lost), else what the editor made of it.
        const plain = event.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n");
        const text = plain || slice.content.textBetween(0, slice.content.size, "\n");
        if (text && editingOf(view.state)) return editOwn(view, opts, { type: "text", text }), true;
        // Where the browser's selection is (a menu paste comes with no key that would have synced it).
        syncSelection(view);
        const { from, to } = view.state.selection;
        if (text) suggestText(view, opts, from, to, text);
        return true;
      },
      handleDrop(view, event, slice, moved) {
        if (opts.mode === "owner") return false;
        if (!suggesting) return true;
        const text = slice.content.textBetween(0, slice.content.size, "\n");
        const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!text || !hit) return true;
        const at = clampToText(view.state.doc, hit.pos);
        const { from, to } = view.state.selection;
        // Dragged from the essay itself: a move, unless dropped back where it came from.
        if (moved && !view.state.selection.empty && at >= from && at <= to) return true;
        if (editingOf(view.state)) setEditing(view, null);
        suggestText(view, opts, at, at, text);
        if (moved && from < to) suggestDelete(view, opts, from, to, at);
        return true;
      },
      handleClickOn(view, _pos, _node, _nodePos, event) {
        const el = (event.target as HTMLElement | null)?.closest?.("[data-sugg]") as HTMLElement | null;
        if (!el?.dataset.sugg) {
          // Elsewhere in the essay: none is picked, and the margin goes back to its order.
          if (suggestKey.getState(view.state)?.picked) view.dispatch(view.state.tr.setMeta(suggestKey, { pick: null }));
          return false;
        }
        opts.onPick?.(el.dataset.sugg);
        view.dispatch(view.state.tr.setMeta(suggestKey, { pick: el.dataset.sugg }));
        return false;
      },
    },
  });
}

/** Cut or paste (plain or as plain text): Ctrl/Cmd+X, Ctrl/Cmd+V, Ctrl/Cmd+Shift+V. */
function isClipboard(e: KeyboardEvent, mod: boolean) {
  return mod && !e.altKey && ["x", "v"].includes(e.key.toLowerCase());
}

/** A delete the editor didn't see as a key: what the browser says it would remove, as a suggestion. */
function suggestDeleteInput(view: EditorView, opts: SuggestOptions, e: InputEvent) {
  if (editingOf(view.state)) {
    editOwn(view, opts, { type: e.inputType.includes("Forward") ? "delete" : "backspace" });
    return;
  }
  const range = e.getTargetRanges?.()[0];
  if (range && !range.collapsed) {
    try {
      const a = view.posAtDOM(range.startContainer, range.startOffset);
      const b = view.posAtDOM(range.endContainer, range.endOffset);
      if (b > a) return suggestDelete(view, opts, a, b, a);
    } catch {
      // Not in the essay's text: go by the selection.
    }
  }
  syncSelection(view);
  if (e.inputType.includes("Forward")) suggestForwardDelete(view, opts);
  else suggestBackspace(view, opts);
}

function isNavigation(e: KeyboardEvent, mod: boolean) {
  if (mod && ["a", "c"].includes(e.key.toLowerCase())) return true;
  return ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Tab", "Escape", "Shift", "Control", "Meta", "Alt"].includes(e.key);
}
