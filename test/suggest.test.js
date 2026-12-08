import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { start } from "../server.js";
import {
  acceptSuggestion,
  addComment,
  addSuggestions,
  appendCommentReply,
  commentStorageReason,
  commentThreads,
  createState,
  removeCommentThread,
  replaceCommentBody,
  setCommentResolved,
  setSuggestionText,
  suggestionRange,
} from "../src/doc.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "cli.js");
const TIME = "2026-12-08T14:00:00.000Z";
const DOC = "# Notes\n\nThe quick brown fox jumps over the lazy dog.\nIt was a sunny day.\n\n- one\n- two\n- three\n";

function acceptAll(doc, items) {
  const added = addSuggestions(doc, items.map((item) => ({ ...item, author: "agent", time: TIME })));
  assert.equal(added.reason, undefined);
  let state = createState(added.doc, 0);
  for (const id of added.ids) state = acceptSuggestion(state, id);
  return { added, doc: state.doc };
}

test("a suggestion is a comment fence flagged suggestion, whose first section holds the poster and the suggested text", () => {
  const added = addSuggestions("Hello world.\n", [{ from: 6, to: 11, text: "there", author: "agent", time: TIME, note: "Friendlier." }]);
  assert.equal(added.doc, [
    "Hello {c1}world{/c1}.",
    "",
    "```comment c1 suggestion",
    ":: suggestion",
    `@${TIME} agent`,
    "there",
    ":: 0",
    `@${TIME} agent`,
    "Friendlier.",
    "```",
    "",
  ].join("\n"));
  const [thread] = commentThreads(added.doc);
  assert.equal(thread.suggestion, true);
  assert.deepEqual(
    { author: thread.proposal.author, time: thread.proposal.time, text: thread.proposal.text },
    { author: "agent", time: TIME, text: "there" },
  );
  assert.equal(thread.body, `:: 0\n@${TIME} agent\nFriendlier.`);
});

test("accept writes the suggested text over the highlight and removes the marks and the thread", () => {
  const added = addSuggestions("Hello world.\n", [{ from: 6, to: 11, text: "there", author: "agent", time: TIME }]);
  const accepted = acceptSuggestion(createState(added.doc, 0), "c1");
  assert.equal(accepted.doc, "Hello there.\n");
});

test("an empty suggested text deletes the highlight on accept", () => {
  const added = addSuggestions("Hello big world.\n", [{ from: 6, to: 10, text: "", author: "agent", time: TIME }]);
  assert.equal(commentThreads(added.doc)[0].proposal.text, "");
  assert.equal(acceptSuggestion(createState(added.doc, 0), "c1").doc, "Hello world.\n");
});

test("reject removes the marks and the thread and leaves the text", () => {
  const added = addSuggestions("Hello world.\n", [{ from: 6, to: 11, text: "there", author: "agent", time: TIME }]);
  assert.equal(removeCommentThread(createState(added.doc, 0), "c1").doc, "Hello world.\n");
});

test("accept takes a comment inside the highlight with the text it marked", () => {
  const added = addSuggestions("Say hello there.\n", [{ from: 4, to: 15, text: "goodbye", author: "agent", time: TIME }]);
  const inner = addComment(added.doc, 8, 13);
  assert.equal(inner.doc.split("\n")[0], "Say {c1}{c2}hello{/c2} there{/c1}.");
  assert.equal(acceptSuggestion(createState(inner.doc, 0), "c1").doc, "Say goodbye.\n");
});

test("a suggestion cannot hold a whole comment, the same as a comment cannot", () => {
  const doc = "Say {c1}hello{/c1} there.\n\n```comment c1\n:: 0\n@2026-12-08T13:00:00.000Z ada\nNice.\n```\n";
  assert.equal(addSuggestions(doc, [{ from: 4, to: 18, text: "goodbye", author: "agent", time: TIME }]).reason, "splits a comment");
});

