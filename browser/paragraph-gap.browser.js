import test from "node:test";
import assert from "node:assert/strict";
import { REPO, USER, cli, launchBrowser, Page, startHub } from "./harness.js";

// In formatted text the blank line between two paragraphs is padding while the caret is elsewhere
// (R7). The caret can stand on it, as on any line: ↓ from one paragraph stops on it, and the next
// ↓ goes on. Enter at the end of a paragraph writes one newline (R24), and the caret's line is
// drawn directly under the paragraph's last line, where a letter typed there lands (R11, R99).
// The cells check bytes and offsets; this file checks the drawing. Every action is a real key or
// mouse event.

const TOGGLE = "#editor button.md-view-toggle";

async function setup(t, docs) {
  const hub = await startHub();
  let browser;
  t.after(async () => {
    if (browser) await browser.close();
    await hub.close();
  });
  for (const [name, text] of Object.entries(docs)) await hub.create(name, text);
  browser = await launchBrowser();
  const page = new Page(browser.session, hub.port);
  await page.init();
  await page.login();
  return { hub, page };
}

async function open(page, file, offset) {
  await page.open(file);
  await page.quiet();
  assert.ok(await page.clickOffset(offset), `no point for offset ${offset}`);
  await page.quiet();
}

async function bytes(hub, file) {
  const out = await cli(hub.port, ["--user", USER, "--repo", REPO, "show", file]);
  assert.equal(out.code, 0, out.stderr);
  return out.stdout;
}

// Each drawn line of the editor, top to bottom, with its text and box.
const lines = (page) => page.eval(`[...document.querySelectorAll("#editor .md-line")].map((el) => {
  const r = el.getBoundingClientRect();
  return { text: el.textContent, top: r.top, bottom: r.bottom, height: r.height };
})`);

const lineOf = (all, text) => {
  const found = all.find((l) => l.text === text);
  assert.ok(found, `no line ${JSON.stringify(text)} in ${JSON.stringify(all.map((l) => l.text))}`);
  return found;
};

const middle = (box) => (box.top + box.bottom) / 2;

// The caret as drawn, and the line that holds it.
async function caretAndLine(page) {
  const caret = await page.caret();
  assert.ok(caret.rect, "the caret is not drawn");
  const y = middle(caret.rect);
  const line = (await lines(page)).find((l) => l.height > 0 && y >= l.top && y <= l.bottom);
  assert.ok(line, `no drawn line holds the caret at y ${y.toFixed(1)}`);
  return { caret, y, line };
}

// Lines with height between two y values: what the eye sees as empty lines in a gap.
const between = (all, top, bottom) => all.filter((l) => l.height > 1 && l.top >= top - 1 && l.bottom <= bottom + 1);

// The caret's line is drawn directly under the line of glyph `at`: one line lower, with no empty
// line between.
async function caretUnder(page, at, where) {
  const { caret, y } = await caretAndLine(page);
  const glyph = await page.eval(`window.__qaGlyph(${at})`);
  assert.ok(glyph, `${where}: the glyph at ${at} is not drawn`);
  const step = y - middle(glyph);
  const height = glyph.bottom - glyph.top;
  assert.ok(step > height * 0.5 && step < height * 1.6, `${where}: the caret is drawn at y ${y.toFixed(1)}, not on the line directly under the glyph at ${at}, at y ${middle(glyph).toFixed(1)}`);
  return { caret, y };
}

test("Enter at the end of a paragraph writes one newline, and the caret's line is drawn directly under it (R24)", async (t) => {
  const { hub, page } = await setup(t, { "a.md": "hello\n" });
  await open(page, "a.md", 5);
  await page.key("Enter");
  await page.quiet();
  assert.equal(await bytes(hub, "a.md"), "hello\n\n", "Enter at the end of a paragraph writes one newline (R24)");
  const { caret } = await caretUnder(page, 4, "after Enter");
  assert.equal(caret.focus, 6, "the caret is not on the line after hello");
});

