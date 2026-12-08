import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commentThreads, plan } from "../src/doc.js";
import { vimKey, vimMatchStarts, vimSubmit } from "../src/vim.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function marked(text) {
  let doc = "";
  let cursor = null;
  let anchor = null;
  for (const ch of text) {
    if (ch === "‸") cursor = doc.length;
    else if (ch === "«") anchor = doc.length;
    else doc += ch;
  }
  return { doc, cursor, anchor: anchor == null ? cursor : anchor };
}

// Press keys from a marked start, where ‸ is the caret and « the visual anchor.
// Splices and caret moves are applied so the next key sees them.
function press(start, keys, mode = "normal") {
  let { doc, cursor, anchor } = marked(start);
  let vim = {
    mode,
    input: { prefixRepeat: "", operator: null, motionRepeat: "", motion: null, keyBuffer: "" },
    register: { text: "", linewise: false },
    search: null,
    find: null,
    column: null,
    once: false,
  };
  const steps = [];
  for (const item of keys) {
    const key = { ctrl: false, meta: false, alt: false, shift: false, ...(typeof item === "string" ? { key: item } : item) };
    const result = vimKey({ key, vim, doc, anchor, cursor, raw: false, layout: null });
    steps.push(result);
    vim = result.vim;
    const effect = result.effect;
    if (effect && effect.type === "splice") {
      doc = doc.slice(0, effect.from) + effect.text + doc.slice(effect.to);
      cursor = effect.caret;
      anchor = effect.caret;
    } else if (effect && effect.type === "caret") {
      cursor = effect.cursor;
      anchor = effect.anchor;
    }
  }
  return { doc, cursor, anchor, vim, steps, effect: steps.length ? steps[steps.length - 1].effect : null };
}

const COMMENTED = "See {c1}m‸ine{/c1} now.";

