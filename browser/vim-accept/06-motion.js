import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "../harness.js";

// The flag is read once, when the editor is created. A later write does not turn keys on.
const FILE = "a.md";
const VIM = "viewmark.vim";
const LONG = ("alpha beta gamma delta ".repeat(15)) + "end";
const FOCUS = "‸";
const ANCHOR = "«";

const CTRL_N = { key: "n", mods: ["Ctrl"] };
const CTRL_P = { key: "p", mods: ["Ctrl"] };
const CTRL_SPACE = { key: " ", mods: ["Ctrl"] };
const CTRL_BACKSPACE = { key: "Backspace", mods: ["Ctrl"] };
const SHIFT_SPACE = { key: " ", mods: ["Shift"] };
const SHIFT_BACKSPACE = { key: "Backspace", mods: ["Shift"] };

function marked(text) {
  let doc = "";
  let focus = null;
  let anchor = null;
  for (const ch of text) {
    if (ch === FOCUS) focus = doc.length;
    else if (ch === ANCHOR) anchor = doc.length;
    else doc += ch;
  }
  if (focus == null) throw new Error(`missing caret in ${JSON.stringify(text)}`);
  if (anchor == null) anchor = focus;
  return { doc, focus, anchor };
}

function shown(doc, focus, anchor = focus) {
  const text = typeof doc === "string" ? doc : "";
  if (!Number.isInteger(focus)) return `focus ${focus} anchor ${anchor} text ${JSON.stringify(text)}`;
  const mark = Number.isInteger(anchor) ? anchor : focus;
  let out = "";
  for (let i = 0; i <= text.length; i += 1) {
    if (mark !== focus && i === mark) out += ANCHOR;
    if (i === focus) out += FOCUS;
    if (i < text.length) out += text[i];
  }
  return out;
}

function vimStatus(page) {
  return page.eval(`document.querySelector(".md-vim-status").textContent`);
}

// One browser per test. The setup script turns Vim keys on at every page load.
async function setup(t, docs) {
  const files = typeof docs === "string" ? { [FILE]: docs } : docs;
  const hub = await startHub();
  let browser;
  t.after(async () => {
    if (browser) await browser.close();
    await hub.close();
  });
  for (const [name, text] of Object.entries(files)) await hub.create(name, text);
  browser = await launchBrowser();
  const page = new Page(browser.session, hub.port);
  await page.init();
  await page.session.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem(${JSON.stringify(VIM)}, "1");`,
  });
  await page.login();
  await page.open(FILE);
  assert.equal(await page.eval(`localStorage.getItem(${JSON.stringify(VIM)})`), "1");
  assert.equal(await vimStatus(page), "N");
  return { hub, page };
}

const MENU_OPEN = `(() => {
  const el = document.querySelector(".md-app-menu-panel");
  return !!el && !el.hidden && el.getClientRects().length > 0;
})()`;

// Unchecks Vim keys in the page menu, as a person does, so the same page shows what the keys
// do with them off. The next page load turns them on again.
async function vimKeysOff(page) {
  if (!(await page.eval(MENU_OPEN))) {
    const button = await page.eval(`(() => {
      const el = document.querySelector("button.md-app-menu");
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    })()`);
    assert.ok(button, "page menu button");
    await page.click(button.x, button.y);
    await page.until(() => page.eval(MENU_OPEN), "page menu open");
  }
  const item = await page.eval(`(() => {
    const el = [...document.querySelectorAll('[role="menuitemcheckbox"]')].find((node) => (node.textContent || "").trim() === "Vim keys");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, checked: el.getAttribute("aria-checked") };
  })()`);
  assert.ok(item, "Vim keys item");
  assert.equal(item.checked, "true", "Vim keys is not on");
  await page.click(item.x, item.y);
  await page.quiet();
  assert.equal(await page.eval(`localStorage.getItem(${JSON.stringify(VIM)})`), null);
  assert.equal(await page.eval(`document.querySelectorAll(".md-vim-status").length`), 0);
}

async function place(page, offset) {
  assert.equal(await page.clickOffset(offset), true, `no glyph at ${offset}`);
  await page.quiet();
  const caret = await page.caret();
  assert.equal(caret.focus, offset, `click ${offset} landed at ${caret.focus}`);
  assert.equal(caret.anchor, offset, `click ${offset} anchor ${caret.anchor}`);
}

async function press(page, keys) {
  for (const key of keys) {
    if (typeof key === "string") await page.key(key);
    else await page.key(key.key, key.mods);
  }
  await page.quiet();
}

async function showRaw(page) {
  for (let n = 0; n < 3; n += 1) {
    if (await page.eval(`document.getElementById("editor").classList.contains("md-source")`)) return;
    const point = await page.eval(`(() => {
      const rect = document.querySelector("button.md-view-toggle").getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await page.click(point.x, point.y);
    await page.quiet();
  }
  assert.equal(await page.eval(`document.getElementById("editor").classList.contains("md-source")`), true);
}

