import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "./harness.js";

// The flag is read once, when the editor is created. A later write does not turn keys on.
const FILE = "a.md";
const BODY = "alpha\n\nbeta\n";
const VIM = "viewmark.vim";

async function setup(t) {
  const hub = await startHub();
  let browser;
  t.after(async () => {
    if (browser) await browser.close();
    await hub.close();
  });
  await hub.create(FILE, BODY);
  browser = await launchBrowser();
  const page = new Page(browser.session, hub.port);
  await page.init();
  return { hub, page };
}

function stored(hub) {
  return hub.show(FILE);
}

// The caret starts on the first byte. x then removes that byte, or inserts, depending on the flag.
async function placeStart(page) {
  assert.ok(await page.clickOffset(0), "no point on the first character");
  await page.quiet();
  assert.equal((await page.caret()).focus, 0);
}

test("with the vim flag unset, x is typed at the caret as one edit", async (t) => {
  const { hub, page } = await setup(t);
  await page.login();
  await page.open(FILE);
  assert.equal(await page.eval(`localStorage.getItem(${JSON.stringify(VIM)})`), null);
  await placeStart(page);
  const before = await stored(hub);
  await page.key("x");
  await page.quiet();
  const after = await stored(hub);
  assert.equal(after.text, "x" + BODY);
  assert.equal(after.rev, before.rev + 1);
  const caret = await page.caret();
  assert.equal(caret.focus, 1);
  assert.equal(caret.anchor, 1);
});

test("with the vim flag set before the editor exists, x deletes, q writes nothing, j steps over the blank between paragraphs, and Escape returns to Normal", async (t) => {
  const { hub, page } = await setup(t);
  // Runs on the next document, before its scripts, so the editor is created with the flag on.
  await page.session.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem(${JSON.stringify(VIM)}, "1");`,
  });
  await page.login();
  await page.open(FILE);
  assert.equal(await page.eval(`localStorage.getItem(${JSON.stringify(VIM)})`), "1");
  await placeStart(page);
  const start = await stored(hub);
  const status = () => page.eval(`document.querySelector(".md-vim-status").textContent`);

  // x deletes the character under the caret (R119), as one edit.
  await page.key("x");
  await page.quiet();
  let doc = await stored(hub);
  assert.equal(doc.text, "lpha\n\nbeta\n");
  assert.equal(doc.rev, start.rev + 1);

  // q is not a command (R115: there are no macros), so it writes nothing.
  await page.key("q");
  await page.quiet();
  doc = await stored(hub);
  assert.equal(doc.text, "lpha\n\nbeta\n");
  assert.equal(doc.rev, start.rev + 1);

  // The blank between paragraphs is not a vim line, so j from column 0 of lpha lands on column 0
  // of beta (R112).
  await page.key("j");
  await page.quiet();
  const caret = await page.caret();
  const beta = doc.text.indexOf("beta");
  assert.equal(caret.focus, beta, `caret ${caret.focus}, not at the start of beta`);
  assert.equal(caret.anchor, beta);

  await page.key("i");
  await page.quiet();
  assert.equal(await status(), "I");
  await page.key("Escape");
  await page.quiet();
  assert.equal(await status(), "N");
  await page.key("q");
  await page.quiet();
  doc = await stored(hub);
  assert.equal(doc.text, "lpha\n\nbeta\n");
  assert.equal(doc.rev, start.rev + 1);
});
