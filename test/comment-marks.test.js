import test from "node:test";
import assert from "node:assert/strict";
import {
  addComment,
  commentDragPreview,
  commentRangeReason,
  moveCommentMarker,
  plan,
} from "../src/doc.js";

// Ticket ytbrpsuq: a comment's tags never change how a line is drawn.

function drawn(doc) {
  return plan(doc, -1).blocks.map((block) => `${block.type}:${(block.classes || []).join(" ")}`);
}

function withThread(body) {
  return `${body}\n\`\`\`comment c1\n\n\`\`\`\n`;
}

// The stored prose with the tags and no fence, checked against the blocks the
// document drew before the comment.
function marked(doc, anchor, cursor) {
  const added = addComment(doc, anchor, cursor);
  assert.ok(added, JSON.stringify([doc, anchor, cursor]));
  const change = added.changes[0];
  const prose = doc.slice(0, change.from) + change.inserted + doc.slice(change.to);
  assert.equal(added.doc, withThread(prose));
  assert.deepEqual(drawn(prose), drawn(doc), JSON.stringify(prose));
  assert.equal(commentRangeReason(doc, anchor, cursor), null);
  return prose;
}

test("a comment that ends at or in the next list marker stays in its own item", () => {
  const doc = "- a\n- b\n- c\n";
  const c = doc.indexOf("- c");
  const want = "- a\n- {c1}b{/c1}\n- c\n";
  assert.equal(marked(doc, 6, c), want);
  assert.equal(marked(doc, 6, c + 1), want);
  assert.equal(marked(doc, 6, c + 2), want);
  assert.equal(marked(doc, c + 2, 6), want);
  assert.equal(marked(doc, doc.indexOf("- b") + 1, 7), want);
  assert.equal(marked("1. one\n2. two\n", 3, 10), "1. {c1}one{/c1}\n2. two\n");
});

test("a comment that starts or ends on an empty line leaves the line empty", () => {
  const doc = "# T\n\npara\n";
  const blank = doc.indexOf("\n\n") + 1;
  assert.equal(marked(doc, blank, doc.indexOf("ra")), "# T\n\n{c1}pa{/c1}ra\n");
  assert.equal(marked(doc, 2, blank), "# {c1}T{/c1}\n\npara\n");
  assert.equal(marked(doc, 2, blank + 1), "# {c1}T{/c1}\n\npara\n");
  assert.equal(marked("para\n\nnext\n", 0, 5), "{c1}para{/c1}\n\nnext\n");
  assert.equal(marked("para\n  \nnext\n", 5, 12), "para\n  \n{c1}next{/c1}\n");
});

test("a comment never puts a tag at the start of a heading or in its hashes", () => {
  const doc = "intro\n# T\n";
  const heading = doc.indexOf("# T");
  assert.equal(marked(doc, heading, doc.length - 1), "intro\n# {c1}T{/c1}\n");
  assert.equal(marked(doc, heading + 1, doc.length - 1), "intro\n# {c1}T{/c1}\n");
  assert.equal(marked(doc, 0, heading), "{c1}intro{/c1}\n# T\n");
  assert.equal(marked(doc, 0, heading + 1), "{c1}intro{/c1}\n# T\n");
  assert.equal(marked("# T #\n", 0, 5), "# {c1}T{/c1} #\n");
});

test("a comment never puts a tag on a setext underline or a thematic break", () => {
  const doc = "Title\n---\nnext\n";
  const under = doc.indexOf("---");
  const next = doc.indexOf("next");
  assert.equal(marked(doc, under + 3, next + 2), "Title\n---\n{c1}ne{/c1}xt\n");
  assert.equal(marked(doc, under, next + 2), "Title\n---\n{c1}ne{/c1}xt\n");
  assert.equal(marked(doc, 0, under + 3), "{c1}Title{/c1}\n---\nnext\n");
  assert.equal(marked("Title\n===\nnext\n", 0, 9), "{c1}Title{/c1}\n===\nnext\n");
  const rule = "a\n\n***\n\nb\n";
  assert.equal(marked(rule, rule.indexOf("***"), rule.length - 1), "a\n\n***\n\n{c1}b{/c1}\n");
  assert.equal(marked(rule, 0, rule.indexOf("***") + 3), "{c1}a{/c1}\n\n***\n\nb\n");
});

test("a comment stays out of a task box and a quote marker", () => {
  const tasks = "- [ ] a\n- [x] b\n";
  assert.equal(marked(tasks, 0, 7), "- [ ] {c1}a{/c1}\n- [x] b\n");
  assert.equal(marked(tasks, 3, 7), "- [ ] {c1}a{/c1}\n- [x] b\n");
  assert.equal(marked(tasks, 6, tasks.indexOf("[x]") + 1), "- [ ] {c1}a{/c1}\n- [x] b\n");
  const quote = "> a\n> b\n";
  assert.equal(marked(quote, 2, 5), "> {c1}a{/c1}\n> b\n");
  assert.equal(marked(quote, 0, 3), "> {c1}a{/c1}\n> b\n");
  assert.equal(marked("> a\n>\n> b\n", 2, 6), "> {c1}a{/c1}\n>\n> b\n");
});

test("a comment next to a fence keeps the fence's opener and closer", () => {
  const after = "```js\nx\n```\nafter\n";
  assert.equal(marked(after, after.indexOf("\nafter"), after.indexOf("er")), "```js\nx\n```\n{c1}aft{/c1}er\n");
  const before = "before\n```js\nx\n```\n";
  assert.equal(marked(before, 0, before.indexOf("```")), "{c1}before{/c1}\n```js\nx\n```\n");
});