async function expectMove(page, hub, file, expect, rev, status = "N") {
  const caret = await page.caret();
  const got = await hub.show(file);
  const mark = shown(got.text, caret.focus, caret.anchor);
  assert.equal(mark, expect, mark);
  assert.equal(got.rev, rev, mark);
  if (status) assert.equal(await vimStatus(page), status, mark);
  return mark;
}

async function runMove(page, hub, file, start, keys, expect, rev, status = "N") {
  const from = marked(start);
  assert.equal((await hub.show(file)).text, from.doc);
  await place(page, from.focus);
  await press(page, keys);
  return expectMove(page, hub, file, expect, rev, status);
}

async function follow(page, hub, file, keys, expect, rev, status = "N") {
  await press(page, keys);
  return expectMove(page, hub, file, expect, rev, status);
}

// Opening the same path leaves the previous socket subscribed to it. A visual
// range that includes that line is refused, so another file drops the socket first.
async function reopen(page) {
  await page.open("y.md");
  await page.open(FILE);
}

test("VN.1: h and l, and ← and →, move one character in the formatted and the raw view, and l with a count stops on the line's last character", async (t) => {
  const { hub, page } = await setup(t, "alpha\n");
  const rev = (await hub.show(FILE)).rev;
  for (const raw of [false, true]) {
    if (raw) await showRaw(page);
    await runMove(page, hub, FILE, "al‸pha\n", ["l"], "alp‸ha\n", rev);
    await runMove(page, hub, FILE, "al‸pha\n", ["→"], "alp‸ha\n", rev);
    await runMove(page, hub, FILE, "al‸pha\n", ["h"], "a‸lpha\n", rev);
    await runMove(page, hub, FILE, "al‸pha\n", ["←"], "a‸lpha\n", rev);
    // l stops on the line's last character, as in stock vim (R109, qvqa6h7q).
    await runMove(page, hub, FILE, "al‸pha\n", ["3", "l"], "alph‸a\n", rev);
    await runMove(page, hub, FILE, "al‸pha\n", ["→", "→", "→"], "alph‸a\n", rev);
  }
});

test("VN.2: Backspace moves as h, Space as l, and Delete deletes as x", async (t) => {
  const { hub, page } = await setup(t, "alpha\n");
  const rev = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "al‸pha\n", ["Backspace"], "a‸lpha\n", rev);
  await runMove(page, hub, FILE, "al‸pha\n", [" "], "alp‸ha\n", rev);
  await runMove(page, hub, FILE, "al‸pha\n", ["Delete"], "al‸ha\n", rev + 1);
});

test("VN.3: j and k stay in a paragraph whose lines one newline joins, j steps over the blank to the next paragraph and keeps the column, and in the raw view j moves one source line", async (t) => {
  const joined = "alpha\nbeta\n";
  const apart = "alpha\n\nbeta\n";
  const { hub, page } = await setup(t, { [FILE]: joined, "b.md": apart });
  const revA = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "al‸pha\nbeta\n", ["j"], "al‸pha\nbeta\n", revA);
  await runMove(page, hub, FILE, "al‸pha\nbeta\n", ["k"], "al‸pha\nbeta\n", revA);
  await page.open("b.md");
  const revB = (await hub.show("b.md")).rev;
  await runMove(page, hub, "b.md", "al‸pha\n\nbeta\n", ["j"], "alpha\n\nbe‸ta\n", revB);
  await follow(page, hub, "b.md", ["k"], "al‸pha\n\nbeta\n", revB);
  await page.open(FILE);
  await showRaw(page);
  await runMove(page, hub, FILE, "al‸pha\nbeta\n", ["j"], "alpha\nbe‸ta\n", revA);
});

