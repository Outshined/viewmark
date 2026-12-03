import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { REPO, USER, cli, launchBrowser, Page, startHub } from "./harness.js";

// G in a document or a ticket taller than the window (R118). G lands on the first non-blank of
// the last vim line, in view. The next motion moves from there without a click. i, a, o, and A
// after G write every typed letter at the caret (R111), and the page stays with the caret.

const VIM = "viewmark.vim";
const LINES = 80;

function body() {
  const lines = [];
  for (let i = 0; i < LINES; i += 1) lines.push(`row ${String(i).padStart(2, "0")} stays`);
  return `${lines.join("\n\n")}\n`;
}

async function setup(t) {
  const hub = await startHub();
  let browser;
  t.after(async () => {
    if (browser) await browser.close();
    await hub.close();
  });
  browser = await launchBrowser();
  const page = new Page(browser.session, hub.port);
  await page.init();
  await page.session.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem(${JSON.stringify(VIM)}, "1");`,
  });
  await page.login();
  return { hub, page };
}

async function makeTicket(hub, title, text) {
  const out = await cli(hub.port, ["--user", USER, "--repo", REPO, "ticket", "create", "--title", title], text);
  assert.equal(out.code, 0, out.stderr);
  return out.stdout.trim().split("\n")[0];
}

async function openTicket(page, id) {
  const since = page.frames.length;
  page.loads = (page.loads || 0) + 1;
  await page.session.send("Page.navigate", { url: `http://127.0.0.1:${page.port}/?load=${page.loads}#${REPO}/ticket/${encodeURIComponent(id)}` });
  await page.until(
    () => page.frames.slice(since).some((frame) => frame.dir === "in" && frame.data && frame.data.type === "file" && frame.data.path === `tickets/${id}.md`),
    `ticket ${id}`,
  );
  await page.until(() => page.eval(`(() => {
    const form = document.querySelector(".ticket-form");
    const hit = [...document.querySelectorAll("#editor .md-line")].some((line) => line.textContent.includes("row 00"));
    return !!form && !form.hidden && hit;
  })()`), "the ticket body");
  await page.quiet();
}

function place(page) {
  return page.eval(`(() => {
    const editor = document.getElementById("editor");
    const sel = window.getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    let rect = null;
    if (range && range.getClientRects) {
      const rects = [...range.getClientRects()];
      rect = rects.find((item) => item.height > 0 || item.width > 0) || null;
    }
    if (!rect && range && range.getBoundingClientRect) {
      const box = range.getBoundingClientRect();
      if (box && (box.height > 0 || box.width > 0)) rect = box;
    }
    const mark = document.querySelector(".md-vim-block-mark");
    const markBox = mark ? mark.getBoundingClientRect() : null;
    let visual = markBox && markBox.height > 0
      ? { top: markBox.top, bottom: markBox.bottom, left: markBox.left, height: markBox.height, kind: "mark" }
      : (rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, height: rect.height, kind: "caret" } : null);
    // A br has no client rect. The caret is the line that holds the selection.
    if (!visual && sel && sel.focusNode) {
      const node = sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement;
      const line = node && node.closest ? node.closest(".md-line") : null;
      if (line) {
        const r = line.getBoundingClientRect();
        if (r.height > 0) visual = { top: r.top, bottom: r.bottom, left: r.left, height: r.height, kind: "line" };
      }
    }
    const lines = [...editor.querySelectorAll(".md-line")];
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        height: r.height,
        start: Number(el.dataset.start),
        end: Number(el.dataset.end),
        text: el.textContent,
        gap: el.classList.contains("md-paragraph-gap"),
      };
    };
    const active = document.activeElement;
    return {
      visual,
      lines: lines.map(box),
      innerHeight: window.innerHeight,
      scrollY: window.scrollY,
      focused: active === editor || editor.contains(active),
      status: document.querySelector(".md-vim-status") ? document.querySelector(".md-vim-status").textContent : "",
    };
  })()`);
}

function lineAt(seen, offset) {
  return seen.lines.find((line) => !line.gap && offset >= line.start && offset <= line.end) || null;
}

