"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";

/*
 * Replies under a suggestion or comment, to talk it over without accepting or declining it
 * (migration 20261104). A piece's replies are read once and followed live; a reply shows the
 * moment it's sent, and goes again if the server refuses it.
 */

export interface Reply {
  id: string;
  suggestion_id: string;
  piece_id: string;
  author_id: string;
  author_name: string;
  source: "person" | "ai";
  body: string;
  created_at: string;
}

export const REPLY_MAX = 2000;
const COLS = "id, suggestion_id, piece_id, author_id, author_name, source, body, created_at";

/** Postgres or PostgREST saying the table isn't there (a database before migration 20261104). */
const missing = (e: { code?: string } | null) => !!e && (e.code === "42P01" || e.code === "PGRST205" || e.code === "PGRST200");

/** Each suggestion's replies, oldest first. */
export function groupReplies(replies: Reply[]): Map<string, Reply[]> {
  const out = new Map<string, Reply[]>();
  for (const r of [...replies].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))) {
    const list = out.get(r.suggestion_id);
    if (list) list.push(r);
    else out.set(r.suggestion_id, [r]);
  }
  return out;
}

/** A row in, replacing the copy already held (a sent reply coming back with the server's time). */
export function withReply(replies: Reply[], r: Reply): Reply[] {
  return [...replies.filter((x) => x.id !== r.id), r];
}

export function useReplies(pieceId: string, me: { id: string; name: string }) {
  const [replies, setReplies] = useState<Reply[]>([]);
  // null: not read yet; false: this database has no replies yet.
  const [ready, setReady] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<{ suggestionId: string; text: string } | null>(null);

  useEffect(() => {
    const supabase = supabaseBrowser();
    let alive = true;
    const load = async () => {
      const { data, error } = await supabase.from("suggestion_replies").select(COLS).eq("piece_id", pieceId).order("created_at");
      if (!alive) return;
      if (error) {
        if (missing(error)) setReady(false);
        return;
      }
      // What's read replaces what was held, keeping replies still on their way.
      setReplies((held) => {
        const got = (data ?? []) as Reply[];
        const ids = new Set(got.map((r) => r.id));
        return [...got, ...held.filter((r) => !ids.has(r.id) && r.created_at === "")];
      });
      setReady(true);
    };
    const channel = supabase
      .channel(`replies:${pieceId}:${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "suggestion_replies", filter: `piece_id=eq.${pieceId}` }, (p) =>
        setReplies((held) => withReply(held, p.new as Reply)),
      )
      // Deletes can't be filtered by column; ids not held are ignored.
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "suggestion_replies" }, (p) => {
        const id = (p.old as { id?: string }).id;
        if (id) setReplies((held) => held.filter((r) => r.id !== id));
      })
      // Read (again) once following: anything sent before, or while the connection was down.
      .subscribe((status) => status === "SUBSCRIBED" && void load());
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [pieceId]);

  const send = useCallback(
    async (suggestionId: string, text: string) => {
      const body = text.trim().slice(0, REPLY_MAX);
      if (!body) return;
      setProblem(null);
      const r: Reply = {
        id: crypto.randomUUID(),
        suggestion_id: suggestionId,
        piece_id: pieceId,
        author_id: me.id,
        author_name: me.name,
        source: "person",
        body,
        // Empty until the server gives it its time: shown last, as just sent.
        created_at: "",
      };
      setReplies((held) => withReply(held, r));
      const { data, error } = await supabaseBrowser()
        .from("suggestion_replies")
        .insert({ id: r.id, suggestion_id: r.suggestion_id, piece_id: r.piece_id, author_name: r.author_name.slice(0, 80), body })
        .select(COLS)
        .single();
      if (error) {
        setReplies((held) => held.filter((x) => x.id !== r.id));
        setProblem({
          suggestionId,
          text: missing(error)
            ? "Replies need a database update first (supabase/setup.sql)."
            : /dealt with/.test(error.message)
              ? "That one was accepted or declined just now, so the reply didn't go."
              : `Your reply didn't go (${error.message}). Try again.`,
        });
        return false;
      }
      setReplies((held) => withReply(held, data as Reply));
      return true;
    },
    [pieceId, me.id, me.name],
  );

  const remove = useCallback(async (id: string) => {
    let gone: Reply | undefined;
    setReplies((held) => {
      gone = held.find((r) => r.id === id);
      return held.filter((r) => r.id !== id);
    });
    const { error } = await supabaseBrowser().from("suggestion_replies").delete().eq("id", id);
    if (error && gone) {
      const back = gone;
      setReplies((held) => withReply(held, back));
      setProblem({ suggestionId: back.suggestion_id, text: `Couldn't delete your reply (${error.message}).` });
    }
  }, []);

  // A reply still on its way sorts last.
  const bySuggestion = useMemo(
    () => groupReplies(replies.map((r) => (r.created_at ? r : { ...r, created_at: "￿" }))),
    [replies],
  );
  return { bySuggestion, ready, send, remove, problem, clearProblem: () => setProblem(null) };
}
