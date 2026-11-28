/*
 * The order of a college's pieces, the same everywhere the desk lists them (the Write rail and
 * tabs, the board, a college's page). Pieces keep the order they were added in (sort, then when
 * they were made, then id, so two made in the same instant never swap places between page
 * loads), except that numbered or lettered pieces ("Short answer 1", "2 · Community", "Prompt #3",
 * "PIQ A") are put in order among the places they hold. Unnumbered pieces never move. An order
 * set on purpose (the connector's order_pieces gives each piece its own sort) always wins: only
 * pieces that share a sort are put in number order.
 */

export interface OrderablePiece {
  id: string;
  college_id: string | null;
  title: string;
  sort?: number | null;
  created_at?: string | null;
  /** A version of another piece is never numbered: it follows the piece it is a version of. */
  variant_of?: string | null;
}

/** Words that come before a piece's number or letter: "Short answer 2", "Essay #3", "PIQ A". */
const WORDS = String.raw`(?:piqs?|prompts?|questions?|essays?|short\s+answers?|answers?|responses?|parts?|supplements?|supplementals?|topics?|options?|no\.?)`;
const LABELED = new RegExp(String.raw`\b${WORDS}\s*#?\s*(\d{1,3})\b`, "i");
/**
 * A capital letter after one of those words, then the end, punctuation or a capitalized word
 * (the word's first character is captured, to check its case, which the "i" flag would ignore).
 */
const LABELED_LETTER = new RegExp(String.raw`\b${WORDS}(?:\s*#\s*|\s+)([A-Za-z])(?=$|\s*[·.):,\-–—]|\s+(\S))`, "i");
/** A number at the start: "1 · Why us", "2. Community", "3) Activity", "4 - Quote". */
const LEADING = /^\s*#?(\d{1,3})\s*(?:[·.):\-–—]|$)/;
/** A capital letter at the start: "A. Leadership", "B) Creativity". */
const LEADING_LETTER = /^\s*([A-Z])\s*(?:[·.):\-–—]|$)/;
/** A number marked with #: "Why us #2". */
const HASHED = /#\s*(\d{1,3})\b/;

/** A's place in the alphabet, for a capital letter only ("Essay I wrote" isn't lettered). */
const letter = (m: RegExpMatchArray | null) => (m && /^[A-Z]$/.test(m[1]) ? m[1].charCodeAt(0) - 64 : null);

/** The number in a piece's title (A = 1, B = 2 for lettered ones), or null when it has none. */
export function pieceNumber(title: string): number | null {
  const m = title.match(LEADING) ?? title.match(LABELED) ?? title.match(HASHED);
  if (m) return Number(m[1]);
  const labeled = title.match(LABELED_LETTER);
  const next = labeled?.[2];
  return letter(title.match(LEADING_LETTER)) ?? (next === undefined || /^[A-Z(\[]$/.test(next) ? letter(labeled) : null);
}

/** Added order: sort, then created, then id (so ties always fall the same way). */
export function compareAdded(a: OrderablePiece, b: OrderablePiece): number {
  const s = (a.sort ?? 0) - (b.sort ?? 0);
  if (s !== 0) return s;
  const ca = a.created_at ?? "";
  const cb = b.created_at ?? "";
  if (ca !== cb) return ca < cb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Pieces in the desk's order: added order, with each college's numbered pieces (and the
 * independent pieces' numbered ones) sorted by number in the places they hold, among the pieces
 * that share a sort (a set order isn't changed).
 */
export function orderPieces<T extends OrderablePiece>(pieces: T[]): T[] {
  const out = [...pieces].sort(compareAdded);
  const ids = new Set(out.map((p) => p.id));
  const numbered = new Map<string, { at: number; n: number }[]>();
  out.forEach((p, at) => {
    if (p.variant_of && ids.has(p.variant_of)) return;
    const n = pieceNumber(p.title);
    if (n === null) return;
    const key = `${p.college_id ?? ""}|${p.sort ?? 0}`;
    numbered.set(key, [...(numbered.get(key) ?? []), { at, n }]);
  });
  const placed = [...out];
  for (const list of numbered.values()) {
    const byNumber = [...list].sort((a, b) => a.n - b.n || a.at - b.at);
    list.forEach((slot, i) => (placed[slot.at] = out[byNumber[i].at]));
  }
  return placed;
}
