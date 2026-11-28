"use client";

import { useCallback, useEffect, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { isNewRating, parseRatingSeen, ratingSeenKey, withRatingSeen, type RatingSeen } from "@/lib/write/rating-seen";
import type { RailGroup } from "@/lib/write/rail";
import { usePref, writePref } from "./hooks";

/** A piece's rating as the rail shows it. */
export interface LiveRating {
  rating: number | null;
  rating_stale: boolean;
  rating_ai: string;
  rated_at: string | null;
}

/** How often ratings are read again while the page is in view, in case a live change was missed. */
const POLL_MS = 20_000;

const fromRow = (row: Record<string, unknown>): LiveRating => ({
  rating: typeof row.rating === "number" ? row.rating : null,
  rating_stale: row.rating_stale === true,
  rating_ai: typeof row.rating_ai === "string" ? row.rating_ai : "",
  rated_at: typeof row.rated_at === "string" ? row.rated_at : null,
});

const same = (a: LiveRating | undefined, b: LiveRating) =>
  !!a && a.rating === b.rating && a.rating_stale === b.rating_stale && a.rating_ai === b.rating_ai && a.rated_at === b.rated_at;

function initialRatings(groups: RailGroup[]): Record<string, LiveRating> {
  const out: Record<string, LiveRating> = {};
  for (const g of groups) for (const p of g.pieces) out[p.id] = fromRow(p as unknown as Record<string, unknown>);
  return out;
}

/**
 * Every piece's rating, kept current: when the counselor rates a piece (or it is edited and the
 * rating goes stale), the rail shows it at once, without opening the piece.
 */
export function useLiveRatings(groups: RailGroup[], deskId: string): Record<string, LiveRating> {
  const [ratings, setRatings] = useState(() => initialRatings(groups));
  // A new page's ratings take over from what was read before.
  const [from, setFrom] = useState(groups);
  if (from !== groups) {
    setFrom(groups);
    setRatings(initialRatings(groups));
  }

  useEffect(() => {
    if (!deskId) return;
    const supabase = supabaseBrowser();
    let alive = true;
    const merge = (rows: Record<string, unknown>[]) =>
      setRatings((cur) => {
        let next = cur;
        for (const row of rows) {
          if (typeof row.id !== "string" || !("rating" in row)) continue;
          const r = fromRow(row);
          if (same(next[row.id], r)) continue;
          if (next === cur) next = { ...cur };
          next[row.id] = r;
        }
        return next;
      });
    const read = async () => {
      const q = (cols: string) => supabase.from("pieces").select(cols).eq("desk_id", deskId);
      let res = await q("id, rating, rating_stale, rating_ai, rated_at");
      // Before migration 20261028 there is no AI note.
      if (res.error) res = await q("id, rating, rating_stale, rated_at");
      if (alive && !res.error && res.data) merge(res.data as unknown as Record<string, unknown>[]);
    };
    const channel = supabase
      .channel(`ratings:${deskId}:${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "pieces", filter: `desk_id=eq.${deskId}` }, (p) =>
        merge([p.new as Record<string, unknown>]),
      )
      .subscribe((status) => status === "SUBSCRIBED" && void read());
    const poll = setInterval(() => document.visibilityState === "visible" && void read(), POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && void read();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [deskId]);

  return ratings;
}

/**
 * Which ratings are new to this browser, and a way to mark one seen. The first visit starts
 * keeping track, so ratings from before it never show as new.
 */
export function useRatingSeen(deskId: string): { isNew: (id: string, r: LiveRating | undefined) => boolean; markSeen: (id: string, ratedAt: string | null) => void } {
  const key = ratingSeenKey(deskId);
  const raw = usePref(key);
  const store: RatingSeen | null = parseRatingSeen(raw);
  useEffect(() => {
    if (deskId && !parseRatingSeen(raw)) writePref(key, JSON.stringify({ since: Date.now(), seen: {} } satisfies RatingSeen));
  }, [deskId, key, raw]);
  const markSeen = useCallback(
    (id: string, ratedAt: string | null) => {
      const cur = parseRatingSeen(raw);
      if (!cur) return;
      const next = withRatingSeen(cur, id, ratedAt);
      if (next !== cur) writePref(key, JSON.stringify(next));
    },
    [key, raw],
  );
  return { isNew: (id, r) => !!r && isNewRating(store, id, r.rating, r.rated_at), markSeen };
}
