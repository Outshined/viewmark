import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "./harness.js";

// A newline inside a paragraph is drawn as a space in rendered text, and the
// raw block draws it as the end of a line (R1, R31). Each Backspace deletes one
// character (R18): Backspace of the only character on the second line deletes
// that character and leaves the newline, and the next letter goes on that line.

function caretBrief(caret) {
  if (!caret) return null;
  return { focus: caret.focus, anchor: caret.anchor, path: caret.focusPath };
}

async function setup(t, text) {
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
  return { hub, page, file };
}

test("vim insert Backspace of the last letter on a joined line between paragraphs deletes that letter alone", async (t) => {
  const text = "Before.\n\nhello\nworld\n\nAfter.\n";
  const { hub, page, file } = await setup(t, text);
  assert.ok(await page.clickOffset(text.indexOf("world") + 4), "no point on d");
  await page.quiet();
  await page.key("Escape");
  await page.key("a");
  await page.quiet();
  for (let n = 0; n < 4; n += 1) {
    await page.key("Backspace");
    await page.quiet();
  }
  const left = await hub.show(file);
  const caret = await page.caret();
  assert.equal(left.text, "Before.\n\nhello\nw\n\nAfter.\n", JSON.stringify({ focus: caret && caret.focus, anchor: caret && caret.anchor, path: caret && caret.focusPath }));
  await page.key("Backspace");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "Before.\n\nhello\n\n\nAfter.\n");
  await page.key("x");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "Before.\n\nhello\nx\n\nAfter.\n");
});

test("vim A then Backspace deletes only the trailing space between paragraphs", async (t) => {
  const text = "Before.\n\nhello \n\nAfter.\n";
  const { hub, page, file } = await setup(t, text);
  assert.ok(await page.clickOffset(text.indexOf("hello")), "no point on h");
  await page.quiet();
  await page.key("Escape");
  await page.key("A");
  await page.quiet();
  const before = await page.caret();
  await page.key("Backspace");
  await page.quiet();
  const left = await hub.show(file);
  const caret = await page.caret();
  assert.equal(left.text, "Before.\n\nhello\n\nAfter.\n", JSON.stringify({ before: caretBrief(before), after: caretBrief(caret) }));
});

test("vim insert Backspace of a typed trailing space between paragraphs deletes only that space", async (t) => {
  const text = "Before.\n\nhello\n\nAfter.\n";
  const { hub, page, file } = await setup(t, text);
  assert.ok(await page.clickOffset(text.indexOf("hello")), "no point on h");
  await page.quiet();
  await page.key("Escape");
  await page.key("A");
  await page.quiet();
  await page.key(" ");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "Before.\n\nhello \n\nAfter.\n");
  const before = await page.caret();
  await page.key("Backspace");
  await page.quiet();
  const left = await hub.show(file);
  const caret = await page.caret();
  assert.equal(left.text, text, JSON.stringify({ before: caretBrief(before), after: caretBrief(caret) }));
});

test("vim insert Backspace of the last word between paragraphs keeps the space", async (t) => {
  const text = "Before.\n\nhello world\n\nAfter.\n";
  const { hub, page, file } = await setup(t, text);
  assert.ok(await page.clickOffset(text.indexOf("world") + 4), "no point on d");
  await page.quiet();
  await page.key("Escape");
  await page.key("a");
  await page.quiet();
  for (let n = 0; n < 5; n += 1) {
    await page.key("Backspace");
    await page.quiet();
  }
  const left = await hub.show(file);
  const caret = await page.caret();
  assert.equal(left.text, "Before.\n\nhello \n\nAfter.\n", JSON.stringify({ focus: caret && caret.focus, anchor: caret && caret.anchor, path: caret && caret.focusPath }));
});

