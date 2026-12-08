import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { playVimChange, vimKey, vimMatchStarts, vimSubmit, visualBlockOffset, visualKeepGlyph, VIM_SEARCH_LIMIT } from "../src/vim.js";
import { backspace, caretAfterEdit, codeFenceBodies, codeSpanAt, commentStorageReason, commentThreads, createState, deleteForward, enterBreak, insert, linkSpanAt, plan, selectedSlice, skipHidden, vimGapLeave, sourceLine, undo } from "../src/doc.js";

const CARET = "‸";

function marked(text) {
  let doc = "";
  let cursor = null;
  let anchor = null;
  for (const ch of text) {
    if (ch === CARET) cursor = doc.length;
    else if (ch === "«") anchor = doc.length;
    else doc += ch;
  }
  if (cursor == null) throw new Error("missing caret");
  if (anchor == null) anchor = cursor;
  return { doc, cursor, anchor };
}

function show(doc, cursor, anchor = cursor) {
  let out = "";
  for (let i = 0; i <= doc.length; i += 1) {
    if (anchor !== cursor && i === anchor) out += "«";
    if (i === cursor) out += CARET;
    if (i < doc.length) out += doc[i];
  }
  return out;
}

function keyOf(item) {
  if (typeof item === "string") return { key: item, ctrl: false, meta: false, alt: false, shift: false };
  return { ctrl: false, meta: false, alt: false, shift: false, ...item };
}

function run(start, keys, opts = {}) {
  let { doc, cursor, anchor } = marked(start);
  let vim = opts.vim || {
    mode: opts.mode || "normal",
    input: { prefixRepeat: "", operator: null, motionRepeat: "", motion: null, keyBuffer: "" },
    register: { text: "", linewise: false },
    search: null,
    find: null,
    column: null,
    once: false,
  };
  const steps = [];
  for (const item of keys) {
    const result = vimKey({
      key: keyOf(item),
      vim,
      doc,
      anchor,
      cursor,
      raw: opts.raw === true,
      layout: opts.layout === true ? true : null,
      flag: opts.flag,
    });
    steps.push(result);
    vim = result.vim;
    let effect = result.effect;
    if (effect && effect.type === "repeat") {
      const played = playVimChange({
        vim,
        doc,
        cursor,
        anchor,
        raw: opts.raw === true,
        layout: opts.layout === true,
        count: Number.isInteger(effect.count) ? effect.count : null,
      });
      vim = played.vim;
      effect = played.effect;
      steps[steps.length - 1] = { ...result, vim, effect };
    }
    if (opts.type === true && !result.consumed && vim.recording && vim.mode === "insert" && !effect) {
      const key = keyOf(item);
      const loose = looseInsert(doc, cursor, key, opts.raw === true);
      if (loose) {
        doc = loose.doc;
        cursor = loose.cursor;
        anchor = loose.anchor;
        continue;
      }
    }
    if (opts.type === true && effect && effect.type === "word-delete") {
      const span = looseWord(doc, cursor);
      doc = doc.slice(0, span.from) + doc.slice(span.to);
      cursor = span.from;
      anchor = cursor;
      continue;
    }
    if (effect && effect.type === "view-motion" && effect.command === "h" && vim.mode === "visual") {
      const repeat = Number.isInteger(effect.repeat) && effect.repeat > 0 ? effect.repeat : 1;
      for (let n = 0; n < repeat; n += 1) {
        const landed = cursor <= 0 ? 0 : cursor - 1;
        const kept = visualKeepGlyph(doc, anchor, cursor, landed, true);
        anchor = kept.anchor;
        cursor = kept.cursor;
      }
      continue;
    }
    if (opts.type === true && effect && effect.type === "view-motion" && (effect.command === "h" || effect.command === "l")) {
      const repeat = Number.isInteger(effect.repeat) && effect.repeat > 0 ? effect.repeat : 1;
      const dir = effect.command === "h" ? -1 : 1;
      for (let n = 0; n < repeat; n += 1) {
        if (dir < 0) cursor = cursor <= 0 ? 0 : cursor - 1;
        else if (cursor < doc.length && doc[cursor] !== "\n" && doc[cursor] !== "\r") cursor += 1;
      }
      if (vim.mode !== "visual" && vim.mode !== "visual-line") anchor = cursor;
      continue;
    }
    if (!effect) continue;
    if (effect.type === "caret") {
      anchor = effect.anchor;
      cursor = effect.cursor;
    } else if (effect.type === "splice") {
      doc = doc.slice(0, effect.from) + effect.text + doc.slice(effect.to);
      cursor = effect.caret;
      anchor = cursor;
    } else if (effect.type === "scroll" && Number.isInteger(effect.cursor)) {
      cursor = effect.cursor;
      anchor = Number.isInteger(effect.anchor) ? effect.anchor : effect.cursor;
    } else if (effect.type === "forward-delete") {
      const next = deleteForward(createState(doc, cursor, anchor));
      doc = next.doc;
      cursor = next.cursor;
      anchor = next.anchor;
    } else if (effect.type === "backspace") {
      const next = backspace(createState(doc, cursor, anchor), opts.raw === true);
      doc = next.doc;
      cursor = next.cursor;
      anchor = next.anchor;
    }
  }
  return { doc, cursor, anchor, vim, steps, show: show(doc, cursor, anchor) };
}

function looseEnter(doc, cursor, raw) {
  if (raw) {
    const next = insert(createState(doc, cursor, cursor), "\n", false, true, true);
    return { doc: next.doc, cursor: next.cursor, anchor: next.cursor };
  }
  const brk = enterBreak(doc, cursor, cursor);
  const text = brk && typeof brk.text === "string" ? brk.text : "";
  let from = cursor;
  let to = cursor;
  if (brk && typeof brk.anchor === "number" && typeof brk.cursor === "number") {
    from = Math.min(brk.anchor, brk.cursor);
    to = Math.max(brk.anchor, brk.cursor);
  }
  if (text === "" && from === to) return { doc, cursor, anchor: cursor };
  const next = insert(createState(doc, to, from), text, false, false, true);
  if (!next || next.refused || typeof next.doc !== "string") return { doc, cursor, anchor: cursor };
  let at = next.cursor;
  if (typeof brk.caret === "number" && Array.isArray(next.changes)) {
    const mapped = caretAfterEdit(doc.length, next.changes, brk.caret, next.doc.length);
    if (mapped != null) at = mapped;
  }
  return { doc: next.doc, cursor: at, anchor: at };
}

function looseInsert(doc, cursor, key, raw) {
  if (key.ctrl || key.meta || key.alt) return null;
  if (key.key === "Backspace") {
    const next = backspace(createState(doc, cursor, cursor), raw);
    return { doc: next.doc, cursor: next.cursor, anchor: next.cursor };
  }
  if (key.key === "Delete") {
    const next = deleteForward(createState(doc, cursor, cursor));
    return { doc: next.doc, cursor: next.cursor, anchor: next.cursor };
  }
  if (key.key === "Enter") return looseEnter(doc, cursor, raw);
  if (key.key === "ArrowLeft") {
    const at = cursor <= 0 ? 0 : cursor - 1;
    return { doc, cursor: at, anchor: at };
  }
  if (key.key === "ArrowRight") {
    if (cursor < doc.length && doc[cursor] !== "\n" && doc[cursor] !== "\r") {
      return { doc, cursor: cursor + 1, anchor: cursor + 1 };
    }
    return { doc, cursor, anchor: cursor };
  }
  if (typeof key.key === "string" && key.key.length === 1) {
    const next = insert(createState(doc, cursor, cursor), key.key, false, raw, true);
    return { doc: next.doc, cursor: next.cursor, anchor: next.cursor };
  }
  return null;
}

function looseWord(doc, cursor) {
  const space = (ch) => /\s/.test(ch);
  const word = (ch) => /[A-Za-z0-9_]/.test(ch);
  let index = cursor;
  while (index > 0 && space(doc[index - 1])) index -= 1;
  if (index > 0) {
    const kind = word(doc[index - 1]);
    while (index > 0 && !space(doc[index - 1]) && word(doc[index - 1]) === kind) index -= 1;
  }
  if (index === cursor) return { from: Math.max(0, cursor - 1), to: cursor };
  return { from: index, to: cursor };
}

function last(out) {
  return out.steps[out.steps.length - 1];
}

function oneSplice(out) {
  const splices = out.steps.filter((step) => step.effect && step.effect.type === "splice");
  assert.equal(splices.length, 1);
  assert.equal(splices[0].match, "full");
  assert.equal(splices[0].consumed, true);
  assert.equal(Object.hasOwn(splices[0].effect, "group"), false);
  return splices[0].effect;
}

function assertView(out, command, repeat) {
  const effect = last(out).effect;
  assert.equal(last(out).match, "full");
  assert.equal(last(out).consumed, true);
  assert.equal(effect.type, "view-motion");
  assert.equal(effect.command, command);
  assert.equal(effect.repeat, repeat);
  assert.equal(Object.hasOwn(effect, "cursor"), false);
  assert.equal(Object.hasOwn(effect, "anchor"), false);
  assert.equal(Object.hasOwn(effect, "offset"), false);
}

test("sourceLine gives the source line around an offset, with or without its newline", () => {
  assert.deepEqual(sourceLine("alpha\nbeta\n", 7), { start: 6, end: 10, text: "beta", newline: true });
  assert.deepEqual(sourceLine("alpha", 2), { start: 0, end: 5, text: "alpha", newline: false });
});

test("codeSpanAt finds the inline code span around an offset on its line", () => {
  const line = "a `code` b";
  assert.deepEqual(codeSpanAt(line, 4), { open: 2, close: 7, start: 3, end: 7 });
  assert.deepEqual(codeSpanAt(line, 2), { open: 2, close: 7, start: 3, end: 7 });
  assert.deepEqual(codeSpanAt(line, 7), { open: 2, close: 7, start: 3, end: 7 });
  assert.equal(codeSpanAt(line, 8), null);
  assert.equal(codeSpanAt("plain", 1), null);
  assert.equal(codeSpanAt("``", 0), null);
  assert.equal(codeSpanAt("`a` `b`", 5).open, 4);
});

test("linkSpanAt finds a link or picture label around an offset, and not bare brackets", () => {
  const line = "see [text](https://x.test/p) now";
  const found = linkSpanAt(line, 6);
  assert.deepEqual(found, { start: 4, end: 28, labelStart: 5, labelEnd: 9 });
  assert.equal(linkSpanAt(line, 0), null);
  assert.equal(linkSpanAt(line, 28), null);
  assert.equal(linkSpanAt("see [text] now", 6), null);
  const image = "go ![alt](sample.svg) on";
  const picture = linkSpanAt(image, 5);
  assert.equal(picture.start, 3);
  assert.equal(picture.labelStart, 5);
  assert.equal(image.slice(picture.labelStart, picture.labelEnd), "alt");
});

test("skipHidden steps over a comment marker and the middle of a CRLF, and vim's lines leave the blank between paragraphs (R7, R38, R112, R113)", () => {
  assert.equal(skipHidden("one\n\ntwo\n", 4, "forward"), 4);
  assert.equal(skipHidden("one\n\ntwo\n", 4, "backward"), 4);
  assert.equal(skipHidden("one\n\ntwo\n", 4, "nearer"), 4);
  assert.equal(vimGapLeave("one\n\ntwo\n", 4, "forward"), 5);
  assert.equal(vimGapLeave("one\n\ntwo\n", 4, "backward"), 3);
  const comment = "See {c1}this{/c1} now.";
  assert.equal(skipHidden(comment, 5, "forward"), 8);
  assert.equal(skipHidden(comment, 16, "backward"), 12);
  assert.equal(skipHidden("red  \nblue\n", 4, "forward"), 4);
  assert.equal(skipHidden("red  \nblue\n", 5, "backward"), 5);
  assert.equal(skipHidden("alpha\r\nbeta\r\n", 6, "forward"), 7);
  assert.equal(skipHidden("alpha\r\nbeta\r\n", 6, "backward"), 5);
});

// AGENTS.md: vim keys are matched by src/vim.js and the page applies the effect.
// So the matcher reads the model from doc.js and nothing from the page.
test("src/vim.js imports the model from doc.js and nothing from the page", () => {
  const src = readFileSync(new URL("../src/vim.js", import.meta.url), "utf8");
  assert.match(src, /from "\.\/doc\.js"/);
  assert.doesNotMatch(src, /editor\.js|codemirror|CodeMirror/);
  assert.doesNotMatch(src, /\bdocument\b|\bwindow\b/);
  const editor = readFileSync(new URL("../src/editor.js", import.meta.url), "utf8");
  assert.equal(editor.includes("vimKey"), true);
});

test("vimKey leaves the state it was given unchanged", () => {
  const vim = {
    mode: "normal",
    input: { prefixRepeat: "2", operator: "d", motionRepeat: "", motion: null, keyBuffer: "" },
  };
  const snapshot = structuredClone(vim);
  const doc = "alpha\n";
  vimKey({ key: { key: "w" }, vim, doc, cursor: 0, anchor: 0 });
  assert.deepEqual(vim, snapshot);
});

test("with vim keys off a key is not taken, and a pending operator stays", () => {
  const vim = {
    mode: "normal",
    input: { prefixRepeat: "", operator: "d", motionRepeat: "", motion: null, keyBuffer: "g" },
  };
  const out = vimKey({
    flag: false,
    key: { key: "j" },
    vim,
    doc: "al pha\n\nbeta\n",
    cursor: 2,
    anchor: 2,
    raw: false,
    layout: true,
  });
  assert.equal(out.match, "none");
  assert.equal(out.consumed, false);
  assert.equal(out.effect, null);
  assert.equal(out.vim.input.operator, "d");
  assert.equal(out.vim.input.keyBuffer, "g");
  const letter = run("‸alpha\n", ["x"], { flag: false });
  assert.equal(letter.steps[0].consumed, false);
  assert.equal(letter.steps[0].effect, null);
  assert.equal(letter.doc, "alpha\n");
});

test("VK.1: an operator waits for its motion, and dw writes one splice", () => {
  const out = run("al‸pha beta\n", ["d", "w"]);
  assert.equal(out.steps[0].match, "full");
  assert.equal(out.steps[0].effect, null);
  assert.equal(out.steps[0].vim.input.operator, "d");
  assert.equal(out.steps.filter((step) => step.effect && step.effect.type === "splice").length, 1);
  assert.equal(out.show, "al‸beta\n");
});

test("VK.2: g waits for the next key and changes nothing", () => {
  const out = run("‸alpha\n", ["g"]);
  assert.equal(out.steps[0].match, "partial");
  assert.equal(out.steps[0].consumed, true);
  assert.equal(out.steps[0].effect, null);
  assert.equal(out.vim.input.keyBuffer, "g");
  assert.equal(out.show, "‸alpha\n");
  assert.equal(out.doc, "alpha\n");
});

test("VK.3: a key that is not a motion cancels the operator, and the next key runs alone", () => {
  const out = run("‸alpha beta\n", ["d", "Q", "w"]);
  assert.equal(out.steps[1].match, "none");
  assert.equal(out.steps[1].consumed, true);
  assert.equal(out.steps[1].effect, null);
  assert.equal(out.vim.input.operator, null);
  assert.equal(out.vim.input.keyBuffer, "");
  assert.equal(out.doc, "alpha beta\n");
  assert.equal(out.show, "alpha ‸beta\n");
});

test("modifier key keeps a pending operator", () => {
  const held = {
    mode: "insert",
    input: { prefixRepeat: "2", operator: "d", motionRepeat: "4", motion: null, keyBuffer: "g" },
    register: { text: "kept", linewise: true },
    search: { pattern: "a", forward: false, whole: true },
    number: false,
    find: { ch: "x", forward: false, till: true },
    column: 4,
    once: true,
    strokes: [],
    change: null,
    recording: null,
    replaying: false,
  };
  for (const name of ["Shift", "Control", "Alt", "Meta"]) {
    for (const ctrl of [false, true]) {
      const key = { key: name, ctrl, meta: name === "Meta", alt: name === "Alt", shift: name === "Shift" };
      const out = vimKey({ key, vim: held, doc: "alpha beta\n", cursor: 2, anchor: 2 });
      assert.equal(out.match, "none", name);
      assert.equal(out.consumed, false, name);
      assert.equal(out.effect, null, name);
      assert.deepEqual(out.vim, held, name);
    }
    const cut = run("al‸pha beta\n", ["d", { key: name, ctrl: name === "Control" }, { key: "ArrowRight", ctrl: true }]);
    const step = cut.steps[1];
    assert.equal(step.match, "none", name);
    assert.equal(step.consumed, false, name);
    assert.equal(step.effect, null, name);
    assert.equal(step.vim.input.prefixRepeat, "", name);
    assert.equal(step.vim.input.operator, "d", name);
    assert.equal(step.vim.input.motionRepeat, "", name);
    assert.equal(step.vim.input.keyBuffer, "", name);
    assert.equal(cut.show, "al‸beta\n", name);
    const effect = oneSplice(cut);
    assert.equal(effect.caret, 2, name);
    assert.equal(effect.text, "", name);
  }
  const prefix = run("‸a b c d e\n", ["2", "d", { key: "Shift" }, "w"]);
  assert.equal(prefix.steps[2].vim.input.prefixRepeat, "2");
  assert.equal(prefix.steps[2].vim.input.operator, "d");
  assert.equal(prefix.steps[2].consumed, false);
  assert.equal(prefix.show, "‸c d e\n");
  const motion = run("‸a b c d e\n", ["d", "3", { key: "Alt", ctrl: true }, "w"]);
  assert.equal(motion.steps[2].vim.input.operator, "d");
  assert.equal(motion.steps[2].vim.input.keyBuffer, "3");
  assert.equal(motion.steps[2].vim.input.motionRepeat, "");
  assert.equal(motion.show, "‸d e\n");
  const buffer = run("al‸pha\nbeta\n", ["g", { key: "Meta" }]);
  assert.equal(buffer.steps[1].match, "none");
  assert.equal(buffer.steps[1].consumed, false);
  assert.equal(buffer.steps[1].effect, null);
  assert.equal(buffer.vim.input.keyBuffer, "g");
  const other = run("al‸pha beta\n", ["d", "Q", { key: "ArrowRight", ctrl: true }]);
  assert.equal(other.steps[1].match, "none");
  assert.equal(other.steps[1].consumed, true);
  assert.equal(other.steps[1].effect, null);
  assert.equal(other.steps[1].vim.input.operator, null);
  assert.equal(other.steps[1].vim.input.keyBuffer, "");
  assert.equal(other.doc, "alpha beta\n");
  const lower = run("al‸pha beta\n", ["d", { key: "shift" }]);
  assert.equal(lower.steps[1].consumed, true);
  assert.equal(lower.steps[1].vim.input.operator, null);
});

test("VK.4: counts before an operator and before its motion multiply", () => {
  for (const keys of [["3", "d", "2", "w"], ["2", "d", "3", "w"], ["6", "d", "w"]]) {
    const out = run("‸a b c d e f g h\n", keys);
    assert.equal(out.steps.filter((step) => step.effect && step.effect.type === "splice").length, 1);
    assert.equal(out.show, "‸g h\n");
  }
  for (const keys of [["3", "d", "w"], ["d", "3", "w"]]) {
    const out = run("‸a b c d e\n", keys);
    assert.equal(out.show, "‸d e\n");
  }
});

test("VK.5: 0 alone is the first column, and after another digit it is part of a count", () => {
  const zero = run("abc‸def\n", ["0"]);
  assert.equal(zero.show, "‸abcdef\n");
  assert.equal(zero.vim.input.prefixRepeat, "");
  assert.equal(zero.vim.input.keyBuffer, "");
  const ten = run("‸abcdefghijkl\n", ["1", "0", "l"]);
  assert.equal(ten.steps[0].match, "partial");
  assert.equal(ten.steps[1].match, "partial");
  assert.equal(ten.steps[1].vim.input.keyBuffer, "10");
  assertView(ten, "l", 10);
  assert.equal(ten.doc, "abcdefghijkl\n");
  assert.equal(ten.cursor, 0);
});

test("VK.6: a count stops at 10000", () => {
  const out = run(`${CARET}${"a".repeat(12000)}`, ["1", "2", "0", "0", "0", "x"]);
  assert.equal(last(out).match, "full");
  const effect = oneSplice(out);
  assert.equal(effect.from, 0);
  assert.equal(effect.to, 10000);
  assert.equal(effect.text, "");
  assert.equal(effect.caret, 0);
  assert.equal(out.show, `${CARET}${"a".repeat(2000)}`);
});

test("VK.7: a second, different operator cancels the first", () => {
  const out = run("‸alpha beta\n", ["d", "c", "w"]);
  assert.equal(out.steps[1].match, "none");
  assert.equal(out.steps[1].effect, null);
  assert.equal(out.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);
  assert.equal(out.doc, "alpha beta\n");
  assert.equal(out.show, "alpha ‸beta\n");
});

test("VK.8: u after an operator cancels it and does not undo", () => {
  const cut = run("al‸pha beta\n", ["d", "w"]);
  assert.equal(cut.show, "al‸beta\n");
  const out = run("al‸beta\n", ["d", "u"], { vim: { ...cut.vim, input: { prefixRepeat: "", operator: null, motionRepeat: "", motion: null, keyBuffer: "" }, register: cut.vim.register } });
  assert.equal(out.steps[1].match, "none");
  assert.equal(out.steps[1].consumed, true);
  assert.equal(out.steps[1].effect, null);
  assert.equal(out.doc, "albeta\n");
  assert.equal(out.show, "al‸beta\n");
});

test("VK.16: a doubled quote names the unnamed register, so it changes nothing before yy and p", () => {
  const partial = run("‸alpha\nbeta\n", ['"']);
  assert.equal(partial.steps[0].match, "partial");
  assert.equal(partial.steps[0].consumed, true);
  assert.equal(partial.vim.input.keyBuffer, '"');
  assert.equal(partial.show, "‸alpha\nbeta\n");
  const accepted = run("‸alpha\nbeta\n", ['"', '"']);
  assert.equal(accepted.steps[1].match, "full");
  assert.equal(accepted.steps[1].effect, null);
  assert.equal(accepted.vim.input.keyBuffer, "");
  assert.equal(accepted.doc, "alpha\nbeta\n");
  // alpha and beta are one rendered block. The cell's duplicate is the raw source line.
  const put = run("‸alpha\nbeta\n", ['"', '"', "y", "y", "p"], { raw: true });
  assert.equal(put.show, "alpha\n‸alpha\nbeta\n");
  const inserted = put.steps.filter((step) => step.effect && step.effect.type === "splice" && step.effect.from === step.effect.to);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].effect.text, "alpha\n");
});

test("VN.1: h and l are page steps, and a counted l moves that many characters", () => {
  const right = run("al‸pha\n", ["l"]);
  assertView(right, "l", 1);
  assert.equal(right.show, "al‸pha\n");
  const left = run("al‸pha\n", ["h"]);
  assertView(left, "h", 1);
  const three = run("al‸pha\n", ["3", "l"]);
  assert.equal(three.show, "alph‸a\n");
  assert.equal(last(three).effect.type, "caret");
  assert.equal(three.doc, "alpha\n");
});

test("VN.2: Backspace and Space are h and l, and Delete is x", () => {
  const back = run("al‸pha\n", ["Backspace"]);
  assertView(back, "h", 1);
  assert.equal(back.doc, "alpha\n");
  const space = run("al‸pha\n", [" "]);
  assertView(space, "l", 1);
  assert.equal(space.doc, "alpha\n");
  const del = run("al‸pha\n", ["Delete"]);
  assert.equal(del.steps[0].effect.type, "forward-delete");
  assert.equal(del.show, "al‸ha\n");
});

test("VN.3: j moves by rendered block, and in raw by source line", () => {
  const joined = run("al‸pha\nbeta\n", ["j"]);
  assert.equal(joined.show, "al‸pha\nbeta\n");
  assert.equal(joined.vim.mode, "normal");
  const blocks = run("al‸pha\n\nbeta\n", ["j"]);
  assert.equal(blocks.show, "alpha\n\nbe‸ta\n");
  const raw = run("al‸pha\nbeta\n", ["j"], { raw: true });
  assert.equal(raw.show, "alpha\nbe‸ta\n");
});

test("VN.4: ArrowDown and Ctrl-N are j, and ArrowUp and Ctrl-P are k", () => {
  const start = `‸${"x".repeat(40)}\n\nnext\n`;
  const down = run(start, ["ArrowDown"]);
  assert.equal(down.show, `${"x".repeat(40)}\n\n‸next\n`);
  const ctrl = run(start, [{ key: "n", ctrl: true }]);
  assert.equal(ctrl.show, `${"x".repeat(40)}\n\n‸next\n`);
  const up = run(down.show, ["ArrowUp"]);
  assert.equal(up.cursor, 0);
  const ctrlUp = run(down.show, [{ key: "p", ctrl: true }]);
  assert.equal(ctrlUp.cursor, 0);
});

test("VN.5: j keeps the column across blocks, and h clears the kept column", () => {
  // A paragraph is one vim line. The column crosses blocks, and raw source lines.
  const joined = run("alpha‸\nab\nalpha\n", ["j"]);
  assert.equal(joined.show, "alpha‸\nab\nalpha\n");
  const once = run("alpha‸\n\nab\n\nalpha\n", ["j"]);
  assert.equal(once.show, "alpha\n\na‸b\n\nalpha\n");
  assert.equal(once.vim.column, 5);
  const twice = run("alpha‸\n\nab\n\nalpha\n", ["j", "j"]);
  assert.equal(twice.show, "alpha\n\nab\n\nalph‸a\n");
  assert.equal(twice.vim.column, 5);
  const raw = run("alpha‸\nab\nalpha\n", ["j", "j"], { raw: true });
  assert.equal(raw.show, "alpha\nab\nalph‸a\n");
  const cleared = run("alpha‸\n\nab\n\nalpha\n", ["j", "h"]);
  assert.equal(cleared.steps[1].effect.command, "h");
  assert.equal(cleared.vim.column, null);
  const placed = vimKey({
    key: { key: "j" },
    vim: cleared.vim,
    doc: cleared.doc,
    cursor: cleared.cursor - 1,
    anchor: cleared.cursor - 1,
    raw: false,
    layout: null,
  });
  assert.equal(show(cleared.doc, placed.effect.cursor), "alpha\n\nab\n\n‸alpha\n");
});

test("VN.6: gj and gk are measured by the page with a layout, and are j and k without one", () => {
  const moved = run("al‸pha\n\nbeta\n", ["g", "j"]);
  assert.equal(moved.show, "alpha\n\nbe‸ta\n");
  const view = run("al‸pha\n\nbeta\n", ["g", "j"], { layout: true });
  assertView(view, "gj", 1);
  assert.equal(view.show, "al‸pha\n\nbeta\n");
  const down = run("al‸pha\n\nbeta\n", ["g", "ArrowDown"], { layout: true });
  assertView(down, "gj", 1);
  const up = run("alpha\n\nbe‸ta\n", ["g", "ArrowUp"], { layout: true });
  assertView(up, "gk", 1);
  assert.equal(Object.hasOwn(up.steps[1].effect, "cursor"), false);
});

test("VN.7: w, e, b, and ge stop at punctuation", () => {
  assert.equal(run("‸alpha, beta\n", ["w"]).show, "alpha‸, beta\n");
  assert.equal(run("‸alpha, beta\n", ["e"]).show, "alph‸a, beta\n");
  assert.equal(run("alpha, be‸ta\n", ["b"]).show, "alpha, ‸beta\n");
  assert.equal(run("alpha, be‸ta\n", ["g", "e"]).show, "alpha‸, beta\n");
  assert.equal(run("‸alpha\n", ["e"]).show, "alph‸a\n");
});

test("VN.8: W, E, and gE run to whitespace, so punctuation stays on the word", () => {
  assert.equal(run("‸alpha,beta gamma\n", ["W"]).show, "alpha,beta ‸gamma\n");
  assert.equal(run("‸alpha,beta gamma\n", ["w"]).show, "alpha‸,beta gamma\n");
  assert.equal(run("‸alpha,beta gamma\n", ["E"]).show, "alpha,bet‸a gamma\n");
  assert.equal(run("‸alpha,beta gamma\n", ["e"]).show, "alph‸a,beta gamma\n");
  assert.equal(run("one alpha,be‸ta\n", ["g", "E"]).show, "on‸e alpha,beta\n");
  assert.equal(run("one alpha,be‸ta\n", ["g", "e"]).show, "one alpha‸,beta\n");
});

test("VN.9: w leaves the line for the next word", () => {
  assert.equal(run("al‸pha\nbeta\n", ["w"]).show, "alpha\n‸beta\n");
  assert.equal(run("alpha be‸ta\n\ngamma\n", ["w"]).show, "alpha beta\n\n‸gamma\n");
  // Stock vim: from the last word of the file there is no next word, so w stops on its last letter.
  assert.equal(run("alpha be‸ta\n", ["w"]).show, "alpha bet‸a\n");
  assert.equal(run("alpha be‸ta\n", ["W"]).show, "alpha bet‸a\n");
  assert.equal(run("alpha be‸ta\n", ["d", "w"]).doc, "alpha be\n");
});

test("VN.10: Ctrl-Backspace is B, Ctrl-Space is W, Shift-Space is w, and Shift-Backspace is b", () => {
  const back = run("alpha be‸ta\n", [{ key: "Backspace", ctrl: true }]);
  assert.equal(back.show, "alpha ‸beta\n");
  assert.equal(back.doc, "alpha beta\n");
  assert.equal(run("alpha be‸ta,gamma delta\n", [{ key: " ", ctrl: true }]).show, "alpha beta,gamma ‸delta\n");
  assert.equal(run("‸alpha beta\n", [{ key: " ", shift: true }]).show, "alpha ‸beta\n");
  assert.equal(run("alpha be‸ta\n", [{ key: "Backspace", shift: true }]).show, "alpha ‸beta\n");
});

// Shift+arrow is w and b. The caret stays collapsed and the text is unchanged.
// With the flag off the key is not taken, so the editor can extend the selection.
test("Shift+right and Shift+left move like w and b and leave the caret collapsed", () => {
  const sample = "alpha beta gamma\n\nsecond line here\n";
  const right = run(show(sample, 0), [{ key: "ArrowRight", shift: true }]);
  assert.equal(right.show, "alpha ‸beta gamma\n\nsecond line here\n");
  assert.equal(right.show, run(show(sample, 0), ["w"]).show);
  assert.equal(right.anchor, right.cursor);
  assert.equal(right.doc, sample);
  assert.equal(right.vim.mode, "normal");
  assert.equal(last(right).match, "full");
  assert.equal(last(right).consumed, true);
  assert.equal(last(right).effect.type, "caret");
  assert.equal(last(right).effect.anchor, last(right).effect.cursor);
  assert.equal(right.steps.some((step) => step.effect && step.effect.type === "splice"), false);

  const back = run(right.show, [{ key: "ArrowLeft", shift: true }]);
  assert.equal(back.show, "‸alpha beta gamma\n\nsecond line here\n");
  assert.equal(back.show, run(right.show, ["b"]).show);
  assert.equal(back.anchor, back.cursor);
  assert.equal(back.doc, sample);
  assert.equal(back.vim.mode, "normal");
  assert.equal(last(back).effect.type, "caret");
  assert.equal(back.steps.some((step) => step.effect && step.effect.type === "splice"), false);

  const counted = run(show(sample, 0), ["2", { key: "ArrowRight", shift: true }]);
  assert.equal(counted.show, run(show(sample, 0), ["2", "w"]).show);
  assert.equal(counted.show, "alpha beta ‸gamma\n\nsecond line here\n");
  assert.equal(counted.anchor, counted.cursor);
  assert.equal(counted.doc, sample);
  assert.equal(counted.vim.mode, "normal");
  assert.equal(counted.vim.input.prefixRepeat, "");
  const fromHere = sample.indexOf("here");
  const countedBack = run(show(sample, fromHere), ["2", { key: "ArrowLeft", shift: true }]);
  assert.equal(countedBack.show, "alpha beta gamma\n\n‸second line here\n");
  assert.equal(countedBack.show, run(show(sample, fromHere), ["2", "b"]).show);
  assert.equal(countedBack.anchor, countedBack.cursor);
  assert.equal(countedBack.doc, sample);

  for (const raw of [false, true]) {
    for (let cursor = 0; cursor <= sample.length; cursor += 1) {
      const start = show(sample, cursor);
      const opts = { raw };
      const forward = run(start, [{ key: "ArrowRight", shift: true }], opts);
      const word = run(start, ["w"], opts);
      assert.equal(forward.show, word.show, `right raw=${raw} at ${cursor}`);
      assert.equal(forward.doc, sample, `right raw=${raw} at ${cursor}`);
      assert.equal(forward.anchor, forward.cursor, `right raw=${raw} at ${cursor}`);
      const backward = run(start, [{ key: "ArrowLeft", shift: true }], opts);
      const prev = run(start, ["b"], opts);
      assert.equal(backward.show, prev.show, `left raw=${raw} at ${cursor}`);
      assert.equal(backward.doc, sample, `left raw=${raw} at ${cursor}`);
      assert.equal(backward.anchor, backward.cursor, `left raw=${raw} at ${cursor}`);
    }
  }

  const plainRight = run("‸alpha beta\n", ["ArrowRight"]);
  assertView(plainRight, "l", 1);
  assert.equal(plainRight.show, "‸alpha beta\n");
  assert.equal(plainRight.doc, "alpha beta\n");
  const plainLeft = run("a‸lpha beta\n", ["ArrowLeft"]);
  assertView(plainLeft, "h", 1);
  assert.equal(plainLeft.show, "a‸lpha beta\n");
  const altRight = run("alp‸ha beta\n", [{ key: "ArrowRight", shift: true, alt: true }]);
  assertView(altRight, "l", 1);
  assert.equal(altRight.show, "alp‸ha beta\n");
  const altLeft = run("alp‸ha beta\n", [{ key: "ArrowLeft", shift: true, alt: true }]);
  assertView(altLeft, "h", 1);
  assert.equal(altLeft.show, "alp‸ha beta\n");

  for (const key of ["ArrowRight", "ArrowLeft"]) {
    const off = run("‸alpha beta gamma\n", [{ key, shift: true }], { flag: false });
    assert.equal(off.steps[0].match, "none");
    assert.equal(off.steps[0].consumed, false);
    assert.equal(off.steps[0].effect, null);
    assert.equal(off.show, "‸alpha beta gamma\n");
    assert.equal(off.doc, "alpha beta gamma\n");
    assert.equal(off.vim.mode, "normal");
  }
});

