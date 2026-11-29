import type { SupabaseClient } from "@supabase/supabase-js";
import type { BackendResult, Suggestion, SuggestionBackend, SuggestionStatus } from "./store";

export const SUGGESTION_COLS =
  "id, piece_id, author_id, author_name, source, kind, anchor_from, anchor_to, quote, body, note, context, decline_reason, again_note, status, version, created_at";

/** Columns added by later migrations, newest first, for databases that don't have them yet. */
const OPTIONAL_COLS = [", decline_reason, again_note", ", context", ", note"];

/** Refusals that retrying won't fix: policy, trigger, or a deleted piece. */
function outcome(error: { code?: string } | null): BackendResult {
  if (!error) return "ok";
  if (error.code && ["42501", "23503", "P0001", "PGRST116"].includes(error.code)) return "rejected";
  return "retry";
}

/** Postgres "undefined column", or PostgREST "column not in schema". */
const missingColumn = (e: { code?: string } | null) => e?.code === "42703" || e?.code === "PGRST204";

export class SupabaseSuggestionBackend implements SuggestionBackend {
  /**
   * `onBehind` hears when the database refuses a kind of suggestion it doesn't know yet (a
   * comment, before migration 20261022). It stays parked here and is sent once the database has it.
   */
  constructor(
    private supabase: SupabaseClient,
    private opts: { onBehind?: (kind: Suggestion["kind"] | "reason") => void } = {},
  ) {}

  /** The open ones, and the ones declined with a reason (they wait in the margin). */
  async list(pieceId: string) {
    const query = (cols: string) =>
      this.supabase.from("suggestions").select(cols).eq("piece_id", pieceId).eq("status", "open").order("created_at");
    let cols = SUGGESTION_COLS;
    let { data, error } = await query(cols);
    for (const drop of OPTIONAL_COLS) {
      if (!missingColumn(error)) break;
      cols = cols.replace(drop, "");
      ({ data, error } = await query(cols));
    }
    if (error) throw error;
    const open = data as unknown as Suggestion[];
    // Before migration 20261103 there are no reasons, so nothing declined waits.
    if (!cols.includes("decline_reason")) return open;
    const declined = await this.supabase
      .from("suggestions")
      .select(cols)
      .eq("piece_id", pieceId)
      .eq("status", "declined")
      .neq("decline_reason", "")
      .order("created_at");
    if (declined.error) throw declined.error;
    return [...open, ...(declined.data as unknown as Suggestion[])];
  }

  async put(s: Suggestion) {
    const row: Record<string, unknown> = {
      id: s.id,
      piece_id: s.piece_id,
      author_name: s.author_name,
      source: s.source,
      kind: s.kind,
      anchor_from: s.anchor_from,
      anchor_to: s.anchor_to,
      quote: s.quote,
      body: s.body,
      version: s.version,
      created_at: s.created_at,
    };
    if (s.context) row.context = s.context;
    // Why it's suggested: the suggester's own words, or an assistant's kept when one of its
    // comments is put back ("" when they take theirs away).
    if (s.note !== undefined) row.note = s.note;
    let { error } = await this.supabase.from("suggestions").upsert(row, { onConflict: "id" });
    // An older database: without the context (before 20260927), then without the note (20260925).
    for (const col of ["context", "note"]) {
      if (!missingColumn(error) || !(col in row)) continue;
      delete row[col];
      ({ error } = await this.supabase.from("suggestions").upsert(row, { onConflict: "id" }));
    }
    // A check the database fails it on: its kind is newer than the database. Kept, and retried.
    if (error?.code === "23514") this.opts.onBehind?.(s.kind);
    return outcome(error);
  }

  async remove(id: string) {
    const { error } = await this.supabase.from("suggestions").delete().eq("id", id);
    return outcome(error);
  }

  async resolve(id: string, status: SuggestionStatus, reason?: string) {
    const change: Record<string, unknown> = { status };
    if (reason !== undefined) change.decline_reason = reason;
    let { error } = await this.supabase.from("suggestions").update(change).eq("id", id);
    // Before migration 20261103: declined all the same, without the reason.
    if (missingColumn(error) && "decline_reason" in change) {
      this.opts.onBehind?.("reason");
      ({ error } = await this.supabase.from("suggestions").update({ status }).eq("id", id));
    }
    return outcome(error);
  }

  async putBack(id: string, note: string) {
    const { error } = await this.supabase.from("suggestions").update({ status: "open", again_note: note }).eq("id", id);
    return outcome(error);
  }
}
