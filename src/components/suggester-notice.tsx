"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  mergeSeen,
  newsSeenKey,
  parseNewsSeen,
  pieceAt,
  suggesterNotice,
  unseenNews,
  withNewsSeen,
  type NewsSeen,
  type SuggesterNews,
  type SuggesterNotice as Notice,
} from "@/lib/suggest/suggester-notice";
import { supabaseBrowser } from "@/lib/supabase/client";

/*
 * For someone the desk is shared with: when the student declines one of their suggestions and
 * says why, or someone replies under one of their suggestions or comments, a note on any page of
 * the desk says so and points to the piece. It stays until they open the piece or dismiss it,
 * and comes up again on their next visit if they didn't (see src/lib/suggest/suggester-notice.ts).
 */

const POLL_MS = 20_000;

function readSeen(deskId: string): NewsSeen {
  try {
    return parseNewsSeen(localStorage.getItem(newsSeenKey(deskId)));
  } catch {
    return {};
  }
}

function writeSeen(deskId: string, seen: NewsSeen) {
  try {
    localStorage.setItem(newsSeenKey(deskId), JSON.stringify(seen));
  } catch {
    // Private mode: the note comes back next visit.
  }
}

type ReplyRow = {
  id: string;
  piece_id: string;
  created_at: string;
  author_id: string;
  author_name: string;
  source: string;
  suggestions: ReplyParent | ReplyParent[] | null;
};
type ReplyParent = { kind: string; status: string; decline_reason?: string };

/** A database without reasons (before migration 20261103) or replies (before 20261104). */
const notThere = (e: { code?: string } | null) => !!e && ["42P01", "42703", "PGRST200", "PGRST204", "PGRST205"].includes(e.code ?? "");

export function SuggesterNotice({ deskId, userId, ownerId, base }: { deskId: string; userId: string; ownerId: string; base: string }) {
  const path = usePathname();
  const [news, setNews] = useState<SuggesterNews[] | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  // Seen in this tab (kept here too, so a browser without storage still drops a dismissed note).
  const [seen, setSeen] = useState<NewsSeen>(() => readSeen(deskId));
  const seenRef = useRef(seen);
  // A new page: take in what the last one saw (the piece just left, another browser tab).
  const [seenAt, setSeenAt] = useState(path);
  if (seenAt !== path) {
    setSeenAt(path);
    setSeen((s) => mergeSeen(s, readSeen(deskId)));
  }

  /** These seen, and (given what's there now) the ones no longer there forgotten. */
  const record = (these: SuggesterNews[], current?: SuggesterNews[]) => {
    const next = withNewsSeen(mergeSeen(readSeen(deskId), seenRef.current), these, current && new Set(current.map((n) => n.id)));
    seenRef.current = next;
    writeSeen(deskId, next);
    return next;
  };

  useEffect(() => {
    const supabase = supabaseBrowser();
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const load = async () => {
      const { data: pieces, error: piecesError } = await supabase.from("pieces").select("id, title").eq("desk_id", deskId);
      if (!alive || piecesError) return;
      const ids = (pieces ?? []).map((p) => p.id as string);
      setTitles(Object.fromEntries((pieces ?? []).map((p) => [p.id as string, (p.title as string) ?? ""])));
      if (!ids.length) {
        setNews([]);
        return;
      }
      const [declines, replies] = await Promise.all([
        supabase
          .from("suggestions")
          .select("id, piece_id, resolved_at")
          .eq("author_id", userId)
          .eq("status", "declined")
          .neq("decline_reason", "")
          .in("piece_id", ids),
        // Replies by others under this person's suggestions and comments still in the margin.
        supabase
          .from("suggestion_replies")
          .select("id, piece_id, created_at, author_id, author_name, source, suggestions!inner(kind, author_id, status, decline_reason)")
          .eq("suggestions.author_id", userId)
          .neq("author_id", userId)
          .in("piece_id", ids),
      ]);
      if (!alive) return;
      // A database without reasons or replies has nothing of that to tell; any other failed read
      // leaves what was read before (rather than forget what was seen).
      if ((declines.error && !notThere(declines.error)) || (replies.error && !notThere(replies.error))) return;
      const out: SuggesterNews[] = [];
      for (const d of (declines.data ?? []) as { id: string; piece_id: string; resolved_at: string | null }[]) {
        out.push({ id: d.id, kind: "declined", piece_id: d.piece_id, at: d.resolved_at });
      }
      for (const r of (replies.data ?? []) as unknown as ReplyRow[]) {
        const s = Array.isArray(r.suggestions) ? r.suggestions[0] : r.suggestions;
        // Only under ones still in the margin: open, or declined with a reason.
        if (!s || !(s.status === "open" || (s.status === "declined" && !!s.decline_reason))) continue;
        out.push({
          id: r.id,
          kind: "reply",
          piece_id: r.piece_id,
          at: r.created_at,
          who: r.source === "person" && r.author_id === ownerId ? "The writer" : r.author_name || "Someone",
          on: s?.kind === "comment" ? "comment" : "suggestion",
        });
      }
      setNews(out);
    };
    const again = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 400);
    };

    void load();
    const channel = supabase
      .channel(`suggester:${deskId}:${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "suggestions", filter: `author_id=eq.${userId}` }, again)
      // Replies anywhere this person can read: read again, and the query picks out theirs.
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "suggestion_replies" }, again)
      .subscribe((status) => status === "SUBSCRIBED" && again());
    // A whole desk's suggestions don't always arrive live: read again now and then while in view.
    const poll = setInterval(() => document.visibilityState === "visible" && again(), POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && again();
    document.addEventListener("visibilitychange", onVisible);
    // Another browser tab saw them.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== newsSeenKey(deskId)) return;
      seenRef.current = mergeSeen(seenRef.current, readSeen(deskId));
      setSeen(seenRef.current);
    };
    window.addEventListener("storage", onStorage);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("storage", onStorage);
      void supabase.removeChannel(channel);
    };
  }, [deskId, userId, ownerId]);

  const onPiece = pieceAt(path, base);
  // The open piece's news is in its margin, in front of them: no note for that.
  const notice: Notice | null = news ? suggesterNotice(unseenNews(news, seen), titles, base, onPiece) : null;

  // ...and it's seen, so the note doesn't bring it up later. Each read also forgets what's no
  // longer there (put back, withdrawn, dismissed, resolved).
  useEffect(() => {
    if (!news) return;
    record(
      news.filter((n) => n.piece_id === onPiece),
      news,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [news, onPiece]);

  return (
    <div
      data-testid="suggester-notice"
      data-ready={news ? "true" : "false"}
      role="status"
      className="pointer-events-none fixed right-4 bottom-4 z-50 flex max-w-sm flex-col gap-2"
    >
      {notice && (
        <div className="card pointer-events-auto flex items-start gap-3 px-4 py-3 text-sm shadow-lg">
          <span aria-hidden className="mt-1.5 inline-block size-2 shrink-0 rounded-full bg-accent" />
          <span className="min-w-0 flex-1">
            {notice.text}{" "}
            <Link href={notice.href} className="font-medium text-accent underline underline-offset-2">
              Open
            </Link>
          </span>
          <button type="button" aria-label="Dismiss" className="shrink-0 text-muted hover:text-ink" onClick={() => setSeen(record(notice.items))}>
            ×
          </button>
        </div>
      )}
    </div>
  );
}
