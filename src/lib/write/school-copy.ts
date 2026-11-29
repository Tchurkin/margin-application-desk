/*
 * "Copy all" for a college: every piece's title, prompt, limit and answer in one go, in the
 * board's order, to paste into a document or an email. Each answer is the piece as it reads now
 * (rebuilt from its saved document and every edit since, without pending suggestions), a
 * paragraph a line, as the essay's own Copy essay gives it.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { docFromRows, flatten } from "@/lib/suggest/anchor-text";
import type { Copied } from "./clipboard";

export interface SchoolPiece {
  title: string;
  prompt: string;
  limit_kind: "words" | "chars" | "none";
  limit_value: number | null;
  text: string;
}

export const NOT_WRITTEN = "(Not written yet)";

const limitLine = (p: SchoolPiece) =>
  p.limit_kind !== "none" && p.limit_value ? `Limit: ${p.limit_value} ${p.limit_kind === "chars" ? "characters" : "words"}` : null;

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const lines = (s: string) => s.split("\n").map(escape).join("<br>");

/** The college's pieces as one text (and as HTML, for a paste that keeps headings). */
export function schoolCopy(name: string, pieces: SchoolPiece[]): Copied {
  const blocks = pieces.map((p) => {
    const head = [p.title.trim() || "Untitled"];
    if (p.prompt.trim()) head.push(`Prompt: ${p.prompt.trim()}`);
    const limit = limitLine(p);
    if (limit) head.push(limit);
    return `${head.join("\n")}\n\n${p.text.trim() ? p.text.replace(/\s+$/, "") : NOT_WRITTEN}`;
  });
  const text = [name, ...blocks].join("\n\n---\n\n") + "\n";

  const html = [
    `<h1>${escape(name)}</h1>`,
    ...pieces.map((p, i) => {
      const limit = limitLine(p);
      const answer = p.text.trim()
        ? p.text
            .replace(/\s+$/, "")
            .split("\n")
            .map((para) => (para ? `<p>${escape(para)}</p>` : "<p><br></p>"))
            .join("")
        : `<p><em>${NOT_WRITTEN}</em></p>`;
      return (
        (i ? "<hr>" : "") +
        `<h2>${escape(p.title.trim() || "Untitled")}</h2>` +
        (p.prompt.trim() ? `<p><strong>Prompt:</strong> ${lines(p.prompt.trim())}</p>` : "") +
        (limit ? `<p><em>${escape(limit)}</em></p>` : "") +
        answer
      );
    }),
  ].join("");
  return { text, html };
}

const PAGE = 1000;

/** Read these pieces (in this order) and make the college's copy. */
export async function loadSchoolCopy(supabase: SupabaseClient, name: string, pieceIds: string[]): Promise<Copied> {
  if (!pieceIds.length) return schoolCopy(name, []);
  // The edit log first: a compaction landing afterwards only moves edits into doc_state, read
  // next (applying an edit twice does nothing).
  const updates = new Map<string, string[]>();
  for (let last = 0; ; ) {
    const { data, error } = await supabase
      .from("piece_updates")
      .select("id, piece_id, update")
      .in("piece_id", pieceIds)
      .gt("id", last)
      .order("id")
      .limit(PAGE);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { id: number; piece_id: string; update: string }[];
    for (const u of rows) updates.set(u.piece_id, [...(updates.get(u.piece_id) ?? []), u.update]);
    if (rows.length < PAGE) break;
    last = rows[rows.length - 1].id;
  }
  const { data, error } = await supabase
    .from("pieces")
    .select("id, title, prompt, limit_kind, limit_value, doc_state")
    .in("id", pieceIds);
  if (error) throw new Error(error.message);
  const byId = new Map(((data ?? []) as (Omit<SchoolPiece, "text"> & { id: string; doc_state: string | null })[]).map((p) => [p.id, p]));
  const pieces: SchoolPiece[] = [];
  for (const id of pieceIds) {
    const p = byId.get(id);
    if (!p) continue;
    const doc = docFromRows(p.doc_state ?? "", updates.get(id) ?? []);
    try {
      pieces.push({ title: p.title ?? "", prompt: p.prompt ?? "", limit_kind: p.limit_kind, limit_value: p.limit_value, text: flatten(doc).text });
    } finally {
      doc.destroy();
    }
  }
  return schoolCopy(name, pieces);
}
