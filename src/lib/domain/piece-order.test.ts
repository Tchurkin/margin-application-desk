import { describe, expect, it } from "vitest";
import { orderPieces, pieceNumber, type OrderablePiece } from "./piece-order";

const p = (id: string, title: string, extra: Partial<OrderablePiece> = {}): OrderablePiece => ({
  id,
  college_id: "c1",
  title,
  created_at: "2026-11-01T10:00:00+00:00",
  ...extra,
});
const ids = (list: OrderablePiece[]) => list.map((x) => x.id);

describe("pieceNumber", () => {
  it("reads leading, labeled and # numbers", () => {
    expect(pieceNumber("1 · Why us")).toBe(1);
    expect(pieceNumber("2. Community")).toBe(2);
    expect(pieceNumber("3) Activity")).toBe(3);
    expect(pieceNumber("Short answer 4")).toBe(4);
    expect(pieceNumber("Essay #5: A quote")).toBe(5);
    expect(pieceNumber("Prompt 12 – Intellectual curiosity")).toBe(12);
    expect(pieceNumber("Why us #2")).toBe(2);
  });

  it("reads letters as A = 1, B = 2", () => {
    expect(pieceNumber("PIQ A")).toBe(1);
    expect(pieceNumber("PIQ B: Creativity")).toBe(2);
    expect(pieceNumber("Part C (Community)")).toBe(3);
    expect(pieceNumber("D. Talent")).toBe(4);
    expect(pieceNumber("PIQ 4")).toBe(4);
  });

  it("doesn't take a word for a letter", () => {
    expect(pieceNumber("Essay I wrote last summer")).toBeNull();
    expect(pieceNumber("A day in my life")).toBeNull();
    expect(pieceNumber("PARTS OF ME")).toBeNull();
    expect(pieceNumber("Essays About Me")).toBeNull();
    expect(pieceNumber("Short answer a")).toBeNull();
  });

  it("leaves unnumbered titles alone", () => {
    expect(pieceNumber("Why us?")).toBeNull();
    expect(pieceNumber("Essay about 2020")).toBeNull();
    expect(pieceNumber("3 books you love")).toBeNull();
    expect(pieceNumber("Why us? (version 2)")).toBeNull();
  });
});

describe("orderPieces", () => {
  it("breaks ties in made-at on id, so the order never changes between loads", () => {
    const a = p("a", "Why us?");
    const b = p("b", "Community");
    const c = p("c", "Activity");
    expect(ids(orderPieces([c, a, b]))).toEqual(["a", "b", "c"]);
    expect(ids(orderPieces([b, c, a]))).toEqual(["a", "b", "c"]);
  });

  it("keeps added order: sort first, then when made", () => {
    const first = p("z", "Why us?", { created_at: "2026-11-01T09:00:00+00:00" });
    const later = p("a", "Community", { created_at: "2026-11-02T09:00:00+00:00" });
    const pinned = p("m", "Activity", { sort: -1, created_at: "2026-11-03T09:00:00+00:00" });
    expect(ids(orderPieces([later, first, pinned]))).toEqual(["m", "z", "a"]);
  });

  it("puts numbered pieces in number order in the places they hold; the rest stay put", () => {
    const at = (s: number) => `2026-11-01T10:00:0${s}+00:00`;
    const list = [
      p("q3", "Short answer 3", { created_at: at(1) }),
      p("why", "Why us?", { created_at: at(2) }),
      p("q1", "Short answer 1", { created_at: at(3) }),
      p("q2", "Short answer 2", { created_at: at(4) }),
    ];
    expect(ids(orderPieces(list))).toEqual(["q1", "why", "q2", "q3"]);
  });

  it("puts lettered pieces in letter order", () => {
    const at = (s: number) => `2026-11-01T10:00:0${s}+00:00`;
    const list = [
      p("c", "PIQ C", { created_at: at(1) }),
      p("a", "PIQ A", { created_at: at(2) }),
      p("d", "PIQ D", { created_at: at(3) }),
      p("b", "PIQ B", { created_at: at(4) }),
    ];
    expect(ids(orderPieces(list))).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps an order set on purpose, and puts pieces added since after it", () => {
    const list = [
      p("a", "PIQ A", { sort: -3 }),
      p("c", "PIQ C", { sort: -2 }),
      p("b", "PIQ B", { sort: -1 }),
      p("new", "Why us?", { sort: 0 }),
    ];
    expect(ids(orderPieces(list))).toEqual(["a", "c", "b", "new"]);
  });

  it("numbers each college on its own", () => {
    const list = [
      p("a2", "2. Community", { college_id: "a", created_at: "2026-11-01T10:00:01+00:00" }),
      p("b1", "1. Why us", { college_id: "b", created_at: "2026-11-01T10:00:02+00:00" }),
      p("a1", "1. Why us", { college_id: "a", created_at: "2026-11-01T10:00:03+00:00" }),
      p("i2", "Essay 2", { college_id: null, created_at: "2026-11-01T10:00:04+00:00" }),
      p("i1", "Essay 1", { college_id: null, created_at: "2026-11-01T10:00:05+00:00" }),
    ];
    expect(ids(orderPieces(list))).toEqual(["a1", "b1", "a2", "i1", "i2"]);
  });

  it("doesn't number a version: it follows the piece it is a version of", () => {
    const list = [
      p("q2", "Short answer 2", { created_at: "2026-11-01T10:00:01+00:00" }),
      p("q1", "Short answer 1", { created_at: "2026-11-01T10:00:02+00:00" }),
      p("v", "Short answer 1 (version 2)", { variant_of: "q1", created_at: "2026-11-01T10:00:03+00:00" }),
    ];
    expect(ids(orderPieces(list))).toEqual(["q1", "q2", "v"]);
  });
});
