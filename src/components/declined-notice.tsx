"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  declineNotice,
  declinesSeenKey,
  mergeSeen,
  parseDeclinesSeen,
  pieceAt,
  unseenDeclines,
  withDeclinesSeen,
  type DeclinedRow,
  type DeclinesSeen,
  type DeclineNotice,
} from "@/lib/suggest/declined-notice";
import { supabaseBrowser } from "@/lib/supabase/client";

/*
 * For someone the desk is shared with: when the student declines one of their suggestions and
 * says why, a note on any page of the desk says so and points to the piece, where the suggestion
 * waits in the margin with the reason. It stays until they open the piece or dismiss it, and
 * comes up again on their next visit if they didn't (see src/lib/suggest/declined-notice.ts).
 */

const POLL_MS = 20_000;

function readSeen(deskId: string): DeclinesSeen {
  try {
    return parseDeclinesSeen(localStorage.getItem(declinesSeenKey(deskId)));
  } catch {
    return {};
  }
}

function writeSeen(deskId: string, seen: DeclinesSeen) {
  try {
    localStorage.setItem(declinesSeenKey(deskId), JSON.stringify(seen));
  } catch {
    // Private mode: the note comes back next visit.
  }
}

export function DeclinedNotice({ deskId, userId, base }: { deskId: string; userId: string; base: string }) {
  const path = usePathname();
  const [rows, setRows] = useState<DeclinedRow[] | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  // Seen in this tab (kept here too, so a browser without storage still drops a dismissed note).
  const [seen, setSeen] = useState<DeclinesSeen>(() => readSeen(deskId));
  const seenRef = useRef(seen);
  // A new page: take in what the last one saw (the piece just left, another browser tab).
  const [seenAt, setSeenAt] = useState(path);
  if (seenAt !== path) {
    setSeenAt(path);
    setSeen((s) => mergeSeen(s, readSeen(deskId)));
  }

  /** These seen, and (given what's waiting now) the ones no longer waiting forgotten. */
  const record = (these: DeclinedRow[], waiting?: DeclinedRow[]) => {
    const next = withDeclinesSeen(mergeSeen(readSeen(deskId), seenRef.current), these, waiting && new Set(waiting.map((r) => r.id)));
    seenRef.current = next;
    writeSeen(deskId, next);
    return next;
  };

  useEffect(() => {
    const supabase = supabaseBrowser();
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const load = async () => {
      const { data: pieces } = await supabase.from("pieces").select("id, title").eq("desk_id", deskId);
      const ids = (pieces ?? []).map((p) => p.id as string);
      if (!alive) return;
      setTitles(Object.fromEntries((pieces ?? []).map((p) => [p.id as string, (p.title as string) ?? ""])));
      if (!ids.length) {
        setRows([]);
        return;
      }
      const { data, error } = await supabase
        .from("suggestions")
        .select("id, piece_id, resolved_at, decline_reason")
        .eq("author_id", userId)
        .eq("status", "declined")
        .neq("decline_reason", "")
        .in("piece_id", ids);
      // A database before migration 20261103 has no reasons: nothing to tell (and a failed read
      // leaves what was read before).
      if (!alive || error) return;
      setRows((data ?? []) as DeclinedRow[]);
    };
    const again = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 400);
    };

    void load();
    const channel = supabase
      .channel(`declines:${deskId}:${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "suggestions", filter: `author_id=eq.${userId}` }, again)
      .subscribe((status) => status === "SUBSCRIBED" && again());
    // A whole desk's suggestions don't always arrive live: read again now and then while in view.
    const poll = setInterval(() => document.visibilityState === "visible" && again(), POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && again();
    document.addEventListener("visibilitychange", onVisible);
    // Another browser tab saw them.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== declinesSeenKey(deskId)) return;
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
  }, [deskId, userId]);

  const onPiece = pieceAt(path, base);
  // The open piece's declines are in its margin, in front of them: no note for those.
  const notice: DeclineNotice | null = rows ? declineNotice(unseenDeclines(rows, seen), titles, base, onPiece) : null;

  // ...and they're seen, so the note doesn't bring them up later. Each read also forgets
  // suggestions no longer waiting (put back, withdrawn, dismissed).
  useEffect(() => {
    if (!rows) return;
    record(
      rows.filter((r) => r.piece_id === onPiece),
      rows,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, onPiece]);

  return (
    <div
      data-testid="declined-notice"
      data-ready={rows ? "true" : "false"}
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
          <button type="button" aria-label="Dismiss" className="shrink-0 text-muted hover:text-ink" onClick={() => setSeen(record(notice.rows))}>
            ×
          </button>
        </div>
      )}
    </div>
  );
}