// Each rule is a vim key departure from stock vim that every copy of the vim
// keys states. check runs the keys through src/vim.js and fails when the code
// does not do what the sentence says. page names a rule the page applies, which
// src/vim.js does not see. stale lists older sentences that contradict the rule.
const RULES = [
  { says: "The page menu item Vim keys is off until it is checked.", page: true },
  { says: "stores it as `viewmark.vim`", page: true },
  {
    says: "A vim line in the formatted view is a rendered block.",
    check() {
      const down = press("al‸pha\nbeta\n\ngamma\n", ["j"]);
      assert.equal(down.cursor, "alpha\nbeta\n\n".length + 2);
    },
  },
  {
    says: "`gc` comments the highlight.",
    stale: ["there is no command that comments a motion"],
    check() {
      assert.equal(press("«alp‸ha", ["g", "c"], "visual").effect.type, "comment-add");
    },
  },
  {
    says: "In visual or visual line, `gc` on a highlight that is not already a comment adds one and opens an empty note.",
    check() {
      for (const mode of ["visual", "visual-line"]) {
        const out = press("«alp‸ha", ["g", "c"], mode);
        assert.equal(out.effect.type, "comment-add", mode);
        assert.equal(out.doc, "alpha", mode);
      }
    },
  },
  { says: "The mode stays visual or visual line until Ctrl-Enter or Command-Enter saves the note and returns to normal.", page: true },
  { says: "A refused range, such as a highlight that is only a list marker, writes nothing and leaves the highlight.", page: true },
  {
    says: "`gc` with the caret on an existing comment makes that thread current",
    stale: ["`gc` in normal does nothing"],
    check() {
      const out = press(COMMENTED, ["g", "c"]);
      assert.deepEqual(out.effect, { type: "comment-current", id: "c1" });
      assert.equal(out.vim.mode, "normal");
    },
  },
  {
    says: "when the highlight is already inside that comment",
    check() {
      const out = press("See {c1}«mi‸ne{/c1} now.", ["g", "c"], "visual");
      assert.deepEqual(out.effect, { type: "comment-current", id: "c1" });
    },
  },
  { says: "Then `r` replies, `R` resolves or reopens for the author of the first note, `X` deletes for that author, `Y` copies the link, and `i` opens the earliest note this session authored.", page: true },
  { says: "Escape deselects the thread, discards an unsaved reply or revision, and normal navigation resumes.", page: true },
  {
    says: "Normal `gc` off a comment does nothing.",
    check() {
      const out = press("alp‸ha", ["g", "c"]);
      assert.equal(out.effect, null);
      assert.equal(out.doc, "alpha");
      assert.equal(out.vim.mode, "normal");
    },
  },
  {
    says: "In visual or visual line, `gs` opens a suggestion for the highlight, as the Suggest button does. `gs` elsewhere does nothing.",
    check() {
      assert.equal(press("«alp‸ha", ["g", "s"], "visual").effect.type, "suggestion-add");
      assert.equal(press("«alp‸ha", ["g", "s"], "visual-line").effect.type, "suggestion-add");
      const out = press("alp‸ha", ["g", "s"]);
      assert.equal(out.effect, null);
      assert.equal(out.doc, "alpha");
    },
  },
  {
    says: "`c` is still change.",
    check() {
      const out = press("al‸pha beta\n", ["c", "w"]);
      assert.equal(out.doc, "al beta\n");
      assert.equal(out.vim.mode, "insert");
    },
  },
  {
    says: "In visual line, `R` still changes the highlighted lines.",
    check() {
      const out = press("alpha\n\nbe‸ta\n\ngamma\n", ["V", "R"]);
      assert.equal(out.doc, "alpha\n\n\n\ngamma\n");
      assert.equal(out.vim.mode, "insert");
    },
  },
  { says: "While a thread is current, `R` resolves or reopens for the first note's author instead.", page: true },
  {
    says: "Elsewhere `R` is not replace mode.",
    stale: ["and elsewhere `R` changes nothing"],
    check() {
      const out = press("al‸pha beta\n", ["R", "d", "w"]);
      assert.equal(out.steps[0].effect, null);
      assert.equal(out.vim.mode, "normal");
      assert.equal(out.doc, "albeta\n");
    },
  },
  {
    says: "In visual line, `R` and `S` change the highlighted lines.",
    check() {
      for (const key of ["R", "S"]) {
        const out = press("alpha\n\nbe‸ta\n\ngamma\n", ["V", key]);
        assert.equal(out.doc, "alpha\n\n\n\ngamma\n", key);
        assert.equal(out.vim.mode, "insert", key);
      }
    },
  },
  {
    says: "`y` and `p` use one unnamed register, which is not the clipboard.",
    check() {
      const out = press("‸alpha\n", ["y", "y", "p"]);
      assert.deepEqual(out.vim.register, { text: "alpha\n", linewise: true });
      assert.equal(out.doc, "alpha\n\nalpha\n");
      assert.equal(out.steps.some((step) => step.effect && /clipboard/.test(step.effect.type)), false);
    },
  },
  {
    says: "Ctrl-V pastes the clipboard.",
    check() {
      // The page pastes. src/vim.js leaves the key to it in every mode.
      for (const mode of ["normal", "visual", "insert"]) {
        const step = press("«al‸pha\n", [{ key: "v", ctrl: true }], mode).steps[0];
        assert.equal(step.consumed, false, mode);
        assert.equal(step.effect, null, mode);
      }
    },
  },
  {
    says: "Search text is literal.",
    check() {
      assert.deepEqual(vimMatchStarts("abc a.c\n", "a.c", false), [4]);
    },
  },
  { says: "`/` and `?` remember earlier patterns for the life of the page.", page: true },
  { says: "That history is page memory.", page: true },
  { says: "It is not stored in the document and it is not sent to the hub.", page: true },
  { says: "Up-arrow recalls the previous pattern.", page: true },
  { says: "Down-arrow walks back to the draft.", page: true },
  { says: "Matches are painted while the pattern is typed and after Enter.", page: true, stale: ["the hits are not drawn"] },
  {
    says: "`:noh` clears that paint and leaves the pattern, so `n` still repeats.",
    check() {
      const found = press("‸alpha beta\n", []);
      const searched = vimSubmit({ line: "beta", kind: "search", forward: true, vim: found.vim, doc: found.doc, cursor: 0, anchor: 0 });
      const cleared = vimSubmit({ line: "noh", kind: "ex", vim: searched.vim, doc: found.doc, cursor: 6, anchor: 6 });
      assert.equal(cleared.effect.type, "nohlsearch");
      assert.equal(cleared.vim.search.pattern, "beta");
    },
  },
  {
    says: "There is no visual-block mode.",
    check() {
      const out = press("al‸pha\n", [{ key: "v", ctrl: true }]);
      assert.equal(out.vim.mode, "normal");
    },
  },
  {
    says: "`.` in normal repeats the last change at the caret, and a count typed before `.` replaces the count stored on that change.",
    stale: ["`.` does not repeat a change."],
    check() {
      const out = press("‸abcdef\n", ["2", "x", "3", "."]);
      assert.equal(out.effect.type, "repeat");
      assert.equal(out.effect.count, 3);
    },
  },
  {
    says: "In normal, `U` changes nothing.",
    check() {
      const out = press("al‸pha beta\n", ["d", "w", "U"]);
      assert.equal(out.effect, null);
      assert.equal(out.doc, "albeta\n");
    },
  },
  {
    says: "A change that starts or ends inside a fence or a table writes nothing. A deletion that holds each fence or table it meets is one edit. Any other change that meets a fence and also meets text outside it writes nothing. A change that holds a whole table is one edit.",
    check() {
      const fence = "Above.\n\n```js\none\ntwo\n```\n\nAfter.\n";
      const across = press("Above.\n\n```js\no‸ne\ntwo\n```\n\nAfter.\n", ["v", "j", "j", "j", "d"]);
      assert.equal(across.doc, fence);
      assert.equal(across.effect, null);
      const held = press(`‸${fence}`, ["d", "G"]);
      assert.equal(held.doc, "");
      assert.equal(held.steps.filter((step) => step.effect && step.effect.type === "splice").length, 1);
    },
  },
];