test("a reply, a resolve, and a page edit elsewhere keep the suggested text", () => {
  const added = addSuggestions("Hello world.\n", [{ from: 6, to: 11, text: "there", author: "agent", time: TIME }]);
  let state = createState(added.doc, 0);
  const reply = appendCommentReply(commentThreads(state.doc)[0].body, "Agreed.", "ada", TIME);
  state = replaceCommentBody(state, "c1", reply.body);
  state = setCommentResolved(state, "c1", true);
  const [thread] = commentThreads(state.doc);
  assert.equal(thread.proposal.text, "there");
  assert.equal(thread.body, `:: 0\n@${TIME} ada\nAgreed.`);
  assert.equal(thread.resolved, true);
  assert.equal(commentStorageReason(state.doc, [{ from: 0, to: 0, inserted: "Oh. " }]), null);
});

test("the suggester writes the text once on a suggestion the page opened, and only that poster may replace it", () => {
  const opened = addSuggestions("Hello world.\n", [{ from: 6, to: 11, text: null }]);
  assert.equal(commentThreads(opened.doc)[0].proposal, null);
  const state = createState(opened.doc, 0);
  const written = setSuggestionText(state, "c1", "there", "ada", TIME, "Why not.");
  assert.equal(written.noteId, 0);
  const [thread] = commentThreads(written.doc);
  assert.equal(thread.proposal.text, "there");
  assert.equal(thread.proposal.author, "ada");
  assert.equal(setSuggestionText(createState(written.doc, 0), "c1", "here", "bob", TIME).refused, 403);
});

test("suggested text with a fence line or a note boundary is refused", () => {
  for (const text of ["a\n```\nb", "a\n:: 1\nb", "a\n:: suggestion"]) {
    assert.ok(addSuggestions("Hello world.\n", [{ from: 6, to: 11, text, author: "agent", time: TIME }]).reason, text);
  }
});

test("a range widens so no mark sits inside a list marker or on an empty line, and the text widens with it", () => {
  assert.deepEqual(suggestionRange("- a\n- b\n- c\n", 6, 8, "x\n"), { from: 6, to: 10, text: "x\n- " });
  assert.deepEqual(suggestionRange("a\n- b\n", 2, 2, "new\n"), { from: 1, to: 4, text: "\nnew\n- " });
  assert.deepEqual(suggestionRange("para one\n\npara two\n", 8, 9, ""), { from: 8, to: 10, text: "\n" });
  assert.ok(suggestionRange("# T\n", 1, 1, "#").reason);
});

test("an insertion highlights the word after it, or else the word before it", () => {
  assert.deepEqual(suggestionRange("this is good\n", 8, 8, "very "), { from: 8, to: 12, text: "very good" });
  assert.deepEqual(suggestionRange("Hello world.\n", 12, 12, " More."), { from: 6, to: 12, text: "world. More." });
});

test("the marks of a suggestion leave every block drawn as before", () => {
  const items = [{ from: DOC.indexOf("two"), to: DOC.indexOf("two") + 3, text: "deux" }];
  const { added } = acceptAll(DOC, items);
  assert.match(added.doc, /^- \{c1\}two\{\/c1\}$/m);
});

function run(args, input = "") {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.VIEWMARK_USER;
    delete env.VIEWMARK_PORT;
    const child = spawn(process.execPath, [cli, ...args], { env });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.stdin.write(input);
    child.stdin.end();
    child.on("close", (code) => resolve({
      code,
      stdout: Buffer.concat(out).toString("utf8"),
      stderr: Buffer.concat(err).toString("utf8"),
    }));
  });
}

async function withRepo(fn) {
  const state = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-suggest-state-"));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-suggest-"));
  await fs.writeFile(path.join(dir, "notes.md"), DOC);
  const server = await start(0, state);
  const port = String(server.address().port);
  try {
    const registered = await run(["--port", port, "--user", "fixture", "repo", "register", "--name", "docs", "--description", "Docs", "--path", dir]);
    assert.equal(registered.code, 0, registered.stderr);
    const as = (user, ...args) => run(["--port", port, "--user", user, "--repo", "docs", ...args.slice(0, -1)], args[args.length - 1]);
    await fn({ dir, as });
  } finally {
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(state, { recursive: true, force: true });
  }
}