// A ticket's body is stored without a final newline, so Enter at the end of a ticket's text is
// Enter at the end of a file that does not end in a newline.
async function enterAtEnd(t, where) {
  const { hub, page } = await setup(t, { "a.md": "hello" });
  let rel = "a.md";
  if (where === "ticket") {
    const made = await cli(hub.port, ["--user", USER, "--repo", REPO, "ticket", "create", "--title", "T"], "hello");
    assert.equal(made.code, 0, made.stderr);
    rel = `tickets/${made.stdout.trim().split("\n")[0]}.md`;
    await page.session.send("Page.navigate", { url: `http://127.0.0.1:${page.port}/?load=2#${REPO}/ticket/${encodeURIComponent(rel.slice(8, -3))}` });
    await page.until(() => page.eval(`[...document.querySelectorAll("#editor .md-line")].some((l) => l.textContent === "hello")`), "the ticket's text");
    await page.quiet();
    assert.ok(await page.clickOffset(5), "no point for offset 5");
    await page.quiet();
  } else {
    await open(page, "a.md", 5);
  }
  await page.key("Enter");
  await page.quiet();
  assert.equal(await bytes(hub, rel), "hello\n", "Enter at the end writes one newline (R24)");
  const { caret, y } = await caretUnder(page, 4, where);
  await page.key("w");
  await page.quiet();
  assert.equal(await bytes(hub, rel), "hello\nw", `${where}: the letter is not written alone (R11)`);
  const glyph = await page.eval(`window.__qaGlyph(6)`);
  assert.ok(glyph && Math.abs(middle(glyph) - y) <= 2, `${where}: the w is drawn at y ${glyph ? middle(glyph).toFixed(1) : "?"}, but the caret was drawn at y ${y.toFixed(1)} (R99)`);
  assert.ok(Math.abs(glyph.left - caret.rect.x) <= 2, `${where}: the w is drawn at x ${glyph.left.toFixed(1)}, but the caret was drawn at x ${caret.rect.x.toFixed(1)} (R99)`);
}

test("Enter at the end of a file with no final newline: the caret's line is directly under the paragraph, and a letter stays there", async (t) => {
  await enterAtEnd(t, "document");
});

test("Enter at the end of a ticket's text: the caret's line is directly under the paragraph, and a letter stays there", async (t) => {
  await enterAtEnd(t, "ticket");
});

test("a letter typed after Enter is drawn where the caret was, and hello does not move", async (t) => {
  const { hub, page } = await setup(t, { "a.md": "hello\n" });
  await open(page, "a.md", 5);
  await page.key("Enter");
  await page.quiet();
  const before = await caretUnder(page, 4, "after Enter");
  const helloBefore = await page.eval(`window.__qaGlyph(0)`);
  await page.key("w");
  await page.quiet();
  assert.equal(await bytes(hub, "a.md"), "hello\nw\n", "the letter is not written alone (R11)");
  const glyph = await page.eval(`window.__qaGlyph(6)`);
  assert.ok(glyph, "the w is not drawn");
  assert.ok(Math.abs(middle(glyph) - before.y) <= 2, `the w is drawn at y ${middle(glyph).toFixed(1)}, but the caret was drawn at y ${before.y.toFixed(1)} (R99)`);
  assert.ok(Math.abs(glyph.left - before.caret.rect.x) <= 2, `the w is drawn at x ${glyph.left.toFixed(1)}, but the caret was drawn at x ${before.caret.rect.x.toFixed(1)} (R99)`);
  const helloAfter = await page.eval(`window.__qaGlyph(0)`);
  assert.ok(Math.abs(helloAfter.top - helloBefore.top) <= 1, `hello moved from y ${helloBefore.top.toFixed(1)} to ${helloAfter.top.toFixed(1)}`);
});

test("between two paragraphs the blank line takes no height, with the caret in either one", async (t) => {
  const { page } = await setup(t, { "a.md": "hello\n\nnext\n" });
  for (const offset of [2, 9]) {
    await open(page, "a.md", offset);
    const all = await lines(page);
    const hello = lineOf(all, "hello");
    const next = lineOf(all, "next");
    const extra = between(all, hello.bottom, next.top);
    assert.deepEqual(extra.map((l) => ({ text: l.text, top: +l.top.toFixed(1), height: +l.height.toFixed(1) })), [], `caret at ${offset}: an empty line is drawn between the paragraphs`);
    assert.ok(Math.abs(next.top - hello.bottom) <= 1, `caret at ${offset}: next starts at y ${next.top.toFixed(1)}, not where hello's line ends, ${hello.bottom.toFixed(1)}`);
    assert.ok(hello.height > next.height || offset === 9, `caret at ${offset}: hello's last line has no padding (${hello.height.toFixed(1)} px)`);
  }
});

