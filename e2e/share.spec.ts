import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { addCollege, addPiece, apiClient, essay, expectEssay, expectEssayContains, signUp, suggestLog, waitSaved } from "./helpers";

/** A desk name no other test has. */
const deskName = (tag: string) => `testy-${tag}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** The student turns on sharing by desk name and password in Settings. */
async function shareByName(page: Page, opts: { name: string; password: string; role?: "suggest" | "view" | "edit" }) {
  await page.goto("/desk/settings/sharing");
  // By id: "Desk name" also matches the section headed "Desk name and password".
  await page.locator("#share-name").fill(opts.name);
  // Labelled "New password" once sharing is on; blank keeps the password.
  if (opts.password) await page.locator("#share-password").fill(opts.password);
  if (opts.role) await page.getByLabel("People with the password can").selectOption(opts.role);
  await page.getByRole("button", { name: /Turn on sharing|Save/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
}

/** The student makes a share link in Settings and returns its URL. */
async function makeLink(page: Page, opts: { role: "suggest" | "view" | "edit"; label?: string; password?: string }) {
  const back = page.url();
  // The desk's password covers its links too.
  if (opts.password) await shareByName(page, { name: deskName("link"), password: opts.password });
  await page.goto("/desk/settings/sharing");
  const fold = page.getByTestId("share-links-fold");
  if ((await fold.getAttribute("open")) === null) await fold.locator("summary").click();
  if (opts.label) await page.getByLabel("Who is it for?").fill(opts.label);
  await page.getByLabel("They can").selectOption(opts.role);
  await page.getByRole("button", { name: "Make a share link" }).click();
  const url = await page.getByRole("textbox", { name: "Share link" }).inputValue();
  await page.goto(back);
  return url;
}

/** A parent, in their own browser, opens the link and types their name. */
async function join(browser: Browser, url: string, name: string, password?: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(url);
  await page.getByLabel("Your name").fill(name);
  if (password) await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Open the desk" }).click();
  await expect(page).toHaveURL(/\/shared\//);
  return page;
}

async function openShared(parent: Page, title: string) {
  await parent.getByRole("link", { name: new RegExp(title) }).first().click();
  await expect(essay(parent)).toBeVisible();
}

/** A student with one piece containing `text`. */
async function studentWith(page: Page, tag: string, text: string) {
  await signUp(page, tag);
  await addCollege(page, "Share College");
  await addPiece(page, "Shared essay");
  if (text) {
    await essay(page).click();
    await page.keyboard.insertText(text);
    await waitSaved(page);
  }
}

const suggestions = (p: Page) => p.getByTestId("suggestion");

/**
 * Highlight `words` in someone's essay, exactly: the browser's selection, checked before going on.
 * (Shift+arrows can lose a step to a sync update arriving as the essay opens.)
 */
async function selectWords(p: Page, words: string) {
  await essay(p).click();
  await essay(p).evaluate((el, w) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n.textContent ?? "").indexOf(w);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + w.length);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
    throw new Error(`No "${w}" in the essay`);
  }, words);
  await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe(words);
}


test("a parent suggests, the student sees it live and accepts it", async ({ page, browser }) => {
  await studentWith(page, "sugg", "The cat sat.");
  const url = await makeLink(page, { role: "suggest", label: "Mom" });
  const mom = await join(browser, url, "Mom");
  await openShared(mom, "Shared essay");
  await expectEssay(mom, "The cat sat.");

  await essay(mom).click();
  await mom.keyboard.press("Control+End");
  await mom.keyboard.type(" Quietly.");
  // Her text is a suggestion, not an edit.
  await expect(mom.locator(".sugg-ins"), await suggestLog(mom)).toHaveText(" Quietly.");

  // The student sees it without reloading, and accepts it.
  await expect(suggestions(page)).toHaveCount(1);
  await expect(suggestions(page)).toContainText("Mom");
  await expect(page.locator(".sugg-ins")).toHaveText(" Quietly.");
  await suggestions(page).getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "The cat sat. Quietly.");
  await waitSaved(page);
  await expectEssay(mom, "The cat sat. Quietly.");
  await expect(mom.locator(".sugg-ins")).toHaveCount(0);
});

test("replace, delete and decline; the student's text only changes on accept", async ({ page, browser }) => {
  await studentWith(page, "replace", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Dad");
  await openShared(mom, "Shared essay");

  // Select "cat" and type "dog".
  await selectWords(mom, "cat");
  await mom.keyboard.type("dog");
  // Backspace "sat" at the end (three presses make one suggestion).
  await mom.keyboard.press("Control+End");
  await mom.keyboard.press("ArrowLeft");
  for (let i = 0; i < 3; i++) await mom.keyboard.press("Backspace");

  await expect(suggestions(page)).toHaveCount(2);
  await expect(suggestions(page).nth(0)).toContainText("Replace “cat” with “dog”");
  await expect(suggestions(page).nth(1), await suggestLog(mom)).toContainText("Delete “sat”");
  await expectEssay(page, "The cat sat.");

  await suggestions(page).nth(0).getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "The dog sat.");
  // Decline asks why (it's optional): with nothing written, it just goes.
  await suggestions(page).nth(0).getByRole("button", { name: "Decline" }).click();
  await suggestions(page).nth(0).getByRole("button", { name: "Decline" }).click();
  await expect(suggestions(page)).toHaveCount(0);
  await expect(page.getByTestId("declined")).toHaveCount(0);
  await expectEssay(page, "The dog sat.");
  // Undo the decline: it comes back.
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await expect(suggestions(page)).toHaveCount(1);
});

test("a suggester says why they suggest a change, and changes it; the student sees it live, and it stays through a reload", async ({ page, browser }) => {
  await studentWith(page, "why", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await selectWords(mom, "cat");
  await mom.keyboard.type("dog");
  await expect(suggestions(mom)).toHaveCount(1);

  await suggestions(mom).getByRole("button", { name: "Say why" }).click();
  await mom.getByLabel(/Why you suggest it/).fill("A dog fits the story.");
  await suggestions(mom).getByRole("button", { name: "Add", exact: true }).click();
  await expect(suggestions(mom)).toContainText("Why: A dog fits the story.");
  await expect(suggestions(page)).toContainText("Why: A dog fits the story.");

  // Changed: what was there is ready to edit.
  await suggestions(mom).getByRole("button", { name: "Edit why" }).click();
  await expect(mom.getByLabel(/Why you suggest it/)).toHaveValue("A dog fits the story.");
  await mom.getByLabel(/Why you suggest it/).fill("Dogs are louder.");
  await suggestions(mom).getByRole("button", { name: "Save", exact: true }).click();
  await expect(suggestions(page)).toContainText("Why: Dogs are louder.");
  // The student has no Say why on someone else's suggestion.
  await expect(suggestions(page).getByRole("button", { name: "Say why" })).toHaveCount(0);
  await page.reload();
  await expect(suggestions(page)).toContainText("Why: Dogs are louder.");
});

test("Copy all puts every prompt and answer of a college on the clipboard, from the board and the college page", async ({ page, browser, context }) => {
  await signUp(page, "copyall");
  const college = await addCollege(page, "Share College");
  await page.getByLabel("New piece").fill("Why us");
  await page.locator("form", { hasText: "New piece" }).getByLabel("Limit", { exact: true }).fill("250");
  await page.getByLabel("Prompt").fill("Why this college?");
  await page.getByRole("button", { name: "Add piece" }).click();
  await expect(essay(page)).toBeVisible();
  await essay(page).click();
  await page.keyboard.insertText("The cat sat.");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("It purred.");
  await waitSaved(page);
  await page.goto(`/desk/college/${college}`);
  await addPiece(page, "Short answer");

  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await mom.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  // Her suggestion isn't in what's copied.
  await openShared(mom, "Why us");
  await selectWords(mom, "cat");
  await mom.keyboard.type("dog");
  await expect(suggestions(mom)).toHaveCount(1);
  await mom.goto(mom.url().replace(/\/piece\/.*/, ""));
  await mom.getByRole("button", { name: "Copy all of Share College's prompts and answers" }).click();
  await expect(mom.getByTestId("copy-school")).toHaveText("Copied");
  const copied = await mom.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(
    ["Share College", "", "---", "", "Why us", "Prompt: Why this college?", "Limit: 250 words", "", "The cat sat.", "It purred."].join("\n"),
  );
  expect(copied).toContain(["---", "", "Short answer", "", "(Not written yet)"].join("\n"));
  expect(copied).not.toContain("dog");

  // The student has it on the college's page too.
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/desk/college/${college}`);
  await page.getByRole("button", { name: /^Copy all/ }).click();
  await expect(page.getByTestId("copy-school")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(["Why us", "Prompt: Why this college?"].join("\n"));
});

