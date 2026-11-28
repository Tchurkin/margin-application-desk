import { describe, expect, it } from "vitest";
import { mergeSeen, parseNewsSeen, pieceAt, suggesterNotice, unseenNews, withNewsSeen, type SuggesterNews } from "./suggester-notice";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const BASE = "/shared/desk1";
const titles = { [A]: "Why Northfield?", [B]: "A long title that goes on and on past forty characters" };

const declined = (id: string, piece: string, at: string): SuggesterNews => ({ id, kind: "declined", piece_id: piece, at });
const reply = (id: string, piece: string, at: string, who = "The writer", on: "suggestion" | "comment" = "suggestion"): SuggesterNews => ({
  id,
  kind: "reply",
  piece_id: piece,
  at,
  who,
  on,
});
const note = (items: SuggesterNews[], onPiece?: string | null) => suggesterNotice(unseenNews(items, {}), titles, BASE, onPiece);

describe("the note for someone's suggestions", () => {
  it("points to the piece of a decline and says what can be done", () => {
    const n = note([declined("s1", A, "2026-11-28T10:00:00Z")]);
    expect(n?.href).toBe(`${BASE}/piece/${A}`);
    expect(n?.text).toBe("The writer declined your suggestion on “Why Northfield?” and said why. You can put it back with a note, or withdraw it.");
  });

  it("counts several, newest piece first, and cuts a long title", () => {
    const n = note([declined("s1", A, "2026-11-28T10:00:00Z"), declined("s2", B, "2026-11-28T11:00:00Z"), declined("s3", B, "2026-11-28T11:01:00Z")]);
    expect(n?.href).toBe(`${BASE}/piece/${B}`);
    expect(n?.text).toContain("declined 2 of your suggestions on “A long title that goes on and on past f…”");
    expect(n?.text).toContain("(and 1 more on another piece)");
    expect(n?.text).toContain("put them back");
    expect(n?.items).toHaveLength(3);
  });

  it("tells of a reply, saying who and under what", () => {
    expect(note([reply("r1", A, "2026-11-28T10:00:00Z")])?.text).toBe("The writer replied to your suggestion on “Why Northfield?”.");
    expect(note([reply("r1", A, "2026-11-28T10:00:00Z", "Claude", "comment")])?.text).toBe("Claude replied to your comment on “Why Northfield?”.");
    expect(note([reply("r1", A, "2026-11-28T10:00:00Z"), reply("r2", A, "2026-11-28T10:01:00Z", "Dad")])?.text).toBe(
      "2 new replies to your suggestions on “Why Northfield?”.",
    );
  });

  it("puts a decline and a reply on one piece together", () => {
    const n = note([declined("s1", A, "2026-11-28T10:00:00Z"), reply("r1", A, "2026-11-28T10:01:00Z")]);
    expect(n?.text).toBe(
      "The writer declined your suggestion on “Why Northfield?” and said why, and the writer replied. You can put it back with a note, or withdraw it.",
    );
  });

  it("says nothing for what's already seen, and again for a suggestion declined again", () => {
    const seen = withNewsSeen({}, [declined("s1", A, "2026-11-28T10:00:00Z")]);
    expect(suggesterNotice(unseenNews([declined("s1", A, "2026-11-28T10:00:00Z")], seen), titles, BASE)).toBeNull();
    expect(unseenNews([declined("s1", A, "2026-11-28T12:00:00Z")], seen)).toHaveLength(1);
  });

  it("leaves out the piece that's open, where the margin shows it", () => {
    const items = [declined("s1", A, "2026-11-28T10:00:00Z"), reply("r1", A, "2026-11-28T10:01:00Z")];
    expect(note(items, pieceAt(`${BASE}/piece/${A}`, BASE))).toBeNull();
    expect(note(items, pieceAt(`${BASE}/write`, BASE))).not.toBeNull();
  });

  it("forgets what's no longer there, and keeps the later of two seen times", () => {
    const seen = withNewsSeen({}, [declined("s1", A, "2026-11-28T10:00:00Z"), reply("r2", A, "2026-11-28T10:00:00Z")]);
    expect(Object.keys(withNewsSeen(seen, [], new Set(["r2"])))).toEqual(["r2"]);
    expect(withNewsSeen(seen, [declined("s1", A, "2026-11-28T09:00:00Z")])).toBe(seen);
    expect(mergeSeen({ s1: 5, s2: 1 }, { s1: 3, s2: 4, s3: 2 })).toEqual({ s1: 5, s2: 4, s3: 2 });
  });

  it("reads a broken store as nothing seen", () => {
    expect(parseNewsSeen("not json")).toEqual({});
    expect(parseNewsSeen('{"s1": 5, "s2": "x"}')).toEqual({ s1: 5 });
    expect(parseNewsSeen("[1]")).toEqual({});
  });

  it("finds the piece in the address", () => {
    expect(pieceAt(`${BASE}/piece/${A}`, BASE)).toBe(A);
    expect(pieceAt(`${BASE}/piece/${A}/history`, BASE)).toBe(A);
    expect(pieceAt(BASE, BASE)).toBeNull();
  });
});
