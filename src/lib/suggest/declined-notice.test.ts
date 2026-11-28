import { describe, expect, it } from "vitest";
import { declineNotice, mergeSeen, parseDeclinesSeen, pieceAt, unseenDeclines, withDeclinesSeen, type DeclinedRow } from "./declined-notice";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const BASE = "/shared/desk1";
const titles = { [A]: "Why Northfield?", [B]: "A long title that goes on and on past forty characters" };

const row = (id: string, piece: string, at: string, reason = "It was a cat, really."): DeclinedRow => ({
  id,
  piece_id: piece,
  resolved_at: at,
  decline_reason: reason,
});

describe("the note for a suggestion declined with a reason", () => {
  it("points to the piece and says what can be done", () => {
    const n = declineNotice(unseenDeclines([row("s1", A, "2026-11-28T10:00:00Z")], {}), titles, BASE);
    expect(n?.href).toBe(`${BASE}/piece/${A}`);
    expect(n?.text).toBe("The writer declined your suggestion on “Why Northfield?” and said why. You can put it back with a note, or withdraw it.");
  });

  it("counts several, newest piece first, and cuts a long title", () => {
    const rows = [row("s1", A, "2026-11-28T10:00:00Z"), row("s2", B, "2026-11-28T11:00:00Z"), row("s3", B, "2026-11-28T11:01:00Z")];
    const n = declineNotice(unseenDeclines(rows, {}), titles, BASE);
    expect(n?.href).toBe(`${BASE}/piece/${B}`);
    expect(n?.text).toContain("declined 2 of your suggestions on “A long title that goes on and on past f…”");
    expect(n?.text).toContain("(and 1 more on another piece)");
    expect(n?.text).toContain("put them back");
    expect(n?.rows).toHaveLength(3);
  });

  it("says nothing for a decline without a reason, or one already seen", () => {
    expect(declineNotice(unseenDeclines([row("s1", A, "2026-11-28T10:00:00Z", "  ")], {}), titles, BASE)).toBeNull();
    const seen = withDeclinesSeen({}, [row("s1", A, "2026-11-28T10:00:00Z")]);
    expect(declineNotice(unseenDeclines([row("s1", A, "2026-11-28T10:00:00Z")], seen), titles, BASE)).toBeNull();
  });

  it("comes up again when the suggestion is put back and declined again", () => {
    const seen = withDeclinesSeen({}, [row("s1", A, "2026-11-28T10:00:00Z")]);
    expect(unseenDeclines([row("s1", A, "2026-11-28T12:00:00Z", "Still a cat.")], seen)).toHaveLength(1);
  });

  it("leaves out the piece that's open, where the margin shows it", () => {
    const rows = [row("s1", A, "2026-11-28T10:00:00Z")];
    expect(declineNotice(unseenDeclines(rows, {}), titles, BASE, pieceAt(`${BASE}/piece/${A}`, BASE))).toBeNull();
    expect(declineNotice(unseenDeclines(rows, {}), titles, BASE, pieceAt(`${BASE}/write`, BASE))).not.toBeNull();
  });

  it("forgets suggestions no longer waiting, and keeps the later of two seen times", () => {
    const seen = withDeclinesSeen({}, [row("s1", A, "2026-11-28T10:00:00Z"), row("s2", A, "2026-11-28T10:00:00Z")]);
    expect(Object.keys(withDeclinesSeen(seen, [], new Set(["s2"])))).toEqual(["s2"]);
    expect(withDeclinesSeen(seen, [row("s1", A, "2026-11-28T09:00:00Z")])).toBe(seen);
    expect(mergeSeen({ s1: 5, s2: 1 }, { s1: 3, s2: 4, s3: 2 })).toEqual({ s1: 5, s2: 4, s3: 2 });
  });

  it("reads a broken store as nothing seen", () => {
    expect(parseDeclinesSeen("not json")).toEqual({});
    expect(parseDeclinesSeen('{"s1": 5, "s2": "x"}')).toEqual({ s1: 5 });
    expect(parseDeclinesSeen("[1]")).toEqual({});
  });

  it("finds the piece in the address", () => {
    expect(pieceAt(`${BASE}/piece/${A}`, BASE)).toBe(A);
    expect(pieceAt(`${BASE}/piece/${A}/history`, BASE)).toBe(A);
    expect(pieceAt(BASE, BASE)).toBeNull();
  });
});
