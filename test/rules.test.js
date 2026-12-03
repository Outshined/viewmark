// The edit rules of docs/editing.md as a table. A row is a start text, the
// keys or operations the page sends, and the text the rule expects, written
// with the caret mark of test/vim.test.js: ‸ is the caret and « the anchor of
// a selection. Each row runs twice: through the src/doc.js functions the page
// and the hub share, and through a hub started in this process, which stores
// the bytes. A group's name is the rule's sentence and its number in
// docs/qa/editor-matrix-test-plan.md, so a failure names the rule.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { addComment, backspace, createState, cut, deleteForward, enterBreak, insert, insertLiteral, moveText, redo, selectedSlice, shiftBreak, undo } from "../src/doc.js";
import { startRuleHub } from "./rule-hub.js";

const CARET = "‸";
const ANCHOR = "«";

function marked(text) {
  let doc = "";
  let cursor = null;
  let anchor = null;
  for (const ch of text) {
    if (ch === CARET) cursor = doc.length;
    else if (ch === ANCHOR) anchor = doc.length;
    else doc += ch;
  }
  if (cursor == null) throw new Error(`missing caret in ${JSON.stringify(text)}`);
  return { doc, cursor, anchor: anchor == null ? cursor : anchor };
}

function show(doc, cursor, anchor = cursor) {
  let out = "";
  for (let i = 0; i <= doc.length; i += 1) {
    if (anchor !== cursor && i === anchor) out += ANCHOR;
    if (i === cursor) out += CARET;
    if (i < doc.length) out += doc[i];
  }
  return out;
}

// A thread fence for a comment whose id is c1.
const THREAD = "\n\n```comment c1\n:: 0\n@2026-10-05T16:00:00.000Z writer\nNote.\n```\n";
const HI = "\n\n```comment c1\nhi\n```\n";
const EMPTY_THREAD = "\n\n```comment c1\n\n```\n";
const TABLE = "| a | b |\n| --- | --- |\n| 1 | 2 |\n";

// Enter and Shift+Enter: the page asks enterBreak or shiftBreak for the splice
// and the caret, and sends that as an insert (editor.js emitBreakResult).
function breakStep(state, brk) {
  const base = typeof brk.anchor === "number" ? { ...state, anchor: brk.anchor, cursor: brk.cursor } : state;
  const next = insert(base, brk.text);
  if (!next || next.refused) return next;
  if (typeof brk.caret === "number") return { ...next, cursor: brk.caret, anchor: brk.caret };
  return next;
}

function breakFrame(brk) {
  const frame = { type: "edit", op: "insert", text: brk.text };
  if (typeof brk.anchor === "number") {
    frame.anchor = brk.anchor;
    frame.cursor = brk.cursor;
  }
  if (typeof brk.caret === "number") frame.caret = brk.caret;
  return frame;
}

// The raw view erases one code unit with an insert of nothing (editor.js rawErase).
function rawEraseFrame(anchor, cursor) {
  let from = Math.min(anchor, cursor);
  const to = Math.max(anchor, cursor);
  if (from === to) from -= 1;
  return { type: "edit", op: "insert", text: "", anchor: from, cursor: to, raw: true };
}

// Each step names what the page does, the doc.js call it makes, and the frame it sends.
function stepOf(item) {
  if (item === "Backspace") return { name: item, model: (s) => backspace(s), frame: () => ({ type: "edit", op: "backspace" }) };
  if (item === "Delete") return { name: item, model: (s) => deleteForward(s), frame: () => ({ type: "edit", op: "delete" }) };
  if (item === "Enter") {
    return {
      name: item,
      model: (s) => breakStep(s, enterBreak(s.doc, s.anchor, s.cursor)),
      frame: (doc, anchor, cursor) => breakFrame(enterBreak(doc, anchor, cursor)),
    };
  }
  if (item === "Shift+Enter") {
    return {
      name: item,
      model: (s) => breakStep(s, shiftBreak(s.doc, s.anchor, s.cursor)),
      frame: (doc, anchor, cursor) => breakFrame(shiftBreak(doc, anchor, cursor)),
    };
  }
  if (item === "Ctrl+Z") return { name: item, model: (s) => undo(s), frame: () => ({ type: "undo" }) };
  if (item === "Ctrl+Shift+Z") return { name: item, model: (s) => redo(s), frame: () => ({ type: "redo" }) };
  if (item === "raw Backspace") return { name: item, model: (s) => backspace(s, true), frame: (doc, anchor, cursor) => rawEraseFrame(anchor, cursor) };
  if (item === "Add comment") {
    return {
      name: item,
      model: (s) => {
        const added = addComment(s.doc, s.anchor, s.cursor);
        if (!added) return null;
        return createState(added.doc, added.cursor, Number.isInteger(added.anchor) ? added.anchor : added.cursor);
      },
      frame: () => ({ type: "edit", op: "comment.add" }),
    };
  }
  if (typeof item.type === "string") {
    return { name: `type ${JSON.stringify(item.type)}`, model: (s) => insert(s, item.type), frame: () => ({ type: "edit", op: "insert", text: item.type }) };
  }
  if (typeof item.paste === "string") {
    return { name: `paste ${JSON.stringify(item.paste)}`, model: (s) => insert(s, item.paste, true), frame: () => ({ type: "edit", op: "insert", text: item.paste, paste: true }) };
  }
  if (typeof item.raw === "string") {
    return {
      name: `raw type ${JSON.stringify(item.raw)}`,
      model: (s) => insert(s, item.raw, false, true) ?? insertLiteral(s, item.raw),
      frame: () => ({ type: "edit", op: "insert", text: item.raw, raw: true }),
    };
  }
  if (typeof item.exact === "string") {
    return { name: `exact ${JSON.stringify(item.exact)}`, model: (s) => insert(s, item.exact, false, false, true), frame: () => ({ type: "edit", op: "insert", text: item.exact, exact: true }) };
  }
  if (Number.isInteger(item.drop)) {
    return { name: `drop at ${item.drop}`, model: (s) => moveText(s, item.drop), frame: () => ({ type: "edit", op: "move", dest: item.drop }) };
  }
  if (typeof item.cut === "string") {
    // Ctrl+X copies selectedSlice and sends a delete of the selection.
    return {
      name: "Ctrl+X",
      clip: item.cut,
      model: (s) => cut(s).state,
      frame: () => ({ type: "edit", op: "delete" }),
    };
  }
  throw new Error(`unknown step ${JSON.stringify(item)}`);
}