test("VN.4: ↓, j, and Ctrl-N go down one vim line and ↑, k, and Ctrl-P up one, in Normal and Visual, a shorter line taking its last character, and with Vim keys off ↓ stays in the wrapped paragraph and Ctrl-N and Ctrl-P do not move", async (t) => {
  const body = `${LONG}\n\nnext\n`;
  const nextEnd = body.indexOf("next") + "next".length;
  const start = shown(body, 5);
  // j onto a shorter line stops on its last character, as in stock vim (R109, qvqa6h7q).
  const down = shown(body, nextEnd - 1);
  const { hub, page } = await setup(t, body);
  const rev = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, start, ["↓"], down, rev);
  await follow(page, hub, FILE, ["↑"], start, rev);
  await runMove(page, hub, FILE, start, ["j"], down, rev);
  await follow(page, hub, FILE, ["k"], start, rev);
  await runMove(page, hub, FILE, start, [CTRL_N], down, rev);
  await follow(page, hub, FILE, [CTRL_P], start, rev);

  // The same page with Vim keys unchecked.
  const off = page;
  await off.open(FILE);
  await vimKeysOff(off);
  await place(off, 5);
  await press(off, ["↓"]);
  const lowered = await off.caret();
  const loweredDoc = await hub.show(FILE);
  const loweredMark = shown(loweredDoc.text, lowered.focus, lowered.anchor);
  assert.equal(loweredDoc.text, body, loweredMark);
  assert.equal(loweredDoc.rev, rev, loweredMark);
  assert.equal(lowered.anchor, lowered.focus, loweredMark);
  assert.ok(lowered.focus > 5 && lowered.focus < LONG.length, loweredMark);
  await place(off, 5);
  await press(off, ["↑"]);
  await expectMove(off, hub, FILE, shown(body, 0), rev, false);
  await place(off, 5);
  await press(off, [CTRL_N]);
  await expectMove(off, hub, FILE, start, rev, false);
  await place(off, 5);
  await press(off, [CTRL_P]);
  await expectMove(off, hub, FILE, start, rev, false);

  // reopen loads the page again, which turns Vim keys back on.
  await hub.create("y.md", "y\n");
  await reopen(page);
  await runMove(page, hub, FILE, start, ["v"], shown(body, 6, 5), rev, "V");
  await follow(page, hub, FILE, ["j"], shown(body, nextEnd, 5), rev, "V");
  await follow(page, hub, FILE, ["k"], shown(body, 6, 5), rev, "V");
  await reopen(page);
  await runMove(page, hub, FILE, start, ["v"], shown(body, 6, 5), rev, "V");
  await follow(page, hub, FILE, ["↓"], shown(body, nextEnd, 5), rev, "V");
  await follow(page, hub, FILE, ["↑"], shown(body, 6, 5), rev, "V");
  await reopen(page);
  await runMove(page, hub, FILE, start, ["v"], shown(body, 6, 5), rev, "V");
  await follow(page, hub, FILE, [CTRL_N], shown(body, nextEnd, 5), rev, "V");
  await follow(page, hub, FILE, [CTRL_P], shown(body, 6, 5), rev, "V");
});

test("VN.5: j onto a shorter line stops on its last character, the wanted column comes back on a longer line, and h resets it", async (t) => {
  const tight = "alpha\nab\nalpha\n";
  const spaced = "alpha\n\nab\n\nalpha\n";
  const { hub, page } = await setup(t, { [FILE]: tight, "b.md": spaced });
  const rev = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "alpha‸\nab\nalpha\n", ["j"], "alpha‸\nab\nalpha\n", rev);
  await page.open("b.md");
  const revB = (await hub.show("b.md")).rev;
  // j onto a shorter line stops on its last character, and the column comes back on a longer
  // line; h clears it, as in stock vim (R109, qvqa6h7q).
  await runMove(page, hub, "b.md", "alpha‸\n\nab\n\nalpha\n", ["j"], "alpha\n\na‸b\n\nalpha\n", revB);
  await follow(page, hub, "b.md", ["j"], "alpha\n\nab\n\nalph‸a\n", revB);
  await page.open("b.md");
  await runMove(page, hub, "b.md", "alpha‸\n\nab\n\nalpha\n", ["j", "h", "j"], "alpha\n\nab\n\n‸alpha\n", revB);
});