// Shift+↓ and Shift+↑ are Ctrl-F and Ctrl-B. The caret stays collapsed and the text is unchanged.
// With the flag off the key is not taken, so the editor can extend the selection.
test("Shift+down and Shift+up page like Ctrl-F and Ctrl-B and leave the caret collapsed", () => {
  let doc = "";
  const starts = [];
  for (let i = 0; i < 25; i += 1) {
    if (i) doc += "\n\n";
    starts.push(doc.length);
    doc += `p${i}`;
  }
  doc += "\n";
  const start = `${CARET}${doc}`;

  const down = run(start, [{ key: "ArrowDown", shift: true }]);
  const page = run(start, [{ key: "f", ctrl: true }]);
  const one = run(start, ["j"]);
  assert.equal(down.show, page.show);
  assert.equal(down.cursor, starts[20]);
  assert.equal(one.cursor, starts[1]);
  assert.ok(down.cursor > one.cursor, `Shift+↓ landed at ${down.cursor}, one line at ${one.cursor}`);
  assert.equal(down.anchor, down.cursor);
  assert.equal(down.doc, doc);
  assert.equal(down.vim.mode, "normal");
  assert.equal(down.vim.column, page.vim.column);
  assert.equal(last(down).match, "full");
  assert.equal(last(down).consumed, true);
  assert.equal(last(down).effect.type, "caret");
  assert.equal(last(down).effect.anchor, last(down).effect.cursor);
  assert.equal(down.steps.some((step) => step.effect && step.effect.type === "splice"), false);
  assert.equal(run(start, ["ArrowDown"]).show, one.show);

  const up = run(down.show, [{ key: "ArrowUp", shift: true }]);
  const back = run(down.show, [{ key: "b", ctrl: true }]);
  assert.equal(up.show, back.show);
  assert.equal(up.cursor, starts[0]);
  assert.equal(up.anchor, up.cursor);
  assert.equal(up.doc, doc);
  assert.equal(up.vim.mode, "normal");
  assert.equal(up.vim.column, back.vim.column);
  assert.equal(last(up).effect.type, "caret");
  assert.equal(last(up).effect.anchor, last(up).effect.cursor);
  assert.equal(up.steps.some((step) => step.effect && step.effect.type === "splice"), false);

  const counted = run(start, ["2", { key: "ArrowDown", shift: true }]);
  assert.equal(counted.show, run(start, ["2", { key: "f", ctrl: true }]).show);
  assert.equal(counted.cursor, starts[24]);
  assert.ok(counted.cursor > down.cursor);
  assert.equal(counted.anchor, counted.cursor);
  assert.equal(counted.doc, doc);
  assert.equal(counted.vim.mode, "normal");
  assert.equal(counted.vim.input.prefixRepeat, "");

  const short = "alpha\n\nbeta\n";
  const at = show(short, 2);
  const shortDown = run(at, [{ key: "ArrowDown", shift: true }]);
  assert.equal(shortDown.show, run(at, [{ key: "f", ctrl: true }]).show);
  assert.equal(shortDown.anchor, shortDown.cursor);
  assert.equal(shortDown.doc, short);
  assert.equal(shortDown.steps.some((step) => step.effect && step.effect.type === "splice"), false);
  const shortUp = run(shortDown.show, [{ key: "ArrowUp", shift: true }]);
  assert.equal(shortUp.show, run(shortDown.show, [{ key: "b", ctrl: true }]).show);
  assert.equal(shortUp.anchor, shortUp.cursor);
  assert.equal(shortUp.doc, short);

  const viewDown = run(start, [{ key: "ArrowDown", shift: true }], { layout: true });
  const viewPage = run(start, [{ key: "f", ctrl: true }], { layout: true });
  assertView(viewDown, "ctrl-f", 1);
  assert.deepEqual(viewDown.steps[0].effect, viewPage.steps[0].effect);
  assert.equal(viewDown.show, start);
  assert.equal(viewDown.doc, doc);
  assert.equal(viewDown.anchor, viewDown.cursor);
  const viewUp = run(down.show, [{ key: "ArrowUp", shift: true }], { layout: true });
  const viewBack = run(down.show, [{ key: "b", ctrl: true }], { layout: true });
  assertView(viewUp, "ctrl-b", 1);
  assert.deepEqual(viewUp.steps[0].effect, viewBack.steps[0].effect);
  assert.equal(viewUp.show, down.show);
  assert.equal(viewUp.doc, doc);
  const viewCount = run(start, ["2", { key: "ArrowDown", shift: true }], { layout: true });
  assertView(viewCount, "ctrl-f", 2);

  const rawDoc = Array.from({ length: 30 }, (_, i) => `L${i}`).join("\n") + "\n";
  const rawStart = `${CARET}${rawDoc}`;
  const rawDown = run(rawStart, [{ key: "ArrowDown", shift: true }], { raw: true });
  const rawPage = run(rawStart, [{ key: "f", ctrl: true }], { raw: true });
  const rawOne = run(rawStart, ["j"], { raw: true });
  assert.equal(rawDown.show, rawPage.show);
  assert.equal(rawDown.doc.slice(rawDown.cursor, rawDown.cursor + 3), "L20");
  assert.ok(rawDown.cursor > rawOne.cursor);
  assert.equal(rawDown.anchor, rawDown.cursor);
  assert.equal(rawDown.doc, rawDoc);
  const rawUp = run(rawDown.show, [{ key: "ArrowUp", shift: true }], { raw: true });
  assert.equal(rawUp.show, rawStart);
  assert.equal(rawUp.show, run(rawDown.show, [{ key: "b", ctrl: true }], { raw: true }).show);
  assert.equal(rawUp.doc, rawDoc);
  assert.equal(rawUp.anchor, rawUp.cursor);

  const altDown = run(start, [{ key: "ArrowDown", shift: true, alt: true }]);
  assert.equal(altDown.show, one.show);
  assert.equal(altDown.doc, doc);
  const altUp = run(down.show, [{ key: "ArrowUp", shift: true, alt: true }]);
  assert.equal(altUp.cursor, starts[19]);
  assert.equal(altUp.doc, doc);

  for (const key of ["ArrowDown", "ArrowUp"]) {
    const off = run(start, [{ key, shift: true }], { flag: false });
    assert.equal(off.steps[0].match, "none");
    assert.equal(off.steps[0].consumed, false);
    assert.equal(off.steps[0].effect, null);
    assert.equal(off.show, start);
    assert.equal(off.doc, doc);
    assert.equal(off.vim.mode, "normal");
  }

  const visual = run(start, [{ key: "ArrowDown", shift: true }], { mode: "visual" });
  const visualPage = run(start, [{ key: "f", ctrl: true }], { mode: "visual" });
  assert.equal(visual.show, visualPage.show);
  assert.equal(visual.anchor, 0);
  // The normal caret sits on the glyph. Character visual stores the exclusive end
  // one unit later, and the block covers that glyph.
  assert.equal(visualBlockOffset(doc, visual.anchor, visual.cursor, visual.vim.mode), page.cursor);
  assert.ok(page.cursor >= visual.anchor && page.cursor < visual.cursor);
  assert.notEqual(visual.anchor, visual.cursor);
  assert.equal(visual.doc, doc);
  assert.equal(visual.vim.mode, "visual");
  assert.equal(visual.steps.some((step) => step.effect && step.effect.type === "splice"), false);
  const visualUp = run(visual.show, [{ key: "ArrowUp", shift: true }], { mode: "visual", vim: visual.vim });
  assert.equal(visualUp.show, run(visual.show, [{ key: "b", ctrl: true }], { mode: "visual", vim: visual.vim }).show);
  assert.equal(visualUp.doc, doc);

  const cut = run(start, ["d", { key: "ArrowDown", shift: true }]);
  const cutPage = run(start, ["d", { key: "f", ctrl: true }]);
  assert.equal(cut.show, cutPage.show);
  assert.notEqual(cut.doc, doc);
  assert.equal(cut.anchor, cut.cursor);
  assert.equal(cut.vim.mode, "normal");
});

test("VN.11: 0 is the first column, and ^ the first non-blank, which is a list or heading marker", () => {
  assert.equal(run("  al‸pha\n", ["0"]).show, "‸  alpha\n");
  assert.equal(run("  al‸pha\n", ["^"]).show, "  ‸alpha\n");
  assert.equal(run("- al‸pha\n", ["^"]).show, "‸- alpha\n");
  assert.equal(run("# Ti‸tle\n", ["^"]).show, "‸# Title\n");
});

// The block covers a glyph, so $ lands on the last glyph of the line, a space included.
test("VN.12: $ puts the block on the last glyph of the line, trailing spaces included", () => {
  const spaced = run("‸alpha \n", ["$"]);
  assert.equal(spaced.show, "alpha‸ \n");
  const broken = run("r‸ed  \nblue\n", ["$"]);
  assert.equal(broken.show, "red ‸ \nblue\n");
  assert.equal(broken.cursor, 4);
});

// The Normal block covers the last glyph. x deletes that glyph and leaves the break.
test("the block covers the last glyph: $, l, j, and k stop on it, x deletes it, and x on a line break does nothing", () => {
  assert.equal(run("a‸lpha\n", ["$"]).show, "alph‸a\n");
  assert.equal(run("alpha b‸eta\n\ngamma\n", ["$"]).show, "alpha bet‸a\n\ngamma\n");
  assert.equal(run("- o‸ne\n- two\n", ["$"]).show, "- on‸e\n- two\n");
  assert.equal(run("‸alpha \n", ["$"]).show, "alpha‸ \n");
  const stayed = run("alph‸a\n\ngamma\n", ["l"]);
  assert.equal(stayed.show, "alph‸a\n\ngamma\n");
  assert.equal(last(stayed).match, "full");
  assert.equal(last(stayed).consumed, true);
  assert.equal(last(stayed).effect, null);
  assert.equal(run("# Hi\nA longer parag‸raph line.\n", ["k"]).show, "# H‸i\nA longer paragraph line.\n");
  assert.equal(run("A longer parag‸raph line.\n\nShort.\n", ["j"]).show, "A longer paragraph line.\n\nShort‸.\n");

  const cut = run("alpha b‸eta\n\ngamma\n", ["$", "x"]);
  assert.equal(cut.doc, "alpha bet\n\ngamma\n");
  assert.equal(cut.show, "alpha be‸t\n\ngamma\n");
  assert.equal(last(cut).effect.type, "splice");
  assert.equal(last(cut).effect.yank.text, "a");
  const list = run("- o‸ne\n- two\n", ["$", "x"]);
  assert.equal(list.doc, "- on\n- two\n");
  assert.equal(list.show, "- o‸n\n- two\n");
  const tail = run("a‸lpha\n", ["$", "x"]);
  assert.equal(tail.doc, "alph\n");
  assert.equal(tail.show, "alp‸h\n");
  const space = run("‸alpha \n", ["$", "x"]);
  assert.equal(space.doc, "alpha\n");
  assert.equal(space.show, "alph‸a\n");

  const empty = run("‸\n", ["x"]);
  assert.equal(empty.doc, "\n");
  assert.equal(empty.show, "‸\n");
  assert.equal(last(empty).effect, null);
  const gap = run("alpha‸\n\ngamma\n", ["x"]);
  assert.equal(gap.doc, "alpha\n\ngamma\n");
  assert.equal(last(gap).effect, null);
  const between = run("alpha\n‸\nbeta\n", ["x"]);
  assert.equal(between.doc, "alpha\n\nbeta\n");
  assert.equal(last(between).effect, null);
  const across = run("alpha\n‸gamma\n", ["X"]);
  assert.equal(across.doc, "alpha\ngamma\n");
  assert.equal(across.show, "alpha\n‸gamma\n");
  assert.equal(last(across).effect, null);
  const back = run("alp‸ha\n", ["X"]);
  assert.equal(back.doc, "alha\n");
  assert.equal(back.show, "al‸ha\n");
  // A column past the line and w past the last word both stop on the last glyph, which x deletes.
  const bar = run("‸alpha\n", ["2", "0", "|", "x"]);
  assert.equal(bar.doc, "alph\n");
  assert.equal(bar.show, "alp‸h\n");
  const word = run("alpha be‸ta\n", ["w", "x"]);
  assert.equal(word.doc, "alpha bet\n");
  assert.equal(word.show, "alpha be‸t\n");

  const endDelete = run("alph‸a\n", ["d", "$"]);
  assert.equal(endDelete.doc, "alph\n");
  const append = run("al‸pha\n", ["A"]);
  assert.equal(append.vim.mode, "insert");
  assert.equal(append.show, "alpha‸\n");
  // The spaces of a hard break are characters on the line, so A appends after them (R113).
  const appendBreak = run("r‸ed  \nblue\n", ["A"]);
  assert.equal(appendBreak.show, "red  ‸\nblue\n");
  const crlf = run("be‸ta\r\n", ["$"]);
  assert.equal(crlf.show, "bet‸a\r\n");
  const crlfCut = run("be‸ta\r\n", ["$", "x"]);
  assert.equal(crlfCut.doc, "bet\r\n");
  assert.equal(crlfCut.show, "be‸t\r\n");
});

test("VN.13: Home is 0 and End is $", () => {
  assert.equal(run("- al‸pha\n", ["Home"]).show, "‸- alpha\n");
  const long = `${CARET}${"x".repeat(80)}`;
  const end = run(long, ["End"]);
  assert.equal(end.cursor, 79);
  assert.equal(end.show, `${"x".repeat(79)}${CARET}x`);
  const visual = run("- al‸pha\n", ["Home"], { mode: "visual" });
  assert.equal(visual.cursor, 0);
  assert.equal(visual.vim.mode, "visual");
});

test("VN.14: + and _ land on the first non-blank of the next or counted line", () => {
  assert.equal(run("al‸pha\n\n  beta\n", ["+"]).show, "alpha\n\n  ‸beta\n");
  assert.equal(run("  al‸pha\n", ["_"]).show, "  ‸alpha\n");
  assert.equal(run("  al‸pha\n\n  beta\n", ["2", "_"]).show, "  alpha\n\n  ‸beta\n");
  assert.equal(run("  al‸pha\n  beta\n", ["2", "_"], { raw: true }).show, "  alpha\n  ‸beta\n");
});

test("VN.15: a count before | picks a screen column, and a tab runs to the next multiple of four", () => {
  assert.equal(run("‸alpha beta\n", ["7", "|"]).show, "alpha ‸beta\n");
  assert.equal(run("\tab‸c\n", ["5", "|"]).show, "\t‸abc\n");
  // Stock vim: a column past the line lands on its last character, and an operator stops before it.
  assert.equal(run("‸alpha\n", ["2", "0", "|"]).show, "alph‸a\n");
  assert.equal(run("‸alpha\n", ["d", "2", "0", "|"]).doc, "a\n");
});

test("VN.16: gg goes to the first line and G to the first non-blank of the last vim line", () => {
  assert.equal(run("alpha\nbe‸ta\n", ["g", "g"]).show, "‸alpha\nbeta\n");
  // One rendered line. G is its first non-blank, which is the start.
  assert.equal(run("alpha\nbe‸ta\n", ["G"]).show, "‸alpha\nbeta\n");
  assert.equal(run("alpha\nbe‸ta\n", ["G"]).cursor, 0);
  assert.equal(run("alpha\nbe‸ta\n", ["G"], { raw: true }).show, "alpha\n‸beta\n");
  assert.equal(run("alpha\nbe‸ta", ["G"]).show, "‸alpha\nbeta");
  const doc = ["row 00 stays", "row 01 stays", "row 02 stays"].join("\n\n") + "\n";
  const out = run(`‸${doc}`, ["G"]);
  const start = doc.lastIndexOf("row 02 stays");
  assert.equal(out.cursor, start);
  assert.equal(out.show, `${doc.slice(0, start)}‸${doc.slice(start)}`);
  assert.notEqual(out.cursor, doc.length - 1);
  const indented = run("al‸pha\n\n  beta\n", ["G"]);
  assert.equal(indented.show, "alpha\n\n  ‸beta\n");
  assert.equal(indented.cursor, "alpha\n\n  ".length);
});

test("G lands on the last line, not past a final newline or a comment fence", () => {
  const list = run("P‸ara one.\n\n- item\n", ["G"]);
  assert.equal(list.show, "Para one.\n\n‸- item\n");
  assert.equal(list.cursor, "Para one.\n\n".length);
  const doc = [
    "Para {c1}one{/c1}.",
    "",
    "- item",
    "",
    "```comment c1",
    ":: 0",
    "@2026-10-05T16:00:00.000Z writer",
    "A note.",
    "```",
    "",
  ].join("\n");
  const marked = `${doc.slice(0, 1)}${CARET}${doc.slice(1)}`;
  const rendered = run(marked, ["G"]);
  const item = rendered.doc.indexOf("- item");
  const fence = rendered.doc.indexOf("```comment");
  assert.ok(rendered.cursor >= item && rendered.cursor <= item + "- item".length);
  assert.ok(rendered.cursor < fence);
  assert.equal(rendered.show.includes("\n‸- item\n"), true);
  const raw = run(marked, ["G"], { raw: true });
  const close = raw.doc.lastIndexOf("```");
  assert.ok(raw.cursor >= close && raw.cursor < raw.doc.length);
  assert.equal(raw.show.endsWith("\n‸```\n"), true);
  const opened = run(marked, ["G", "o"]);
  const openedFence = opened.doc.indexOf("```comment");
  assert.equal(opened.vim.mode, "insert");
  assert.ok(opened.cursor < openedFence);
  assert.ok(opened.doc.slice(0, openedFence).includes("- item\n"));
  assert.ok(opened.doc.endsWith("```\n"));
  assert.equal(run("al‸pha\n\n\n", ["G"]).show, "alpha\n\n‸\n");
  assert.equal(run("al‸pha\n\n\n", ["G"], { raw: true }).show, "alpha\n\n‸\n");
  const stacked = [
    "Last line.",
    "",
    "```comment c1",
    ":: 0",
    "@2026-10-05T16:00:00.000Z qa",
    "Note.",
    "```",
    "",
    "```comment c2",
    ":: 0",
    "@2026-10-05T16:00:00.000Z qa",
    "Note.",
    "```",
    "",
  ].join("\n");
  const pastNotes = run(`‸${stacked}`, ["G"]);
  assert.equal(pastNotes.cursor, 0);
  assert.equal(pastNotes.show.startsWith("‸Last line.\n"), true);
  assert.equal(run(`‸${stacked}`, ["9", "9", "G"]).cursor, pastNotes.cursor);
  assert.equal(run(`L‸ast line.\n${stacked.slice("Last line.\n".length)}`, ["j"]).cursor, 1);
  const between = stacked.replace("```\n\n```comment c2", "```\n \n```comment c2");
  const spaced = run(`‸${between}`, ["G"]);
  const spaceAt = between.indexOf("\n \n") + 1;
  assert.equal(spaced.cursor, spaceAt);
  const rawStacked = run(`‸${stacked}`, ["G"], { raw: true });
  const rawClose = rawStacked.doc.lastIndexOf("```");
  assert.ok(rawStacked.cursor >= rawClose && rawStacked.cursor < rawStacked.doc.length);
  const below = `${stacked}Below.\n`;
  assert.equal(run(`‸${below}`, ["G"]).show.endsWith("\n‸Below.\n"), true);
  assert.equal(run("‸\n", ["G"]).show, "‸\n");
  assert.equal(run("‸alpha\nbeta\n", ["9", "G"], { raw: true }).show, "alpha\n‸beta\n");
});

test("VN.17: a count before G goes to that vim line", () => {
  assert.equal(run("‸one\n\ntwo\n\nthree\n", ["2", "G"]).show, "one\n\n‸two\n\nthree\n");
  assert.equal(run("‸alpha\nbeta\ngamma\n", ["2", "G"], { raw: true }).show, "alpha\n‸beta\ngamma\n");
  assert.equal(run("‸one\n\ntwo\n", ["2", "G"]).show, "one\n\n‸two\n");
  assert.equal(run("‸one\n\ntwo\n", ["2", "G"], { raw: true }).show, "one\n‸\ntwo\n");
});

test("VN.18: g0 and g$ are measured by the page with a layout, and are 0, ^, and $ without one", () => {
  const view = run(`${CARET}${"x".repeat(200)}`, ["g", "0"], { layout: true });
  assertView(view, "g0", 1);
  assert.equal(view.cursor, 0);
  const end = run(`${CARET}${"x".repeat(40)}`, ["g", "$"], { layout: true });
  assertView(end, "g$", 1);
  const plain = run("  al‸pha\n", ["g", "0"]);
  assert.equal(plain.show, "‸  alpha\n");
  assert.equal(plain.steps[1].effect.type, "caret");
  assert.equal(run("  al‸pha\n", ["g", "^"]).show, "  ‸alpha\n");
  assert.equal(run("ab‸c\n", ["g", "$"]).show, "ab‸c\n");
});

test("VN.19: f and F find a character on the source line, and ; and , repeat the find", () => {
  assert.equal(run("‸alpha beta\n", ["f", "b"]).show, "alpha ‸beta\n");
  assert.equal(run("alpha be‸ta\n", ["F", "a"]).show, "alph‸a beta\n");
  assert.equal(run("‸alpha\nbeta\n", ["f", "b"]).show, "‸alpha\nbeta\n");
  const repeat = run("‸a-b-c\n", ["f", "-", ";"]);
  assert.equal(repeat.show, "a-b‸-c\n");
  assert.equal(run(repeat.show, [","], { vim: repeat.vim }).show, "a‸-b-c\n");
});

test("VN.20: t and T stop next to the character, and ; skips a target next to the caret", () => {
  assert.equal(run("‸alpha beta\n", ["t", "b"]).show, "alpha‸ beta\n");
  assert.equal(run("alpha be‸ta\n", ["T", "a"]).show, "alpha‸ beta\n");
  const repeat = run("‸a-b-c\n", ["t", "-", ";"]);
  assert.equal(repeat.show, "a-‸b-c\n");
  const further = run("‸a-b-c-d\n", ["t", "-", ";", ";"]);
  assert.equal(further.show, "a-b-‸c-d\n");
  assert.equal(run(further.show, [","], { vim: further.vim }).show, "a-‸b-c-d\n");
});

// Stock vim: % starts from the bracket under the block, or else the next
// bracket on the line, and jumps to its match.
test("VN.21: % jumps from the bracket under the caret, or the next one, to its match", () => {
  assert.equal(run("‸((a) b)\n", ["%"]).show, "((a) b‸)\n");
  assert.equal(run("(a)‸", ["%"]).show, "‸(a)");
  assert.equal(run("‸x (a) y\n", ["%"]).show, "x (a‸) y\n");
  assert.equal(run("(‸a) b\n", ["%"]).show, "‸(a) b\n");
  assert.equal(run("(a)‸ (b)\n", ["%"]).show, "(a) (b‸)\n");
  assert.equal(run("(a‸) b\n", ["v", "%"]).show, "‸(a)« b\n");
  assert.equal(run("‸alpha\n", ["%"]).show, "‸alpha\n");
  assert.equal(run("‸(a\n", ["%"]).show, "‸(a\n");
});

test("VN.22: } and { move by block", () => {
  assert.equal(run("‸one\n\ntwo\n\nthree\n", ["}"]).show, "one\n\n‸two\n\nthree\n");
  assert.equal(run("‸one\n\ntwo\n\nthree\n", ["2", "}"]).show, "one\n\ntwo\n\n‸three\n");
  assert.equal(run("one\n\ntwo\n\nthr‸ee\n", ["{"]).show, "one\n\n‸two\n\nthree\n");
});

test("VN.23: H, M, and L are measured by the page and do nothing without a layout", () => {
  for (const command of ["H", "M", "L"]) {
    const idle = run("‸alpha\nbeta\n", [command]);
    assert.equal(idle.steps[0].match, "full");
    assert.equal(idle.steps[0].effect, null);
    assert.equal(idle.show, "‸alpha\nbeta\n");
    const view = run("‸alpha\nbeta\n", [command], { layout: true });
    assertView(view, command, 1);
    assert.equal(view.show, "‸alpha\nbeta\n");
  }
});

test("VN.24: Ctrl-F, PageDown, and Ctrl-D move by the rows on screen or half of them", () => {
  let doc = "";
  const starts = [];
  for (let i = 0; i < 25; i += 1) {
    if (i) doc += "\n\n";
    starts.push(doc.length);
    doc += `p${i}`;
  }
  doc += "\n";
  const page = run(`${CARET}${doc}`, [{ key: "f", ctrl: true }]);
  assert.equal(page.cursor, starts[20]);
  const half = run(`${CARET}${doc}`, [{ key: "d", ctrl: true }]);
  assert.equal(half.cursor, starts[10]);
  const down = run(`${CARET}${doc}`, ["PageDown"]);
  assert.equal(down.cursor, starts[20]);
  const view = run(`${CARET}${doc}`, [{ key: "b", ctrl: true }], { layout: true });
  assertView(view, "ctrl-b", 1);
  assert.equal(view.cursor, 0);
  const counted = run(`${CARET}${doc}`, ["2", { key: "u", ctrl: true }], { layout: true });
  assertView(counted, "ctrl-u", 2);
  const rawDoc = Array.from({ length: 30 }, (_, i) => `L${i}`).join("\n") + "\n";
  const raw = run(`${CARET}${rawDoc}`, [{ key: "f", ctrl: true }], { raw: true });
  assert.equal(raw.doc.slice(raw.cursor, raw.cursor + 3), "L20");
});

test("VN.25: Enter moves to the first non-blank of the next vim line, and with no line there it stays", () => {
  assert.equal(run("al‸pha\n  beta\n", ["Enter"], { raw: true }).show, "alpha\n  ‸beta\n");
  assert.equal(run("al‸pha\n\n  beta\n", ["Enter"]).show, "alpha\n\n  ‸beta\n");
  assert.equal(run("al‸pha\n\n  beta\n", ["3", "Enter"]).show, "alpha\n\n  ‸beta\n");
  // Stock vim: with no line below, Enter and + fail and the caret stays, and with no line above
  // - does. An operator waiting on the motion is dropped and writes nothing.
  assert.equal(run("al‸pha\n  beta\n", ["Enter"]).show, "al‸pha\n  beta\n");
  assert.equal(run("al‸pha\n", ["+"]).show, "al‸pha\n");
  assert.equal(run("al‸pha\n", ["-"]).show, "al‸pha\n");
  const cut = run("al‸pha\n", ["d", "Enter"]);
  assert.equal(cut.doc, "alpha\n");
  assert.equal(cut.vim.input.operator, null);
});

test("VN.26: zz, zt, and zb scroll the line, and z., z-, and z Enter also go to the first non-blank", () => {
  const line = "  al‸pha\n";
  for (const [keys, edge, also] of [
    [["z", "z"], "center", false],
    [["z", "t"], "top", false],
    [["z", "b"], "bottom", false],
    [["z", "."], "center", true],
    [["z", "-"], "bottom", true],
    [["z", "Enter"], "top", true],
  ]) {
    const out = run(line, keys);
    assert.equal(last(out).effect.type, "scroll");
    assert.equal(last(out).effect.edge, edge);
    assert.equal(last(out).effect.alsoFirstNonBlank, also);
    assert.equal(out.doc, "  alpha\n");
    if (also) assert.equal(out.show, "  ‸alpha\n");
    else assert.equal(out.show, line);
  }
});

test("VN.27: a count repeats w and j", () => {
  assert.equal(run("‸a b c d\n", ["3", "w"]).show, "a b c ‸d\n");
  assert.equal(run("‸one\ntwo\nthree\n", ["2", "j"], { raw: true }).show, "one\ntwo\n‸three\n");
  assert.equal(run("‸one\ntwo\nthree\n", ["2", "j"]).show, "‸one\ntwo\nthree\n");
  assert.equal(run("‸one\n\ntwo\n\nthree\n", ["2", "j"]).show, "one\n\ntwo\n\n‸three\n");
});

test("VW.1: j and k move between paragraphs and keep the column", () => {
  assert.equal(run("al‸pha\n\nbeta\n", ["j"]).show, "alpha\n\nbe‸ta\n");
  assert.equal(run("alpha\n\nbe‸ta\n", ["k"]).show, "al‸pha\n\nbeta\n");
});

// The quote mark on a list item inside a quote is not drawn. A column in that
// prefix has no glyph, and the page then puts the caret at offset 0.
test("j and k land on a drawn offset of a list item inside a quote", () => {
  const start = "T‸op.\n\n> quoted block\n> * List under a quoted block\n> * second list item\n\nAfter.\n";
  const quote = run(start, ["j"]);
  assert.equal(quote.show, "Top.\n\n>‸ quoted block\n> * List under a quoted block\n> * second list item\n\nAfter.\n");
  assert.equal(quote.vim.column, 1);
  const first = run(quote.show, ["j"], { vim: quote.vim });
  assert.equal(first.show, "Top.\n\n> quoted block\n> ‸* List under a quoted block\n> * second list item\n\nAfter.\n");
  assert.notEqual(first.cursor, 0);
  const second = run(first.show, ["j"], { vim: first.vim });
  assert.equal(second.show, "Top.\n\n> quoted block\n> * List under a quoted block\n> ‸* second list item\n\nAfter.\n");
  const after = run(second.show, ["j"], { vim: second.vim });
  assert.equal(after.show, "Top.\n\n> quoted block\n> * List under a quoted block\n> * second list item\n\nA‸fter.\n");

  const up1 = run("Top.\n\n> quoted block\n> * List under a quoted block\n> * second list item\n\nA‸fter.\n", ["k"]);
  assert.equal(up1.show, "Top.\n\n> quoted block\n> * List under a quoted block\n> ‸* second list item\n\nAfter.\n");
  const up2 = run(up1.show, ["k"], { vim: up1.vim });
  assert.equal(up2.show, "Top.\n\n> quoted block\n> ‸* List under a quoted block\n> * second list item\n\nAfter.\n");
  const up3 = run(up2.show, ["k"], { vim: up2.vim });
  assert.equal(up3.show, "Top.\n\n>‸ quoted block\n> * List under a quoted block\n> * second list item\n\nAfter.\n");
  assert.notEqual(up3.cursor, 0);

  const only = run("T‸op.\n\n> * first item\n> * second item\n\nAfter.\n", ["j"]);
  assert.equal(only.show, "Top.\n\n> ‸* first item\n> * second item\n\nAfter.\n");
  const onlyUp = run("Top.\n\n> * first item\n> * second item\n\nA‸fter.\n", ["k"]);
  assert.equal(onlyUp.show, "Top.\n\n> * first item\n> ‸* second item\n\nAfter.\n");

  const plain = run("T‸op.\n\n> one line\n> two line\n\nAfter.\n", ["j", "j"]);
  assert.equal(plain.show, "Top.\n\n> one line\n>‸ two line\n\nAfter.\n");

  const source = run("Top.\n\n>‸ quoted block\n> * List under a quoted block\n", ["j"], { raw: true });
  assert.equal(source.show, "Top.\n\n> quoted block\n>‸ * List under a quoted block\n");
});

test("VW.2: raw j stops on a blank line and keeps the column for the next j", () => {
  const once = run("al‸pha\n\nbeta\n", ["j"], { raw: true });
  assert.equal(once.show, "alpha\n‸\nbeta\n");
  assert.equal(once.vim.column, 2);
  assert.equal(run(once.show, ["j"], { raw: true, vim: once.vim }).show, "alpha\n\nbe‸ta\n");
});

test("VW.3: j reaches an empty line after the paragraph gap, and raw j the blank line", () => {
  assert.equal(run("‸one\n\n\n", ["j"]).show, "one\n\n‸\n");
  assert.equal(run("‸one\n\n\n", ["j"], { raw: true }).show, "one\n‸\n\n");
});

test("VW.4: j walks each extra empty line between paragraphs", () => {
  const once = run("‸one\n\n\n\ntwo\n", ["j"]);
  assert.equal(once.show, "one\n\n‸\n\ntwo\n");
  const twice = run(once.show, ["j"], { vim: once.vim });
  assert.equal(twice.show, "one\n\n\n‸\ntwo\n");
  assert.equal(run(twice.show, ["j"], { vim: twice.vim }).show, "one\n\n\n\n‸two\n");
});

test("VW.5: j lands on a line of spaces and keeps the column, since its spaces are characters (R112, R113)", () => {
  assert.equal(run("al‸pha\n\n   \n\nbeta\n", ["j"]).show, "alpha\n\n  ‸ \n\nbeta\n");
});

test("VW.6: j skips a hidden bold marker and lands on the text", () => {
  assert.equal(run("al‸pha\n\n**bold** text\n", ["j"]).show, "alpha\n\n**‸bold** text\n");
});

test("VW.7: j keeps the column, and the spaces of a hard break are characters it can land on (R113)", () => {
  const raw = run("abcdef‸\nred  \nblue\n", ["j"], { raw: true });
  assert.equal(raw.show, "abcdef\nred ‸ \nblue\n");
  const joined = run("abcdef‸\nred  \nblue\n", ["j"]);
  assert.equal(joined.show, "abcdef‸\nred  \nblue\n");
  const apart = run("abcdef‸\n\nred  \n", ["j"]);
  assert.equal(apart.show, "abcdef\n\nred ‸ \n");
});

test("VW.8: the caret does not rest inside a comment marker, and f and % skip markers", () => {
  const joined = "abcdef‸\nSee {c1}this{/c1} now.";
  assert.equal(run(joined, ["j"]).show, joined);
  const apart = run("abcdef‸\n\nSee {c1}this{/c1} now.", ["j"]);
  assert.equal(apart.doc, "abcdef\n\nSee {c1}this{/c1} now.");
  assert.ok(apart.cursor > apart.doc.indexOf("See"));
  assert.equal(skipHidden(apart.doc, apart.cursor, "forward"), apart.cursor);
  assert.equal(skipHidden(apart.doc, apart.cursor, "backward"), apart.cursor);
  assert.equal(apart.show.includes("{c1}‸") || apart.show.includes("‸{c1}"), true);
  const right = run("See ‸{c1}this{/c1} now.", ["l"]);
  assertView(right, "l", 1);
  assert.equal(right.doc, "See {c1}this{/c1} now.");
  assert.equal(run("‸See {c1}this{/c1} now.", ["f", "c"]).show, "‸See {c1}this{/c1} now.");
  assert.equal(run("‸x {c1}a{/c1} y.", ["%"]).show, "x {c1}‸a{/c1} y.");
  assert.equal(run("‸x {c1}a{/c1} y.", ["%"]).doc, "x {c1}a{/c1} y.");
});

test("VW.9: j lands on the first row of a table", () => {
  const out = run("‸x\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n", ["j"]);
  assert.equal(out.doc[out.cursor], "|");
  assert.equal(out.show.startsWith("x\n\n‸| a | b |"), true);
});

function lineAtCaret(out) {
  const start = out.doc.lastIndexOf("\n", Math.max(0, out.cursor - 1)) + 1;
  const end = out.doc.indexOf("\n", out.cursor);
  return out.doc.slice(start, end < 0 ? out.doc.length : end);
}

function press(out, key, opts) {
  return run(out.show, [key], { vim: out.vim, ...opts });
}

