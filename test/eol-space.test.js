import test from "node:test";
import assert from "node:assert/strict";
import { createState, insert, backspace, plan } from "../src/doc.js";

function type(state, chars) {
  let next = state;
  for (const ch of chars) next = insert(next, ch);
  return next;
}

function shown(doc, cursor) {
  const planned = plan(doc, cursor, true);
  return (planned.lines || [])
    .filter((line) => line && line.type === "line" && !line.empty && !line.hr)
    .map((line) => (line.runs || []).map((run) => run.text).join(""));
}

test("backspace of a letter typed after two spaces at the end of a line deletes only that letter", () => {
  const doc = "Before.\n\nhello\n\nAfter.\n";
  const at = doc.indexOf("hello") + "hello".length;
  let state = type(createState(doc, at), ".  w");
  state = backspace(state);
  assert.equal(state.doc, "Before.\n\nhello.  \n\nAfter.\n");
  const tail = state.doc.indexOf("hello.  ") + "hello.  ".length;
  assert.equal(state.cursor, tail);
  assert.equal(state.anchor, tail);
  assert.deepEqual(shown(state.doc, state.cursor), ["Before.", "hello.  ", "After."]);
  state = backspace(state);
  assert.equal(state.doc, "Before.\n\nhello. \n\nAfter.\n");
  assert.equal(state.cursor, "Before.\n\nhello. ".length);
  state = backspace(state);
  assert.equal(state.doc, "Before.\n\nhello.\n\nAfter.\n");
  assert.equal(state.cursor, "Before.\n\nhello.".length);
});

test("backspace of the third space typed at the end of a line leaves the other two", () => {
  const doc = "Before.\n\nhello\n\nAfter.\n";
  const at = doc.indexOf("hello") + "hello".length;
  let state = type(createState(doc, at), "   ");
  state = backspace(state);
  assert.equal(state.doc, "Before.\n\nhello  \n\nAfter.\n");
  const tail = state.doc.indexOf("hello  ") + "hello  ".length;
  assert.equal(state.cursor, tail);
  assert.equal(state.anchor, tail);
  assert.deepEqual(shown(state.doc, state.cursor), ["Before.", "hello  ", "After."]);
  state = backspace(state);
  assert.equal(state.doc, "Before.\n\nhello \n\nAfter.\n");
  assert.equal(state.cursor, "Before.\n\nhello ".length);
});
