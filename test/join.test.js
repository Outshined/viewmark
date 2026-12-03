// How a line is drawn against the block above it. The edits that write these
// documents are rows of test/rules.test.js under R11.
import test from "node:test";
import assert from "node:assert/strict";
import { plan } from "../src/doc.js";

// Plans a document marked with ‸ at the caret.
function drawn(marked) {
  const cursor = marked.indexOf("‸");
  return plan(marked.replace("‸", ""), cursor);
}

function prose(marked) {
  return drawn(marked).blocks.filter((block) => !block.empty);
}

test("a line after a blank under a paragraph is drawn as a block of its own (R11)", () => {
  const typed = drawn("hello\n\nworld‸\n");
  assert.notEqual(typed.blocks.find((block) => block.text.includes("hello")), typed.blocks.find((block) => block.text.includes("world")));

  for (const marked of ["hello\n\na\nb‸\n", "hello\r\n\r\na\r\nb‸\r\n"]) {
    const doc = marked.replace("‸", "");
    const blocks = drawn(marked).blocks;
    const hello = blocks.find((block) => block.text.includes("hello"));
    const pasted = blocks.find((block) => block.start === doc.indexOf("a"));
    assert.notEqual(hello, pasted, marked);
  }

  const gap = "one\n\na\nb‸\ntwo\n";
  const blocks = drawn(gap).blocks;
  const one = blocks.find((block) => block.text.includes("one"));
  const pasted = blocks.find((block) => block.start === gap.indexOf("a"));
  assert.notEqual(one, pasted);
  assert.equal(one.text.includes("a"), false);
});

test("a continuation line, and a line after a hard break, is drawn in the block above, on a line of its own while that block is raw (R1, R11, R26)", () => {
  const raw = prose("alpha\nx‸beta\n");
  assert.equal(raw.length, 1);
  assert.deepEqual(raw[0].parts.map((part) => (part.type === "break" ? "\n" : part.text)), ["alpha", "\n", "xbeta"]);
  const rendered = prose("‸\n\nalpha\nxbeta\n");
  assert.deepEqual(rendered.map((block) => block.text), ["alpha xbeta"]);
  for (const [marked, above, below] of [
    ["- item\nX‸more\n", "item", "Xmore"],
    ["> said\nX‸more\n", "said", "Xmore"],
    ["> said\na\nb‸more\n", "said", "a"],
    ["- item\na\nb‸more\n", "item", "a"],
    ["hello\\\nx‸\n", "hello", "x"],
    ["- alpha\\\nx‸\n", "alpha", "x"],
    ["hello\\\nQ‸", "hello", "Q"],
  ]) {
    const blocks = prose(marked);
    assert.equal(blocks.length, 1, marked);
    assert.equal(blocks[0].text.includes(above), true, marked);
    assert.equal(blocks[0].text.includes(below), true, marked);
  }
});

test("a line that opens with text before a heading marker is drawn apart from the block above", () => {
  const typed = prose("- a\nQ‸# Next\n");
  assert.equal(typed.length, 2);
  assert.equal(typed[0].text.includes("Q"), false);
  assert.equal(typed[1].text.startsWith("Q# Next"), true);

  const word = prose("‸- a\nHello# Next\n");
  assert.equal(word.length, 2);
  assert.equal(word[0].text.includes("Hello"), false);
  assert.equal(word[1].text.includes("Hello# Next"), true);

  const under = prose("‸one\nQ# Next\n");
  assert.equal(under.length, 2);
  assert.equal(under[0].text.includes("Q"), false);
});