test("someone the desk is shared with copies the whole essay with one button, without pending suggestions", async ({ page, browser }) => {
  await studentWith(page, "copy", "The cat sat.");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("It purred.");
  await waitSaved(page);
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await mom.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openShared(mom, "Shared essay");
  await selectWords(mom, "cat");
  await mom.keyboard.type("dog");
  await expect(suggestions(page)).toHaveCount(1);

  await mom.getByRole("button", { name: "Copy essay" }).click();
  await expect(mom.getByTestId("copy-essay")).toHaveText("Copied");
  await expect(mom.getByRole("status").filter({ hasText: "The essay is copied." })).toBeAttached();
  expect(await mom.evaluate(() => navigator.clipboard.readText())).toBe("The cat sat.\nIt purred.");
});

test("anyone can reply under a suggestion without deciding on it, and the suggester hears about it", async ({ page, browser }) => {
  await studentWith(page, "replies", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await selectWords(mom, "cat");
  await mom.keyboard.type("dog");
  await expect(suggestions(page)).toHaveCount(1);
  // Mom goes back to the Board, where she'll hear about it.
  const piece = mom.url();
  await mom.goto(piece.replace(/\/piece\/.*$/, ""));
  const note = mom.getByTestId("suggester-notice");
  await expect(note).toHaveAttribute("data-ready", "true");

  // The student asks about it, without accepting or declining.
  await suggestions(page).getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByLabel(/^Reply/).fill("Why a dog?");
  await suggestions(page).getByRole("button", { name: "Reply", exact: true }).click();
  await expect(suggestions(page).getByTestId("reply")).toContainText("You: Why a dog?");
  await expect(suggestions(page).getByRole("button", { name: "Accept" })).toBeVisible();

  // Mom hears about it on the Board, and answers in the margin.
  await expect(note).toContainText("The writer replied to your suggestion on “Shared essay”.", { timeout: 30_000 });
  await note.getByRole("link", { name: "Open" }).click();
  await expect(mom).toHaveURL(piece);
  const card = suggestions(mom);
  await expect(card.getByTestId("reply")).toContainText("Why a dog?");
  await expect(note).toBeEmpty();
  await card.getByRole("button", { name: "Reply", exact: true }).click();
  await mom.getByLabel(/^Reply/).fill("Grandma's dog!");
  await card.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(card.getByTestId("reply")).toHaveCount(2);
  // Live for the student, under the same suggestion.
  await expect(suggestions(page).getByTestId("reply").nth(1)).toContainText("Mom: Grandma's dog!");

  // Mom deletes hers; it goes for both. The student's stays after a reload.
  await card.getByRole("button", { name: "Delete your reply" }).click();
  await expect(card.getByTestId("reply")).toHaveCount(1);
  await expect(suggestions(page).getByTestId("reply")).toHaveCount(1);
  await page.reload();
  await expect(suggestions(page).getByTestId("reply")).toContainText("You: Why a dog?");
});

test("declined with a reason, it waits in the margin; the suggester puts it back with a note, or withdraws it", async ({ page, browser }) => {
  await studentWith(page, "declinewhy", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await selectWords(mom, "cat");
  await mom.keyboard.type("dog");
  await expect(suggestions(page)).toHaveCount(1);
  // Mom goes back to the Board, where she'll hear about it.
  const piece = mom.url();
  await mom.goto(piece.replace(/\/piece\/.*$/, ""));
  const note = mom.getByTestId("suggester-notice");
  await expect(note).toHaveAttribute("data-ready", "true");

  // The student says why.
  await suggestions(page).getByRole("button", { name: "Decline" }).click();
  await page.getByLabel(/Why\? \(optional/).fill("It was a cat, really.");
  await suggestions(page).getByRole("button", { name: "Decline" }).click();
  await expect(suggestions(page)).toHaveCount(0);
  await expectEssay(page, "The cat sat.");
  await expect(page.locator(".sugg-ins")).toHaveCount(0);
  await expect(page.getByTestId("declined")).toContainText("You declined it: It was a cat, really.");

  // A note on the Board tells Mom, and takes her to the piece; it's gone once she's there.
  await expect(note).toContainText("The writer declined your suggestion on “Shared essay” and said why.", { timeout: 30_000 });
  await note.getByRole("link", { name: "Open" }).click();
  await expect(mom).toHaveURL(piece);
  await expect(essay(mom)).toBeVisible();
  await expect(note).toBeEmpty();
  await mom.goBack();
  await expect(mom.getByRole("heading", { name: "Board" })).toBeVisible();
  await expect(note).toBeEmpty();
  await mom.goForward();

  // Mom sees why, out of the text, and puts it back with a note.
  const waiting = mom.getByTestId("declined");
  await expect(waiting).toContainText("The writer declined it: It was a cat, really.");
  await expect(mom.locator(".sugg-ins")).toHaveCount(0);
  await waiting.getByRole("button", { name: "Put back" }).click();
  await mom.getByLabel(/Why it should go in/).fill("Your grandma's dog, though!");
  await waiting.getByRole("button", { name: "Put back" }).click();
  await expect(mom.getByTestId("declined")).toHaveCount(0);

  // Back in the student's essay, with both sides beside it.
  await expect(suggestions(page)).toHaveCount(1);
  await expect(page.getByTestId("declined")).toHaveCount(0);
  await expect(suggestions(page).getByTestId("suggestion-talk")).toContainText("You declined it: It was a cat, really.");
  await expect(suggestions(page).getByTestId("suggestion-talk")).toContainText("Mom put it back: Your grandma's dog, though!");

  // Declined again; this time Mom withdraws it, and it's gone for both.
  await suggestions(page).getByRole("button", { name: "Decline" }).click();
  await page.getByLabel(/Why\? \(optional/).fill("Still a cat.");
  await suggestions(page).getByRole("button", { name: "Decline" }).click();
  await expect(mom.getByTestId("declined")).toContainText("Still a cat.");
  await mom.getByTestId("declined").getByRole("button", { name: "Withdraw" }).click();
  await expect(mom.getByTestId("declined")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("declined")).toHaveCount(0);
  await expect(suggestions(page)).toHaveCount(0);
  await expectEssay(page, "The cat sat.");
});

test("suggesting into an empty piece, then accepting it", async ({ page, browser }) => {
  await studentWith(page, "emptysugg", "");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await essay(mom).click();
  await mom.keyboard.type("Start here");
  await expect(mom.locator(".sugg-ins")).toHaveText("Start here");
  await expect(suggestions(page)).toHaveCount(1);
  await expect(page.locator(".sugg-ins")).toHaveText("Start here");
  await suggestions(page).getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "Start here");
  await waitSaved(page);
  await page.reload();
  await expectEssay(page, "Start here");
});

test("suggesting while the student types elsewhere: the suggestion stays whole", async ({ page, browser }) => {
  await studentWith(page, "busy", "One. Two.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await essay(mom).click();
  await mom.keyboard.press("Control+Home");
  for (let i = 0; i < 4; i++) await mom.keyboard.press("ArrowRight"); // after "One."

  await essay(page).click();
  await page.keyboard.press("Control+End");
  const typing = (async () => {
    for (const ch of " Three. Four. Five.") {
      await page.keyboard.type(ch);
      await page.waitForTimeout(40);
    }
  })();
  for (const ch of " Really.") {
    await mom.keyboard.type(ch);
    await mom.waitForTimeout(55);
  }
  await typing;
  await waitSaved(page);
  await expect(mom.locator(".sugg-ins")).toHaveText(" Really.");
  await expectEssayContains(page, "One. Two. Three. Four. Five.");
  await expectEssayContains(mom, "Three. Four. Five.");
  await expect(suggestions(page)).toHaveCount(1);
  await suggestions(page).getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "One. Really. Two. Three. Four. Five.");
});

test("a suggestion made just before leaving or reloading is kept, and Ctrl+Z undoes a burst", async ({ page, browser }) => {
  await studentWith(page, "sugreload", "Hello.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await essay(mom).click();
  await mom.keyboard.press("Control+End");
  await mom.keyboard.type(" World");
  await mom.reload(); // no waiting
  await expect(essay(mom)).toBeVisible();
  await expect(mom.locator(".sugg-ins")).toHaveText(" World");
  await expect(suggestions(page)).toHaveCount(1);

  await essay(mom).click();
  await mom.keyboard.press("Control+End");
  await mom.waitForTimeout(1200);
  await mom.keyboard.type(" again");
  await expect(mom.locator(".sugg-ins")).toHaveText(" World again");
  await mom.keyboard.press("Control+z");
  await expect(mom.locator(".sugg-ins")).toHaveText(" World");
  await expect(page.locator(".sugg-ins")).toHaveText(" World");
});

test("people it's shared with have the Board, Write and Strategy, and nothing of the student's own", async ({ page, browser }) => {
  await studentWith(page, "pages", "Hello from Testy.");
  const guest = await join(browser, await makeLink(page, { role: "view" }), "Dad");
  const nav = guest.getByRole("navigation", { name: "Desk" });
  for (const name of ["Board", "Write", "Strategy"]) await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  for (const name of ["Profile", "Counselor", "Settings"]) await expect(nav.getByRole("link", { name, exact: true })).toHaveCount(0);

  // Write opens the piece to work on, in the workspace: the rail, the history, and the essay's Ask chat.
  await nav.getByRole("link", { name: "Write", exact: true }).click();
  await expect(guest).toHaveURL(/\/shared\/[^/]+\/piece\//);
  await expectEssay(guest, "Hello from Testy.");
  const tools = guest.getByRole("toolbar", { name: "Tools" });
  await expect(tools.getByRole("button", { name: "Files" })).toBeVisible();
  await expect(tools.getByRole("button", { name: "History" })).toBeVisible();
  await expect(tools.getByRole("button", { name: "Ask" })).toBeVisible();
  await expect(guest.getByRole("button", { name: /Delete “/ })).toHaveCount(0);
  await expect(guest.getByRole("button", { name: /Add a piece/ })).toHaveCount(0);
  // The Files panel starts open: the rail, and tabs that stay on the shared desk.
  await expect(guest.getByRole("tree", { name: "Colleges and pieces" }).getByRole("treeitem", { name: /Shared essay/ })).toBeVisible();
  await expect(guest.getByRole("tab", { name: /Shared essay/ })).toHaveAttribute("href", /\/shared\/[^/]+\/piece\//);

  // Strategy, to read: the colleges in bands, without the student's academics or their requests.
  await nav.getByRole("link", { name: "Strategy", exact: true }).click();
  await expect(guest.getByRole("heading", { name: "Strategy", level: 1 })).toBeVisible();
  await expect(guest.getByRole("cell", { name: "Share College" })).toBeVisible();
  await expect(guest.getByRole("link", { name: "Share College" })).toHaveCount(0);
  await expect(guest.getByRole("button", { name: /^Edit/ })).toHaveCount(0);
  await expect(guest.getByText("Academic profile")).toHaveCount(0);
  await expect(guest.getByText("Estimate your odds")).toHaveCount(0);

  await nav.getByRole("link", { name: "Board", exact: true }).click();
  await expect(guest.getByRole("heading", { name: "Board", level: 1 })).toBeVisible();
});

test("the Files panel shows where everyone on the desk is", async ({ page, browser }) => {
  await studentWith(page, "presence", "Where is everyone?");
  await page.goto((await page.getByRole("link", { name: "Share College", exact: true }).first().getAttribute("href"))!);
  await addPiece(page, "Second essay");
  const mom = await join(browser, await makeLink(page, { role: "suggest", label: "Mom" }), "Mom Testy");
  await openShared(mom, "Shared essay");

  // The student is on "Second essay"; Mom has "Shared essay" open.
  const rail = page.getByRole("tree", { name: "Colleges and pieces" });
  await expect(rail.getByRole("treeitem", { name: /^Shared essay,.*Mom Testy is here/ })).toBeVisible({ timeout: 15_000 });
  await expect(rail.getByRole("treeitem", { name: /^Second essay,/ })).not.toHaveAccessibleName(/is here/);

  // She moves to the student's piece, and the faces follow her.
  const sharedDesk = new URL(mom.url()).pathname.split("/piece/")[0];
  await mom.goto(`${sharedDesk}/piece/${page.url().split("/piece/")[1]}`);
  await expect(rail.getByRole("treeitem", { name: /^Second essay,.*Mom Testy is here/ })).toBeVisible({ timeout: 15_000 });
  await expect(rail.getByRole("treeitem", { name: /^Shared essay,/ })).not.toHaveAccessibleName(/is here/);

  // And she's gone when she closes the desk.
  await mom.close();
  await expect(rail.getByRole("treeitem", { name: /^Second essay,/ })).not.toHaveAccessibleName(/is here/, { timeout: 20_000 });
});

test("people the desk is shared with see the essay's Ask chat, and ask in it while the counselor is on", async ({ page, browser, request }) => {
  await studentWith(page, "askshare", "My essay about robots.");
  const pieceUrl = page.url();
  // The student's counselor: a connector link that checks in the way the counselor on their computer does.
  await page.goto("/desk/settings/connectors");
  await page.getByLabel("Assistant").selectOption("Claude");
  await page.getByRole("button", { name: "Make a connector link" }).click();
  const link = await page.getByRole("textbox", { name: "Connector link" }).inputValue();
  const token = link.split("/api/mcp/")[1];
  const api = apiClient();
  // Something only the student's profile holds, which a guest's question must never carry.
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(link)));
  const saved = (await client.callTool({ name: "update_my_profile", arguments: { about: "Testy's private note: SECRET-ABOUT-TESTY" } })) as { isError?: boolean };
  expect(saved.isError).toBeFalsy();
  await client.close();
  const checkIn = async () => {
    const { data, error } = await api.rpc("connector_counselor_poll", { token, version: "5", computer: "TESTY-PC", machine: "e2e-askshare" });
    if (error) throw new Error(error.message);
    return data as { fresh: number };
  };

  const mom = await join(browser, await makeLink(page, { role: "suggest", label: "Mom" }), "Mom Testy");
  await openShared(mom, "Shared essay");
  const tools = mom.getByRole("toolbar", { name: "Tools" });
  await tools.getByRole("button", { name: "Ask" }).click();
  const panel = mom.getByTestId("shared-ask-panel");
  // Off: she can read, not ask.
  await expect(panel.getByTestId("counselor-on")).toHaveText("The student's counselor is off right now.");
  await expect(panel.getByRole("button", { name: "Send" })).toBeDisabled();

  // On (the panel looks again every 15 seconds): she asks, as herself.
  await checkIn();
  await expect(panel.getByTestId("counselor-on")).toHaveText("The student's counselor is on.", { timeout: 25_000 });
  await panel.getByLabel("Ask about this piece").fill("Is the ending too abrupt?");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(panel.getByTestId("request")).toHaveCount(1);
  await expect(panel.getByTestId("asked-by")).toContainText("Mom Testy");

  // The counselor takes it, is told who asked, and answers it on its own from just the essay; both of them see it.
  await expect.poll(async () => (await checkIn()).fresh).toBe(1);
  const work = (await (await request.get(`/api/counselor/${token}`)).json()) as { requests: { id: string; text: string; guest?: boolean }[] };
  expect(work.requests[0].guest).toBe(true);
  expect(work.requests[0].text).toContain("Mom Testy, someone the student shares their desk with");
  expect(work.requests[0].text).toContain("My essay about robots.");
  expect(work.requests[0].text).not.toContain("SECRET-ABOUT-TESTY");
  expect((await api.rpc("connector_finish_request", { token, request: work.requests[0].id, answer_text: "It lands, but add one more beat." })).data).toBe(true);
  await expect(panel).toContainText("It lands, but add one more beat.");
  await page.goto(pieceUrl);
  await page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: "Ask" }).click();
  const mine = page.getByTestId("ask-panel");
  await expect(mine.getByTestId("asked-by")).toContainText("Mom Testy");
  await expect(mine).toContainText("It lands, but add one more beat.");

  // Someone who can only read follows along.
  const grandpa = await join(browser, await makeLink(page, { role: "view", label: "Grandpa" }), "Grandpa");
  await openShared(grandpa, "Shared essay");
  await grandpa.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: "Ask" }).click();
  await expect(grandpa.getByTestId("shared-ask-panel")).toContainText("It lands, but add one more beat.");
  await expect(grandpa.getByTestId("shared-ask-panel")).toContainText("You can read along here.");
});