test("vim insert Backspace of the first letter on the next visual line keeps the space", async (t) => {
  const words = "amber birch cedar drift ".repeat(12).trim();
  const text = `Before.\n\n${words}\n\nAfter.\n`;
  const { hub, page, file } = await setup(t, text);
  const spot = await page.eval(`(() => {
    let prev = null;
    const hits = [];
    for (let i = 0; i < ${text.length}; i += 1) {
      const g = window.__qaGlyph(i);
      if (!g) continue;
      if (prev && g.top > prev.top + 2) hits.push(i);
      prev = g;
    }
    return hits;
  })()`);
  assert.ok(Array.isArray(spot) && spot.length > 0, "the middle paragraph did not wrap");
  let at = -1;
  for (const i of spot) {
    if (text[i - 1] === " ") { at = i; break; }
  }
  assert.ok(at > 0, `no visual line starts after a space: ${JSON.stringify(spot.slice(0, 8))} ${JSON.stringify(text.slice(Math.max(0, (spot[0] || 0) - 8), (spot[0] || 0) + 8))}`);
  assert.ok(await page.clickOffset(at), "no point on the wrapped letter");
  await page.quiet();
  await page.key("Escape");
  await page.key("a");
  await page.quiet();
  await page.key("Backspace");
  await page.quiet();
  const left = (await hub.show(file)).text;
  const expected = text.slice(0, at) + text.slice(at + 1);
  assert.equal(left, expected, JSON.stringify({ at, around: text.slice(at - 6, at + 6), leftAround: left.slice(at - 8, at + 8) }));
});

async function traceKeys(page, hub, file, keys) {
  const trace = [];
  for (const key of keys) {
    await page.key(key);
    await page.quiet();
    const shown = await hub.show(file);
    const caret = await page.caret();
    trace.push({ key, text: shown.text, focus: caret && caret.focus, anchor: caret && caret.anchor });
  }
  return trace;
}

test("typing at the end of a line between paragraphs keeps each space", async (t) => {
  const text = "Before.\n\nhello\n\nAfter.\n";
  const { hub, page, file } = await setup(t, text);
  assert.ok(await page.clickOffset(text.indexOf("hello")), "no point on h");
  await page.quiet();
  await page.key("Escape");
  await page.key("A");
  await page.quiet();
  const typed = await traceKeys(page, hub, file, [" ", "w", "o", "r", "l", "d"]);
  const deleted = await traceKeys(page, hub, file, ["Backspace", "Backspace", "Backspace", "Backspace", "Backspace", "Backspace"]);
  const expectTyped = [
    "Before.\n\nhello \n\nAfter.\n",
    "Before.\n\nhello w\n\nAfter.\n",
    "Before.\n\nhello wo\n\nAfter.\n",
    "Before.\n\nhello wor\n\nAfter.\n",
    "Before.\n\nhello worl\n\nAfter.\n",
    "Before.\n\nhello world\n\nAfter.\n",
  ];
  const expectDeleted = [
    "Before.\n\nhello worl\n\nAfter.\n",
    "Before.\n\nhello wor\n\nAfter.\n",
    "Before.\n\nhello wo\n\nAfter.\n",
    "Before.\n\nhello w\n\nAfter.\n",
    "Before.\n\nhello \n\nAfter.\n",
    "Before.\n\nhello\n\nAfter.\n",
  ];
  assert.deepEqual(typed.map((step) => step.text), expectTyped, JSON.stringify(typed));
  assert.deepEqual(deleted.map((step) => step.text), expectDeleted, JSON.stringify(deleted));
});

test("Backspace while typing at the end of a wrapped line deletes one character", async (t) => {
  const text = "Before.\n\nhello\n\nAfter.\n";
  const { hub, page, file } = await setup(t, text);
  assert.ok(await page.clickOffset(text.indexOf("hello")), "no point on h");
  await page.quiet();
  await page.key("Escape");
  await page.key("A");
  await page.quiet();
  const topOf = async () => {
    const caret = await page.caret();
    const at = caret && caret.focus;
    if (!Number.isInteger(at) || at <= 0) return null;
    return page.eval(`(() => { const g = window.__qaGlyph(${at - 1}); return g ? g.top : null; })()`);
  };
  const startTop = await topOf();
  assert.equal(typeof startTop, "number", "no glyph at the caret");
  let wrapped = false;
  for (let n = 0; n < 40 && !wrapped; n += 1) {
    for (const key of [" ", "w", "o", "r", "d"]) {
      await page.key(key);
      await page.quiet();
    }
    const top = await topOf();
    wrapped = typeof top === "number" && top > startTop + 2;
  }
  assert.equal(wrapped, true, "typing never reached the next visual line");
  const before = (await hub.show(file)).text;
  const caretBefore = await page.caret();
  await page.key("Z");
  await page.quiet();
  const withZ = (await hub.show(file)).text;
  await page.key("Backspace");
  await page.quiet();
  const after = (await hub.show(file)).text;
  const caret = await page.caret();
  assert.equal(withZ, before.slice(0, caretBefore.focus) + "Z" + before.slice(caretBefore.focus), JSON.stringify({ before, withZ, focus: caretBefore.focus }));
  assert.equal(after, before, JSON.stringify({ before, withZ, after, focus: caret && caret.focus }));
});