test("VN.6: gj and gk, and g↓ and g↑, move one drawn row, to where ↓ and ↑ go with Vim keys off", async (t) => {
  const body = `${LONG}\nnext\n`;
  const { hub, page } = await setup(t, body);
  const rev = (await hub.show(FILE)).rev;
  // Where ↓ and ↑ go with Vim keys off, in the same page with them unchecked. display() loads
  // the page again, which turns them back on.
  const off = page;
  await vimKeysOff(off);
  await place(off, 5);
  await press(off, ["↓"]);
  const downCaret = await off.caret();
  const downDoc = await hub.show(FILE);
  const downMark = shown(downDoc.text, downCaret.focus, downCaret.anchor);
  assert.equal(downDoc.text, body, downMark);
  assert.equal(downDoc.rev, rev, downMark);
  assert.equal(downCaret.anchor, downCaret.focus, downMark);
  assert.ok(downCaret.focus > 5 && downCaret.focus < LONG.length, downMark);
  await place(off, downCaret.focus);
  await press(off, ["↑"]);
  const upCaret = await off.caret();
  const upDoc = await hub.show(FILE);
  const upMark = shown(upDoc.text, upCaret.focus, upCaret.anchor);
  assert.equal(upDoc.text, body, upMark);
  assert.equal(upDoc.rev, rev, upMark);
  assert.equal(upCaret.anchor, upCaret.focus, upMark);

  async function display(keys, offset) {
    await page.open(FILE);
    await place(page, offset);
    await press(page, keys);
    const caret = await page.caret();
    const got = await hub.show(FILE);
    const mark = shown(got.text, caret.focus, caret.anchor);
    assert.equal(got.text, body, mark);
    assert.equal(got.rev, rev, mark);
    assert.equal(caret.anchor, caret.focus, mark);
    assert.equal(await vimStatus(page), "N", mark);
    return mark;
  }

  assert.equal(await display(["g", "j"], 5), downMark);
  assert.equal(await display(["g", "↓"], 5), downMark);
  assert.equal(await display(["g", "k"], downCaret.focus), upMark);
  assert.equal(await display(["g", "↑"], downCaret.focus), upMark);
});

test("VN.7: w, e, b, and ge treat punctuation as a word of its own", async (t) => {
  const { hub, page } = await setup(t, "alpha, beta\n");
  const rev = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "‸alpha, beta\n", ["w"], "alpha‸, beta\n", rev);
  await runMove(page, hub, FILE, "‸alpha, beta\n", ["e"], "alph‸a, beta\n", rev);
  await runMove(page, hub, FILE, "alpha, be‸ta\n", ["b"], "alpha, ‸beta\n", rev);
  await runMove(page, hub, FILE, "alpha, be‸ta\n", ["g", "e"], "alpha‸, beta\n", rev);
});

test("VN.8: W, B, E, and gE run to whitespace, while w, b, e, and ge stop at punctuation", async (t) => {
  const { hub, page } = await setup(t, "alpha,beta gamma\n");
  const rev = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "‸alpha,beta gamma\n", ["W"], "alpha,beta ‸gamma\n", rev);
  await runMove(page, hub, FILE, "‸alpha,beta gamma\n", ["w"], "alpha‸,beta gamma\n", rev);
  await runMove(page, hub, FILE, "alpha,beta gam‸ma\n", ["b"], "alpha,beta ‸gamma\n", rev);
  await runMove(page, hub, FILE, "alpha,beta gam‸ma\n", ["B"], "alpha,beta ‸gamma\n", rev);
  await runMove(page, hub, FILE, "alpha,beta gam‸ma\n", ["e"], "alpha,beta gamm‸a\n", rev);
  await runMove(page, hub, FILE, "alpha,beta gam‸ma\n", ["E"], "alpha,beta gamm‸a\n", rev);
  await runMove(page, hub, FILE, "alpha,beta gam‸ma\n", ["g", "e"], "alpha,bet‸a gamma\n", rev);
  await runMove(page, hub, FILE, "alpha,beta gam‸ma\n", ["g", "E"], "alpha,bet‸a gamma\n", rev);
});