function stepsOf(row) {
  const list = Array.isArray(row[1]) ? row[1] : [row[1]];
  return list.map(stepOf);
}

function label(row) {
  const steps = stepsOf(row).map((step) => step.name).join(", ");
  const note = row[3] ? `${row[3]}: ` : "";
  return `${note}${JSON.stringify(row[0])} ${steps}`;
}

// null as the expectation means the edit is refused: doc.js returns no state
// and the hub answers an error, and the text stays.
function runModel(row) {
  const start = marked(row[0]);
  let state = createState(start.doc, start.cursor, start.anchor);
  const misses = [];
  for (const step of stepsOf(row)) {
    if (step.clip !== undefined && selectedSlice(state) !== step.clip) {
      misses.push(`the clipboard holds ${JSON.stringify(selectedSlice(state))}, not ${JSON.stringify(step.clip)}`);
    }
    const next = step.model(state);
    if (next == null || next.refused) return { shown: null, misses };
    state = next;
  }
  return { shown: show(state.doc, state.cursor, state.anchor), misses };
}

let hub = null;

before(async () => {
  hub = await startRuleHub();
});

after(async () => {
  if (hub) await hub.close();
});

async function runHub(row) {
  const start = marked(row[0]);
  const frames = stepsOf(row).map((step) => step.frame);
  const result = await hub.run(start.doc, start.anchor, start.cursor, frames);
  const last = result.answers[result.answers.length - 1];
  const refused = typeof last === "string" && last.startsWith("error");
  return { shown: refused ? null : show(result.doc, result.cursor, result.anchor), stored: result.doc, last };
}

const RULES = [];

// options.answer names the hub's answer to the last step.
function rule(name, rows, options = {}) {
  RULES.push({ name, rows, answer: options.answer || null });
}

rule("An operation that leaves the text unchanged is answered with noop, and undo and redo on an empty stack use the same answer (editing.md, An edit always gets an answer)", [
  ["‸ab", "Backspace", "‸ab", "T-backspace"],
  ["ab‸", "Delete", "ab‸", "T-delete"],
  ["one\n‸", "Delete", "one\n‸", "EF.17"],
  ["‸ab", "Ctrl+Z", "‸ab"],
  ["a‸b", [{ type: "X" }, "Ctrl+Z", "Ctrl+Shift+Z", "Ctrl+Shift+Z"], "aX‸b"],
  ["a‸b", [{ type: "X" }, "Ctrl+Z", { type: "Y" }, "Ctrl+Shift+Z"], "aY‸b"],
  ["«alpha‸ beta\n", { drop: 3 }, "«alpha‸ beta\n"],
], { answer: "noop" });

rule("A typed character goes in at the caret, and the caret follows it. A selection is replaced by it (R10)", [
  ["a‸b", { type: "X" }, "aX‸b", "T-insert-undo-redo"],
  ["ab«cde‸f", { type: "X" }, "abX‸f"],
  ["a‸b", { type: "\n" }, "a\n‸b"],
  ["he‸llo\n\n", { type: "X" }, "heX‸llo\n\n"],
  ["- a\n‸# Next\n", { type: "Q" }, "- a\nQ‸# Next\n"],
  ["```js\nlet x‸", { type: "y" }, "```js\nlet xy‸", "EN.fu.1"],
  ["```js\nlet x‸", { type: "\n" }, "```js\nlet x\n‸", "EN.fu.1"],
]);

rule("The first character typed on an empty line directly under a paragraph, an item, or a quote, or at the start of a rule or a fence directly under one, starts its own block: a character, or a paste that does not already start with a newline, writes one newline first (R11, D2; editing.md marks these sentences not approved)", [
  ["hello\n‸", { type: "Q" }, "hello\n\nQ‸", "EF.1"],
  ["hello\r\n‸", { type: "Q" }, "hello\r\n\r\nQ‸"],
  ["- a\n‸", { type: "Q" }, "- a\n\nQ‸"],
  ["1. a\n‸", { type: "Q" }, "1. a\n\nQ‸"],
  ["> a\n‸", { type: "Q" }, "> a\n\nQ‸"],
  ["> said\nmore\n‸", { type: "Q" }, "> said\nmore\n\nQ‸"],
  ["alpha\nbeta\n‸", { type: "Q" }, "alpha\nbeta\n\nQ‸"],
  ["one\n‸", ["Delete", { type: "Q" }], "one\n\nQ‸", "EF.17"],
  ["hello\n‸", { paste: "a\nb" }, "hello\n\na\nb‸"],
  ["hello\n‸", { type: "- a" }, "hello\n\n- a‸"],
  // Open question for the owner: editing.md marks the newline-first sentences of
  // R11 as the implementer's, not approved. The page writes no newline before a
  // pasted list item under a paragraph, and these rows keep that until the owner decides.
  ["hello\n‸", { paste: "- a" }, "hello\n- a‸", "a pasted list item under a paragraph writes no newline first (R11 newline-first sentences not approved)"],
  ["hello\n‸\n", { paste: "- a" }, "hello\n- a‸\n", "a pasted list item under a paragraph writes no newline first (R11 newline-first sentences not approved)"],
  ["hello\n‸\n", { type: "world" }, "hello\n\nworld‸\n"],
  ["hello\n‸\n", { type: "a\nb" }, "hello\n\na\nb‸\n"],
  ["hello\r\n‸\r\n", { type: "a\r\nb" }, "hello\r\n\r\na\r\nb‸\r\n"],
  ["one\n‸\ntwo\n", { type: "a\nb" }, "one\n\na\nb‸\ntwo\n"],
  ["hello\n‸---\n", { type: "x" }, "hello\n\nx‸---\n"],
  ["x\n‸```mermaid\nA-->B\n```\ntwo\n", { type: "Q" }, "x\n\nQ‸```mermaid\nA-->B\n```\ntwo\n"],
  ["x\r\n‸```mermaid\r\nA-->B\r\n```\r\ntwo\r\n", { type: "Q" }, "x\r\n\r\nQ‸```mermaid\r\nA-->B\r\n```\r\ntwo\r\n"],
]);

