import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "./harness.js";

// A newline inside a paragraph is drawn as a space. Backspace of the only
// character on that joined line leaves the space, and the next letter stays
// on the paragraph.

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

test("vim insert Backspace of the last letter on a joined line between paragraphs keeps the space", async (t) => {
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
  assert.equal((await hub.show(file)).text, "Before.\n\nhello \n\nAfter.\n");
  await page.key("x");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "Before.\n\nhello x\n\nAfter.\n");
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

test("vim insert Backspace of the last letter on a joined line keeps the space", async (t) => {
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
  assert.equal((await hub.show(file)).text, "hello \n");
  await page.key("x");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "hello x\n");
});
