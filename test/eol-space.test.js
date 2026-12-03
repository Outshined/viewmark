// Spaces at the end of a paragraph, drawn while the caret is after them. The
// typing and Backspace that leave these documents are rows of test/rules.test.js
// under R31 and D17.
import test from "node:test";
import assert from "node:assert/strict";
import { plan } from "../src/doc.js";

function shown(doc, cursor) {
  const planned = plan(doc, cursor, true);
  return (planned.lines || [])
    .filter((line) => line && line.type === "line" && !line.empty && !line.hr)
    .map((line) => (line.runs || []).map((run) => run.text).join(""));
}

test("spaces at the end of a paragraph stay drawn while the caret is after them (D17)", () => {
  for (const tail of ["hello.  ", "hello  "]) {
    const doc = `Before.\n\n${tail}\n\nAfter.\n`;
    const caret = doc.indexOf(tail) + tail.length;
    assert.deepEqual(shown(doc, caret), ["Before.", tail, "After."], tail);
  }
});