test("comment suggest posts one suggestion per range, list and show print them, and anyone may accept or reject", async () => {
  await withRepo(async ({ dir, as }) => {
    const posted = await as("agent", "comment", "suggest", "notes.md", "--start", "3:10", "--end", "3:15", "--expect", "brown", "--note", "Livelier.", "red");
    assert.equal(posted.code, 0, posted.stderr);
    assert.equal(posted.stdout, "c1\n");
    assert.match(posted.stderr, /^rev \d+\n$/);
    // The first suggestion's tags come before lazy on the line, so its offsets moved by 9.
    const second = await as("agent", "comment", "suggest", "notes.md", "--start", "3:44", "--end", "3:48", "--expect", "lazy", "sleepy");
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout, "c2\n");
    assert.equal((await as("agent", "show", "notes.md", "")).stdout.split("\n")[2], "The quick {c1}brown{/c1} fox jumps over the {c2}lazy{/c2} dog.");

    const listed = await as("ada", "comment", "list", "notes.md", "");
    assert.equal(listed.stdout, "c1 suggestion\nc2 suggestion\n");
    const shown = await as("ada", "comment", "show", "notes.md", "c1", "");
    assert.equal(shown.stdout, `:: suggestion\n${shown.stdout.split("\n")[1]}\nred\n:: 0\n${shown.stdout.split("\n")[4]}\nLivelier.\n`);
    assert.match(shown.stdout.split("\n")[1], /^@\S+ agent$/);
    const json = JSON.parse((await as("ada", "--json", "comment", "show", "notes.md", "c2", "")).stdout);
    assert.equal(json.suggestion, true);
    assert.equal(json.proposal.text, "sleepy");
    assert.equal(json.proposal.author, "agent");

    const accepted = await as("ada", "comment", "accept", "notes.md", "c1", "");
    assert.equal(accepted.code, 0, accepted.stderr);
    assert.equal(accepted.stdout, "c1\n");
    const rejected = await as("ada", "comment", "reject", "notes.md", "c2", "");
    assert.equal(rejected.code, 0, rejected.stderr);
    assert.equal(await fs.readFile(path.join(dir, "notes.md"), "utf8"), DOC.replace("brown", "red"));
  });
});

test("comment suggest takes one range with --expect and the text on stdin, and drops one newline that --expect does not end in", async () => {
  await withRepo(async ({ dir, as }) => {
    const posted = await as("agent", "comment", "suggest", "notes.md", "--start", "3:16", "--end", "3:19", "--expect", "fox", "cat\n");
    assert.equal(posted.code, 0, posted.stderr);
    assert.equal(posted.stdout, "c1\n");
    const stale = await as("agent", "comment", "suggest", "notes.md", "--start", "4:0", "--end", "4:2", "--expect", "No", "Yes");
    assert.equal(stale.code, 409 % 256);
    assert.equal(stale.stderr, "error 409\ncontext\n");
    const accepted = await as("ada", "comment", "accept", "notes.md", "c1", "");
    assert.equal(accepted.code, 0, accepted.stderr);
    assert.equal(await fs.readFile(path.join(dir, "notes.md"), "utf8"), DOC.replace("fox", "cat"));
  });
});

test("accept and reject refuse a thread that is not a suggestion", async () => {
  await withRepo(async ({ as }) => {
    const added = await as("ada", "comment", "add", "notes.md", "--start", "3:4", "--end", "3:9", "--expect", "quick", "Why?");
    assert.equal(added.code, 0, added.stderr);
    for (const verb of ["accept", "reject"]) {
      const refused = await as("agent", "comment", verb, "notes.md", "c1", "");
      assert.equal(refused.code, 400 % 256);
      assert.equal(refused.stderr, "error 400\nis not a suggestion\n");
    }
  });
});