test("k from below a table lands on its last row and walks each row up", () => {
  const doc = "Top.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfte‸r.\n";
  let out = run(doc, ["k"]);
  assert.equal(lineAtCaret(out), "| 3 | 4 |");
  assert.equal(out.vim.column, 4);
  const up = ["| 1 | 2 |", "|---|---|", "| a | b |", "Top."];
  for (const text of up) {
    out = press(out, "k");
    assert.equal(lineAtCaret(out), text);
    const room = text.length === 0 ? 0 : text.length - 1;
    assert.equal(out.cursor - (out.doc.lastIndexOf("\n", Math.max(0, out.cursor - 1)) + 1), Math.min(4, room));
  }
  const under = run("Top.\n\n| a | b |\n|---|---|\n| 1 | 2 |\nAfte‸r.\n", ["k"]);
  assert.equal(lineAtCaret(under), "| 1 | 2 |");
  assert.equal(under.cursor - under.doc.indexOf("| 1 | 2 |"), 4);
  // A closed table counts as one line, so 2k from After reaches Top.
  const counted = run("Top.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfte‸r.\n", ["2", "k"]);
  assert.equal(lineAtCaret(counted), "Top.");
  const down = ["| a | b |", "|---|---|", "| 1 | 2 |", "| 3 | 4 |", "After."];
  let jay = run("‸Top.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.\n", ["j"]);
  for (const text of down) {
    assert.equal(lineAtCaret(jay), text);
    jay = press(jay, "j");
  }
  const raw = run("Top.\n\n| a | b |\n|---|---|\n| 1 | 2 |\nAfte‸r.\n", ["k"], { raw: true });
  assert.equal(lineAtCaret(raw), "| 1 | 2 |");
});

test("dk from below a closed table deletes that table", () => {
  const doc = "Top.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.\n";
  const below = doc.replace("After.", "‸After.");
  const above = doc.replace("Top.", "‸Top.");
  // A closed table is one vim line. dk holds that table, so the table and the line go.
  const after = run(below, ["d", "k"]);
  assert.equal(after.doc, "Top.\n\n");
  assert.equal(after.vim.input.operator, null);
  const into = run(above, ["d", "j"]);
  assert.equal(into.doc, "After.\n");
  assert.equal(into.vim.input.operator, null);
});

test("a colon count moves like G, and a change that cuts into a fence or a table writes nothing", () => {
  const lines = "one\n\ntwo\n\nthree\n";
  const at = (doc, needle) => {
    const index = doc.indexOf(needle);
    return doc.slice(0, index) + "‸" + doc.slice(index);
  };
  const gone = run(at(lines, "one"), ["2", "G"]);
  const asked = ex(at(lines, "one"), "2");
  assert.equal(gone.show, "one\n\n‸two\n\nthree\n");
  assert.equal(asked.show, gone.show);
  assert.equal(asked.cursor, gone.cursor);
  assert.equal(asked.vim.column, gone.vim.column);
  assert.equal(asked.doc, lines);
  assert.equal(asked.effect.type, "caret");
  const mid = run(lines.replace("one", "on‸e"), ["2", "G"]);
  const midEx = ex(lines.replace("one", "on‸e"), "2");
  assert.equal(midEx.show, mid.show);
  assert.equal(midEx.cursor, mid.cursor);
  assert.equal(midEx.vim.column, mid.vim.column);
  const fromThree = at(lines, "three");
  assert.equal(ex(fromThree, "0").show, "‸one\n\ntwo\n\nthree\n");
  assert.equal(ex(fromThree, "1").show, "‸one\n\ntwo\n\nthree\n");
  assert.equal(run(fromThree, ["1", "G"]).show, "‸one\n\ntwo\n\nthree\n");
  assert.equal(ex(at(lines, "one"), "9").show, "one\n\ntwo\n\n‸three\n");
  assert.equal(run(at(lines, "one"), ["9", "G"]).show, "one\n\ntwo\n\n‸three\n");
  assert.equal(ex(at(lines, "one"), "02").show, gone.show);
  for (const line of ["3d", ".,$", ".,$d", "1,2d"]) {
    const refused = ex(at(lines, "one"), line);
    assert.equal(refused.effect, null, line);
    assert.equal(refused.doc, lines, line);
    assert.equal(refused.show, at(lines, "one"), line);
    assert.equal(refused.vim.mode, "normal", line);
  }

  const armed = (number = false) => ({
    mode: "normal",
    input: { prefixRepeat: "", operator: null, motionRepeat: "", motion: null, keyBuffer: "" },
    register: { text: "OLD", linewise: true },
    search: null,
    find: null,
    column: null,
    once: false,
    number,
  });
  const numbered = ex("‸alpha\n", "set nu", { vim: armed(false) });
  assert.equal(numbered.vim.number, true);
  assert.equal(numbered.effect, null);
  assert.equal(numbered.doc, "alpha\n");
  assert.equal(numbered.show, "‸alpha\n");
  assert.equal(numbered.vim.register.text, "OLD");
  assert.equal(ex("‸alpha\n", "set number", { vim: armed(false) }).vim.number, true);
  const cleared = ex(numbered.show, "set nonu", { vim: numbered.vim });
  assert.equal(cleared.vim.number, false);
  assert.equal(cleared.effect, null);
  assert.equal(cleared.doc, "alpha\n");
  assert.equal(ex("‸alpha\n", "set nonumber", { vim: armed(true) }).vim.number, false);
  assert.equal(ex("‸alpha\n", "set", { vim: armed(true) }).vim.number, true);
  assert.equal(ex("‸alpha\n", "set foo", { vim: armed(true) }).vim.number, true);
  assert.equal(ex("‸alpha\n", "se nu", { vim: armed(false) }).vim.number, false);
  const kept = run(numbered.show, ["j"], { vim: numbered.vim });
  assert.equal(kept.vim.number, true);
  assert.equal(kept.doc, "alpha\n");

  const table = "Top.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.\n";
  const stayed = (start, keys) => {
    const out = run(start, keys, { vim: armed() });
    assert.equal(out.doc, table, keys.join(""));
    assert.equal(out.show, start, keys.join(""));
    assert.equal(out.vim.register.text, "OLD", keys.join(""));
    assert.equal(out.vim.input.operator, null, keys.join(""));
    assert.equal(out.steps.some((step) => step.effect && step.effect.type === "splice"), false, keys.join(""));
    return out;
  };
  const down = run(table.replace("After.", "‸After."), ["d", "k"], { vim: armed() });
  assert.equal(down.doc, "Top.\n\n");
  assert.notEqual(down.vim.register.text, "OLD");
  const across = run(table.replace("Top.", "‸Top."), ["d", "j"], { vim: armed() });
  assert.equal(across.doc, "After.\n");
  assert.notEqual(across.vim.register.text, "OLD");
  stayed(table.replace("After.", "‸After."), ["y", "k"]);
  stayed(table.replace("After.", "‸After."), ["c", "k"]);
  stayed(table.replace("Top.", "‸Top."), ["g", "U", "j"]);
  stayed(table.replace("Top.", "‸Top."), ["J"]);
  const visual = run(table.replace("Top.", "‸Top."), ["V", "j", "d"], { vim: armed() });
  assert.equal(visual.doc, "After.\n");
  assert.equal(visual.vim.mode, "normal");
  assert.notEqual(visual.vim.register.text, "OLD");
  assert.equal(visual.vim.input.operator, null);
  assert.equal(run(table.replace("After.", "‸After."), ["j"]).doc, table);
  assert.equal(lineAtCaret(run(table.replace("After.", "‸After."), ["k"])), "| 3 | 4 |");
  assert.equal(lineAtCaret(run(table.replace("After.", "‸After."), ["2", "G"])), "| a | b |");
  const place = (needle) => {
    const at = table.indexOf(needle);
    return table.slice(0, at) + "‸" + table.slice(at);
  };
  const header = run(place("| a | b |"), ["d", "d"], { vim: armed() });
  assert.equal(header.doc, "Top.\n\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.\n");
  assert.notEqual(header.vim.register.text, "OLD");
  const removed = run(place("| 1 | 2 |"), ["d", "d"], { vim: armed() });
  assert.equal(removed.doc, "Top.\n\n| a | b |\n|---|---|\n| 3 | 4 |\n\nAfter.\n");
  assert.notEqual(removed.vim.register.text, "OLD");
  const wider = run(place("| 1 | 2 |"), ["2", "d", "d"], { vim: armed() });
  assert.equal(wider.doc, "Top.\n\n| a | b |\n|---|---|\nAfter.\n");
  assert.notEqual(wider.vim.register.text, "OLD");
  const stuck = run(place("| 3 | 4 |"), ["2", "d", "d"], { vim: armed() });
  assert.equal(stuck.doc, table);
  assert.equal(stuck.show, place("| 3 | 4 |"));
  assert.equal(stuck.vim.register.text, "OLD");
  assert.equal(stuck.vim.input.operator, null);
  assert.equal(run("‸" + table, ["d", "5", "j"], { vim: armed() }).doc, "");

  const fence = "Above.\n\n```js\none\ntwo\n```\n\nAfter.\n";
  const held = (start, keys) => {
    const out = run(start, keys, { vim: armed() });
    assert.equal(out.doc, fence, keys.join(""));
    assert.equal(out.show, start, keys.join(""));
    assert.equal(out.vim.register.text, "OLD", keys.join(""));
    assert.equal(out.vim.input.operator, null, keys.join(""));
    return out;
  };
  const droppedDown = run(fence.replace("Above.", "‸Above."), ["d", "j"], { vim: armed() });
  assert.equal(droppedDown.doc, "After.\n");
  assert.notEqual(droppedDown.vim.register.text, "OLD");
  const droppedUp = run(fence.replace("After.", "‸After."), ["d", "k"], { vim: armed() });
  assert.equal(droppedUp.doc, "Above.\n\n");
  assert.notEqual(droppedUp.vim.register.text, "OLD");
  held(fence.replace("Above.", "‸Above."), ["J"]);
  held(fence.replace("Above.", "‸Above."), ["3", ">", ">"]);
  const opener = fence.indexOf("```js");
  const closed = run(fence.slice(0, opener) + "‸" + fence.slice(opener), ["d", "d"], { vim: armed() });
  assert.equal(closed.doc.includes("```"), false);
  assert.equal(closed.doc.includes("Above."), true);
  assert.equal(closed.doc.includes("After."), true);
  const body = fence.indexOf("one");
  const inside = run(fence.slice(0, body) + "‸" + fence.slice(body), ["d", "j"], { vim: armed() });
  assert.equal(inside.doc, "Above.\n\n```js\n```\n\nAfter.\n");
  assert.equal(inside.vim.register.text, "one\ntwo\n");
  const above = run(fence.replace("Above.", "‸Above."), ["d", "d"], { vim: armed() });
  assert.equal(above.doc, "```js\none\ntwo\n```\n\nAfter.\n");
  const clearedFence = ex("‸" + fence, "%d", { vim: armed() });
  assert.equal(clearedFence.doc, "");
  assert.equal(clearedFence.effect.type, "splice");
  assert.equal(clearedFence.effect.from, 0);
  assert.equal(clearedFence.effect.to, fence.length);
  assert.equal(clearedFence.effect.text, "");
  assert.notEqual(clearedFence.vim.register.text, "OLD");
  assert.equal(ex("‸" + fence, "%s/one/ONE/g", { vim: armed() }).doc, fence);
  assert.equal(ex("‸" + fence, "%s/one/ONE/g", { vim: armed() }).effect, null);
  assert.equal(ex("‸alpha\nbeta\ngamma\n", "%d").doc, "");
  const substituted = ex(fence.slice(0, body) + "‸" + fence.slice(body), "s/one/ONE/");
  assert.equal(substituted.doc, "Above.\n\n```js\nONE\ntwo\n```\n\nAfter.\n");
});

test("a visual delete that holds whole fences removes them", () => {
  const note = (id, text) => `\`\`\`comment ${id}\n:: 0\n@2026-10-05T16:00:00.000Z qa\n${text}\n\`\`\`\n`;
  const doc = `## Kept\n\nStay {c9}here{/c9}.\n\n## Gone\n\nDrop this.\n\n${note("c1", "One")}${note("c2", "Two")}`;
  const gone = doc.indexOf("## Gone");
  const marked = `${doc.slice(0, gone)}«${doc.slice(gone)}‸`;
  const visual = run(marked, ["d"], { mode: "visual" });
  assert.equal(visual.vim.mode, "normal");
  assert.equal(visual.doc, "## Kept\n\nStay {c9}here{/c9}.\n\n");
  assert.equal(visual.doc.includes("```"), false);
  assert.equal(visual.doc.includes("Gone"), false);
  const effect = visual.steps[visual.steps.length - 1].effect;
  assert.equal(effect.type, "splice");
  assert.equal(effect.text, "");
  assert.equal(effect.from, gone);
  assert.equal(effect.to, doc.length);
  const stored = insert(createState(doc, effect.to, effect.from), "", false, false, true);
  assert.equal(stored.refused, undefined);
  assert.equal(stored.doc, visual.doc);
  assert.equal(commentStorageReason(doc, stored.changes), null);

  const into = doc.indexOf(":: 0");
  const partial = run(`${doc.slice(0, gone)}«${doc.slice(gone, into)}‸${doc.slice(into)}`, ["d"], { mode: "visual" });
  assert.equal(partial.doc, doc);
  assert.equal(partial.vim.mode, "visual");
  assert.equal(partial.steps[partial.steps.length - 1].effect, null);
  const cut = insert(createState(doc, into, gone), "", false, false, true);
  assert.equal(commentStorageReason(doc, [{ from: gone, to: into, inserted: "" }]), "changes a comment fence");
  assert.equal(cut.refused, undefined);

  const line = run(marked, ["d"], { mode: "visual-line", raw: true });
  assert.equal(line.vim.mode, "normal");
  assert.equal(line.doc.includes("```comment"), false);
  assert.equal(line.doc.includes("## Gone"), false);
  assert.equal(line.doc.startsWith("## Kept\n\nStay {c9}here{/c9}.\n"), true);
  const lineEffect = line.steps[line.steps.length - 1].effect;
  const lineStored = insert(createState(doc, lineEffect.to, lineEffect.from), "", false, false, true);
  assert.equal(lineStored.doc, line.doc);
  assert.equal(commentStorageReason(doc, lineStored.changes), null);

  const code = "Above.\n\n```js\none\ntwo\n```\n\nAfter.\n";
  const held = run(`«${code}‸`, ["d"], { mode: "visual" });
  assert.equal(held.doc, "");
  assert.equal(held.vim.mode, "normal");
  const mid = code.indexOf("one");
  const stopped = run(`«${code.slice(0, mid)}‸${code.slice(mid)}`, ["d"], { mode: "visual" });
  assert.equal(stopped.doc, code);
  assert.equal(stopped.vim.mode, "visual");
  assert.equal(stopped.steps[stopped.steps.length - 1].effect, null);
});

test("a character taken from a text fence leaves that character out and a body line yanks only that line", () => {
  const note = "```comment c1\n:: 0\n@2026-10-05T16:00:00.000Z qa\nNote.\n```\n";
  const head = "Above.\n\n```text\none\ntwo\n```\n\nAfter.\n\n";
  const doc = head + note;
  const opener = doc.indexOf("```text");
  const closer = doc.indexOf("\n```\n", opener) + 1;
  const one = doc.indexOf("\none\n") + 1;
  const reasonOf = (before, after) => commentStorageReason(before, after.changes);
  const dropAt = (text, at) => text.slice(0, at) + text.slice(at + 1);
  const asText = (text) => {
    const threads = commentThreads(text);
    assert.equal(threads.length, 1);
    assert.equal(threads[0].id, "c1");
    assert.equal(threads[0].body.includes("Note."), true);
    for (const fence of codeFenceBodies(text)) {
      const body = text.slice(fence.start, fence.end);
      assert.equal(body.includes("one"), false, body);
      assert.equal(body.includes("After."), false, body);
      assert.equal(body.includes("```comment"), false, body);
    }
    const blocks = plan(text, 0).blocks;
    const prose = blocks.filter((block) => block.type === "line" && !block.fence).map((block) => block.text);
    assert.equal(prose.some((line) => line.includes("one")), true);
    assert.equal(prose.some((line) => line.includes("two")), true);
    assert.equal(prose.some((line) => line.includes("After.")), true);
    for (const block of blocks) {
      if (!block.fence && block.type !== "diagram" && block.type !== "svg") continue;
      const slice = text.slice(block.start, block.end);
      assert.equal(slice.includes("one"), false, slice);
      assert.equal(slice.includes("Note."), false, slice);
    }
  };

  const opened = backspace(createState(doc, opener + 1));
  assert.equal(opened.doc, dropAt(doc, opener));
  assert.equal(opened.cursor, opener);
  assert.equal(reasonOf(doc, opened), null);
  assert.equal(undo(opened).doc, doc);
  asText(opened.doc);

  const lineEnd = doc.indexOf("\n", opener) + 1;
  const lineGone = doc.slice(0, opener) + doc.slice(lineEnd);
  const selected = deleteForward(createState(doc, lineEnd, opener));
  assert.equal(selected.doc, lineGone);
  assert.equal(reasonOf(doc, selected), null);
  asText(selected.doc);
  const exact = insert(createState(doc, lineEnd, opener), "", false, false, true);
  assert.equal(exact.doc, lineGone);
  assert.equal(reasonOf(doc, exact), null);

  const tick = deleteForward(createState(doc, opener));
  assert.equal(tick.doc, dropAt(doc, opener));
  assert.equal(reasonOf(doc, tick), null);
  const xed = run(doc.slice(0, opener) + "‸" + doc.slice(opener), ["x"]);
  assert.equal(xed.doc, dropAt(doc, opener));

  const closed = deleteForward(createState(doc, closer));
  assert.equal(closed.doc, dropAt(doc, closer));
  assert.equal(closed.cursor, closer);
  assert.equal(reasonOf(doc, closed), null);
  asText(closed.doc);
  const closedBack = backspace(createState(doc, closer + 1));
  assert.equal(closedBack.doc, dropAt(doc, closer));
  assert.equal(reasonOf(doc, closedBack), null);
  const lastTick = closer + "```".length - 1;
  const last = insert(createState(doc, lastTick + 1, lastTick), "", false, false, true);
  assert.equal(last.doc, dropAt(doc, lastTick));
  assert.equal(reasonOf(doc, last), null);
  asText(last.doc);

  const info = opener + "```".length;
  const keptInfo = deleteForward(createState(doc, info));
  assert.equal(keptInfo.doc, doc.slice(0, info) + doc.slice(info + 1));
  assert.equal(keptInfo.doc.startsWith("Above.\n\n```ext\none\ntwo\n```\n\nAfter.\n\n```c"), true);
  assert.equal(reasonOf(doc, keptInfo), null);

  const word = insert(createState(doc, one + "one".length, one), "", false, false, true);
  assert.equal(word.doc, doc.replace("\none\n", "\n\n"));
  assert.equal(word.doc.includes("```text\n"), true);
  assert.equal(word.doc.includes("\n```\n"), true);
  assert.equal(reasonOf(doc, word), null);

  const joined = backspace(createState(doc, one));
  assert.equal(joined.doc, doc.replace("```text\none\n", "```textone\n"));
  assert.equal(reasonOf(doc, joined), null);

  const afterAt = doc.indexOf("After.");
  const pasted = insert(createState(doc, afterAt), "one\n", true, false, true);
  assert.equal(pasted.changes[0].inserted, "one\n");
  assert.equal(pasted.doc.includes("```text\none\ntwo\n```\n"), true);
  assert.equal(pasted.doc.includes(note), true);
  assert.equal(reasonOf(doc, pasted), null);

  const fenceEnd = closer + "```\n".length;
  const whole = insert(createState(doc, fenceEnd, opener), "", false, false, true);
  assert.equal(whole.doc, "Above.\n\n\nAfter.\n\n" + note);
  assert.equal(whole.doc.includes("one"), false);
  assert.equal(reasonOf(doc, whole), null);

  const unclosed = "Above.\n\n```text\none\ntwo\n\nAfter.\n";
  const openTick = unclosed.indexOf("```text");
  const stillOpen = deleteForward(createState(unclosed, openTick));
  assert.equal(stillOpen.doc, unclosed.slice(0, openTick) + unclosed.slice(openTick + 1));
  assert.equal(reasonOf(unclosed, stillOpen), null);

  const commentTick = doc.indexOf("```comment");
  const commentHit = deleteForward(createState(doc, commentTick));
  assert.equal(commentHit.doc, doc.slice(0, commentTick) + doc.slice(commentTick + 1));
  assert.equal(reasonOf(doc, commentHit), "changes a comment fence");

  const wide = "Above.\n\n````\none\ntwo\n````\n\nAfter.\n\n" + note;
  const wideTick = wide.indexOf("````");
  const wideKept = deleteForward(createState(wide, wideTick));
  assert.equal(wideKept.doc, wide.slice(0, wideTick) + wide.slice(wideTick + 1));
  assert.equal(wideKept.doc.includes("```\none\ntwo\n````\n"), true);
  assert.equal(reasonOf(wide, wideKept), null);

  const js = "Above.\n\n```js\none\ntwo\n```\n\nAfter.\n";
  const jsOne = js.indexOf("one");
  const yanked = run(js.slice(0, jsOne) + "‸" + js.slice(jsOne), ["y", "y"]);
  assert.equal(yanked.doc, js);
  assert.equal(yanked.vim.register.text, "one\n");
  assert.equal(yanked.vim.register.linewise, true);
  assert.equal(yanked.vim.register.text.includes("`"), false);
  const twoAt = js.indexOf("two");
  const second = run(js.slice(0, twoAt) + "‸" + js.slice(twoAt), ["y", "y"]);
  assert.equal(second.vim.register.text, "two\n");
  const after = js.indexOf("After.");
  const put = run(js.slice(0, after) + "‸" + js.slice(after), ["p"], { vim: yanked.vim });
  const putEffect = oneSplice(put);
  assert.equal(putEffect.text, "\none\n");
  assert.equal(put.doc.includes("```js\none\ntwo\n```\n"), true);
  assert.equal(put.doc.includes("After.\n\none\n"), true);
  const stored = insert(createState(js, putEffect.to, putEffect.from), putEffect.text, false, false, true);
  assert.equal(stored.doc, put.doc);
  assert.equal(commentStorageReason(js, stored.changes), null);
  const notedAfter = doc.indexOf("After.");
  const notedYank = run(doc.slice(0, one) + "‸" + doc.slice(one), ["y", "y"]);
  assert.equal(notedYank.vim.register.text, "one\n");
  const notedPut = run(doc.slice(0, notedAfter) + "‸" + doc.slice(notedAfter), ["p"], { vim: notedYank.vim });
  const notedEffect = oneSplice(notedPut);
  assert.equal(notedEffect.text, "\none\n");
  assert.equal(notedPut.doc.includes("```text\none\ntwo\n```\n"), true);
  assert.equal(notedPut.doc.includes(note), true);
  const notedStored = insert(createState(doc, notedEffect.to, notedEffect.from), notedEffect.text, false, false, true);
  assert.equal(notedStored.doc, notedPut.doc);
  assert.equal(commentStorageReason(doc, notedStored.changes), null);
  assert.equal(selectedSlice(createState(js, jsOne + "one".length, jsOne)), "one");

  const inside = run(js.slice(0, jsOne) + "‸" + js.slice(jsOne), ["d", "j"]);
  assert.equal(inside.doc, "Above.\n\n```js\n```\n\nAfter.\n");
  assert.equal(inside.vim.register.text, "one\ntwo\n");
  const cut = oneSplice(inside);
  const hub = insert(createState(js, cut.to, cut.from), cut.text, false, false, true);
  assert.equal(hub.doc, inside.doc);
  assert.equal(commentStorageReason(js, hub.changes), null);

  const openerDd = run(js.slice(0, js.indexOf("```js")) + "‸" + js.slice(js.indexOf("```js")), ["d", "d"]);
  assert.equal(openerDd.doc.includes("```"), false);
  assert.equal(openerDd.doc.includes("one"), false);
  assert.equal(openerDd.doc.includes("Above."), true);
  assert.equal(openerDd.doc.includes("After."), true);
  const dd = oneSplice(openerDd);
  const ddHub = insert(createState(js, dd.to, dd.from), dd.text, false, false, true);
  assert.equal(ddHub.doc, openerDd.doc);
  assert.equal(commentStorageReason(js, ddHub.changes), null);
});

test("a linewise delete that holds a whole table is one edit", () => {
  const keep = "Keep.\n\nTop.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.\n\nTail.\n";
  const out = run(keep.replace("Top.", "‸Top."), ["V", "j", "j", "j", "j", "j", "d"]);
  assert.equal(out.doc, "Keep.\n\nTail.\n");
  const effect = oneSplice(out);
  assert.equal(effect.text, "");
  const state = insert(createState(keep, effect.to, effect.from), "", false, false, true);
  assert.equal(state.doc, "Keep.\n\nTail.\n");
  let text = state.doc;
  for (let i = state.changes.length - 1; i >= 0; i -= 1) {
    const change = state.changes[i];
    const end = change.from + change.inserted.length;
    assert.equal(text.slice(change.from, end), change.inserted);
    text = text.slice(0, change.from) + change.removed + text.slice(end);
  }
  assert.equal(text, keep);
  assert.equal(undo(state).doc, keep);

  const two = "Alpha.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n| c | d |\n|---|---|\n| 3 | 4 |\n\nOmega.\n";
  const partial = run(two.replace("| 1 | 2 |", "‸| 1 | 2 |"), ["V", "j", "d"]);
  assert.equal(partial.doc, two);
  assert.equal(partial.steps.some((step) => step.effect && step.effect.type === "splice"), false);
});

test("j and k skip the blank under a heading, a rule, an image, or a diagram", () => {
  const cases = [
    ["---\n\nAfter.\n", "---"],
    ["![x](y)\n\nAfter.\n", "![x](y)"],
  ];
  for (const [doc, up] of cases) {
    const fromAfter = run(doc.replace("After.", "‸After."), ["k"]);
    assert.equal(lineAtCaret(fromAfter), up, doc);
    assert.equal(lineAtCaret(press(fromAfter, "j")), "After.", doc);
    const raw = run(doc.replace("After.", "‸After."), ["k"], { raw: true });
    assert.equal(lineAtCaret(raw), "", doc);
  }
  // A diagram stays one block until the caret is on it. k from After lands on
  // the opener. The following j then walks the opened source.
  const diagram = "```mermaid\nA-->B\n```\n\nAfter.\n";
  const blank = diagram.indexOf("\n\n") + 1;
  const fromDiagram = run(diagram.replace("After.", "‸After."), ["k"]);
  assert.equal(lineAtCaret(fromDiagram), "```mermaid");
  assert.ok(fromDiagram.cursor < blank);
  assert.equal(lineAtCaret(run(diagram.replace("After.", "‸After."), ["k"], { raw: true })), "");
  const doubled = "---\n\n\nAfter.\n";
  const onSecond = run(doubled.replace("After.", "‸After."), ["k"]);
  assert.equal(lineAtCaret(onSecond), "");
  assert.equal(lineAtCaret(press(onSecond, "j")), "After.");

  // A heading.
  const down = run("‸# H\n\nnext\n", ["j"]);
  assert.equal(lineAtCaret(down), "next");
  assert.notEqual(down.cursor, down.doc.indexOf("\n\n") + 1);
  const up = run("# H\n\n‸next\n", ["k"]);
  assert.equal(lineAtCaret(up), "# H");
  const fromPara = run("a‸\n\n# H\n\nb\n", ["j"]);
  assert.equal(lineAtCaret(fromPara), "# H");
  const fromBelow = run("a\n\n# H\n\n‸b\n", ["k"]);
  assert.equal(lineAtCaret(fromBelow), "# H");
  const back = press(fromBelow, "j");
  assert.equal(lineAtCaret(back), "b");
  const doubledHeading = run("‸# H\n\n\nnext\n", ["j"]);
  assert.equal(lineAtCaret(doubledHeading), "");
  assert.equal(doubledHeading.cursor, doubledHeading.doc.indexOf("\n\n") + 1);
  const fromNext = run("# H\n\n\n‸next\n", ["k"]);
  assert.equal(lineAtCaret(fromNext), "");
  assert.equal(fromNext.cursor, fromNext.doc.indexOf("next") - 1);
});

function caretAt(doc, offset) {
  return doc.slice(0, offset) + "‸" + doc.slice(offset);
}

test("j off a mermaid closer or the gap under it lands on the prose, and k from there lands on the opener", () => {
  const doc = "Above.\n\n```mermaid\nA-->B\n```\n\nAfter.\n";
  const opener = doc.indexOf("```mermaid");
  const body = doc.indexOf("A-->B");
  const closer = doc.indexOf("\n```\n", opener) + 1;
  const blank = closer + "```\n".length;
  const prose = doc.indexOf("After.");
  assert.equal(opener, 8);
  assert.equal(closer, 25);
  assert.equal(blank, 29);
  assert.equal(prose, 30);

  const down = run(caretAt(doc, closer), ["j"]);
  assert.equal(down.cursor, prose);
  assert.equal(lineAtCaret(down), "After.");
  assert.notEqual(down.cursor, blank);
  const again = press(down, "j");
  assert.equal(again.cursor, prose);
  assert.notEqual(again.cursor, blank);

  const onGap = run(caretAt(doc, blank), ["j"]);
  assert.equal(onGap.cursor, prose);
  const upGap = run(caretAt(doc, blank), ["k"]);
  assert.equal(upGap.cursor, opener);
  assert.equal(lineAtCaret(upGap), "```mermaid");

  let out = run(caretAt(doc, prose), ["k"]);
  assert.equal(out.cursor, opener);
  assert.equal(lineAtCaret(out), "```mermaid");
  out = press(out, "j");
  assert.equal(out.cursor, body);
  assert.equal(lineAtCaret(out), "A-->B");
  out = press(out, "k");
  assert.equal(out.cursor, opener);
  out = press(out, "k");
  assert.equal(out.cursor, 0);
  assert.equal(lineAtCaret(out), "Above.");
  out = press(out, "j");
  assert.equal(out.cursor, opener);
  assert.equal(lineAtCaret(out), "```mermaid");

  // A long document after the gap gives the same stops.
  let long = doc;
  for (let i = 0; i < 80; i += 1) long += `\nLine ${String(i).padStart(2, "0")} is below the diagram and not the opener.\n`;
  assert.ok(long.length - blank > 1000);
  assert.equal(run(caretAt(long, blank), ["k"]).cursor, opener);
  assert.equal(run(caretAt(long, blank), ["j"]).cursor, prose);
  const longDown = run(caretAt(long, closer), ["j"]);
  assert.equal(longDown.cursor, prose);
  assert.equal(lineAtCaret(press(longDown, "j")), "Line 00 is below the diagram and not the opener.");
  assert.equal(lineAtCaret(press(run(caretAt(long, prose), ["k"]), "j")), "A-->B");

  const fromColumn = run(caretAt(doc, 3), ["j"]);
  assert.equal(fromColumn.cursor, opener + 3);
  assert.equal(lineAtCaret(fromColumn), "```mermaid");

  const raw = run(caretAt(doc, closer), ["j"], { raw: true });
  assert.equal(raw.cursor, blank);
  assert.equal(lineAtCaret(raw), "");

  const crlf = "Above.\r\n\r\n```mermaid\r\nA-->B\r\n```\r\n\r\nAfter.\r\n";
  const crlfCloser = crlf.indexOf("```\r\n\r\n");
  const crlfDown = run(caretAt(crlf, crlfCloser), ["j"]);
  assert.equal(crlfDown.cursor, crlf.indexOf("After."));
  assert.notEqual(crlfDown.cursor, crlfCloser + "```\r\n".length);

  const two = "```mermaid\nA-->B\n```\n\n\nAfter.\n";
  const twoCloser = two.indexOf("\n```\n") + 1;
  const twoSecond = two.indexOf("\n\n\n") + 2;
  const twoDown = run(caretAt(two, twoCloser), ["j"]);
  assert.equal(twoDown.cursor, twoSecond);
  assert.notEqual(twoDown.cursor, two.indexOf("After."));

  const code = "Before.\n\n```js\none\n```\n\nAfter.\n";
  const fromCode = run(caretAt(code, code.indexOf("one")), ["j"]);
  assert.equal(lineAtCaret(fromCode), "After.");
  assert.notEqual(fromCode.cursor, code.indexOf("```\n\n") + "```\n".length);
  const codeCloser = code.lastIndexOf("```");
  assert.equal(run(caretAt(code, codeCloser), ["j"]).cursor, code.indexOf("After."));
});

test("h, l, 0, $, w, and b on a mermaid opener, closer, and the prose under it", () => {
  const doc = "Above.\n\n```mermaid\nA-->B\n```\n\nAfter.\n";
  const opener = doc.indexOf("```mermaid");
  const body = doc.indexOf("A-->B");
  const closer = doc.indexOf("\n```\n", opener) + 1;
  const blank = closer + "```\n".length;
  const prose = doc.indexOf("After.");
  const spots = [
    { name: "opener", at: opener, mid: opener + 4, zero: opener, dollar: opener + "```mermaid".length - 1, w: opener + 3, b: doc.indexOf(".") },
    { name: "closer", at: closer, mid: closer + 1, zero: closer, dollar: closer + 2, w: prose, b: doc.indexOf("B") },
    { name: "prose", at: prose, mid: prose + 2, zero: prose, dollar: prose + "After.".length - 1, w: prose + "After".length, b: closer },
  ];
  for (const spot of spots) {
    const left = run(caretAt(doc, spot.mid), ["h"]);
    assertView(left, "h", 1);
    assert.equal(left.cursor, spot.mid, spot.name);
    assertView(run(caretAt(doc, spot.mid), ["l"]), "l", 1);
    const stayed = run(caretAt(doc, spot.dollar), ["l"]);
    assert.equal(stayed.cursor, spot.dollar, spot.name);
    assert.equal(last(stayed).effect, null, spot.name);
    assert.equal(run(caretAt(doc, spot.mid), ["0"]).cursor, spot.zero, spot.name);
    assert.equal(run(caretAt(doc, spot.mid), ["$"]).cursor, spot.dollar, spot.name);
    const word = run(caretAt(doc, spot.at), ["w"]);
    assert.equal(word.cursor, spot.w, spot.name);
    assert.notEqual(word.cursor, blank, spot.name);
    const back = run(caretAt(doc, spot.at), ["b"]);
    assert.equal(back.cursor, spot.b, spot.name);
    assert.notEqual(back.cursor, blank, spot.name);
  }
});

