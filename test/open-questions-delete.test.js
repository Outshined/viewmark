import test from "node:test";
import assert from "node:assert/strict";
import { vimKey } from "../src/vim.js";
import { commentStorageReason, commentThreads, createState, insert, plan } from "../src/doc.js";
import {
  KEPT_IDS,
  LAST_HEADING,
  SKILLS_HEADING,
  TABLE_HEADER,
  TRAILING_IDS,
  openQuestionsExample,
} from "./fixtures/open-questions-example.js";

function visualDelete(doc, anchor, cursor, opts = {}) {
  return vimKey({
    key: { key: "d", ctrl: false, meta: false, alt: false, shift: false },
    vim: {
      mode: opts.mode || "visual",
      input: { prefixRepeat: "", operator: null, motionRepeat: "", motion: null, keyBuffer: "" },
      register: { text: "OLD", linewise: false },
      search: null,
      find: null,
      column: null,
      once: false,
    },
    doc,
    anchor,
    cursor,
    raw: opts.raw === true,
    layout: null,
  });
}

function apply(doc, effect) {
  if (!effect || effect.type !== "splice") return doc;
  return doc.slice(0, effect.from) + effect.text + doc.slice(effect.to);
}

function threadsOf(doc, mark) {
  return commentThreads(doc).filter((thread) => thread.body.includes(mark));
}

function assertKept(doc) {
  assert.equal(doc.includes("{c2}screen{/c2}"), true);
  assert.equal(doc.includes("{c4}also{/c4}"), true);
  assert.equal(doc.includes("{c3}split{/c3}"), true);
  assert.equal(doc.includes(SKILLS_HEADING), true);
  assert.equal(doc.includes(TABLE_HEADER), true);
  assert.equal(doc.includes("Middle."), true);
  assert.deepEqual(threadsOf(doc, "Kept.").map((thread) => thread.id), KEPT_IDS);
  assert.equal(threadsOf(doc, "Middle.").length, 1);
}

const doc = openQuestionsExample();
const last = doc.indexOf(LAST_HEADING);
const skills = doc.indexOf(SKILLS_HEADING);
const trailing = threadsOf(doc, "Note.");

test("the open questions example places thirteen fences after the last heading", () => {
  assert.ok(last > skills);
  assert.equal(doc.includes("that corpse is not yours."), true);
  assert.deepEqual(trailing.map((thread) => thread.id), TRAILING_IDS);
  assert.ok(trailing[0].start > last);
  for (let i = 0; i < trailing.length - 1; i += 1) {
    const gap = doc.slice(trailing[i].end, trailing[i + 1].start);
    const expect = trailing[i].id === "c3" ? "\n\n" : "\n";
    assert.equal(gap, expect, trailing[i].id);
  }
  assert.equal(trailing[trailing.length - 1].end, doc.length);
  assert.deepEqual(threadsOf(doc, "Kept.").map((thread) => thread.id), KEPT_IDS);
  const middle = threadsOf(doc, "Middle.");
  assert.equal(middle.length, 1);
  assert.equal(middle[0].id, "c4");
  assert.ok(middle[0].start > skills);
  assert.ok(middle[0].end < last);
  const table = plan(doc, 0).blocks.find((block) => block && block.type === "table");
  assert.ok(table);
  assert.ok(table.start > skills);
  assert.ok(table.end < last);
  assert.equal(doc.slice(table.start, table.start + TABLE_HEADER.length), TABLE_HEADER);
});

test("a visual delete from the last heading through the last fence removes that span", () => {
  const result = visualDelete(doc, last, doc.length);
  assert.equal(result.vim.mode, "normal");
  const effect = result.effect;
  assert.equal(effect && effect.type, "splice");
  assert.equal(effect.text, "");
  assert.equal(effect.from, last);
  assert.equal(effect.to, doc.length);
  const next = apply(doc, effect);
  assert.equal(next.includes(LAST_HEADING), false);
  assert.equal(next.includes("that corpse is not yours."), false);
  assert.equal(next.includes("```comment c11"), false);
  assert.equal(threadsOf(next, "Note.").length, 0);
  assertKept(next);
  const stored = insert(createState(doc, effect.to, effect.from), "", false, false, true);
  assert.equal(stored.refused, undefined);
  assert.equal(stored.doc, next);
  assert.equal(commentStorageReason(doc, stored.changes), null);
});