test("Enter, then one Backspace, gives back hello with the caret drawn at its end (R18)", async (t) => {
  const { hub, page } = await setup(t, { "a.md": "hello\n" });
  await open(page, "a.md", 5);
  await page.key("Enter");
  await page.quiet();
  await page.key("Backspace");
  await page.quiet();
  assert.equal(await bytes(hub, "a.md"), "hello\n", "one Backspace did not take back everything Enter wrote");
  const { caret, y } = await caretAndLine(page);
  assert.equal(caret.focus, 5, "the caret is not at the end of hello");
  const o = await page.eval(`window.__qaGlyph(4)`);
  assert.ok(Math.abs(caret.rect.x - o.right) <= 2 && Math.abs(y - middle(o)) <= 2, `the caret is drawn at x ${caret.rect.x.toFixed(1)} y ${y.toFixed(1)}, not after the o of hello at x ${o.right.toFixed(1)} y ${middle(o).toFixed(1)}`);
});

test("the caret stops on the blank line between two paragraphs, drawn directly under the first, and the next step leaves it (R7)", async (t) => {
  const { page } = await setup(t, { "a.md": "hello\n\nnext\n" });
  // hello is 0 to 5, the blank line is 6, and next is 7 to 11.
  const moves = [
    ["→ from the end of hello", 5, "→", [6, 6]],
    ["← from the start of next", 7, "←", [6, 6]],
    ["↓ from hello", 2, "↓", [6, 6]],
    ["↑ from next", 9, "↑", [6, 6]],
  ];
  for (const [what, offset, key, [low, high]] of moves) {
    await open(page, "a.md", offset);
    assert.equal((await page.caret()).focus, offset, `${what}: the click did not put the caret at ${offset}`);
    await page.key(key);
    await page.quiet();
    const caret = await page.caret();
    assert.equal(caret.anchor, caret.focus, `${what}: the caret is not collapsed`);
    assert.ok(caret.focus >= low && caret.focus <= high, `${what}: the caret is at ${caret.focus}, not ${low === high ? low : `on the line ${low} to ${high}`}`);
    await caretUnder(page, 4, what);
  }
  await open(page, "a.md", 2);
  await page.key("↓");
  await page.quiet();
  await page.key("↓");
  await page.quiet();
  let caret = await page.caret();
  assert.ok(caret.focus >= 7 && caret.focus <= 11, `the second ↓ from hello put the caret at ${caret.focus}, not on next`);
  await open(page, "a.md", 9);
  await page.key("↑");
  await page.quiet();
  await page.key("↑");
  await page.quiet();
  caret = await page.caret();
  assert.ok(caret.focus >= 0 && caret.focus <= 5, `the second ↑ from next put the caret at ${caret.focus}, not on hello`);
  // A click in the gap: in hello's padding, under its text, is on hello's last line (R80).
  await open(page, "a.md", 0);
  const hello = lineOf(await lines(page), "hello");
  const glyph = await page.eval(`window.__qaGlyph(2)`);
  await page.click(glyph.left + 1, hello.bottom - 3);
  await page.quiet();
  const clicked = await page.caret();
  assert.equal(clicked.focus, 2, `a click in hello's padding under its third letter put the caret at ${clicked.focus}`);
  assert.equal(clicked.anchor, 2);
});

