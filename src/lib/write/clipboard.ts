/*
 * Copying text to the clipboard from a button: as plain text and as HTML (so a paste into a
 * document keeps headings and paragraphs), falling back to the old way where the clipboard API
 * isn't allowed. The content may still be on its way (read from the server after the click):
 * the browser holds the clipboard open for it, so the click still counts.
 */

export interface Copied {
  text: string;
  html: string;
}

export async function copyRich(content: Copied | Promise<Copied>): Promise<boolean> {
  const ready = Promise.resolve(content);
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": ready.then((c) => new Blob([c.text], { type: "text/plain" })),
          "text/html": ready.then((c) => new Blob([c.html], { type: "text/html" })),
        }),
      ]);
    } else {
      await navigator.clipboard.writeText((await ready).text);
    }
    return true;
  } catch {
    // No clipboard access (an older browser, or permission refused): the old way.
    let text: string;
    try {
      text = (await ready).text;
    } catch {
      return false;
    }
    const box = document.createElement("textarea");
    box.value = text;
    box.setAttribute("readonly", "");
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.appendChild(box);
    box.select();
    const ok = document.execCommand("copy");
    box.remove();
    return ok;
  }
}
