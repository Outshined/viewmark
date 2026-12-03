import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { launchBrowser, Page, startHub } from "../harness.js";

// The flag is read once, when the editor is created. A later write does not turn keys on.
const VIM = "viewmark.vim";
const FILE = "a.md";
const MOVE = "alpha beta\n\ngamma delta\n\nepsilon\n";
const AT = "alpha beta\n\nga".length;
// Long enough to wrap in the test window. A block on each side is what j and k step to.
const WRAP_FILE = "wrap.md";
const WRAP_LEAD = "lead\n\n";
const WRAP_PARA = `${"alpha ".repeat(80).trim()}`;
const WRAP = `${WRAP_LEAD}${WRAP_PARA}\n\nbeta\n`;
const WRAP_AT = WRAP_LEAD.length + 10;
const WRAP_START = WRAP_LEAD.length;
const WRAP_END = WRAP_LEAD.length + WRAP_PARA.length;

// The cells each start a browser. One at a time keeps them from opening every browser at once.
let tail = Promise.resolve();

function cell(id, name, fn, timeout = 120000) {
  test(`${id}: ${name}`, { timeout }, async (t) => {
    const gate = tail;
    let release;
    tail = new Promise((resolve) => {
      release = resolve;
    });
    await gate;
    try {
      await fn(t);
    } finally {
      release();
    }
  });
}

function shown(text, focus, anchor = focus) {
  let out = "";
  const markAnchor = Number.isInteger(anchor) && anchor !== focus;
  for (let i = 0; i <= text.length; i += 1) {
    if (markAnchor && i === anchor) out += "«";
    if (i === focus) out += "‸";
    if (i < text.length) out += text[i];
  }
  return out;
}

async function setup(t, body, file = FILE) {
  const hub = await startHub();
  const browsers = [];
  t.after(async () => {
    for (const browser of browsers.splice(0)) await browser.close();
    await hub.close();
  });
  await hub.create(file, body);
  return {
    hub,
    async open(vim, next = file) {
      const browser = await launchBrowser();
      browsers.push(browser);
      const page = new Page(browser.session, hub.port);
      await page.init();
      if (vim) {
        // Runs on the next document, before its scripts, so the editor is created with the flag on.
        await page.session.send("Page.addScriptToEvaluateOnNewDocument", {
          source: `localStorage.setItem(${JSON.stringify(VIM)}, "1");`,
        });
      }
      await page.login();
      await page.open(next);
      assert.equal(await page.eval(`localStorage.getItem(${JSON.stringify(VIM)})`), vim ? "1" : null);
      return { browser, page };
    },
  };
}

function status(page) {
  return page.eval(`document.querySelector(".md-vim-status").textContent`);
}

async function place(page, offset) {
  assert.ok(await page.clickOffset(offset), `no point at ${offset}`);
  await page.quiet();
  const caret = await page.caret();
  assert.equal(caret.focus, offset, `click landed at ${caret.focus}, not ${offset}`);
  assert.equal(caret.anchor, caret.focus);
}

async function view(hub, page, file = FILE) {
  await page.quiet();
  const got = await hub.show(file);
  const caret = await page.caret();
  return { text: got.text, rev: got.rev, caret, show: shown(got.text, caret.focus, caret.anchor) };
}

async function keys(page, text) {
  for (const ch of text) await page.key(ch);
}

async function enterInsert(page) {
  await page.key("i");
  await page.quiet();
  assert.equal(await status(page), "I");
}

// Offsets where each drawn row of [from, to) starts, from the glyphs as laid out now.
async function rowStarts(page, from, to) {
  const mids = await page.eval(`(() => {
    const out = [];
    for (let o = ${from}; o < ${to}; o += 1) {
      const g = window.__qaGlyph(o);
      out.push(g && g.bottom > g.top ? (g.top + g.bottom) / 2 : null);
    }
    return out;
  })()`);
  const starts = [];
  let prev = null;
  for (let i = 0; i < mids.length; i += 1) {
    const mid = mids[i];
    if (mid == null) continue;
    if (prev == null || Math.abs(mid - prev) > 3) starts.push(from + i);
    prev = mid;
  }
  return starts;
}

function rowOf(starts, offset, end) {
  for (let i = 0; i < starts.length; i += 1) {
    const next = i + 1 < starts.length ? starts[i + 1] : end;
    if (offset >= starts[i] && offset < next) return i;
  }
  return -1;
}

