import { describe, expect, it } from "vitest";
import { isNewRating, parseRatingSeen, withRatingSeen } from "./rating-seen";

const since = Date.parse("2026-11-26T10:00:00Z");
const store = { since, seen: {} };

describe("rating seen", () => {
  it("counts a rating after the browser started keeping track as new", () => {
    expect(isNewRating(store, "p", 72, "2026-11-26T11:00:00+00:00")).toBe(true);
    expect(isNewRating(store, "p", 72, "2026-11-26T09:00:00+00:00")).toBe(false);
  });

  it("isn't new once seen, and is again when the piece is rated again", () => {
    const seen = withRatingSeen(store, "p", "2026-11-26T11:00:00+00:00");
    expect(isNewRating(seen, "p", 72, "2026-11-26T11:00:00.000+00:00")).toBe(false);
    expect(isNewRating(seen, "p", 80, "2026-11-26T12:00:00+00:00")).toBe(true);
    expect(withRatingSeen(seen, "p", "2026-11-26T11:00:00+00:00")).toBe(seen);
  });

  it("never flags a piece with no rating, or before tracking starts", () => {
    expect(isNewRating(store, "p", null, "2026-11-26T11:00:00+00:00")).toBe(false);
    expect(isNewRating(null, "p", 72, "2026-11-26T11:00:00+00:00")).toBe(false);
  });

  it("reads back what it wrote, and ignores junk", () => {
    const s = withRatingSeen(store, "p", "2026-11-26T11:00:00+00:00");
    expect(parseRatingSeen(JSON.stringify(s))).toEqual(s);
    expect(parseRatingSeen("nope")).toBeNull();
    expect(parseRatingSeen(null)).toBeNull();
  });
});