test("a range with no text left once its tags move is refused with no reason", () => {
  for (const [doc, from, to] of [
    ["- a\n- b\n", 3, 6],
    ["# T\n\n\npara\n", 4, 5],
    ["a\n\n---\n", 2, 6],
    ["- [ ] \nb\n", 0, 6],
  ]) {
    assert.equal(addComment(doc, from, to), null, JSON.stringify(doc));
    assert.equal(commentRangeReason(doc, from, to), null, JSON.stringify(doc));
  }
});

test("a comment shrinks past a line that is only a picture and past an alert's [!NOTE] line", () => {
  const image = "![a](b.png)\nx\n";
  assert.equal(marked(image, 0, image.length - 1), "![a](b.png)\n{c1}x{/c1}\n");
  const after = "x\n![a](b.png)\n";
  assert.equal(marked(after, 0, after.length - 1), "{c1}x{/c1}\n![a](b.png)\n");
  const item = "1. ![a](b.png)\n2. text\n";
  assert.equal(marked(item, 3, item.length - 1), "1. ![a](b.png)\n2. {c1}text{/c1}\n");
  const heading = "# ![a](b.png)\nbody\n";
  assert.equal(marked(heading, 0, heading.length - 1), "# ![a](b.png)\n{c1}body{/c1}\n");
  const quoted = "> ![a](b.png)\n> body\n";
  assert.equal(marked(quoted, 2, quoted.length - 1), "> ![a](b.png)\n> {c1}body{/c1}\n");
  const alert = "> [!NOTE]\n> body\n";
  assert.equal(marked(alert, 2, alert.length - 1), "> [!NOTE]\n> {c1}body{/c1}\n");
  assert.equal(marked(alert, 0, alert.length - 1), "> [!NOTE]\n> {c1}body{/c1}\n");
  // A range that only passes over a picture keeps it inside.
  const across = "text\n\n![a](b.png)\n\nmore\n";
  assert.equal(marked(across, 0, across.length - 1), "{c1}text\n\n![a](b.png)\n\nmore{/c1}\n");
  // A range that is only a picture has nothing left. A picture takes a pin comment.
  const only = "![a](b.png)\n";
  assert.equal(addComment(only, 0, only.length - 1), null);
  assert.equal(commentRangeReason(only, 0, only.length - 1), null);
});

test("a comment whose tags would still change a block is refused with a reason", () => {
  // A delimiter row with no header is not a table, and a tag inside it changes how it is drawn.
  const stray = "|---|---|\n---\n";
  assert.equal(addComment(stray, 0, 1), null);
  assert.equal(commentRangeReason(stray, 0, 1), "changes how a block is drawn");
});

const THREAD = "\n```comment c1\n\n```\n";

function dragged(prose, edge, offset) {
  const doc = prose + THREAD;
  const shift = commentDragPreview(doc, "c1", edge, offset);
  const move = moveCommentMarker(doc, "c1", edge, offset);
  if (!shift) {
    assert.equal(move, null);
    return null;
  }
  assert.deepEqual(shift.move, move);
  assert.equal(shift.preview.endsWith(THREAD), true);
  const next = shift.preview.slice(0, -THREAD.length);
  const bare = (text) => text.replace(/\{\/?c1\}/g, "");
  assert.equal(bare(next), bare(prose));
  assert.deepEqual(drawn(next), drawn(bare(prose)), JSON.stringify(next));
  for (let i = 0; i < doc.length; i += 1) {
    assert.equal(shift.previewToStored(shift.storedToPreview(i)), i, `byte ${i}`);
  }
  return next;
}

test("a dragged comment handle lands where addComment would put a tag", () => {
  const items = "- {c1}a{/c1}\n- b\n- c\n";
  const c = items.indexOf("- c");
  for (const at of [c, c + 1, c + 2]) {
    assert.equal(dragged(items, "end", at), "- {c1}a\n- b{/c1}\n- c\n", `end at ${at}`);
  }
  const blank = "{c1}one{/c1} two\n\nthree\n";
  assert.equal(dragged(blank, "end", blank.indexOf("\n\n") + 1), "{c1}one two{/c1}\n\nthree\n");
  const heading = "# Title\nsome {c1}text{/c1}\n";
  assert.equal(dragged(heading, "start", 0), "# {c1}Title\nsome text{/c1}\n");
  assert.equal(dragged(heading, "start", 1), "# {c1}Title\nsome text{/c1}\n");
  const rule = "a\n\n---\n\nb {c1}c{/c1}\n";
  assert.equal(dragged(rule, "start", rule.indexOf("---")), "a\n\n---\n\n{c1}b c{/c1}\n");
  const task = "- [ ] task {c1}x{/c1}\n";
  assert.equal(dragged(task, "start", 3), "- [ ] {c1}task x{/c1}\n");
  const image = "![a](b.png)\nsome {c1}text{/c1}\n";
  assert.equal(dragged(image, "start", 0), "![a](b.png)\n{c1}some text{/c1}\n");
});

test("a dragged comment handle with nowhere to land writes nothing", () => {
  // The tag would stay where it is.
  assert.equal(dragged("a\n\n{c1}b{/c1}\n", "start", 2), null);
  assert.equal(dragged("{c1}a{/c1}\n\nb\n", "end", "{c1}a{/c1}\n".length), null);
  // A picture line has no place for a tag, and the next line with text is where the tag already is.
  assert.equal(dragged("![a](b.png)\n{c1}some{/c1} text\n", "start", 0), null);
});
