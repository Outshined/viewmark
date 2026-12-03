import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "./harness.js";

// Ticket x5fxzp58. A step lands on the next drawn line, and the caret rect is on
// that line. End stays on the last drawn glyph of an open fence's opener. With
// vim keys on, ArrowLeft stays on the first letter of the function line.

const TEXT = ["para", "", "# Head", "", "next", "", "```js", "function f() {", "  return 1;", "}", "```", ""].join("\n");

function lineOf(doc, offset) {
  let start = offset;
  while (start > 0 && doc[start - 1] !== "\n") start -= 1;
  let end = offset;
  while (end < doc.length && doc[end] !== "\n") end += 1;
  return { start, end, text: doc.slice(start, end) };
}

async function setup(t, vim) {
  const hub = await startHub();
  let browser;
  t.after(async () => {
    if (browser) await browser.close();
    await hub.close();
  });
  const file = await hub.create("caret.md", TEXT);
  browser = await launchBrowser();
  const page = new Page(browser.session, hub.port);
  await page.init();
  if (vim) await page.session.send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("viewmark.vim", "1");` });
  await page.login();
  await page.open(file);
  await page.quiet();
  return { page };
}

async function place(page, offset) {
  assert.equal(await page.clickOffset(offset), true, `no point at ${offset}`);
  await page.quiet();
}

function assertDrawn(caret, label) {
  assert.ok(caret && caret.rect, `${label}: no caret rect`);
  const height = caret.rect.bottom - caret.rect.top;
  assert.ok(height > 0, `${label}: caret height ${height}, rect ${JSON.stringify(caret.rect)}`);
  assert.equal(caret.rect.x === 0 && caret.rect.top === 0 && caret.rect.bottom === 0, false, `${label}: caret rect is the origin box`);
}

async function lineHolding(page, caret, label) {
  const y = (caret.rect.top + caret.rect.bottom) / 2;
  const lines = await page.eval(`[...document.querySelectorAll("#editor .md-line")].map((el) => {
    const r = el.getBoundingClientRect();
    return { text: el.textContent, top: r.top, bottom: r.bottom, height: r.height };
  })`);
  const line = lines.find((item) => item.height > 0 && y >= item.top - 1 && y <= item.bottom + 1);
  assert.ok(line, `${label}: no drawn line holds the caret at y ${y.toFixed(1)}`);
  return line;
}

// Every blank is a caret stop, and the caret there is drawn on a line of its own
// height (R7). The raw heading draws its hashes, so ← steps through them (R1).
test("with vim keys off, ↓, ↑, and ← around a heading stop on the blank beside it, and every stop is drawn", async (t) => {
  const { page } = await setup(t, false);
  const head = TEXT.indexOf("Head");
  const blankBefore = TEXT.indexOf("\n\n") + 1;
  const blankAfter = TEXT.indexOf("\n\n", head) + 1;
  const step = async (key, label) => {
    await page.key(key);
    await page.quiet();
    const caret = await page.caret();
    assertDrawn(caret, label);
    assert.equal(caret.anchor, caret.focus, `${label}: the caret is not collapsed`);
    return caret;
  };
  await place(page, head);
  let caret = await step("↓", "down after the heading");
  assert.equal(caret.focus, blankAfter, "↓ from the heading did not stop on the blank under it");
  caret = await step("↓", "down onto next");
  assert.equal(lineOf(TEXT, caret.focus).text, "next");
  assert.match((await lineHolding(page, caret, "down onto next")).text, /next/);
  caret = await step("↑", "up onto the blank under the heading");
  assert.equal(caret.focus, blankAfter);
  caret = await step("↑", "up onto the heading");
  assert.match((await lineHolding(page, caret, "up onto the heading")).text, /Head/);
  caret = await step("↑", "up onto the blank above the heading");
  assert.equal(caret.focus, blankBefore);
  caret = await step("↑", "up onto the paragraph");
  assert.equal(lineOf(TEXT, caret.focus).text, "para");
  assert.match((await lineHolding(page, caret, "up onto the paragraph")).text, /para/);

  await place(page, head);
  for (const want of [head - 1, head - 2, blankBefore, blankBefore - 1]) {
    caret = await step("←", `left to ${want}`);
    assert.equal(caret.focus, want, `← put the caret at ${caret.focus}, not ${want}`);
  }
  assert.match((await lineHolding(page, caret, "left onto the paragraph")).text, /para/);
});

test("with vim keys off, in a code fence ↑, Home, and End stay on the opener, ← from the first code line goes to the opener, and ↓ from the last goes to the closer, each drawn on that line", async (t) => {
  const { page } = await setup(t, false);
  const opener = TEXT.indexOf("```js");
  const openBreak = opener + "```js".length;
  const fn = TEXT.indexOf("function");
  const brace = TEXT.indexOf("}");
  const braceBreak = brace + 1;
  const closer = TEXT.lastIndexOf("```");
  assert.equal(TEXT[openBreak], "\n");
  assert.equal(TEXT[braceBreak], "\n");

  await place(page, fn);
  await page.key("↑");
  await page.quiet();
  let caret = await page.caret();
  assertDrawn(caret, "up onto the opener");
  assert.equal(lineOf(TEXT, caret.focus).text, "```js");
  assert.match((await lineHolding(page, caret, "up onto the opener")).text, /```js/);

  await page.key("Home");
  await page.quiet();
  caret = await page.caret();
  assertDrawn(caret, "home on the opener");
  assert.equal(lineOf(TEXT, caret.focus).text, "```js");
  assert.match((await lineHolding(page, caret, "home on the opener")).text, /```js/);

  await page.key("End");
  await page.quiet();
  caret = await page.caret();
  assertDrawn(caret, "end on the opener");
  assert.notEqual(caret.focus, fn);
  assert.ok(caret.focus <= openBreak, `end left the opener at ${caret.focus}`);
  assert.match((await lineHolding(page, caret, "end on the opener")).text, /```js/);

  await place(page, fn);
  await page.key("←");
  await page.quiet();
  caret = await page.caret();
  assertDrawn(caret, "left off the function line");
  assert.equal(lineOf(TEXT, caret.focus).text, "```js");
  assert.match((await lineHolding(page, caret, "left off the function line")).text, /```js/);

  await place(page, brace);
  await page.key("↓");
  await page.quiet();
  caret = await page.caret();
  assertDrawn(caret, "down off the last code line");
  assert.notEqual(caret.focus, braceBreak);
  assert.equal(lineOf(TEXT, caret.focus).text, "```");
  assert.ok(caret.focus >= closer);
  assert.match((await lineHolding(page, caret, "down off the last code line")).text, /```/);
});

test("with vim keys on, ↓ and ↑ in Normal skip the blank under a heading, and ← at the start of a code line stays there", async (t) => {
  const { page } = await setup(t, true);
  const head = TEXT.indexOf("Head");
  const blankAfter = TEXT.indexOf("\n\n", head);
  const fn = TEXT.indexOf("function");
  await place(page, head);
  await page.key("Escape");
  await page.quiet();
  await page.key("↓");
  await page.quiet();
  let caret = await page.caret();
  assertDrawn(caret, "vim down after the heading");
  assert.notEqual(caret.focus, blankAfter + 1);
  assert.equal(lineOf(TEXT, caret.focus).text, "next");
  assert.match((await lineHolding(page, caret, "vim down after the heading")).text, /next/);

  await place(page, TEXT.indexOf("next"));
  await page.key("Escape");
  await page.quiet();
  await page.key("↑");
  await page.quiet();
  caret = await page.caret();
  assertDrawn(caret, "vim up onto the heading");
  assert.notEqual(caret.focus, blankAfter + 1);
  assert.match(lineOf(TEXT, caret.focus).text, /Head/);
  assert.match((await lineHolding(page, caret, "vim up onto the heading")).text, /Head/);

  await place(page, fn);
  await page.key("Escape");
  await page.quiet();
  await page.key("←");
  await page.quiet();
  caret = await page.caret();
  assert.equal(caret.focus, fn);
  assertDrawn(caret, "vim left on the function letter");
  assert.match((await lineHolding(page, caret, "vim left on the function letter")).text, /function/);
});