// Ticket r84sx9dx. The caret on the newline after a standalone picture sits on
// the paragraph gap under it. That gap is not a vim line, so Home must stay on
// the picture. j and k from that newline already step to the prose and the picture.
test("Home from the newline after a picture stays on that picture", () => {
  const prose = "Paragraph is ordinary prose and not a picture.\n\n";
  const last = "Last paragraph of the document.\n";
  const names = ["top", "mid", "bot"];
  let doc = prose.repeat(4);
  const pictures = [];
  for (const name of names) {
    const line = `![${name}](${name}.svg)\n`;
    pictures.push({ name, start: doc.length, line, gap: doc.length + line.length });
    doc += `${line}\n${prose.repeat(name === "bot" ? 3 : 12)}`;
  }
  doc += last;
  const lastAt = doc.lastIndexOf("Last paragraph");
  assert.ok(lastAt > pictures[pictures.length - 1].gap);

  for (const picture of pictures) {
    assert.equal(doc[picture.gap], "\n", picture.name);
    assert.equal(doc[picture.gap - 1], "\n", picture.name);
    assert.equal(doc.slice(picture.start, picture.gap - 1), picture.line.slice(0, -1), picture.name);
    const home = run(caretAt(doc, picture.gap), ["Home"]);
    assert.equal(home.cursor, picture.start, picture.name);
    assert.notEqual(home.cursor, lastAt, picture.name);
    assert.equal(run(caretAt(doc, picture.gap), ["0"]).cursor, picture.start, picture.name);
    assert.equal(run(caretAt(doc, picture.start + 2), ["Home"]).cursor, picture.start, picture.name);
    assert.equal(run(caretAt(doc, picture.gap - 1), ["Home"]).cursor, picture.start, picture.name);
    const down = run(caretAt(doc, picture.gap), ["j"]);
    assert.equal(down.cursor, picture.gap + 1, picture.name);
    assert.equal(lineAtCaret(down).startsWith("Paragraph"), true, picture.name);
    const up = run(caretAt(doc, picture.gap), ["k"]);
    assert.equal(up.cursor, picture.start, picture.name);
    assert.equal(lineAtCaret(up), picture.line.slice(0, -1), picture.name);
    assert.equal(run(caretAt(doc, picture.gap), ["Home"], { raw: true }).cursor, picture.gap, picture.name);
  }

  const crlf = "Before.\r\n\r\n![top](top.svg)\r\n\r\nAfter.\r\n\r\nLast paragraph.\r\n";
  const image = "![top](top.svg)";
  const start = crlf.indexOf(image);
  const gap = start + image.length + 2;
  assert.equal(crlf[gap], "\r");
  assert.equal(run(caretAt(crlf, gap), ["Home"]).cursor, start);
  assert.notEqual(run(caretAt(crlf, gap), ["Home"]).cursor, crlf.lastIndexOf("Last paragraph"));
  assert.equal(run(caretAt(crlf, gap), ["j"]).cursor, crlf.indexOf("After."));
  assert.equal(run(caretAt(crlf, gap), ["k"]).cursor, start);
});

// The fence in the rendered view is one block. j, k, and V still move one line of code.
test("j and k move one line of a code fence and keep the column", () => {
  const start = "Intro.\n\n```javascript\nfunction f() {\n  ‸return 1;\n  return 2;\n}\n```\n\nEnd.\n";
  const down = run(start, ["j"]);
  assert.equal(down.doc, marked(start).doc);
  assert.equal(lineAtCaret(down), "  return 2;");
  assert.equal(down.cursor - down.doc.indexOf("  return 2;"), 2);
  const up = run(down.show, ["k"], { vim: down.vim });
  assert.equal(lineAtCaret(up), "  return 1;");
  assert.equal(up.cursor - up.doc.indexOf("  return 1;"), 2);
  const back = run(up.show, ["k"], { vim: up.vim });
  assert.equal(lineAtCaret(back), "function f() {");
  assert.equal(back.cursor - back.doc.indexOf("function f() {"), 2);
  const before = run(back.show, ["k"], { vim: back.vim });
  assert.equal(lineAtCaret(before), "Intro.");
  const into = run(before.show, ["j"], { vim: before.vim });
  assert.equal(lineAtCaret(into), "function f() {");
  const two = run(start, ["2", "j"]);
  assert.equal(lineAtCaret(two), "}");
  assert.equal(two.vim.column, 2);
  assert.equal(two.doc[two.cursor], "}");
  const restored = run("```javascript\n  ‸return 1;\n}\n  return 2;\n```\n", ["j", "j"]);
  assert.equal(lineAtCaret(restored), "  return 2;");
  assert.equal(restored.cursor - restored.doc.indexOf("  return 2;"), 2);
  const last = run(start, ["j", "j", "j"]);
  assert.equal(lineAtCaret(last), "End.");
  const backToBrace = run(last.show, ["k"], { vim: last.vim });
  assert.equal(lineAtCaret(backToBrace), "}");
  assert.equal(backToBrace.doc[backToBrace.cursor], "}");
  const fromEnd = run("Intro.\n\n```javascript\nfunction f() {\n  return 1;\n}\n```\n\nEn‸d.\n", ["k"]);
  assert.equal(lineAtCaret(fromEnd), "}");
  assert.equal(fromEnd.doc[fromEnd.cursor], "}");
  const above = run(fromEnd.show, ["k"], { vim: fromEnd.vim });
  assert.equal(lineAtCaret(above), "  return 1;");
});

// Column 13 is the 13th glyph. The line under it is shorter, so stock vim stops
// on its last glyph. The blank after the fence is the space between blocks.
test("j stops on the last glyph of a short code line and skips the blank after the fence", () => {
  const text = "Before the fence.\n\n```js\nconst alpha = 1;\nlet b = 2;\nconst gamma = 3;\n```\n\nAfter the fence.\n";
  const line1 = text.indexOf("const alpha");
  const line2 = text.indexOf("let b");
  const line3 = text.indexOf("const gamma");
  const after = text.indexOf("After");
  assert.equal(line1, 25);
  assert.equal(line2, 42);
  assert.equal(text[51], ";");
  assert.equal(text[52], "\n");
  assert.equal(line3, 53);
  assert.equal(text[74], "\n");
  assert.equal(after, 75);

  const at = (offset) => text.slice(0, offset) + "‸" + text.slice(offset);
  const down = run(at(line1 + 12), ["j"]);
  assert.equal(down.cursor, 51);
  assert.equal(down.vim.column, 12);
  const third = run(down.show, ["j"], { vim: down.vim });
  assert.equal(third.cursor, line3 + 12);
  const back = run(third.show, ["k"], { vim: third.vim });
  assert.equal(back.cursor, 51);
  const top = run(back.show, ["k"], { vim: back.vim });
  assert.equal(top.cursor, line1 + 12);
  const two = run(at(line1 + 12), ["2", "j"]);
  assert.equal(two.cursor, line3 + 12);

  const fromLast = run(at(line3), ["j"]);
  assert.ok(fromLast.cursor >= after && fromLast.cursor <= after + "After the fence.".length);
  assert.notEqual(fromLast.cursor, 74);
  const fromAfter = run(at(after), ["k"]);
  assert.ok(fromAfter.cursor >= line3 && fromAfter.cursor <= line3 + "const gamma = 3;".length);
  assert.notEqual(fromAfter.cursor, 74);
  const before = run(at(0), ["j"]);
  assert.equal(before.cursor, line1);

  const crlf = "```js\nconst alpha = 1;\r\nlet b = 2;\r\nconst gamma = 3;\r\n```\r\n";
  const crlfSemi = crlf.indexOf("let b = 2;") + "let b = 2;".length - 1;
  const crlfDown = run(crlf.slice(0, crlf.indexOf("const alpha") + 12) + "‸" + crlf.slice(crlf.indexOf("const alpha") + 12), ["j"]);
  assert.equal(crlfDown.cursor, crlfSemi);
  assert.equal(crlfDown.doc[crlfDown.cursor], ";");

  const blankBody = "```js\nconst alpha = 1;\n\nlet b = 2;\n```\n";
  const emptyAt = blankBody.indexOf(";\n\n") + 2;
  const ontoEmpty = run(blankBody.slice(0, blankBody.indexOf("const alpha") + 12) + "‸" + blankBody.slice(blankBody.indexOf("const alpha") + 12), ["j"]);
  assert.equal(ontoEmpty.cursor, emptyAt);
  assert.equal(ontoEmpty.doc[ontoEmpty.cursor], "\n");

  const second = "```js\nlet b = 2;\n```\n\n\nAfter.\n";
  const secondBlank = second.indexOf("\n\n\n") + 2;
  const ontoSecond = run(second.slice(0, second.indexOf("let b")) + "‸" + second.slice(second.indexOf("let b")), ["j"]);
  assert.equal(ontoSecond.cursor, secondBlank);
  assert.notEqual(ontoSecond.cursor, second.indexOf("After"));
  const fromSecondAfter = run(second.slice(0, second.indexOf("After")) + "‸" + second.slice(second.indexOf("After")), ["k"]);
  assert.equal(fromSecondAfter.cursor, secondBlank);

  const between = "```js\nlet b = 2;\n```\n\n```js\nconst gamma = 3;\n```\n";
  const nextFence = between.indexOf("const gamma");
  const across = run(between.slice(0, between.indexOf("let b")) + "‸" + between.slice(between.indexOf("let b")), ["j"]);
  assert.equal(across.cursor, nextFence);

  const trail = "```js\nlet b = 2;\n```\n\n";
  const onTrail = run(trail.slice(0, trail.indexOf("let b")) + "‸" + trail.slice(trail.indexOf("let b")), ["j"]);
  assert.equal(onTrail.cursor, trail.lastIndexOf("\n"));
  assert.equal(lineAtCaret(onTrail), "");

  const diagramDoc = "‸x\n\n```mermaid\ngraph TD\nA-->B\n```\n\nAfter.\n";
  const diagram = run(diagramDoc, ["j"]);
  assert.equal(diagram.doc.slice(diagram.cursor, diagram.cursor + 3), "```");
  const over = run(diagramDoc, ["2", "j"]);
  assert.equal(lineAtCaret(over), "After.");
  assert.ok(over.cursor >= over.doc.indexOf("After"));
  assert.equal(run("abcde‸f\n\nhi\n", ["j"]).show, "abcdef\n\nh‸i\n");
  assert.equal(run("abcde‸f\nhi\n", ["j"], { raw: true }).show, "abcdef\nh‸i\n");
});

test("V selects one line of a code fence and Vj selects the next", () => {
  const start = "Intro.\n\n```javascript\nfunction f() {\n  ‸return 1;\n  return 2;\n}\n```\n\nEnd.\n";
  const line = run(start, ["V"]);
  assert.equal(line.vim.mode, "visual-line");
  assert.equal(line.anchor, line.doc.indexOf("  return 1;"));
  assert.equal(line.cursor, line.doc.indexOf("  return 1;") + "  return 1;".length);
  const two = run(line.show, ["j"], { vim: line.vim });
  assert.equal(two.vim.mode, "visual-line");
  assert.equal(two.anchor, line.anchor);
  assert.equal(two.cursor, two.doc.indexOf("  return 2;") + "  return 2;".length);
  const effect = last(run(two.show, ["g", "c"], { vim: two.vim })).effect;
  assert.equal(effect.type, "comment-add");
  assert.equal(effect.anchor, two.doc.indexOf("  return 1;"));
  assert.equal(effect.cursor, two.doc.indexOf("}"));
  const cut = run(start, ["V", "j", "d"]);
  assert.equal(cut.doc, "Intro.\n\n```javascript\nfunction f() {\n}\n```\n\nEnd.\n");
});

test("visual-line j and k select whole lines", () => {
  const span = (out) => out.doc.slice(Math.min(out.anchor, out.cursor), Math.max(out.anchor, out.cursor));
  const doc = "a\n\nbb\n\nccc\n\ndddd\n\neeeee\n\nffffff\n\nggggggg\n";
  const mid = doc.indexOf("dddd");
  const down = run(`${doc.slice(0, mid)}‸${doc.slice(mid)}`, ["V", "j", "j", "j"]);
  assert.equal(down.vim.mode, "visual-line");
  assert.equal(down.vim.column, 0);
  assert.equal(span(down), doc.slice(mid, doc.indexOf("ggggggg") + "ggggggg".length));
  const back = run(down.show, ["k", "k", "k"], { vim: down.vim });
  assert.equal(span(back), "dddd");
  assert.equal(back.anchor, mid);
  assert.equal(back.cursor, mid + "dddd".length);
  assert.equal(back.vim.column, 0);
  const up = run(back.show, ["k", "k", "k"], { vim: back.vim });
  assert.equal(span(up), doc.slice(0, mid + "dddd".length));
  assert.equal(up.vim.column, 0);

  const heads = "# A\n\n## B\n\n### C\n\nbody\n";
  const first = run("#‸ A\n\n## B\n\n### C\n\nbody\n", ["V", "j"]);
  assert.equal(first.vim.mode, "visual-line");
  assert.equal(first.anchor, 0);
  // The blank under the heading is not a drawn line, so j covers ## B.
  assert.equal(first.cursor, heads.indexOf("## B") + "## B".length);
  assert.equal(span(first), "# A\n\n## B");

  const bullets = run("-‸ a\n- bb\n", ["V", "j"]);
  assert.equal(span(bullets), "- a\n- bb");
  const ordered = run("1.‸ a\n2. bb\n", ["V", "j"]);
  assert.equal(span(ordered), "1. a\n2. bb");

  const image = "Before.\n\n![box](box.svg)\n\nAfter.\n";
  const token = "![box](box.svg)";
  const pictured = run(`‸${image}`, ["V", "j"]);
  assert.equal(pictured.anchor, 0);
  assert.equal(pictured.cursor, image.indexOf(token) + token.length);
  assert.equal(span(pictured).includes(token), true);

  const joined = "one\ntwo\nthree";
  const held = run(`‸${joined}`, ["V", "j"]);
  assert.equal(span(held), joined);
  assert.equal(held.cursor, joined.length);
  const alone = run("‸one\ntwo\nthree\n\nfour\n", ["V"]);
  assert.equal(span(alone), "one\ntwo\nthree");
  const next = run("‸one\ntwo\nthree\n\nfour\n", ["V", "j"]);
  assert.equal(span(next), "one\ntwo\nthree\n\nfour");
  assert.notEqual(next.cursor, next.doc.indexOf("two"));
});

test("raw j moves one source line, fence or not", () => {
  const opener = run("Before.\n‸\n```js\none\ntwo\n```\n", ["j"], { raw: true });
  assert.equal(lineAtCaret(opener), "```js");
  const body = run(opener.show, ["j"], { raw: true, vim: opener.vim });
  assert.equal(lineAtCaret(body), "one");
  const next = run(body.show, ["j"], { raw: true, vim: body.vim });
  assert.equal(lineAtCaret(next), "two");
  const rendered = run("Be‸fore.\n\n```js\none\ntwo\n```\n", ["j"]);
  assert.equal(lineAtCaret(rendered), "one");
});

test("VW.10: j onto a diagram lands on its opener", () => {
  const out = run("‸x\n\n```mermaid\ngraph TD\nA-->B\n```\n", ["j"]);
  assert.equal(out.show.startsWith("x\n\n‸```mermaid\n"), true);
  assert.equal(out.doc[out.cursor], "`");
});

test("VW.11: a counted l stops before a CRLF break", () => {
  const doc = "al‸pha\r\nbeta\r\n";
  const three = run(doc, ["3", "l"], { raw: true });
  assert.equal(three.show, "alph‸a\r\nbeta\r\n");
  assert.equal(last(three).effect.type, "caret");
  const one = run(doc, ["l"], { raw: true });
  assertView(one, "l", 1);
  assert.equal(one.doc, "alpha\r\nbeta\r\n");
  assert.equal(skipHidden(one.doc, one.doc.indexOf("\n"), "backward", { gap: false }), one.doc.indexOf("\r"));
});

test("VW.12: v then j selects through the next paragraph and not onto the blank", () => {
  const out = run("al‸pha\n\nbeta\n", ["v", "j"]);
  assert.equal(out.vim.mode, "visual");
  assert.equal(out.anchor, 2);
  // Stock vim: j keeps the Visual cursor's column, 2, so the highlight runs through the t of beta.
  assert.equal(out.show, "al«pha\n\nbet‸a\n");
  assert.notEqual(out.cursor, out.doc.indexOf("\n\n") + 1);
  assert.equal(out.doc, "alpha\n\nbeta\n");
});

test("visual selection includes the glyph under the caret", () => {
  const selected = run("‸one two three\n", ["v", "e", "e"]);
  assert.equal(selected.show, "«one two‸ three\n");
  assert.equal(selected.doc.slice(selected.anchor, selected.cursor), "one two");
  const block = visualBlockOffset(selected.doc, selected.anchor, selected.cursor, selected.vim.mode);
  assert.equal(selected.doc[block], "o");
  assert.ok(block >= selected.anchor && block < selected.cursor);
  const cut = run("‸one two three\n", ["v", "e", "e", "d"]);
  assert.equal(cut.doc, " three\n");
  assert.equal(cut.show, "‸ three\n");
  const noted = run("‸one two three\n", ["v", "e", "e", "g", "c"]);
  assert.equal(noted.anchor, 0);
  assert.equal(noted.cursor, "one two".length);
  assert.equal(last(noted).effect.type, "comment-add");

  const down = run("al‸pha\n\nbeta\n", ["v", "j", "d"]);
  assert.equal(down.doc, "ala\n");
  assert.equal(down.show, "al‸a\n");
  const found = run("‸one two\n", ["v", "f", "w", "d"]);
  assert.equal(found.doc, "o\n");
  assert.equal(found.show, "‸o\n");

  const column = run("‸abcdef\n\nghijkl\n\nmnopqr\n", ["v", "f", "c", "j", "j"]);
  assert.equal(column.vim.column, 2);
  const on = visualBlockOffset(column.doc, column.anchor, column.cursor, column.vim.mode);
  assert.equal(column.doc[on], "o");
  assert.ok(on >= column.anchor && on < column.cursor);
  // Stock vim: j keeps the Visual cursor's column, 0 here.
  const again = run("‸abcdef\n\nghijkl\n\nmnopqr\n", ["v", "j", "j"]);
  assert.equal(again.vim.column, 0);
  assert.equal(again.doc[visualBlockOffset(again.doc, again.anchor, again.cursor, again.vim.mode)], "m");
});

// The vim keys list every command. A key that is not listed changes nothing.
test("VX.1: a key that is not a listed command changes nothing in normal or visual", () => {
  const keys = ["Q", "K", "(", ")", "R", "&", { key: "e", ctrl: true }, { key: "o", ctrl: true }, { key: "q", ctrl: true }, { key: "k", ctrl: true }, { key: "Insert" }];
  for (const key of keys) {
    const normal = run("‸alpha\n", [key]);
    assert.equal(normal.steps[0].match, "none", JSON.stringify(key));
    assert.equal(normal.steps[0].consumed, true);
    assert.equal(normal.steps[0].effect, null);
    assert.equal(normal.show, "‸alpha\n");
    assert.equal(normal.vim.mode, "normal");
    const visual = run("«alpha‸ beta\n", [key], { mode: "visual" });
    assert.equal(visual.steps[0].match, "none");
    assert.equal(visual.steps[0].consumed, true);
    assert.equal(visual.vim.mode, "visual");
    assert.equal(visual.show, "«alpha‸ beta\n");
  }
});

// "There are no macros and no marks." In stock vim q, @, and m read a
// register or mark name, and ' and ` read a mark name. Each whole command
// does nothing here, and the name is not a command of its own.
test("VX.2: qa, @a, ma, 'a, and `a do nothing, and the key after the name runs alone", () => {
  for (const lead of ["q", "@", "m", "'", "`"]) {
    const normal = run("‸alpha\n", [lead, "x"]);
    assert.equal(normal.steps[0].match, "partial", lead);
    assert.equal(normal.steps[1].match, "none", lead);
    assert.equal(normal.steps[1].consumed, true, lead);
    assert.equal(normal.steps[1].effect, null, lead);
    assert.equal(normal.show, "‸alpha\n", lead);
    assert.equal(normal.vim.mode, "normal", lead);
    assert.equal(normal.vim.input.keyBuffer, "", lead);
    const visual = run("«alpha‸ beta\n", [lead, "d"], { mode: "visual" });
    assert.equal(visual.steps[1].match, "none", lead);
    assert.equal(visual.vim.mode, "visual", lead);
    assert.equal(visual.show, "«alpha‸ beta\n", lead);
    const after = run("‸alpha\n", [lead, "a", "x"]);
    assert.equal(after.show, "‸lpha\n", lead);
    const escaped = run("‸alpha\n", [lead, "Escape", "x"]);
    assert.equal(escaped.show, "‸lpha\n", lead);
  }
});

// Stock vim reads a name after q, @, and m only with no operator waiting.
// ' and ` are motions, so after d they still read the mark name.
test("after an operator, q, @, and m cancel it, and ' and ` take the mark name", () => {
  for (const lead of ["q", "@", "m"]) {
    const out = run("‸alpha\n", ["d", lead, "x"]);
    assert.equal(out.steps[1].match, "none", lead);
    assert.equal(out.vim.input.operator, null, lead);
    assert.equal(out.show, "‸lpha\n", lead);
  }
  for (const lead of ["'", "`"]) {
    const out = run("‸alpha beta\n", ["d", lead, "a", "w"]);
    assert.equal(out.steps[1].match, "partial", lead);
    assert.equal(out.steps[2].effect, null, lead);
    assert.equal(out.doc, "alpha beta\n", lead);
    assert.equal(out.show, "alpha ‸beta\n", lead);
  }
});

test("VX.3: g and z pairs that are not commands do nothing", () => {
  for (const pair of ["gv", "gi", "gq", "gw", "zf", "zo", "zc", "za"]) {
    const out = run("‸alpha\n", [pair[0], pair[1]]);
    assert.equal(out.steps[0].match, "partial", pair);
    assert.equal(out.steps[1].match, "none", pair);
    assert.equal(out.steps[1].consumed, true);
    assert.equal(out.show, "‸alpha\n");
    assert.equal(out.vim.input.keyBuffer, "");
  }
});

test("VX.4: a register name after a quote is consumed and does nothing", () => {
  const out = run("‸alpha\n", ['"', "a"]);
  assert.equal(out.steps[0].match, "partial");
  assert.equal(out.steps[1].match, "none");
  assert.equal(out.steps[1].consumed, true);
  assert.equal(out.vim.input.keyBuffer, "");
  assert.equal(out.vim.input.operator, null);
  assert.equal(out.show, "‸alpha\n");
});

test("VX.5: page chords such as Ctrl-C and Command-V are not vim keys", () => {
  const chords = ["a", "c", "v", "x", "y", "z"];
  for (const id of chords) {
    for (const mode of ["normal", "visual", "insert"]) {
      for (const field of ["ctrl", "meta"]) {
        const out = run("‸alpha\n", [{ key: id, [field]: true }], { mode });
        assert.equal(out.steps[0].match, "none", `${field}-${id} ${mode}`);
        assert.equal(out.steps[0].consumed, false);
        assert.equal(out.steps[0].effect, null);
        assert.equal(out.doc, "alpha\n");
      }
    }
  }
});

test("VX.6: dot with nothing to repeat and di( outside brackets change nothing, insert leaves Ctrl-R to the page, and : prompts", () => {
  const dot = run("‸alpha\n", ["."]);
  assert.equal(dot.steps[0].match, "full");
  assert.equal(dot.steps[0].consumed, true);
  assert.equal(dot.steps[0].effect, null);
  assert.equal(dot.show, "‸alpha\n");
  const insert = run("al‸pha\n", [{ key: "r", ctrl: true }], { mode: "insert" });
  assert.equal(insert.steps[0].match, "none");
  assert.equal(insert.steps[0].consumed, false);
  assert.equal(insert.doc, "alpha\n");
  const object = run("‸alpha\n", ["d", "i", "("]);
  assert.equal(object.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);
  assert.equal(object.doc, "alpha\n");
  assert.equal(object.vim.input.operator, null);
  const ex = run("‸alpha\n", [":"]);
  assert.equal(ex.steps[0].effect.type, "prompt");
  assert.equal(ex.steps[0].effect.kind, "ex");
  assert.equal(ex.doc, "alpha\n");
});

test("VO.2: dw on the last word deletes to the end of the line", () => {
  const end = run("alpha ‸beta\n", ["d", "w"]);
  assert.equal(end.show, "alpha ‸\n");
  assert.equal(end.vim.mode, "normal");
  assert.equal(oneSplice(end).text, "");
  assert.equal(run("al‸pha beta\n", ["d", "w"]).show, "al‸beta\n");
  assert.equal(run("alpha ‸beta\n\ngamma\n", ["d", "w"]).show, "alpha ‸\n\ngamma\n");
});

test("VO.3: cw changes to the end of the word, and on spaces it changes the spaces", () => {
  const word = run("al‸pha beta\n", ["c", "w"]);
  assert.equal(word.show, "al‸ beta\n");
  assert.equal(word.vim.mode, "insert");
  assert.equal(oneSplice(word).text, "");
  const spaces = run("alpha‸   beta\n", ["c", "w"]);
  assert.equal(spaces.show, "alpha‸beta\n");
  assert.equal(spaces.vim.mode, "insert");
});

test("VO.4: dw and cw stop at the end of the vim line", () => {
  const joined = run("al‸pha\nbeta\n", ["d", "w"]);
  assert.equal(joined.show, "al‸beta\n");
  assert.equal(oneSplice(joined).text, "");
  const apart = run("al‸pha\n\nbeta\n", ["d", "w"]);
  assert.equal(apart.show, "al‸\n\nbeta\n");
  assert.equal(oneSplice(apart).text, "");
  const raw = run("al‸pha\nbeta\n", ["d", "w"], { raw: true });
  assert.equal(raw.show, "al‸\nbeta\n");
  assert.equal(oneSplice(raw).text, "");
  const joinedChange = run("al‸pha\nbeta\n", ["c", "w"]);
  assert.equal(joinedChange.show, "al‸beta\n");
  assert.equal(joinedChange.vim.mode, "insert");
  const apartChange = run("al‸pha\n\nbeta\n", ["c", "w"]);
  assert.equal(apartChange.show, "al‸\n\nbeta\n");
  assert.equal(apartChange.vim.mode, "insert");
  const rawChange = run("al‸pha\nbeta\n", ["c", "w"], { raw: true });
  assert.equal(rawChange.show, "al‸\nbeta\n");
  assert.equal(rawChange.vim.mode, "insert");
  const held = run("alpha‸\n\nbeta\n", ["d", "w"]);
  assert.equal(held.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);
  assert.equal(held.show, "alpha‸\n\nbeta\n");
  assert.equal(held.vim.mode, "normal");
  const rawHeld = run("alpha‸\nbeta\n", ["d", "w"], { raw: true });
  assert.equal(rawHeld.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);
  assert.equal(rawHeld.show, "alpha‸\nbeta\n");
});

test("VO.5: de, df, and d% are inclusive, and a missed motion deletes nothing", () => {
  assert.equal(run("‸alpha beta\n", ["d", "e"]).show, "‸ beta\n");
  assert.equal(run("‸alpha beta\n", ["d", "f", "b"]).show, "‸eta\n");
  assert.equal(run("‸(a [b] c) d\n", ["d", "%"]).show, "‸ d\n");
  const miss = run("‸alpha beta\n", ["d", "f", "q"]);
  assert.equal(miss.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);
  assert.equal(miss.show, "‸alpha beta\n");
  const bare = run("‸alpha beta\n", ["d", "%"]);
  assert.equal(bare.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);
  assert.equal(bare.show, "‸alpha beta\n");
});

// Stock vim: t is inclusive and lands before its target, so dt keeps the
// target. T is exclusive and lands after it, so dT keeps the target too.
test("VO.6: dt deletes up to the character before the target, and dT back to the character after it", () => {
  assert.equal(run("‸alpha beta\n", ["d", "t", "b"]).show, "‸beta\n");
  assert.equal(run("alpha be‸ta\n", ["d", "T", "a"]).show, "alpha‸ta\n");
  assert.equal(run("‸ab\n", ["d", "t", "b"]).show, "‸b\n");
  assert.equal(run("a‸b\n", ["d", "T", "a"]).show, "a‸b\n");
});

// Stock vim: b and F are exclusive and keep the caret's character. ge is
// inclusive, so it takes the caret's character too. A repeated find is
// inclusive when it runs forward and exclusive when it runs back.
test("VO.7: db and dF keep the character under the caret, and dge deletes it", () => {
  assert.equal(run("alpha be‸ta\n", ["d", "b"]).show, "alpha ‸ta\n");
  assert.equal(run("alpha be‸ta\n", ["d", "g", "e"]).show, "alph‸a\n");
  assert.equal(run("alpha be‸ta\n", ["d", "F", "a"]).show, "alph‸ta\n");
  assert.equal(run("‸a-b-c-d\n", ["f", "-", ";", "d", ","]).show, "a‸-c-d\n");
  assert.equal(run("‸a-b-c-d\n", ["t", "-", ";", ";", "d", ","]).show, "a-‸c-d\n");
});

test("VO.8: d$, D, C, and c$ run to the end of the line", () => {
  const cut = run("al‸pha beta\n", ["d", "$"]);
  assert.equal(cut.show, "al‸\n");
  assert.equal(cut.vim.mode, "normal");
  assert.equal(oneSplice(cut).text, "");
  const big = run("al‸pha beta\n", ["D"]);
  assert.equal(big.show, "al‸\n");
  assert.equal(big.vim.mode, "normal");
  assert.equal(oneSplice(big).text, "");
  const change = run("al‸pha beta\n", ["C"]);
  assert.equal(change.show, "al‸\n");
  assert.equal(change.vim.mode, "insert");
  assert.equal(oneSplice(change).text, "");
  const motion = run("al‸pha beta\n", ["c", "$"]);
  assert.equal(motion.show, "al‸\n");
  assert.equal(motion.vim.mode, "insert");
});

test("VO.9: dj deletes the vim line and the one below", () => {
  const out = run("al‸pha\n\nbeta\n\ngamma\n", ["d", "j"]);
  assert.equal(out.show, "‸gamma\n");
  assert.equal(out.vim.mode, "normal");
  assert.equal(oneSplice(out).text, "");
});

test("VO.14: a counted x stops at the end of the line, and x there does nothing", () => {
  const three = run("al‸pha\n", ["3", "x"]);
  assert.equal(three.show, "al‸\n");
  assert.equal(three.vim.mode, "normal");
  assert.equal(oneSplice(three).text, "");
  const five = run("al‸pha\n", ["5", "x"]);
  assert.equal(five.show, "al‸\n");
  assert.equal(oneSplice(five).text, "");
  const end = run("alpha‸\n", ["3", "x"]);
  assert.equal(end.show, "alpha‸\n");
  assert.equal(last(end).match, "full");
  assert.equal(last(end).effect, null);
});

test("VO.15: a counted X stops at the start of the line", () => {
  const three = run("alp‸ha\n", ["3", "X"]);
  assert.equal(three.show, "‸ha\n");
  assert.equal(oneSplice(three).text, "");
  const short = run("al‸pha\n", ["3", "X"]);
  assert.equal(short.show, "‸pha\n");
  assert.equal(oneSplice(short).text, "");
});

test("VO.16: s deletes the counted characters and enters insert", () => {
  const one = run("al‸pha\n", ["s"]);
  assert.equal(one.show, "al‸ha\n");
  assert.equal(one.vim.mode, "insert");
  assert.equal(oneSplice(one).text, "");
  const three = run("al‸pha\n", ["3", "s"]);
  assert.equal(three.show, "al‸\n");
  assert.equal(three.vim.mode, "insert");
  assert.equal(oneSplice(three).text, "");
});

test("VO.17: cc and S leave one empty line and enter insert", () => {
  const mid = run("one\n\nt‸wo\n\nthree\n", ["c", "c"]);
  assert.equal(mid.show, "one\n\n‸\n\nthree\n");
  assert.equal(mid.vim.mode, "insert");
  assert.equal(oneSplice(mid).text, "\n");
  const para = run("al‸pha\nbeta\n", ["c", "c"]);
  assert.equal(para.show, "‸\n");
  assert.equal(para.vim.mode, "insert");
  assert.equal(oneSplice(para).text, "\n");
  const raw = run("alpha\nbe‸ta\ngamma\n", ["c", "c"], { raw: true });
  assert.equal(raw.show, "alpha\n‸\ngamma\n");
  assert.equal(raw.vim.mode, "insert");
  assert.equal(oneSplice(raw).text, "\n");
  const midS = run("one\n\nt‸wo\n\nthree\n", ["S"]);
  assert.equal(midS.show, "one\n\n‸\n\nthree\n");
  assert.equal(midS.vim.mode, "insert");
  assert.equal(oneSplice(midS).text, "\n");
  const paraS = run("al‸pha\nbeta\n", ["S"]);
  assert.equal(paraS.show, "‸\n");
  assert.equal(paraS.vim.mode, "insert");
  const rawS = run("alpha\nbe‸ta\ngamma\n", ["S"], { raw: true });
  assert.equal(rawS.show, "alpha\n‸\ngamma\n");
  assert.equal(rawS.vim.mode, "insert");
  assert.equal(oneSplice(rawS).text, "\n");
});

test("VO.18: x stores the character, a dh that moves nothing keeps the register, and P puts it back", () => {
  const out = run("‸ab\n", ["x", "d", "h", "P"]);
  assert.equal(out.show, "‸ab\n");
  assert.equal(out.steps[0].effect.type, "forward-delete");
  assert.equal(out.steps[0].vim.register.text, "a");
  assert.equal(out.steps[0].vim.register.linewise, false);
  const dh = out.steps[2];
  assert.notEqual(dh.effect && dh.effect.type, "splice");
  assert.equal(dh.vim.register.text, "a");
  assert.equal(dh.vim.register.linewise, false);
  oneSplice(out);
});

test("VO.19c: a visual delete that ends inside a comment keeps the opener on the text that remains", () => {
  const out = run("«See {c1}th‸is{/c1} now.", ["d"], { mode: "visual" });
  assert.equal(out.show, "‸{c1}is{/c1} now.");
  assert.equal(out.vim.mode, "normal");
  const effect = oneSplice(out);
  assert.equal(effect.from, 0);
  assert.equal(effect.to, 10);
  assert.equal(effect.text, "{c1}");
  assert.equal(effect.caret, 0);
  assert.equal(effect.yank.text, "See {c1}th");
  assert.equal(effect.yank.linewise, false);
});

test("insert mode does not take a printable key or an arrow", () => {
  const out = run("‸alpha\n", ["x"], { mode: "insert" });
  assert.equal(out.steps[0].match, "none");
  assert.equal(out.steps[0].consumed, false);
  assert.equal(out.steps[0].effect, null);
  assert.equal(out.doc, "alpha\n");
  const arrow = run("al‸pha\n", ["ArrowLeft"], { mode: "insert" });
  assert.equal(arrow.steps[0].consumed, false);
  assert.equal(arrow.steps[0].effect, null);
});