rule("A paste that starts with a newline does not gain another (R11)", [
  ["hello\n‸\n", { type: "\nZ" }, "hello\n\nZ‸\n"],
]);

rule("A continuation line of a wrapped paragraph, item, or quote stays in that block, so text typed or pasted there writes no newline first (R11)", [
  ["alpha\n‸beta\n", { type: "x" }, "alpha\nx‸beta\n"],
  ["- item\n‸more\n", { type: "X" }, "- item\nX‸more\n"],
  ["1. item\n‸more\n", { type: "X" }, "1. item\nX‸more\n"],
  ["> said\n‸more\n", { type: "X" }, "> said\nX‸more\n"],
  ["> said\n‸more\n", { type: "a\nb" }, "> said\na\nb‸more\n"],
  ["- item\n‸more\n", { type: "a\nb" }, "- item\na\nb‸more\n"],
]);

rule("A line the block above does not join takes the first character with no newline first (R11, R27)", [
  ["# Title\n‸", { type: "Q" }, "# Title\nQ‸"],
  ["```\ncode\n‸", { type: "Q" }, "```\ncode\nQ‸"],
  ["```\r\ncode\r\n‸", { type: "Q" }, "```\r\ncode\r\nQ‸"],
  ["```\ncode\n```\n‸", { type: "Q" }, "```\ncode\n```\nQ‸"],
  ["‸", { type: "Q" }, "Q‸"],
  ["hello\n\n‸", { type: "Q" }, "hello\n\nQ‸"],
  ["# T\n‸```js\nlet x\n```\n", { type: "Q" }, "# T\nQ‸```js\nlet x\n```\n"],
  ["```js\n‸let x\n", { type: "Q" }, "```js\nQ‸let x\n"],
  ["```js\nlet x\n‸", { type: "Q" }, "```js\nlet x\nQ‸", "EN.fu.1"],
]);

rule("A line after a hard break belongs to the block above, so text typed there is not given a newline first (R26, D28)", [
  ["hello\\\n‸", { type: "Q" }, "hello\\\nQ‸"],
  ["red  \n‸", { type: "Q" }, "red  \nQ‸"],
  ["hello\\\n‸\n", { type: "x" }, "hello\\\nx‸\n"],
  ["- alpha\\\n‸\n", { type: "x" }, "- alpha\\\nx‸\n"],
  ["red  \n‸\n", { type: "x" }, "red  \nx‸\n"],
  ["hello\\\r\n‸\r\n", { type: "x" }, "hello\\\r\nx‸\r\n"],
]);

rule("List items pasted on the empty line under a list join that list, with no newline first (R11)", [
  ["- a\n- b\n‸\n", { paste: "- a\n- b" }, "- a\n- b\n- a\n- b‸\n", "CB.5"],
  ["- a\r\n- b\r\n‸\r\n", { paste: "- a\r\n- b" }, "- a\r\n- b\r\n- a\r\n- b‸\r\n"],
  ["- a\n‸", { paste: "- b" }, "- a\n- b‸"],
  ["- a\n- b\n‸\n", { type: "x" }, "- a\n- b\n\nx‸\n"],
  ["- a\n- b\n‸\n", { type: "- a\n- b" }, "- a\n- b\n\n- a\n- b‸\n"],
  ["- a\n- b\n‸\n", { paste: "a\nb" }, "- a\n- b\n\na\nb‸\n"],
]);

rule("A linewise put names its bytes, and opens its own line with no newline first (R115)", [
  ["  alpha\n‸", { exact: "  alpha\n" }, "  alpha\n  alpha\n‸"],
]);

rule("Raw draws every byte, and the hub stores a key typed in raw as typed (R107)", [
  ["hello\n‸", { raw: "Q" }, "hello\nQ‸"],
  ["hello\nw‸\n", "raw Backspace", "hello\n‸\n"],
]);

rule("A \\r\\n file is drawn and edited as if each \\r\\n were one newline, and every newline written into it is \\r\\n (R5, D18)", [
  ["one‸\r\ntwo\r\n", "Enter", "one\r\n\r\n‸two\r\n", "CR.2"],
  ["one\r\n\r\n‸\r\n\r\ntwo\r\n", { type: "x" }, "one\r\n\r\nx‸\r\n\r\ntwo\r\n", "CR.4"],
  ["one\n‸\ntwo\n", { type: "a\r\nb" }, "one\n\na\nb‸\ntwo\n"],
  ["one\r\n‸\r\ntwo\r\n", "Backspace", "one‸\r\ntwo\r\n"],
  ["one\r\n\r\n‸two\r\n", "Backspace", "one‸two\r\n", "CR.1b"],
  ["one‸\r\ntwo\r\n", "Delete", "one‸two\r\n", "CR.5"],
  ["one‸\r\n\r\ntwo\r\n", "Delete", "one‸two\r\n", "CR.6"],
  ["ab\r‸\ncd", "Delete", "ab‸cd"],
  ["hello\r\nw‸\r\n", "Backspace", "hello ‸\r\n"],
  ["hello\r\nw\r‸\n", "Backspace", "hello ‸\r\n"],
  ["hello‸\r\n", "Enter", "hello\r\n\r\n‸\r\n"],
  ["hello‸\r\n", ["Enter", "Backspace"], "hello‸\r\n", "EB.p.1"],
]);