cell("VT.1", "h, l, j, and k move by character and by block in Normal, and arrows, Home, and End in Insert move as they do with vim keys off", async (t) => {
  const hub = await startHub();
  const browsers = [];
  t.after(async () => {
    for (const browser of browsers.splice(0)) await browser.close();
    await hub.close();
  });
  await hub.create(FILE, MOVE);
  await hub.create(WRAP_FILE, WRAP);
  // One browser: the flag-off half runs first, then the flag is set for the next document.
  const browser = await launchBrowser();
  browsers.push(browser);
  const page = new Page(browser.session, hub.port);
  await page.init();
  await page.login();
  await page.open(FILE);
  assert.equal(await page.eval(`localStorage.getItem(${JSON.stringify(VIM)})`), null);
  const plain = { page };

  async function ends(page) {
    await place(page, AT);
    await page.key("Home");
    await page.quiet();
    const home = await page.caret();
    await place(page, AT);
    await page.key("End");
    await page.quiet();
    const end = await page.caret();
    assert.equal((await hub.show(FILE)).text, MOVE);
    return { home: home.focus, end: end.focus };
  }

  async function plainStep(page, offset, key) {
    await place(page, offset);
    await page.key(key);
    await page.quiet();
    const caret = await page.caret();
    assert.equal(caret.anchor, caret.focus, `${key} selected a range`);
    return caret.focus;
  }

  const off = await ends(plain.page);
  // Home and End go to the start and the end of the visual line, gamma delta (R74).
  const lineStart = "alpha beta\n\n".length;
  const lineEnd = "alpha beta\n\ngamma delta".length;
  assert.equal(off.home, lineStart, `flag-off Home went to ${off.home}`);
  assert.equal(off.end, lineEnd, `flag-off End went to ${off.end}`);
  const offUp = await plainStep(plain.page, AT, "↑");
  const offDown = await plainStep(plain.page, AT, "↓");
  // ↑ and ↓ move to the visual line above or below (R73). The blank between paragraphs is
  // padding, not a line (R7), so they land on alpha beta and on epsilon. The column follows the
  // goal x, which depends on glyph widths, so only the line is checked.
  const alphaEnd = "alpha beta".length;
  const epsilonStart = "alpha beta\n\ngamma delta\n\n".length;
  assert.ok(offUp >= 0 && offUp <= alphaEnd, `flag-off ↑ landed at ${offUp}, not on alpha beta`);
  assert.ok(offDown >= epsilonStart && offDown <= epsilonStart + "epsilon".length, `flag-off ↓ landed at ${offDown}, not on epsilon`);
  assert.equal((await hub.show(FILE)).text, MOVE);

  // j and k leave this paragraph. The flag-off arrows stay on it, one drawn row each.
  await plain.page.open(WRAP_FILE);
  await place(plain.page, WRAP_AT);
  await plain.page.key("↓");
  await plain.page.quiet();
  const downCaret = await plain.page.caret();
  assert.equal(downCaret.anchor, downCaret.focus, "↓ selected a range");
  const wrapDown = downCaret.focus;
  const starts = await rowStarts(plain.page, WRAP_START, WRAP_END);
  assert.ok(starts.length >= 2, `the paragraph drew ${starts.length} rows`);
  assert.equal(rowOf(starts, WRAP_AT, WRAP_END), 0, `offset ${WRAP_AT} is not on the first drawn row`);
  assert.equal(rowOf(starts, wrapDown, WRAP_END), 1, `flag-off ↓ landed at ${wrapDown}, not the second drawn row`);
  const wrapUp = await plainStep(plain.page, wrapDown, "↑");
  assert.equal(rowOf(starts, wrapUp, WRAP_END), 0, `flag-off ↑ from the second row landed at ${wrapUp}`);
  assert.equal((await hub.show(WRAP_FILE)).text, WRAP);

  // Runs on the next document, before its scripts, so the editor is created with the flag on.
  await page.session.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem(${JSON.stringify(VIM)}, "1");`,
  });
  await page.open(FILE);
  assert.equal(await page.eval(`localStorage.getItem(${JSON.stringify(VIM)})`), "1");

  async function motion(key, insert) {
    await place(page, AT);
    if (insert) {
      if ((await status(page)) !== "I") await enterInsert(page);
    } else if ((await status(page)) !== "N") {
      await page.key("Escape");
      await page.quiet();
      assert.equal(await status(page), "N");
    }
    await page.key(key);
    await page.quiet();
    assert.equal(await status(page), insert ? "I" : "N");
    const caret = await page.caret();
    assert.equal(caret.anchor, caret.focus, `${key} selected a range`);
    assert.equal((await hub.show(FILE)).text, MOVE);
    return caret.focus;
  }

  const left = await motion("h", false);
  const right = await motion("l", false);
  const up = await motion("k", false);
  const down = await motion("j", false);
  // h and l move one character. k and j move to the block above or below and keep the column,
  // as stock vim does, over the blank, which is not a line (R112, R118).
  assert.equal(left, AT - 1, `h went to ${left}`);
  assert.equal(right, AT + 1, `l went to ${right}`);
  assert.equal(up, "al".length, `k went to ${up}`);
  assert.equal(down, "alpha beta\n\ngamma delta\n\nep".length, `j went to ${down}`);
  assert.equal(await motion("←", true), left, "Insert left did not move as h");
  assert.equal(await motion("→", true), right, "Insert right did not move as l");
  assert.equal(await motion("↑", true), offUp, "Insert ↑ did not move one drawn row");
  assert.equal(await motion("↓", true), offDown, "Insert ↓ did not move one drawn row");

  await place(page, AT);
  if ((await status(page)) !== "I") await enterInsert(page);
  await page.key("Home");
  await page.quiet();
  assert.equal(await status(page), "I");
  const home = (await page.caret()).focus;
  await place(page, AT);
  await page.key("End");
  await page.quiet();
  assert.equal(await status(page), "I");
  const end = (await page.caret()).focus;
  assert.equal(home, off.home, `Insert Home went to ${home}, flag-off Home went to ${off.home}`);
  assert.equal(end, off.end, `Insert End went to ${end}, flag-off End went to ${off.end}`);
  assert.equal((await hub.show(FILE)).text, MOVE);

  await page.open(WRAP_FILE);
  assert.equal(await status(page), "N");
  async function blockStep(offset, key) {
    await place(page, offset);
    if ((await status(page)) !== "N") {
      await page.key("Escape");
      await page.quiet();
      assert.equal(await status(page), "N");
    }
    await page.key(key);
    await page.quiet();
    assert.equal(await status(page), "N");
    const caret = await page.caret();
    assert.equal(caret.anchor, caret.focus, `${key} selected a range`);
    assert.equal((await hub.show(WRAP_FILE)).text, WRAP);
    return caret.focus;
  }
  async function insertStep(offset, key) {
    await place(page, offset);
    if ((await status(page)) !== "I") await enterInsert(page);
    await page.key(key);
    await page.quiet();
    assert.equal(await status(page), "I");
    const caret = await page.caret();
    assert.equal(caret.anchor, caret.focus, `${key} selected a range`);
    assert.equal((await hub.show(WRAP_FILE)).text, WRAP);
    return caret.focus;
  }
  // A wrapped paragraph is one vim line, so j and k leave it for the next block. Its column is
  // past the end of beta and of lead, so the caret rests on their last letter, as in stock vim.
  const jumped = await blockStep(WRAP_AT, "j");
  assert.equal(jumped, WRAP_END + "\n\nbet".length, `j landed at ${jumped}, not on the last letter of beta`);
  const climbed = await blockStep(wrapDown, "k");
  assert.equal(climbed, "lea".length, `k landed at ${climbed}, not on the last letter of lead`);
  assert.equal(await insertStep(WRAP_AT, "↓"), wrapDown, "Insert ↓ did not move one drawn row");
  assert.equal(await insertStep(wrapDown, "↑"), wrapUp, "Insert ↑ did not move one drawn row");
}, 180000);

cell("VT.2", "Ctrl+W and Command+W in Insert delete the word before the caret and stay in Insert", async (t) => {
  const ctx = await setup(t, "alpha beta\n", "ctrl.md");
  await ctx.hub.create("meta.md", "alpha beta\n");
  const { page } = await ctx.open(true, "ctrl.md");
  async function word(file, mod) {
    await page.open(file);
    await place(page, "alpha beta".length);
    await enterInsert(page);
    await page.key("w", [mod]);
    const got = await view(ctx.hub, page, file);
    assert.equal(got.show, "alpha ‸\n", `${mod}+W`);
    assert.equal(await status(page), "I");
  }
  await word("ctrl.md", "Ctrl");
  await word("meta.md", "Meta");
});

cell("VT.3", "Ctrl+U in Insert deletes back to the start of the source line in one edit and stays in Insert", async (t) => {
  const ctx = await setup(t, "alpha\nbeta\n");
  const { page } = await ctx.open(true);
  await place(page, "alpha\nbe".length);
  await enterInsert(page);
  const before = await ctx.hub.show(FILE);
  const since = page.frames.length;
  await page.key("u", ["Ctrl"]);
  const got = await view(ctx.hub, page);
  const edits = page.frames.slice(since).filter((frame) => frame.dir === "out" && frame.data && frame.data.type === "edit").length;
  assert.equal(got.show, "alpha\n‸ta\n");
  assert.equal(edits, 1, `Ctrl+U sent ${edits} edits, text ${JSON.stringify(got.text)}`);
  assert.equal(got.rev, before.rev + 1);
  assert.equal(await status(page), "I");
});

cell("VT.4", "Ctrl+R in Insert writes nothing and leaves the key to the browser", async (t) => {
  const ctx = await setup(t, "alpha\n");
  const { page } = await ctx.open(true);
  await place(page, "al".length);
  await enterInsert(page);
  const before = await ctx.hub.show(FILE);
  await page.eval(`(() => {
    document.addEventListener("keydown", (event) => {
      if (!event.ctrlKey || String(event.key).toLowerCase() !== "r") return;
      sessionStorage.setItem("vt.ctrlr", JSON.stringify({ key: event.key, prevented: event.defaultPrevented }));
    }, false);
  })()`);
  await page.key("r", ["Ctrl"]);
  let recorded = null;
  try {
    recorded = JSON.parse(await page.eval(`sessionStorage.getItem("vt.ctrlr")`));
  } catch {
    recorded = null;
  }
  try {
    await page.quiet();
  } catch {
    // An unprevented Ctrl+R may reload the page. The hub bytes are the check.
  }
  const after = await ctx.hub.show(FILE);
  assert.equal(recorded && recorded.prevented, false, `Ctrl+R keydown ${JSON.stringify(recorded)}`);
  assert.equal(after.text, before.text);
  assert.equal(after.rev, before.rev);
});

cell("VT.5", "Escape from Insert steps the caret back one character, writes nothing, and keeps the focus", async (t) => {
  const ctx = await setup(t, "alpha\n");
  const { page } = await ctx.open(true);
  await place(page, "al".length);
  const before = await view(ctx.hub, page);
  await enterInsert(page);
  await page.key("Escape");
  const got = await view(ctx.hub, page);
  assert.equal(got.show, "a‸lpha\n");
  assert.equal(got.rev, before.rev);
  assert.equal(got.caret.focused, true);
  assert.equal(await status(page), "N");
});

cell("VT.6", "a pause over one second in Insert stays in the one Insert undo", async (t) => {
  const ctx = await setup(t, "alpha\n");
  const { page } = await ctx.open(true);
  await place(page, "alpha".length);
  await enterInsert(page);
  await keys(page, "xy");
  await page.quiet();
  await sleep(2000);
  await page.key("z");
  const mid = await view(ctx.hub, page);
  assert.equal(mid.show, "alphaxyz‸\n");
  assert.equal(await status(page), "I");
  await page.key("Escape");
  await page.quiet();
  assert.equal(await status(page), "N");
  await page.key("u");
  const got = await view(ctx.hub, page);
  assert.equal(got.show, "alpha‸\n", `before undo ${mid.show}`);
});

cell("VT.7", "an arrow in Insert stays in Insert, and one u after Escape takes back the letters typed before and after it", async (t) => {
  const ctx = await setup(t, "alpha\n");
  const { page } = await ctx.open(true);
  await place(page, "alpha".length);
  await enterInsert(page);
  await keys(page, "xy");
  await page.quiet();
  await page.key("←");
  await page.quiet();
  assert.equal(await status(page), "I");
  await page.key("z");
  const mid = await view(ctx.hub, page);
  await page.key("Escape");
  await page.quiet();
  assert.equal(await status(page), "N");
  await page.key("u");
  const got = await view(ctx.hub, page);
  assert.equal(got.show, "alpha‸\n", `before undo ${mid.show}`);
  assert.equal(mid.show, "alphaxz‸y\n");
});

cell("VT.8", "Enter in Insert writes a new block, and one u after Escape takes back the letters and the Enter", async (t) => {
  const ctx = await setup(t, "alpha\n");
  const { page } = await ctx.open(true);
  await place(page, "alpha".length);
  await enterInsert(page);
  await page.key("x");
  await page.quiet();
  await page.key("Enter");
  await page.quiet();
  await page.key("y");
  const mid = await view(ctx.hub, page);
  assert.equal(await status(page), "I");
  // Insert keeps the rules above: Enter at the end of a paragraph writes a blank line, and y
  // starts its own block under it (R24).
  assert.equal(mid.show, "alphax\n\ny‸\n");
  await page.key("Escape");
  await page.quiet();
  assert.equal(await status(page), "N");
  await page.key("u");
  const got = await view(ctx.hub, page);
  assert.equal(got.show, "alpha‸\n", `before undo ${mid.show}`);
});

// Flag off. A pause over one second still ends the typing run.
cell("VT.9", "with vim keys off, a pause over one second ends the typing run, so Ctrl+Z takes back only the letter after it", async (t) => {
  const ctx = await setup(t, "alpha\n");
  const { page } = await ctx.open(false);
  await place(page, "alpha".length);
  await page.key("x");
  await page.quiet();
  await sleep(1500);
  await page.key("y");
  const mid = await view(ctx.hub, page);
  assert.equal(mid.show, "alphaxy‸\n");
  await page.key("z", ["Ctrl"]);
  const got = await view(ctx.hub, page);
  assert.equal(got.show, "alphax‸\n", `before undo ${mid.show}`);
});