test("Escape from insert backs onto the previous character, and Escape from Visual leaves the caret on the Visual cursor", () => {
  const insert = (extra = {}) => ({
    mode: "insert",
    input: { prefixRepeat: "", operator: null, motionRepeat: "", motion: null, keyBuffer: "" },
    register: { text: "kept", linewise: false },
    search: { pattern: "a", forward: true },
    find: { ch: "p", forward: true, till: false },
    column: 4,
    once: false,
    ...extra,
  });

  const end = run("alphax‸\n", ["Escape"], { vim: insert() });
  assert.equal(end.show, "alpha‸x\n");
  assert.equal(end.vim.mode, "normal");
  assert.equal(end.vim.column, null);
  assert.equal(end.vim.register.text, "kept");
  assert.equal(end.vim.search.pattern, "a");
  assert.equal(end.vim.find.ch, "p");

  const bracket = run("alphax‸\n", [{ key: "[", ctrl: true }], { mode: "insert" });
  assert.equal(bracket.show, "alpha‸x\n");
  assert.equal(bracket.vim.mode, "normal");
  const ctrlEsc = run("alphax‸\n", [{ key: "Escape", ctrl: true }], { mode: "insert" });
  assert.equal(ctrlEsc.show, "alpha‸x\n");
  assert.equal(ctrlEsc.vim.mode, "normal");

  const mid = run("al‸pha\n", ["Escape"], { mode: "insert" });
  assert.equal(mid.show, "a‸lpha\n");

  const start = run("‸alpha\n", ["Escape"], { vim: insert() });
  assert.equal(start.show, "‸alpha\n");
  assert.equal(start.vim.mode, "normal");
  assert.equal(start.vim.column, 4);
  assert.equal(run("alpha\n‸beta\n", ["Escape"], { mode: "insert" }).show, "alpha\n‸beta\n");
  assert.equal(run("alpha\n‸\n", ["Escape"], { mode: "insert" }).show, "alpha\n‸\n");
  assert.equal(run("‸\n", ["Escape"], { mode: "insert" }).show, "‸\n");

  const typed = run("alpha betaxy‸\n", ["Escape", "x"], { mode: "insert" });
  assert.equal(typed.show, "alpha beta‸x\n");
  assert.equal(typed.vim.mode, "normal");

  const word = run("alpha key bindings‸ to\n", ["Escape", "x"], { mode: "insert" });
  assert.equal(word.show, "alpha key binding‸ to\n");

  const cr = run("alpha‸\r\n", ["Escape"], { mode: "insert" });
  assert.equal(cr.show, "alph‸a\r\n");
  const onBreak = run("alpha\r‸\n", ["Escape"], { mode: "insert" });
  assert.equal(onBreak.show, "alph‸a\r\n");
  assert.equal(run("‸\r\n", ["Escape"], { mode: "insert" }).show, "‸\r\n");
  assert.equal(run("\r‸\n", ["Escape"], { mode: "insert" }).show, "\r‸\n");

  const grin = "\uD83D\uDE00";
  assert.equal(run(`a${grin}‸\n`, ["Escape"], { mode: "insert" }).show, `a‸${grin}\n`);
  assert.equal(run(`a${grin}\r‸\n`, ["Escape"], { mode: "insert" }).show, `a‸${grin}\r\n`);

  const once = run("al‸pha\n", ["i", { key: "o", ctrl: true }, "Escape"]);
  assert.equal(once.show, "al‸pha\n");
  assert.equal(once.vim.mode, "insert");
  assert.equal(once.vim.once, false);

  // Stock vim: Escape from Visual leaves the caret on the Visual cursor, and V does not move it.
  const visual = run("al«p‸ha\n", ["Escape"], { mode: "visual" });
  assert.equal(visual.show, "al‸pha\n");
  assert.equal(visual.vim.mode, "normal");
  assert.equal(run("‸alpha beta\n", ["v", "e", "Escape"]).show, "alph‸a beta\n");
  assert.equal(run("alpha be‸ta\n", ["v", "b", "Escape"]).show, "alpha ‸beta\n");
  assert.equal(run("al‸pha beta\n", ["v", "v"]).show, "al‸pha beta\n");
  const line = run("al‸pha\n", ["V", "Escape"]);
  assert.equal(line.show, "al‸pha\n");
  assert.equal(line.vim.mode, "normal");
  assert.equal(run("al‸pha\n", ["V", "V"]).show, "al‸pha\n");
  assert.equal(run("alpha beta gam‸ma\nxy\n", ["V", "j", "Escape"], { raw: true, layout: false }).show, "alpha beta gamma\nx‸y\n");

  const pending = run("al‸pha\n", ["d", "Escape"]);
  assert.equal(pending.show, "al‸pha\n");
  assert.equal(pending.vim.mode, "normal");
  assert.equal(pending.vim.input.operator, null);
  assert.equal(run("al‸pha\n", ["Escape"]).show, "al‸pha\n");
});

test("VB.1: diw deletes the word and daw also takes the space after it", () => {
  const inner = run("alpha b‸eta gamma\n", ["d", "i", "w"]);
  assert.equal(inner.steps[1].match, "partial");
  assert.equal(inner.steps[1].vim.input.operator, "d");
  assert.equal(inner.steps[1].vim.input.keyBuffer, "i");
  assert.equal(inner.show, "alpha ‸ gamma\n");
  assert.equal(inner.vim.mode, "normal");
  assert.equal(inner.vim.input.operator, null);
  assert.equal(inner.vim.input.keyBuffer, "");
  assert.equal(oneSplice(inner).text, "");
  const around = run("alpha b‸eta gamma\n", ["d", "a", "w"]);
  assert.equal(around.show, "alpha ‸gamma\n");
  assert.equal(oneSplice(around).text, "");
});

test("VB.2: daw takes the spaces before the word when none follow", () => {
  const out = run("alpha be‸ta", ["d", "a", "w"]);
  assert.equal(out.show, "alpha‸");
  assert.equal(out.doc, "alpha");
  assert.equal(oneSplice(out).text, "");
});

// Stock vim: on blanks, iw is the run of blanks.
test("VB.3: diw on blanks deletes the blanks", () => {
  const out = run("alpha ‸ beta\n", ["d", "i", "w"]);
  assert.equal(out.show, "alpha‸beta\n");
  assert.equal(oneSplice(out).text, "");
  assert.equal(out.vim.register.text, "  ");
  assert.equal(run("‸  alpha\n", ["d", "i", "w"]).show, "‸alpha\n");
});

test("VB.4: ciw changes the word, and yiw yanks it for P", () => {
  const changed = run("alpha b‸eta gamma\n", ["c", "i", "w"]);
  assert.equal(changed.show, "alpha ‸ gamma\n");
  assert.equal(changed.vim.mode, "insert");
  assert.equal(oneSplice(changed).text, "");
  const yanked = run("alpha b‸eta gamma\n", ["y", "i", "w", "0", "P"]);
  const yank = yanked.steps[2];
  assert.equal(yank.match, "full");
  assert.equal(yank.consumed, true);
  assert.equal(yank.effect.type, "splice");
  assert.equal(Object.hasOwn(yank.effect, "group"), false);
  assert.equal(yank.effect.text, "beta");
  assert.equal(yank.effect.from, 6);
  assert.equal(yank.effect.to, 10);
  assert.equal(yank.vim.register.text, "beta");
  assert.equal(yank.vim.register.linewise, false);
  assert.equal(yanked.doc, "betaalpha beta gamma\n");
  // Stock vim: P of characters leaves the caret on the last character put.
  assert.equal(yanked.show, "bet‸aalpha beta gamma\n");
  assert.equal(yanked.vim.mode, "normal");
});

// Stock vim: a" also takes the blanks after the closing quote, or the blanks
// before the opening one when none follow.
test("VB.5: i\" and a\" act on a quote that closes on the source line, and a\" takes the blanks beside it", () => {
  const inner = run('say "he‸llo" now\n', ["d", "i", '"']);
  assert.equal(inner.show, 'say "‸" now\n');
  assert.equal(oneSplice(inner).text, "");
  const around = run('say "he‸llo" now\n', ["d", "a", '"']);
  assert.equal(around.show, "say ‸now\n");
  assert.equal(oneSplice(around).text, "");
  assert.equal(around.vim.register.text, '"hello" ');
  const before = run('say "he‸llo"\n', ["d", "a", '"']);
  assert.equal(before.doc, "say\n");
  assert.equal(before.vim.register.text, ' "hello"');
  assert.equal(run("it 'i‸s' ok\n", ["d", "a", "'"]).show, "it ‸ok\n");
  const open = run('say "he‸llo now\n', ["d", "i", '"']);
  assert.equal(open.show, 'say "he‸llo now\n');
  assert.equal(open.doc, 'say "hello now\n');
  assert.equal(last(open).effect, null);
  assert.equal(open.vim.input.operator, null);
  assert.equal(open.vim.input.keyBuffer, "");
  const split = run('say "he‸llo\nnow" ok\n', ["d", "i", '"']);
  assert.equal(split.show, 'say "he‸llo\nnow" ok\n');
  assert.equal(split.doc, 'say "hello\nnow" ok\n');
  assert.equal(last(split).effect, null);
});

// The backtick object is the inline code span around the caret. Like a",
// a` also takes the blanks after the span, or before it when none follow.
test("VB.6: i` and a` act on the code span around the caret, and a` takes the blanks after it", () => {
  const tick = "`";
  const sample = "a " + tick + "co" + CARET + "de" + tick + " b\n";
  const inner = run(sample, ["d", "i", tick]);
  assert.equal(inner.show, "a " + tick + CARET + tick + " b\n");
  assert.equal(inner.doc, "a " + tick + tick + " b\n");
  assert.equal(oneSplice(inner).text, "");
  const around = run(sample, ["d", "a", tick]);
  assert.equal(around.show, "a ‸b\n");
  assert.equal(oneSplice(around).text, "");
  assert.equal(around.vim.register.text, tick + "code" + tick + " ");
  const outside = run(CARET + "a " + tick + "code" + tick + " b\n", ["d", "i", tick]);
  assert.equal(outside.show, CARET + "a " + tick + "code" + tick + " b\n");
  assert.equal(outside.doc, "a " + tick + "code" + tick + " b\n");
  assert.equal(last(outside).effect, null);
  assert.equal(last(outside).match, "none");
});

test("VB.7: the bracket objects act on a link label, and the closing bracket names the same object", () => {
  const doc = "see [te‸xt](https://x.test/p) now\n";
  const inner = run(doc, ["d", "i", "["]);
  assert.equal(inner.show, "see [‸](https://x.test/p) now\n");
  assert.equal(oneSplice(inner).text, "");
  const around = run(doc, ["d", "a", "["]);
  assert.equal(around.show, "see ‸(https://x.test/p) now\n");
  assert.equal(oneSplice(around).text, "");
  const close = run(doc, ["d", "i", "]"]);
  assert.equal(close.show, "see [‸](https://x.test/p) now\n");
  assert.equal(close.doc, "see [](https://x.test/p) now\n");
  const bare = run("see [te‸xt] now\n", ["d", "i", "["]);
  assert.equal(bare.show, "see [te‸xt] now\n");
  assert.equal(bare.doc, "see [text] now\n");
  assert.equal(last(bare).effect, null);
  assert.equal(bare.vim.input.operator, null);
});

test("VB.8: dip keeps the blank lines, and dap takes the blank lines after the block", () => {
  const inner = run("one\n\nal‸pha\nbeta\n\ntwo\n", ["d", "i", "p"]);
  assert.equal(inner.show, "one\n\n‸\n\ntwo\n");
  assert.equal(inner.doc, "one\n\n\n\ntwo\n");
  assert.equal(oneSplice(inner).text, "");
  const around = run("one\n\nal‸pha\nbeta\n\ntwo\n", ["d", "a", "p"]);
  assert.equal(around.show, "one\n\n‸two\n");
  assert.equal(around.doc, "one\n\ntwo\n");
  assert.equal(oneSplice(around).text, "");
});

test("VB.9: a quote object with no quote on the line does nothing and clears the operator", () => {
  const out = run("say ‸hello\n", ["d", "i", '"']);
  assert.equal(out.show, "say ‸hello\n");
  assert.equal(out.doc, "say hello\n");
  assert.equal(last(out).match, "none");
  assert.equal(last(out).consumed, true);
  assert.equal(last(out).effect, null);
  assert.deepEqual(out.vim.input, {
    prefixRepeat: "",
    operator: null,
    motionRepeat: "",
    motion: null,
    keyBuffer: "",
  });
});

test("VB.10: an object that does not exist does nothing", () => {
  for (const ch of ["(", "{", "<", "t", "*", "_"]) {
    const out = run("al‸pha\n", ["d", "i", ch]);
    assert.equal(out.doc, "alpha\n", ch);
    assert.equal(out.show, "al‸pha\n", ch);
    assert.equal(last(out).match, "none", ch);
    assert.equal(last(out).consumed, true, ch);
    assert.equal(last(out).effect, null, ch);
    assert.equal(out.vim.input.operator, null, ch);
    assert.equal(out.vim.input.keyBuffer, "", ch);
  }
});

test("VD.1: >> writes one leading tab", () => {
  const out = run("al‸pha\n", [">", ">"]);
  assert.equal(out.show, "\t‸alpha\n");
  assert.equal(out.vim.mode, "normal");
  assert.equal(out.vim.input.operator, null);
  const effect = oneSplice(out);
  assert.equal(effect.text, "\talpha");
  assert.equal(effect.caret, 1);
  assert.equal(effect.yank, null);
});

test("VD.2: >> on a list item indents it, and a new ordered level starts at 1", () => {
  const bullet = run("- a\n- ‸b\n", [">", ">"]);
  assert.equal(bullet.show, "- a\n\t‸- b\n");
  assert.equal(oneSplice(bullet).text, "\t- b");
  const ordered = run("1. a\n2. ‸b\n", [">", ">"]);
  assert.equal(ordered.show, "1. a\n\t‸1. b\n");
  assert.equal(oneSplice(ordered).text, "\t1. b");
});

test("VD.3: << removes one leading tab or outdents a list item, and leaves spaces", () => {
  const plain = run("\tal‸pha\n", ["<", "<"]);
  assert.equal(plain.show, "‸alpha\n");
  assert.equal(plain.doc, "alpha\n");
  assert.equal(oneSplice(plain).text, "alpha");
  const item = run("- a\n\t- ‸b\n", ["<", "<"]);
  assert.equal(item.show, "- a\n- ‸b\n");
  assert.equal(oneSplice(item).text, "- b");
  const spaces = run("  al‸pha\n", ["<", "<"]);
  assert.equal(spaces.show, "  al‸pha\n");
  assert.equal(spaces.doc, "  alpha\n");
  assert.equal(last(spaces).match, "full");
  assert.equal(last(spaces).consumed, true);
  assert.equal(last(spaces).effect, null);
  assert.equal(spaces.vim.input.operator, null);
  const top = run("- ‸a\n", ["<", "<"]);
  assert.equal(top.show, "- ‸a\n");
  assert.equal(top.doc, "- a\n");
  assert.equal(last(top).effect, null);
  const spaced = run("2. two\n    2. ‸x\n", ["<", "<"]);
  assert.equal(spaced.show, "2. two\n3. ‸x\n");
  assert.equal(oneSplice(spaced).text, "3. x");
  const nested = run("2. a\n\t2. ‸b\n", ["<", "<"]);
  assert.equal(nested.show, "2. a\n3. ‸b\n");
  assert.equal(oneSplice(nested).text, "3. b");
});

test("VD.4: a count, a motion, or a text object gives > its lines", () => {
  const count = run("‸a\nb\nc\nd\n", ["3", ">", ">"]);
  assert.equal(count.show, "\t‸a\n\tb\n\tc\nd\n");
  assert.equal(count.doc, "\ta\n\tb\n\tc\nd\n");
  assert.equal(oneSplice(count).text, "\ta\n\tb\n\tc");
  const motion = run("‸a\nb\nc\nd\n", [">", "j"]);
  assert.equal(motion.show, "\t‸a\n\tb\nc\nd\n");
  assert.equal(motion.doc, "\ta\n\tb\nc\nd\n");
  assert.equal(oneSplice(motion).text, "\ta\n\tb");
  const para = run("one\n\nal‸pha\nbeta\n\ntwo\n", [">", "i", "p"]);
  assert.equal(para.show, "one\n\n\t‸alpha\n\tbeta\n\ntwo\n");
  assert.equal(para.doc, "one\n\n\talpha\n\tbeta\n\ntwo\n");
  const effect = oneSplice(para);
  assert.equal(effect.text, "\talpha\n\tbeta");
  assert.equal(para.vim.input.operator, null);
});

test("VD.6: == puts a list item one level under the item above and leaves other lines", () => {
  const item = run("- a\n\t\t- ‸b\n", ["=", "="]);
  assert.equal(item.show, "- a\n\t‸- b\n");
  assert.equal(item.doc, "- a\n\t- b\n");
  assert.equal(oneSplice(item).text, "\t- b");
  const plain = run("al‸pha\n", ["=", "="]);
  assert.equal(plain.show, "al‸pha\n");
  assert.equal(plain.doc, "alpha\n");
  assert.equal(last(plain).match, "full");
  assert.equal(last(plain).effect, null);
  assert.equal(plain.vim.input.operator, null);
  const deeper = run("- a\n- ‸b\n", ["=", "="]);
  assert.equal(deeper.show, "- a\n\t‸- b\n");
  const numbered = run("1. a\n\t\t2. ‸b\n", ["=", "="]);
  assert.equal(numbered.show, "1. a\n\t‸1. b\n");
});

test("VB.11: i and a enter insert in normal and start a text object in visual", () => {
  const out = run("‸alpha\n", ["i", "w"]);
  assert.equal(out.steps[0].vim.mode, "insert");
  assert.equal(out.steps[0].match, "full");
  assert.equal(out.steps[1].match, "none");
  assert.equal(out.steps[1].consumed, false);
  assert.equal(out.steps[1].effect, null);
  assert.equal(out.doc, "alpha\n");
  assert.equal(out.show, "‸alpha\n");
  const append = run("‸alpha\n", ["a", "w"]);
  assert.equal(append.steps[0].vim.mode, "insert");
  assert.equal(append.steps[1].match, "none");
  assert.equal(append.steps[1].consumed, false);
  assert.equal(append.doc, "alpha\n");
  const visual = run("alp‸ha\n", ["i", "w"], { mode: "visual" });
  assert.equal(visual.steps[0].match, "partial");
  assert.equal(visual.steps[0].vim.mode, "visual");
  assert.equal(visual.steps[0].vim.input.keyBuffer, "i");
  assert.equal(visual.vim.mode, "visual");
  assert.equal(visual.show, "«alpha‸\n");
  assert.equal(visual.doc, "alpha\n");
});

test("VI.6: raw o and O open source lines, with a count and CRLF", () => {
  const below = run("al‸pha\nbeta\n", ["o"], { raw: true });
  assert.equal(below.show, "alpha\n‸\nbeta\n");
  assert.equal(below.doc, "alpha\n\nbeta\n");
  assert.equal(below.vim.mode, "insert");
  assert.equal(below.vim.once, false);
  assert.equal(oneSplice(below).text, "\n");
  assert.equal(oneSplice(below).from, oneSplice(below).to);
  const above = run("al‸pha\nbeta\n", ["O"], { raw: true });
  assert.equal(above.show, "‸\nalpha\nbeta\n");
  assert.equal(above.doc, "\nalpha\nbeta\n");
  assert.equal(above.vim.mode, "insert");
  assert.equal(oneSplice(above).text, "\n");
  const three = run("al‸pha\nbeta\n", ["3", "o"], { raw: true });
  assert.equal(three.show, "alpha\n\n\n‸\nbeta\n");
  assert.equal(three.doc, "alpha\n\n\n\nbeta\n");
  assert.equal(three.vim.mode, "insert");
  assert.equal(oneSplice(three).text, "\n\n\n");
  const threeAbove = run("al‸pha\nbeta\n", ["3", "O"], { raw: true });
  assert.equal(threeAbove.show, "\n\n‸\nalpha\nbeta\n");
  assert.equal(threeAbove.doc, "\n\n\nalpha\nbeta\n");
  assert.equal(oneSplice(threeAbove).text, "\n\n\n");
  const crlf = run("al‸pha\r\nbeta\r\n", ["o"], { raw: true });
  assert.equal(crlf.show, "alpha\r\n‸\r\nbeta\r\n");
  assert.equal(crlf.doc, "alpha\r\n\r\nbeta\r\n");
  assert.equal(crlf.vim.mode, "insert");
  assert.equal(oneSplice(crlf).text, "\r\n");
  const bare = run("al‸pha", ["o"], { raw: true });
  assert.equal(bare.show, "alpha\n‸");
  assert.equal(bare.doc, "alpha\n");
  assert.equal(oneSplice(bare).text, "\n");
  const bareThree = run("al‸pha", ["3", "o"], { raw: true });
  assert.equal(bareThree.show, "alpha\n\n\n‸");
  assert.equal(oneSplice(bareThree).text, "\n\n\n");
});

test("VI.7: o in the formatted view opens a new paragraph below", () => {
  const plain = run("al‸pha\n", ["o"]);
  assert.equal(plain.show, "alpha\n\n‸\n");
  assert.equal(plain.doc, "alpha\n\n\n");
  assert.equal(plain.vim.mode, "insert");
  assert.equal(oneSplice(plain).text, "\n\n");
  assert.equal(oneSplice(plain).from, oneSplice(plain).to);
  const item = run("- al‸pha\n", ["o"]);
  assert.equal(item.show, "- alpha\n\n‸\n");
  assert.equal(item.doc, "- alpha\n\n\n");
  assert.equal(item.vim.mode, "insert");
  assert.equal(oneSplice(item).text, "\n\n");
  const heading = run("# Ti‸tle\n", ["o"]);
  assert.equal(heading.show, "# Title\n\n‸\n");
  assert.equal(heading.doc, "# Title\n\n\n");
  assert.equal(heading.vim.mode, "insert");
  assert.equal(oneSplice(heading).text, "\n\n");
  const three = run("al‸pha\n", ["3", "o"]);
  assert.equal(three.show, "alpha\n\n\n\n‸\n");
  assert.equal(three.doc, "alpha\n\n\n\n\n");
  assert.equal(three.vim.mode, "insert");
  assert.equal(oneSplice(three).text, "\n\n\n\n");
  const crlf = run("al‸pha\r\n", ["o"]);
  assert.equal(crlf.show, "alpha\r\n\r\n‸\r\n");
  assert.equal(crlf.doc, "alpha\r\n\r\n\r\n");
  assert.equal(oneSplice(crlf).text, "\r\n\r\n");
});

test("VI.9: O in the formatted view opens a new paragraph above", () => {
  const above = run("al‸pha\n", ["O"]);
  assert.equal(above.show, "‸\n\nalpha\n");
  assert.equal(above.doc, "\n\nalpha\n");
  assert.equal(above.vim.mode, "insert");
  assert.equal(oneSplice(above).text, "\n\n");
  assert.equal(oneSplice(above).from, 0);
  const three = run("al‸pha\n", ["3", "O"]);
  assert.equal(three.show, "\n\n‸\n\nalpha\n");
  assert.equal(three.doc, "\n\n\n\nalpha\n");
  assert.equal(three.vim.mode, "insert");
  assert.equal(oneSplice(three).text, "\n\n\n\n");
});

test("VI.10: o and O open below or above the whole rendered block", () => {
  const below = run("al‸pha\nbeta\n", ["o"]);
  assert.equal(below.show, "alpha\nbeta\n\n‸\n");
  assert.equal(below.doc, "alpha\nbeta\n\n\n");
  assert.equal(below.vim.mode, "insert");
  const effect = oneSplice(below);
  assert.equal(effect.text, "\n\n");
  assert.equal(effect.from, "alpha\nbeta\n".length);
  assert.equal(effect.to, effect.from);
  const inside = run("alpha\nbe‸ta\n", ["o"]);
  assert.equal(inside.show, "alpha\nbeta\n\n‸\n");
  assert.equal(inside.doc, "alpha\nbeta\n\n\n");
  const above = run("al‸pha\nbeta\n", ["O"]);
  assert.equal(above.show, "‸\n\nalpha\nbeta\n");
  assert.equal(above.doc, "\n\nalpha\nbeta\n");
  assert.equal(above.vim.mode, "insert");
  assert.equal(oneSplice(above).text, "\n\n");
  assert.equal(oneSplice(above).from, 0);
  const aboveInside = run("alpha\nbe‸ta\n", ["O"]);
  assert.equal(aboveInside.show, "‸\n\nalpha\nbeta\n");
  assert.equal(aboveInside.doc, "\n\nalpha\nbeta\n");
});

test("VJ.1: raw J joins the next line with a space", () => {
  const out = run("al‸pha\nbeta\n", ["J"], { raw: true });
  assert.equal(out.show, "alpha‸ beta\n");
  assert.equal(out.doc, "alpha beta\n");
  assert.equal(out.vim.mode, "normal");
  const effect = oneSplice(out);
  assert.equal(effect.text, " ");
  assert.equal(effect.caret, 5);
  assert.equal(effect.yank, null);
});

test("VJ.2: J adds no space after a trailing space", () => {
  const out = run("al‸pha \nbeta\n", ["J"]);
  assert.equal(out.show, "alpha ‸beta\n");
  assert.equal(out.doc, "alpha beta\n");
  assert.equal(out.vim.mode, "normal");
  const effect = oneSplice(out);
  assert.equal(effect.text, "");
  assert.equal(effect.yank, null);
});

// R119: J joins with a space. R112: in the formatted view a vim line is a paragraph, and the
// blank between paragraphs is not a line.
test("VJ.3: J on a paragraph joins the next paragraph with a space and rests the caret on that space", () => {
  const out = run("on‸e\n\ntwo\n", ["J"]);
  assert.equal(out.show, "one‸ two\n");
  assert.equal(out.doc, "one two\n");
  assert.equal(out.vim.mode, "normal");
  const effect = oneSplice(out);
  assert.equal(effect.text, " ");
  assert.equal(effect.yank, null);
  assert.equal(run("on‸e\n\ntwo\n", ["g", "J"]).show, "one‸two\n");
});

test("VJ.4: gJ joins without a space", () => {
  const out = run("al‸pha\nbeta\n", ["g", "J"], { raw: true });
  assert.equal(out.steps[0].match, "partial");
  assert.equal(out.show, "alpha‸beta\n");
  assert.equal(out.doc, "alphabeta\n");
  assert.equal(out.vim.mode, "normal");
  const effect = oneSplice(out);
  assert.equal(effect.text, "");
  assert.equal(effect.caret, 5);
  assert.equal(effect.yank, null);
});

test("VJ.5: a count before J joins that many vim lines with a space between each, source lines in the raw view and paragraphs in the formatted view", () => {
  const raw = run("‸a\nb\nc\nd\n", ["3", "J"], { raw: true });
  assert.equal(raw.show, "a b‸ c\nd\n");
  assert.equal(raw.doc, "a b c\nd\n");
  assert.equal(raw.vim.mode, "normal");
  const rawEffect = oneSplice(raw);
  assert.equal(rawEffect.text, " b ");
  assert.equal(rawEffect.caret, 3);
  assert.equal(rawEffect.yank, null);
  const rendered = run("‸a\n\nb\n\nc\n\nd\n", ["3", "J"]);
  assert.equal(rendered.show, "a b‸ c\n\nd\n");
  assert.equal(rendered.doc, "a b c\n\nd\n");
  assert.equal(rendered.vim.mode, "normal");
  const renderedEffect = oneSplice(rendered);
  assert.equal(renderedEffect.text, " b ");
  assert.equal(renderedEffect.caret, 3);
  assert.equal(renderedEffect.yank, null);
});

test("VR.1: r replaces the counted characters, and Escape or an arrow cancels it", () => {
  const one = run("al‸pha\n", ["r", "x"]);
  assert.equal(one.steps[0].match, "partial");
  assert.equal(one.steps[0].vim.input.keyBuffer, "r");
  assert.equal(one.show, "al‸xha\n");
  assert.equal(one.doc, "alxha\n");
  assert.equal(one.vim.mode, "normal");
  assert.equal(one.vim.input.keyBuffer, "");
  const oneEffect = oneSplice(one);
  assert.equal(oneEffect.from, 2);
  assert.equal(oneEffect.to, 3);
  assert.equal(oneEffect.text, "x");
  assert.equal(oneEffect.caret, 2);
  assert.equal(oneEffect.yank, null);

  const three = run("al‸pha\n", ["3", "r", "x"]);
  assert.equal(three.steps[1].match, "partial");
  assert.equal(three.steps[1].vim.input.prefixRepeat, "3");
  assert.equal(three.steps[1].vim.input.keyBuffer, "r");
  assert.equal(three.show, "alxx‸x\n");
  assert.equal(three.doc, "alxxx\n");
  const threeEffect = oneSplice(three);
  assert.equal(threeEffect.from, 2);
  assert.equal(threeEffect.to, 5);
  assert.equal(threeEffect.text, "xxx");
  assert.equal(threeEffect.caret, 4);
  assert.equal(threeEffect.yank, null);

  const cancel = run("al‸pha\n", ["r", "Escape", "x"]);
  assert.equal(cancel.show, "al‸ha\n");
  const arrow = run("al‸pha\n", ["r", "ArrowLeft"]);
  assert.equal(arrow.show, "al‸pha\n");
  assert.equal(arrow.steps[1].match, "none");
  assert.equal(arrow.steps[1].consumed, true);
  assert.equal(arrow.steps[1].effect, null);
  assert.equal(arrow.vim.input.keyBuffer, "");
});

test("VR.2: r on the line break, or with a count past the line end or onto a comment marker, changes nothing", () => {
  const end = run("alpha‸\nbeta\n", ["r", "x"]);
  assert.equal(end.show, "alpha‸\nbeta\n");
  assert.equal(end.doc, "alpha\nbeta\n");
  assert.equal(end.steps[1].match, "full");
  assert.equal(end.steps[1].effect, null);
  assert.equal(end.steps.some((step) => step.effect && step.effect.type === "forward-delete"), false);

  const over = run("al‸pha\n", ["5", "r", "x"]);
  assert.equal(over.show, "al‸pha\n");
  assert.equal(over.doc, "alpha\n");
  assert.equal(over.steps.at(-1).effect, null);
  assert.equal(over.vim.input.keyBuffer, "");

  const joined = run("alp‸ha\nbeta\n", ["3", "r", "x"]);
  assert.equal(joined.show, "alp‸ha\nbeta\n");
  assert.equal(joined.doc, "alpha\nbeta\n");
  const inside = run("alp‸ha\nbeta\n", ["2", "r", "x"]);
  assert.equal(inside.show, "alpx‸x\nbeta\n");
  assert.equal(oneSplice(inside).text, "xx");

  const marker = run("a‸{c1}bc\n", ["r", "x"]);
  assert.equal(marker.show, "a‸{c1}bc\n");
  assert.equal(marker.doc, "a{c1}bc\n");
  const insideMarker = run("ab{‸c1}x\n", ["r", "x"]);
  assert.equal(insideMarker.show, "ab{‸c1}x\n");
  const closer = run("ab‸{/c1}c\n", ["r", "x"]);
  assert.equal(closer.show, "ab‸{/c1}c\n");
  const reach = run("ab‸c{c1}de\n", ["3", "r", "x"]);
  assert.equal(reach.show, "ab‸c{c1}de\n");
  assert.equal(reach.doc, "abc{c1}de\n");
  const before = run("ab‸c{c1}de\n", ["r", "x"]);
  assert.equal(before.show, "ab‸x{c1}de\n");
  assert.equal(oneSplice(before).text, "x");

  const pending = run("al‸pha\n", ["d", "r", "x"]);
  assert.equal(pending.steps[1].match, "none");
  assert.equal(pending.vim.input.operator, null);
  assert.equal(pending.show, "al‸ha\n");
});

test("VR.3: r Enter writes one line break for the whole count", () => {
  const out = run("al‸pha\n", ["r", "Enter"]);
  assert.equal(out.show, "al\n‸ha\n");
  assert.equal(out.doc, "al\nha\n");
  assert.equal(out.vim.mode, "normal");
  const effect = oneSplice(out);
  assert.equal(effect.from, 2);
  assert.equal(effect.to, 3);
  assert.equal(effect.text, "\n");
  assert.equal(effect.caret, 3);
  assert.equal(effect.yank, null);

  const counted = run("al‸pha\n", ["3", "r", "Enter"]);
  assert.equal(counted.show, "al\n‸\n");
  assert.equal(counted.doc, "al\n\n");
  const countedEffect = oneSplice(counted);
  assert.equal(countedEffect.text, "\n");
  assert.equal(countedEffect.from, 2);
  assert.equal(countedEffect.to, 5);
  assert.equal(countedEffect.caret, 3);

  const crlf = run("al‸pha\r\n", ["r", "Enter"]);
  assert.equal(crlf.show, "al\r\n‸ha\r\n");
  assert.equal(crlf.doc, "al\r\nha\r\n");
  assert.equal(oneSplice(crlf).text, "\r\n");
  assert.equal(oneSplice(crlf).caret, 4);
});

test("VR.4: ~ toggles case and steps right, and stops before a comment marker", () => {
  const once = run("‸alPha\n", ["~"]);
  assert.equal(once.show, "A‸lPha\n");
  assert.equal(once.doc, "AlPha\n");
  assert.equal(once.vim.mode, "normal");
  const onceEffect = oneSplice(once);
  assert.equal(onceEffect.text, "A");
  assert.equal(onceEffect.caret, 1);
  assert.equal(onceEffect.yank, null);

  const four = run("‸alPha\n", ["~", "~", "~", "~"]);
  assert.equal(four.show, "ALpH‸a\n");
  assert.equal(four.doc, "ALpHa\n");
  const counted = run("‸alPha\n", ["4", "~"]);
  assert.equal(counted.show, "ALpH‸a\n");
  const countedEffect = oneSplice(counted);
  assert.equal(countedEffect.text, "ALpH");
  assert.equal(countedEffect.from, 0);
  assert.equal(countedEffect.to, 4);
  assert.equal(countedEffect.caret, 4);

  const end = run("alpha‸\nbeta\n", ["~"]);
  assert.equal(end.show, "alpha‸\nbeta\n");
  assert.equal(end.steps[0].match, "full");
  assert.equal(end.steps[0].effect, null);
  const over = run("alP‸ha\n", ["3", "~"]);
  assert.equal(over.show, "alP‸ha\n");
  assert.equal(over.steps.at(-1).effect, null);
  const fit = run("alP‸ha\n", ["2", "~"]);
  assert.equal(fit.show, "alPHA‸\n");
  assert.equal(oneSplice(fit).text, "HA");

  const marker = run("a‸{c1}bc\n", ["~"]);
  assert.equal(marker.show, "a‸{c1}bc\n");
  assert.equal(marker.steps[0].effect, null);
  const reach = run("ab‸c{c1}d\n", ["2", "~"]);
  assert.equal(reach.show, "ab‸c{c1}d\n");
  const before = run("ab‸c{c1}d\n", ["~"]);
  assert.equal(before.show, "abC‸{c1}d\n");

  const pending = run("‸alPha\n", ["d", "~"]);
  assert.equal(pending.show, "‸alPha\n");
  assert.equal(pending.steps[1].effect, null);
  assert.equal(pending.vim.input.operator, null);
});

test("VR.5: gU, gu, and g~ change case over a motion and leave the register", () => {
  const word = run("al‸pha beta\n", ["g", "U", "w"]);
  assert.equal(word.show, "al‸PHA beta\n");
  assert.equal(word.doc, "alPHA beta\n");
  assert.equal(word.vim.mode, "normal");
  assert.equal(word.vim.input.operator, null);
  const wordEffect = oneSplice(word);
  assert.equal(wordEffect.from, 2);
  assert.equal(wordEffect.to, 6);
  assert.equal(wordEffect.text, "PHA ");
  assert.equal(wordEffect.caret, 2);
  assert.equal(wordEffect.yank, null);
  assert.equal(word.vim.register.text, "");

  const back = run("alpha be‸ta\n", ["g", "U", "b"]);
  assert.equal(back.show, "alpha ‸BEta\n");
  assert.equal(back.doc, "alpha BEta\n");
  const backEffect = oneSplice(back);
  assert.equal(backEffect.text, "BE");
  assert.equal(backEffect.from, 6);
  assert.equal(backEffect.to, 8);
  assert.equal(backEffect.caret, 6);

  const lower = run("AL‸PHA beta\n", ["g", "u", "w"]);
  assert.equal(lower.show, "AL‸pha beta\n");
  assert.equal(oneSplice(lower).text, "pha ");
  assert.equal(oneSplice(lower).caret, 2);
  const toggle = run("al‸PHa beta\n", ["g", "~", "w"]);
  assert.equal(toggle.show, "al‸phA beta\n");
  assert.equal(oneSplice(toggle).text, "phA ");
  assert.equal(oneSplice(toggle).caret, 2);
});