// R109: stock vim is the default. w from the last word of the file stops on its last letter.
test("VN.9: w crosses a single newline and the blank between paragraphs to the next word, and from the last word of the file it stops on that word's last letter", async (t) => {
  const { hub, page } = await setup(t, {
    [FILE]: "alpha\nbeta\n",
    "b.md": "alpha beta\n\ngamma\n",
    "c.md": "alpha beta\n",
  });
  const revA = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "al‸pha\nbeta\n", ["w"], "alpha\n‸beta\n", revA);
  await page.open("b.md");
  const revB = (await hub.show("b.md")).rev;
  await runMove(page, hub, "b.md", "alpha be‸ta\n\ngamma\n", ["w"], "alpha beta\n\n‸gamma\n", revB);
  await page.open("c.md");
  const revC = (await hub.show("c.md")).rev;
  await runMove(page, hub, "c.md", "alpha be‸ta\n", ["w"], "alpha bet‸a\n", revC);
});

// From the last word of the file, w and W stop on its last letter in Normal (R109), and the
// Visual highlight runs through that letter. Going back, the highlight keeps the t it started
// on, as stock vim's vby yanks "bet".
test("VN.10: Shift+Backspace moves as b, Shift+Space as w, Ctrl+Backspace as B, and Ctrl+Space as W, in Normal and Visual", async (t) => {
  const { hub, page } = await setup(t, "alpha beta\n");
  const rev = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "alpha be‸ta\n", [CTRL_BACKSPACE], "alpha ‸beta\n", rev);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["B"], "alpha ‸beta\n", rev);
  await runMove(page, hub, FILE, "alpha be‸ta\n", [SHIFT_BACKSPACE], "alpha ‸beta\n", rev);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["b"], "alpha ‸beta\n", rev);
  await runMove(page, hub, FILE, "alpha be‸ta\n", [CTRL_SPACE], "alpha bet‸a\n", rev);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["W"], "alpha bet‸a\n", rev);
  await runMove(page, hub, FILE, "alpha be‸ta\n", [SHIFT_SPACE], "alpha bet‸a\n", rev);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["w"], "alpha bet‸a\n", rev);
  await page.open(FILE);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["v", CTRL_BACKSPACE], "alpha ‸bet«a\n", rev, "V");
  await page.open(FILE);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["v", "B"], "alpha ‸bet«a\n", rev, "V");
  await page.open(FILE);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["v", SHIFT_BACKSPACE], "alpha ‸bet«a\n", rev, "V");
  await page.open(FILE);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["v", "b"], "alpha ‸bet«a\n", rev, "V");
  await page.open(FILE);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["v", CTRL_SPACE], "alpha be«ta‸\n", rev, "V");
  await page.open(FILE);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["v", "W"], "alpha be«ta‸\n", rev, "V");
  await page.open(FILE);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["v", SHIFT_SPACE], "alpha be«ta‸\n", rev, "V");
  await page.open(FILE);
  await runMove(page, hub, FILE, "alpha be‸ta\n", ["v", "w"], "alpha be«ta‸\n", rev, "V");
});

test("VN.11: 0 goes to the first column, and ^ to the first non-blank, which on a list item or a heading is its marker", async (t) => {
  const { hub, page } = await setup(t, {
    [FILE]: "  alpha\n",
    "b.md": "- alpha\n",
    "c.md": "# Title\n",
  });
  const revA = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "  al‸pha\n", ["0"], "‸  alpha\n", revA);
  await runMove(page, hub, FILE, "  al‸pha\n", ["^"], "  ‸alpha\n", revA);
  await page.open("b.md");
  const revB = (await hub.show("b.md")).rev;
  await runMove(page, hub, "b.md", "- al‸pha\n", ["^"], "‸- alpha\n", revB);
  await page.open("c.md");
  const revC = (await hub.show("c.md")).rev;
  await runMove(page, hub, "c.md", "# Ti‸tle\n", ["^"], "‸# Title\n", revC);
});