rule("On a list item, Enter starts a new item with the same marker, and the text after the caret moves to it. An ordered number goes up by one, and later items at that level are renumbered (R20, D4)", [
  ["1. alpha‸\n", "Enter", "1. alpha\n2. ‸\n", "EN.ol.1"],
  ["1. alpha‸\n2. beta\n", "Enter", "1. alpha\n2. ‸\n3. beta\n", "EN.ol.4"],
  ["1. alpha‸\n2. beta\n3. gamma\n", "Enter", "1. alpha\n2. ‸\n3. beta\n4. gamma\n"],
  ["1. alpha‸\n  1. child\n2. beta\n", "Enter", "1. alpha\n2. ‸\n  1. child\n3. beta\n"],
  ["1. alpha‸\n\n2. beta\n", "Enter", "1. alpha\n2. ‸\n\n2. beta\n"],
  ["9. alpha‸\n10. beta\n", "Enter", "9. alpha\n10. ‸\n11. beta\n"],
  ["- item‸\n", "Enter", "- item\n- ‸\n"],
  ["- a‸", "Enter", "- a\n- ‸"],
  ["- a\ncont‸\n", "Enter", "- a\ncont\n- ‸\n"],
  ["> - alpha‸", "Enter", "> - alpha\n> - ‸"],
]);

rule("On a quote line, Enter starts a new line with > (R21)", [
  ["> alpha‸\n", "Enter", "> alpha\n> ‸\n", "EN.q.1"],
  ["> al‸pha\n", "Enter", "> al\n> ‸pha\n", "EN.q.2"],
  ["> alpha‸\n> beta\n", "Enter", "> alpha\n> ‸\n> beta\n", "EN.q.6"],
  ["> alpha\nbe‸ta\n", "Enter", "> alpha\nbe\n> ‸ta\n", "EN.qc.1"],
  ["> alpha\nbeta‸\n", "Enter", "> alpha\nbeta\n> ‸\n", "EN.qc.2"],
  ["> alpha\nbeta‸", "Enter", "> alpha\nbeta\n> ‸"],
]);

rule("Enter on an empty item leaves the list, and Enter on an empty > line leaves the quote (R22)", [
  ["1. alpha\n2. ‸\n", "Enter", "1. alpha\n\n‸\n", "EN.ol.5"],
  ["> alpha\n> ‸\n", "Enter", "> alpha\n\n‸\n", "EN.q.4"],
  ["> ‸\n", "Enter", "‸\n", "EN.q.5"],
  ["- a\n- ‸", "Enter", "- a\n\n‸"],
]);

rule("Inside a paragraph's text, Enter splits the paragraph in two, with one blank line between them, and the caret starts the second (R23)", [
  ["he‸llo\n", "Enter", "he\n\n‸llo\n", "EN.p.1"],
  ["> alpha\n\nbe‸ta\n", "Enter", "> alpha\n\nbe\n\n‸ta\n"],
]);

rule("Where a single newline would join the caret's line to a paragraph, an item, or a quote, Enter writes a blank line between them (R24, D1)", [
  ["hello‸\n", "Enter", "hello\n\n‸\n", "EN.p.2"],
  ["hello‸", "Enter", "hello\n\n‸", "EN.p.3"],
  ["hello‸\n\nworld\n", "Enter", "hello\n\n‸\n\nworld\n", "EN.p.5"],
  ["# Title‸\nmore\n", "Enter", "# Title\n‸\n\nmore\n", "EN.h.3"],
  ["one\n‸\ntwo\n", "Enter", "one\n\n‸\n\ntwo\n"],
  ["alpha‸\nbeta\n", "Enter", "alpha\n\n‸beta\n", "EN.sp.1"],
]);

rule("Enter at the start of a block's text moves the block down one line, and the caret stays before the same character (R25, D3)", [
  ["‸1. alpha\n2. beta\n", "Enter", "\n‸1. alpha\n2. beta\n"],
  ["> ‸alpha\n", "Enter", "> \n> ‸alpha\n", "EN.q.3"],
]);

rule("Shift+Enter writes a hard break inside the block, so the text after the caret starts a new line in the same block. The caret goes to the start of that text: after the new line's > in a quote, and after the indent in an item (R26, D28)", [
  ["> alpha‸\n> beta\n", "Shift+Enter", "> alpha\\\n> ‸beta\n", "SE.q.2"],
  ["- alpha‸\n  beta\n", "Shift+Enter", "- alpha\\\n  ‸beta\n", "SE.li.2"],
  ["alpha‸\nbeta\n", "Shift+Enter", "alpha\\\n‸beta\n", "SE.p.2"],
  ["1. alpha‸\n   beta\n", "Shift+Enter", "1. alpha\\\n   ‸beta\n"],
  ["10. alpha‸\n    beta\n", "Shift+Enter", "10. alpha\\\n    ‸beta\n"],
  ["  - alpha‸\n    beta\n", "Shift+Enter", "  - alpha\\\n    ‸beta\n"],
  ["\t- alpha‸\n\t  beta\n", "Shift+Enter", "\t- alpha\\\n\t  ‸beta\n"],
  ["- [ ] alpha‸\n  more\n", "Shift+Enter", "- [ ] alpha\\\n  ‸more\n"],
  ["> - alpha‸\nBeta\n", "Shift+Enter", "> - alpha\\\n‸Beta\n"],
  ["> - alpha‸\n>   beta\n", "Shift+Enter", "> - alpha\\\n>   ‸beta\n"],
  ["> alpha‸\nbeta\n", "Shift+Enter", "> alpha\\\n‸beta\n"],
  ["> alpha\nbeta‸\n> gamma\n", "Shift+Enter", "> alpha\nbeta\\\n> ‸gamma\n"],
  ["- alpha\n  beta‸\n  gamma\n", "Shift+Enter", "- alpha\n  beta\\\n  ‸gamma\n"],
  ["- alpha‸\n    beta\n", "Shift+Enter", "- alpha\\\n  ‸  beta\n"],
  ["> al‸pha\n> beta\n", "Shift+Enter", "> al\\\n> ‸pha\n> beta\n"],
  ["- al‸pha\n  beta\n", "Shift+Enter", "- al\\\n‸pha\n  beta\n"],
  ["> alpha‸\n> beta\n> gamma\n", "Shift+Enter", "> alpha\\\n> ‸beta\n> gamma\n"],
]);