test("VR.6: gUU, guu, g~~, and their doubled g forms change the whole line", () => {
  const upper = run("al‸pha\n", ["g", "U", "U"]);
  assert.equal(upper.show, "‸ALPHA\n");
  assert.equal(upper.doc, "ALPHA\n");
  assert.equal(upper.vim.mode, "normal");
  assert.equal(upper.vim.input.operator, null);
  const upperEffect = oneSplice(upper);
  assert.equal(upperEffect.text, "ALPHA\n");
  assert.equal(upperEffect.from, 0);
  assert.equal(upperEffect.to, 6);
  assert.equal(upperEffect.caret, 0);
  assert.equal(upperEffect.yank, null);

  const lower = run("AL‸PHA\n", ["g", "u", "u"]);
  assert.equal(lower.show, "‸alpha\n");
  assert.equal(lower.doc, "alpha\n");
  const lowerEffect = oneSplice(lower);
  assert.equal(lowerEffect.text, "alpha\n");
  assert.equal(lowerEffect.caret, 0);

  const toggle = run("al‸PHA\n", ["g", "~", "~"]);
  assert.equal(toggle.show, "‸ALpha\n");
  assert.equal(toggle.doc, "ALpha\n");
  const toggleEffect = oneSplice(toggle);
  assert.equal(toggleEffect.text, "ALpha\n");
  assert.equal(toggleEffect.caret, 0);

  assert.equal(run("al‸pha\n", ["g", "U", "g", "U"]).show, "‸ALPHA\n");
  assert.equal(run("AL‸PHA\n", ["g", "u", "g", "u"]).show, "‸alpha\n");
  assert.equal(run("al‸PHA\n", ["g", "~", "g", "~"]).show, "‸ALpha\n");
});

test("VR.7: gUU keeps a sharp s, whose upper case is two letters", () => {
  const out = run("‸straße\n", ["g", "U", "U"]);
  assert.equal(out.show, "‸STRAßE\n");
  assert.equal(out.doc, "STRAßE\n");
  const effect = oneSplice(out);
  assert.equal(effect.text, "STRAßE\n");
  assert.equal(effect.from, 0);
  assert.equal(effect.to, "straße\n".length);
  assert.equal(effect.caret, 0);
  assert.equal(effect.yank, null);
});

function taken(state, result) {
  let doc = state.doc;
  let cursor = state.cursor;
  let anchor = state.anchor;
  const effect = result.effect;
  if (effect && effect.type === "caret") {
    anchor = effect.anchor;
    cursor = effect.cursor;
  } else if (effect && effect.type === "splice") {
    doc = doc.slice(0, effect.from) + effect.text + doc.slice(effect.to);
    cursor = effect.caret;
    anchor = cursor;
  }
  return { doc, cursor, anchor, vim: result.vim, effect, result, show: show(doc, cursor, anchor) };
}

function submit(start, fields, opts = {}) {
  const base = opts.from || run(start, opts.keys || [], opts);
  const vim = base.vim;
  const snapshot = structuredClone(vim);
  const result = vimSubmit({
    line: fields.line,
    kind: fields.kind,
    forward: fields.forward,
    vim,
    doc: base.doc,
    cursor: base.cursor,
    anchor: base.anchor,
    raw: opts.raw === true,
    flag: fields.flag,
  });
  assert.deepEqual(vim, snapshot);
  return taken(base, result);
}

test("VS.1: / and ? search literally and wrap once, and n and N repeat", () => {
  const slash = run("‸alpha beta\n", ["/"]);
  assert.equal(slash.steps[0].match, "full");
  assert.equal(slash.steps[0].consumed, true);
  assert.equal(slash.steps[0].effect.type, "prompt");
  assert.equal(slash.steps[0].effect.kind, "search");
  assert.equal(slash.steps[0].effect.forward, true);
  assert.equal(slash.show, "‸alpha beta\n");
  assert.equal(slash.doc, "alpha beta\n");
  assert.equal(slash.vim.mode, "normal");
  assert.equal(slash.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);

  const asked = run("alpha beta gam‸ma\n", ["?"]);
  assert.equal(asked.steps[0].effect.type, "prompt");
  assert.equal(asked.steps[0].effect.kind, "search");
  assert.equal(asked.steps[0].effect.forward, false);
  assert.equal(asked.show, "alpha beta gam‸ma\n");
  assert.equal(asked.doc, "alpha beta gamma\n");

  const beta = submit("‸alpha beta\n", { line: "beta", kind: "search", forward: true }, { from: slash });
  assert.equal(beta.result.match, "full");
  assert.equal(beta.result.consumed, true);
  assert.equal(beta.effect.type, "caret");
  assert.equal(beta.effect.anchor, beta.effect.cursor);
  assert.equal(beta.show, "alpha ‸beta\n");
  assert.equal(beta.doc, "alpha beta\n");
  assert.equal(beta.vim.mode, "normal");
  assert.equal(beta.vim.search.pattern, "beta");
  assert.equal(beta.vim.search.forward, true);
  assert.equal(beta.vim.search.whole, false);

  const wrapped = submit("alpha be‸ta\n", { line: "alpha", kind: "search", forward: true });
  assert.equal(wrapped.show, "‸alpha beta\n");
  assert.equal(wrapped.doc, "alpha beta\n");

  const backward = submit("alpha beta gam‸ma\n", { line: "alpha", kind: "search", forward: false }, { from: asked });
  assert.equal(backward.show, "‸alpha beta gamma\n");
  assert.equal(backward.vim.search.forward, false);

  const miss = submit("‸alpha\n", { line: "zeta", kind: "search", forward: true });
  assert.equal(miss.show, "‸alpha\n");
  assert.equal(miss.effect, null);
  assert.equal(miss.vim.mode, "normal");
  assert.equal(miss.vim.search.pattern, "zeta");
  assert.equal(run(miss.show, ["n"], { vim: miss.vim }).show, "‸alpha\n");

  const empty = submit("‸alpha beta\n", { line: "", kind: "search", forward: true }, { from: slash });
  assert.equal(empty.show, "‸alpha beta\n");
  assert.equal(empty.vim.search, null);

  const kept = submit("‸alpha\n", { line: "z".repeat(1001), kind: "search", forward: true }, { from: miss });
  assert.equal(kept.show, "‸alpha\n");
  assert.equal(kept.effect, null);
  assert.equal(kept.vim.search.pattern, "zeta");

  const pattern = "x".repeat(1000);
  const body = `y${pattern}\n`;
  const accepted = submit(`‸${body}`, { line: pattern, kind: "search", forward: true });
  assert.equal(accepted.cursor, 1);
  assert.equal(accepted.doc, body);
  assert.equal(accepted.vim.search.pattern.length, 1000);
  const refused = submit(`‸${"x".repeat(1001)}`, { line: "x".repeat(1001), kind: "search", forward: true });
  assert.equal(refused.cursor, 0);
  assert.equal(refused.effect, null);
  assert.equal(refused.vim.search, null);

  let state = submit("‸a x b x c x\n", { line: "x", kind: "search", forward: true });
  assert.equal(state.show, "a ‸x b x c x\n");
  state = run(state.show, ["n"], { vim: state.vim });
  assert.equal(state.steps[0].effect.type, "caret");
  assert.equal(state.show, "a x b ‸x c x\n");
  state = run(state.show, ["N"], { vim: state.vim });
  assert.equal(state.show, "a ‸x b x c x\n");
  assert.equal(state.vim.search.forward, true);
  state = run(state.show, ["n", "n", "n"], { vim: state.vim });
  assert.equal(state.show, "a ‸x b x c x\n");
  assert.equal(state.doc, "a x b x c x\n");
  assert.equal(state.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);

  let back = submit("x a x a ‸z\n", { line: "a", kind: "search", forward: false });
  assert.equal(back.show, "x a x ‸a z\n");
  back = run(back.show, ["n"], { vim: back.vim });
  assert.equal(back.show, "x ‸a x a z\n");
  back = run(back.show, ["n"], { vim: back.vim });
  assert.equal(back.show, "x a x ‸a z\n");
  assert.equal(back.vim.search.forward, false);
  back = run(back.show, ["N"], { vim: back.vim });
  assert.equal(back.show, "x ‸a x a z\n");

  const off = vimSubmit({
    flag: false,
    kind: "search",
    line: "beta",
    forward: true,
    vim: slash.vim,
    doc: slash.doc,
    cursor: 0,
    anchor: 0,
  });
  assert.equal(off.match, "none");
  assert.equal(off.consumed, false);
  assert.equal(off.effect, null);
});

// R116: * and # search the word under the caret as a whole word. R117: a word
// is a run of letters, digits, and underscores, or a run of other characters
// that are not spaces.
test("VS.5: search is literal and case-sensitive, and * and # find the word under the caret as a whole word", () => {
  const dot = submit("‸abc a.c\n", { line: "a.c", kind: "search", forward: true });
  assert.equal(dot.show, "abc ‸a.c\n");
  assert.equal(dot.doc, "abc a.c\n");
  const upper = submit("‸alpha Alpha\n", { line: "Alpha", kind: "search", forward: true });
  assert.equal(upper.show, "alpha ‸Alpha\n");
  const lower = submit("‸alpha Alpha\n", { line: "alpha", kind: "search", forward: true });
  assert.equal(lower.show, "‸alpha Alpha\n");

  const star = run("‸alpha alphabet alpha\n", ["*"]);
  assert.equal(star.steps[0].effect.type, "caret");
  assert.equal(star.show, "alpha alphabet ‸alpha\n");
  assert.equal(star.doc, "alpha alphabet alpha\n");
  assert.equal(star.vim.search.whole, true);
  assert.equal(star.vim.search.forward, true);
  const hash = run(star.show, ["#"], { vim: star.vim });
  assert.equal(hash.show, "‸alpha alphabet alpha\n");
  assert.equal(hash.doc, "alpha alphabet alpha\n");
  assert.equal(hash.vim.search.forward, false);
  const gsub = run("‸alpha alphabet alpha\n", ["g", "*"]);
  assert.equal(gsub.show, "alpha ‸alphabet alpha\n");
  assert.equal(gsub.vim.search.whole, false);
  const ghash = run("alpha alphabet ‸alpha\n", ["g", "#"]);
  assert.equal(ghash.show, "alpha ‸alphabet alpha\n");
  const comma = run("‸alpha, alpha alpha,\n", ["*"]);
  assert.equal(comma.show, "alpha, ‸alpha alpha,\n");
  assert.equal(comma.doc, "alpha, alpha alpha,\n");
  const punctuation = run("a ‸,, b ,, c\n", ["*"]);
  assert.equal(punctuation.show, "a ,, b ‸,, c\n");

  const only = run("‸alpha alphabet\n", ["*"]);
  assert.equal(only.show, "‸alpha alphabet\n");
  const repeated = run(only.show, ["n"], { vim: only.vim });
  assert.equal(repeated.show, "‸alpha alphabet\n");
  assert.equal(repeated.doc, "alpha alphabet\n");

  for (const keys of [["n"], ["N"], ["*"], ["#"], ["d", "*"], ["d", "n"]]) {
    const out = run("‸alpha alphabet alpha\n", keys);
    assert.equal(out.doc, "alpha alphabet alpha\n", keys.join(""));
    assert.equal(out.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0, keys.join(""));
  }
  const operator = run("‸alpha alphabet alpha\n", ["d", "*"]);
  assert.equal(operator.steps[1].match, "none");
  assert.equal(operator.vim.input.operator, null);
});

test("VS.11: gn and gN select the next or previous hit, and an operator before them acts on that hit", () => {
  const searched = submit("‸one two one\n", { line: "two", kind: "search", forward: true });
  assert.equal(searched.show, "one ‸two one\n");
  const zeroed = run(searched.show, ["0"], { vim: searched.vim });
  assert.equal(zeroed.show, "‸one two one\n");
  const gn = run(zeroed.show, ["g", "n"], { vim: zeroed.vim });
  assert.equal(gn.show, "one «two‸ one\n");
  assert.equal(gn.vim.mode, "visual");
  assert.equal(gn.doc, "one two one\n");
  assert.equal(gn.anchor, 4);
  assert.equal(gn.cursor, 7);
  assert.equal(gn.steps.filter((step) => step.effect && step.effect.type === "splice").length, 0);

  // Stock vim: an operator before gn acts on the hit gn would select, and with no hit writes nothing.
  const dgn = run(zeroed.show, ["d", "g", "n"], { vim: zeroed.vim });
  assert.equal(dgn.show, "one ‸ one\n");
  assert.equal(dgn.vim.mode, "normal");
  assert.equal(dgn.vim.input.operator, null);
  assert.deepEqual(dgn.vim.register, { text: "two", linewise: false });
  assert.equal(dgn.steps.filter((step) => step.effect && step.effect.type === "splice").length, 1);
  const cgn = run(zeroed.show, ["c", "g", "n"], { vim: zeroed.vim });
  assert.equal(cgn.show, "one ‸ one\n");
  assert.equal(cgn.vim.mode, "insert");
  const ygn = run(zeroed.show, ["y", "g", "n"], { vim: zeroed.vim });
  assert.equal(ygn.show, "one ‸two one\n");
  assert.deepEqual(ygn.vim.register, { text: "two", linewise: false });
  const dgnMissed = run("‸one two one\n", ["d", "g", "n"], { vim: { ...zeroed.vim, search: { pattern: "zeta", forward: true, whole: false } } });
  assert.equal(dgnMissed.show, "‸one two one\n");
  assert.equal(dgnMissed.vim.input.operator, null);

  const missed = submit("‸one two one\n", { line: "zeta", kind: "search", forward: true });
  const stay = run(missed.show, ["g", "n"], { vim: missed.vim });
  assert.equal(stay.show, "‸one two one\n");
  assert.equal(stay.vim.mode, "normal");
  assert.equal(stay.doc, "one two one\n");

  const visual = run("«one two‸ one\n", ["g", "n"], { mode: "visual" });
  assert.equal(visual.vim.mode, "visual");
  assert.equal(visual.show, "«one two‸ one\n");
  assert.equal(visual.doc, "one two one\n");

  const end = run(searched.show, ["$"], { vim: searched.vim });
  assert.equal(end.show, "one two on‸e\n");
  const backward = run(end.show, ["g", "N"], { vim: end.vim });
  assert.equal(backward.show, "one ‸two« one\n");
  assert.equal(backward.vim.mode, "visual");
  assert.equal(backward.cursor, 4);
  assert.equal(backward.anchor, 7);
  assert.equal(backward.doc, "one two one\n");
});

function ex(start, line, opts = {}) {
  const base = run(start, [":"], opts);
  assert.equal(base.steps[0].effect.type, "prompt");
  assert.equal(base.steps[0].effect.kind, "ex");
  assert.equal(base.show, start);
  return submit(start, { line, kind: "ex" }, { from: base, raw: opts.raw === true });
}

// R121: without %, delete, yank, and substitute use the source line, and join
// joins the way J does.
test("VE.1: :s, :d, :j, :y, :u, and :red act on the source line or the file, and other commands change nothing", () => {
  const once = ex("‸banana\nalpha\n", "s/a/o/");
  assert.equal(once.doc, "bonana\nalpha\n");
  assert.equal(once.vim.mode, "normal");
  assert.equal(once.effect.type, "splice");
  assert.equal(once.effect.yank, null);
  assert.equal(Object.hasOwn(once.effect, "group"), false);
  assert.equal(ex("‸banana\nalpha\n", "s/a/o/g").doc, "bonono\nalpha\n");
  assert.equal(ex("‸banana\nalpha\n", "%s/a/o/g").doc, "bonono\nolpho\n");
  assert.equal(ex("‸banana\nalpha\n", "%s/a/o/").doc, "bonana\nalpha\n");
  assert.equal(ex("‸banana\nalpha\n", "su/a/o/").doc, "bonana\nalpha\n");
  assert.equal(ex("‸banana\nalpha\n", "substitute/a/o/").doc, "bonana\nalpha\n");

  assert.equal(ex("‸a/xb\n", "s/\\/x/y/").doc, "ayb\n");
  assert.equal(ex("‸a\\%b\n", "s/\\%/y/").doc, "ayb\n");
  assert.equal(ex("‸ab\n", "s/a/$1&\\1/").doc, "$1&\\1b\n");

  for (const line of [
    "s/a/b/\\%", "s/a/b", "s//b/", "2,3s/a/b/", ".,$s/a/b/",
    "set", "sort", "start", "w", "q", "q!", "wq", "e",
    "g/a/d", "v/a/d", "norm x", "noh", "map", "reg", "delm a", "!ls", "re",
  ]) {
    const out = ex("‸banana\nalpha\n", line);
    assert.equal(out.doc, "banana\nalpha\n", line);
    assert.equal(out.vim.mode, "normal", line);
    if (line === "noh") {
      assert.equal(out.effect && out.effect.type, "nohlsearch", line);
      continue;
    }
    assert.equal(out.effect, null, line);
  }

  const found = submit("‸alpha beta\n", { line: "beta", kind: "search", forward: true });
  for (const name of ["noh", "nohl", "nohls", "nohlsearch"]) {
    const cleared = submit(found.show, { line: name, kind: "ex" }, { from: found });
    assert.equal(cleared.effect && cleared.effect.type, "nohlsearch", name);
    assert.equal(cleared.doc, found.doc, name);
    assert.equal(cleared.show, found.show, name);
    assert.equal(cleared.vim.search.pattern, "beta", name);
    assert.equal(cleared.vim.mode, "normal", name);
  }
  assert.equal(ex("‸alpha\n", "no").effect, null);
  assert.equal(ex("‸alpha\n", "nohlsearch x").effect, null);
  assert.equal(ex("‸alpha\n", "%noh").effect, null);
  assert.equal(VIM_SEARCH_LIMIT, 1000);
  assert.deepEqual(vimMatchStarts("alpha beta\n", "beta", false), [6]);
  assert.deepEqual(vimMatchStarts("alpha beta\n", "a", false), [0, 4, 9]);
  assert.deepEqual(vimMatchStarts("alpha beta\n", "a.c", false), []);
  assert.deepEqual(vimMatchStarts("a.c\n", "a.c", false), [0]);
  assert.deepEqual(vimMatchStarts("alpha\n", "", false), []);
  assert.deepEqual(vimMatchStarts("alpha\n", "a".repeat(1001), false), []);
  assert.deepEqual(vimMatchStarts("alpha alphabet alpha\n", "alpha", true), [0, 15]);

  const rendered = ex("alpha\nbe‸ta\ngamma\n", "d");
  assert.equal(rendered.show, "alpha\n‸gamma\n");
  assert.equal(rendered.vim.register.text, "beta\n");
  assert.equal(rendered.vim.register.linewise, true);
  const raw = ex("alpha\nbe‸ta\ngamma\n", "d", { raw: true });
  assert.equal(raw.show, "alpha\n‸gamma\n");
  const renderedYank = ex("alpha\nbe‸ta\ngamma\n", "y");
  assert.equal(renderedYank.doc, "alpha\nbeta\ngamma\n");
  assert.equal(renderedYank.vim.register.text, "beta\n");
  const emptied = ex("alpha\nbe‸ta\ngamma\n", "%d");
  assert.equal(emptied.doc, "");
  assert.equal(emptied.show, "‸");
  assert.equal(emptied.effect.type, "splice");
  assert.equal(emptied.effect.from, 0);
  assert.equal(emptied.effect.to, "alpha\nbeta\ngamma\n".length);

  const joined = ex("al‸pha\nbeta\n", "j");
  assert.equal(joined.show, "alpha‸ beta\n");

  const yanked = ex("‸alpha\n", "y");
  assert.equal(yanked.doc, "alpha\n");
  assert.equal(yanked.vim.register.text, "alpha\n");
  assert.equal(yanked.vim.register.linewise, true);
  assert.equal(run(yanked.show, ["p"], { vim: yanked.vim }).show, "alpha\n\n‸alpha\n");

  assert.equal(ex("‸alpha\n", "u").effect.direction, "undo");
  assert.equal(ex("‸alpha\n", "undo").effect.direction, "undo");
  assert.equal(ex("‸alpha\n", "red").effect.direction, "redo");
  assert.equal(ex("‸alpha\n", "redo").effect.direction, "redo");
  assert.equal(ex("‸alpha\n", "u").effect.type, "history");
  assert.equal(ex("‸alpha\n", "re").effect, null);

  const visual = run("«alpha‸ beta\n", [":"], { mode: "visual" });
  assert.equal(visual.steps[0].effect.type, "caret");
  assert.equal(visual.vim.mode, "normal");
  assert.equal(visual.doc, "alpha beta\n");
  assert.equal(visual.show, "alpha‸ beta\n");
});

test("an ex name works as any prefix at least as long as its short form", () => {
  const line = "alpha\nbe‸ta\ngamma\n";
  const brief = ex(line, "d");
  assert.equal(brief.show, "alpha\n‸gamma\n");
  assert.equal(brief.vim.register.text, "beta\n");
  for (const name of ["delete", "del", "de"]) {
    const full = ex(line, name);
    assert.equal(full.doc, brief.doc, name);
    assert.equal(full.show, brief.show, name);
    assert.equal(full.vim.register.text, brief.vim.register.text, name);
    assert.equal(full.vim.register.linewise, brief.vim.register.linewise, name);
  }
  for (const name of ["%delete", "%del", "%d"]) {
    const emptied = ex(line, name);
    assert.equal(emptied.doc, "", name);
    assert.equal(emptied.show, "‸", name);
    assert.equal(emptied.effect.type, "splice", name);
    assert.equal(emptied.effect.text, "", name);
    assert.equal(emptied.effect.from, 0, name);
    assert.equal(emptied.effect.to, "alpha\nbeta\ngamma\n".length, name);
  }
  const bare = ex("alpha\nbe‸ta", "%delete");
  assert.equal(bare.doc, "");
  assert.equal(bare.effect.text, "");
  assert.equal(bare.effect.from, 0);
  assert.equal(bare.effect.to, "alpha\nbeta".length);
  assert.equal(bare.effect.yank.text, "alpha\nbeta\n");
  assert.equal(bare.vim.register.text, "alpha\nbeta\n");
  assert.equal(ex("al‸pha\nbeta\n", "join").show, "alpha‸ beta\n");
  const yanked = ex("‸alpha\n", "yank");
  assert.equal(yanked.doc, "alpha\n");
  assert.equal(yanked.vim.register.text, "alpha\n");
  assert.equal(yanked.vim.register.linewise, true);
  const undone = ex("‸alpha\n", "un");
  assert.equal(undone.effect.type, "history");
  assert.equal(undone.effect.direction, "undo");
  assert.equal(undone.doc, "alpha\n");
  assert.equal(ex("‸alpha\n", "re").effect, null);
  assert.equal(ex("‸alpha\n", "re").doc, "alpha\n");
  assert.equal(ex(line, "delete x").effect, null);
  assert.equal(ex(line, "delete x").doc, "alpha\nbeta\ngamma\n");
  assert.equal(ex("al‸pha\nbeta\n", "%join").effect, null);
  assert.equal(ex("‸alpha\n", "%yank").effect, null);
  assert.equal(ex(line, ".,$delete").effect, null);
  for (const name of ["re", "set", "sort", "start"]) {
    const idle = ex("‸banana\nalpha\n", name);
    assert.equal(idle.effect, null, name);
    assert.equal(idle.doc, "banana\nalpha\n", name);
  }
});

test("VE.10: :s leaves the caret on the first non-blank of the changed line", () => {
  const indent = ex("  ‸banana\n", "s/a/o/");
  assert.equal(indent.doc, "  bonana\n");
  assert.equal(indent.show, "  ‸bonana\n");
  assert.equal(indent.cursor, 2);
  assert.equal(indent.vim.mode, "normal");
  assert.equal(indent.vim.column, null);

  const every = ex("  ‸banana\n", "s/a/o/g");
  assert.equal(every.show, "  ‸bonono\n");
  assert.equal(every.doc, "  bonono\n");

  const second = ex("banana\n  ‸alpha\n", "s/a/o/");
  assert.equal(second.doc, "banana\n  olpha\n");
  assert.equal(second.show, "banana\n  ‸olpha\n");

  const last = ex("  banana\n  ‸alpha\n", "%s/a/o/g");
  assert.equal(last.doc, "  bonono\n  olpho\n");
  assert.equal(last.show, "  bonono\n  ‸olpho\n");

  const only = ex("  ‸banana\nalpha\n", "%s/b/c/");
  assert.equal(only.doc, "  canana\nalpha\n");
  assert.equal(only.show, "  ‸canana\nalpha\n");

  const none = ex("  ‸banana\n", "s/z/o/");
  assert.equal(none.show, "  ‸banana\n");
  assert.equal(none.effect, null);
  assert.equal(none.doc, "  banana\n");
});

test("VV.1: v selects the glyph under the caret, and v d deletes it", () => {
  const selected = run("al‸pha\n", ["v"]);
  assert.equal(selected.show, "al«p‸ha\n");
  assert.equal(selected.vim.mode, "visual");
  assert.equal(selected.doc, "alpha\n");
  assert.equal(selected.steps[0].effect.type, "caret");
  const cut = run("al‸pha\n", ["v", "d"]);
  assert.equal(cut.show, "al‸ha\n");
  assert.equal(cut.doc, "alha\n");
  assert.equal(cut.vim.mode, "normal");
  assert.equal(cut.vim.input.operator, null);
  assert.equal(oneSplice(cut).text, "");
  assert.equal(oneSplice(cut).yank.text, "p");
  const end = run("alpha‸\n", ["v"]);
  assert.equal(end.show, "alpha‸\n");
  assert.equal(end.anchor, end.cursor);
  assert.equal(end.vim.mode, "visual");
  assert.equal(end.doc, "alpha\n");
  const bare = run("alpha‸", ["v"]);
  assert.equal(bare.show, "alpha‸");
  assert.equal(bare.anchor, bare.cursor);
  assert.equal(bare.vim.mode, "visual");
  const empty = run("‸", ["v"]);
  assert.equal(empty.show, "‸");
  assert.equal(empty.anchor, empty.cursor);
  assert.equal(empty.vim.mode, "visual");
});

test("VV.2: a motion in visual moves the caret end and keeps the anchor", () => {
  const word = "‸alpha beta gamma\n";
  const end = run(word, ["v", "e"]);
  assert.equal(end.show, "«alpha‸ beta gamma\n");
  assert.equal(end.vim.mode, "visual");
  assert.equal(end.steps[1].effect.type, "caret");
  assert.equal(end.steps[1].effect.anchor, 0);
  assert.equal(end.steps[1].effect.cursor, 5);
  const next = run(word, ["v", "w"]);
  assert.equal(next.show, "«alpha b‸eta gamma\n");
  assert.equal(next.vim.mode, "visual");
  assert.equal(next.steps[1].effect.cursor, 7);
  const dollar = run(word, ["v", "$"]);
  assert.equal(dollar.show, "«alpha beta gamma‸\n");
  assert.equal(dollar.vim.mode, "visual");
  assert.equal(dollar.steps[1].effect.type, "caret");
  assert.equal(run(word, ["v", "E"]).show, "«alpha‸ beta gamma\n");
  assert.equal(run(word, ["v", "W"]).show, "«alpha b‸eta gamma\n");
  const view = run("«a‸lpha\n", ["l"], { mode: "visual" });
  assertView(view, "l", 1);
  assert.equal(view.vim.mode, "visual");
  assert.equal(view.show, "«a‸lpha\n");
  const screen = run("«a‸lpha\n", ["g", "0"], { mode: "visual", layout: true });
  assertView(screen, "g0", 1);
  assert.equal(screen.vim.mode, "visual");
  const cut = run("‸alpha beta\n", ["v", "w", "d"]);
  assert.equal(cut.show, "‸eta\n");
  assert.equal(cut.doc, "eta\n");
  assert.equal(cut.vim.mode, "normal");
});

test("VV.3: d, c, s, y, U, and u act on the selection, the glyph under the block included", () => {
  const word = "‸alpha beta\n";
  const deleted = run(word, ["v", "e", "d"]);
  assert.equal(deleted.show, "‸ beta\n");
  assert.equal(deleted.doc, " beta\n");
  assert.equal(deleted.vim.mode, "normal");
  assert.equal(deleted.vim.input.operator, null);
  assert.equal(oneSplice(deleted).text, "");
  const changed = run(word, ["v", "e", "c"]);
  assert.equal(changed.show, "‸ beta\n");
  assert.equal(changed.doc, " beta\n");
  assert.equal(changed.vim.mode, "insert");
  assert.equal(changed.vim.input.operator, null);
  assert.equal(oneSplice(changed).text, "");
  const substituted = run(word, ["v", "e", "s"]);
  assert.equal(substituted.show, "‸ beta\n");
  assert.equal(substituted.doc, " beta\n");
  assert.equal(substituted.vim.mode, "insert");
  assert.equal(oneSplice(substituted).text, "");
  const yanked = run(word, ["v", "e", "y"]);
  assert.equal(yanked.show, "‸alpha beta\n");
  assert.equal(yanked.doc, "alpha beta\n");
  assert.equal(yanked.vim.mode, "normal");
  assert.equal(yanked.vim.input.operator, null);
  const yank = oneSplice(yanked);
  assert.equal(yank.text, "alpha");
  assert.equal(yank.from, 0);
  assert.equal(yank.to, 5);
  assert.equal(yank.caret, 0);
  assert.equal(yank.yank.text, "alpha");
  assert.equal(yank.yank.linewise, false);
  assert.equal(yanked.vim.register.text, "alpha");
  assert.equal(yanked.vim.register.linewise, false);
  const upper = run(word, ["v", "e", "U"]);
  assert.equal(upper.show, "‸ALPHA beta\n");
  assert.equal(upper.doc, "ALPHA beta\n");
  assert.equal(upper.vim.mode, "normal");
  assert.equal(upper.vim.input.operator, null);
  const raised = oneSplice(upper);
  assert.equal(raised.type, "splice");
  assert.equal(raised.text, "ALPHA");
  assert.notEqual(raised.type, "history");
  assert.equal(raised.yank, null);
  const lower = run("‸ALPHA beta\n", ["v", "e", "u"]);
  assert.equal(lower.show, "‸alpha beta\n");
  assert.equal(lower.doc, "alpha beta\n");
  assert.equal(lower.vim.mode, "normal");
  const dropped = oneSplice(lower);
  assert.equal(dropped.type, "splice");
  assert.equal(dropped.text, "alpha");
  assert.notEqual(dropped.type, "history");
});

test("VV.4: v and V toggle off, or switch between the two visual modes", () => {
  const collapse = run("al‸pha\n", ["v", "v"]);
  assert.equal(collapse.vim.mode, "normal");
  assert.equal(collapse.anchor, collapse.cursor);
  assert.equal(collapse.show, "al‸pha\n");
  assert.equal(collapse.doc, "alpha\n");
  const lineOff = run("al‸pha\n", ["V", "V"]);
  assert.equal(lineOff.vim.mode, "normal");
  assert.equal(lineOff.anchor, lineOff.cursor);
  assert.equal(lineOff.doc, "alpha\n");
  const toLine = run("al‸pha\n", ["v", "V"]);
  assert.equal(toLine.vim.mode, "visual-line");
  assert.notEqual(toLine.anchor, toLine.cursor);
  assert.equal(toLine.doc, "alpha\n");
  const toChar = run("al‸pha\n", ["V", "v"]);
  assert.equal(toChar.vim.mode, "visual");
  assert.equal(toChar.doc, "alpha\n");
  const selected = run("alpha\n\nbe‸ta\n\ngamma\n", ["V"]);
  assert.equal(selected.vim.mode, "visual-line");
  assert.equal(selected.show, "alpha\n\n«beta‸\n\ngamma\n");
  const raw = run("alpha\nbe‸ta\ngamma\n", ["V"], { raw: true });
  assert.equal(raw.vim.mode, "visual-line");
  assert.equal(raw.show, "alpha\n«beta‸\ngamma\n");
});

// "In visual line, R and S change the highlighted lines." Elsewhere R is not
// replace mode, and the vim keys give S no meaning in character visual.
test("VV.9: S and R change the lines in visual line and do nothing in character visual", () => {
  const word = "‸alpha beta\n";
  for (const key of ["S", "R"]) {
    const visual = run(word, ["v", "e", key]);
    assert.equal(visual.steps[2].match, "none", key);
    assert.equal(visual.steps[2].consumed, true, key);
    assert.equal(visual.steps[2].effect, null, key);
    assert.equal(visual.vim.mode, "visual", key);
    assert.equal(visual.show, "«alpha‸ beta\n", key);
    assert.equal(visual.doc, "alpha beta\n", key);
  }
  const rendered = "alpha\n\nbe‸ta\n\ngamma\n";
  const changed = run(rendered, ["V", "S"]);
  assert.equal(changed.show, "alpha\n\n‸\n\ngamma\n");
  assert.equal(changed.doc, "alpha\n\n\n\ngamma\n");
  assert.equal(changed.vim.mode, "insert");
  const splice = oneSplice(changed);
  assert.equal(splice.text, "\n");
  assert.equal(splice.caret, 7);
  const replaced = run(rendered, ["V", "R"]);
  assert.equal(replaced.show, "alpha\n\n‸\n\ngamma\n");
  assert.equal(replaced.doc, "alpha\n\n\n\ngamma\n");
  assert.equal(replaced.vim.mode, "insert");
  assert.equal(oneSplice(replaced).text, "\n");
  const raw = run("alpha\nbe‸ta\ngamma\n", ["V", "S"], { raw: true });
  assert.equal(raw.show, "alpha\n‸\ngamma\n");
  assert.equal(raw.doc, "alpha\n\ngamma\n");
  assert.equal(raw.vim.mode, "insert");
  assert.equal(oneSplice(raw).text, "\n");
  const rawR = run("alpha\nbe‸ta\ngamma\n", ["V", "R"], { raw: true });
  assert.equal(rawR.show, "alpha\n‸\ngamma\n");
  assert.equal(rawR.doc, "alpha\n\ngamma\n");
  assert.equal(rawR.vim.mode, "insert");
});

test("VV.10: visual-line d takes the blank under the block in the formatted view", () => {
  const rendered = run("alpha\n\nbe‸ta\n\ngamma\n", ["V", "d"]);
  assert.equal(rendered.show, "alpha\n\n‸gamma\n");
  assert.equal(rendered.doc, "alpha\n\ngamma\n");
  assert.equal(rendered.vim.mode, "normal");
  assert.equal(rendered.vim.input.operator, null);
  const gap = oneSplice(rendered);
  assert.equal(gap.text, "");
  assert.equal(gap.yank.text, "beta\n\n");
  assert.equal(gap.yank.linewise, true);
  const raw = run("alpha\nbe‸ta\ngamma\n", ["V", "d"], { raw: true });
  assert.equal(raw.show, "alpha\n‸gamma\n");
  assert.equal(raw.doc, "alpha\ngamma\n");
  assert.equal(raw.vim.mode, "normal");
  const line = oneSplice(raw);
  assert.equal(line.text, "");
  assert.equal(line.yank.text, "beta\n");
  assert.equal(line.yank.linewise, true);
  const alone = run("alpha\n\nbe‸ta\n\ngamma\n", ["V"]);
  assert.equal(alone.vim.mode, "visual-line");
  assert.equal(alone.show, "alpha\n\n«beta‸\n\ngamma\n");
  assert.equal(alone.doc, "alpha\n\nbeta\n\ngamma\n");
});

