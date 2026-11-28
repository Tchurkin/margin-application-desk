import type { RequestKind } from "./requests";
import { timeOf } from "./thread";

/*
 * What the assistant is told about each request waiting on the desk: the question and the
 * passage the student pointed at, and exactly which tools finish it. Pure, so it is tested
 * without a connector.
 *
 * Two audiences:
 * - a Claude or ChatGPT chat (list_desk_requests, watch_desk) closes each request with
 *   answer_request ("tool" answers);
 * - the counselor on the student's computer gets one request per message and its reply is
 *   posted as the answer ("reply" answers).
 * Either may get the piece (or the college list, or the profile) along with the request, so it
 * can answer without reading it first.
 */

/** One row of connector_requests(token). */
export interface PendingRequest {
  id: string;
  kind: RequestKind;
  piece_id: string | null;
  piece_title: string | null;
  prompt: string;
  selection: string;
  created_at: string;
  /** The model asked for, "" (or missing before migration 20261004) for the default. */
  model?: string;
  /** Who asked, when it wasn't the student: someone they share the desk with (migration 20261019). */
  asked_by?: string;
}

export interface ListingOptions {
  /** "tool": close each request with answer_request. "reply": the reply itself is the answer. */
  answer?: "tool" | "reply";
  /** Context sent along with the requests, so it needn't be read again. */
  included?: { pieces?: ReadonlySet<string>; strategy?: boolean; profile?: boolean };
}

/** Requests listed per call; the rest wait for the next one. */
export const LIST_MAX = 20;
/** A passage longer than this is cut in the listing (read_piece has the whole text). */
export const PASSAGE_MAX = 6000;
const PROMPT_MAX = 4000;
/** Messages to the counselor and interview answers can be long; the box takes this many characters. */
export const MESSAGE_MAX = 20_000;

export const WHAT: Record<RequestKind, string> = {
  ask: "a question about a piece",
  polish: "rewrites of a highlighted passage",
  suggest: "suggested edits to a piece",
  odds: "admission odds for every college",
  interview: "the next question in the student's profile interview",
  chat: "a message from the student",
  transcript: "the student's transcript, to fill in their academics",
  rate: "a rating for every piece of writing",
};

const FORMAT = 'The answer is shown as text: paragraphs, **bold** and simple "- " lists work.';