rule("In a fence, Enter writes one newline (R27)", [
  ["```js\nlet x‸", "Enter", "```js\nlet x\n‸", "EN.fu.1"],
]);

rule("Enter with a selection deletes the selection first (R29)", [
  ["al«pha be‸ta\n", "Enter", "al\n\n‸ta\n", "EN.sel.1"],
  ["- al«ph‸a\n", "Enter", "- al\n- ‸a\n", "EN.sel.2"],
]);

rule("On an empty line, Backspace removes the line, and the caret goes to the end of the line above, before its hidden trailing markers. At the start of the file it does nothing (R30, D16, D17)", [
  ["one\n‸\ntwo\n", "Backspace", "one‸\ntwo\n"],
  ["one\n‸\ntwo", "Backspace", "one‸\ntwo"],
  ["Title\n‸\n", "Backspace", "Title‸\n"],
  ["‸\nBody", "Backspace", "‸\nBody"],
  ["red  \n‸\ntwo\n", "Backspace", "red‸  \ntwo\n", "BG.hbe-p"],
  ["red\\\n‸\ntwo\n", "Backspace", "red‸\\\ntwo\n", "BG.bse-p"],
  ["- a\n‸\nnext\n", "Backspace", "- a‸\nnext\n"],
]);

rule("Otherwise Backspace deletes the one character before the caret. A newline drawn as a space is such a character (R31)", [
  ["aX‸b", "Backspace", "a‸b", "T-backspace"],
  ["hel‸lo\n", "Backspace", "he‸lo\n"],
  ["- ab‸\n", "Backspace", "- a‸\n"],
  ["> ab‸\n", "Backspace", "> a‸\n"],
  ["hello\n‸world", "Backspace", "hello‸world", "BS.sp.1"],
  ["hello‸\nworld", "Backspace", "hell‸\nworld"],
  ["one\n\n\n‸two\n", "Backspace", "one\n\n‸two\n"],
  ["hello\nwo‸\n", "Backspace", "hello\nw‸\n"],
  ["hello\nw‸orld\n", "Backspace", "hello\n‸orld\n"],
  ["hello\n‸w\n", "Backspace", "hello‸w\n"],
  ["Before.\n\nhello\n‸w\n\nAfter.\n", "Backspace", "Before.\n\nhello‸w\n\nAfter.\n"],
  ["hello w‸\n", "Backspace", "hello ‸\n"],
  ["hello\n\nw‸\n", "Backspace", "hello\n\n‸\n"],
  ["hello  \nw‸\n", "Backspace", "hello  \n‸\n"],
  ["hello\\\nw‸\n", "Backspace", "hello\\\n‸\n"],
  ["# hello\nw‸\n", "Backspace", "# hello\n‸\n"],
  ["    hello\n    w‸\n", "Backspace", "    hello\n    ‸\n"],
  ["hello\n\nQ‸", "Backspace", "hello\n\n‸"],
  ["x\n\nQ‸```mermaid\nA-->B\n```\ntwo\n", "Backspace", "x\n\n‸```mermaid\nA-->B\n```\ntwo\n"],
]);

rule("Backspace of the only character on a line that a newline joins leaves the newline as a space (R31)", [
  ["hello\nw‸\n", "Backspace", "hello ‸\n"],
  ["hello\nw‸\n", ["Backspace", { type: "x" }], "hello x‸\n"],
  ["hello\nw‸", "Backspace", "hello ‸"],
  ["hello\nw‸", ["Backspace", { type: "x" }], "hello x‸"],
  ["alpha\nbeta\nw‸\n", "Backspace", "alpha\nbeta ‸\n"],
  ["hello\nw‸\n\nnext\n", "Backspace", "hello ‸\n\nnext\n"],
  ["Before.\n\nhello\nw‸\n\nAfter.\n", ["Backspace", { type: "x" }], "Before.\n\nhello x‸\n\nAfter.\n"],
  ["- hello\nw‸\n", "Backspace", "- hello ‸\n"],
  ["> hello\nw‸\n", "Backspace", "> hello ‸\n"],
  ["1. hello\nw‸\n", "Backspace", "1. hello ‸\n"],
  ["- [ ] hello\nw‸\n", "Backspace", "- [ ] hello ‸\n"],
]);