test("the margin lists suggestions in the order they come in the essay, not the order they were made", async ({ page, browser }) => {
  await studentWith(page, "order", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await essay(mom).click();
  // First at the end, then at the start, then in the middle.
  await mom.keyboard.press("Control+End");
  await mom.keyboard.type(" Quietly.");
  await expect(suggestions(page)).toHaveCount(1);
  await mom.keyboard.press("Control+Home");
  await mom.keyboard.type("Once, ");
  await expect(suggestions(page)).toHaveCount(2);
  await mom.keyboard.press("Control+Home");
  for (let i = 0; i < 4; i++) await mom.keyboard.press("ArrowRight");
  for (let i = 0; i < 3; i++) await mom.keyboard.press("Shift+ArrowRight");
  await mom.keyboard.type("dog");
  for (const p of [page, mom]) {
    await expect(suggestions(p)).toHaveCount(3);
    await expect(suggestions(p).nth(0)).toContainText("Add “Once, ”");
    await expect(suggestions(p).nth(1)).toContainText("Replace “cat” with “dog”");
    await expect(suggestions(p).nth(2)).toContainText("Add “ Quietly.”");
  }
});

test("each suggestion sits beside the words it is about, and the margin's heading follows the essay down", async ({ page }) => {
  await studentWith(page, "beside", "");
  await essay(page).click();
  await page.keyboard.insertText(Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1} of a long essay.`).join("\n"));
  await waitSaved(page);
  // One suggestion at the very start, one at the very end.
  await page.getByRole("radio", { name: "Suggesting" }).click();
  await essay(page).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Start. ");
  await expect(suggestions(page)).toHaveCount(1);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" The end.");
  await expect(suggestions(page)).toHaveCount(2);

  // Each card is level with its words (same scroll position for both measurements).
  const top = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!.y;
  for (const [card, mark] of [
    [suggestions(page).nth(0), essay(page).locator(".sugg-ins").first()],
    [suggestions(page).nth(1), essay(page).locator(".sugg-ins").last()],
  ] as const) {
    await expect.poll(async () => Math.abs((await top(card)) - (await top(mark)))).toBeLessThan(40);
  }
  expect((await top(suggestions(page).nth(1))) - (await top(suggestions(page).nth(0)))).toBeGreaterThan(1000);

  // Scrolled to the end: the heading and the caret are still in view, the first card is not.
  await suggestions(page).nth(1).scrollIntoViewIfNeeded();
  await expect(page.getByTestId("margin-heading")).toBeInViewport();
  await expect(page.getByRole("button", { name: "Fold the margin away" })).toBeInViewport();
  await expect(suggestions(page).nth(1)).toBeInViewport();
  await expect(suggestions(page).nth(0)).not.toBeInViewport();
});

test("commenting far down a long essay doesn't jump the page to the top", async ({ page }) => {
  await studentWith(page, "nojump", "");
  await essay(page).click();
  await page.keyboard.insertText(Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1} of a long essay.`).join("\n"));
  await waitSaved(page);
  await page.keyboard.press("Control+End");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowLeft");
  const words = essay(page).getByText("Paragraph 80 of a long essay.");
  await expect(words).toBeInViewport();
  await page.getByTestId("comment-button").click();
  const draft = page.getByTestId("comment-draft");
  await expect(draft).toBeInViewport();
  await expect(draft.getByLabel("Your comment")).toBeFocused();
  await expect(words).toBeInViewport();
  await expect(essay(page).getByText("Paragraph 1 of a long essay.", { exact: true })).not.toBeInViewport();
});

