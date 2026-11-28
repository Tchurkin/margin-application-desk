import { describe, expect, it } from "vitest";
import { groupReplies, withReply, type Reply } from "./replies";

const r = (id: string, suggestion: string, at: string, body = "Why?"): Reply => ({
  id,
  suggestion_id: suggestion,
  piece_id: "p1",
  author_id: "u1",
  author_name: "Mom Testy",
  source: "person",
  body,
  created_at: at,
});

describe("replies under suggestions", () => {
  it("groups each suggestion's replies, oldest first", () => {
    const g = groupReplies([r("b", "s1", "2026-11-28T10:02:00Z"), r("a", "s1", "2026-11-28T10:01:00Z"), r("c", "s2", "2026-11-28T10:00:00Z")]);
    expect(g.get("s1")?.map((x) => x.id)).toEqual(["a", "b"]);
    expect(g.get("s2")?.map((x) => x.id)).toEqual(["c"]);
    expect(g.get("s3")).toBeUndefined();
  });

  it("takes a reply coming back from the server in place of the copy sent", () => {
    const sent = r("a", "s1", "");
    const back = r("a", "s1", "2026-11-28T10:01:00Z");
    expect(withReply([sent], back)).toEqual([back]);
  });
});