function onLine(visual, line, label) {
  assert.ok(visual, `${label}: the caret is not drawn`);
  assert.ok(line, `${label}: the line is not drawn`);
  const mid = (visual.top + visual.bottom) / 2;
  assert.ok(
    mid >= line.top - 1 && mid <= line.bottom + 1,
    `${label}: caret at ${mid.toFixed(1)} is not on the line ${line.top.toFixed(1)}–${line.bottom.toFixed(1)} (${visual.kind})`,
  );
  // G and k land on the line's first non-blank, as stock vim does, and these lines are not indented.
  assert.ok(
    Math.abs(visual.left - line.left) <= 4,
    `${label}: caret x ${visual.left.toFixed(1)} is not the line's x ${line.left.toFixed(1)}`,
  );
  assert.ok(
    visual.top >= -1 && visual.bottom <= line.innerHeight + 1,
    `${label}: caret is outside the window (caret ${visual.top.toFixed(1)}–${visual.bottom.toFixed(1)}, line ${line.top.toFixed(1)}–${line.bottom.toFixed(1)}, window ${line.innerHeight})`,
  );
}

test("G on a ticket taller than the window lands on the first non-blank of the last line, in view, and k then moves up one line without a click", async (t) => {
  const { hub, page } = await setup(t);
  const text = body();
  const id = await makeTicket(hub, "Long G", text);
  await openTicket(page, id);
  assert.equal(await page.eval(`localStorage.getItem(${JSON.stringify(VIM)})`), "1");
  assert.equal(await page.eval(`document.querySelector(".md-vim-status").textContent`), "N");
  const tall = await page.eval(`(() => {
    const line = [...document.querySelectorAll("#editor .md-line")].find((el) => el.textContent.includes("row 79"));
    const rect = line.getBoundingClientRect();
    return { bottom: rect.bottom, inner: window.innerHeight };
  })()`);
  assert.ok(tall.bottom > tall.inner, `the ticket fits in the window (${tall.bottom} <= ${tall.inner})`);

  assert.equal(await page.clickOffset(0), true, "no point on the first character");
  await page.quiet();
  assert.equal((await page.caret()).focus, 0);
  const { rev, text: stored } = await hub.show(`tickets/${id}.md`);
  // The body's lines are not indented, so each first non-blank is the line's start.
  const lastStart = stored.lastIndexOf("row 79 stays");
  const aboveStart = stored.lastIndexOf("row 78 stays");

  await page.key("G");
  await page.quiet();
  const caret = await page.caret();
  const seen = await place(page);
  const last = [...seen.lines].reverse().find((line) => !line.gap && line.text.includes("row 79"));
  assert.ok(last, "row 79 is not drawn");
  last.innerHeight = seen.innerHeight;
  assert.equal(seen.status, "N");
  assert.equal(seen.focused, true, "the editor lost focus");
  assert.equal(caret.focus, lastStart, `caret ${caret.focus} is not at the start of the last line, ${lastStart}`);
  assert.equal(caret.anchor, caret.focus);
  onLine(seen.visual, last, "G");
  assert.equal((await hub.show(`tickets/${id}.md`)).rev, rev);

  await page.key("k");
  await page.quiet();
  const next = await page.caret();
  const after = await place(page);
  const landed = lineAt(after, next.focus);
  assert.ok(landed, `k landed at ${next.focus}, on no line`);
  landed.innerHeight = after.innerHeight;
  assert.equal(after.status, "N");
  assert.equal(after.focused, true, "the editor lost focus");
  // k keeps the column, 0, on the vim line above; the blank between paragraphs is not a line.
  assert.equal(next.focus, aboveStart, `k landed at ${next.focus}, not at the start of row 78, ${aboveStart}`);
  assert.equal(next.anchor, next.focus);
  assert.equal(landed.text.includes("row 78"), true, `k landed on ${JSON.stringify(landed.text)}`);
  onLine(after.visual, landed, "k");
  assert.equal((await hub.show(`tickets/${id}.md`)).rev, rev);
});

function paragraphs(n) {
  const lines = [];
  for (let i = 0; i < n; i += 1) lines.push(`Paragraph ${String(i).padStart(2, "0")} stays on its own row.`);
  return `${lines.join("\n\n")}\n`;
}

function fenced(n) {
  const note = "```comment c9 resolved\n:: 0\n@2026-10-05T16:00:00.000Z qa\nNote.\n```\n";
  return `${paragraphs(n)}\`\`\`\ncode\n\`\`\`\n\n${note}`;
}