rule("After spaces typed at the end of a line, the caret stays after them, and Backspace deletes one character at a time (R31, D17)", [
  ["Before.\n\nhello‸\n\nAfter.\n", [{ type: "." }, { type: " " }, { type: " " }, { type: "w" }, "Backspace"], "Before.\n\nhello.  ‸\n\nAfter.\n"],
  ["Before.\n\nhello‸\n\nAfter.\n", [{ type: "." }, { type: " " }, { type: " " }, { type: "w" }, "Backspace", "Backspace"], "Before.\n\nhello. ‸\n\nAfter.\n"],
  ["Before.\n\nhello‸\n\nAfter.\n", [{ type: "." }, { type: " " }, { type: " " }, { type: "w" }, "Backspace", "Backspace", "Backspace"], "Before.\n\nhello.‸\n\nAfter.\n"],
  ["Before.\n\nhello‸\n\nAfter.\n", [{ type: " " }, { type: " " }, { type: " " }, "Backspace"], "Before.\n\nhello  ‸\n\nAfter.\n"],
  ["Before.\n\nhello‸\n\nAfter.\n", [{ type: " " }, { type: " " }, { type: " " }, "Backspace", "Backspace"], "Before.\n\nhello ‸\n\nAfter.\n"],
]);

rule("A line drawn empty, such as a line of spaces or a line holding a tab, is empty for Backspace and Delete, which remove the whole line (D16, R30, R40)", [
  ["one\n\n‸ \n\ntwo\n", "Backspace", "one\n‸\n\ntwo\n", "BG.ws.1"],
  ["one\n\n ‸\n\ntwo\n", "Backspace", "one\n‸\n\ntwo\n"],
  ["one\n\n‸ \n\ntwo\n", "Delete", "one\n‸\n\ntwo\n"],
  ["one\n\n ‸\n\ntwo\n", "Delete", "one\n‸\n\ntwo\n"],
  ["one\n\n‸\t\n\ntwo\n", "Backspace", "one\n‸\n\ntwo\n", "BG.ws.2"],
  ["one\n\n\t‸\n\ntwo\n", "Backspace", "one\n‸\n\ntwo\n"],
  ["one\n\n‸\t\n\ntwo\n", "Delete", "one\n‸\n\ntwo\n"],
  ["one\n\n\t‸\n\ntwo\n", "Delete", "one\n‸\n\ntwo\n"],
]);

rule("A caret does not sit inside a hidden marker: an edit inside hard-break spaces leaves the caret before them (D17)", [
  ["red  ‸ \n", "Backspace", "red‸  \n"],
]);

rule("Directly after a list, task, or quote marker, Backspace removes the marker (R32, D5)", [
  ["hello\n> ‸", "Backspace", "hello\n‸"],
]);

rule("After a hard break, Backspace deletes the newline and the hidden trailing spaces or backslash with it, so the two lines join with nothing between them (R33)", [
  ["red  \n‸blue\n", "Backspace", "red‸blue\n", "BS.hb.1"],
  ["red\\\n‸blue\n", "Backspace", "red‸blue\n", "BS.hb.2"],
]);

rule("A selection that covers exactly a table or an image deletes it whole. A caret at a table's end is inside the open table, and Backspace in an open table or on a raw image line deletes one source character (R34, D14)", [
  [TABLE.slice(0, 33) + CARET + "\n", "Backspace", "| a | b |\n| --- | --- |\n| 1 | 2 ‸\n"],
  [`${ANCHOR}${TABLE.slice(0, 33)}${CARET}\n`, "Backspace", "‸\n"],
  ["x«![a](b)‸y", "Backspace", "x‸y"],
  ["![alt](sample.svg)‸", "Backspace", "![alt](sample.svg‸"],
  ["| a ‸| b |\n| --- | --- |\n| 1 | 2 |\n", "Backspace", "| a‸| b |\n| --- | --- |\n| 1 | 2 |\n"],
  [`${TABLE}‸\n`, ["Backspace", "Backspace"], "| a | b |\n| --- | --- |\n| 1 | 2 ‸\n", "BS.tb.1"],
]);

rule("Backspace does the same thing at a place, whether the caret moved around or not. It is not an undo of Enter: on the empty line Enter leaves under a paragraph, Backspace removes that line and the blank line above it (R18, D34, not approved)", [
  ["hello‸\n", ["Enter", "Backspace"], "hello‸\n", "EB.p.1"],
  ["one\n\n‸\n", "Backspace", "one‸\n", "EB.p.7"],
  ["hello‸\n", ["Enter", "Backspace", "Backspace"], "hell‸\n", "EB.p.2"],
  ["he‸llo\n", ["Enter", "Backspace"], "he‸llo\n", "EB.p.3"],
  ["he‸llo\n", ["Enter", "Backspace", "Backspace"], "h‸llo\n", "EB.p.4"],
  ["hello‸\n", ["Enter", { type: "x" }, "Backspace", "Backspace"], "hello‸\n", "EB.p.6"],
  ["hello‸\n\nworld\n", ["Enter", "Backspace"], "hello‸\n\nworld\n"],
  ["hello‸", ["Enter", "Backspace"], "hello‸", "EF.3"],
  ["hello\n\n‸", "Backspace", "hello‸", "BG.p-eof2"],
  ["hello‸", ["Enter", "Backspace", "Backspace"], "hell‸", "EF.4"],
  ["- a‸", ["Enter", "Enter", "Backspace"], "- a‸", "EF.9"],
  ["- a\n\n‸", "Backspace", "- a‸"],
  ["- a‸\n", ["Enter", "Enter", "Backspace"], "- a‸\n"],
  ["one\n\n‸\ntwo\n", "Backspace", "one‸\n\ntwo\n", "BG.p-bl3"],
  ["> alpha\nbeta‸\n", ["Enter", "Backspace"], "> alpha\nbeta‸\n", "EB.qc.1"],
  ["> alpha\nbeta\n> ‸\n", "Backspace", "> alpha\nbeta‸\n"],
  ["> alpha\nbeta‸", ["Enter", "Backspace"], "> alpha\nbeta‸"],
]);