function noCommentAdd(out) {
  assert.equal(out.steps.some((step) => step.effect && step.effect.type === "comment-add"), false);
}

test("visual gc adds a comment", () => {
  const visual = run("«alp‸ha", ["g", "c"], { mode: "visual" });
  assert.equal(visual.doc, "alpha");
  assert.equal(visual.anchor, 0);
  assert.equal(visual.cursor, 3);
  assert.equal(visual.show, "«alp‸ha");
  assert.equal(visual.vim.mode, "visual");
  assert.equal(visual.vim.input.keyBuffer, "");
  assert.equal(visual.vim.input.operator, null);
  assert.equal(last(visual).match, "full");
  assert.equal(last(visual).consumed, true);
  assert.equal(last(visual).effect.type, "comment-add");

  const line = run("«alp‸ha", ["g", "c"], { mode: "visual-line" });
  assert.equal(line.doc, "alpha");
  assert.equal(line.anchor, 0);
  assert.equal(line.cursor, 3);
  assert.equal(line.vim.mode, "visual-line");
  assert.equal(last(line).effect.type, "comment-add");

  const normal = run("alp‸ha", ["g", "c"]);
  assert.equal(normal.doc, "alpha");
  assert.equal(normal.show, "alp‸ha");
  assert.equal(normal.vim.mode, "normal");
  noCommentAdd(normal);

  const pending = run("alp‸ha", ["d", "g", "c"]);
  assert.equal(pending.doc, "alpha");
  assert.equal(pending.show, "alp‸ha");
  noCommentAdd(pending);

  const upper = run("«alp‸ha", ["g", "C"], { mode: "visual" });
  assert.equal(upper.doc, "alpha");
  assert.equal(upper.anchor, 0);
  assert.equal(upper.cursor, 3);
  assert.equal(upper.show, "«alp‸ha");
  assert.equal(upper.vim.mode, "visual");
  noCommentAdd(upper);

  const empty = run("alp‸ha", ["g", "c"], { mode: "visual" });
  assert.equal(empty.doc, "alpha");
  assert.equal(empty.anchor, empty.cursor);
  assert.equal(empty.vim.mode, "visual");
  noCommentAdd(empty);

  const alt = run("«alp‸ha", ["g", { key: "c", alt: true }], { mode: "visual" });
  assert.equal(alt.doc, "alpha");
  assert.equal(alt.show, "«alp‸ha");
  assert.equal(alt.vim.mode, "visual");
  noCommentAdd(alt);

  const off = run("«alp‸ha", ["g", "c"], { mode: "visual", flag: false });
  assert.equal(off.doc, "alpha");
  assert.equal(off.anchor, 0);
  assert.equal(off.cursor, 3);
  noCommentAdd(off);
});

test("visual gs opens a suggestion for the highlight and keeps the mode, and gs elsewhere does nothing", () => {
  const visual = run("«alp‸ha", ["g", "s"], { mode: "visual" });
  assert.equal(visual.doc, "alpha");
  assert.equal(visual.show, "«alp‸ha");
  assert.equal(visual.vim.mode, "visual");
  assert.equal(last(visual).effect.type, "suggestion-add");

  const line = run("«alp‸ha", ["g", "s"], { mode: "visual-line" });
  assert.equal(line.vim.mode, "visual-line");
  assert.equal(last(line).effect.type, "suggestion-add");

  const normal = run("alp‸ha", ["g", "s"]);
  assert.equal(normal.show, "alp‸ha");
  assert.equal(normal.vim.mode, "normal");
  assert.equal(last(normal).effect, null);
});

function noCommentEffect(out) {
  for (const step of out.steps) {
    const type = step.effect && step.effect.type;
    assert.notEqual(type, "comment-add");
    assert.notEqual(type, "comment-current");
  }
}

function assertCommentCurrent(out, id, mode) {
  const step = last(out);
  assert.equal(step.match, "full");
  assert.equal(step.consumed, true);
  assert.deepEqual(step.effect, { type: "comment-current", id });
  assert.equal(out.vim.mode, mode);
  assert.equal(out.vim.input.keyBuffer, "");
  assert.equal(out.vim.input.operator, null);
}

test("gc on a comment makes that thread current", () => {
  const prose = "See {c1}mine{/c1} now.";
  const on = run("See {c1}m‸ine{/c1} now.", ["g", "c"]);
  assert.equal(on.doc, prose);
  assert.equal(on.show, "See {c1}m‸ine{/c1} now.");
  assertCommentCurrent(on, "c1", "normal");

  const lastChar = run("See {c1}min‸e{/c1} now.", ["g", "c"]);
  assert.equal(lastChar.doc, prose);
  assertCommentCurrent(lastChar, "c1", "normal");

  const off = run("See {c1}mine{/c1} ‸now.", ["g", "c"]);
  assert.equal(off.doc, prose);
  assert.equal(off.vim.mode, "normal");
  noCommentEffect(off);

  const opener = run("See ‸{c1}mine{/c1} now.", ["g", "c"]);
  assert.equal(opener.doc, prose);
  noCommentEffect(opener);

  const closer = run("See {c1}mine‸{/c1} now.", ["g", "c"]);
  assert.equal(closer.doc, prose);
  noCommentEffect(closer);

  const nested = "{c1}aa{c2}bb{/c2}cc{/c1}";
  const inner = run("{c1}aa{c2}b‸b{/c2}cc{/c1}", ["g", "c"]);
  assert.equal(inner.doc, nested);
  assertCommentCurrent(inner, "c2", "normal");
  const before = run("{c1}a‸a{c2}bb{/c2}cc{/c1}", ["g", "c"]);
  assertCommentCurrent(before, "c1", "normal");
  const after = run("{c1}aa{c2}bb{/c2}c‸c{/c1}", ["g", "c"]);
  assertCommentCurrent(after, "c1", "normal");

  const held = run("See {c1}«mine‸{/c1} now.", ["g", "c"], { mode: "visual" });
  assert.equal(held.doc, prose);
  assert.equal(held.show, "See {c1}«mine‸{/c1} now.");
  assertCommentCurrent(held, "c1", "visual");

  const heldLine = run("See {c1}«mine‸{/c1} now.", ["g", "c"], { mode: "visual-line" });
  assert.equal(heldLine.doc, prose);
  assertCommentCurrent(heldLine, "c1", "visual-line");

  const crossing = run("«See {c1}mi‸ne{/c1} now.", ["g", "c"], { mode: "visual" });
  assert.equal(crossing.doc, prose);
  assert.equal(crossing.vim.mode, "visual");
  assert.equal(last(crossing).effect.type, "comment-add");

  const empty = run("See {c1}m‸ine{/c1} now.", ["g", "c"], { mode: "visual" });
  assert.equal(empty.doc, prose);
  assert.equal(empty.anchor, empty.cursor);
  assertCommentCurrent(empty, "c1", "visual");

  const pending = run("See {c1}m‸ine{/c1} now.", ["d", "g", "c"]);
  assert.equal(pending.doc, prose);
  noCommentEffect(pending);

  const upper = run("See {c1}m‸ine{/c1} now.", ["g", "C"]);
  assert.equal(upper.doc, prose);
  noCommentEffect(upper);

  const alt = run("See {c1}m‸ine{/c1} now.", ["g", { key: "c", alt: true }]);
  assert.equal(alt.doc, prose);
  noCommentEffect(alt);

  const flag = run("See {c1}m‸ine{/c1} now.", ["g", "c"], { flag: false });
  assert.equal(flag.doc, prose);
  noCommentEffect(flag);
});

function withMarks(doc, anchor, cursor) {
  let out = "";
  for (let i = 0; i <= doc.length; i += 1) {
    if (i === anchor) out += "«";
    if (i === cursor) out += CARET;
    if (i < doc.length) out += doc[i];
  }
  return out;
}

test("visual gc inside a source fence writes the line-range selection", () => {
  const fence = "```js\none\ntwo\nthree\n```\n";
  const two = fence.indexOf("two");
  const three = fence.indexOf("three");
  const closer = fence.indexOf("```", 3);
  const visual = run(withMarks(fence, two, two + 2), ["g", "c"], { mode: "visual" });
  assert.equal(visual.doc, fence);
  assert.equal(visual.vim.mode, "visual");
  assert.equal(visual.vim.input.keyBuffer, "");
  assert.deepEqual(last(visual).effect, { type: "comment-add", anchor: two, cursor: three });

  const line = run(withMarks(fence, two + 1, three + 2), ["g", "c"], { mode: "visual-line" });
  assert.equal(line.vim.mode, "visual-line");
  assert.deepEqual(last(line).effect, { type: "comment-add", anchor: two, cursor: closer });

  const opener = run(withMarks(fence, 0, 3), ["g", "c"], { mode: "visual" });
  assert.deepEqual(last(opener).effect, { type: "comment-add" });

  const before = `see\n${fence}`;
  const outside = run(withMarks(before, 0, before.indexOf("two") + 1), ["g", "c"], { mode: "visual" });
  assert.deepEqual(last(outside).effect, { type: "comment-add" });
  const after = `${fence}tail\n`;
  const past = run(withMarks(after, after.indexOf("two"), after.indexOf("tail") + 2), ["g", "c"], { mode: "visual" });
  assert.deepEqual(last(past).effect, { type: "comment-add" });

  const host = "```js\none\ntwo\nthree\nfour\n```\n";
  const marked = `${host}\`\`\`comment c1 2-3\n\n\`\`\`\n`;
  const onTwo = marked.indexOf("two");
  const onThree = marked.indexOf("three");
  const onFour = marked.indexOf("four");
  const onOne = marked.indexOf("one");
  const normal = run(withMarks(marked, onTwo + 1, onTwo + 1), ["g", "c"]);
  assertCommentCurrent(normal, "c1", "normal");
  const off = run(withMarks(marked, onOne + 1, onOne + 1), ["g", "c"]);
  noCommentEffect(off);
  const later = run(withMarks(marked, onFour + 1, onFour + 1), ["g", "c"]);
  noCommentEffect(later);

  const held = run(withMarks(marked, onTwo, onTwo + 2), ["g", "c"], { mode: "visual" });
  assert.equal(held.vim.mode, "visual");
  assert.deepEqual(last(held).effect, {
    type: "comment-current",
    id: "c1",
    anchor: onTwo,
    cursor: onThree,
  });
  const wider = run(withMarks(marked, onTwo + 1, onFour + 1), ["g", "c"], { mode: "visual" });
  assert.deepEqual(last(wider).effect, {
    type: "comment-add",
    anchor: onTwo,
    cursor: marked.indexOf("```", 3),
  });

  const nested = `${host}\`\`\`comment c1 1-4\n\n\`\`\`\n\`\`\`comment c2 2-3\n\n\`\`\`\n`;
  const inner = run(withMarks(nested, nested.indexOf("two"), nested.indexOf("two") + 2), ["g", "c"], { mode: "visual" });
  assert.deepEqual(last(inner).effect, {
    type: "comment-current",
    id: "c2",
    anchor: nested.indexOf("two"),
    cursor: nested.indexOf("three"),
  });
  const tied = `${host}\`\`\`comment c1 2-3\n\n\`\`\`\n\`\`\`comment c2 2-3\n\n\`\`\`\n`;
  const same = run(withMarks(tied, tied.indexOf("two") + 1, tied.indexOf("two") + 1), ["g", "c"]);
  assertCommentCurrent(same, "c1", "normal");
});

function insertedSplice(out) {
  const splices = out.steps.filter((step) => step.effect && step.effect.type === "splice" && step.effect.from === step.effect.to);
  assert.equal(splices.length, 1);
  assert.equal(splices[0].match, "full");
  assert.equal(splices[0].consumed, true);
  assert.equal(Object.hasOwn(splices[0].effect, "group"), false);
  return splices[0].effect;
}

test("VY.1: yy then p puts the line below as its own line", () => {
  const put = run("‸alpha\n\nbeta\n", ["y", "y", "p"]);
  assert.equal(put.show, "alpha\n\n‸alpha\n\nbeta\n");
  assert.equal(put.doc, "alpha\n\nalpha\n\nbeta\n");
  assert.equal(put.vim.mode, "normal");
  assert.equal(put.vim.register.text, "alpha\n");
  assert.equal(put.vim.register.linewise, true);
  const effect = insertedSplice(put);
  assert.equal(effect.text, "alpha\n\n");
  assert.equal(effect.caret, "alpha\n\n".length);
  assert.equal(effect.yank, null);

  const spaced = run("  ‸alpha\n\nbeta\n", ["y", "y", "p"]);
  assert.equal(spaced.show, "  alpha\n\n  ‸alpha\n\nbeta\n");
  assert.equal(insertedSplice(spaced).text, "  alpha\n\n");
  assert.equal(insertedSplice(spaced).caret, "  alpha\n\n  ".length);

  const before = run("‸alpha\n\nbeta\n", ["y", "y", "P"]);
  assert.equal(before.show, "‸alpha\nalpha\n\nbeta\n");
  assert.equal(insertedSplice(before).text, "alpha\n");

  const end = run("‸alpha\n", ["y", "y", "p"]);
  assert.equal(end.show, "alpha\n\n‸alpha\n");
  assert.equal(end.doc, "alpha\n\nalpha\n");
  assert.equal(insertedSplice(end).text, "\nalpha\n");

  const raw = run("‸alpha\nbeta\n", ["y", "y", "p"], { raw: true });
  assert.equal(raw.show, "alpha\n‸alpha\nbeta\n");
  assert.equal(raw.doc, "alpha\nalpha\nbeta\n");
  assert.equal(insertedSplice(raw).text, "alpha\n");

  const crlf = run("‸alpha\r\n\r\nbeta\r\n", ["y", "y", "p"]);
  assert.equal(crlf.show, "alpha\r\n\r\n‸alpha\r\n\r\nbeta\r\n");
  assert.equal(insertedSplice(crlf).text, "alpha\r\n\r\n");
});

test("a linewise yank of a line with no final newline stores a newline", () => {
  const yanked = run("alpha\n‸beta", ["y", "y"]);
  assert.equal(yanked.doc, "alpha\nbeta");
  assert.equal(yanked.vim.register.text, "alpha\nbeta\n");
  assert.equal(yanked.vim.register.linewise, true);
  const yank = oneSplice(yanked);
  assert.equal(yank.text, "alpha\nbeta");
  assert.equal(yank.from, 0);
  assert.equal(yank.to, "alpha\nbeta".length);
  assert.equal(yank.yank.text, "alpha\nbeta\n");
  assert.equal(yank.yank.linewise, true);
  const put = run(yanked.show, ["p"], { vim: yanked.vim });
  assert.equal(put.show, "alpha\nbeta\n\n‸alpha\nbeta\n");
  assert.equal(put.doc, "alpha\nbeta\n\nalpha\nbeta\n");
  const inserted = insertedSplice(put);
  assert.equal(inserted.text, "\n\nalpha\nbeta\n");
  assert.equal(inserted.from, "alpha\nbeta".length);
  assert.equal(inserted.to, inserted.from);
  assert.equal(inserted.yank, null);

  const crlf = run("alpha\r\n‸beta", ["y", "y"]);
  assert.equal(crlf.doc, "alpha\r\nbeta");
  assert.equal(crlf.vim.register.text, "alpha\r\nbeta\r\n");
  assert.equal(oneSplice(crlf).text, "alpha\r\nbeta");
  assert.equal(oneSplice(crlf).yank.text, "alpha\r\nbeta\r\n");
  assert.equal(run(crlf.show, ["p"], { vim: crlf.vim }).show, "alpha\r\nbeta\r\n\r\n‸alpha\r\nbeta\r\n");

  const visual = run("alpha\n‸beta", ["V", "y"]);
  assert.equal(visual.doc, "alpha\nbeta");
  assert.equal(visual.vim.register.text, "alpha\nbeta\n");
  const visualYank = oneSplice(visual);
  assert.equal(visualYank.text, "alpha\nbeta");
  assert.equal(visualYank.yank.text, "alpha\nbeta\n");

  const cut = run("alpha\n‸beta", ["V", "d"]);
  assert.equal(cut.doc, "");
  assert.equal(cut.vim.register.text, "alpha\nbeta\n");
  assert.equal(oneSplice(cut).text, "");
  assert.equal(oneSplice(cut).yank.text, "alpha\nbeta\n");
  assert.equal(oneSplice(cut).from, 0);
  assert.equal(oneSplice(cut).to, "alpha\nbeta".length);

  const exed = run("alpha\n‸beta", ["V", "x"]);
  assert.equal(exed.doc, "");
  const exedEffect = oneSplice(exed);
  assert.equal(exedEffect.text, "");
  assert.equal(exedEffect.from, 0);
  assert.equal(exedEffect.to, "alpha\nbeta".length);
  assert.equal(exedEffect.yank.text, "alpha\nbeta\n");
  assert.equal(exedEffect.yank.linewise, true);

  const only = run("‸\n", ["y", "y"]);
  assert.equal(only.doc, "\n");
  assert.equal(only.vim.register.text, "\n");
  assert.equal(oneSplice(only).yank.text, "\n");
  const pasted = run(only.show, ["p"], { vim: only.vim });
  assert.equal(pasted.steps[0].effect.type, "splice");

  const shifted = run("- a\n- ‸b", ["y", "y", "]", "p"]);
  assert.equal(shifted.doc, "- a\n- b\n\t- b\n");
  assert.equal(shifted.show, "- a\n- b\n\t‸- b\n");
  assert.equal(shifted.vim.register.text, "- b\n");
});

test("VD.7: ]p and [p put the line and reindent it, and ] alone waits for p", () => {
  const after = run("- a\n- ‸b\n", ["y", "y", "]", "p"]);
  assert.equal(after.steps[2].match, "partial");
  assert.equal(after.steps[2].vim.input.keyBuffer, "]");
  assert.equal(after.show, "- a\n- b\n\t‸- b\n");
  assert.equal(after.doc, "- a\n- b\n\t- b\n");
  assert.equal(after.vim.mode, "normal");
  assert.equal(after.vim.input.keyBuffer, "");
  const effect = insertedSplice(after);
  assert.equal(effect.text, "\t- b\n");
  assert.equal(effect.caret, "- a\n- b\n\t".length);
  assert.equal(effect.yank, null);

  const before = run("- a\n- ‸b\n", ["y", "y", "[", "p"]);
  assert.equal(before.steps[2].match, "partial");
  assert.equal(before.show, "- a\n\t‸- b\n- b\n");
  assert.equal(before.doc, "- a\n\t- b\n- b\n");
  assert.equal(before.vim.mode, "normal");
  const above = insertedSplice(before);
  assert.equal(above.text, "\t- b\n");
  assert.equal(above.caret, "- a\n\t".length);

  const plain = run("- a\n- ‸b\n", ["y", "y", "p"]);
  assert.equal(plain.show, "- a\n- b\n‸- b\n");
  assert.equal(insertedSplice(plain).text, "- b\n");

  const paragraph = run("‸alpha\n\nbeta\n", ["y", "y", "]", "p"]);
  assert.equal(paragraph.show, "alpha\n\n‸alpha\n\nbeta\n");
  assert.equal(insertedSplice(paragraph).text, "alpha\n\n");

  const miss = run("- a\n- ‸b\n", ["]", "x"]);
  assert.equal(miss.steps[0].match, "partial");
  assert.equal(miss.steps[1].match, "none");
  assert.equal(miss.steps[1].consumed, true);
  assert.equal(miss.steps[1].effect, null);
  assert.equal(miss.doc, "- a\n- b\n");
  assert.equal(miss.vim.input.keyBuffer, "");
  assert.equal(miss.show, "- a\n- ‸b\n");
});

test("VD.5: Ctrl-T and Ctrl-D in insert add or remove one leading tab, and Ctrl-D in normal moves half the rows", () => {
  const indent = run("al‸pha\n", ["i", { key: "t", ctrl: true }]);
  assert.equal(indent.show, "\tal‸pha\n");
  assert.equal(indent.doc, "\talpha\n");
  assert.equal(indent.vim.mode, "insert");
  assert.equal(indent.steps[0].vim.mode, "insert");
  const added = indent.steps[1].effect;
  assert.equal(indent.steps[1].match, "full");
  assert.equal(indent.steps[1].consumed, true);
  assert.equal(added.type, "splice");
  assert.equal(added.from, 0);
  assert.equal(added.to, 0);
  assert.equal(added.text, "\t");
  assert.equal(added.caret, 3);
  assert.equal(added.yank, null);

  const twice = run("al‸pha\n", ["i", { key: "t", ctrl: true }, { key: "t", ctrl: true }]);
  assert.equal(twice.show, "\t\tal‸pha\n");
  assert.equal(twice.vim.mode, "insert");

  const outdent = run("\tal‸pha\n", ["i", { key: "d", ctrl: true }]);
  assert.equal(outdent.show, "al‸pha\n");
  assert.equal(outdent.doc, "alpha\n");
  assert.equal(outdent.vim.mode, "insert");
  const removed = outdent.steps[1].effect;
  assert.equal(removed.type, "splice");
  assert.equal(removed.from, 0);
  assert.equal(removed.to, 1);
  assert.equal(removed.text, "");
  assert.equal(removed.caret, 2);

  const one = run("\t\tal‸pha\n", ["i", { key: "d", ctrl: true }]);
  assert.equal(one.show, "\tal‸pha\n");
  assert.equal(one.doc, "\talpha\n");
  assert.equal(one.vim.mode, "insert");

  const bare = run("al‸pha\n", ["i", { key: "d", ctrl: true }]);
  assert.equal(bare.show, "al‸pha\n");
  assert.equal(bare.doc, "alpha\n");
  assert.equal(bare.vim.mode, "insert");
  assert.equal(bare.steps[1].match, "full");
  assert.equal(bare.steps[1].consumed, true);
  assert.equal(bare.steps[1].effect, null);

  let body = "";
  for (let i = 0; i < 25; i += 1) {
    if (i) body += "\n\n";
    body += `p${i}`;
  }
  body += "\n";
  const start = `${CARET}${body}`;
  const half = run(start, [{ key: "d", ctrl: true }]);
  assert.equal(half.vim.mode, "normal");
  // With no layout half the rows is ten vim lines, so the caret lands on p10.
  const tenth = body.indexOf("p10");
  assert.equal(half.show, `${body.slice(0, tenth)}‸${body.slice(tenth)}`);
  assert.equal(half.doc, body);
  const view = run("‸alpha\n", [{ key: "d", ctrl: true }], { layout: true });
  assertView(view, "ctrl-d", 1);
  assert.equal(view.vim.mode, "normal");
  assert.equal(view.doc, "alpha\n");
});

test("Y yanks the line, as yy does", () => {
  const line = run("‸alpha\n\nbeta\n", ["Y", "p"]);
  assert.equal(line.show, "alpha\n\n‸alpha\n\nbeta\n");
  assert.equal(line.doc, "alpha\n\nalpha\n\nbeta\n");
  assert.equal(line.vim.register.text, "alpha\n");
  assert.equal(line.vim.register.linewise, true);
});

test("dd deletes the block and the blank under it and stores the line", () => {
  const out = run("‸one\n\ntwo\n", ["d", "d"]);
  assert.equal(out.doc, "two\n");
  assert.equal(out.show, "‸two\n");
  assert.equal(out.vim.register.text, "one\n");
  assert.equal(out.vim.register.linewise, true);
});

test("dd then p swaps the line with the one below", () => {
  const swapped = run("al‸pha\n\nbeta\n", ["d", "d", "p"]);
  assert.equal(swapped.doc, "beta\n\nalpha\n");
  assert.equal(swapped.show, "beta\n\n‸alpha\n");
  assert.equal(swapped.vim.register.text, "alpha\n");
  assert.equal(swapped.vim.register.linewise, true);

  const middle = run("al‸pha\n\nbeta\n\ngamma\n", ["d", "d", "p"]);
  assert.equal(middle.doc, "beta\n\nalpha\n\ngamma\n");
  assert.equal(middle.show, "beta\n\n‸alpha\n\ngamma\n");

  const items = run("- al‸pha\n- beta\n", ["d", "d", "p"]);
  assert.equal(items.doc, "- beta\n- alpha\n");
  assert.equal(items.show, "- beta\n‸- alpha\n");

  const heading = run("# Al‸pha\n\n# Beta\n", ["d", "d", "p"]);
  assert.equal(heading.doc, "# Beta\n# Alpha\n");
  assert.equal(heading.show, "# Beta\n‸# Alpha\n");

  const crlf = run("al‸pha\r\n\r\nbeta\r\n", ["d", "d", "p"]);
  assert.equal(crlf.doc, "beta\r\n\r\nalpha\r\n");
  assert.equal(crlf.show, "beta\r\n\r\n‸alpha\r\n");
});

test("dd after G on a trailing comment fence stays on a drawn row", () => {
  const fence = "```comment c9 resolved\n:: 0\n@2026-10-05T16:00:00.000Z qa\nNote.\n```\n";
  const doc = `They can be the same.\n\`\`\`\ncode\n\`\`\`\n\n${fence}`;
  const out = run(`‸${doc}`, ["G", "d", "d"]);
  const effect = oneSplice(out);
  assert.equal(effect.text, "");
  assert.equal(doc.slice(effect.from, effect.to), "\n");
  assert.equal(out.doc.includes("```\n```comment c9"), true);
  assert.equal(out.cursor, out.doc.length);
  assert.equal(out.doc.endsWith("\n"), true);
});

test("dd past the last comment fence deletes nothing, and G then dd deletes the last drawn line", () => {
  const fence = (id) => `\`\`\`comment ${id} resolved\n:: 0\n@2026-10-05T16:00:00.000Z qa\nNote.\n\`\`\`\n`;
  const doc = `Para.\n\n${fence("c7")}\n${fence("c8")}\n${fence("c9")}`;
  const atEnd = run(`${doc}‸`, ["d", "d"]);
  assert.equal(atEnd.doc, doc);
  assert.equal(atEnd.cursor, doc.length);
  assert.equal(atEnd.steps.some((step) => step.effect && step.effect.type === "splice"), false);

  const gapAt = doc.indexOf("```\n\n```comment c8") + "```\n".length;
  const held = run(`${doc.slice(0, gapAt)}‸${doc.slice(gapAt)}`, ["d", "d"]);
  assert.equal(held.doc, doc);
  assert.equal(held.cursor, gapAt);
  assert.equal(held.steps.some((step) => step.effect && step.effect.type === "splice"), false);

  const between = run(`‸${doc}`, ["G", "d", "d"]);
  assert.equal(between.doc, doc.slice("Para.\n".length));
  assert.equal(between.doc.includes("```comment c7 resolved"), true);
  assert.equal(between.doc.includes("```comment c9 resolved"), true);
  assert.equal(between.steps.some((step) => step.effect && step.effect.type === "splice"), true);

  const followed = `Para.\n\n${fence("c1")}After.\n`;
  const cut = run(`‸${followed}`, ["G", "d", "d"]);
  assert.equal(cut.doc.includes("After"), false);
  assert.equal(cut.doc.includes("```comment c1 resolved"), true);
  assert.notEqual(cut.cursor, 0);
});

// dd of the paragraph that holds a comment's text and markers deletes that
// thread, the way the originator would. The other thread stays, notes and all.
test("dd of a commented paragraph deletes that thread and leaves the other", () => {
  const thread = (id, text) => `\`\`\`comment ${id} resolved\n:: 0\n@2026-10-16T12:00:00.000Z qa\n${text}\n\`\`\`\n`;
  const first = thread("c1", "First thread.");
  const fences = `${first}\n${thread("c2", "Second thread.")}`;
  const text = `Para {c1}one{/c1}.\n\nSecond {c2}paragraph{/c2}.\n\n${fences}`;
  let doc = text;
  let cursor = text.indexOf("Second") + 2;
  const storedOf = [];
  for (let n = 0; n < 4; n += 1) {
    const out = run(`${doc.slice(0, cursor)}‸${doc.slice(cursor)}`, ["d", "d"]);
    const step = out.steps.find((item) => item.effect && item.effect.type === "splice");
    let stored = doc;
    if (step) {
      const effect = step.effect;
      const next = insert(createState(doc, effect.to, effect.from), effect.text, false, false, true);
      const changes = next && Array.isArray(next.changes) ? next.changes : [];
      const refused = !next || next.refused || commentStorageReason(doc, changes);
      if (!refused && next.doc !== doc) {
        stored = next.doc;
        const placed = Number.isInteger(effect.caret)
          ? caretAfterEdit(doc.length, changes, effect.caret, stored.length)
          : next.cursor;
        cursor = placed == null ? next.cursor : placed;
      } else {
        cursor = out.cursor;
      }
    } else {
      cursor = out.cursor;
    }
    storedOf.push(stored);
    doc = stored;
  }
  const after = storedOf[0];
  assert.equal(after.includes("Second"), false);
  assert.equal(after.includes("paragraph"), false);
  assert.equal(after.includes("```comment c2"), false);
  assert.equal(after.includes("Second thread."), false);
  assert.equal(after, `Para {c1}one{/c1}.\n\n\n${first}`);
  for (const later of storedOf.slice(1)) {
    assert.equal(later.includes("```comment c1 resolved"), true);
    assert.equal(later.includes("First thread."), true);
    assert.equal(later.includes("```comment c2"), false);
  }
  assert.equal(storedOf[1], `Para {c1}one{/c1}.\n\n${first}`);
  assert.equal(storedOf[2], storedOf[1]);
  assert.equal(storedOf[3], storedOf[1]);
});

test("Ctrl-O then a key that is not a command returns to insert", () => {
  const out = run("al‸pha\n", ["i", { key: "o", ctrl: true }, "Q"]);
  assert.equal(out.doc, "alpha\n");
  assert.equal(out.show, "al‸pha\n");
  assert.equal(out.vim.mode, "insert");
  assert.equal(out.vim.once, false);
});

test("Ctrl-O then v keeps the one command until the visual operator", () => {
  const moved = run("‸alpha beta\n", ["i", { key: "o", ctrl: true }, "v", "e"]);
  assert.equal(moved.vim.mode, "visual");
  assert.equal(moved.vim.once, true);
  const cut = run("‸alpha beta\n", ["i", { key: "o", ctrl: true }, "v", "e", "d"]);
  assert.equal(cut.vim.mode, "insert");
  assert.equal(cut.doc, " beta\n");
});

function changeKeys(out) {
  const change = out.vim.change;
  if (!change || !Array.isArray(change.keys)) return "";
  return change.keys.map((key) => key.key).join("");
}

test("dot repeats x at the caret and a second dot is the same change", () => {
  const once = run("ab‸cde", ["x"], { type: true });
  assert.equal(once.show, "ab‸de");
  assert.equal(changeKeys(once), "x");
  const moved = run(once.show, ["l", "."], { type: true, vim: once.vim });
  // x on the last glyph parks on the glyph that remains.
  assert.equal(moved.show, "ab‸d");
  assert.equal(moved.doc, "abd");
  const again = run(moved.show, ["."], { vim: moved.vim });
  assert.equal(again.doc, "ab");
  assert.equal(changeKeys(again), "x");
  assert.equal(again.vim.change.count, null);
  const grouped = again.steps.filter((step) => step.effect && step.effect.type === "splice");
  assert.equal(grouped.at(-1).effect.group, undefined);
  assert.equal(Object.hasOwn(grouped.at(-1).effect, "group"), false);
});

test("dot with no remembered change is consumed and writes nothing", () => {
  const out = run("‸abc", ["."]);
  assert.equal(out.steps[0].match, "full");
  assert.equal(out.steps[0].consumed, true);
  assert.equal(out.steps[0].effect, null);
  assert.equal(out.show, "‸abc");
  assert.equal(out.vim.change, null);
});

test("a count before dot replaces the stored count and the next dot keeps it", () => {
  const out = run("‸abcdefghij", ["3", "x", "2", ".", "."]);
  assert.equal(out.doc, "hij");
  assert.equal(out.show, "‸hij");
  assert.equal(out.vim.change.count, 2);
  assert.equal(changeKeys(out), "x");
  const capped = run("‸abcdef", ["1", "0", "0", "0", "1", "x"]);
  assert.equal(capped.vim.change.count, 10000);
  assert.equal(capped.doc, "");
});

test("i repeats before the caret, and 2. writes the chunk twice", () => {
  const once = run("‸x", ["i", "a", "b", "Escape", "."], { type: true });
  assert.equal(once.doc, "aabbx");
  assert.equal(once.show, "aa‸bbx");
  assert.equal(once.vim.change.insert, "repeat");
  assert.equal(once.vim.change.enter, "i");
  assert.equal(once.vim.change.count, null);
  const two = run("‸x", ["i", "a", "b", "Escape", "2", "."], { type: true });
  assert.equal(two.doc, "aababbx");
  assert.equal(two.show, "aaba‸bbx");
  assert.equal(two.vim.change.count, 2);
  const counted = run("‸x", ["3", "i", "a", "b", "Escape"], { type: true });
  assert.equal(counted.doc, "abababx");
  assert.equal(counted.show, "ababa‸bx");
  assert.equal(counted.vim.change.count, 3);
  assert.equal(counted.steps.at(-1).effect.group, true);
  const repeated = run("‸x", ["3", "i", "a", "b", "Escape", "."], { type: true });
  assert.equal(repeated.doc, "ababaabababbx");
  assert.equal(repeated.show, "ababaababa‸bbx");
  assert.equal(Object.hasOwn(repeated.steps.at(-1).effect, "group"), false);
  const replaced = run("‸x", ["3", "i", "a", "b", "Escape", "2", "."], { type: true });
  assert.equal(replaced.doc, "ababaababbx");
  assert.equal(replaced.show, "ababaaba‸bbx");
  assert.equal(replaced.vim.change.count, 2);
  const moved = run("a‸bcd", ["i", "X", "Escape", "l", "l", "."], { type: true });
  assert.equal(moved.doc, "aXbXcd");
  assert.equal(moved.show, "aXb‸Xcd");
});

test("dot repeats the newline Enter inserted, and Enter writes one newline (R23)", () => {
  const once = run("al‸pha beta\n", ["i", "Enter", "Escape"], { type: true });
  assert.equal(once.doc, "al\npha beta\n");
  assert.equal(once.show, "al\n‸pha beta\n");
  assert.deepEqual(once.vim.change.log.map((entry) => entry.t), ["enter"]);
  const again = run(once.show, ["."], { type: true, vim: once.vim });
  assert.equal(again.doc, "al\n\npha beta\n");
  const moved = run("zo‸om\n", ["."], { type: true, vim: once.vim });
  assert.equal(moved.doc, "zo\nom\n");
  const typed = run("al‸pha\n", ["i", "Enter", "x", "Escape"], { type: true });
  assert.equal(typed.doc, "al\nxpha\n");
  const both = run("zo‸om\n", ["."], { type: true, vim: typed.vim });
  assert.equal(both.doc, "zo\nxom\n");
});

