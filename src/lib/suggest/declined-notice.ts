/*
 * When the student declines someone's suggestion and says why, the person who suggested it hears
 * about it on the desk, wherever they are on it: a note says which piece, and stays until they
 * open it or dismiss it. What they've seen is kept in this browser per desk; a suggestion
 * declined again (after it was put back) is new again. Pure, so it is tested without a browser.
 */

export interface DeclinedRow {
  id: string;
  piece_id: string;
  resolved_at: string | null;
  decline_reason: string;
}

/** Each declined suggestion's decline time the viewer has seen (ms). */
export type DeclinesSeen = Record<string, number>;

export interface DeclineNotice {
  href: string;
  text: string;
  /** The rows it tells about, to mark seen. */
  rows: DeclinedRow[];
}

export const declinesSeenKey = (deskId: string) => `desk:declines-seen:${deskId}`;

export function parseDeclinesSeen(raw: string | null): DeclinesSeen {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    const seen: DeclinesSeen = {};
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k, t] of Object.entries(v)) if (typeof t === "number") seen[k] = t;
    }
    return seen;
  } catch {
    return {};
  }
}

/** Both stores together: each suggestion's later seen time. */
export function mergeSeen(a: DeclinesSeen, b: DeclinesSeen): DeclinesSeen {
  const out: DeclinesSeen = { ...a };
  for (const [k, t] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, t);
  return out;
}

const time = (at: string | null | undefined) => {
  const t = at ? Date.parse(at) : NaN;
  return Number.isNaN(t) ? null : t;
};

/** The declined-with-a-reason suggestions the viewer hasn't seen yet, oldest first. */
export function unseenDeclines(rows: DeclinedRow[], seen: DeclinesSeen): DeclinedRow[] {
  return rows
    .filter((r) => {
      const t = time(r.resolved_at);
      return !!r.decline_reason.trim() && t !== null && t > (seen[r.id] ?? 0);
    })
    .sort((a, b) => (time(a.resolved_at) ?? 0) - (time(b.resolved_at) ?? 0));
}

/**
 * The seen store with these rows seen, keeping only suggestions still waiting (`waiting`: the ids
 * declined with a reason now), so it doesn't grow forever. The same store when nothing changes.
 */
export function withDeclinesSeen(seen: DeclinesSeen, rows: DeclinedRow[], waiting?: Set<string>): DeclinesSeen {
  let next: DeclinesSeen | null = null;
  for (const r of rows) {
    const t = time(r.resolved_at);
    if (t === null || (seen[r.id] ?? 0) >= t) continue;
    next ??= { ...seen };
    next[r.id] = t;
  }
  if (waiting) {
    for (const id of Object.keys(next ?? seen)) {
      if (waiting.has(id)) continue;
      next ??= { ...seen };
      delete next[id];
    }
  }
  return next ?? seen;
}

const quote = (s: string) => `“${s.length > 40 ? `${s.slice(0, 39)}…` : s}”`;

/**
 * The note for what's new, or null. `base` is the desk's address ("/shared/<id>"); `onPiece` is
 * the piece open now, whose new declines show in its margin (seen, no note).
 */
export function declineNotice(
  unseen: DeclinedRow[],
  titles: Record<string, string>,
  base: string,
  onPiece?: string | null,
): DeclineNotice | null {
  const rows = unseen.filter((r) => r.piece_id !== onPiece);
  if (!rows.length) return null;
  // The newest piece first: that's where the note goes.
  const pieces = [...new Set(rows.map((r) => r.piece_id).reverse())];
  const first = pieces[0];
  const title = titles[first] ? ` on ${quote(titles[first])}` : "";
  const here = rows.filter((r) => r.piece_id === first).length;
  const what = here === 1 ? "your suggestion" : `${here} of your suggestions`;
  const more = pieces.length > 1 ? ` (and ${rows.length - here} more on ${pieces.length - 1 === 1 ? "another piece" : `${pieces.length - 1} other pieces`})` : "";
  return {
    href: `${base}/piece/${first}`,
    text: `The writer declined ${what}${title} and said why${more}. You can put ${rows.length === 1 ? "it" : "them"} back with a note, or withdraw ${rows.length === 1 ? "it" : "them"}.`,
    rows,
  };
}

/** The piece open at this address, if any. */
export function pieceAt(path: string, base: string): string | null {
  const m = path.startsWith(`${base}/piece/`) ? path.slice(`${base}/piece/`.length).split(/[/?#]/)[0] : "";
  return m || null;
}