async function openHash(page, hash, needle) {
  const since = page.frames.length;
  page.loads = (page.loads || 0) + 1;
  await page.session.send("Page.navigate", { url: `http://127.0.0.1:${page.port}/?load=${page.loads}#${hash}` });
  await page.until(
    () => page.frames.slice(since).some((frame) => frame.dir === "in" && frame.data && frame.data.type === "file"),
    `file for ${hash}`,
  );
  await page.until(() => page.eval(`[...document.querySelectorAll("#editor .md-line")].some((line) => line.textContent.includes(${JSON.stringify(needle)}))`), needle);
  await page.quiet();
}

async function armScroll(page) {
  await page.eval(`(() => {
    window.__scrollMin = window.scrollY;
    window.__scrollMax = window.scrollY;
    if (!window.__scrollWatch) {
      window.__scrollWatch = true;
      addEventListener("scroll", () => {
        window.__scrollMin = Math.min(window.__scrollMin, window.scrollY);
        window.__scrollMax = Math.max(window.__scrollMax, window.scrollY);
      }, true);
    }
    return true;
  })()`);
}

function view(page) {
  return page.eval(`(() => {
    const editor = document.getElementById("editor");
    const sel = getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    let rect = null;
    if (range && range.getClientRects) {
      const rects = [...range.getClientRects()];
      rect = rects.find((item) => item.height > 0 || item.width > 0) || null;
    }
    if (!rect && range && range.getBoundingClientRect) {
      const box = range.getBoundingClientRect();
      if (box && (box.height > 0 || box.width > 0)) rect = box;
    }
    // A br has no client rect. The caret is the line that holds the selection.
    let line = null;
    if (!rect && sel && sel.focusNode) {
      const node = sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement;
      line = node && node.closest ? node.closest(".md-line") : null;
    }
    const lineBox = line ? line.getBoundingClientRect() : null;
    const active = document.activeElement;
    return {
      scrollY: window.scrollY,
      scrollMin: window.__scrollMin,
      innerHeight: window.innerHeight,
      top: rect ? rect.top : (lineBox && lineBox.height > 0 ? lineBox.top : null),
      bottom: rect ? rect.bottom : (lineBox && lineBox.height > 0 ? lineBox.bottom : null),
      focused: !!(editor && (active === editor || editor.contains(active))),
      lines: [...editor.querySelectorAll(".md-line")].map((el) => el.textContent),
    };
  })()`);
}

// A person's pace: 150 ms between keys.
async function keys(page, list) {
  for (const key of list) {
    await page.key(key);
    await sleep(150);
  }
  await page.quiet();
}

function caretInView(seen, label) {
  assert.equal(seen.focused, true, `${label} editor lost focus`);
  assert.ok(seen.top != null && seen.bottom != null, `${label} caret has no line`);
  assert.ok(seen.top >= -1, `${label} caret top ${seen.top}`);
  assert.ok(seen.bottom <= seen.innerHeight + 1, `${label} caret bottom ${seen.bottom} window ${seen.innerHeight}`);
}

// The first non-blank of the last source line, which is the last vim line in these files.
function lastLineStart(text) {
  const end = text.endsWith("\n") ? text.length - 1 : text.length;
  let at = text.lastIndexOf("\n", end - 1) + 1;
  while (text[at] === " " || text[at] === "\t") at += 1;
  return at;
}

// The text with the word written where each command puts it (R111): i before the caret, a after
// the character under it, A at the end of the line, and o on a block opened below the line: a
// blank line, then the word's own line.
function written(text, at, entry, word) {
  const end = text.indexOf("\n", at) < 0 ? text.length : text.indexOf("\n", at);
  if (entry === "i") return { text: text.slice(0, at) + word + text.slice(at), caret: at + word.length };
  if (entry === "a") return { text: text.slice(0, at + 1) + word + text.slice(at + 1), caret: at + 1 + word.length };
  if (entry === "A") return { text: text.slice(0, end) + word + text.slice(end), caret: end + word.length };
  return { text: text.slice(0, end) + "\n\n" + word + text.slice(end), caret: end + 2 + word.length };
}

// The page may still hold typed letters in its own queue when quiet() returns, so the hub is
// read until it holds the expected bytes, for at most 3 s, and then compared.
async function storedAs(hub, file, expected) {
  const started = Date.now();
  let stored = await hub.show(file);
  while (stored.text !== expected && Date.now() - started < 3000) {
    await sleep(50);
    stored = await hub.show(file);
  }
  return stored;
}

async function drawnWith(page, line) {
  const started = Date.now();
  let seen = await view(page);
  while (!seen.lines.includes(line) && Date.now() - started < 3000) {
    await sleep(50);
    seen = await view(page);
  }
  return seen;
}