test("an insert log replays backspace, and an empty i inserts nothing", () => {
  const logged = run("‸x", ["i", "a", "b", "Backspace", "c", "Escape", "."], { type: true });
  assert.equal(logged.doc, "aaccx");
  assert.equal(logged.show, "aa‸ccx");
  assert.deepEqual(logged.vim.change.log.map((entry) => entry.t === "text" ? entry.text : entry.t), ["a", "b", "bs", "c"]);
  const empty = run("ab‸c", ["i", "Escape", "."], { type: true });
  assert.equal(empty.doc, "abc");
  assert.equal(empty.show, "a‸bc");
  assert.equal(empty.vim.mode, "normal");
  assert.equal(empty.vim.change.log.length, 0);
  assert.equal(empty.steps.at(-1).effect, null);
});

test("a repeat plays arrows and a nested ctrl-o change inside the insert log", () => {
  const arrow = run("‸z", ["i", "a", "b", "ArrowLeft", "c", "Escape", "."], { type: true });
  assert.equal(arrow.doc, "aacbcbz");
  assert.equal(arrow.show, "aa‸cbcbz");
  assert.equal(arrow.vim.change.log.some((entry) => entry.t === "left"), true);
  const nested = run("‸xyz", ["i", "a", { key: "o", ctrl: true }, "x", "b", "Escape", "."], { type: true });
  assert.equal(nested.doc, "aabyz");
  assert.equal(nested.show, "aa‸byz");
  assert.equal(nested.vim.change.log[1].t, "edit");
  assert.equal(nested.vim.change.log[1].change.nested, true);
  assert.equal(nested.vim.change.log[1].change.insert, null);
  assert.equal(changeKeys({ vim: { change: nested.vim.change.log[1].change } }), "x");
  const word = run("‸one two", ["i", "Q", { key: "o", ctrl: true }, "c", "w", "Z", "Escape"], { type: true });
  assert.equal(word.doc, "QZ two");
  assert.equal(word.vim.change.log.some((entry) => entry.t === "edit" && changeKeys({ vim: { change: entry.change } }) === "cw"), true);
});

test("a, A, I, and gI repeat at the place that command inserts", () => {
  const append = run("ab‸c", ["a", "X", "Escape", "."], { type: true });
  assert.equal(append.doc, "abcXX");
  assert.equal(append.show, "abcX‸X");
  const line = run("a‸b\ncd\n", ["A", "X", "Escape", "j", "."], { type: true, raw: true });
  assert.equal(line.doc, "abX\ncdX\n");
  assert.equal(line.show, "abX\ncd‸X\n");
  const indent = run("  ‸ab\n", ["I", "Z", "Escape", "."], { type: true });
  assert.equal(indent.doc, "  ZZab\n");
  const column = run("  ‸ab\n", ["g", "I", "Z", "Escape", "."], { type: true });
  assert.equal(column.doc, "ZZ  ab\n");
  assert.equal(column.vim.change.enter, "gI");
});

test("o and O repeat as separate lines, and a count before dot changes how many", () => {
  const below = run("‸aa\n", ["o", "a", "b", "Escape", "."], { type: true, raw: true });
  assert.equal(below.doc, "aa\nab\nab\n");
  assert.equal(below.doc.includes("abab"), false);
  const above = run("bb\n‸", ["O", "a", "b", "Escape", "."], { type: true, raw: true });
  assert.equal(above.doc, "bb\nab\nab\n");
  const three = run("‸aa\n", ["3", "o", "a", "b", "Escape"], { type: true, raw: true });
  assert.equal(three.doc, "aa\nab\nab\nab\n");
  assert.equal(three.vim.change.count, 3);
  assert.equal(three.steps.at(-1).effect.group, true);
  const open = three.steps.find((step) => step.effect && step.effect.type === "splice" && step.effect.group !== true);
  assert.equal(Object.hasOwn(open.effect, "group"), false);
  const again = run("‸aa\n", ["3", "o", "a", "b", "Escape", "."], { type: true, raw: true });
  assert.equal(again.doc, "aa\nab\nab\nab\nab\nab\nab\n");
  assert.equal(Object.hasOwn(again.steps.at(-1).effect, "group"), false);
  const two = run("‸aa\n", ["3", "o", "a", "b", "Escape", "2", "."], { type: true, raw: true });
  assert.equal(two.doc, "aa\nab\nab\nab\nab\nab\n");
  assert.equal(two.vim.change.count, 2);
  const rendered = run("‸aa\n\nbb\n", ["3", "o", "a", "b", "Escape"], { type: true });
  assert.equal(rendered.doc, "aa\n\nab\n\nab\n\nab\n\nbb\n");
  assert.equal(rendered.doc.includes("abab"), false);
});

test("2cw repeats the operator count and writes the inserted text once", () => {
  const out = run("‸one two three four\n", ["2", "c", "w", "X", "X", "Escape", "w", "."], { type: true });
  assert.equal(out.doc, "XX XX\n");
  assert.equal(out.show, "XX X‸X\n");
  assert.equal(out.vim.change.insert, "once");
  assert.equal(out.vim.change.count, 2);
  assert.equal(changeKeys(out), "cw");
  assert.equal(Object.hasOwn(out.steps.at(-1).effect, "group"), false);
});

test("3dd repeats three lines, and 2. then dot each delete two", () => {
  const body = "a\nb\nc\nd\ne\nf\ng\n";
  const three = run(`‸${body}`, ["3", "d", "d", "."], { raw: true });
  assert.equal(three.doc, "g\n");
  assert.equal(three.vim.change.count, 3);
  assert.equal(changeKeys(three), "dd");
  const replaced = run(`‸${body}`, ["3", "d", "d", "2", "."], { raw: true });
  assert.equal(replaced.doc, "f\ng\n");
  assert.equal(replaced.vim.change.count, 2);
  const kept = run(`‸${body}`, ["3", "d", "d", "2", ".", "."], { raw: true });
  assert.equal(kept.doc, "");
  assert.equal(kept.vim.change.count, 2);
});

test("a motion, a yank, a search, and a colon command leave the remembered change", () => {
  const moved = run("‸ab\n\ncd", ["x", "j"]);
  assert.equal(changeKeys(moved), "x");
  assert.equal(moved.steps[1].effect.type, "caret");
  const yanked = run("‸abcd", ["x", "y", "y", "."]);
  assert.equal(yanked.doc, "cd");
  assert.equal(changeKeys(yanked), "x");
  const searched = run("‸abc abc", ["x", "/", "n", "N", "*", "#"]);
  assert.equal(changeKeys(searched), "x");
  assert.equal(searched.steps[1].effect.type, "prompt");
  assert.equal(searched.steps[2].effect, null);
  assert.equal(searched.steps[3].effect, null);
  const scrolled = run("‸abc\n", ["x", "z", "z"]);
  assert.equal(changeKeys(scrolled), "x");
  assert.equal(scrolled.steps[2].effect.type, "scroll");
  const undone = run("‸abc", ["x", "u"]);
  assert.equal(changeKeys(undone), "x");
  assert.equal(undone.steps[1].effect.type, "history");
  const colon = run("‸old", ["x", ":"]);
  assert.equal(changeKeys(colon), "x");
  assert.equal(colon.steps[1].effect.kind, "ex");
  const prior = run("‸ab", ["x"]);
  const sub = vimSubmit({
    line: "s/old/new/g",
    kind: "ex",
    vim: prior.vim,
    doc: "old old\n",
    cursor: 0,
    anchor: 0,
    flag: true,
  });
  assert.equal(changeKeys({ vim: sub.vim }), "x");
  assert.equal(sub.effect.type, "splice");
  assert.equal(sub.effect.text.includes("new"), true);
  const equal = run("‸ab\n", ["x", "=", "="]);
  assert.equal(changeKeys(equal), "x");
  const comment = run("«bc‸d", ["g", "c"], { vim: { ...prior.vim, mode: "visual" } });
  assert.equal(changeKeys(comment), "x");
  assert.equal(comment.steps[1].effect.type, "comment-add");
  const clip = run("‸abc", ["x", { key: "v", ctrl: true }]);
  assert.equal(clip.steps[1].consumed, false);
  assert.equal(changeKeys(clip), "x");
});

test("dot in insert is a period, and dot in visual leaves the highlight", () => {
  const inserted = run("‸x", ["i", ".", "Escape", "."], { type: true });
  assert.equal(inserted.doc, "..x");
  assert.equal(inserted.show, "‸..x");
  assert.deepEqual(inserted.vim.change.log, [{ t: "text", text: "." }]);
  const visual = run("‸abcdef", ["v", "l", "."], { type: true });
  assert.equal(visual.vim.mode, "visual");
  assert.equal(visual.doc, "abcdef");
  assert.equal(visual.show, "«ab‸cdef");
  assert.equal(visual.steps.at(-1).match, "full");
  assert.equal(visual.steps.at(-1).effect, null);
  assert.equal(visual.vim.change, null);
  const line = run("‸abcdef", ["V", "."], { type: true });
  assert.equal(line.vim.mode, "visual-line");
  assert.equal(line.doc, "abcdef");
  assert.notEqual(line.anchor, line.cursor);
});

test("f. finds a period, and r. replaces with a period", () => {
  const prior = run("‸abc", ["x"]);
  const found = run("a.b‸c.d", ["f", "."], { vim: prior.vim });
  assert.equal(found.doc, "a.bc.d");
  assert.equal(found.show, "a.bc‸.d");
  assert.equal(changeKeys(found), "x");
  const replaced = run("‸abc", ["r", ".", "l", "."], { type: true });
  assert.equal(replaced.doc, "..c");
  assert.equal(replaced.show, ".‸.c");
  assert.equal(changeKeys(replaced), "r.");
});

test("dot repeats r at the caret, and the count stays on that command", () => {
  const one = run("‸abcdef", ["r", "x", "l", "."], { type: true });
  assert.equal(one.doc, "xxcdef");
  assert.equal(one.show, "x‸xcdef");
  assert.equal(changeKeys(one), "rx");
  assert.equal(one.vim.change.count, null);
  const alphabet = "‸abcdefghijklmnopqrstuvwxyz";
  const ten = run(alphabet, ["1", "0", "r", "x", "l", "."], { type: true });
  assert.equal(ten.doc, "xxxxxxxxxxxxxxxxxxxxuvwxyz");
  assert.equal(ten.show, "xxxxxxxxxxxxxxxxxxx‸xuvwxyz");
  assert.equal(changeKeys(ten), "rx");
  assert.equal(ten.vim.change.count, 10);
  const overridden = run(alphabet, ["1", "0", "r", "x", "3", ".", "."], { type: true });
  assert.equal(overridden.doc, "xxxxxxxxxxxxxxopqrstuvwxyz");
  assert.equal(overridden.vim.change.count, 3);
  assert.equal(changeKeys(overridden), "rx");
  const widened = run(alphabet, ["r", "x", "5", "."], { type: true });
  assert.equal(widened.doc, "xxxxxfghijklmnopqrstuvwxyz");
  assert.equal(widened.show, "xxxx‸xfghijklmnopqrstuvwxyz");
  assert.equal(widened.vim.change.count, 5);
  const broken = run("‸abcdefgh", ["3", "r", "Enter", "."], { raw: true });
  assert.equal(broken.doc, "\n\ngh");
  assert.equal(changeKeys(broken), "rEnter");
  assert.equal(broken.vim.change.count, 3);
  const visual = run("«abc‸xyz", ["r", "5", "."], { mode: "visual" });
  assert.equal(visual.doc, "55555z");
  assert.equal(changeKeys(visual), "r5");
  assert.equal(visual.vim.change.visual.chars, 3);
});

test("a digit given to r, f, t, F, or T is part of the repeated command", () => {
  const replaced = run("‸abcdef", ["r", "5", "l", "."], { type: true });
  assert.equal(replaced.doc, "55cdef");
  assert.equal(replaced.show, "5‸5cdef");
  assert.equal(changeKeys(replaced), "r5");
  assert.equal(replaced.vim.change.count, null);
  const counted = run("‸abcdefghijklmnopqrstuvwxyz", ["1", "0", "r", "5", "l", "."], { type: true });
  assert.equal(counted.doc, "55555555555555555555uvwxyz");
  assert.equal(changeKeys(counted), "r5");
  assert.equal(counted.vim.change.count, 10);
  const zero = run("‸abcdef", ["r", "0", "l", "."], { type: true });
  assert.equal(zero.doc, "00cdef");
  assert.equal(changeKeys(zero), "r0");
  const through = run("‸a5b5c", ["d", "f", "5", "."]);
  assert.equal(through.doc, "c");
  assert.equal(changeKeys(through), "df5");
  const second = run("‸a3b3c3d3e3f", ["d", "2", "f", "3", "."]);
  assert.equal(second.doc, "e3f");
  assert.equal(changeKeys(second), "df3");
  assert.equal(second.vim.change.count, 2);
  const till = run("‸xx5yy5zz", ["d", "t", "5", "l", "l", "."], { type: true });
  assert.equal(till.doc, "5y5zz");
  assert.equal(changeKeys(till), "dt5");
  const back = run("ab5cd5e‸f", ["d", "F", "5", "."], { raw: true });
  assert.equal(changeKeys(back), "dF5");
  assert.equal(back.doc, "abf");
  const tillBack = run("x5ab‸x5cd", ["d", "T", "5"]);
  assert.equal(tillBack.doc, "x5x5cd");
  assert.equal(changeKeys(tillBack), "dT5");
  const changed = run("‸ab5X ab5X", ["c", "f", "5", "Q", "Escape", "."], { type: true });
  assert.equal(changed.doc, "QX");
  assert.equal(changeKeys(changed), "cf5");
  assert.deepEqual(changed.vim.change.log, [{ t: "text", text: "Q" }]);
  const column = run("ab‸c\nde\n", ["d", "0"], { raw: true });
  assert.equal(changeKeys(column), "d0");
  const again = run("xy‸z\n", ["."], { vim: column.vim, raw: true });
  assert.equal(again.doc, "z\n");
  assert.equal(changeKeys(again), "d0");
});

test("an operator waiting on dot clears and does not play the change", () => {
  const prior = run("‸abcd", ["x"]);
  const out = run(prior.show, ["d", "."], { vim: prior.vim });
  assert.equal(out.steps.at(-1).match, "none");
  assert.equal(out.steps.at(-1).consumed, true);
  assert.equal(out.steps.at(-1).effect, null);
  assert.equal(out.doc, "bcd");
  assert.equal(out.vim.input.operator, null);
  assert.equal(changeKeys(out), "x");
  const played = run(out.show, ["."], { vim: out.vim });
  assert.equal(played.doc, "cd");
});

test("a missed dfx changes nothing and does not store a count", () => {
  const hit = run("‸abxcd", ["d", "f", "x"]);
  assert.equal(hit.doc, "cd");
  assert.equal(hit.show, "‸cd");
  assert.equal(changeKeys(hit), "dfx");
  assert.equal(hit.vim.change.count, null);
  const missed = run(hit.show, ["5", "."], { vim: hit.vim });
  assert.equal(missed.doc, "cd");
  assert.equal(missed.show, "‸cd");
  assert.equal(missed.vim.change.count, null);
  assert.equal(missed.steps.at(-1).effect, null);
  const prior = run("‸ab\n", ["x"]);
  const none = run("‸b\n", ["d", "f", "x"], { vim: prior.vim });
  assert.equal(none.doc, "b\n");
  assert.equal(changeKeys(none), "x");
  assert.equal(none.vim.change.count, null);
});

test("visual line dot deletes the same number of lines, and a count does not resize it", () => {
  const body = "aa\n\nbb\n\ncc\n\ndd\n\nee\n";
  const cut = run(`‸${body}`, ["V", "j", "d"]);
  assert.equal(cut.doc, "cc\n\ndd\n\nee\n");
  assert.equal(cut.vim.change.visual.mode, "visual-line");
  assert.equal(cut.vim.change.visual.lines, 2);
  assert.equal(cut.vim.change.count, null);
  const again = run(cut.show, ["."], { vim: cut.vim });
  assert.equal(again.doc, "ee\n");
  assert.equal(again.vim.change.count, null);
  const counted = run(`‸${body}`, ["V", "j", "d", "2", "."]);
  assert.equal(counted.doc, "ee\n");
  assert.equal(counted.vim.change.count, null);
  assert.equal(counted.vim.change.visual.lines, 2);
  const raw = run("‸aa\nbb\ncc\ndd\nee\n", ["V", "j", "d", "9", "."], { raw: true });
  assert.equal(raw.doc, "ee\n");
  assert.equal(raw.vim.change.count, null);
  assert.equal(raw.vim.change.visual.lines, 2);
});

test("character visual dot uses the same character span", () => {
  const line = run("‸abcdef xyz\n", ["v", "l", "l", "d", "w", "."], { type: true });
  assert.equal(line.doc, "def \n");
  assert.equal(line.vim.change.visual.mode, "visual");
  assert.equal(line.vim.change.visual.lines, 1);
  assert.equal(line.vim.change.visual.chars, 3);
  const across = run("‸aa bb\n\ncc dd\n\nee ff\n", ["v", "j", "d"]);
  assert.equal(across.vim.change.visual.lines, 2);
  assert.equal(across.vim.change.visual.lastChars, 1);
  assert.equal(across.doc, "c dd\n\nee ff\n");
  const repeated = run("‸qq rr\n\nss tt\n\n", ["."], { vim: across.vim });
  assert.equal(repeated.doc, "s tt\n\n");
});

test("dot puts the register as it is now, and ]p reindents in one splice", () => {
  const yanked = run("‸ab\n", ["y", "y"]);
  assert.equal(yanked.vim.change, null);
  const put = run("‸zz\n", ["p"], { vim: yanked.vim });
  assert.equal(put.doc, "zz\n\nab\n");
  assert.equal(changeKeys(put), "p");
  const other = run("‸QQ\n", ["y", "y"]);
  put.vim.register = other.vim.register;
  const dot = run(put.show, ["."], { vim: put.vim });
  assert.equal(dot.doc, "zz\n\nab\n\nQQ\n");
  assert.equal(dot.vim.register.text, "QQ\n");
  const child = run("‸\tchild\n", ["y", "y"], { raw: true });
  const indented = run("\tparent\n‸here\n", ["]", "p"], { raw: true, vim: child.vim });
  const splice = oneSplice(indented);
  assert.equal(splice.text, "\tchild\n");
  assert.equal(Object.hasOwn(splice, "group"), false);
  const more = run(indented.show, ["."], { raw: true, vim: indented.vim });
  assert.equal(more.doc, "\tparent\nhere\n\tchild\n\tchild\n");
  assert.equal(more.steps.at(-1).effect.type, "splice");
  assert.equal(Object.hasOwn(more.steps.at(-1).effect, "group"), false);
});

test("dG keeps a null count and d1G keeps 1, so dot plays that command", () => {
  const body = "aa\n\nbb\n\ncc\n\ndd\n";
  const end = run(`aa\n\nbb\n\n‸cc\n\ndd\n`, ["d", "G"]);
  assert.equal(end.doc, "aa\n\nbb\n\n");
  assert.equal(end.vim.change.count, null);
  const top = run(`aa\n\nbb\n\n‸cc\n\ndd\n`, ["d", "1", "G"]);
  assert.equal(top.doc, "dd\n");
  assert.equal(top.vim.change.count, 1);
  assert.equal(run(`‸${body}`, ["."], { vim: end.vim }).doc, "");
  assert.equal(run(`aa\n\nbb\n\n‸cc\n\ndd\n`, ["."], { vim: top.vim }).doc, "dd\n");
});

test("other changes repeat, and vim keys off does not consume dot", () => {
  const joined = run("‸aa\nbb\ncc\n", ["J", "."], { raw: true });
  assert.equal(joined.doc, "aa bb cc\n");
  assert.equal(changeKeys(joined), "J");
  const toggled = run("‸Ab Cd", ["g", "U", "w", "w", "."]);
  assert.equal(toggled.doc, "AB CD");
  const indented = run("‸ab\n", [">", ">", "."]);
  assert.equal(indented.doc, "\t\tab\n");
  const swapped = run("‸abc", ["~", "."]);
  assert.equal(swapped.doc, "ABc");
  const prior = run("‸abc", ["x"]);
  const off = run("‸bc", ["."], { flag: false, vim: prior.vim });
  assert.equal(off.steps[0].match, "none");
  assert.equal(off.steps[0].consumed, false);
  assert.equal(off.steps[0].effect, null);
  assert.equal(off.doc, "bc");
  assert.equal(changeKeys(off), "x");
});

function spanOf(out) {
  return out.doc.slice(Math.min(out.anchor, out.cursor), Math.max(out.anchor, out.cursor));
}

function withRegister(mode, text, linewise = false) {
  return {
    mode,
    input: { prefixRepeat: "", operator: null, motionRepeat: "", motion: null, keyBuffer: "" },
    register: { text, linewise },
    search: null,
    find: null,
    column: null,
    once: false,
  };
}

test("v then b keeps the glyph the selection started on", () => {
  const mid = run("hel‸lo", ["v", "b"]);
  assert.equal(mid.vim.mode, "visual");
  assert.equal(spanOf(mid), "hell");
  const last = run("hell‸o", ["v", "b"]);
  assert.equal(spanOf(last), "hello");
  const flipped = run("hell‸o", ["v", "b", "~"]);
  assert.equal(flipped.doc, "HELLO");
  assert.equal(flipped.vim.mode, "normal");
  const up = run("ha\nbe‸t\n", ["v", "k"], { raw: true });
  assert.equal(up.vim.mode, "visual");
  assert.equal(spanOf(up).endsWith("t"), true);
  assert.equal(spanOf(up).includes("bet"), true);
  const forward = run("‸one two three\n", ["v", "e"]);
  assert.equal(spanOf(forward), "one");
  const down = run("al‸pha\n\nbeta\n", ["v", "j"]);
  assert.equal(down.anchor, 2);
  assert.equal(down.show, "al«pha\n\nbet‸a\n");
});

test("h after v includes the starting glyph and the letter on its left", () => {
  const out = run("ab‸c", ["v", "h"]);
  assert.equal(out.vim.mode, "visual");
  assert.equal(spanOf(out), "bc");
  const shrunk = run("«abcd‸", ["h"], { mode: "visual" });
  assert.equal(shrunk.anchor, 0);
  assert.equal(shrunk.cursor, 3);
  assert.equal(spanOf(shrunk), "abc");
  const held = run("«a‸bc", ["h"], { mode: "visual" });
  assert.equal(spanOf(held), "a");
});

// Stock vim: in visual, ~ is g~ on the highlight, r replaces each character,
// and D and C act on the highlighted lines, as d and c do in visual line.
test("visual ~ and r use the highlight, D and C take its lines, and J joins its lines", () => {
  const marks = ["«abCd Ef‸", "«abCd\nEfGh‸"];
  for (const mode of ["visual", "visual-line"]) {
    for (const start of marks) {
      const toggled = run(start, ["~"], { mode });
      const swung = run(start, ["g", "~"], { mode });
      assert.equal(toggled.doc, start.includes("\n") ? "ABcD\neFgH" : "ABcD eF", `${mode} ~ ${start}`);
      assert.equal(toggled.show, swung.show, `${mode} ~ ${start}`);
      assert.equal(toggled.vim.mode, "normal", `${mode} ~ ${start}`);
      const replaced = run(start, ["r", "Z"], { mode });
      assert.equal(replaced.steps[0].match, "partial", `${mode} r ${start}`);
      assert.equal(replaced.vim.mode, "normal", `${mode} r ${start}`);
      assert.equal(replaced.doc.includes("\n"), start.includes("\n"), `${mode} r newline ${start}`);
      assert.equal(/[^Z\n]/.test(replaced.doc), false, `${mode} r ${start} ${replaced.doc}`);
      const broken = run(start, ["r", "Enter"], { mode });
      assert.equal(broken.doc, "\n", `${mode} r Enter ${start}`);
      assert.equal(broken.vim.mode, "normal");
      const text = start.slice(1, -1);
      const deleted = run(start, ["D"], { mode });
      assert.equal(deleted.doc, "", `${mode} D ${start}`);
      assert.equal(deleted.vim.mode, "normal", `${mode} D ${start}`);
      assert.equal(deleted.vim.register.text, `${text}\n`, `${mode} D ${start}`);
      assert.equal(deleted.vim.register.linewise, true, `${mode} D ${start}`);
      const changed = run(start, ["C"], { mode });
      assert.equal(changed.doc, "\n", `${mode} C ${start}`);
      assert.equal(changed.vim.mode, "insert", `${mode} C ${start}`);
      assert.equal(changed.vim.register.text, `${text}\n`, `${mode} C ${start}`);
      assert.equal(changed.vim.register.linewise, true, `${mode} C ${start}`);
    }
  }
  assert.equal(run("«abCd Ef‸", ["~"], { mode: "visual" }).doc, "ABcD eF");
  assert.equal(run("«abCd\nEfGh‸", ["~"], { mode: "visual" }).doc, "ABcD\neFgH");
  assert.equal(run("«abCd Ef‸", ["r", "Z"], { mode: "visual" }).doc, "ZZZZZZZ");
  assert.equal(run("«abCd\nEfGh‸", ["r", "Z"], { mode: "visual" }).doc, "ZZZZ\nZZZZ");
  const joined = run("«abCd\nEfGh‸", ["J"], { mode: "visual" });
  assert.equal(joined.doc, "abCd EfGh");
  assert.equal(joined.vim.mode, "normal");
  const lineJoined = run("«abCd\nEfGh‸", ["J"], { mode: "visual-line" });
  assert.equal(lineJoined.doc, "abCd EfGh");
  assert.equal(lineJoined.vim.mode, "normal");
  const tight = run("«abCd\nEfGh‸", ["g", "J"], { mode: "visual" });
  assert.equal(tight.doc, "abCdEfGh");
  assert.equal(run("«abCd\nEfGh‸", ["g", "J"], { mode: "visual-line" }).doc, "abCdEfGh");
  const alone = run("«abCd Ef‸", ["J"], { mode: "visual" });
  assert.equal(alone.doc, "abCd Ef");
  assert.equal(alone.vim.mode, "visual");
  assert.equal(alone.show, "«abCd Ef‸");
  assert.equal(alone.steps[0].effect, null);
  const lineAlone = run("«abCd Ef‸", ["J"], { mode: "visual-line" });
  assert.equal(lineAlone.doc, "abCd Ef");
  assert.equal(lineAlone.vim.mode, "visual-line");
  assert.equal(lineAlone.show, "«abCd Ef‸");
  const withNext = run("«abCd Ef‸\nZz\n", ["J"], { mode: "visual" });
  assert.equal(withNext.doc, "abCd Ef Zz\n");
  assert.equal(withNext.vim.mode, "normal");
  assert.equal(run("«abCd Ef‸\nZz\n", ["g", "J"], { mode: "visual" }).doc, "abCd EfZz\n");
  const lineNext = run("«abCd Ef‸\nZz\n", ["J"], { mode: "visual-line" });
  assert.equal(lineNext.doc, "abCd Ef Zz\n");
  assert.equal(lineNext.vim.mode, "normal");
  const part = run("ab«Cd ‸Ef\n\nxy\n", ["D"], { mode: "visual" });
  assert.equal(part.show, "‸xy\n");
  assert.equal(part.vim.register.text, "abCd Ef\n\n");
  const plain = run("al‸pha\nbeta\n", ["J"]);
  assert.equal(plain.doc, "alpha beta\n");
  assert.equal(plain.vim.mode, "normal");
});

test("visual p and P replace the highlight", () => {
  for (const mode of ["visual", "visual-line"]) {
    for (const start of ["«abCd Ef‸", "«abCd\nEfGh‸"]) {
      for (const key of ["p", "P"]) {
        const out = run(start, [key], { vim: withRegister(mode, "QQ") });
        assert.equal(out.doc, "QQ", `${mode} ${key} ${start}`);
        assert.equal(out.vim.mode, "normal", `${mode} ${key} ${start}`);
        assert.equal(out.vim.register.text, "QQ");
      }
    }
  }
  const empty = run("«abCd Ef‸", ["p"], { mode: "visual" });
  assert.equal(empty.doc, "abCd Ef");
  assert.equal(empty.vim.mode, "visual");
  assert.equal(empty.show, "«abCd Ef‸");
  assert.equal(empty.steps[0].effect, null);
  const lineEmpty = run("«abCd\nEfGh‸", ["P"], { mode: "visual-line" });
  assert.equal(lineEmpty.doc, "abCd\nEfGh");
  assert.equal(lineEmpty.vim.mode, "visual-line");
  const normal = run("al‸pha\n", ["p"], { vim: withRegister("normal", "Q") });
  assert.equal(normal.doc, "alpQha\n");
  assert.equal(normal.vim.mode, "normal");
  for (const key of ["S", "R"]) {
    const visual = run("«abCd Ef‸", [key], { mode: "visual" });
    assert.equal(visual.steps[0].match, "none", key);
    assert.equal(visual.doc, "abCd Ef", key);
    assert.equal(visual.vim.mode, "visual", key);
  }
});

test("markdown syntax is a word boundary for edit commands", () => {
  const changed = run("**‸foo**\n", ["c", "w"]);
  assert.equal(changed.doc, "****\n");
  assert.equal(changed.show, "**‸**\n");
  assert.equal(changed.vim.mode, "insert");
  assert.equal(run("**fo‸o**\n", ["c", "w"]).show, "**fo‸**\n");
  assert.equal(run("**‸foo**\n", ["d", "w"]).show, "**‸**\n");
  assert.equal(run("**‸foo**\n", ["d", "w"]).vim.mode, "normal");
  assert.equal(run("**f‸oo**\n", ["d", "i", "w"]).show, "**‸**\n");
  assert.equal(run("**f‸oo**\n", ["d", "a", "w"]).show, "**‸**\n");
  assert.equal(run("**f‸oo bar**\n", ["d", "i", "w"]).doc, "** bar**\n");
  assert.equal(run("**‸foo**\n", ["d", "e"]).show, "**‸**\n");
  assert.equal(run("**fo‸o**\n", ["d", "b"]).show, "**‸o**\n");
  const yanked = run("**‸foo**\n", ["y", "w"]);
  assert.equal(yanked.doc, "**foo**\n");
  assert.equal(yanked.vim.register.text, "foo");
  assert.equal(run("**‸foo**\n", ["g", "U", "w"]).doc, "**FOO**\n");
  assert.equal(run("*‸foo*\n", ["c", "w"]).doc, "**\n");
  assert.equal(run("_‸foo_\n", ["c", "w"]).doc, "__\n");
  assert.equal(run("__‸foo__\n", ["c", "w"]).doc, "____\n");
  assert.equal(run("~~‸foo~~\n", ["c", "w"]).doc, "~~~~\n");
  assert.equal(run("***‸both***\n", ["c", "w"]).doc, "******\n");
  assert.equal(run("`‸a*b`\n", ["c", "w"]).doc, "`*b`\n");
  assert.equal(run("[‸foo](bar)\n", ["c", "w"]).doc, "[](bar)\n");
  assert.equal(run("foo**‸bar**\n", ["c", "w"]).doc, "foo****\n");
  assert.equal(run("# ‸Title\n", ["c", "w"]).doc, "# \n");
  assert.equal(run("> **‸q**\n", ["c", "w"]).doc, "> ****\n");
  assert.equal(run("- ‸item\n", ["c", "w"]).doc, "- \n");
  assert.equal(run("‸2*3\n", ["c", "w"]).doc, "*3\n");
  assert.equal(run("‸foo_bar\n", ["c", "w"]).doc, "\n");
  assert.equal(run("‸don't stop\n", ["c", "w"]).show, "‸'t stop\n");
  assert.equal(run("‸alpha, beta\n", ["c", "w"]).show, "‸, beta\n");
  assert.equal(run("say \\‸*hi\n", ["c", "w"]).doc, "say \\hi\n");
  assert.equal(run("**‸foo** bar\n", ["w"]).show, "**foo‸** bar\n");
  assert.equal(run("**‸foo** bar\n", ["e"]).show, "**fo‸o** bar\n");
  assert.equal(run("(‸foo) bar\n", ["w"]).show, "(foo‸) bar\n");
  assert.equal(run("(‸foo) bar\n", ["W"]).show, "(foo) ‸bar\n");
  assert.equal(run("(fo‸o) bar\n", ["b"]).show, "(‸foo) bar\n");
  assert.equal(run("(fo‸o) bar\n", ["B"]).show, "‸(foo) bar\n");
  assert.equal(run("(‸foo) bar\n", ["e"]).show, "(fo‸o) bar\n");
  assert.equal(run("(‸foo) bar\n", ["E"]).show, "(foo‸) bar\n");
  assert.equal(run("(‸foo) bar\n", ["c", "w"]).show, "(‸) bar\n");
  assert.equal(run("{c1}alp‸ha{/c1} beta\n", ["w"]).show, "{c1}alpha{/c1} ‸beta\n");
  assert.equal(run("{c1}alpha{/c1} ‸beta\n", ["b"]).show, "{c1}‸alpha{/c1} beta\n");
  assert.equal(run("{c1}‸alpha{/c1} beta\n", ["e"]).show, "{c1}alph‸a{/c1} beta\n");
  assert.equal(run("{c1}alp‸ha{/c1} beta\n", ["W"]).show, "{c1}alpha{/c1} ‸beta\n");
  assert.equal(run("**‸foo**\n", ["c", "w"], { raw: true }).doc, "****\n");
  assert.equal(run("```\n**‸nope**\n```\n", ["c", "w"]).doc, "```\n****\n```\n");
  assert.equal(run("**‸foo** bar\n", ["2", "c", "w"]).doc, "** bar\n");
  const again = run("**‸foo** **bar**\n", ["c", "w", "X", "Escape", "f", "b", "."], { type: true });
  assert.equal(again.doc, "**X** **X**\n");
  const visual = run("**f‸oo**\n", ["v", "i", "w"]);
  assert.equal(visual.doc, "**foo**\n");
  assert.equal(visual.show, "**«foo‸**\n");
  assert.equal(visual.vim.mode, "visual");
});

test("cw leaves the punctuation after a word", () => {
  const between = "Before.\n\n‸word. next\n\nAfter.\n";
  assert.equal(run(between, ["c", "w"]).show, "Before.\n\n‸. next\n\nAfter.\n");
  assert.equal(run(between, ["d", "w"]).show, "Before.\n\n‸. next\n\nAfter.\n");
  assert.equal(run(between, ["d", "e"]).show, "Before.\n\n‸. next\n\nAfter.\n");
  assert.equal(run("Before.\n\nwo‸rd. next\n\nAfter.\n", ["c", "w"]).show, "Before.\n\nwo‸. next\n\nAfter.\n");
  assert.equal(run("Before.\n\n‸hello.\n\nAfter.\n", ["c", "w"]).show, "Before.\n\n‸.\n\nAfter.\n");
  assert.equal(run("wor‸d. next\n", ["d", "i", "w"]).show, "‸. next\n");
  assert.equal(run("wor‸d. next\n", ["d", "a", "w"]).show, "‸. next\n");
  assert.equal(run("‸word. next\n", ["c", "W"]).show, "‸ next\n");
  assert.equal(run("‸foo-bar.\n", ["c", "w"]).show, "‸-bar.\n");
  assert.equal(run("‸foo_bar.\n", ["c", "w"]).show, "‸.\n");
  assert.equal(run("(f‸oo) bar\n", ["d", "i", "w"]).show, "(‸) bar\n");
});