// The blank line that keeps a paragraph out of a list item or a quote is padding while the caret
// is elsewhere, and a caret stop (R7). A letter typed on it continues the item or the quote, so
// the caret there is drawn at the item's text or beside the quote's bar (R11, R99).
for (const [label, body, kind] of [
  ["a list item", "- a\n\nnext\n", "md-li"],
  ["a quote", "> a\n\nnext\n", "md-quote"],
]) {
  test(`between ${label} and a paragraph the blank line takes no height, ↓ and ↑ stop on it, and the caret there is drawn where a letter lands`, async (t) => {
    const { hub, page } = await setup(t, { "a.md": body });
    // The text of the item or the quote is 2 to 3, the blank line is 4, and next is 5 to 9.
    const BLANK = 4;
    const hasKind = (line, name) => line.kind.split(/\s+/).includes(name);
    const drawn = () => page.eval(`[...document.querySelectorAll("#editor .md-line")].map((line) => {
      const r = line.getBoundingClientRect();
      return { kind: line.className, text: line.textContent, top: r.top, bottom: r.bottom, height: r.height };
    })`);
    const apart = async (where) => {
      assert.equal(await bytes(hub, "a.md"), body, `${where}: the file changed`);
      const all = await drawn();
      const block = all.find((line) => hasKind(line, kind) && line.text.includes("a") && !line.text.includes("next"));
      const next = all.find((line) => line.text === "next");
      assert.ok(block && next, `${where}: the two blocks are not drawn apart: ${JSON.stringify(all.map((line) => line.text))}`);
      assert.ok(!hasKind(next, kind), `${where}: next is drawn as part of ${label}: ${next.kind}`);
      assert.deepEqual(between(all, block.bottom, next.top).map((line) => line.text), [], `${where}: an empty line is drawn between the blocks`);
      return { block, next };
    };
    await open(page, "a.md", 2);
    await apart("with the caret in the first block");
    await page.key("↓");
    await page.quiet();
    let caret = await page.caret();
    assert.ok(caret.focus === BLANK && caret.anchor === caret.focus, `↓ from ${label} put the caret at ${caret.focus}, not on the blank line`);
    const a = await page.eval(`window.__qaGlyph(2)`);
    const under = await caretUnder(page, 2, `the caret on the blank under ${label}`);
    assert.ok(Math.abs(under.caret.rect.x - a.left) <= 2, `the caret on the blank is drawn at x ${under.caret.rect.x.toFixed(1)}, not at the text of ${label}, x ${a.left.toFixed(1)} (R99)`);
    await page.key("↓");
    await page.quiet();
    caret = await page.caret();
    assert.ok(caret.focus >= 5 && caret.focus <= 9 && caret.anchor === caret.focus, `the second ↓ from ${label} put the caret at ${caret.focus}, not on next`);
    await open(page, "a.md", 5);
    await page.key("↑");
    await page.quiet();
    caret = await page.caret();
    assert.ok(caret.focus === BLANK && caret.anchor === caret.focus, `↑ from next put the caret at ${caret.focus}, not on the blank line`);
    await page.key("↑");
    await page.quiet();
    caret = await page.caret();
    assert.ok(caret.focus >= 0 && caret.focus <= 3 && caret.anchor === caret.focus, `the second ↑ from next put the caret at ${caret.focus}, not on ${label}`);
    // A click in the first block's padding, above the blank's edge, is on that block's line (R80).
    // The blank has no height, so a press on its 2px edge is the blank.
    const { block } = await apart("with the caret back in the first block");
    const glyph = await page.eval(`window.__qaGlyph(2)`);
    await page.click(glyph.left + 1, block.bottom - 3);
    await page.quiet();
    caret = await page.caret();
    assert.ok(caret.focus >= 0 && caret.focus <= 3, `a click in the padding of ${label} put the caret at ${caret.focus}, not on its line`);
    const { block: again } = await apart("after the click");
    await page.click(glyph.left + 1, again.bottom);
    await page.quiet();
    caret = await page.caret();
    assert.equal(caret.focus, BLANK, `a click on the blank's edge put the caret at ${caret.focus}, not on the blank`);
  });
}

test("Enter writes one newline, ← from the caret's line goes to the end of hello, and → comes back", async (t) => {
  const { page } = await setup(t, { "a.md": "hello\n" });
  await open(page, "a.md", 5);
  await page.key("Enter");
  await page.quiet();
  assert.equal((await page.caret()).focus, 6, "Enter did not put the caret on the line after hello");
  await page.key("←");
  await page.quiet();
  assert.equal((await page.caret()).focus, 5, "← from the caret's line did not go to the end of hello");
  await page.key("→");
  await page.quiet();
  assert.equal((await page.caret()).focus, 6, "→ from the end of hello did not go to the caret's line");
});

test("the raw view still draws the blank line as a line (R107)", async (t) => {
  const { page } = await setup(t, { "a.md": "hello\n\nnext\n" });
  await open(page, "a.md", 2);
  await page.until(() => page.eval(`!!document.querySelector(${JSON.stringify(TOGGLE)})`), "the raw view toggle");
  const pt = await page.eval(`(() => { const r = document.querySelector(${JSON.stringify(TOGGLE)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await page.click(pt.x, pt.y);
  await page.until(() => page.eval(`document.getElementById("editor").classList.contains("md-source")`), "the raw view");
  await page.quiet();
  const all = await lines(page);
  const hello = lineOf(all, "hello");
  const next = lineOf(all, "next");
  const blank = between(all, hello.bottom, next.top);
  assert.equal(blank.length, 1, `the raw view does not draw the blank line as one line: ${JSON.stringify(all)}`);
  assert.equal(blank[0].text.trim(), "", "the line between is not empty");
});
