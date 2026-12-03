import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "./harness.js";

// With vim keys on, j and k move one line per press through the lines a block draws, and they
// are motions, so they write nothing (R112, R118). Stock vim is the default (R109). A table's
// rows are each a line, and so are the line of a quote and each list item inside it. No rule
// says whether a table's separator row is a line; the page stops on it today.

const TABLE = "Top.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.\n";
const QUOTE = "Top.\n\n> quoted block\n> * List under a quoted block\n> * second list item\n\nAfter.\n";

// The source line that holds the text, as offsets from its start through its end.
function lineOf(text, find) {
  const at = text.indexOf(find);
  assert.ok(at >= 0, find);
  const end = text.indexOf("\n", at);
  return { from: text.lastIndexOf("\n", at) + 1, to: end < 0 ? text.length : end, name: find };
}

async function setup(t, text, at) {
  const hub = await startHub();
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
    await hub.close();
  });
  const file = await hub.create("a.md", text);
  const page = new Page(browser.session, hub.port);
  await page.init();
  await page.session.send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("viewmark.vim", "1");` });
  await page.login();
  await page.open(file);
  assert.ok(await page.clickOffset(at), `no point at ${at}`);
  await page.quiet();
  await page.key("Escape");
  await page.quiet();
  assert.equal(await page.eval(`document.querySelector(".md-vim-status").textContent`), "N");
  return { hub, page, file };
}

// One press per stop: each press puts a collapsed caret on that stop's line. Then the file holds
// the bytes and the rev it started with.
async function steps(t, text, from, key, stops) {
  const { hub, page, file } = await setup(t, text, from);
  const before = await hub.show(file);
  for (const find of stops) {
    const stop = lineOf(text, find);
    await page.key(key);
    await page.quiet();
    const caret = await page.caret();
    assert.equal(caret.anchor, caret.focus, `${key} toward ${JSON.stringify(find)} left a selection`);
    assert.ok(caret.focus >= stop.from && caret.focus <= stop.to, `${key} put the caret at ${caret.focus}, not on the line ${JSON.stringify(find)} (${stop.from} to ${stop.to})`);
  }
  const after = await hub.show(file);
  assert.equal(after.text, before.text);
  assert.equal(after.rev, before.rev);
}

test("with vim keys on, k from below a table rests on its last row and goes up one row per press, then onto the line above, and writes nothing", async (t) => {
  await steps(t, TABLE, TABLE.indexOf("After.") + 1, "k", ["| 3 | 4 |", "| 1 | 2 |", "|---|---|", "| a | b |", "Top."]);
});

test("with vim keys on, j from above a table goes down one row per press, then onto the line below, and writes nothing", async (t) => {
  await steps(t, TABLE, 1, "j", ["| a | b |", "|---|---|", "| 1 | 2 |", "| 3 | 4 |", "After."]);
});

test("with vim keys on, j steps from a quote's line onto each list item inside the quote, then out of it, one per press, and writes nothing", async (t) => {
  await steps(t, QUOTE, 1, "j", ["> quoted block", "List under a quoted block", "second list item", "After."]);
});

test("with vim keys on, k steps up from below a quote onto each list item inside it, then onto the quote's line, one per press, and writes nothing", async (t) => {
  await steps(t, QUOTE, QUOTE.indexOf("After.") + 1, "k", ["second list item", "List under a quoted block", "> quoted block"]);
});
