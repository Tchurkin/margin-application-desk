/*
 * Which ratings the viewer has seen, kept in this browser per desk, so a rating the counselor
 * gives while the student is elsewhere shows as new (a red dot in the rail) until they open
 * the piece. Ratings older than the first time this browser looked are never new.
 */

export interface RatingSeen {
  /** When this browser started keeping track (ms). */
  since: number;
  /** Each piece's rating time the viewer has seen (ms). */
  seen: Record<string, number>;
}

export const ratingSeenKey = (deskId: string) => `desk:ratings-seen:${deskId}`;

export function parseRatingSeen(raw: string | null): RatingSeen | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<RatingSeen>;
    if (typeof v?.since !== "number") return null;
    const seen: Record<string, number> = {};
    if (v.seen && typeof v.seen === "object") for (const [k, t] of Object.entries(v.seen)) if (typeof t === "number") seen[k] = t;
    return { since: v.since, seen };
  } catch {
    return null;
  }
}

const time = (at: string | null | undefined) => {
  const t = at ? Date.parse(at) : NaN;
  return Number.isNaN(t) ? null : t;
};

/** Whether a piece's rating came after the viewer last saw it. */
export function isNewRating(store: RatingSeen | null, pieceId: string, rating: number | null | undefined, ratedAt: string | null | undefined): boolean {
  if (!store || rating === null || rating === undefined) return false;
  const t = time(ratedAt);
  if (t === null) return false;
  return t > (store.seen[pieceId] ?? store.since);
}

/** The store with this rating seen, or the same store when nothing changes. */
export function withRatingSeen(store: RatingSeen, pieceId: string, ratedAt: string | null | undefined): RatingSeen {
  const t = time(ratedAt);
  if (t === null || (store.seen[pieceId] ?? store.since) >= t) return store;
  return { ...store, seen: { ...store.seen, [pieceId]: t } };
}