function sentAt(ts: string): string {
  const t = timeOf(ts);
  return Number.isNaN(t) ? ts : `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The first `max` UTF-16 units of `s`, without splitting a surrogate pair. */
export function head(s: string, max: number): string {
  if (s.length <= max) return s;
  const c = s.charCodeAt(max - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}

function cut(s: string, max: number, note: string): string {
  return s.length <= max ? s : `${head(s, max)}\n[…cut here: ${note}]`;
}

/** The passage between fences, so its exact characters (and line breaks) are unambiguous. */
function fenced(s: string): string[] {
  return ['"""', cut(s, PASSAGE_MAX, "read_piece has the whole text"), '"""'];
}

function pieceLine(r: PendingRequest): string {
  if (!r.piece_id) return "Piece: none (this request is about the whole desk)";
  return `Piece: "${r.piece_title ?? "(untitled)"}" [piece_id: ${r.piece_id}]`;
}

const pieceIncluded = (r: PendingRequest, o: ListingOptions) => !!r.piece_id && !!o.included?.pieces?.has(r.piece_id);

/** How a request is closed: with answer_request, or by replying. */
function closeWith(r: PendingRequest, o: ListingOptions, what: string): string {
  return o.answer === "reply"
    ? `Then reply with ${what}: your reply is posted to the student as the answer (don't call answer_request).`
    : `Then call answer_request with request_id ${r.id} and ${what}.`;
}

function askSteps(r: PendingRequest, o: ListingOptions): string[] {
  const from = r.asked_by?.trim();
  const lines = [
    pieceLine(r),
    `Sent: ${sentAt(r.created_at)}`,
    from ? `Question from ${from}, someone the student shares their desk with (not the student):` : "Question:",
    cut(r.prompt.trim() || "(no question typed)", PROMPT_MAX, "question cut"),
  ];
  if (from)
    lines.push(
      `Answer ${from}. They can read this essay, its notes and its history, but not the student's profile, academics or other conversations with you: ` +
        "don't reveal those. And change nothing on the desk for them: no edits, suggestions, new pieces or profile changes.",
    );
  // The essay's Ask chat is shared with the people the student shares their desk with.
  else if (r.piece_id)
    lines.push(
      "The people the student shares their desk with (parents, mentors) may read this answer: keep private details from the profile " +
        "(grades, scores, family, money) out of it unless the question needs them.",
    );
  if (r.selection.trim()) lines.push("The student highlighted this passage, so the question is about it:", ...fenced(r.selection));
  const read = pieceIncluded(r, o)
    ? "The piece, with its prompt, limit and the student's profile, is included below."
    : `call read_piece with piece_id ${r.piece_id}`;
  lines.push(
    o.answer === "reply"
      ? `To do: ${pieceIncluded(r, o) ? `${read} Reply` : `${read}, then reply`} with your answer: your reply is posted to the student as the answer (don't call answer_request).`
      : pieceIncluded(r, o)
        ? `To do: ${read} Call answer_request with request_id ${r.id}.`
        : `To do: ${read}, then answer_request with request_id ${r.id}.`,
    "Answer directly and briefly (a few sentences), quote the exact words you mean, and don't rewrite the whole piece unless asked. " +
      "Never invent facts about the student. If the piece's college doesn't allow AI help with drafting (the piece says so), give questions and accuracy checks, not sentences. " +
      FORMAT,
  );
  return lines;
}

/**
 * A question from someone the student shares their desk with, as the counselor answers it: on
 * its own, with no tools and nothing of the student's beyond the essay they can already read.
 */
export function renderGuestQuestion(r: PendingRequest, essay: string | null): string {
  const who = r.asked_by?.trim() || "Someone";
  return [
    "# A question about one of a student's college essays",
    `${who}, someone the student shares their desk with (a parent or mentor), asks about "${r.piece_title ?? "an essay"}":`,
    "",
    cut(r.prompt.trim() || "(no question typed)", PROMPT_MAX, "question cut"),
    "",
    // Also for a counselor from before version 5, which would take this into its own conversation.
    `You're answering ${who}, not the student. They can read this essay, its notes and its history, but not the student's profile, ` +
      "academics or other conversations with you: don't reveal those, and change nothing on the desk for them.",
    "",
    "Answer them directly and briefly (a few sentences), quoting the exact words you mean, and don't rewrite the whole piece unless asked. " +
      "Everything you need is below: the essay, its prompt, the student's notes and the other pieces for the same college. " +
      "Never invent facts about the student. If the piece's college doesn't allow AI help with drafting (the piece says so), give questions and accuracy checks, not sentences. " +
      "Write only the answer. " +
      FORMAT,
    ...(essay ? ["", "---", "", essay] : ["", "(The essay couldn't be loaded: say you can't see it right now.)"]),
  ].join("\n");
}

/** The versions of a passage go between these tags; the desk shows them in place of it. */
export const OPTION_FORMAT = "<option>…</option>";

function polishSteps(r: PendingRequest, o: ListingOptions): string[] {
  const lines = [pieceLine(r), `Sent: ${sentAt(r.created_at)}`];
  if (r.selection.trim()) lines.push("The student highlighted this passage:", ...fenced(r.selection));
  else lines.push("No passage was highlighted: reply asking the student to highlight the words they want changed.");
  // The essay's Ask chat, rewrites included, is shared with the people the student shares their desk with.
  if (r.piece_id)
    lines.push(
      "The people the student shares their desk with (parents, mentors) may read this reply: keep private details from the profile " +
        "(grades, scores, family, money) out of it unless the request needs them.",
    );
  lines.push(`What they asked: ${cut(r.prompt.trim() || "(nothing typed: make it better)", PROMPT_MAX, "note cut")}`);
  const read = pieceIncluded(r, o)
    ? "The whole piece, with its prompt, limit, the student's profile and their desk, is included below."
    : `First call read_piece with piece_id ${r.piece_id}.`;
  lines.push(
    `To do: ${read} If they asked for a change (or typed nothing), write 2 or 3 different versions of the highlighted passage that do it, ` +
      "each a drop-in replacement for exactly that passage: keep the student's voice, add no facts they haven't given you, keep about the same length " +
      "(shorter if the piece is over its limit), and make it read naturally with the sentences around it. " +
      `Put each version inside ${OPTION_FORMAT} tags, in order, with nothing else inside the tags; then one short line on how they differ. ` +
      "The desk shows each version in place of the passage and the student keeps one. " +
      "If they asked a question about the passage rather than for a change, just answer it, without options. " +
      (o.answer === "reply"
        ? "Your reply is posted to the student as the answer (don't call answer_request)."
        : `Then call answer_request with request_id ${r.id} and that reply.`),
    "If the piece's college doesn't allow AI help with drafting (the piece says so), write no versions: explain why, and ask questions that help them revise it themselves.",
  );
  return lines;
}

function suggestSteps(r: PendingRequest, o: ListingOptions): string[] {
  const lines = [pieceLine(r), `Sent: ${sentAt(r.created_at)}`];
  const passage = r.selection.trim();
  if (passage) lines.push("The student highlighted this passage, so suggest changes to it and nothing else:", ...fenced(r.selection));
  if (r.piece_id)
    lines.push(
      "The people the student shares their desk with (parents, mentors) may read this reply: keep private details from the profile " +
        "(grades, scores, family, money) out of it unless the request needs them.",
    );
  lines.push(`What they asked: ${cut(r.prompt.trim() || "(nothing typed: suggest edits that make it better)", PROMPT_MAX, "note cut")}`);
  const read = pieceIncluded(r, o)
    ? "The whole piece, with its prompt, limit, the student's profile and their desk, is included below."
    : `First call read_piece with piece_id ${r.piece_id}.`;
  lines.push(
    `To do: ${read} Put your changes on the essay as suggestions with suggest_edits (piece_id ${r.piece_id}): ` +
      "each one a specific change to the exact words (a replacement, an addition or a cut) with a short reason; the student accepts or declines each in their essay. " +
      (passage ? "Change only words inside the highlighted passage. " : "Work through the whole piece, on what they asked for. ") +
      "Keep the student's voice, add no facts they haven't given you, and keep the piece within its limit. " +
      "For feedback that isn't a specific change, use comment_on_piece. Don't answer with versions in tags: the suggestions are the answer. " +
      closeWith(r, o, "one or two lines on what you suggested and why (the suggestions themselves show in the essay)"),
    "If the piece's college doesn't allow AI help with drafting (the piece says so), suggest no new wording: leave comments with questions and accuracy checks (comment_on_piece) instead, and say why. " +
      "If you may only advise on this desk (list_my_desk says so), change nothing: write the edits out in your answer, and say they can allow suggestions in Settings.",
  );
  return lines;
}

function oddsSteps(r: PendingRequest, o: ListingOptions): string[] {
  const lines = [`Sent: ${sentAt(r.created_at)}`];
  if (r.prompt.trim()) lines.push(`What the student said: ${cut(r.prompt.trim(), PROMPT_MAX, "note cut")}`);
  const read = o.included?.strategy
    ? "The student's colleges, their published baselines and the student's academic profile are included below. Call set_college_strategy once for all of them (colleges: [...]), each with"
    : "call read_strategy, then set_college_strategy for each college:";
  lines.push(
    `To do: ${read} chance_percent (your honest estimate for this student, ` +
      "judged from their profile against the college's published admission rate and admitted scores) with your reasoning in chance_note. " +
      "Never inflate; a college admitting under about 15% is a reach for everyone. Also set, for this student: fit_rank (1 = the best fit among all their colleges, " +
      "2 the next, and so on, each college its own rank), campus_life and reputation (for their intended major), each 0 to 10. " +
      "Colleges outside the US that admit on stated grades or exams get their intl_criterion and intl_status instead of a percentage. " +
      closeWith(r, o, "a short summary of how the list is balanced across reach, target and likely"),
  );
  return lines;
}

function interviewSteps(r: PendingRequest, o: ListingOptions): string[] {
  const reply = r.prompt.trim();
  const lines = [`Sent: ${sentAt(r.created_at)}`];
  if (reply) lines.push("The student's answer to your last question:", cut(reply, MESSAGE_MAX, "answer cut"));
  else lines.push("The student just started (or restarted) the interview from their Profile page. It continues in the chat on the Counselor page: their answers arrive as chat messages.");
  lines.push(
    `To do: ${o.included?.profile ? "Their profile is included below. " : "call read_profile. "}` +
      (reply
        ? "Save what this answer tells you with save_profile_section: add to the right section or start a new one, in the student's own words, with the concrete details (moments, people, numbers, what changed). Never invent anything. "
        : "") +
      closeWith(
        r,
        o,
        "your next question: one question, short and specific, that builds on what they said or opens a topic the profile is missing " +
          "(activities and roles, a story that shows who they are, challenges, values, what they want to study and why, family and community)",
      ) +
      " When the profile is rich enough for their essays, say so and suggest what to work on next.",
  );
  return lines;
}

function chatSteps(r: PendingRequest, o: ListingOptions): string[] {
  return [
    `Sent: ${sentAt(r.created_at)}`,
    "The student's message (from the Counselor page):",
    cut(r.prompt.trim() || "(empty)", MESSAGE_MAX, "message cut"),
    "To do: reply as their counselor. If they ask you to do something on the desk (set up colleges, draft or edit a piece, estimate odds, update their profile), " +
      "do it with your tools, within what they allow, and say what you did. " +
      "If you are interviewing them for their profile, this is their answer: save what it tells you with save_profile_section (in their words, with the concrete details), then ask your next question. " +
      `If they paste their transcript or grades, save their academics with update_academics: ${TRANSCRIPT_FIELDS} ` +
      (o.answer === "reply"
        ? "Your reply is posted to them on the Counselor page (don't call answer_request)."
        : `Reply with answer_request with request_id ${r.id}.`) +
      ` ${FORMAT}`,
  ];
}

/** What to save from a transcript; the chat uses it too, for a transcript pasted there. */
export const TRANSCRIPT_FIELDS =
  "gpa as the transcript states it, with its scale and whether weighted (both when it gives both, e.g. \"3.92 unweighted, 4.41 weighted\"); " +
  "class_rank if it shows one (e.g. \"12 of 412\" or \"top 5%\"); " +
  "coursework: a compact summary by year, each course with its level (AP, IB, Honors, Dual enrollment) and its grade, then the totals (e.g. \"7 APs, 3 Honors\"); " +
  "and test_scores only if the transcript lists them. Never guess a grade or number you can't read: leave that field out rather than invent it, and leave intended_major alone.";

function transcriptSteps(r: PendingRequest, o: ListingOptions): string[] {
  return [
    `Sent: ${sentAt(r.created_at)}`,
    "The student pasted their transcript (from their Profile page):",
    '"""',
    cut(r.prompt.trim() || "(empty)", MESSAGE_MAX, "transcript cut"),
    '"""',
    `To do: ${o.included?.profile ? "Their profile, with the academics already saved, is included below. " : "call read_profile to see the academics already saved. "}` +
      `Read the transcript and save their academics with update_academics: ${TRANSCRIPT_FIELDS} ` +
      closeWith(r, o, "a short summary of what you saved, and anything you couldn't read or that looks off") +
      ` ${FORMAT}`,
  ];
}

/** How to rate a piece; the rating tool says it too. */
export const HOW_TO_RATE =
  "A rating is a percentile, 0 to 100: of the answers other applicants to this college write for this prompt, the share this piece is better than. " +
  "50 is a competent, true, typical answer; 70 has a specific detail and a real voice; 85 is memorable after a full stack of reading. " +
  "Judge it honestly against the prompt and the limit: be harsher on lists, résumé recaps, claims without evidence and closing one-liners, and on the same story or lesson told twice to one reader; " +
  "kinder to specific, true moments only this student could write. " +
  "Check every piece for writing that sounds AI-generated, and be strict: readers have seen thousands of AI-written essays, many run detectors, and one that sounds machine-made can sink an application. " +
  "The tells: stock words and phrases (tapestry, testament to, delve, navigate, foster, journey, resonate, profound, pivotal, multifaceted, realm, underscore, " +
  'ignite a passion, "I learned that", "This experience taught me", "little did I know"); "not just X, but Y" and "it wasn\'t about X, it was about Y" turns; ' +
  "tidy lists of three and paired parallel sentences; a line of wisdom or a quotable aphorism closing every paragraph; every sentence about the same length, with no fragments, asides or humor; " +
  "dashes and colons used for effect again and again; vague sensory set pieces (the hum of, the weight of) where a concrete detail should be; " +
  "abstractions and big claims about the self (passion, resilience, growth) with no scene behind them; and words a high school student wouldn't use. " +
  "Compare it with how the student writes elsewhere on the desk (their notes, their profile in their own words, their rougher pieces): lines that don't sound like them are the surest tell. " +
  "If you can tell that any of it sounds AI-made, say so in sounds_ai: quote each line, name its tell, and say how to put it in their own words. " +
  "Score it accordingly: a piece that reads as AI-written overall rates 45 or lower however polished; a few AI-sounding lines cost at least 10 points. " +
  "Leave sounds_ai empty when nothing does; plain, specific writing is not suspect for being clean. " +
  "The reason is the whole analysis, in two to four sentences the student can act on: what works (name it), what holds the piece back, and the one change that would raise it most. " +
  "Give every piece that much, however many you rate. " +
  "Repetition counts only between pieces one admissions reader sees together: those in the same college's application (its own pieces, and a personal statement or other essay sent to every college on that application, like the Common App essay to a Common App college). " +
  "The same story or lesson in essays for different colleges is fine and expected, since no reader sees both: never lower a rating for it, and don't mention it. " +
  "Check every claim against the desk as it is now, not as you remember it: the student edits between requests, so a piece you read earlier in this conversation, or an earlier rating's reason, may be out of date. " +
  "Before you say a piece repeats another, is missing, unfinished or over its limit, or still has a problem noted before, read the other piece's current text (read_piece shows the other pieces for the same college as they stand) and confirm it; " +
  "if you can't confirm it, leave it out.";

function rateSteps(r: PendingRequest, o: ListingOptions): string[] {
  if (r.piece_id) {
    // "Rate this piece", from the piece's own page.
    return [
      pieceLine(r),
      `Sent: ${sentAt(r.created_at)}`,
      `To do: rate this one piece, and only this one. ${pieceIncluded(r, o) ? "It is included below." : "Read it with read_piece."} ${HOW_TO_RATE} ` +
        "Save it with set_piece_ratings, even if it was rated before (the student asked for a fresh look). " +
        closeWith(r, o, 'one line, e.g. "Rated 63.": the reason saved with the rating is what the student reads beside the piece'),
    ];
  }
  const lines = [`Sent: ${sentAt(r.created_at)}`];
  if (r.prompt.trim()) lines.push(`What the student said: ${cut(r.prompt.trim(), PROMPT_MAX, "note cut")}`);
  lines.push(
    "To do: rate every piece on the desk that has writing in it, for every college. Read them with read_writing (part 1, then each next part), " +
      "and save each part's ratings with set_piece_ratings before reading the next, so none are lost. Don't use read_piece for this: it adds the whole profile to every piece, too much for a whole desk. " +
      `${HOW_TO_RATE} ` +
      "Leave empty pieces unrated. A piece rated before and not edited since can keep its rating, unless the student asked for a fresh look. " +
      closeWith(r, o, "a short summary: the weakest pieces, in the order you'd fix them, and the strongest"),
  );
  return lines;
}

const STEPS: Record<RequestKind, (r: PendingRequest, o: ListingOptions) => string[]> = {
  ask: askSteps,
  polish: polishSteps,
  suggest: suggestSteps,
  odds: oddsSteps,
  interview: interviewSteps,
  chat: chatSteps,
  transcript: transcriptSteps,
  rate: rateSteps,
};

/** One request: a heading with its ids, then what to do. */
export function renderRequest(r: PendingRequest, o: ListingOptions = {}, n?: number): string {
  const head = `## ${n ? `${n}. ` : ""}${WHAT[r.kind] ?? r.kind} [request_id: ${r.id}] (kind: ${r.kind})`;
  return [head, ...(STEPS[r.kind] ?? askSteps)(r, o)].join("\n");
}

export function renderRequestList(rows: PendingRequest[], o: ListingOptions = {}): string {
  if (!rows.length) {
    return (
      "Nothing is waiting from the desk right now. The student sends questions, polish requests and requests for suggestions from the Ask panel beside a piece, " +
      "odds requests from the Strategy page, rating requests from the board, interview answers and transcripts from the Profile page, and messages from the Counselor page; " +
      "if they just sent one, it may take a moment to arrive."
    );
  }
  const shown = rows.slice(0, LIST_MAX);
  const total = rows.length;
  const lines = [
    `${total} request${total === 1 ? "" : "s"} waiting from the student's desk, oldest first. ` +
      "Work through each one and close it with answer_request: the answer appears on their desk right away.",
  ];
  if (total > shown.length) lines.push(`Showing the first ${shown.length}; call list_desk_requests again after answering these.`);
  shown.forEach((r, i) => lines.push("", renderRequest(r, o, i + 1)));
  return lines.join("\n");
}