function fenceCount(text) {
  return text.split("\n").filter((line) => line.startsWith("```")).length;
}

async function read(rel) {
  return fs.readFile(path.join(root, rel), "utf8");
}

// Every copy states every rule, and none keeps a sentence that contradicts one.
function assertRules(rel, text) {
  for (const rule of RULES) {
    assert.ok(text.includes(rule.says), `${rel} is missing ${JSON.stringify(rule.says)}`);
    for (const stale of rule.stale || []) {
      assert.equal(text.includes(stale), false, `${rel} still says ${JSON.stringify(stale)}`);
    }
  }
}

function assertHeadingTight(rel, text, heading) {
  const lines = text.split("\n");
  const at = lines.indexOf(heading);
  assert.ok(at >= 0, `${rel} has no ${heading}`);
  assert.notEqual(lines[at + 1], "", `${rel} puts a blank line under ${heading}`);
}

test("src/vim.js does what each documented vim key rule says", async (t) => {
  for (const rule of RULES.filter((item) => item.check)) {
    await t.test(rule.says, () => rule.check());
  }
});

test("starter docs, project docs, and the README state the same vim key rules", async () => {
  const readme = await read("README.md");
  const welcome = await read("samples/welcome.md");
  const seed = await read("samples/tickets/seedmark.md");
  const editing = await read("samples/editing.md");
  const architecture = await read("samples/ARCHITECTURE.md");
  const agents = await read("AGENTS.md");

  for (const [rel, text] of [
    ["README.md", readme],
    ["samples/welcome.md", welcome],
    ["samples/tickets/seedmark.md", seed],
    ["samples/editing.md", editing],
  ]) {
    assertRules(rel, text);
    assert.equal(fenceCount(text) % 2, 0, `${rel} has an open fence`);
    assert.ok(plan(text).blocks.length > 0, `${rel} does not plan`);
  }

  assertRules("docs/editing.md", await read("docs/editing.md"));
  const repeat = RULES.find((rule) => rule.says.startsWith("`.` in normal repeats"));
  for (const rel of ["docs/qa/editor-matrix-test-plan.md", "samples/qa/editor-matrix-test-plan.md"]) {
    const text = await read(rel);
    assert.ok(text.includes(repeat.says), `${rel} repeat`);
    for (const stale of repeat.stale) assert.equal(text.includes(stale), false, `${rel} stale repeat`);
  }

  assert.ok(readme.includes("## Vim keys"), "README heading");
  assert.equal(readme.split("\n")[readme.split("\n").indexOf("## Vim keys") + 1], "");
  assertHeadingTight("samples/welcome.md", welcome, "## Vim keys");
  assertHeadingTight("samples/tickets/seedmark.md", seed, "## Vim keys");
  assertHeadingTight("samples/editing.md", editing, "### Vim keys");
  assert.ok(seed.includes("A ticket body uses these same keys."), "seedmark ticket sentence");

  assert.equal(commentThreads(welcome).map((item) => item.id).join(","), "c1");
  assert.equal(commentThreads(seed).length, 0);
  assert.equal(
    commentThreads(editing).map((item) => item.id).join(","),
    "c1,c2,c3,c4,c5,c6,c7,c8,c9,c10,c11,c12,c13,c14,c15,c16,c17",
  );

  assertHeadingTight("samples/ARCHITECTURE.md", architecture, "### Vim keys");
  for (const fact of [
    "The page menu item Vim keys is off until it is checked.",
    "`viewmark.vim`",
    "`src/vim.js`",
    "`gc` comments the highlight.",
    "`gc` on an existing comment makes that thread current.",
    "A vim line in the formatted view is a rendered block.",
    "`y` and `p` use one unnamed register, which is not the clipboard.",
    "Ctrl-V pastes the clipboard.",
    "Search text is literal, and the hits are painted.",
    "`:noh` clears that paint.",
    "editing.md",
  ]) {
    assert.ok(architecture.includes(fact), `ARCHITECTURE.md is missing ${JSON.stringify(fact)}`);
  }
  assert.equal(architecture.includes("the hits are not drawn"), false, "ARCHITECTURE.md still says the hits are not drawn");
  assert.equal(commentThreads(architecture).map((item) => item.id).join(","), "c1");
  assert.equal(fenceCount(architecture) % 2, 0);
  assert.ok(plan(architecture).blocks.length > 0);

  assert.ok(agents.includes("`src/vim.js`"), "AGENTS.md does not name vim.js");
  assert.ok(agents.includes("`gc` comments the highlight."), "AGENTS.md does not cover gc");
  assert.ok(agents.includes("`gc` on an existing comment makes that thread current."), "AGENTS.md does not cover gc on a comment");
});