test("after G in a document or a ticket taller than the window, i, a, o, and A write every typed letter where the command puts it, and the page stays with the caret", { timeout: 180000 }, async (t) => {
  const { hub, page } = await setup(t);
  const long = paragraphs(50);
  const docPath = await hub.create("long.md", long);
  const ticket = await makeTicket(hub, "Long", long);
  const targets = [
    { hash: `${REPO}/doc/${docPath}`, file: docPath, label: "document" },
    { hash: `${REPO}/ticket/${ticket}`, file: `tickets/${ticket}.md`, label: "ticket" },
  ];
  const words = { i: "oneii", a: "oneaa", o: "oneoo", A: "onebb" };
  for (const target of targets) {
    for (const entry of ["i", "a", "o", "A"]) {
      const word = words[entry];
      const label = `${target.label} ${entry}`;
      await openHash(page, target.hash, "Paragraph 00");
      assert.equal(await page.clickOffset(0), true, label);
      await page.quiet();
      const before = await hub.show(target.file);
      await page.key("G");
      await page.quiet();
      const landed = await view(page);
      const at = await page.caret();
      const lastStart = lastLineStart(before.text);
      assert.equal(at.focus, lastStart, `${label}: G put the caret at ${at.focus}, not the first non-blank of the last line, ${lastStart}`);
      assert.equal(at.anchor, at.focus, label);
      assert.ok(landed.scrollY > 200, `${label} G scroll ${landed.scrollY}`);
      caretInView(landed, `${label} after G`);
      assert.ok(landed.top > landed.innerHeight * 0.4, `${label} G caret top ${landed.top}`);
      await armScroll(page);
      await keys(page, [entry, ...word]);
      const want = written(before.text, lastStart, entry, word);
      const stored = await storedAs(hub, target.file, want.text);
      assert.equal(stored.text, want.text, `${label} stored`);
      const after = await view(page);
      const typed = await page.caret();
      caretInView(after, label);
      assert.equal(typed.focus, want.caret, `${label} caret`);
      assert.ok(after.scrollMin > 100, `${label} scrolled to ${after.scrollMin}`);
      const line = want.text.slice(lastLineStart(want.text), want.text.length - 1);
      const painted = await drawnWith(page, line);
      assert.ok(painted.lines.includes(line), `${label}: no drawn line is ${JSON.stringify(line)}; the last ones are ${JSON.stringify(painted.lines.slice(-3))}`);
      assert.ok(painted.scrollMin > 100, `${label} scrolled to ${painted.scrollMin}`);
      caretInView(painted, `${label} painted`);
    }
  }
});

test("after G and dd in a document or a ticket taller than the window that ends in a fence and a comment, i writes every typed letter at the caret, and the page stays with the caret", { timeout: 180000 }, async (t) => {
  const { hub, page } = await setup(t);
  const fenceDoc = await hub.create("fenced.md", fenced(40));
  const fenceTicket = await makeTicket(hub, "Fenced", fenced(40));
  const targets = [
    { hash: `${REPO}/doc/${fenceDoc}`, file: fenceDoc, label: "document dd" },
    { hash: `${REPO}/ticket/${fenceTicket}`, file: `tickets/${fenceTicket}.md`, label: "ticket dd" },
  ];
  for (const target of targets) {
    await openHash(page, target.hash, "Paragraph 00");
    assert.equal(await page.clickOffset(0), true, target.label);
    await page.quiet();
    await page.key("G");
    await page.quiet();
    await page.key("d");
    await page.key("d");
    await page.quiet();
    const cut = await page.caret();
    const seen = await view(page);
    assert.notEqual(cut.focus, 0, `${target.label} caret ${cut.focus}`);
    assert.equal(cut.anchor, cut.focus, target.label);
    caretInView(seen, target.label);
    const afterCut = await hub.show(target.file);
    await armScroll(page);
    await keys(page, ["i", "h", "e", "l", "l", "o"]);
    const want = afterCut.text.slice(0, cut.focus) + "hello" + afterCut.text.slice(cut.focus);
    const stored = await storedAs(hub, target.file, want);
    assert.equal(stored.text, want, `${target.label} stored`);
    const after = await view(page);
    const typed = await page.caret();
    caretInView(after, `${target.label} typed`);
    assert.equal(typed.focus, cut.focus + 5, `${target.label} caret`);
    assert.ok(after.scrollMin > 100, `${target.label} scrolled to ${after.scrollMin}`);
  }
});