test("a suggester changes their own suggestion in the middle, with the keys or by clicking into it", async ({ page, browser }) => {
  await studentWith(page, "editown", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await essay(mom).click();
  await mom.keyboard.press("Control+End");
  await mom.keyboard.type(" Very quiet.");
  await expect(suggestions(page)).toContainText("Add “ Very quiet.”");

  // ← steps back into it (before the "."), five more to just after "Very"; take " Very" out, put " so" in.
  for (let i = 0; i < 7; i++) await mom.keyboard.press("ArrowLeft");
  await expect(essay(mom).locator(".sugg-caret")).toHaveCount(1);
  for (let i = 0; i < 5; i++) await mom.keyboard.press("Backspace");
  await mom.keyboard.type(" so");
  await expect(suggestions(page)).toHaveCount(1);
  await expect(suggestions(page)).toContainText("Add “ so quiet.”");
  // → off its end goes back to the essay.
  for (let i = 0; i < 8; i++) await mom.keyboard.press("ArrowRight");
  await expect(essay(mom).locator(".sugg-caret")).toHaveCount(0);

  // Clicking into it puts the caret there too.
  await essay(mom).locator(".sugg-ins").click();
  await expect(essay(mom).locator(".sugg-caret")).toHaveCount(1);
  // It goes in where the click was, somewhere in " so quiet.": one character longer, nothing lost.
  await mom.keyboard.type("!");
  await expect(suggestions(page)).toContainText("!");
  await expect.poll(async () => (await essay(mom).locator(".sugg-ins").innerText()).replace("!", "")).toBe(" so quiet.");
  await expect(suggestions(page)).toHaveCount(1);
  await expectEssay(page, "The cat sat.");
});

test("the student saves a named version by hand, and finds it in History", async ({ page }) => {
  await studentWith(page, "savever", "My first full draft.");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByLabel("Save the piece as it is now, to find it again later").fill("Sent to Mom");
  await page.getByRole("button", { name: "Save version" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  const versions = page.getByRole("list", { name: "Saved versions" }).getByRole("button");
  await expect(versions.first()).toContainText("Sent to Mom");

  // Another, unnamed; "Named versions only" shows just the named one.
  await essay(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" More.");
  await waitSaved(page);
  await page.getByRole("button", { name: "Save version" }).click();
  await expect(versions.first()).not.toContainText("Sent to Mom");
  await page.getByLabel("Named versions only").check();
  await expect(versions).toHaveCount(1);
  await versions.first().click();
  await expect(page.getByTestId("version-compare")).toContainText("Sent to Mom");
});

test("Ctrl+Z takes back an accept: the text and the suggestion both come back", async ({ page, browser }) => {
  await studentWith(page, "undoaccept", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await selectWords(mom, "cat");
  await mom.keyboard.type("dog");
  await expect(suggestions(page)).toHaveCount(1);

  await suggestions(page).first().getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "The dog sat.");
  await expect(suggestions(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expectEssay(page, "The cat sat.");
  await expect(suggestions(page)).toHaveCount(1);
  // And it can be accepted again, and it stays.
  await suggestions(page).first().getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "The dog sat.");
  await page.reload();
  await expectEssay(page, "The dog sat.");
});

test("Ctrl+Z takes back accepts one at a time, and Ctrl+Y does them again", async ({ page, browser }) => {
  await studentWith(page, "undostack", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await selectWords(mom, "cat");
  await mom.keyboard.type("dog");
  await expect(suggestions(page)).toHaveCount(1);
  await selectWords(mom, "sat");
  await mom.keyboard.type("ran");
  await expect(suggestions(page)).toHaveCount(2);

  await suggestions(page).first().getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "The dog sat.");
  await suggestions(page).first().getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "The dog ran.");
  await expect(suggestions(page)).toHaveCount(0);

  await page.keyboard.press("Control+z");
  await expectEssay(page, "The dog sat.");
  await expect(suggestions(page)).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expectEssay(page, "The cat sat.");
  await expect(suggestions(page)).toHaveCount(2);
  await page.keyboard.press("Control+y");
  await expectEssay(page, "The dog sat.");
  await expect(suggestions(page)).toHaveCount(1);
});

test("a parent's awkward suggestions across paragraphs all go in when the student accepts them", async ({ page, browser }) => {
  await studentWith(page, "awkward", "");
  await essay(page).click();
  await page.keyboard.insertText("First paragraph here.\nSecond paragraph here.\nThird one.");
  await waitSaved(page);
  const dad = await join(browser, await makeLink(page, { role: "suggest" }), "Dad");
  await openShared(dad, "Shared essay");
  await expectEssayContains(dad, "Third one.");
  await essay(dad).click();
  // 1. At the very start of the second paragraph.
  await dad.keyboard.press("Control+Home");
  await dad.keyboard.press("End");
  await dad.keyboard.press("ArrowRight");
  await dad.keyboard.type("Also, ");
  await expect(suggestions(page)).toHaveCount(1);
  // 2. A new paragraph after the first (Enter, then words).
  await dad.keyboard.press("Control+Home");
  await dad.keyboard.press("End");
  await dad.keyboard.press("Enter");
  await dad.keyboard.type("A new one.");
  await expect(suggestions(page)).toHaveCount(2);
  // 3. Joining the third paragraph onto the second (Backspace at its start).
  await dad.keyboard.press("Control+End");
  await dad.keyboard.press("Home");
  await dad.keyboard.press("Backspace");
  await expect(suggestions(page)).toHaveCount(3);

  // The essay's own paragraphs, without the suggestions drawn in them.
  const paragraphs = () =>
    essay(page).evaluate((el) => {
      const c = el.cloneNode(true) as HTMLElement;
      c.querySelectorAll(".ProseMirror-widget, .collaboration-carets__caret").forEach((n) => n.remove());
      return [...c.querySelectorAll("p")].map((p) => p.textContent ?? "");
    });
  expect(await paragraphs()).toEqual(["First paragraph here.", "Second paragraph here.", "Third one."]);
  for (let i = 0; i < 3; i++) {
    const was = JSON.stringify(await paragraphs());
    await suggestions(page).first().getByRole("button", { name: "Accept" }).click();
    await expect.poll(async () => JSON.stringify(await paragraphs()), { message: `accepting suggestion ${i + 1} should change the essay` }).not.toBe(was);
    await expect(suggestions(page)).toHaveCount(2 - i);
  }
  const done = ["First paragraph here.", "A new one.", "Also, Second paragraph here.Third one."];
  expect(await paragraphs()).toEqual(done);
  await page.reload();
  await expect.poll(paragraphs).toEqual(done);
});

test("the Files list shows how many suggestions and comments wait on each essay", async ({ page, browser }) => {
  await studentWith(page, "railcounts", "The cat sat.");
  const row = () => page.getByRole("tree", { name: "Colleges and pieces" }).getByRole("treeitem", { name: /^Shared essay/ });
  await expect(row().getByTestId("rail-waiting")).toHaveCount(0);

  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await essay(mom).click();
  await mom.keyboard.press("Control+End");
  await mom.keyboard.type(" Quietly.");
  // Live on the essay the student has open.
  await expect(row().getByTestId("rail-suggestions")).toHaveText("1");
  await selectWords(mom, "cat");
  await mom.getByTestId("comment-button").click();
  await mom.getByTestId("comment-draft").getByLabel("Your comment").fill("Which cat?");
  await mom.getByTestId("comment-draft").getByRole("button", { name: "Comment" }).click();
  await expect(row().getByTestId("rail-comments")).toHaveText("1");
  await expect(row()).toHaveAccessibleName(/1 suggestion, 1 comment waiting/);

  // From the database too, after a reload; and gone once dealt with.
  await page.reload();
  await expect(row().getByTestId("rail-suggestions")).toHaveText("1");
  await expect(row().getByTestId("rail-comments")).toHaveText("1");
  await suggestions(page).first().getByRole("button", { name: "Accept" }).click();
  await page.getByTestId("comment").getByRole("button", { name: "Resolve" }).click();
  await expect(row().getByTestId("rail-waiting")).toHaveCount(0);
});

test("Ctrl+Z brings back a deleted comment or a withdrawn suggestion, in turn with what was suggested since", async ({ page, browser }) => {
  await studentWith(page, "undoremove", "The cat sat.");

  // The student's own comment, deleted and brought back, and kept.
  await selectWords(page, "cat");
  await page.getByTestId("comment-button").click();
  await page.getByTestId("comment-draft").getByLabel("Your comment").fill("Which cat?");
  await page.getByTestId("comment-draft").getByRole("button", { name: "Comment" }).click();
  await expect(page.getByTestId("comment")).toHaveCount(1);
  await page.getByTestId("comment").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByTestId("comment")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Deleted." })).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("comment")).toHaveCount(1);
  await expect(page.getByTestId("comment")).toContainText("Which cat?");
  await expectEssay(page, "The cat sat.");
  await page.keyboard.press("Control+y");
  await expect(page.getByTestId("comment")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("comment")).toHaveCount(1);

  // Mom withdraws her suggestion, then suggests something else: Ctrl+Z takes back the newer one
  // first, then brings the withdrawn one back, for the student too.
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  // The comment brought back reached the server.
  await expect(mom.getByTestId("comment")).toContainText("Which cat?");
  await essay(mom).click();
  await mom.keyboard.press("Control+End");
  await mom.keyboard.type(" Quietly.");
  await expect(suggestions(page)).toContainText("Add “ Quietly.”");
  await suggestions(mom).getByRole("button", { name: "Withdraw" }).click();
  await expect(suggestions(page)).toHaveCount(0);
  await essay(mom).click();
  await mom.keyboard.press("Control+Home");
  await mom.keyboard.type("Today ");
  await expect(suggestions(page)).toContainText("Add “Today ”");
  await mom.keyboard.press("Control+z");
  await expect(suggestions(mom)).toHaveCount(0);
  await mom.keyboard.press("Control+z");
  await expect(suggestions(mom)).toHaveCount(1);
  await expect(suggestions(mom)).toContainText("Add “ Quietly.”");
  await expect(suggestions(page)).toHaveCount(1);
  await expect(suggestions(page)).toContainText("Add “ Quietly.”");
});

test("the board shows the suggestions and comments waiting on each supplemental, live", async ({ page, browser }) => {
  await studentWith(page, "boardcounts", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest" }), "Mom");
  await openShared(mom, "Shared essay");
  await essay(mom).click();
  await mom.keyboard.press("Control+End");
  await mom.keyboard.type(" Quietly.");
  await selectWords(mom, "cat");
  await mom.getByTestId("comment-button").click();
  await mom.getByTestId("comment-draft").getByLabel("Your comment").fill("Which cat?");
  await mom.getByTestId("comment-draft").getByRole("button", { name: "Comment" }).click();
  await expect(mom.getByTestId("comment")).toHaveCount(1);

  await page.goto("/desk");
  // On the student's own board a card can be dragged between columns: a slider.
  const card = page.getByRole("slider", { name: /^Shared essay/ });
  await expect(card.getByTestId("rail-suggestions")).toHaveText("1");
  await expect(card.getByTestId("rail-comments")).toHaveText("1");
  await expect(card).toHaveAccessibleName(/1 suggestion, 1 comment waiting/);

  // Another suggestion while the student looks at the board: the count follows.
  await essay(mom).click();
  await mom.keyboard.press("Control+Home");
  await mom.keyboard.type("Once, ");
  await expect(suggestions(mom)).toHaveCount(2);
  await expect(card.getByTestId("rail-suggestions")).toHaveText("2", { timeout: 15_000 });
});

test("with suggestions close together, clicking one in the essay brings its card beside it, without scrolling away", async ({ page }) => {
  const words = Array.from({ length: 8 }, (_, i) => `word${i + 1}`);
  await studentWith(page, "dense", words.join(" ") + ".");
  await page.getByRole("radio", { name: "Suggesting" }).click();
  // Each word replaced by a suggestion: eight cards for one line, stacked down the margin.
  for (const w of words) {
    await selectWords(page, w);
    await page.keyboard.type(w.toUpperCase());
  }
  await expect(suggestions(page)).toHaveCount(8);
  const top = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!.y;
  const scroller = page.locator("[data-write-scroll]");
  const scrolled = () => scroller.evaluate((el) => el.scrollTop);

  const last = essay(page).locator(".sugg-ins").last();
  const before = await scrolled();
  await last.click();
  await expect.poll(async () => Math.abs((await top(suggestions(page).last())) - (await top(last)))).toBeLessThan(40);
  expect(Math.abs((await scrolled()) - before)).toBeLessThan(5);
  // No room above it for the other seven: they keep their places, all within reach.
  await expect(suggestions(page).first()).toBeInViewport();

  // Clicking a card lines it up with its words too.
  await suggestions(page).first().locator("button").first().click();
  await expect.poll(async () => Math.abs((await top(suggestions(page).first())) - (await top(essay(page).locator(".sugg-ins").first())))).toBeLessThan(40);
});

test("a parent comments on highlighted words; the student sees it live, resolves it; the text never changes", async ({ page, browser }) => {
  await studentWith(page, "comment", "The cat sat.");
  const mom = await join(browser, await makeLink(page, { role: "suggest", label: "Mom" }), "Mom Testy");
  await openShared(mom, "Shared essay");
  await essay(mom).click();

  // Highlight "cat": the Comment button shows under it.
  await selectWords(mom, "cat");
  await mom.getByTestId("comment-button").click();
  const draft = mom.getByTestId("comment-draft");
  await expect(draft).toContainText("“cat”");
  await draft.getByLabel("Your comment").fill("Which cat? Name her.");
  await draft.getByRole("button", { name: "Comment" }).click();
  await expect(mom.getByTestId("comment")).toContainText("Which cat? Name her.");

  // Live for the student: in the margin, and the words underlined in the essay.
  const comment = page.getByTestId("comment");
  await expect(comment).toContainText("Mom Testy");
  await expect(comment).toContainText("“cat”");
  await expect(comment).toContainText("Which cat? Name her.");
  await expect(essay(page).locator(".sugg-comment")).toHaveText("cat");
  await expect(suggestions(page)).toHaveCount(0);
  await expectEssay(page, "The cat sat.");

  // The student comments too, with the keyboard, then resolves Mom's.
  await essay(page).click();
  await page.keyboard.press("Control+End");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Control+Alt+m");
  await page.getByTestId("comment-draft").getByLabel("Your comment").fill("Ending too quick?");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByTestId("comment")).toHaveCount(2);
  await expect(mom.getByTestId("comment")).toHaveCount(2);
  await page.getByTestId("comment").filter({ hasText: "Which cat" }).getByRole("button", { name: "Resolve" }).click();
  await expect(page.getByTestId("comment")).toHaveCount(1);
  await expect(mom.getByTestId("comment")).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId("comment")).toContainText("Ending too quick?");
  await expectEssay(page, "The cat sat.");
});

test("people who can suggest write in a piece's notes, the student sees it live; readers only read them", async ({ page, browser }) => {
  await studentWith(page, "notes", "");
  const notesButton = (p: Page) => p.getByRole("button", { name: "Notes", exact: true });
  await notesButton(page).click();
  await page.getByLabel("Notes").fill("Mention the robotics lab");
  await page.getByLabel("Notes").blur();

  const mom = await join(browser, await makeLink(page, { role: "suggest", label: "Mom" }), "Mom Testy");
  await openShared(mom, "Shared essay");
  await notesButton(mom).click();
  await expect(mom.getByLabel("Notes")).toHaveValue("Mention the robotics lab");
  await mom.getByLabel("Notes").fill("Mention the robotics lab. Mom: and the night you fixed the arm");
  await mom.getByLabel("Notes").blur();
  // Live on the student's open piece, and kept.
  await expect(page.getByLabel("Notes")).toHaveValue("Mention the robotics lab. Mom: and the night you fixed the arm", { timeout: 15_000 });
  await page.reload();
  await notesButton(page).click();
  await expect(page.getByLabel("Notes")).toHaveValue("Mention the robotics lab. Mom: and the night you fixed the arm");

  const grandpa = await join(browser, await makeLink(page, { role: "view", label: "Grandpa" }), "Grandpa");
  await openShared(grandpa, "Shared essay");
  await notesButton(grandpa).click();
  await expect(grandpa.getByLabel("Notes")).toHaveCount(0);
  await expect(grandpa.getByText("and the night you fixed the arm")).toBeVisible();
});

test("read-only links can't change anything", async ({ page, browser }) => {
  await studentWith(page, "viewonly", "Read me.");
  const reader = await join(browser, await makeLink(page, { role: "view" }), "Grandpa");
  await openShared(reader, "Shared essay");
  await expectEssay(reader, "Read me.");
  await essay(reader).click();
  await reader.keyboard.type("scribble");
  await reader.keyboard.press("Backspace");
  await expectEssay(reader, "Read me.");
  await expect(reader.locator(".sugg-ins")).toHaveCount(0);
  await page.reload();
  await expectEssay(page, "Read me.");
  await expect(suggestions(page)).toHaveCount(0);
});

test("anyone with the desk's name and password opens it from the home page; the student decides what they can do", async ({ page, browser }) => {
  await studentWith(page, "byname", "Hello there.");
  const name = deskName("byname");
  await shareByName(page, { name, password: "open-sesame-9", role: "view" });

  const ctx = await browser.newContext();
  const mom = await ctx.newPage();
  await mom.goto("/");
  const box = mom.getByRole("form", { name: "Open a desk" });
  const open = async (deskNameTyped: string, password: string) => {
    await box.getByLabel("Desk name").fill(deskNameTyped);
    await box.getByLabel("Password").fill(password);
    await box.getByLabel("Your name").fill("Mom");
    await box.getByRole("button", { name: "Open the desk" }).click();
  };
  // A wrong password and a name that doesn't exist get the same answer.
  await open(name, "not-the-password");
  await expect(box.getByRole("alert")).toHaveText("That desk name and password don't match.");
  await open(`${name}-nope`, "open-sesame-9");
  await expect(box.getByRole("alert")).toHaveText("That desk name and password don't match.");
  // The name isn't fussy about capitals.
  await open(name.toUpperCase(), "open-sesame-9");
  await expect(mom).toHaveURL(/\/shared\//);
  await expect(mom.getByRole("banner")).toContainText("Mom · read only");
  const deskUrl = mom.url();

  // What people with the password can do is one setting: suggesting, now.
  await shareByName(page, { name, password: "", role: "suggest" });
  await mom.reload();
  await expect(mom.getByRole("banner")).toContainText("Mom · can suggest");

  // The student sees who came in, and can take one person off.
  await page.goto("/desk/settings/sharing");
  const people = page.getByRole("list", { name: "People who have joined" });
  await expect(people).toContainText("Mom");
  await expect(people).toContainText("with the password");
  await people.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Nobody yet.")).toBeVisible();
  expect((await mom.goto(deskUrl))?.status()).toBe(404);

  // Back in with the password, then sharing is turned off: out again, and the password no longer works.
  await mom.goto("/?open");
  await open(name, "open-sesame-9");
  await expect(mom).toHaveURL(/\/shared\//);
  await page.goto("/desk/settings/sharing");
  await page.getByRole("button", { name: "Turn off" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByRole("button", { name: "Turn on sharing" })).toBeVisible();
  expect((await mom.goto(deskUrl))?.status()).toBe(404);
  await mom.goto("/?open");
  await open(name, "open-sesame-9");
  await expect(box.getByRole("alert")).toHaveText("That desk name and password don't match.");

  // On again, with a new password: whoever was in before isn't let back in by it.
  await shareByName(page, { name, password: "brand-new-pass-7", role: "suggest" });
  expect((await mom.goto(deskUrl))?.status()).toBe(404);
  await ctx.close();
});

test("passwords are checked, and revoking a link cuts access", async ({ page, browser }) => {
  await studentWith(page, "revoke", "Private.");
  const url = await makeLink(page, { role: "suggest", label: "Coach", password: "sesame-42" });

  const ctx = await browser.newContext();
  const wrong = await ctx.newPage();
  await wrong.goto(url);
  await wrong.getByLabel("Your name").fill("Coach");
  await wrong.getByLabel("Password").fill("nope-nope");
  await wrong.getByRole("button", { name: "Open the desk" }).click();
  await expect(wrong.getByText("Wrong password.")).toBeVisible();

  const coach = await join(browser, url, "Coach", "sesame-42");
  const deskUrl = coach.url();
  await openShared(coach, "Shared essay");
  const pieceUrl = coach.url();

  await page.goto("/desk/settings/sharing");
  const links = page.getByRole("list", { name: "Share links" });
  await expect(links).toContainText("Joined: Coach");
  await links.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
  await expect(links).toHaveCount(0);

  for (const u of [deskUrl, pieceUrl]) {
    const res = await coach.goto(u);
    expect(res?.status()).toBe(404);
  }
  await coach.goto(url);
  await expect(coach.getByText("This link doesn't work")).toBeVisible();
});

test("a suggester can't write the text, change a piece's settings or resolve suggestions; an editor's bad edit can't break the piece", async ({
  page,
}) => {
  await studentWith(page, "direct", "Mine.");
  const url = await makeLink(page, { role: "suggest" });
  const editUrl = await makeLink(page, { role: "edit" });
  const token = url.split("/join/")[1];
  const pieceId = page.url().split("/").pop()!;
  await page.goto(`/desk/piece/${pieceId}`);

  const api = apiClient();
  const { error: e1 } = await api.auth.signInAnonymously();
  expect(e1).toBeNull();
  const { data: joined } = await api.rpc("join_desk", { token, link_password: "", name: "Sneaky" });
  expect((joined as { ok: boolean }).ok).toBe(true);

  // Can read the piece...
  const { data: rows } = await api.from("pieces").select("id").eq("id", pieceId);
  expect(rows).toHaveLength(1);
  // ...but can't write its text...
  const { error: w1 } = await api.from("piece_updates").insert({ piece_id: pieceId, client_id: "x", update: "AAA=" });
  expect(w1).not.toBeNull();
  // ...change its fields or resolve suggestions.
  const { data: upd } = await api.from("pieces").update({ title: "hacked" }).eq("id", pieceId).select("id");
  expect(upd ?? []).toHaveLength(0);
  const sid = crypto.randomUUID();
  const { error: w2 } = await api.from("suggestions").insert({
    id: sid,
    piece_id: pieceId,
    author_name: "Sneaky",
    kind: "insert",
    anchor_from: "AA==",
    body: "x",
  });
  expect(w2).toBeNull();
  const { error: w3 } = await api.from("suggestions").update({ status: "accepted" }).eq("id", sid);
  expect(w3).not.toBeNull();
  // And can't pose as someone else.
  const { error: w4 } = await api.from("suggestions").insert({
    id: crypto.randomUUID(),
    piece_id: pieceId,
    author_id: "00000000-0000-0000-0000-000000000000",
    kind: "insert",
    anchor_from: "AA==",
  });
  expect(w4).not.toBeNull();

  // Someone on an edit link writes the text directly; a malformed edit is skipped, not fatal.
  const editor = apiClient();
  expect((await editor.auth.signInAnonymously()).error).toBeNull();
  const { data: joinedEdit } = await editor.rpc("join_desk", { token: editUrl.split("/join/")[1], link_password: "", name: "Editor" });
  expect((joinedEdit as { ok: boolean }).ok).toBe(true);
  const { error: w5 } = await editor.from("piece_updates").insert({ piece_id: pieceId, client_id: "y", update: "AAA=" });
  expect(w5).toBeNull();

  await page.reload();
  await expectEssay(page, "Mine.");
});

test("two tabs of the student edit live", async ({ page, context }) => {
  await studentWith(page, "twotabs", "Start.");
  const other = await context.newPage();
  await other.goto(page.url());
  await expectEssay(other, "Start.");
  await essay(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" From one.");
  await essay(other).click();
  await other.keyboard.press("Control+Home");
  await other.keyboard.type("Two says hi. ");
  await expectEssay(page, "Two says hi. Start. From one.");
  await expectEssay(other, "Two says hi. Start. From one.");
  // Each sees the other's caret.
  await expect(page.locator(".collaboration-carets__label")).toHaveCount(1);
});

test("people who can edit switch between Editing and Suggesting, suggesters only suggest, and the student can suggest too", async ({
  page,
  browser,
}) => {
  await studentWith(page, "modes", "Start.");
  const dad = await join(browser, await makeLink(page, { role: "suggest", label: "Dad" }), "Dad");
  await openShared(dad, "Shared essay");
  await expect(dad.getByText("Your changes show as suggestions")).toBeVisible();
  await expect(dad.getByRole("radiogroup", { name: "Mode" })).toHaveCount(0);

  const mom = await join(browser, await makeLink(page, { role: "edit" }), "Mom");
  await openShared(mom, "Shared essay");

  // Mom starts in Suggesting; in Editing her words go straight into the text.
  await expect(mom.getByRole("radio", { name: "Suggesting" })).toHaveAttribute("aria-checked", "true");
  await mom.getByRole("radio", { name: "Editing" }).click();
  await essay(mom).click();
  await mom.keyboard.press("Control+End");
  await mom.keyboard.type(" Mom was here.");
  await expectEssay(page, "Start. Mom was here.");
  await expect(suggestions(page)).toHaveCount(0);

  // The student switches to Suggesting, suggests, and accepts their own suggestion.
  await page.getByRole("radio", { name: "Suggesting" }).click();
  await essay(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Maybe.");
  await expect(suggestions(page)).toHaveCount(1);
  await expectEssay(page, "Start. Mom was here.");
  await suggestions(page).getByRole("button", { name: "Accept" }).click();
  await expectEssay(page, "Start. Mom was here. Maybe.");
  await expectEssay(mom, "Start. Mom was here. Maybe.");

  // The student lets Dad edit too: his link changes for him at once.
  await page.goto("/desk/settings/sharing");
  await page.getByRole("list", { name: "Share links" }).getByLabel("What Dad can do").selectOption("edit");
  await expect(async () => {
    await dad.reload();
    await expect(dad.getByRole("radiogroup", { name: "Mode" })).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
});

test("someone who can only read asks for a piece's rating; the counselor rates it as the student's own", async ({ page, browser, request }) => {
  await studentWith(page, "rateshare", "My essay about robots and the long winters.");
  const pieceId = page.url().split("/").pop()!;
  await page.goto("/desk/settings/connectors");
  await page.getByLabel("Assistant").selectOption("Claude");
  await page.getByRole("button", { name: "Make a connector link" }).click();
  const link = await page.getByRole("textbox", { name: "Connector link" }).inputValue();
  const token = link.split("/api/mcp/")[1];
  const api = apiClient();
  const checkIn = async () => {
    const { data, error } = await api.rpc("connector_counselor_poll", { token, version: "6", computer: "TESTY-PC", machine: "e2e-rateshare" });
    if (error) throw new Error(error.message);
    return data as { fresh: number };
  };

  const grandpa = await join(browser, await makeLink(page, { role: "view", label: "Grandpa" }), "Grandpa");
  await openShared(grandpa, "Shared essay");
  await grandpa.getByRole("button", { name: /^Rating/ }).click();
  const panel = grandpa.getByTestId("piece-rating");
  await expect(panel).toContainText("Not rated yet.");

  // With the counselor off, asking says so.
  await panel.getByRole("button", { name: "Rate this piece" }).click();
  await expect(panel.getByRole("alert")).toContainText("counselor isn't on right now");

  // On: he asks, and the counselor gets it as the student's own request, with its tools.
  await checkIn();
  await panel.getByRole("button", { name: "Rate this piece" }).click();
  await expect(panel.getByRole("status")).toContainText("Waiting for the student's counselor to rate this piece");
  await expect.poll(async () => (await checkIn()).fresh).toBe(1);
  const work = (await (await request.get(`/api/counselor/${token}`)).json()) as { requests: { id: string; text: string; guest?: boolean }[] };
  expect(work.requests).toHaveLength(1);
  expect(work.requests[0].guest).toBeFalsy();
  expect(work.requests[0].text).toContain("rate this one piece, and only this one");
  expect(work.requests[0].text).toContain(`[piece_id: ${pieceId}]`);

  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(link)));
  const rated = (await client.callTool({
    name: "set_piece_ratings",
    arguments: { ratings: [{ piece_id: pieceId, percentile: 70, reason: "A real detail in the winters; the robots line is generic." }] },
  })) as { isError?: boolean };
  expect(rated.isError).toBeFalsy();
  await client.close();
  expect((await api.rpc("connector_finish_request", { token, request: work.requests[0].id, answer_text: "Rated 70." })).data).toBe(true);

  // He sees it once it's in, and the student does too.
  await expect(panel).toContainText("70th percentile", { timeout: 15_000 });
  await expect(panel.getByRole("button", { name: "Rate this piece" })).toBeVisible();
  await page.goto(`/desk/piece/${pieceId}`);
  await page.getByRole("button", { name: /^Rating 70/ }).click();
  await expect(page.getByTestId("piece-rating")).toContainText("A real detail in the winters");
});