test("Backspace of a letter typed after two spaces at the end of a line deletes only that letter", async (t) => {
  const text = "Before.\n\nhello\n\nAfter.\n";
  const { hub, page, file } = await setup(t, text);
  assert.ok(await page.clickOffset(text.indexOf("hello")), "no point on h");
  await page.quiet();
  await page.key("Escape");
  await page.key("A");
  await page.quiet();
  for (const key of [".", " ", " ", "w"]) {
    await page.key(key);
    await page.quiet();
  }
  const lines = () => page.eval(`(() => [...document.querySelectorAll(".md-line")].map((line) => line.textContent))()`);
  await page.key("Backspace");
  await page.quiet();
  const once = await hub.show(file);
  const caret = await page.caret();
  const drawn = await lines();
  assert.equal(once.text, "Before.\n\nhello.  \n\nAfter.\n", JSON.stringify({ focus: caret && caret.focus, drawn }));
  assert.equal(caret && caret.focus, "Before.\n\nhello.  ".length, JSON.stringify({ focus: caret && caret.focus, drawn }));
  assert.ok(drawn.some((line) => line.includes("hello.  ")), JSON.stringify(drawn));
  await page.key("Backspace");
  await page.quiet();
  const twice = await hub.show(file);
  const caret2 = await page.caret();
  assert.equal(twice.text, "Before.\n\nhello. \n\nAfter.\n", JSON.stringify({ focus: caret2 && caret2.focus, drawn: await lines() }));
  await page.key(" ");
  await page.quiet();
  await page.key(" ");
  await page.quiet();
  await page.key(" ");
  await page.quiet();
  await page.key("Backspace");
  await page.quiet();
  const third = await hub.show(file);
  const caret3 = await page.caret();
  const drawn3 = await lines();
  assert.equal(third.text, "Before.\n\nhello.   \n\nAfter.\n", JSON.stringify({ focus: caret3 && caret3.focus, drawn: drawn3 }));
  assert.equal(caret3 && caret3.focus, "Before.\n\nhello.   ".length, JSON.stringify({ focus: caret3 && caret3.focus, drawn: drawn3 }));
  assert.ok(drawn3.some((line) => line.includes("hello.   ")), JSON.stringify(drawn3));
});

test("a fast Backspace while typing at the end of a line deletes one character", async (t) => {
  const text = "Before.\n\nhello\n\nAfter.\n";
  const { hub, page, file } = await setup(t, text);
  assert.ok(await page.clickOffset(text.indexOf("hello")), "no point on h");
  await page.quiet();
  await page.key("Escape");
  await page.key("A");
  await page.quiet();
  await page.key(" ");
  await page.key("w");
  await page.key("Backspace");
  await page.quiet();
  const left = await hub.show(file);
  const caret = await page.caret();
  assert.equal(left.text, "Before.\n\nhello \n\nAfter.\n", JSON.stringify({ focus: caret && caret.focus, anchor: caret && caret.anchor }));
  await page.key("Backspace");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "Before.\n\nhello\n\nAfter.\n");
});

test("vim insert Backspace of the last letter on a joined line deletes that letter alone", async (t) => {
  const { hub, page, file } = await setup(t, "hello\nworld\n");
  assert.ok(await page.clickOffset(10), "no point on d");
  await page.quiet();
  await page.key("Escape");
  await page.key("a");
  await page.quiet();
  for (let n = 0; n < 4; n += 1) {
    await page.key("Backspace");
    await page.quiet();
  }
  assert.equal((await hub.show(file)).text, "hello\nw\n");
  await page.key("Backspace");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "hello\n\n");
  await page.key("x");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "hello\nx\n");
});