test("a visual delete that stops at the first trailing fence leaves that fence", () => {
  const end = trailing[0].start;
  const result = visualDelete(doc, last, end);
  assert.equal(result.vim.mode, "normal");
  const effect = result.effect;
  assert.equal(effect && effect.type, "splice");
  assert.equal(effect.from, last);
  assert.equal(effect.to, end);
  assert.equal(effect.text, "");
  const next = apply(doc, effect);
  assert.equal(next.includes(LAST_HEADING), false);
  assert.deepEqual(threadsOf(next, "Note.").map((thread) => thread.id), TRAILING_IDS);
  assertKept(next);
  const stored = insert(createState(doc, effect.to, effect.from), "", false, false, true);
  assert.equal(commentStorageReason(doc, stored.changes), null);
});

test("a visual delete that stops inside the first trailing fence writes nothing", () => {
  const into = doc.indexOf(":: 0", trailing[0].start);
  const result = visualDelete(doc, last, into);
  assert.equal(result.effect, null);
  assert.equal(result.vim.mode, "visual");
  assert.equal(result.vim.register.text, "OLD");
  assert.equal(commentStorageReason(doc, [{ from: last, to: into, inserted: "" }]), "changes a comment fence");
});

test("a raw visual-line delete from the last heading through the last fence removes that span", () => {
  const result = visualDelete(doc, last, doc.length, { mode: "visual-line", raw: true });
  assert.equal(result.vim.mode, "normal");
  const effect = result.effect;
  assert.equal(effect && effect.type, "splice");
  assert.equal(effect.text, "");
  assert.ok(effect.from <= last);
  assert.equal(effect.to, doc.length);
  const next = apply(doc, effect);
  assert.equal(next.includes(LAST_HEADING), false);
  assert.equal(threadsOf(next, "Note.").length, 0);
  assert.equal(next.includes("```comment c11"), false);
  assertKept(next);
  const stored = insert(createState(doc, effect.to, effect.from), "", false, false, true);
  assert.equal(stored.doc, next);
  assert.equal(commentStorageReason(doc, stored.changes), null);
});

test("a visual delete from the skills heading through the last fence removes the table and the fences", () => {
  const result = visualDelete(doc, skills, doc.length);
  assert.equal(result.vim.mode, "normal");
  const effect = result.effect;
  assert.equal(effect && effect.type, "splice");
  assert.equal(effect.text, "");
  assert.equal(effect.from, skills);
  assert.equal(effect.to, doc.length);
  const next = apply(doc, effect);
  assert.equal(next.includes(SKILLS_HEADING), false);
  assert.equal(next.includes(TABLE_HEADER), false);
  assert.equal(next.includes(LAST_HEADING), false);
  assert.equal(next.includes("Middle."), false);
  assert.equal(threadsOf(next, "Note.").length, 0);
  assert.equal(threadsOf(next, "Middle.").length, 0);
  assert.equal(next.includes("{c2}screen{/c2}"), true);
  assert.equal(next.includes("{c4}also{/c4}"), true);
  assert.deepEqual(threadsOf(next, "Kept.").map((thread) => thread.id), KEPT_IDS);
  const stored = insert(createState(doc, effect.to, effect.from), "", false, false, true);
  assert.equal(stored.doc, next);
  assert.equal(commentStorageReason(doc, stored.changes), null);
});

test("a visual delete that starts inside the table and runs through the fences writes nothing", () => {
  const inside = doc.indexOf(TABLE_HEADER) + 2;
  const result = visualDelete(doc, inside, doc.length);
  assert.equal(result.effect, null);
  assert.equal(result.vim.mode, "visual");
  assert.equal(result.vim.register.text, "OLD");
});

test("deleting one character of a trailing comment fence writes nothing", () => {
  const opener = trailing[0].start;
  const stored = insert(createState(doc, opener + 1, opener), "", false, false, true);
  assert.equal(commentStorageReason(doc, stored.changes), "changes a comment fence");
});
