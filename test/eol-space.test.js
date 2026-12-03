// Spaces at the end of a paragraph, drawn while the caret is in that paragraph.
// The typing and Backspace that leave these documents are rows of
// test/rules.test.js under R1 and R31.
import test from "node:test";
import assert from "node:assert/strict";
import { plan } from "../src/doc.js";

function shown(doc, cursor) {
  const planned = plan(doc, cursor);
  return (planned.lines || [])
    .filter((line) => line && line.type === "line" && !line.empty && !line.hr)
    .map((line) => (line.runs || []).map((run) => run.text).join(""));
}

test("spaces at the end of a paragraph are drawn while the caret is after them (R1)", () => {
  for (const tail of ["hello.  ", "hello  "]) {
    const doc = `Before.\n\n${tail}\n\nAfter.\n`;
    const caret = doc.indexOf(tail) + tail.length;
    assert.deepEqual(shown(doc, caret), ["Before.", tail, "After."], tail);
  }
});