test("VN.12: $ goes to the line's last character, a trailing space included", async (t) => {
  const { hub, page } = await setup(t, { [FILE]: "alpha \n", "b.md": "red  \nblue\n" });
  const revA = (await hub.show(FILE)).rev;
  // qvqa6h7q, settled by stock vim as the default (R109): with the block caret, $ lands on the
  // trailing space, the line's last character. The spaces of a hard break are characters too (R113).
  await runMove(page, hub, FILE, "‸alpha \n", ["$"], "alpha‸ \n", revA);
  await page.open("b.md");
  const revB = (await hub.show("b.md")).rev;
  await runMove(page, hub, "b.md", "r‸ed  \nblue\n", ["$"], "red ‸ \nblue\n", revB);
});

test("VN.13: Home goes where 0 goes and End where $ goes, in Normal and Visual, and with Vim keys off Home goes to the text after a list marker and End to the end of the drawn row", async (t) => {
  const { hub, page } = await setup(t, { [FILE]: "- alpha\n", "b.md": LONG });
  const revA = (await hub.show(FILE)).rev;
  const revB = (await hub.show("b.md")).rev;
  await runMove(page, hub, FILE, "- al‸pha\n", ["Home"], "‸- alpha\n", revA);
  await page.open("b.md");
  // End is $, which stops on the line's last character (R109, qvqa6h7q).
  await runMove(page, hub, "b.md", shown(LONG, 5), ["End"], shown(LONG, LONG.length - 1), revB);
  await page.open(FILE);
  // Stock vim: the highlight keeps the p it started on, so its high end is after the p.
  await runMove(page, hub, FILE, "- al‸pha\n", ["v", "Home"], "‸- alp«ha\n", revA, "V");
  await page.open("b.md");
  await runMove(page, hub, "b.md", shown(LONG, 5), ["v", "End"], shown(LONG, LONG.length, 5), revB, "V");

  // The same page with Vim keys unchecked. Each load turns them back on.
  const off = page;
  await off.open(FILE);
  await vimKeysOff(off);
  await place(off, marked("- al‸pha\n").focus);
  await press(off, ["Home"]);
  await expectMove(off, hub, FILE, "- ‸alpha\n", revA, false);
  await off.open("b.md");
  await vimKeysOff(off);
  await place(off, 5);
  await press(off, ["End"]);
  const caret = await off.caret();
  const got = await hub.show("b.md");
  const mark = shown(got.text, caret.focus, caret.anchor);
  assert.equal(got.text, LONG, mark);
  assert.equal(got.rev, revB, mark);
  assert.equal(caret.anchor, caret.focus, mark);
  assert.ok(caret.focus > 5 && caret.focus < LONG.length, mark);
});

test("VN.14: +, -, and _ with a count go to the first non-blank of that vim line, in the formatted and the raw view", async (t) => {
  const { hub, page } = await setup(t, {
    [FILE]: "alpha\n\n  beta\n",
    "b.md": "  alpha\n",
    "c.md": "  alpha\n\n  beta\n",
    "d.md": "  alpha\n  beta\n",
  });
  const revA = (await hub.show(FILE)).rev;
  await runMove(page, hub, FILE, "al‸pha\n\n  beta\n", ["+"], "alpha\n\n  ‸beta\n", revA);
  await follow(page, hub, FILE, ["-"], "‸alpha\n\n  beta\n", revA);
  await page.open("b.md");
  const revB = (await hub.show("b.md")).rev;
  await runMove(page, hub, "b.md", "  al‸pha\n", ["_"], "  ‸alpha\n", revB);
  await page.open("c.md");
  const revC = (await hub.show("c.md")).rev;
  await runMove(page, hub, "c.md", "  al‸pha\n\n  beta\n", ["2", "_"], "  alpha\n\n  ‸beta\n", revC);
  await page.open("d.md");
  await showRaw(page);
  const revD = (await hub.show("d.md")).rev;
  await runMove(page, hub, "d.md", "  al‸pha\n  beta\n", ["2", "_"], "  alpha\n  ‸beta\n", revD);
});
