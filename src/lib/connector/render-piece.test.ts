import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { renderPiece } from "./tools";

const piece = {
  id: "p1",
  title: "Why Northfield?",
  prompt: "Why us?",
  status: "drafting",
  notes: "",
  limit_kind: "words" as const,
  limit_value: 250,
  doc_state: "",
  updates: [],
  college: null,
  other_pieces: [],
  student: null,
};
const sugg = {
  author: "Claude",
  source: "ai",
  kind: "replace",
  quote: "sat",
  body: "slept",
  note: "Stronger verb.",
  mine: true,
};

describe("read_piece and declined suggestions", () => {
  it("lists the ones declined with a reason, with the reason and what the suggester can do", () => {
    const t = renderPiece(
      {
        ...piece,
        open_suggestions: [],
        declined_suggestions: [
          { ...sugg, id: "s1", decline_reason: "It was awake the whole time." },
        ],
      },
      "The cat sat.",
    );
    expect(t).toContain("## Declined with a reason");
    expect(t).toContain(
      'Yours [suggestion_id: s1]: replace "sat" with "slept". Reason: Stronger verb.',
    );
    expect(t).toContain("Declined, because: It was awake the whole time.");
    expect(t).toContain("put_back_suggestions");
  });

  it("shows both sides on one that was put back", () => {
    const t = renderPiece(
      {
        ...piece,
        open_suggestions: [
          {
            ...sugg,
            id: "s1",
            author: "Mom",
            source: "person",
            mine: false,
            decline_reason: "No.",
            again_note: "Please?",
          },
        ],
      },
      "The cat sat.",
    );
    expect(t).toContain("Mom [suggestion_id: s1]");
    expect(t).toContain("The student declined it before, saying: No.");
    expect(t).toContain("It was put back with: Please?");
    expect(t).not.toContain("## Declined with a reason");
  });
});

describe("read_piece and replies", () => {
  it("shows the replies under each suggestion, saying who wrote them", () => {
    const replies = [
      { author: "Testy", source: "person", body: "Why this word?", student: true },
      { author: "Claude", source: "ai", body: "It's more vivid.", mine: true },
      { author: "Mom", source: "person", body: "I like it." },
    ];
    const t = renderPiece(
      {
        ...piece,
        open_suggestions: [{ ...sugg, id: "s1", replies }],
        declined_suggestions: [{ ...sugg, id: "s2", decline_reason: "No.", replies: [replies[2]] }],
      },
      "The cat sat.",
    );
    expect(t).toContain(
      [
        '[suggestion_id: s1]: replace "sat" with "slept". Reason: Stronger verb.',
        "  Replies:",
        "    - The student: Why this word?",
        "    - You: It's more vivid.",
        "    - Mom: I like it.",
      ].join("\n"),
    );
    expect(t).toContain(["Declined, because: No.", "  Replies:", "    - Mom: I like it."].join("\n"));
  });

  it("shows nothing extra when there are none", () => {
    expect(renderPiece({ ...piece, open_suggestions: [{ ...sugg, id: "s1", replies: [] }] }, "The cat sat.")).not.toContain("Replies:");
  });
});