rule("After Enter on an item or a quote line, Backspace removes one marker, as it does there anyway (R18, R32, D5)", [
  ["- item‸\n", ["Enter", "Backspace"], "- item\n‸\n", "EB.li.1"],
  ["1. alpha‸\n", ["Enter", "Backspace"], "1. alpha\n‸\n", "EB.ol.1"],
  ["> quote‸\n", ["Enter", "Backspace"], "> quote\n‸\n", "EB.q.1"],
  ["- a\ncont‸\n", ["Enter", "Backspace"], "- a\ncont\n‸\n"],
]);

rule("At the start of a paragraph directly under another paragraph, Backspace joins the two with no space, and Delete at the end of the first paragraph does the same. Spaces at the end of the first paragraph are not seen, so they go too (R18, R33, D34, not approved)", [
  ["he\n\n‸llo", "Backspace", "he‸llo", "BS.pad.1"],
  ["one\n\n‸two", "Backspace", "one‸two"],
  ["one\n\n‸two\n", "Backspace", "one‸two\n", "BS.p.3"],
  ["hello\n\n‸ world\n", "Backspace", "hello‸ world\n"],
  ["red  \n\n‸blue", "Backspace", "red‸blue", "BS.pad.2"],
  ["red  \n\n‸blue\n", "Backspace", "red‸blue\n"],
  ["red\\\n\n‸blue\n", "Backspace", "red‸blue\n"],
  // Open question for the owner: D34 is QA's reading, not approved, and the cells
  // BS.pad.2 and DL.pad.2 cover two spaces only. A single trailing space stays
  // until the owner decides.
  ["red \n\n‸blue\n", "Backspace", "red ‸blue\n", "a single trailing space is kept when two paragraphs join (D34 not approved)"],
  ["he‸\n\nllo", "Delete", "he‸llo", "DL.pad.1"],
  ["one‸\n\ntwo\n", "Delete", "one‸two\n", "DL.p.3"],
  ["red‸  \n\nblue", "Delete", "red‸blue", "DL.pad.2"],
  ["red  ‸\n\nblue\n", "Delete", "red‸blue\n"],
  ["red‸\\\n\nblue\n", "Delete", "red‸blue\n"],
  ["red ‸\n\nblue\n", "Delete", "red ‸blue\n", "a single trailing space is kept when two paragraphs join (D34 not approved)"],
]);

rule("Typing replaces a selection, and Backspace and Delete delete it (R90)", [
  ["ab«cde‸f", "Backspace", "ab‸f", "BS.sel.1"],
  ["ab‸cde«f", "Delete", "ab‸f"],
]);

rule("Cut puts the selected source on the clipboard as plain text and deletes the selection (R91)", [
  ["ab«cde‸f", { cut: "cde" }, "ab‸f"],
]);

rule("Ctrl+Z undoes one step and puts the caret back where it was. Ctrl+Shift+Z redoes it (R92, D33)", [
  ["a‸b", [{ type: "X" }, "Ctrl+Z"], "a‸b", "T-insert-undo-redo"],
  ["a‸b", [{ type: "X" }, "Ctrl+Z", "Ctrl+Shift+Z"], "aX‸b"],
  ["a‸b", [{ type: "X" }, "Ctrl+Z", { type: "Y" }], "aY‸b"],
  ["ab«cde‸f", [{ type: "X" }, "Ctrl+Z"], "ab«cde‸f"],
]);

rule("Emptying a comment's text removes the comment and its thread (R36)", [
  ["A {c1}x‸{/c1} B" + HI, "Backspace", "A ‸ B\n\n", "BS.cm.1"],
  ["A {c1}x‸{/c1} B" + HI, ["Backspace", "Ctrl+Z"], "A {c1}x‸{/c1} B" + HI],
  ["A {c1}‸x{/c1} B" + HI, "Delete", "A ‸ B\n\n"],
  ["A {c1}x‸{/c1} B" + HI + "after\n", "Backspace", "A ‸ B\n\nafter\n"],
  ["A {c1}«xy‸{/c1} B" + HI, { type: "" }, "A ‸ B\n\n"],
  ["A {c1}«xy‸{/c1} B" + HI, [{ type: "" }, "Ctrl+Z"], "A {c1}«xy‸{/c1} B" + HI],
  ["A {c1}xy‸{/c1} B" + HI, "Backspace", "A {c1}x‸{/c1} B" + HI],
]);

rule("A comment marker is never cut, and the caret never rests inside one. Backspace and Delete act on the character beyond the marker (R37, D6)", [
  ["See {c1}‸this{/c1} now." + THREAD, "Backspace", "See{c1}‸this{/c1} now." + THREAD, "BS.cm.2"],
  ["See {c1}this{/c1}‸ now." + THREAD, "Backspace", "See {c1}thi{/c1}‸ now." + THREAD, "BS.cm.4"],
  ["See {c1}this‸{/c1} now." + THREAD, "Delete", "See {c1}this‸{/c1}now." + THREAD, "DL.cm.2"],
]);

rule("A selection delete that takes one marker of a comment keeps the comment on what is left of its text (R39, D6)", [
  ["«See {c1}th‸is{/c1} now." + THREAD, "Backspace", "‸{c1}is{/c1} now." + THREAD, "SX.10"],
]);

rule("On an empty line, Delete removes that line, and the caret stays before the next line's text (R40, D31)", [
  ["‸\ntwo\n", "Delete", "‸two\n", "DL.bl.2"],
  ["‸\nBody", "Delete", "‸Body"],
  ["one\n‸\ntwo", "Delete", "one\n‸two"],
  ["- a\n‸\n# Next\n", "Delete", "- a\n‸# Next\n", "DL.bl.3"],
  ["# Title\n‸\n- a\n", "Delete", "# Title\n‸- a\n", "DL.bl.4"],
  ["one\n‸\ntwo\n", "Delete", "one\n‸two\n"],
  ["- a\n‸\n\nnext\n", "Delete", "- a\n‸\nnext\n"],
  ["Title\n‸\n", "Delete", "Title‸\n"],
]);

