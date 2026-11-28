/*
 * News for someone the desk is shared with, about their suggestions and comments: the student
 * declined one and said why, or someone (the student, the assistant, another person on the desk)
 * replied under one. A note on any page of the desk says which piece, and stays until they open
 * it or dismiss it. What they've seen is kept in this browser per desk; a suggestion declined
 * again (after it was put back) is new again. Pure, so it is tested without a browser.
 */

export interface SuggesterNews {
  /** The suggestion's id for a decline, the reply's for a reply. */
  id: string;
  kind: "declined" | "reply";
  piece_id: string;
  /** When it was declined, or replied. */
  at: string | null;
  /** A reply: who wrote it, as the note names them ("The writer", "Claude", "Dad"). */
  who?: string;
  /** A reply: what it's under. */
  on?: "suggestion" | "comment";
}

/** Each item's time the viewer has seen (ms). */
export type NewsSeen = Record<string, number>;

export interface SuggesterNotice {
  href: string;
  text: string;
  /** The items it tells about, to mark seen. */
  items: SuggesterNews[];
}

// The key from when only declines were told (11/28/26), so what was seen then stays seen.
export const newsSeenKey = (deskId: string) => `desk:declines-seen:${deskId}`;

export function parseNewsSeen(raw: string | null): NewsSeen {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    const seen: NewsSeen = {};
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k, t] of Object.entries(v)) if (typeof t === "number") seen[k] = t;
    }
    return seen;
  } catch {
    return {};
  }
}

/** Both stores together: each item's later seen time. */
export function mergeSeen(a: NewsSeen, b: NewsSeen): NewsSeen {
  const out: NewsSeen = { ...a };
  for (const [k, t] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, t);
  return out;
}

const time = (at: string | null | undefined) => {
  const t = at ? Date.parse(at) : NaN;
  return Number.isNaN(t) ? null : t;
};

/** What the viewer hasn't seen yet, oldest first. */
export function unseenNews(items: SuggesterNews[], seen: NewsSeen): SuggesterNews[] {
  return items
    .filter((n) => {
      const t = time(n.at);
      return t !== null && t > (seen[n.id] ?? 0);
    })
    .sort((a, b) => (time(a.at) ?? 0) - (time(b.at) ?? 0));
}

/**
 * The seen store with these items seen, keeping only items still there (`current`: the ids of
 * what's waiting now), so it doesn't grow forever. The same store when nothing changes.
 */
export function withNewsSeen(seen: NewsSeen, items: SuggesterNews[], current?: Set<string>): NewsSeen {
  let next: NewsSeen | null = null;
  for (const n of items) {
    const t = time(n.at);
    if (t === null || (seen[n.id] ?? 0) >= t) continue;
    next ??= { ...seen };
    next[n.id] = t;
  }
  if (current) {
    for (const id of Object.keys(next ?? seen)) {
      if (current.has(id)) continue;
      next ??= { ...seen };
      delete next[id];
    }
  }
  return next ?? seen;
}

const quote = (s: string) => `“${s.length > 40 ? `${s.slice(0, 39)}…` : s}”`;
const lower = (who: string) => (who === "The writer" ? "the writer" : who);

/**
 * The note for what's new, or null. `base` is the desk's address ("/shared/<id>"); `onPiece` is
 * the piece open now, whose news shows in its margin (seen, no note).
 */
export function suggesterNotice(
  unseen: SuggesterNews[],
  titles: Record<string, string>,
  base: string,
  onPiece?: string | null,
): SuggesterNotice | null {
  const items = unseen.filter((n) => n.piece_id !== onPiece);
  if (!items.length) return null;
  // The newest piece first: that's where the note goes.
  const pieces = [...new Set(items.map((n) => n.piece_id).reverse())];
  const first = pieces[0];
  const title = titles[first] ? ` on ${quote(titles[first])}` : "";
  const here = items.filter((n) => n.piece_id === first);
  const declined = here.filter((n) => n.kind === "declined").length;
  const replies = here.filter((n) => n.kind === "reply");
  const one = replies.length === 1 ? replies[0] : null;

  const parts: string[] = [];
  if (declined) parts.push(`The writer declined ${declined === 1 ? "your suggestion" : `${declined} of your suggestions`}${title} and said why`);
  if (replies.length) {
    if (declined) parts.push(one ? `${lower(one.who || "Someone")} replied` : `there are ${replies.length} new replies`);
    else parts.push(one ? `${one.who || "Someone"} replied to your ${one.on ?? "suggestion"}${title}` : `${replies.length} new replies to your suggestions${title}`);
  }
  const rest = items.length - here.length;
  const more = rest ? ` (and ${rest} more on ${pieces.length === 2 ? "another piece" : `${pieces.length - 1} other pieces`})` : "";
  const allDeclined = items.filter((n) => n.kind === "declined").length;
  const them = allDeclined === 1 ? "it" : "them";
  const hint = allDeclined ? ` You can put ${them} back with a note, or withdraw ${them}.` : "";
  return { href: `${base}/piece/${first}`, text: `${parts.join(", and ")}${more}.${hint}`, items };
}

/** The piece open at this address, if any. */
export function pieceAt(path: string, base: string): string | null {
  const m = path.startsWith(`${base}/piece/`) ? path.slice(`${base}/piece/`.length).split(/[/?#]/)[0] : "";
  return m || null;
}
