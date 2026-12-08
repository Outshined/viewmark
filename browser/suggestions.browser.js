import test from "node:test";
import assert from "node:assert/strict";
import { AGENT, REPO, cli, launchBrowser, Page, startHub } from "./harness.js";

// Ticket 55q2y25u: a highlight takes a suggestion as well as a comment. The card shows the
// highlighted text struck through and the suggested text, and Accept writes it while Reject
// leaves the text. Anyone may accept or reject.

const TEXT = "Alpha beta gamma delta.\n\nEnd.\n";

async function setup(t) {
  const hub = await startHub();
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
    await hub.close();
  });
  hub.plant("doc.md", TEXT);
  const page = new Page(browser.session, hub.port);
  await page.init();
  await page.login();
  await page.open("doc.md");
  await page.quiet();
  return { hub, page };
}

async function fileIs(hub, page, expected, what) {
  await page.until(async () => (await hub.show("doc.md")).text === expected, what, 4000).catch(async (err) => {
    assert.fail(`${err.message}: the file is ${JSON.stringify((await hub.show("doc.md")).text)}`);
  });
}

const centerOf = (sel) => `(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.hidden) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;

const buttonLabeled = (label) => `(() => { const b = [...document.querySelectorAll(".md-suggestion-card button")].find((item) => item.textContent === ${JSON.stringify(label)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;

test("the Suggest button beside Add comment opens a card filled with the highlighted text, and saving it stores a suggestion the page draws in its own color", async (t) => {
  const { hub, page } = await setup(t);
  const p = await page.eval(`window.__qaClickPoint(${TEXT.indexOf("beta") + 2})`);
  await page.click(p.x, p.y, { clickCount: 2 });
  await page.quiet();
  await page.until(() => page.eval(centerOf(".md-add-suggestion")), "the Suggest button");
  const glyph = await page.eval(`(() => { const b = document.querySelector(".md-add-suggestion"); const s = b.querySelector("svg"); const path = s.querySelector("path"); return { label: b.getAttribute("aria-label"), text: b.textContent.trim(), viewBox: s.getAttribute("viewBox"), fill: path.getAttribute("fill"), stroke: path.getAttribute("stroke"), width: path.getAttribute("stroke-width"), hidden: s.getAttribute("aria-hidden") }; })()`);
  assert.deepEqual(glyph, { label: "Suggest a change", text: "", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", width: "2", hidden: "true" });
  const rows = await page.eval(`(() => { const a = document.querySelector(".md-add-comment").getBoundingClientRect(); const b = document.querySelector(".md-add-suggestion").getBoundingClientRect(); return { sameRow: Math.abs(a.top - b.top) < 1, right: b.left >= a.right }; })()`);
  assert.deepEqual(rows, { sameRow: true, right: true });

  const at = await page.eval(centerOf(".md-add-suggestion"));
  await page.click(at.x, at.y);
  await page.until(() => page.eval(`document.activeElement && document.activeElement.dataset && document.activeElement.dataset.suggest === "text"`), "the suggested text box");
  assert.equal(await page.eval(`document.activeElement.value`), "beta");
  await page.key("a", ["Ctrl"]);
  await page.type("BETA");
  await page.key("Enter", ["Ctrl"]);
  await page.quiet();
  await page.until(async () => (await hub.show("doc.md")).text.includes("\n:: suggestion\n"), "the stored suggestion", 4000);
  const stored = (await hub.show("doc.md")).text;
  assert.ok(stored.startsWith("Alpha {c1}beta{/c1} gamma delta.\n"), stored);
  assert.match(stored, /```comment c1 suggestion\n:: suggestion\n@\S+ qa-bot\nBETA\n```\n$/);

  await page.until(() => page.eval(`!!document.querySelector(".md-suggestion-card .md-suggestion-new")`), "the saved suggestion card");
  const card = await page.eval(`(() => { const c = document.querySelector(".md-suggestion-card"); return { old: c.querySelector(".md-suggestion-old").textContent, next: c.querySelector(".md-suggestion-new").textContent }; })()`);
  assert.deepEqual(card, { old: "beta", next: "BETA" });
  const colors = await page.eval(`(() => { const s = document.querySelector(".md-comment.md-suggestion"); return s ? getComputedStyle(s).backgroundColor : null; })()`);
  assert.ok(colors, "the highlight is not drawn as a suggestion");
});

// The page's caret holds the paragraph it is in. It waits on the last line, so the agent may write the first.
async function parkCaret(page) {
  const end = await page.eval(`window.__qaClickPoint(${TEXT.indexOf("End.") + 2})`);
  await page.click(end.x, end.y);
  await page.quiet();
}

test("Accept on the card writes the suggested text and removes the highlight and the thread", async (t) => {
  const { hub, page } = await setup(t);
  await parkCaret(page);
  const posted = await cli(hub.port, ["--user", AGENT, "--repo", REPO, "comment", "suggest", "doc.md", "--start", "1:6", "--end", "1:10", "--expect", "beta", "--note", "Louder."], "BETA");
  assert.equal(posted.code, 0, posted.stderr);
  await page.until(() => page.eval(buttonLabeled("Accept")), "the Accept button");
  const note = await page.eval(`[...document.querySelectorAll(".md-suggestion-card .md-comment-text")].map((n) => n.textContent)`);
  assert.deepEqual(note, ["Louder."]);
  const at = await page.eval(buttonLabeled("Accept"));
  await page.click(at.x, at.y);
  await fileIs(hub, page, "Alpha BETA gamma delta.\n\nEnd.\n", "the accepted text");
  await page.until(() => page.eval(`!document.querySelector(".md-suggestion-card") && !document.querySelector(".md-comment")`), "no card and no highlight");
});

test("Reject on the card removes the highlight and the thread and leaves the text", async (t) => {
  const { hub, page } = await setup(t);
  await parkCaret(page);
  const posted = await cli(hub.port, ["--user", AGENT, "--repo", REPO, "comment", "suggest", "doc.md", "--start", "1:6", "--end", "1:10", "--expect", "beta"], "BETA");
  assert.equal(posted.code, 0, posted.stderr);
  await page.until(() => page.eval(buttonLabeled("Reject")), "the Reject button");
  const at = await page.eval(buttonLabeled("Reject"));
  await page.click(at.x, at.y);
  await fileIs(hub, page, TEXT, "the text as it was");
});