rule("Where removing an empty line would merge blocks, as in - a, an empty line, and next, the file needs that blank line, and Delete leaves it (R40, D31, not approved)", [
  ["- a\n‸\nnext\n", "Delete", "- a\n‸\nnext\n"],
  ["> a\n‸\nnext\n", "Delete", "> a\n‸\nnext\n"],
  ["1. a\n‸\nnext\n", "Delete", "1. a\n‸\nnext\n"],
  ["> - a\n‸\nnext\n", "Delete", "> - a\n‸\nnext\n"],
  ["- a\nmore\n‸\nnext\n", "Delete", "- a\nmore\n‸\nnext\n"],
  ["* a\n‸\nnext\n", "Delete", "* a\n‸\nnext\n"],
  ["- [ ] a\n‸\nnext\n", "Delete", "- [ ] a\n‸\nnext\n"],
  ["+ a\n‸\nnext\n", "Delete", "+ a\n‸\nnext\n"],
], { answer: "noop" });

rule("Otherwise Delete removes the one character after the caret (R41)", [
  ["a‸Xb", "Delete", "a‸b", "T-delete"],
  ["hello\n‸world", "Delete", "hello\n‸orld"],
  ["hello‸\nworld", "Delete", "hello‸world", "DL.sp.1"],
]);

rule("When only hidden hard-break markers lie between the caret and the newline, Delete removes the newline and the markers (R42, D15, D35)", [
  ["red‸  \nblue\n", "Delete", "red‸blue\n", "DL.hb.1"],
  ["red‸\\\nblue\n", "Delete", "red‸blue\n", "DL.hb.2"],
]);

rule("Dragging selected text moves it, as one edit (R88, D20)", [
  ["«alpha‸ beta\n", { drop: 10 }, " betaalpha‸\n"],
  ["«alpha‸ beta\n", [{ drop: 10 }, "Ctrl+Z"], "«alpha‸ beta\n"],
  ["alpha «beta‸\n", { drop: 0 }, "beta‸alpha \n"],
]);

rule("A comment wraps the selection in an opening and a closing marker that share an id, and appends a fence for its thread. The id is c and the smallest positive integer not already used (ARCHITECTURE, Comments)", [
  ["hello «fox‸\n", "Add comment", "hello {c1}‸fox{/c1}" + EMPTY_THREAD],
  ["hello ‸fox«\n", "Add comment", "hello {c1}‸fox{/c1}" + EMPTY_THREAD],
  ["hello «fox‸", "Add comment", "hello {c1}‸fox{/c1}" + EMPTY_THREAD],
  ["hello {c1}«fo‸x{/c1}" + EMPTY_THREAD, "Add comment", "hello {c1}{c2}‸fo{/c2}x{/c1}" + EMPTY_THREAD + "\n```comment c2\n\n```\n"],
  ["«hell‸o {c1}fox{/c1}" + EMPTY_THREAD, "Add comment", "{c2}‸hell{/c2}o {c1}fox{/c1}" + EMPTY_THREAD + "\n```comment c2\n\n```\n"],
  ["«a‸ {c1}b{/c1} c {c3}d{/c3}\n", "Add comment", "{c2}‸a{/c2} {c1}b{/c1} c {c3}d{/c3}\n\n```comment c2\n\n```\n"],
  ["«hello‸ {c1} there\n", "Add comment", "{c2}‸hello{/c2} {c1} there\n\n```comment c2\n\n```\n"],
  ["«hello‸\n\n```comment c1\n\n```\n", "Add comment", "{c2}‸hello{/c2}\n\n```comment c1\n\n```\n\n```comment c2\n\n```\n"],
  ["| «a‸ | b |\n| --- | --- |\n| 1 | 2 |\n", "Add comment", "| {c1}‸a{/c1} | b |\n| --- | --- |\n| 1 | 2 |" + EMPTY_THREAD],
]);

rule("A comment needs a selection, and a range that overlaps a fence or a table, or splits a comment, is refused (AGENTS.md, Editing documents)", [
  ["hello ‸fox\n", "Add comment", null],
  ["```python\nx\n«`‸``\n", "Add comment", null],
  ["```m«erma‸id\nA-->B\n```\n", "Add comment", null],
  ["hello {c1}f«ox{/c1}\n\n‸```comment c1\n\n```\n", "Add comment", null],
]);

function mismatch(row, got) {
  return `${label(row)}\n    expected ${JSON.stringify(row[2])}\n    got      ${JSON.stringify(got)}`;
}

for (const group of RULES) {
  test(group.name, async (t) => {
    await t.test("doc.js", () => {
      const misses = [];
      for (const row of group.rows) {
        const result = runModel(row);
        for (const miss of result.misses) misses.push(`${label(row)}\n    ${miss}`);
        if (result.shown !== row[2]) misses.push(mismatch(row, result.shown));
      }
      if (misses.length > 0) assert.fail(`${misses.length} of ${group.rows.length} rows differ\n  ${misses.join("\n  ")}`);
    });
    await t.test("hub", async () => {
      const misses = [];
      for (const row of group.rows) {
        const result = await runHub(row);
        if (result.shown !== row[2]) misses.push(mismatch(row, result.shown));
        if (row[2] === null && result.stored !== marked(row[0]).doc) misses.push(`${label(row)}\n    a refused edit stored ${JSON.stringify(result.stored)}`);
        if (group.answer && result.last !== group.answer) misses.push(`${label(row)}\n    the hub answered ${result.last}, not ${group.answer}`);
      }
      if (misses.length > 0) assert.fail(`${misses.length} of ${group.rows.length} rows differ\n  ${misses.join("\n  ")}`);
    });
  });
}
