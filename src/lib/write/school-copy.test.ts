import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { essaySchema } from "@/lib/editor/kit";
import { toBase64 } from "@/lib/sync/base64";
import { loadSchoolCopy, schoolCopy } from "./school-copy";

const para = (text: string) => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] });
const stateOf = (...paras: string[]) =>
  toBase64(Y.encodeStateAsUpdate(prosemirrorJSONToYDoc(essaySchema(), { type: "doc", content: paras.map(para) }, "default")));

describe("Copy all for a college", () => {
  it("gives each piece's title, prompt, limit and answer, in order, and says which aren't written", () => {
    const c = schoolCopy("Northfield College", [
      { title: "Why Northfield?", prompt: "Why us?", limit_kind: "words", limit_value: 250, text: "The cat sat.\nIt purred." },
      { title: "A <short> answer", prompt: "", limit_kind: "chars", limit_value: 150, text: "" },
      { title: "Anything else", prompt: "Tell us.", limit_kind: "none", limit_value: null, text: "Yes." },
    ]);
    expect(c.text).toBe(
      [
        "Northfield College",
        "Why Northfield?\nPrompt: Why us?\nLimit: 250 words\n\nThe cat sat.\nIt purred.",
        "A <short> answer\nLimit: 150 characters\n\n(Not written yet)",
        "Anything else\nPrompt: Tell us.\n\nYes.",
      ].join("\n\n---\n\n") + "\n",
    );
    expect(c.html).toContain("<h1>Northfield College</h1><h2>Why Northfield?</h2><p><strong>Prompt:</strong> Why us?</p>");
    expect(c.html).toContain("<p>The cat sat.</p><p>It purred.</p><hr><h2>A &lt;short&gt; answer</h2>");
    expect(c.html).toContain("<em>(Not written yet)</em>");
  });

  it("reads each piece as it is now (its saved document and the edits since), in the order asked", async () => {
    const later = prosemirrorJSONToYDoc(essaySchema(), { type: "doc", content: [para("First draft.")] }, "default");
    const saved = toBase64(Y.encodeStateAsUpdate(later));
    const before = Y.encodeStateVector(later);
    const frag = later.getXmlFragment("default");
    const text = (frag.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    text.insert(text.length, " Edited.");
    const edit = toBase64(Y.encodeStateAsUpdate(later, before));

    const tables: Record<string, unknown[]> = {
      piece_updates: [{ id: 1, piece_id: "b", update: edit }],
      pieces: [
        { id: "a", title: "One", prompt: "P1", limit_kind: "words", limit_value: 100, doc_state: stateOf("Hello.", "", "Bye.") },
        { id: "b", title: "Two", prompt: "", limit_kind: "none", limit_value: null, doc_state: saved },
      ],
    };
    // Just enough of the client: each query ends in the rows of its table.
    const query = (rows: unknown[]) => {
      const q = { select: () => q, in: () => q, gt: () => q, order: () => q, limit: () => q, then: (ok: (v: unknown) => void) => ok({ data: rows, error: null }) };
      return q;
    };
    const supabase = { from: (t: string) => query(tables[t]) } as unknown as SupabaseClient;

    const c = await loadSchoolCopy(supabase, "Testy U", ["b", "a"]);
    expect(c.text).toBe("Testy U\n\n---\n\nTwo\n\nFirst draft. Edited.\n\n---\n\nOne\nPrompt: P1\nLimit: 100 words\n\nHello.\n\nBye.\n");
  });
});
