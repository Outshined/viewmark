import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { start } from "../server.js";
import { MAX_PAYLOAD, acceptKey, createParser, encodeFrame } from "../src/ws.js";
import { commentThreads, parseCommentNotes, splitCommentNote } from "../src/doc.js";
import { composeTicket, parseTicket } from "../src/ticket.js";
import { validUsername } from "../cli.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "cli.js");
const HELLO = "hello line\nsecond line\n";
const DRAFT = "a draft\n";

function diffText(hunks) {
  const lines = [];
  for (const hunk of hunks) {
    lines.push("@@");
    for (const row of hunk) lines.push(row);
  }
  return `${lines.join("\n")}\n`;
}

const HELP_NEEDLES = [
  "list",
  "show",
  "create",
  "edit",
  "--rev",
  "--find",
  "--replace",
  "--start",
  "--end",
  "--expect",
  "stdout",
  "stderr",
  "rev N",
  "rev 0",
  "conflict",
  "context",
  "overlap",
  "matches N",
  "error STATUS",
  "held by NAME",
  "Each hunk is its own splice, so unchanged text between hunks stays put. Another socket's span is 409 and names that user, and a brace comment that overlaps a fence or a table or splits a comment is 409 and names that. A source fence's comments are the comment fences in the run immediately after it, and the token after the id is the body-line range. An image line or a mermaid fence takes a pin after the id. A range or pin that is not in that run, a pin outside 0 to 1, and a range outside the body lines are 400 and write nothing.",
  "{files}",
  "{path,rev,text}",
  "{path,rev:0}",
  "A context mismatch exits 409 and does not write.",
  "No hunks leaves the file as it was and does not open a socket.",
  "Later field writes win.",
  "ticket list",
  "ticket show",
  "ticket create",
  "ticket set",
  "ticket purge",
  "delete <path>",
  "move <path> [--dir DIR]",
  "viewmark [--port PORT] [--user NAME] [--json] --repo NAME rename <path> <name>",
  "rename <path> <name> keeps the parent and changes the last segment.",
  "viewmark [--port PORT] [--user NAME] [--json] --repo NAME rev <path>",
  "comment list <path>",
  "comment show <path> <thread>",
  "comment reply <path> <thread>",
  "comment add <path> --start LINE:OFFSET --end LINE:OFFSET",
  "comment edit <path> <thread> <note> --expect TEXT",
  "comment resolve <path> <thread>",
  "comment open <path> <thread>",
  "comment delete <path> <thread>",
  "An agent leaves a question with `comment add PATH --start LINE:OFFSET --end LINE:OFFSET --expect TEXT` and the question on stdin.",
  "Lines count from 1. Offset counts from 0. The end offset is exclusive.",
  "--repo is required on list, show, create, edit, attach, delete, move, rename, rev, comment, ticket, directory, and search.",
  "viewmark [--port PORT] [--user NAME] [--json] --repo NAME directory create <path>",
  "viewmark [--port PORT] [--user NAME] [--json] --repo NAME directory delete <path>",
  "viewmark [--port PORT] [--user NAME] [--json] --repo NAME search --docs QUERY",
  "viewmark [--port PORT] [--user NAME] [--json] --repo NAME search --tickets QUERY",
  "One of --docs or --tickets. QUERY is one argument.",
  "An invalid pattern exits 400 and writes nothing.",
  "--json: {paths}.",
  "directory create <path> prints the stored path.",
  "directory delete <path> removes a directory only when it holds no documents.",
  "viewmark [--port PORT] [--user NAME] [--json] --repo NAME attach <path> --start LINE:OFFSET --end LINE:OFFSET --expect TEXT",
  "ticket delete",
  "--title",
  "--state",
  "--type",
  "--priority",
  "--parent",
  "low, medium, or high",
  "--state is backlog, new, triaged, in progress, blocked, pending review, reviewed, or closed.",
  "An omitted create stores medium",
  "--depends",
  "--assignee",
  "--closed",
  "reporter",
  "create reads the body from stdin when stdin is not a terminal.",
  "create <path> [--file PATH]",
  "The body is stdin when stdin is not a terminal. A terminal sends an empty body. --file PATH reads that file instead and does not read stdin.",
  "serve",
  "keeps running",
  "beside the program",
  "--user is not required",
];

function run(args, extraEnv = {}, input = "") {
  const env = { ...process.env };
  delete env.VIEWMARK_USER;
  delete env.VIEWMARK_PORT;
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.stdin.write(input);
    child.stdin.end();
    child.on("close", (code) => {
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
}

async function registerRepo(port, name, description, repoPath) {
  const client = await hello(port, "fixture", null);
  client.send({ type: "repo.register", username: "fixture", name, description, path: repoPath });
  const msg = await client.next((item) => item.type === "repos" || item.type === "error");
  client.ws.close();
  if (msg.type !== "repos") throw new Error(`register ${name} failed ${msg.status}`);
  return msg;
}

async function withDocs(fn) {
  const state = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-state-"));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-"));
  await fs.mkdir(path.join(dir, "notes"));
  await fs.writeFile(path.join(dir, "hello.md"), HELLO);
  await fs.writeFile(path.join(dir, "notes", "draft.md"), DRAFT);
  await fs.writeFile(path.join(dir, "skip.txt"), "nope\n");
  const server = await start(0, state);
  try {
    await registerRepo(server.address().port, "docs", "Docs", dir);
    await fn({ dir, port: server.address().port });
  } finally {
    await closeServer(server);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(state, { recursive: true, force: true });
  }
}

function messageText(data) {
  if (typeof data === "string") return Promise.resolve(data);
  if (Buffer.isBuffer(data)) return Promise.resolve(data.toString("utf8"));
  if (data instanceof ArrayBuffer) return Promise.resolve(Buffer.from(data).toString("utf8"));
  if (ArrayBuffer.isView(data)) {
    return Promise.resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8"));
  }
  if (data && typeof data.text === "function") return data.text();
  return Promise.resolve(null);
}

function connect(port, username) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws`);
  const queue = [];
  const waiters = [];
  let chain = Promise.resolve();
  ws.addEventListener("message", (ev) => {
    chain = chain.then(async () => {
      const text = await messageText(ev.data);
      const msg = JSON.parse(text);
      if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", username }));
        return;
      }
      queue.push(msg);
      drain();
    });
  });
  function drain() {
    while (waiters.length > 0 && queue.length > 0) {
      const waiter = waiters[0];
      const index = queue.findIndex(waiter.pred);
      if (index < 0) return;
      const msg = queue.splice(index, 1)[0];
      waiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    }
  }
  function next(pred, timeout = 3000) {
    return new Promise((resolve, reject) => {
      const waiter = {
        pred,
        resolve,
        timer: setTimeout(() => {
          const at = waiters.indexOf(waiter);
          if (at >= 0) waiters.splice(at, 1);
          reject(new Error(`timeout waiting; queued ${JSON.stringify(queue)}`));
        }, timeout),
      };
      waiters.push(waiter);
      drain();
    });
  }
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("websocket failed")));
  });
  return {
    ws,
    username,
    queue,
    ready,
    next,
    send(obj) {
      ws.send(JSON.stringify(obj));
    },
  };
}

async function hello(port, username, repo = "docs") {
  const client = connect(port, username);
  await client.ready;
  client.send({ type: "hello", username });
  if (repo) client.send({ type: "repo", username, name: repo });
  return client;
}

async function openDoc(client, username, rel) {
  client.send({ type: "open", username, path: rel });
  return client.next((msg) => msg.type === "file" && msg.path === rel);
}

// The hub runs frames one at a time and a socket gets its messages in order. A command has had its
// answer before run() returns, so the docs answer to this list frame comes after every message that
// command sent to this socket.
async function listed(client) {
  client.send({ type: "list", username: client.username });
  await client.next((msg) => msg.type === "docs");
}

// POSIX keeps the low 8 bits of process.exit.
function shellStatus(status) {
  return status & 0xff;
}

function sawOwnEdit(queue, username) {
  return queue.some((msg) => {
    if (msg.type === "doc") return true;
    if (msg.type !== "locks" || !Array.isArray(msg.lines)) return false;
    return msg.lines.some((line) => line && line.username === username);
  });
}

function assertHelp(text) {
  for (const needle of HELP_NEEDLES) assert.ok(text.includes(needle), needle);
  for (const code of ["0", "1", "2", "144", "148", "153", "400", "404", "409"]) {
    assert.match(text, new RegExp(`(^|[\\s:,])${code}(?![0-9])`, "m"));
  }
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function trap() {
  const hits = [];
  const server = net.createServer((sock) => {
    hits.push(1);
    sock.destroy();
  });
  return listen(server).then(() => ({
    port: server.address().port,
    hits,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  }));
}

test("help, --help, and no arguments print the commands and exit codes without a socket, and an unknown command or an extra argument exits 2", async () => {
  const agents = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");
  const cause = "Each hunk is its own splice, so unchanged text between hunks stays put. Another socket's span is 409 and names that user, and a brace comment that overlaps a fence or a table or splits a comment is 409 and names that.";
  assert.ok(agents.includes(cause));
  const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.bin.viewmark, "./cli.js");
  assert.equal(pkg.dependencies, undefined);
  // AGENTS.md: the same program is viewmark once cli.js is on PATH, so the file runs as a program.
  const direct = await new Promise((resolve, reject) => {
    const env = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}` };
    const child = spawn(cli, ["help"], { env });
    const out = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout: Buffer.concat(out).toString("utf8") }));
  });
  assert.equal(direct.code, 0);
  assertHelp(direct.stdout);

  const gate = await trap();
  try {
    const invocations = [
      [],
      ["--help"],
      ["help"],
      ["help", "edit"],
      ["edit", "--help"],
      ["--help", "edit"],
      ["show", "--help"],
    ];
    for (const args of invocations) {
      const res = await run(args, { VIEWMARK_PORT: String(gate.port), VIEWMARK_USER: "user" });
      assert.equal(res.code, 0, args.join(" "));
      assert.equal(res.stderr, "");
      assertHelp(res.stdout);
    }
    assert.equal(gate.hits.length, 0);

    const unknown = await run(["nope", "--user", "user", "--repo", "docs", "--port", String(gate.port)]);
    assert.equal(unknown.code, 2);
    assert.equal(gate.hits.length, 0);
    const extra = await run(["list", "extra", "--user", "user", "--repo", "docs", "--port", String(gate.port)]);
    assert.equal(extra.code, 2);
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }
});

test("list prints one markdown path per line, --json prints {files}, and --port wins over VIEWMARK_PORT", async () => {
  await withDocs(async ({ port }) => {
    const res = await run(["--port", String(port), "--user", "user", "--repo", "docs", "list"]);
    assert.equal(res.code, 0);
    assert.equal(res.stderr, "");
    assert.equal(res.stdout, "hello.md\nnotes/draft.md\n");

    const json = await run(["--json", "--repo", "docs", "list"], { VIEWMARK_PORT: String(port), VIEWMARK_USER: "user" });
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ files: ["hello.md", "notes/draft.md"] })}\n`);

    const flagged = await run(["--port", String(port), "--user", "user", "--repo", "docs", "list"], { VIEWMARK_PORT: "1" });
    assert.equal(flagged.code, 0);
    assert.equal(flagged.stdout, "hello.md\nnotes/draft.md\n");
  });
});

test("show prints the text on stdout and rev N on stderr and publishes nothing", async () => {
  await withDocs(async ({ dir, port }) => {
    const watcher = await hello(port, "watch");
    await openDoc(watcher, "watch", "hello.md");
    const shown = await run(["--port", String(port), "--user", "user", "--repo", "docs", "show", "hello.md"]);
    assert.equal(shown.code, 0);
    assert.equal(shown.stdout, HELLO);
    assert.equal(shown.stderr, "rev 0\n");
    const nested = await run(["--port", String(port), "--user", "user", "--repo", "docs", "show", "notes/draft.md"]);
    assert.equal(nested.code, 0);
    assert.equal(nested.stdout, DRAFT);
    assert.equal(nested.stderr, "rev 0\n");
    await listed(watcher);
    assert.equal(sawOwnEdit(watcher.queue, "user"), false);

    const json = await run(["show", "hello.md", "--json", "--port", String(port), "--user", "user", "--repo", "docs"]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: "hello.md", rev: 0, text: HELLO })}\n`);

    const slash = await run(["--port", String(port), "--user", "user", "--repo", "docs", "show", "/hello.md"]);
    assert.equal(slash.code, shellStatus(404));
    assert.equal(slash.stdout, "");
    assert.equal(slash.stderr, "error 404\n");
    const missing = await run(["--json", "--port", String(port), "--user", "user", "--repo", "docs", "show", "missing.md"]);
    assert.equal(missing.code, shellStatus(404));
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "error 404\n");
    watcher.ws.close();
  });
});

test("rev prints the sha256 of the hub's text or of the disk bytes, broadcasts nothing, and requires --repo and a path", async () => {
  const sha = createHash("sha256").update(HELLO).digest("hex");
  const gate = await trap();
  try {
    const noRepo = await run(["--port", String(gate.port), "--user", "user", "rev", "hello.md"]);
    assert.equal(noRepo.code, 2);
    assert.equal(noRepo.stdout, "");
    assert.equal(noRepo.stderr, "viewmark: --repo is required\n");
    const missingPath = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "rev"]);
    assert.equal(missingPath.code, 2);
    assert.equal(missingPath.stdout, "");
    assert.equal(missingPath.stderr, "viewmark: path required\n");
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withDocs(async ({ dir, port }) => {
    const watcher = await hello(port, "watch");
    const opened = await openDoc(watcher, "watch", "hello.md");
    const noted = opened.rev;
    const shown = await run(["--port", String(port), "--user", "user", "--repo", "docs", "rev", "hello.md"]);
    assert.equal(shown.code, 0);
    assert.equal(shown.stderr, "");
    assert.equal(shown.stdout, `${sha}\n`);
    assert.equal(shown.stdout.includes(HELLO), false);
    await listed(watcher);
    assert.equal(watcher.queue.some((msg) => msg.type === "rev"), false);
    const again = await openDoc(watcher, "watch", "hello.md");
    assert.equal(again.rev, noted);
    assert.equal(again.text, HELLO);

    const json = await run(["--json", "--port", String(port), "--user", "user", "--repo", "docs", "rev", "hello.md"]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: "hello.md", sha256: sha })}\n`);

    const missing = await run(["--port", String(port), "--user", "user", "--repo", "docs", "rev", "missing.md"]);
    assert.equal(missing.code, shellStatus(404));
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "error 404\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);

    watcher.send({ type: "edit", username: "watch", path: "hello.md", rev: noted, op: "insert", text: "Z" });
    const doc = await watcher.next((msg) => msg.type === "doc" || msg.type === "error");
    assert.equal(doc.type, "doc");
    assert.equal(doc.path, "hello.md");
    assert.equal(doc.rev, noted + 1);
    assert.equal(doc.text, `Z${HELLO}`);
    const disk = "disk only\n";
    await fs.writeFile(path.join(dir, "hello.md"), disk);
    const cached = await run(["--port", String(port), "--user", "user", "--repo", "docs", "rev", "hello.md"]);
    assert.equal(cached.code, 0);
    assert.equal(cached.stderr, "");
    assert.equal(cached.stdout, `${createHash("sha256").update(doc.text).digest("hex")}\n`);
    assert.notEqual(cached.stdout, `${createHash("sha256").update(disk).digest("hex")}\n`);

    const sealed = "never opened\n";
    await fs.writeFile(path.join(dir, "sealed.md"), sealed);
    const fresh = await run(["--port", String(port), "--user", "user", "--repo", "docs", "rev", "sealed.md"]);
    assert.equal(fresh.code, 0);
    assert.equal(fresh.stderr, "");
    assert.equal(fresh.stdout, `${createHash("sha256").update(await fs.readFile(path.join(dir, "sealed.md"))).digest("hex")}\n`);
    await listed(watcher);
    assert.equal(watcher.queue.some((msg) => msg.type === "rev"), false);
    watcher.ws.close();
  });
});

test("delete removes the named document and prints its path, a held document exits 409 held by NAME, a ticket path is 400, and a path not stored exactly as given is 404", async () => {
  const gate = await trap();
  try {
    const noRepo = await run(["--port", String(gate.port), "--user", "user", "delete", "hello.md"]);
    assert.equal(noRepo.code, 2);
    assert.equal(noRepo.stdout, "");
    assert.equal(noRepo.stderr, "viewmark: --repo is required\n");

    const missingPath = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "delete"]);
    assert.equal(missingPath.code, 2);
    assert.equal(missingPath.stdout, "");
    assert.equal(missingPath.stderr, "viewmark: path required\n");

    const two = await run([
      "--port", String(gate.port),
      "--user", "user",
      "--repo", "docs",
      "delete",
      "hello.md",
      "notes/draft.md",
    ]);
    assert.equal(two.code, 2);
    assert.equal(two.stdout, "");
    assert.equal(two.stderr, "viewmark: unexpected argument\n");
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withDocs(async ({ dir, port }) => {
    const holder = await hello(port, "Writer");
    await openDoc(holder, "Writer", "hello.md");
    const held = await run(["--port", String(port), "--user", "user", "--repo", "docs", "delete", "hello.md"]);
    assert.equal(held.code, shellStatus(409));
    assert.equal(held.stdout, "");
    assert.equal(held.stderr, "error 409\nheld by Writer\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);
    const witness = await hello(port, "Reader");
    await openDoc(witness, "Reader", "hello.md");
    const released = witness.next((msg) => msg.type === "locks" && msg.path === "hello.md");
    holder.ws.close();
    await released;
    await openDoc(witness, "Reader", "notes/draft.md");

    const bare = await run(["--port", String(port), "--user", "user", "--repo", "docs", "delete", "hello"]);
    assert.equal(bare.code, shellStatus(404));
    assert.equal(bare.stdout, "");
    assert.equal(bare.stderr, "error 404\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);

    const rooted = await run(["--port", String(port), "--user", "user", "--repo", "docs", "delete", "/hello.md"]);
    assert.equal(rooted.code, shellStatus(404));
    assert.equal(rooted.stdout, "");
    assert.equal(rooted.stderr, "error 404\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);

    const padded = await run(["--port", String(port), "--user", "user", "--repo", "docs", "delete", " notes/draft.md"]);
    assert.equal(padded.code, shellStatus(404));
    assert.equal(padded.stdout, "");
    assert.equal(padded.stderr, "error 404\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft.md"), "utf8"), DRAFT);

    const removed = await run(["--port", String(port), "--user", "user", "--repo", "docs", "delete", "hello.md"]);
    assert.equal(removed.code, 0);
    assert.equal(removed.stdout, "hello.md\n");
    assert.equal(removed.stderr, "");
    await assert.rejects(() => fs.lstat(path.join(dir, "hello.md")));

    const missing = await run(["--port", String(port), "--user", "user", "--repo", "docs", "delete", "missing.md"]);
    assert.equal(missing.code, shellStatus(404));
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "error 404\n");

    const ticketPath = await run([
      "--port", String(port),
      "--user", "user",
      "--repo", "docs",
      "delete",
      "tickets/aaaaaaaa.md",
    ]);
    assert.equal(ticketPath.code, shellStatus(400));
    assert.equal(ticketPath.stdout, "");
    assert.equal(ticketPath.stderr, "error 400\n");

    await fs.writeFile(path.join(dir, "other.md"), "other\n");
    await openDoc(witness, "Reader", "other.md");
    const json = await run([
      "--json",
      "--port", String(port),
      "--user", "user",
      "--repo", "docs",
      "delete",
      "notes/draft.md",
    ]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: "notes/draft.md" })}\n`);
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "draft.md")));
    witness.ws.close();
  });
});

test("move prints each new path and takes a directory with its documents, and a refused move exits with its status and writes nothing", async () => {
  const gate = await trap();
  try {
    const noRepo = await run(["--port", String(gate.port), "--user", "user", "move", "hello.md"]);
    assert.equal(noRepo.code, 2);
    assert.equal(noRepo.stdout, "");
    assert.equal(noRepo.stderr, "viewmark: --repo is required\n");

    const flagged = await run([
      "--port", String(gate.port),
      "--user", "user",
      "--repo", "docs",
      "delete",
      "hello.md",
      "--dir",
      "notes",
    ]);
    assert.equal(flagged.code, 2);
    assert.equal(flagged.stdout, "");
    assert.equal(flagged.stderr, "viewmark: unexpected flag\n");

    const missingPath = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "move"]);
    assert.equal(missingPath.code, 2);
    assert.equal(missingPath.stdout, "");
    assert.equal(missingPath.stderr, "viewmark: path required\n");
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withDocs(async ({ dir, port }) => {
    const args = (...more) => ["--port", String(port), "--user", "user", "--repo", "docs", ...more];

    await fs.writeFile(path.join(dir, "notes", "hello.md"), "taken\n");
    const clash = await run(args("move", "hello.md", "--dir", "notes"));
    assert.equal(clash.code, shellStatus(409));
    assert.equal(clash.stdout, "");
    assert.equal(clash.stderr, "error 409\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);
    assert.equal(await fs.readFile(path.join(dir, "notes", "hello.md"), "utf8"), "taken\n");
    await fs.rm(path.join(dir, "notes", "hello.md"));

    const moved = await run(args("move", "hello.md", "--dir", "notes"));
    assert.equal(moved.code, 0);
    assert.equal(moved.stdout, "notes/hello.md\n");
    assert.equal(moved.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "notes", "hello.md"), "utf8"), HELLO);
    await assert.rejects(() => fs.lstat(path.join(dir, "hello.md")));

    const back = await run(args("move", "notes/hello.md"));
    assert.equal(back.code, 0);
    assert.equal(back.stdout, "hello.md\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);

    const json = await run(["--json", ...args("move", "hello.md", "--dir", "notes")]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: "hello.md", dest: "notes/hello.md" })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "notes", "hello.md"), "utf8"), HELLO);

    const out = await run(args("move", "notes/hello.md"));
    assert.equal(out.code, 0);
    assert.equal(out.stdout, "hello.md\n");
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "hello.md")));

    const same = await run(args("move", "notes/draft.md", "--dir", "notes"));
    assert.equal(same.code, 0);
    assert.equal(same.stdout, "notes/draft.md\n");
    assert.equal(same.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft.md"), "utf8"), DRAFT);

    await fs.mkdir(path.join(dir, "archive"));
    await fs.writeFile(path.join(dir, "archive", "keep.md"), "keep\n");
    const dirMove = await run(args("move", "notes", "--dir", "archive"));
    assert.equal(dirMove.code, 0);
    assert.equal(dirMove.stderr, "");
    assert.equal(dirMove.stdout, "archive/notes/draft.md\n");
    assert.equal(await fs.readFile(path.join(dir, "archive", "notes", "draft.md"), "utf8"), DRAFT);
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "draft.md")));

    const dirBack = await run(args("move", "archive/notes"));
    assert.equal(dirBack.code, 0);
    assert.equal(dirBack.stdout, "notes/draft.md\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft.md"), "utf8"), DRAFT);

    const dirJson = await run(["--json", ...args("move", "notes", "--dir", "archive")]);
    assert.equal(dirJson.code, 0);
    assert.equal(dirJson.stderr, "");
    assert.equal(dirJson.stdout, `${JSON.stringify({ moves: [{ path: "notes/draft.md", dest: "archive/notes/draft.md" }] })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "archive", "notes", "draft.md"), "utf8"), DRAFT);

    const dirBackAgain = await run(args("move", "archive/notes"));
    assert.equal(dirBackAgain.code, 0);
    assert.equal(dirBackAgain.stdout, "notes/draft.md\n");

    const omitted = await run(args("move", "notes/draft.md"));
    assert.equal(omitted.code, 0);
    assert.equal(omitted.stdout, "draft.md\n");
    assert.equal(omitted.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "draft.md"), "utf8"), DRAFT);
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "draft.md")));

    const missing = await run(args("move", "missing.md"));
    assert.equal(missing.code, shellStatus(404));
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "error 404\n");

    const ticketPath = await run(args("move", "tickets/aaaaaaaa.md"));
    assert.equal(ticketPath.code, shellStatus(400));
    assert.equal(ticketPath.stdout, "");
    assert.equal(ticketPath.stderr, "error 400\n");
  });
});

test("create adds .md, stores the body from stdin or --file, prints the stored path and rev 0, and stores a taken name as the next stem", async () => {
  const gate = await trap();
  try {
    for (const pathArg of ["", "   ", "/", "///"]) {
      const empty = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "create", pathArg]);
      assert.equal(empty.code, 2, JSON.stringify(pathArg));
    }
    for (const args of [
      ["list", "--file", "x"],
      ["show", "hello.md", "--file", "x"],
      ["edit", "hello.md", "--file", "x"],
      ["delete", "hello.md", "--file", "x"],
      ["ticket", "list", "--file", "x"],
      ["repo", "list", "--file", "x"],
    ]) {
      const flagged = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", ...args]);
      assert.equal(flagged.code, 2, args.join(" "));
      assert.equal(flagged.stdout, "");
      assert.equal(flagged.stderr, "viewmark: unexpected flag\n");
    }
    const served = await run(["serve", "--file", "x"], { VIEWMARK_PORT: String(gate.port) });
    assert.equal(served.code, 2);
    assert.equal(served.stdout, "");
    assert.equal(served.stderr, "viewmark: unexpected flag\n");
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withDocs(async ({ dir, port }) => {
    const created = await run(["--port", String(port), "--user", "user", "--repo", "docs", "create", "notes/idea"]);
    assert.equal(created.code, 0);
    assert.equal(created.stdout, "notes/idea.md\n");
    assert.equal(created.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "idea.md"), "utf8"), "");

    const again = await run(["--port", String(port), "--user", "user", "--repo", "docs", "create", "notes/idea"]);
    assert.equal(again.code, 0);
    assert.equal(again.stdout, "notes/idea-2.md\n");
    assert.equal(again.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "idea.md"), "utf8"), "");
    assert.equal(await fs.readFile(path.join(dir, "notes", "idea-2.md"), "utf8"), "");

    const nope = await run(["--port", String(port), "--user", "user", "--repo", "docs", "create", "../nope"]);
    assert.equal(nope.code, shellStatus(404));
    assert.equal(nope.stdout, "");
    assert.equal(nope.stderr, "error 404\n");
    await assert.rejects(() => fs.lstat(path.join(dir, "nope.md")));

    const trimmed = await run(["--port", String(port), "--user", "user", "--repo", "docs", "create", "  /notes/next  "]);
    assert.equal(trimmed.code, 0);
    assert.equal(trimmed.stdout, "notes/next.md\n");
    assert.equal(trimmed.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "next.md"), "utf8"), "");

    const markdown = await run(["--json", "--port", String(port), "--user", "user", "--repo", "docs", "create", "notes/keep.markdown"]);
    assert.equal(markdown.code, 0);
    assert.equal(markdown.stderr, "");
    assert.equal(markdown.stdout, `${JSON.stringify({ path: "notes/keep.markdown", rev: 0 })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "notes", "keep.markdown"), "utf8"), "");
    const markdownAgain = await run(["--json", "--port", String(port), "--user", "user", "--repo", "docs", "create", "notes/Keep.markdown"]);
    assert.equal(markdownAgain.code, 0);
    assert.equal(markdownAgain.stderr, "");
    assert.equal(markdownAgain.stdout, `${JSON.stringify({ path: "notes/keep-2.markdown", rev: 0 })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "notes", "keep.markdown"), "utf8"), "");
    assert.equal(await fs.readFile(path.join(dir, "notes", "keep-2.markdown"), "utf8"), "");
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "keep-2.md")));
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "keep.md")));

    const piped = await run(
      ["--port", String(port), "--user", "user", "--repo", "docs", "create", "notes/piped"],
      {},
      "Piped.\n",
    );
    assert.equal(piped.code, 0);
    assert.equal(piped.stdout, "notes/piped.md\n");
    assert.equal(piped.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "piped.md"), "utf8"), "Piped.\n");

    const jsonBody = await run(
      ["--json", "--port", String(port), "--user", "user", "--repo", "docs", "create", "notes/json-body"],
      {},
      "Json.\n",
    );
    assert.equal(jsonBody.code, 0);
    assert.equal(jsonBody.stderr, "");
    assert.equal(jsonBody.stdout, `${JSON.stringify({ path: "notes/json-body.md", rev: 0 })}\n`);
    assert.equal(Object.hasOwn(JSON.parse(jsonBody.stdout), "text"), false);
    assert.equal(await fs.readFile(path.join(dir, "notes", "json-body.md"), "utf8"), "Json.\n");

    const disk = path.join(dir, "from-disk.txt");
    await fs.writeFile(disk, "From disk.\n");
    const fromFile = await run(
      ["--port", String(port), "--user", "user", "--repo", "docs", "create", "notes/from-disk", "--file", disk],
      {},
      "Ignored.\n",
    );
    assert.equal(fromFile.code, 0);
    assert.equal(fromFile.stdout, "notes/from-disk.md\n");
    assert.equal(fromFile.stderr, "rev 0\n");
    assert.equal(fromFile.stdout.includes("From disk."), false);
    assert.equal(await fs.readFile(path.join(dir, "notes", "from-disk.md"), "utf8"), "From disk.\n");

    const blank = path.join(dir, "blank-body.txt");
    await fs.writeFile(blank, "");
    const blankDoc = await run(
      ["--port", String(port), "--user", "user", "--repo", "docs", "create", "notes/blank-body", "--file", blank],
      {},
      "Ignored.\n",
    );
    assert.equal(blankDoc.code, 0);
    assert.equal(await fs.readFile(path.join(dir, "notes", "blank-body.md"), "utf8"), "");

    const gate = await trap();
    try {
      const missingFile = path.join(dir, "no-such-body.txt");
      const missing = await run([
        "--port", String(gate.port),
        "--user", "user",
        "--repo", "docs",
        "create",
        "notes/missing-body",
        "--file",
        missingFile,
      ]);
      assert.equal(missing.code, 2);
      assert.equal(missing.stdout, "");
      assert.equal(missing.stderr, `viewmark: cannot read ${missingFile}\n`);
      await assert.rejects(() => fs.lstat(path.join(dir, "notes", "missing-body.md")));

      const asDir = await run([
        "--port", String(gate.port),
        "--user", "user",
        "--repo", "docs",
        "create",
        "notes/dir-body",
        "--file",
        dir,
      ]);
      assert.equal(asDir.code, 2);
      assert.equal(asDir.stdout, "");
      assert.equal(asDir.stderr, `viewmark: cannot read ${dir}\n`);
      await assert.rejects(() => fs.lstat(path.join(dir, "notes", "dir-body.md")));

      const secret = path.join(dir, "secret-body.txt");
      await fs.writeFile(secret, "nope\n");
      await fs.chmod(secret, 0);
      try {
        const denied = await run([
          "--port", String(gate.port),
          "--user", "user",
          "--repo", "docs",
          "create",
          "notes/secret-body",
          "--file",
          secret,
        ]);
        assert.equal(denied.code, 2);
        assert.equal(denied.stdout, "");
        assert.equal(denied.stderr, `viewmark: cannot read ${secret}\n`);
      } finally {
        await fs.chmod(secret, 0o644);
      }
      await assert.rejects(() => fs.lstat(path.join(dir, "notes", "secret-body.md")));

      for (const fileArg of ["", "--file="]) {
        const args = ["--port", String(gate.port), "--user", "user", "--repo", "docs", "create", "notes/empty-flag"];
        if (fileArg === "") args.push("--file", "");
        else args.push(fileArg);
        const emptyFile = await run(args);
        assert.equal(emptyFile.code, 2, JSON.stringify(fileArg));
        assert.equal(emptyFile.stdout, "");
        assert.equal(emptyFile.stderr, "viewmark: empty file\n");
      }
      await assert.rejects(() => fs.lstat(path.join(dir, "notes", "empty-flag.md")));
      assert.equal(gate.hits.length, 0);
    } finally {
      await gate.close();
    }
  });
});

test("create lowercases each segment and turns other characters into dashes, reuses a directory stored under another spelling, and a document already stored keeps its path", async () => {
  await withDocs(async ({ dir, port }) => {
    const args = (...rest) => ["--port", String(port), "--user", "user", "--repo", "docs", "create", ...rest];
    const created = await run(args("Test Page"));
    assert.equal(created.code, 0);
    assert.equal(created.stdout, "test-page.md\n");
    assert.equal(created.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "test-page.md"), "utf8"), "");
    await assert.rejects(() => fs.lstat(path.join(dir, "Test Page.md")));

    const json = await run(["--json", ...args("Plan (draft).md")]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: "plan-draft.md", rev: 0 })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "plan-draft.md"), "utf8"), "");
    await assert.rejects(() => fs.lstat(path.join(dir, "Plan (draft).md")));

    const nested = await run(args("notes/My Notes"));
    assert.equal(nested.code, 0);
    assert.equal(nested.stdout, "notes/my-notes.md\n");
    assert.equal(nested.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "my-notes.md"), "utf8"), "");

    const versioned = await run(args("my_notes.v2"));
    assert.equal(versioned.stdout, "my-notes-v2.md\n");
    assert.equal(await fs.readFile(path.join(dir, "my-notes-v2.md"), "utf8"), "");

    const apple = await run(args("Äpfel.md"));
    assert.equal(apple.code, 0);
    assert.equal(apple.stdout, "äpfel.md\n");
    assert.equal(await fs.readFile(path.join(dir, "äpfel.md"), "utf8"), "");

    const again = await run(args("test-page.md"));
    assert.equal(again.code, 0);
    assert.equal(again.stdout, "test-page-2.md\n");
    assert.equal(again.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "test-page.md"), "utf8"), "");
    assert.equal(await fs.readFile(path.join(dir, "test-page-2.md"), "utf8"), "");
    const jsonAgain = await run(["--json", ...args("TEST PAGE")]);
    assert.equal(jsonAgain.code, 0);
    assert.equal(jsonAgain.stderr, "");
    assert.equal(jsonAgain.stdout, `${JSON.stringify({ path: "test-page-3.md", rev: 0 })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "test-page.md"), "utf8"), "");
    assert.equal(await fs.readFile(path.join(dir, "test-page-3.md"), "utf8"), "");

    const hello = await run(args("Hello"));
    assert.equal(hello.code, 0);
    assert.equal(hello.stdout, "hello-2.md\n");
    assert.equal(hello.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);
    assert.equal(await fs.readFile(path.join(dir, "hello-2.md"), "utf8"), "");

    const bang = await run(args("!!!"));
    assert.equal(bang.code, shellStatus(400));
    assert.equal(bang.stdout, "");
    assert.equal(bang.stderr, "error 400\n");
    await assert.rejects(() => fs.lstat(path.join(dir, "!!!.md")));

    const tickets = await run(args("tickets/Hello"));
    assert.equal(tickets.code, shellStatus(400));
    assert.equal(tickets.stdout, "");
    await assert.rejects(() => fs.lstat(path.join(dir, "tickets", "Hello.md")));
    await assert.rejects(() => fs.lstat(path.join(dir, "tickets", "hello.md")));

    await fs.writeFile(path.join(dir, "Kept Name.md"), "kept\n");
    const shown = await run(["--port", String(port), "--user", "user", "--repo", "docs", "show", "Kept Name.md"]);
    assert.equal(shown.code, 0);
    assert.equal(shown.stdout, "kept\n");
    assert.equal(await fs.readFile(path.join(dir, "Kept Name.md"), "utf8"), "kept\n");
    await assert.rejects(() => fs.lstat(path.join(dir, "kept-name.md")));
    const kept = await run(args("Kept Name"));
    assert.equal(kept.code, 0, kept.stderr);
    assert.equal(kept.stdout, "kept-name-2.md\n");
    assert.equal(kept.stderr, "rev 0\n");
    assert.equal(await fs.readFile(path.join(dir, "Kept Name.md"), "utf8"), "kept\n");
    assert.equal(await fs.readFile(path.join(dir, "kept-name-2.md"), "utf8"), "");
    await assert.rejects(() => fs.lstat(path.join(dir, "kept-name.md")));

    await fs.mkdir(path.join(dir, "keep"));
    await fs.writeFile(path.join(dir, "keep", "k.md"), "k\n");
    const moved = await run(["--port", String(port), "--user", "user", "--repo", "docs", "move", "Kept Name.md", "--dir", "keep"]);
    assert.equal(moved.code, 0, moved.stderr);
    assert.equal(moved.stdout, "keep/Kept Name.md\n");
    assert.equal(await fs.readFile(path.join(dir, "keep", "Kept Name.md"), "utf8"), "kept\n");
    await assert.rejects(() => fs.lstat(path.join(dir, "keep", "kept-name.md")));

    await fs.mkdir(path.join(dir, "My Notes"));
    await fs.writeFile(path.join(dir, "My Notes", "keep.md"), "k\n");
    const reused = await run(args("my-notes/Page"));
    assert.equal(reused.code, 0, reused.stderr);
    assert.equal(reused.stdout, "My Notes/page.md\n");
    assert.equal(await fs.readFile(path.join(dir, "My Notes", "page.md"), "utf8"), "");
    await assert.rejects(() => fs.lstat(path.join(dir, "my-notes")));

    await fs.mkdir(path.join(dir, "My_Notes"));
    const clash = await run(args("my-notes/other"));
    assert.equal(clash.code, shellStatus(409));
    assert.equal(clash.stdout, "");
    await assert.rejects(() => fs.lstat(path.join(dir, "my-notes")));
    await assert.rejects(() => fs.lstat(path.join(dir, "My Notes", "other.md")));
    await assert.rejects(() => fs.lstat(path.join(dir, "My_Notes", "other.md")));
  });
});

function editArgs(port, path, extra = []) {
  return ["--port", String(port), "--user", "user", "--repo", "docs", "edit", path, ...extra];
}

test("edit applies a unified diff and prints the text and rev, a slice places a repeated hunk, and a bad flag or diff exits 2 without a socket", async () => {
  const gate = await trap();
  try {
    const rejected = [
      ["--rev", "0"],
      ["--find", "hello", "--replace", "hi"],
      ["--replace", "hi"],
      ["--start", "1:0"],
      ["--start", "nope", "--end", "1:1"],
    ];
    for (const flags of rejected) {
      const res = await run(
        ["--port", String(gate.port), "--user", "user", "--repo", "docs", "edit", "hello.md", ...flags],
        {},
        diffText([["-hello line", "+hi line"]]),
      );
      assert.equal(res.code, 2, flags.join(" "));
      assert.equal(res.stdout, "", flags.join(" "));
    }
    const invalid = await run(
      ["--port", String(gate.port), "--user", "user", "--repo", "docs", "edit", "hello.md"],
      {},
      "not a diff\n",
    );
    assert.equal(invalid.code, 2);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "viewmark: invalid diff\n");
    const bare = await run(
      ["--port", String(gate.port), "--user", "user", "--repo", "docs", "edit", "hello.md"],
      {},
      "@@\n+only\n",
    );
    assert.equal(bare.code, 2);
    assert.equal(bare.stderr, "viewmark: hunk has no context\n");
    const empty = await run(
      ["--port", String(gate.port), "--user", "user", "--repo", "docs", "edit", "hello.md"],
      {},
      "diff --git a b\n--- a\n+++ b\n",
    );
    assert.equal(empty.code, 0);
    assert.equal(empty.stdout, "");
    assert.equal(empty.stderr, "");
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withDocs(async ({ dir, port }) => {
    const body = "Alpha\nBeta\nGamma\n";
    await fs.writeFile(path.join(dir, "greek.md"), body);
    const edited = await run(
      editArgs(port, "greek.md"),
      {},
      diffText([["-Beta", "-Gamma", "+Beta", "+Delta"]]),
    );
    assert.equal(edited.code, 0);
    assert.equal(edited.stdout, "Alpha\nBeta\nDelta\n");
    assert.equal(edited.stderr, "rev 1\n");
    assert.equal(await fs.readFile(path.join(dir, "greek.md"), "utf8"), "Alpha\nBeta\nDelta\n");

    const cleared = await run(
      editArgs(port, "hello.md"),
      {},
      diffText([["-second line", "+line"]]),
    );
    assert.equal(cleared.code, 0);
    assert.equal(cleared.stdout, "hello line\nline\n");
    assert.equal(cleared.stderr, "rev 1\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), "hello line\nline\n");

    await fs.writeFile(path.join(dir, "overlap.md"), "aaa\n");
    const once = await run(
      ["--json", ...editArgs(port, "overlap.md")],
      {},
      diffText([["-aaa", "+ba"]]),
    );
    assert.equal(once.code, 0);
    assert.equal(once.stderr, "");
    assert.equal(once.stdout, `${JSON.stringify({ path: "overlap.md", rev: 1, text: "ba\n" })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "overlap.md"), "utf8"), "ba\n");

    const absent = await run(editArgs(port, "missing.md"), {}, diffText([["-a", "+b"]]));
    assert.equal(absent.code, shellStatus(404));
    assert.equal(absent.stdout, "");
    assert.equal(absent.stderr, "error 404\n");

    const ranged = "one\ntwo\none\n";
    await fs.writeFile(path.join(dir, "repeat.md"), ranged);
    const many = await run(editArgs(port, "repeat.md"), {}, diffText([["-one", "+ONE"]]));
    assert.equal(many.code, 2);
    assert.equal(many.stdout, "");
    assert.equal(many.stderr, "matches 2\n");
    assert.equal(await fs.readFile(path.join(dir, "repeat.md"), "utf8"), ranged);
    const third = await run(
      editArgs(port, "repeat.md", ["--start", "3:0", "--end", "3:3"]),
      {},
      diffText([["-one", "+ONE"]]),
    );
    assert.equal(third.code, 0);
    assert.equal(third.stdout, "one\ntwo\nONE\n");
    assert.equal(third.stderr, "rev 1\n");
    const flipped = await run(
      editArgs(port, "repeat.md", ["--start", "3:3", "--end", "3:0"]),
      {},
      diffText([["-ONE", "+one"]]),
    );
    assert.equal(flipped.code, 0);
    assert.equal(flipped.stdout, ranged);
    assert.equal(await fs.readFile(path.join(dir, "repeat.md"), "utf8"), ranged);
  });
});

test("a diff publishes one splice per hunk and skips text between them", async () => {
  await withDocs(async ({ dir, port }) => {
    const body = "Alpha\n\nBeta\n\nGamma\n";
    const next = "A\n\nBeta\n\nG\n";
    await fs.writeFile(path.join(dir, "gap.md"), body);
    await fs.writeFile(path.join(dir, "gap-json.md"), body);
    const watcher = await hello(port, "watch");
    try {
      await openDoc(watcher, "watch", "gap.md");
      const edited = await run(
        editArgs(port, "gap.md"),
        {},
        diffText([["-Alpha", "+A"], ["-Gamma", "+G"]]),
      );
      assert.equal(edited.code, 0);
      assert.equal(edited.stdout, next);
      assert.equal(edited.stderr, "rev 2\n");
      assert.equal(await fs.readFile(path.join(dir, "gap.md"), "utf8"), next);
      const first = await watcher.next((msg) => msg.type === "doc" && msg.path === "gap.md");
      const second = await watcher.next((msg) => msg.type === "doc" && msg.path === "gap.md");
      assert.equal(first.actor, "user");
      assert.equal(second.actor, "user");
      assert.equal(first.text.includes("Gamma"), false);
      assert.equal(first.text.includes("Beta"), true);
      assert.ok(first.from > body.indexOf("Beta"));
      assert.equal(second.text, next);
      assert.ok(second.to <= body.indexOf("Beta"));
      let cursor = body.indexOf("Beta") + 1;
      for (const msg of [first, second]) {
        if (cursor <= msg.from) continue;
        if (cursor >= msg.to) cursor = cursor - (msg.to - msg.from) + msg.inserted.length;
        else cursor = msg.from + msg.inserted.length;
      }
      assert.equal(next[cursor], "e");
      assert.equal(cursor, next.indexOf("Beta") + 1);

      const json = await run(
        ["--json", ...editArgs(port, "gap-json.md")],
        {},
        diffText([["-Alpha", "+A"], ["-Gamma", "+G"]]),
      );
      assert.equal(json.code, 0);
      assert.equal(json.stderr, "");
      assert.equal(json.stdout, `${JSON.stringify({ path: "gap-json.md", rev: 2, text: next })}\n`);
    } finally {
      watcher.ws.close();
    }
  });
});

test("a Gamma change leaves a Beta hunk applicable, and a held Beta span names that user", async () => {
  await withDocs(async ({ dir, port }) => {
    const body = "Alpha\nBeta\nGamma\n";
    await fs.writeFile(path.join(dir, "greek.md"), body);
    await fs.writeFile(path.join(dir, "held.md"), body);
    const gamma = await run(editArgs(port, "greek.md"), {}, diffText([["-Gamma", "+Gone"]]));
    assert.equal(gamma.code, 0);
    assert.equal(gamma.stdout, "Alpha\nBeta\nGone\n");
    const beta = await run(
      editArgs(port, "greek.md", ["--start", "2:0", "--end", "2:4"]),
      {},
      diffText([["-Beta", "+Bee"]]),
    );
    assert.equal(beta.code, 0);
    assert.equal(beta.stdout, "Alpha\nBee\nGone\n");
    assert.equal(beta.stderr, "rev 2\n");
    assert.equal(await fs.readFile(path.join(dir, "greek.md"), "utf8"), "Alpha\nBee\nGone\n");

    const holder = await hello(port, "holder");
    try {
      const opened = await openDoc(holder, "holder", "held.md");
      const at = opened.text.indexOf("Beta");
      holder.send({
        type: "lock",
        username: "holder",
        path: "held.md",
        anchor: at,
        cursor: at + 4,
        rev: opened.rev,
      });
      await holder.next((msg) => msg.type === "locks" && msg.path === "held.md");
      const blocked = await run(editArgs(port, "held.md"), {}, diffText([["-Beta", "+Bee"]]));
      assert.equal(blocked.code, shellStatus(409));
      assert.equal(blocked.stdout, body);
      assert.equal(blocked.stderr, "rev 0\nconflict\nheld by holder\n");
      assert.equal(await fs.readFile(path.join(dir, "held.md"), "utf8"), body);
      const json = await run(
        ["--json", ...editArgs(port, "held.md")],
        {},
        diffText([["-Beta", "+Bee"]]),
      );
      assert.equal(json.code, shellStatus(409));
      assert.equal(json.stderr, "");
      assert.equal(
        json.stdout,
        `${JSON.stringify({ path: "held.md", rev: 0, text: body, error: "conflict", heldBy: "holder" })}\n`,
      );
    } finally {
      holder.ws.close();
    }
  });
});

test("edit whose old lines are missing exits 409 with context, a range past the end is 400, and a held span exits 409 held by that user", async () => {
  await withDocs(async ({ dir, port }) => {
    const missing = await run(editArgs(port, "hello.md"), {}, diffText([["-missing", "+x"]]));
    assert.equal(missing.code, shellStatus(409));
    assert.equal(missing.stdout, HELLO);
    assert.equal(missing.stderr, "rev 0\ncontext\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);

    const json = await run(
      ["--json", ...editArgs(port, "hello.md")],
      {},
      diffText([["-missing", "+x"]]),
    );
    assert.equal(json.code, shellStatus(409));
    assert.equal(json.stderr, "");
    assert.equal(
      json.stdout,
      `${JSON.stringify({ path: "hello.md", rev: 0, text: HELLO, error: "context" })}\n`,
    );

    const past = await run(
      editArgs(port, "hello.md", ["--start", "9:0", "--end", "9:1"]),
      {},
      diffText([["-hello line", "+x"]]),
    );
    assert.equal(past.code, shellStatus(400));
    assert.equal(past.stdout, "");
    assert.equal(past.stderr, "error 400\n");
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);

    const holder = await hello(port, "holder");
    const opened = await openDoc(holder, "holder", "notes/draft.md");
    holder.send({
      type: "lock",
      username: "holder",
      path: "notes/draft.md",
      anchor: 0,
      cursor: opened.text.length,
      rev: opened.rev,
    });
    await holder.next((msg) => msg.type === "locks" && msg.path === "notes/draft.md");
    const later = await run(
      ["--port", String(port), "--user", "other", "--repo", "docs", "edit", "notes/draft.md"],
      {},
      diffText([["-a draft", "+nope"]]),
    );
    assert.equal(later.code, shellStatus(409));
    assert.equal(later.stdout, DRAFT);
    assert.equal(later.stderr, "rev 0\nconflict\nheld by holder\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft.md"), "utf8"), DRAFT);
    holder.ws.close();
  });
});

test("edit whose old lines match twice or overlap exits 2 and writes nothing", async () => {
  await withDocs(async ({ dir, port }) => {
    const watcher = await hello(port, "watch");
    await openDoc(watcher, "watch", "hello.md");
    await fs.writeFile(path.join(dir, "lines.md"), "line\nline\n");
    const many = await run(editArgs(port, "lines.md"), {}, diffText([["-line", "+row"]]));
    assert.equal(many.code, 2);
    assert.equal(many.stdout, "");
    assert.equal(many.stderr, "matches 2\n");
    await listed(watcher);
    assert.equal(sawOwnEdit(watcher.queue, "user"), false);
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);
    assert.equal(await fs.readFile(path.join(dir, "lines.md"), "utf8"), "line\nline\n");

    await fs.writeFile(path.join(dir, "triple.md"), "a\na\na\n");
    const repeated = await run(editArgs(port, "triple.md"), {}, diffText([["-a", "-a", "+b"]]));
    assert.equal(repeated.code, 2);
    assert.equal(repeated.stdout, "");
    assert.equal(repeated.stderr, "matches 2\n");
    assert.equal(await fs.readFile(path.join(dir, "triple.md"), "utf8"), "a\na\na\n");

    await fs.writeFile(path.join(dir, "pair.md"), "Alpha\nBeta\n");
    const overlap = await run(
      editArgs(port, "pair.md"),
      {},
      diffText([["-Alpha", "-Beta"], ["-Beta"]]),
    );
    assert.equal(overlap.code, 2);
    assert.equal(overlap.stdout, "");
    assert.equal(overlap.stderr, "overlap\n");
    assert.equal(await fs.readFile(path.join(dir, "pair.md"), "utf8"), "Alpha\nBeta\n");
    watcher.ws.close();
  });
});

test("edit that changes no bytes exits 0 at the same rev and publishes nothing", async () => {
  await withDocs(async ({ dir, port }) => {
    const watcher = await hello(port, "watch");
    await openDoc(watcher, "watch", "hello.md");
    const same = await run(editArgs(port, "hello.md"), {}, diffText([[" hello line"]]));
    assert.equal(same.code, 0);
    assert.equal(same.stdout, HELLO);
    assert.equal(same.stderr, "rev 0\n");
    const json = await run(
      ["--json", ...editArgs(port, "hello.md")],
      {},
      diffText([["-hello line", "+hello line"]]),
    );
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: "hello.md", rev: 0, text: HELLO })}\n`);
    await listed(watcher);
    assert.equal(sawOwnEdit(watcher.queue, "user"), false);
    assert.equal(await fs.readFile(path.join(dir, "hello.md"), "utf8"), HELLO);
    watcher.ws.close();
  });
});

test("--user or VIEWMARK_USER is required and the flag wins, a bad name exits 2 without a socket, and a dead port exits 1", async () => {
  assert.equal(validUsername("a\0b"), false);
  assert.equal(validUsername(""), false);
  assert.equal(validUsername("writer"), true);

  const gate = await trap();
  try {
    const cases = [
      ["list", "--port", String(gate.port)],
      ["list", "--port", String(gate.port), "--user", ""],
      ["list", "--port", String(gate.port), "--user", "a<b"],
      ["list", "--port", String(gate.port), "--user", "a>b"],
      ["list", "--port", String(gate.port), "--user", "a\nb"],
      ["list", "--port", String(gate.port), "--user", "a\rb"],
    ];
    for (const args of cases) {
      const started = Date.now();
      const res = await run(args);
      assert.equal(res.code, 2, args.join(" "));
      assert.ok(Date.now() - started < 1000);
    }
    const fromEnv = await run(["list", "--port", String(gate.port)], { VIEWMARK_USER: "a<b" });
    assert.equal(fromEnv.code, 2);
    const emptyEnv = await run(["list", "--port", String(gate.port)], { VIEWMARK_USER: "" });
    assert.equal(emptyEnv.code, 2);
    const flagWinsInvalid = await run(["list", "--port", String(gate.port), "--user", ""], {
      VIEWMARK_USER: "user",
    });
    assert.equal(flagWinsInvalid.code, 2);
    assert.equal(gate.hits.length, 0);

    const closed = gate.port;
    await gate.close();
    const deadStarted = Date.now();
    const dead = await run(["--port", String(closed), "--user", "user", "--repo", "docs", "list"]);
    assert.equal(dead.code, 1);
    assert.equal(dead.stderr, "");
    assert.ok(Date.now() - deadStarted < 4000);
  } catch (err) {
    gate.close();
    throw err;
  }

  await withDocs(async ({ dir, port }) => {
    const fromEnv = await run(
      ["--port", String(port), "--repo", "docs", "edit", "hello.md"],
      { VIEWMARK_USER: "envuser" },
      diffText([["-hello line", "+howdy line"]]),
    );
    assert.equal(fromEnv.code, 0);
    assert.equal(fromEnv.stdout, "howdy line\nsecond line\n");

    const flagged = await run(
      [
        "--user", "flaguser",
        "--port", String(port),
        "--repo", "docs",
        "edit", "notes/draft.md",
      ],
      { VIEWMARK_USER: "envuser" },
      diffText([["-a draft", "+flagged"]]),
    );
    assert.equal(flagged.code, 0);
    assert.equal(flagged.stdout, "flagged\n");

    const shown = await run(["--port", String(port), "show", "notes/draft.md"], { VIEWMARK_USER: "a<b" });
    assert.equal(shown.code, 2);
    const override = await run(["--user", "user", "--repo", "docs", "--port", String(port), "show", "notes/draft.md"], {
      VIEWMARK_USER: "a<b",
    });
    assert.equal(override.code, 0);
    assert.equal(override.stdout, "flagged\n");
  });
});

test("a hub that sends only a ping makes the command exit 1 after about five seconds, and the command answers the ping with pong", { timeout: 20000 }, async () => {
  const messages = [];
  let peer = null;
  const server = http.createServer();
  server.on("upgrade", (req, socket) => {
    peer = socket;
    const key = req.headers["sec-websocket-key"];
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n` +
        "\r\n",
    );
    const parser = createParser({
      requireMask: true,
      onText(payload) {
        messages.push(JSON.parse(payload.toString("utf8")));
      },
      onPing(payload) {
        socket.write(encodeFrame(0xa, payload));
      },
      onClose() {
        socket.end();
      },
      onError() {
        socket.destroy();
      },
    });
    socket.on("data", (chunk) => parser.push(chunk));
    socket.on("error", () => {});
    socket.on("close", () => {
      if (peer === socket) peer = null;
    });
    setTimeout(() => {
      if (socket.destroyed) return;
      socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify({ type: "ping" }))));
    }, 50);
  });
  await listen(server);
  try {
    const started = Date.now();
    const res = await run(["--port", String(server.address().port), "--user", "user", "--repo", "docs", "list"]);
    const elapsed = Date.now() - started;
    assert.equal(res.code, 1);
    assert.equal(res.stdout, "");
    assert.ok(elapsed >= 4500 && elapsed < 9000, String(elapsed));
    assert.deepEqual(messages.map((msg) => msg.type), ["hello", "repo", "list", "pong"]);
    assert.equal(messages[1].name, "docs");
    assert.equal(messages[3].username, "user");
  } finally {
    peer?.destroy();
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

const A = "aaaaaaaa";
const B = "bbbbbbbb";
const C = "cccccccc";
const D = "dddddddd";
const E = "eeeeeeee";
const Z = "zzzzzzzz";
const T0 = "2020-01-01T00:00:00.000Z";
const T1 = "2020-01-01T00:00:01.000Z";
const T2 = "2020-01-01T00:00:02.000Z";
const T3 = "2020-01-01T00:00:03.000Z";
const SEED_ID = "seedmark";
const SEED_CREATED = "2026-10-05T00:00:00.000Z";
const SEED_TICKET = {
  id: SEED_ID,
  title: "Markdown in a ticket",
  state: "new",
  type: "task",
  priority: "medium",
  assignee: "",
  parent: "",
  depends: [],
  reporter: "Viewmark",
  created: SEED_CREATED,
};
const SEED_LINE = `${SEED_ID}\t${SEED_CREATED}\tnew\ttask\tmedium\tMarkdown in a ticket\n`;
const BODY = "Keep me\n\ntitle: not a header\n";

function ticketErr(fields, conflict = false) {
  const parent = fields.parent === "" ? "parent" : `parent ${fields.parent}`;
  const depends = fields.depends.length === 0 ? "depends" : `depends ${fields.depends.join(",")}`;
  const type = fields.type ?? "task";
  const priority = fields.priority ?? "medium";
  const lines = [
    `rev ${fields.rev}`,
    `title ${fields.title}`,
    `state ${fields.state}`,
    `type ${type}`,
    `priority ${priority}`,
    ...(fields.assignee ? [`assignee ${fields.assignee}`] : []),
    parent,
    depends,
    `reporter ${fields.reporter}`,
    `created ${fields.created}`,
  ];
  if (conflict) lines.push("conflict");
  return `${lines.join("\n")}\n`;
}

function ticketJson(fields) {
  return {
    id: fields.id,
    path: fields.path,
    rev: fields.rev,
    title: fields.title,
    state: fields.state,
    type: fields.type ?? "task",
    priority: fields.priority ?? "medium",
    assignee: fields.assignee ?? "",
    parent: fields.parent,
    depends: fields.depends,
    reporter: fields.reporter,
    created: fields.created,
    text: fields.text,
  };
}

async function runFast(args, extraEnv, input) {
  const started = Date.now();
  const res = await run(args, extraEnv, input);
  assert.ok(Date.now() - started < 4000, `${args.join(" ")} took ${Date.now() - started}ms`);
  return res;
}

async function withHub(fn) {
  const state = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-state-"));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-docs-"));
  const server = await start(0, state);
  try {
    await registerRepo(server.address().port, "docs", "Docs", dir);
    await fn({ dir, port: server.address().port });
  } finally {
    await closeServer(server);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(state, { recursive: true, force: true });
  }
}

async function writeTicket(dir, fields) {
  const text = composeTicket({
    parent: "",
    depends: [],
    body: "",
    reporter: "indexer",
    state: "new",
    type: "task",
    priority: "medium",
    ...fields,
  });
  assert.ok(text);
  await fs.mkdir(path.join(dir, "tickets"), { recursive: true });
  await fs.writeFile(path.join(dir, "tickets", `${fields.id}.md`), text);
  return text;
}

function ticketArgs(port, args, user = "user") {
  return ["--port", String(port), "--user", user, "--repo", "docs", ...args];
}

async function captureCreates(args) {
  const messages = [];
  let peer = null;
  const server = http.createServer();
  server.on("upgrade", (req, socket) => {
    peer = socket;
    const key = req.headers["sec-websocket-key"];
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n` +
        "\r\n",
    );
    const parser = createParser({
      requireMask: true,
      onText(payload) {
        const msg = JSON.parse(payload.toString("utf8"));
        messages.push(msg);
        if (msg.type !== "ticket.create") return;
        socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify({
          type: "file",
          path: "tickets/aaaaaaaa.md",
          rev: 0,
          text: "",
          ticket: {
            id: "aaaaaaaa",
            title: msg.title,
            state: msg.state || "new",
            type: msg.ticketType || "task",
            priority: msg.priority || "medium",
            parent: "",
            depends: [],
            reporter: "user",
            created: "2026-10-04T00:00:00.000Z",
          },
        }))));
      },
      onPing(payload) {
        socket.write(encodeFrame(0xa, payload));
      },
      onClose() {
        socket.end();
      },
      onError() {
        socket.destroy();
      },
    });
    socket.on("data", (chunk) => parser.push(chunk));
    socket.on("error", () => {});
  });
  await listen(server);
  try {
    const res = await runFast(["--port", String(server.address().port), "--user", "user", "--repo", "docs", ...args]);
    return { res, messages };
  } finally {
    peer?.destroy();
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

async function assertNoTicketBroadcast(watcher) {
  watcher.send({ type: "list", username: "watch" });
  const next = await watcher.next((msg) => msg.type === "docs" || msg.type === "tickets" || msg.type === "ticket");
  assert.equal(next.type, "docs");
}

test("ticket list prints id, created, state, type, priority, and title for each open ticket, --closed adds closed tickets, and --json prints {tickets}", async () => {
  const gate = await trap();
  try {
    const cases = [
      ["--port", String(gate.port), "ticket", "list"],
      ["--port", String(gate.port), "--user", "user", "--repo", "docs", "ticket"],
      ["--port", String(gate.port), "--user", "user", "--repo", "docs", "ticket", "nope"],
      ["--port", String(gate.port), "--user", "user", "--repo", "docs", "ticket", "list", "extra"],
      ["--port", String(gate.port), "--user", "user", "--repo", "docs", "ticket", "list", "--closed=yes"],
    ];
    for (const args of cases) {
      const res = await runFast(args);
      assert.equal(res.code, 2, args.join(" "));
      assert.equal(res.stdout, "");
    }
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withHub(async ({ dir, port }) => {
    const empty = await runFast(ticketArgs(port, ["ticket", "list"]));
    assert.equal(empty.code, 0);
    assert.equal(empty.stdout, SEED_LINE);
    assert.equal(empty.stderr, "");
    const emptyJson = await runFast(["--json", ...ticketArgs(port, ["ticket", "list", "--closed"])]);
    assert.equal(emptyJson.code, 0);
    assert.equal(emptyJson.stderr, "");
    assert.equal(emptyJson.stdout, `${JSON.stringify({ tickets: [SEED_TICKET] })}\n`);

    await writeTicket(dir, { id: Z, title: "Has spaces", state: "in progress", created: T3 });
    await writeTicket(dir, { id: A, title: "Alpha", state: "closed", created: T0 });
    await writeTicket(dir, { id: B, title: "Beta", created: T0 });
    await writeTicket(dir, {
      id: C,
      title: "See",
      state: "triaged",
      parent: B,
      depends: [Z, A],
      created: T1,
      body: BODY,
    });

    const docs = await runFast(ticketArgs(port, ["list"]));
    assert.equal(docs.code, 0);
    assert.equal(docs.stdout, "welcome.md\n");
    assert.equal(docs.stderr, "");

    const listed = await runFast(ticketArgs(port, ["ticket", "list"]));
    assert.equal(listed.code, 0);
    assert.equal(listed.stderr, "");
    assert.equal(listed.stdout, [
      `${B}\t${T0}\tnew\ttask\tmedium\tBeta\n`,
      `${C}\t${T1}\ttriaged\ttask\tmedium\tSee\n`,
      `${Z}\t${T3}\tin progress\ttask\tmedium\tHas spaces\n`,
      SEED_LINE,
    ].join(""));

    const closed = await runFast(ticketArgs(port, ["--closed", "ticket", "list"]));
    assert.equal(closed.code, 0);
    assert.equal(closed.stderr, "");
    assert.equal(closed.stdout, [
      `${A}\t${T0}\tclosed\ttask\tmedium\tAlpha\n`,
      `${B}\t${T0}\tnew\ttask\tmedium\tBeta\n`,
      `${C}\t${T1}\ttriaged\ttask\tmedium\tSee\n`,
      `${Z}\t${T3}\tin progress\ttask\tmedium\tHas spaces\n`,
      SEED_LINE,
    ].join(""));

    const json = await runFast(["--json", ...ticketArgs(port, ["ticket", "list"])]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    const open = JSON.parse(json.stdout);
    assert.deepEqual(open, {
      tickets: [
        { id: B, title: "Beta", state: "new", type: "task", priority: "medium", assignee: "", parent: "", depends: [], reporter: "indexer", created: T0 },
        {
          id: C,
          title: "See",
          state: "triaged",
          type: "task",
          priority: "medium",
          assignee: "",
          parent: B,
          depends: [A, Z],
          reporter: "indexer",
          created: T1,
        },
        {
          id: Z,
          title: "Has spaces",
          state: "in progress",
          type: "task",
          priority: "medium",
          assignee: "",
          parent: "",
          depends: [],
          reporter: "indexer",
          created: T3,
        },
        SEED_TICKET,
      ],
    });
    for (const ticket of open.tickets) {
      assert.deepEqual(Object.keys(ticket), ["id", "title", "state", "type", "priority", "assignee", "parent", "depends", "reporter", "created"]);
    }

    const all = await runFast(ticketArgs(port, ["ticket", "--json", "list", "--closed"]));
    assert.equal(all.stderr, "");
    const parsed = JSON.parse(all.stdout);
    assert.deepEqual(parsed.tickets.map((ticket) => ticket.id), [A, B, C, Z, SEED_ID]);
    assert.equal(parsed.tickets[0].state, "closed");
    assert.deepEqual(parsed.tickets[1].depends, []);
    assert.deepEqual(parsed.tickets[2].depends, [A, Z]);
  });
});

test("ticket show prints the body on stdout and the fields on stderr, a bad id exits 2 without a socket, and a missing ticket exits 404", async () => {
  const gate = await trap();
  try {
    const cases = [
      ["ticket", "show"],
      ["ticket", "show", "ab"],
      ["ticket", "show", "iiiiiiii"],
      ["ticket", "show", "aaaaaaaaa"],
      ["ticket", "show", "AAAAAAAA"],
      ["ticket", "show", "tickets/aaaaaaaa.md"],
      ["ticket", "show", A, "extra"],
    ];
    for (const args of cases) {
      const res = await runFast(["--port", String(gate.port), "--user", "user", "--repo", "docs", ...args]);
      assert.equal(res.code, 2, args.join(" "));
      assert.equal(res.stdout, "");
    }
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withHub(async ({ dir, port }) => {
    const full = await writeTicket(dir, {
      id: C,
      title: "See",
      state: "triaged",
      parent: B,
      depends: [Z, A],
      created: T1,
      body: BODY,
    });
    await writeTicket(dir, { id: A, title: "Alpha", state: "closed", created: T0, body: "" });
    await fs.writeFile(path.join(dir, "tickets", "ffffffff.md"), "nope\n");

    const shown = await runFast(ticketArgs(port, ["ticket", "show", C]));
    assert.equal(shown.code, 0);
    assert.equal(shown.stdout, BODY);
    assert.notEqual(shown.stdout, full);
    assert.equal(shown.stderr, ticketErr({
      rev: 0,
      title: "See",
      state: "triaged",
      parent: B,
      depends: [A, Z],
      reporter: "indexer",
      created: T1,
    }));

    const empty = await runFast(ticketArgs(port, ["ticket", "show", A]));
    assert.equal(empty.code, 0);
    assert.equal(empty.stdout, "");
    assert.equal(empty.stderr, ticketErr({
      rev: 0,
      title: "Alpha",
      state: "closed",
      parent: "",
      depends: [],
      reporter: "indexer",
      created: T0,
    }));

    const json = await runFast(["--json", ...ticketArgs(port, ["ticket", "show", C])]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    const parsed = JSON.parse(json.stdout);
    assert.deepEqual(Object.keys(parsed), [
      "id", "path", "rev", "title", "state", "type", "priority", "assignee", "parent", "depends", "reporter", "created", "text",
    ]);
    assert.deepEqual(parsed, ticketJson({
      id: C,
      path: `tickets/${C}.md`,
      rev: 0,
      title: "See",
      state: "triaged",
      parent: B,
      depends: [A, Z],
      reporter: "indexer",
      created: T1,
      text: BODY,
    }));

    const missing = await runFast(ticketArgs(port, ["ticket", "show", D]));
    assert.equal(missing.code, shellStatus(404));
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "error 404\n");
    const missingJson = await runFast(["--json", ...ticketArgs(port, ["ticket", "show", D])]);
    assert.equal(missingJson.code, shellStatus(404));
    assert.equal(missingJson.stdout, "");
    assert.equal(missingJson.stderr, "error 404\n");
    const garbage = await runFast(ticketArgs(port, ["ticket", "show", "ffffffff"]));
    assert.equal(garbage.code, shellStatus(404));
    assert.equal(garbage.stdout, "");
    assert.equal(garbage.stderr, "error 404\n");
  });
});

test("ticket create stores the trimmed title, the given or default state, type, and priority, and --user as reporter, and a bad flag exits 2 without a socket", async () => {
  const gate = await trap();
  try {
    const cases = [
      ["ticket", "create"],
      ["ticket", "create", "--title", ""],
      ["ticket", "create", "--title", "   "],
      ["ticket", "create", "--title", "Hello", "--state", "done"],
      ["ticket", "create", "--title", "Hello", "--state", ""],
      ["ticket", "create", "--title", "Hello", "--state", " new"],
      ["ticket", "create", "--title", "Hello", "--type", "nope"],
      ["ticket", "create", "--title", "Hello", "--type", ""],
      ["ticket", "create", "--title", "Hello", "--type", "Bug"],
      ["ticket", "create", "--title", "Hello", "--priority", "urgent"],
      ["ticket", "create", "--title", "Hello", "--priority", ""],
      ["ticket", "create", "--title", "Hello", "--priority", "Medium"],
      ["ticket", "create", "--title", "Hello", "extra"],
      ["ticket", "create", "--state", "new"],
    ];
    for (const args of cases) {
      const res = await runFast(["--port", String(gate.port), "--user", "user", "--repo", "docs", ...args]);
      assert.equal(res.code, 2, args.join(" "));
      assert.equal(res.stdout, "");
    }
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  const omitted = await captureCreates(["ticket", "create", "--title", "Hello"]);
  assert.equal(omitted.res.code, 0);
  const omittedCreate = omitted.messages.find((msg) => msg.type === "ticket.create");
  assert.equal(omittedCreate.title, "Hello");
  assert.equal(Object.hasOwn(omittedCreate, "priority"), false);
  const sentHigh = await captureCreates(["ticket", "create", "--title", "Hot", "--priority", "high"]);
  assert.equal(sentHigh.res.code, 0);
  const highCreate = sentHigh.messages.find((msg) => msg.type === "ticket.create");
  assert.equal(highCreate.priority, "high");
  assert.equal(Object.hasOwn(highCreate, "ticketType"), false);

  await withHub(async ({ dir, port }) => {
    const before = Date.now();
    const created = await runFast(ticketArgs(port, ["ticket", "create", "--title", "  Hello  "]));
    const after = Date.now();
    assert.equal(created.code, 0);
    assert.match(created.stdout, /^[23456789abcdefghjkmnpqrstuvwxyz]{8}\n$/);
    const id = created.stdout.trim();
    const lines = created.stderr.split("\n");
    assert.equal(lines[0], "rev 0");
    assert.equal(lines[1], "reporter user");
    assert.match(lines[2], /^created \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(lines[3], "");
    const stamp = lines[2].slice("created ".length);
    const stamped = Date.parse(stamp);
    assert.ok(stamped >= before && stamped <= after);
    const disk = parseTicket(id, await fs.readFile(path.join(dir, "tickets", `${id}.md`), "utf8"));
    assert.equal(disk.title, "Hello");
    assert.equal(disk.state, "new");
    assert.equal(disk.type, "task");
    assert.equal(disk.parent, "");
    assert.deepEqual(disk.depends, []);
    assert.equal(disk.reporter, "user");
    assert.equal(disk.created, stamp);
    assert.equal(disk.body, "");
    assert.equal(disk.priority, "medium");
    const shown = await runFast(ticketArgs(port, ["ticket", "show", id]));
    assert.equal(shown.stdout, "");
    assert.equal(shown.stderr, ticketErr({
      rev: 0,
      title: "Hello",
      state: "new",
      type: "task",
      parent: "",
      depends: [],
      reporter: "user",
      created: stamp,
    }));
    assert.match(shown.stderr, /state new\ntype task\npriority medium\n/);

    const hot = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Hot", "--priority=high"]));
    assert.equal(hot.code, 0);
    const hotId = hot.stdout.trim();
    const hotDisk = parseTicket(hotId, await fs.readFile(path.join(dir, "tickets", `${hotId}.md`), "utf8"));
    assert.equal(hotDisk.priority, "high");
    assert.equal(hotDisk.type, "task");
    assert.equal(hotDisk.state, "new");
    const hotShown = await runFast(ticketArgs(port, ["ticket", "show", hotId]));
    assert.match(hotShown.stderr, /type task\npriority high\n/);

    const bug = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Bug", "--type", "bug"]));
    assert.equal(bug.code, 0);
    const bugId = bug.stdout.trim();
    const bugDisk = parseTicket(bugId, await fs.readFile(path.join(dir, "tickets", `${bugId}.md`), "utf8"));
    assert.equal(bugDisk.type, "bug");
    assert.equal(bugDisk.state, "new");
    assert.equal(bugDisk.title, "Bug");
    assert.equal(bugDisk.body, "");
    const bugShown = await runFast(ticketArgs(port, ["ticket", "show", bugId]));
    assert.match(bugShown.stderr, /type bug\n/);

    const triaged = await runFast(ticketArgs(port, ["ticket", "create", "--title=Next", "--state=triaged"]));
    assert.equal(triaged.code, 0);
    assert.notEqual(triaged.stdout.trim(), id);
    const triagedId = triaged.stdout.trim();
    const triagedDisk = parseTicket(triagedId, await fs.readFile(path.join(dir, "tickets", `${triagedId}.md`), "utf8"));
    assert.equal(triagedDisk.title, "Next");
    assert.equal(triagedDisk.state, "triaged");
    assert.equal(triagedDisk.reporter, "user");

    const progress = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Fix  the  login", "--state", "in progress"]));
    assert.equal(progress.code, 0);
    const progressId = progress.stdout.trim();
    const progressDisk = parseTicket(progressId, await fs.readFile(path.join(dir, "tickets", `${progressId}.md`), "utf8"));
    assert.equal(progressDisk.title, "Fix  the  login");
    assert.equal(progressDisk.state, "in progress");

    const closed = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Done", "--state", "closed"]));
    assert.equal(closed.code, 0);
    const closedId = closed.stdout.trim();

    const listed = await runFast(ticketArgs(port, ["ticket", "list"]));
    assert.equal(listed.stderr, "");
    assert.equal(listed.stdout.includes(closedId), false);
    assert.equal(listed.stdout.includes(id), true);
    assert.equal(listed.stdout.includes(triagedId), true);
    assert.equal(listed.stdout.includes(progressId), true);
    const withClosed = await runFast(["--json", ...ticketArgs(port, ["ticket", "list", "--closed"])]);
    const all = JSON.parse(withClosed.stdout).tickets;
    assert.deepEqual(all.map((ticket) => ticket.id), [...all].sort((left, right) => {
      if (left.created < right.created) return -1;
      if (left.created > right.created) return 1;
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    }).map((ticket) => ticket.id));
    assert.equal(all.find((ticket) => ticket.id === closedId).state, "closed");
    assert.equal(all.find((ticket) => ticket.id === id).title, "Hello");

    const jsonBefore = Date.now();
    const json = await runFast(["--json", ...ticketArgs(port, ["ticket", "create", "--title", "Json"])]);
    const jsonAfter = Date.now();
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    const parsed = JSON.parse(json.stdout);
    assert.deepEqual(Object.keys(parsed), ["id", "path", "rev", "reporter", "created"]);
    assert.equal(parsed.rev, 0);
    assert.equal(parsed.reporter, "user");
    assert.equal(parsed.path, `tickets/${parsed.id}.md`);
    assert.match(parsed.id, /^[23456789abcdefghjkmnpqrstuvwxyz]{8}$/);
    assert.ok(Date.parse(parsed.created) >= jsonBefore && Date.parse(parsed.created) <= jsonAfter);
    assert.equal(json.stdout, `${JSON.stringify(parsed)}\n`);

    const flagged = await runFast(
      ["--user", "flaguser", "--port", String(port), "--repo", "docs", "ticket", "create", "--title", "Flagged"],
      { VIEWMARK_USER: "envuser" },
    );
    assert.equal(flagged.code, 0);
    assert.match(flagged.stderr, /^rev 0\nreporter flaguser\ncreated /);

    const fromEnv = await runFast(
      ["--port", String(port), "--repo", "docs", "ticket", "create", "--title", "From env"],
      { VIEWMARK_USER: "envuser" },
    );
    assert.equal(fromEnv.code, 0);
    assert.match(fromEnv.stderr, /^rev 0\nreporter envuser\ncreated /);

    const count = async () => (await fs.readdir(path.join(dir, "tickets"))).length;
    const beforeCount = await count();
    const long = await runFast(["--json", ...ticketArgs(port, ["ticket", "create", "--title", "x".repeat(201)])]);
    assert.equal(long.code, shellStatus(400));
    assert.equal(long.stdout, "");
    assert.equal(long.stderr, "error 400\n");
    const tabbed = await runFast(ticketArgs(port, ["ticket", "create", "--title", "bad\ttitle"]));
    assert.equal(tabbed.code, shellStatus(400));
    assert.equal(tabbed.stdout, "");
    assert.equal(tabbed.stderr, "error 400\n");
    assert.equal(await count(), beforeCount);
  });
});

test("ticket create stores stdin through EOF as the body", async () => {
  const body = "See the log.\n\nNext.\n";
  await withHub(async ({ dir, port }) => {
    const created = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Logged"]), {}, body);
    assert.equal(created.code, 0);
    assert.match(created.stdout, /^[23456789abcdefghjkmnpqrstuvwxyz]{8}\n$/);
    const id = created.stdout.trim();
    const shown = await runFast(ticketArgs(port, ["ticket", "show", id]));
    assert.equal(shown.code, 0);
    assert.equal(shown.stdout, body);
    const raw = await fs.readFile(path.join(dir, "tickets", `${id}.md`), "utf8");
    const splitAt = raw.indexOf("\n\n");
    assert.ok(splitAt >= 0);
    assert.equal(raw.slice(splitAt + 2), body);
    assert.equal(parseTicket(id, raw).body, body);

    const empty = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Empty"]));
    assert.equal(empty.code, 0);
    const emptyId = empty.stdout.trim();
    const emptyRaw = await fs.readFile(path.join(dir, "tickets", `${emptyId}.md`), "utf8");
    const emptySplit = emptyRaw.indexOf("\n\n");
    assert.ok(emptySplit >= 0);
    assert.equal(emptyRaw.slice(emptySplit + 2), "");
    assert.equal(parseTicket(emptyId, emptyRaw).body, "");
    const emptyShown = await runFast(ticketArgs(port, ["ticket", "show", emptyId]));
    assert.equal(emptyShown.code, 0);
    assert.equal(emptyShown.stdout, "");

    const namesBefore = (await fs.readdir(path.join(dir, "tickets"))).sort();
    const kept = await fs.readFile(path.join(dir, "tickets", `${id}.md`), "utf8");
    const keptEmpty = await fs.readFile(path.join(dir, "tickets", `${emptyId}.md`), "utf8");
    const client = await hello(port, "user");
    for (const bad of [1, null, false, {}, []]) {
      client.send({ type: "ticket.create", username: "user", title: "Bad", body: bad });
      assert.deepEqual(
        await client.next((msg) => msg.type === "error" || msg.type === "file" || msg.type === "tickets"),
        { type: "error", status: 400 },
      );
    }
    client.ws.close();
    assert.deepEqual((await fs.readdir(path.join(dir, "tickets"))).sort(), namesBefore);
    assert.equal(await fs.readFile(path.join(dir, "tickets", `${id}.md`), "utf8"), kept);
    assert.equal(await fs.readFile(path.join(dir, "tickets", `${emptyId}.md`), "utf8"), keptEmpty);
  });
});

test("ticket set writes each field to the current body and prints the ticket, a set that changes nothing writes nothing, a missing or self or cyclic link exits 409, and a bad flag exits 2 without a socket", async () => {
  const gate = await trap();
  try {
    const cases = [
      ["ticket", "set", "short", "--rev", "0", "--title", "Hello"],
      ["ticket", "set", "iiiiiiii", "--rev", "0", "--title", "Hello"],
      ["ticket", "set", A, "--rev", "1.5", "--title", "Hello"],
      ["ticket", "set", A, "--rev", "0"],
      ["ticket", "set", A, "--rev", "0", "--title", ""],
      ["ticket", "set", A, "--rev", "0", "--title", "   "],
      ["ticket", "set", A, "--rev", "0", "--state", "done"],
      ["ticket", "set", A, "--rev", "0", "--state", "closed "],
      ["ticket", "set", A, "--rev", "0", "--type", "nope"],
      ["ticket", "set", A, "--rev", "0", "--type", ""],
      ["ticket", "set", A, "--rev", "0", "--type", "Bug"],
      ["ticket", "set", A, "--rev", "0", "--priority", "nope"],
      ["ticket", "set", A, "--rev", "0", "--priority", ""],
      ["ticket", "set", A, "--rev", "0", "--priority", "HIGH"],
      ["ticket", "set", A, "--rev", "0", "--parent", "123"],
      ["ticket", "set", A, "--rev", "0", "--parent", "nonee"],
      ["ticket", "set", A, "--rev", "0", "--depends", ""],
      ["ticket", "set", A, "--rev", "0", "--depends", `${A},`],
      ["ticket", "set", A, "--rev", "0", "--depends", `${A},iiiiiiii`],
      ["ticket", "set", A, "extra", "--rev", "0", "--title", "Hello"],
    ];
    for (const args of cases) {
      const res = await runFast(["--port", String(gate.port), "--user", "user", "--repo", "docs", ...args]);
      assert.equal(res.code, 2, args.join(" "));
      assert.equal(res.stdout, "");
    }
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withHub(async ({ dir, port }) => {
    const original = await writeTicket(dir, {
      id: B,
      title: "Beta",
      created: T0,
      depends: [C, A],
      body: BODY,
    });
    await writeTicket(dir, { id: A, title: "Alpha", created: T1, body: "alpha\n" });
    await writeTicket(dir, { id: C, title: "See", created: T2, body: "" });
    const bPath = path.join(dir, "tickets", `${B}.md`);
    const view = {
      rev: 0,
      title: "Beta",
      state: "new",
      parent: "",
      depends: [A, C],
      reporter: "indexer",
      created: T0,
    };
    const watcher = await hello(port, "watch");
    try {
      const missing = await runFast(ticketArgs(port, ["ticket", "set", D, "--title", "Nope"]));
      assert.equal(missing.code, shellStatus(404));
      assert.equal(missing.stdout, "");
      assert.equal(missing.stderr, "error 404\n");

      const sameTitle = await runFast(ticketArgs(port, ["ticket", "set", B, "--title", "  Beta  "]));
      assert.equal(sameTitle.code, 0);
      assert.equal(sameTitle.stdout, BODY);
      assert.equal(sameTitle.stderr, ticketErr(view));
      await assertNoTicketBroadcast(watcher);

      const sameDepends = await runFast(ticketArgs(port, ["ticket", "set", B, "--depends", `${C}, ${A}`]));
      assert.equal(sameDepends.code, 0);
      assert.equal(sameDepends.stdout, BODY);
      assert.equal(sameDepends.stderr, ticketErr(view));
      await assertNoTicketBroadcast(watcher);

      const sameParent = await runFast(ticketArgs(port, ["ticket", "set", B, "--parent=none"]));
      assert.equal(sameParent.code, 0);
      assert.equal(sameParent.stderr, ticketErr(view));
      await assertNoTicketBroadcast(watcher);
      assert.equal(await fs.readFile(bPath, "utf8"), original);

      const long = await runFast(ticketArgs(port, ["ticket", "set", B, "--title", "x".repeat(201)]));
      assert.equal(long.code, shellStatus(400));
      assert.equal(long.stdout, "");
      assert.equal(long.stderr, "error 400\n");
      const tabbed = await runFast(["--json", ...ticketArgs(port, ["ticket", "set", B, "--title", "bad\ttitle"])]);
      assert.equal(tabbed.code, shellStatus(400));
      assert.equal(tabbed.stdout, "");
      assert.equal(tabbed.stderr, "error 400\n");
      assert.equal(await fs.readFile(bPath, "utf8"), original);

      const renamed = await runFast(ticketArgs(port, ["ticket", "set", B, "--title=Renamed"]));
      assert.equal(renamed.code, 0);
      view.rev = 1;
      view.title = "Renamed";
      assert.equal(renamed.stdout, BODY);
      assert.equal(renamed.stderr, ticketErr(view));
      assert.equal(parseTicket(B, await fs.readFile(bPath, "utf8")).body, BODY);

      const progressed = await runFast(["--json", ...ticketArgs(port, ["ticket", "set", B, "--state", "in progress"])]);
      assert.equal(progressed.code, 0);
      assert.equal(progressed.stderr, "");
      view.rev = 2;
      view.state = "in progress";
      const progressedJson = JSON.parse(progressed.stdout);
      assert.deepEqual(progressedJson, ticketJson({
        id: B,
        path: `tickets/${B}.md`,
        text: BODY,
        ...view,
      }));
      assert.equal(Object.hasOwn(progressedJson, "error"), false);

      const linked = await runFast(ticketArgs(port, [
        "ticket", "set", B, "--parent", A, "--depends", `${C}, ${A}`,
      ]));
      assert.equal(linked.code, 0);
      view.rev = 3;
      view.parent = A;
      assert.equal(linked.stdout, BODY);
      assert.equal(linked.stderr, ticketErr(view));

      const replaced = await runFast(ticketArgs(port, ["ticket", "set", B, "--depends", ` ${C} `]));
      assert.equal(replaced.code, 0);
      view.rev = 4;
      view.depends = [C];
      assert.equal(replaced.stderr, ticketErr(view));
      assert.deepEqual(parseTicket(B, await fs.readFile(bPath, "utf8")).depends, [C]);

      const cleared = await runFast(ticketArgs(port, [
        "ticket", "set", B, "--parent", "none", "--depends", "none",
      ]));
      assert.equal(cleared.code, 0);
      view.rev = 5;
      view.parent = "";
      view.depends = [];
      assert.equal(cleared.stdout, BODY);
      assert.equal(cleared.stderr, ticketErr(view));

      const beforeMiss = await fs.readFile(bPath, "utf8");
      const miss = await runFast(ticketArgs(port, ["ticket", "set", B, "--parent", D]));
      assert.equal(miss.code, shellStatus(409));
      assert.equal(miss.stdout, BODY);
      assert.equal(miss.stderr, ticketErr(view, true));
      assert.equal(await fs.readFile(bPath, "utf8"), beforeMiss);

      const self = await runFast(["--json", ...ticketArgs(port, ["ticket", "set", B, "--parent", B])]);
      assert.equal(self.code, shellStatus(409));
      assert.equal(self.stderr, "");
      assert.deepEqual(JSON.parse(self.stdout), {
        ...ticketJson({ id: B, path: `tickets/${B}.md`, text: BODY, ...view }),
        error: "conflict",
      });
      assert.equal(await fs.readFile(bPath, "utf8"), beforeMiss);

      const parented = await runFast(ticketArgs(port, ["ticket", "set", B, "--parent", A]));
      assert.equal(parented.code, 0);
      view.rev = 6;
      view.parent = A;
      assert.equal(parented.stderr, ticketErr(view));

      const typed = await runFast(ticketArgs(port, ["ticket", "set", B, "--type", "bug"]));
      assert.equal(typed.code, 0);
      view.rev = 7;
      view.type = "bug";
      assert.equal(typed.stdout, BODY);
      assert.equal(typed.stderr, ticketErr(view));
      const typedDisk = parseTicket(B, await fs.readFile(bPath, "utf8"));
      assert.equal(typedDisk.type, "bug");
      assert.equal(typedDisk.body, BODY);
      assert.equal(typedDisk.state, "in progress");
      assert.equal(typedDisk.title, "Renamed");

      const beforeSame = await fs.readFile(bPath, "utf8");
      const sameType = await runFast(ticketArgs(port, ["ticket", "set", B, "--type", "bug"]));
      assert.equal(sameType.code, 0);
      assert.equal(sameType.stdout, BODY);
      assert.equal(sameType.stderr, ticketErr(view));
      assert.equal(await fs.readFile(bPath, "utf8"), beforeSame);

      const lowered = await runFast(ticketArgs(port, ["ticket", "set", B, "--priority", "low"]));
      assert.equal(lowered.code, 0);
      view.rev = 8;
      view.priority = "low";
      assert.equal(lowered.stdout, BODY);
      assert.equal(lowered.stderr, ticketErr(view));
      assert.equal(parseTicket(B, await fs.readFile(bPath, "utf8")).priority, "low");
      const beforeSamePriority = await fs.readFile(bPath, "utf8");
      const samePriority = await runFast(ticketArgs(port, ["ticket", "set", B, "--priority", "low"]));
      assert.equal(samePriority.code, 0);
      assert.equal(samePriority.stdout, BODY);
      assert.equal(samePriority.stderr, ticketErr(view));
      assert.equal(await fs.readFile(bPath, "utf8"), beforeSamePriority);

      const cycle = await runFast(ticketArgs(port, ["ticket", "set", A, "--parent", B]));
      assert.equal(cycle.code, shellStatus(409));
      assert.equal(cycle.stdout, "alpha\n");
      assert.equal(cycle.stderr, ticketErr({
        rev: 0,
        title: "Alpha",
        state: "new",
        parent: "",
        depends: [],
        reporter: "indexer",
        created: T1,
      }, true));
      assert.equal(parseTicket(A, await fs.readFile(path.join(dir, "tickets", `${A}.md`), "utf8")).parent, "");
      assert.equal(parseTicket(B, await fs.readFile(bPath, "utf8")).parent, A);
      assert.equal(parseTicket(B, await fs.readFile(bPath, "utf8")).body, BODY);

      const later = await runFast(ticketArgs(port, ["ticket", "set", B, "--title", "Later"]));
      assert.equal(later.code, 0);
      assert.equal(later.stdout, BODY);
      view.rev = 9;
      view.title = "Later";
      assert.equal(later.stderr, ticketErr(view));
      const laterDisk = parseTicket(B, await fs.readFile(bPath, "utf8"));
      assert.equal(laterDisk.title, "Later");
      assert.equal(laterDisk.body, BODY);
      assert.equal(laterDisk.parent, A);
    } finally {
      watcher.ws.close();
    }
  });
});

test("ticket create and ticket set take backlog, blocked, pending review, and reviewed exactly as spelled, and ticket list shows them", async () => {
  await withHub(async ({ dir, port }) => {
    const blocked = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Stuck", "--state", "blocked"]));
    assert.equal(blocked.code, 0);
    const blockedId = blocked.stdout.trim();
    const blockedPath = path.join(dir, "tickets", `${blockedId}.md`);
    assert.equal(parseTicket(blockedId, await fs.readFile(blockedPath, "utf8")).state, "blocked");

    const pending = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Ready", "--state", "pending review"]));
    assert.equal(pending.code, 0);
    const pendingId = pending.stdout.trim();
    const pendingPath = path.join(dir, "tickets", `${pendingId}.md`);
    assert.equal(parseTicket(pendingId, await fs.readFile(pendingPath, "utf8")).state, "pending review");

    const row = (stdout, id) => stdout.split("\n").find((line) => line.startsWith(`${id}\t`));
    const listed = await runFast(ticketArgs(port, ["ticket", "list"]));
    assert.equal(listed.code, 0);
    assert.equal(listed.stderr, "");
    assert.equal(row(listed.stdout, blockedId).split("\t")[2], "blocked");
    assert.equal(row(listed.stdout, pendingId).split("\t")[2], "pending review");

    const toPending = await runFast(ticketArgs(port, ["ticket", "set", blockedId, "--state", "pending review"]));
    assert.equal(toPending.code, 0);
    assert.equal(parseTicket(blockedId, await fs.readFile(blockedPath, "utf8")).state, "pending review");
    const toBlocked = await runFast(ticketArgs(port, ["ticket", "set", pendingId, "--state", "blocked"]));
    assert.equal(toBlocked.code, 0);
    assert.equal(parseTicket(pendingId, await fs.readFile(pendingPath, "utf8")).state, "blocked");

    const again = await runFast(ticketArgs(port, ["ticket", "list"]));
    assert.equal(again.code, 0);
    assert.equal(row(again.stdout, blockedId).split("\t")[2], "pending review");
    assert.equal(row(again.stdout, pendingId).split("\t")[2], "blocked");

    const before = await fs.readFile(blockedPath, "utf8");
    const unknown = await runFast(ticketArgs(port, ["ticket", "set", blockedId, "--state", "done"]));
    assert.equal(unknown.code, 2);
    assert.equal(unknown.stdout, "");
    assert.equal(await fs.readFile(blockedPath, "utf8"), before);
    const unknownCreate = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Nope", "--state", "waiting"]));
    assert.equal(unknownCreate.code, 2);
    assert.equal(unknownCreate.stdout, "");

    const reviewed = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Accepted", "--state", "reviewed"]));
    assert.equal(reviewed.code, 0);
    const reviewedId = reviewed.stdout.trim();
    const reviewedPath = path.join(dir, "tickets", `${reviewedId}.md`);
    assert.equal(parseTicket(reviewedId, await fs.readFile(reviewedPath, "utf8")).state, "reviewed");
    const toReviewed = await runFast(ticketArgs(port, ["ticket", "set", pendingId, "--state", "reviewed"]));
    assert.equal(toReviewed.code, 0);
    assert.equal(parseTicket(pendingId, await fs.readFile(pendingPath, "utf8")).state, "reviewed");
    const titled = await runFast(ticketArgs(port, ["ticket", "set", reviewedId, "--state", "Reviewed"]));
    assert.equal(titled.code, 2);
    assert.equal(parseTicket(reviewedId, await fs.readFile(reviewedPath, "utf8")).state, "reviewed");
    const shown = await runFast(ticketArgs(port, ["ticket", "list"]));
    assert.equal(shown.code, 0);
    assert.equal(row(shown.stdout, reviewedId).split("\t")[2], "reviewed");
    assert.equal(row(shown.stdout, pendingId).split("\t")[2], "reviewed");

    const backlog = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Later", "--state", "backlog"]));
    assert.equal(backlog.code, 0);
    const backlogId = backlog.stdout.trim();
    const backlogPath = path.join(dir, "tickets", `${backlogId}.md`);
    assert.equal(parseTicket(backlogId, await fs.readFile(backlogPath, "utf8")).state, "backlog");
    const toBacklog = await runFast(ticketArgs(port, ["ticket", "set", blockedId, "--state", "backlog"]));
    assert.equal(toBacklog.code, 0);
    assert.equal(parseTicket(blockedId, await fs.readFile(blockedPath, "utf8")).state, "backlog");
    const titledBacklog = await runFast(ticketArgs(port, ["ticket", "set", backlogId, "--state", "Backlog"]));
    assert.equal(titledBacklog.code, 2);
    assert.equal(titledBacklog.stdout, "");
    assert.equal(parseTicket(backlogId, await fs.readFile(backlogPath, "utf8")).state, "backlog");
    const hyphen = await runFast(ticketArgs(port, ["ticket", "set", backlogId, "--state", "back-log"]));
    assert.equal(hyphen.code, 2);
    assert.equal(parseTicket(backlogId, await fs.readFile(backlogPath, "utf8")).state, "backlog");
    const withBacklog = await runFast(ticketArgs(port, ["ticket", "list"]));
    assert.equal(withBacklog.code, 0);
    assert.equal(row(withBacklog.stdout, backlogId).split("\t")[2], "backlog");
    assert.equal(row(withBacklog.stdout, blockedId).split("\t")[2], "backlog");
    assert.equal(row(withBacklog.stdout, reviewedId).split("\t")[2], "reviewed");
    assert.equal(row(withBacklog.stdout, pendingId).split("\t")[2], "reviewed");
  });
});

test("ticket assignee is optional text", async () => {
  await withHub(async ({ dir, port }) => {
    const created = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Plain"]), {}, "Body.\n");
    assert.equal(created.code, 0);
    const id = created.stdout.trim();
    const full = path.join(dir, "tickets", `${id}.md`);
    const before = await fs.readFile(full, "utf8");
    assert.equal(before.includes("assignee:"), false);
    const shown = await runFast(ticketArgs(port, ["ticket", "show", id]));
    assert.equal(shown.stdout, "Body.\n");
    assert.equal(shown.stderr.includes("assignee"), false);

    const titled = await runFast(ticketArgs(port, ["ticket", "set", id, "--title", "Renamed"]));
    assert.equal(titled.code, 0);
    const renamed = await fs.readFile(full, "utf8");
    assert.equal(renamed.includes("assignee:"), false);
    assert.equal(parseTicket(id, renamed).title, "Renamed");
    assert.equal(parseTicket(id, renamed).assignee, "");

    const tabbed = await runFast(ticketArgs(port, ["ticket", "set", id, "--assignee", "writer\t"]));
    assert.equal(tabbed.code, shellStatus(400));
    assert.equal(await fs.readFile(full, "utf8"), renamed);
    const broken = await runFast(ticketArgs(port, ["ticket", "set", id, "--assignee", "writer\nreader"]));
    assert.equal(broken.code, shellStatus(400));
    assert.equal(await fs.readFile(full, "utf8"), renamed);

    const set = await runFast(ticketArgs(port, ["ticket", "set", id, "--assignee", "  writer  "]));
    assert.equal(set.code, 0);
    assert.match(set.stderr, /assignee writer\n/);
    const stored = await fs.readFile(full, "utf8");
    assert.match(stored, /priority: medium\nassignee: writer\nparent:\n/);
    assert.equal(parseTicket(id, stored).assignee, "writer");
    assert.equal(parseTicket(id, stored).title, "Renamed");

    const listed = await runFast(["--json", ...ticketArgs(port, ["ticket", "list"])]);
    const row = JSON.parse(listed.stdout).tickets.find((ticket) => ticket.id === id);
    assert.equal(row.assignee, "writer");

    const cleared = await runFast(ticketArgs(port, ["ticket", "set", id, "--assignee", ""]));
    assert.equal(cleared.code, 0);
    assert.equal(cleared.stderr.includes("assignee"), false);
    const empty = await fs.readFile(full, "utf8");
    assert.equal(empty.includes("assignee:"), false);
    assert.equal(parseTicket(id, empty).assignee, "");

    const made = await runFast(ticketArgs(port, ["ticket", "create", "--title", "Owned", "--assignee", "reader"]), {}, "");
    assert.equal(made.code, 0);
    const owned = made.stdout.trim();
    assert.match(await fs.readFile(path.join(dir, "tickets", `${owned}.md`), "utf8"), /assignee: reader\n/);
    const ownedShow = await runFast(ticketArgs(port, ["ticket", "show", owned]));
    assert.match(ownedShow.stderr, /assignee reader\n/);
  });
});

test("ticket purge deletes the closed tickets and prints their ids, clears links to them, and prints nothing when none is closed", async () => {
  const gate = await trap();
  try {
    const extra = await runFast(["--port", String(gate.port), "--user", "user", "--repo", "docs", "ticket", "purge", "extra"]);
    assert.equal(extra.code, 2);
    assert.equal(extra.stdout, "");
    const missingUser = await runFast(["--port", String(gate.port), "ticket", "purge"]);
    assert.equal(missingUser.code, 2);
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withHub(async ({ dir, port }) => {
    const none = await runFast(ticketArgs(port, ["ticket", "purge"]));
    assert.equal(none.code, 0);
    assert.equal(none.stdout, "");
    assert.equal(none.stderr, "");
    const noneJson = await runFast(["--json", ...ticketArgs(port, ["ticket", "purge"])]);
    assert.equal(noneJson.code, 0);
    assert.equal(noneJson.stderr, "");
    assert.equal(noneJson.stdout, `${JSON.stringify({ purged: [] })}\n`);

    await writeTicket(dir, {
      id: B,
      title: "Beta",
      created: T0,
      parent: A,
      depends: [Z, E],
      body: "beta\n",
    });
    await writeTicket(dir, { id: A, title: "Alpha", state: "closed", created: T1, body: "gone-a\n" });
    await writeTicket(dir, { id: D, title: "Dee", state: "closed", created: T1, body: "gone-d\n" });
    await writeTicket(dir, { id: E, title: "Ee", created: T2, body: "ee\n" });
    await writeTicket(dir, { id: Z, title: "Zee", state: "closed", created: T3, body: "gone-z\n" });
    await fs.writeFile(path.join(dir, "tickets", "readme.md"), "keep\n");
    await fs.mkdir(path.join(dir, "tickets", "nested"), { recursive: true });
    await fs.writeFile(path.join(dir, "tickets", "nested", "d.md"), "x\n");

    const purged = await runFast(ticketArgs(port, ["ticket", "purge"]));
    assert.equal(purged.code, 0);
    assert.equal(purged.stderr, "");
    assert.equal(purged.stdout, `${A}\n${D}\n${Z}\n`);
    await assert.rejects(() => fs.lstat(path.join(dir, "tickets", `${A}.md`)));
    await assert.rejects(() => fs.lstat(path.join(dir, "tickets", `${D}.md`)));
    await assert.rejects(() => fs.lstat(path.join(dir, "tickets", `${Z}.md`)));
    assert.equal(await fs.readFile(path.join(dir, "tickets", "readme.md"), "utf8"), "keep\n");
    assert.equal(await fs.readFile(path.join(dir, "tickets", "nested", "d.md"), "utf8"), "x\n");

    const shown = await runFast(ticketArgs(port, ["ticket", "show", B]));
    assert.equal(shown.code, 0);
    assert.equal(shown.stdout, "beta\n");
    assert.equal(shown.stderr, ticketErr({
      rev: 0,
      title: "Beta",
      state: "new",
      parent: "",
      depends: [E],
      reporter: "indexer",
      created: T0,
    }));
    const ee = await runFast(ticketArgs(port, ["ticket", "show", E]));
    assert.equal(ee.stdout, "ee\n");
    assert.equal(ee.stderr, ticketErr({
      rev: 0,
      title: "Ee",
      state: "new",
      parent: "",
      depends: [],
      reporter: "indexer",
      created: T2,
    }));
    const remain = await runFast(ticketArgs(port, ["ticket", "list", "--closed"]));
    assert.equal(remain.stdout, `${B}\t${T0}\tnew\ttask\tmedium\tBeta\n${E}\t${T2}\tnew\ttask\tmedium\tEe\n${SEED_LINE}`);

    const betaBefore = await fs.readFile(path.join(dir, "tickets", `${B}.md`), "utf8");
    const again = await runFast(ticketArgs(port, ["ticket", "purge"]));
    assert.equal(again.code, 0);
    assert.equal(again.stdout, "");
    assert.equal(again.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "tickets", `${B}.md`), "utf8"), betaBefore);

    await writeTicket(dir, { id: C, title: "Later", state: "closed", created: T0, body: "later\n" });
    await writeTicket(dir, { id: "ffffffff", title: "After", state: "closed", created: T3, body: "" });
    const json = await runFast(["--json", ...ticketArgs(port, ["ticket", "purge"])]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ purged: [C, "ffffffff"] })}\n`);
    const left = await runFast(ticketArgs(port, ["ticket", "list", "--closed"]));
    assert.equal(left.stdout, `${B}\t${T0}\tnew\ttask\tmedium\tBeta\n${E}\t${T2}\tnew\ttask\tmedium\tEe\n${SEED_LINE}`);
  });
});

test("ticket delete removes the ticket and prints its path, clears links to it, a held ticket exits 409 held by NAME, and a missing one exits 404", async () => {
  const gate = await trap();
  try {
    const bad = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "ticket", "delete", "nope"]);
    assert.equal(bad.code, 2);
    assert.equal(bad.stdout, "");
    assert.equal(bad.stderr, "viewmark: invalid id\n");
    const missingId = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "ticket", "delete"]);
    assert.equal(missingId.code, 2);
    assert.equal(missingId.stdout, "");
    assert.equal(missingId.stderr, "viewmark: id required\n");
    const extra = await run([
      "--port", String(gate.port),
      "--user", "user",
      "--repo", "docs",
      "ticket",
      "delete",
      A,
      "extra",
    ]);
    assert.equal(extra.code, 2);
    assert.equal(extra.stdout, "");
    assert.equal(extra.stderr, "viewmark: unexpected argument\n");
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withHub(async ({ dir, port }) => {
    const parentText = await writeTicket(dir, { id: B, title: "Beta", created: T0, body: "beta\n" });
    await writeTicket(dir, { id: C, title: "See", created: T1, body: "see\n" });
    await writeTicket(dir, { id: E, title: "Ee", created: T2, body: "ee\n" });
    const linked = await runFast(ticketArgs(port, [
      "ticket", "set", C, "--parent", B, "--depends", B,
    ]));
    assert.equal(linked.code, 0);
    assert.equal(parseTicket(C, await fs.readFile(path.join(dir, "tickets", `${C}.md`), "utf8")).parent, B);

    const absent = await runFast(ticketArgs(port, ["ticket", "delete", A]));
    assert.equal(absent.code, shellStatus(404));
    assert.equal(absent.stdout, "");
    assert.equal(absent.stderr, "error 404\n");

    const holder = await hello(port, "Writer");
    await openDoc(holder, "Writer", `tickets/${B}.md`);
    const held = await runFast(ticketArgs(port, ["ticket", "delete", B]));
    assert.equal(held.code, shellStatus(409));
    assert.equal(held.stdout, "");
    assert.equal(held.stderr, "error 409\nheld by Writer\n");
    assert.equal(await fs.readFile(path.join(dir, "tickets", `${B}.md`), "utf8"), parentText);
    const witness = await hello(port, "Reader");
    await openDoc(witness, "Reader", `tickets/${B}.md`);
    const released = witness.next((msg) => msg.type === "locks" && msg.path === `tickets/${B}.md`);
    holder.ws.close();
    await released;
    await openDoc(witness, "Reader", `tickets/${C}.md`);

    const removed = await runFast(ticketArgs(port, ["ticket", "delete", B]));
    assert.equal(removed.code, 0);
    assert.equal(removed.stdout, `tickets/${B}.md\n`);
    assert.equal(removed.stderr, "");
    await assert.rejects(() => fs.lstat(path.join(dir, "tickets", `${B}.md`)));
    const child = parseTicket(C, await fs.readFile(path.join(dir, "tickets", `${C}.md`), "utf8"));
    assert.equal(child.parent, "");
    assert.deepEqual(child.depends, []);
    assert.equal(child.body, "see\n");

    await openDoc(witness, "Reader", `tickets/${E}.md`);
    const json = await runFast(["--json", ...ticketArgs(port, ["ticket", "delete", C])]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: `tickets/${C}.md` })}\n`);
    await assert.rejects(() => fs.lstat(path.join(dir, "tickets", `${C}.md`)));
    witness.ws.close();
  });
});

test("repo register, repo list, and repo deregister print the registry, a document command needs --repo, and an unknown repository exits 404", async () => {
  const gate = await trap();
  try {
    const noDesc = await run([
      "--port", String(gate.port),
      "--user", "user",
      "repo", "register",
      "--name", "one",
      "--path", os.tmpdir(),
    ]);
    assert.equal(noDesc.code, 2);
    assert.equal(noDesc.stdout, "");
    const noRepo = await run(["--port", String(gate.port), "--user", "user", "list"]);
    assert.equal(noRepo.code, 2);
    const flagged = await run(["--port", String(gate.port), "--user", "user", "--repo", "one", "repo", "list"]);
    assert.equal(flagged.code, 2);
    assert.equal(gate.hits.length, 0);
    const closed = gate.port;
    await gate.close();
    const dead = await run(["--port", String(closed), "--user", "user", "list"]);
    assert.equal(dead.code, 2);
  } catch (err) {
    await gate.close().catch(() => {});
    throw err;
  }

  const state = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-repo-state-"));
  const docs = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-repo-"));
  await fs.writeFile(path.join(docs, "a.md"), "file\n");
  const server = await start(0, state);
  try {
    const port = server.address().port;
    const registered = await run([
      "--port", String(port),
      "--user", "user",
      "repo", "register",
      "--name", "one",
      "--description", "One",
      "--path", docs,
    ]);
    assert.equal(registered.code, 0);
    assert.equal(registered.stderr, "");
    assert.equal(registered.stdout, "one\n");

    const real = await fs.realpath(docs);
    const listed = await run(["--port", String(port), "--user", "user", "repo", "list"]);
    assert.equal(listed.code, 0);
    assert.equal(listed.stderr, "");
    assert.equal(listed.stdout, `one\tOne\t${real}\n`);

    const json = await run(["--json", "--port", String(port), "--user", "user", "repo", "list"]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ repos: [{ name: "one", description: "One", path: real }] })}\n`);

    const files = await run(["--port", String(port), "--user", "user", "--repo", "one", "list"]);
    assert.equal(files.code, 0);
    assert.equal(files.stderr, "");
    assert.equal(files.stdout, "a.md\n");

    const nope = await run(["--port", String(port), "--user", "user", "--repo", "nope", "list"]);
    assert.equal(nope.code, shellStatus(404));
    assert.equal(nope.stdout, "");
    assert.equal(nope.stderr, "error 404\n");

    const removed = await run(["--port", String(port), "--user", "user", "repo", "deregister", "one"]);
    assert.equal(removed.code, 0);
    assert.equal(removed.stdout, "");
    assert.equal(removed.stderr, "");
    assert.equal(await fs.readFile(path.join(docs, "a.md"), "utf8"), "file\n");

    const again = await run([
      "--json",
      "--port", String(port),
      "--user", "user",
      "repo", "register",
      "--name", "one",
      "--description", "One",
      "--path", docs,
    ]);
    assert.equal(again.code, 0);
    assert.equal(again.stderr, "");
    assert.equal(again.stdout, `${JSON.stringify({ name: "one", description: "One", path: real })}\n`);

    const gone = await run(["--json", "--port", String(port), "--user", "user", "repo", "deregister", "one"]);
    assert.equal(gone.code, 0);
    assert.equal(gone.stderr, "");
    assert.equal(gone.stdout, `${JSON.stringify({ name: "one" })}\n`);
    assert.equal(await fs.readFile(path.join(docs, "a.md"), "utf8"), "file\n");
  } finally {
    await closeServer(server);
    await fs.rm(docs, { recursive: true, force: true });
    await fs.rm(state, { recursive: true, force: true });
  }
});

function getPage(port, requestPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: requestPath,
        method: "GET",
        headers: { Connection: "close" },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function openCli(args, extraEnv = {}, cwd) {
  const env = { ...process.env };
  delete env.VIEWMARK_USER;
  delete env.VIEWMARK_PORT;
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const child = spawn(process.execPath, [cli, ...args], { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
  const out = [];
  const err = [];
  child.stdout.on("data", (chunk) => out.push(chunk));
  child.stderr.on("data", (chunk) => err.push(chunk));
  const closed = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
  return {
    child,
    closed,
    stdout: () => Buffer.concat(out).toString("utf8"),
    stderr: () => Buffer.concat(err).toString("utf8"),
  };
}

async function readServeLine(proc, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const text = proc.stdout();
    const nl = text.indexOf("\n");
    if (nl >= 0) return text.slice(0, nl + 1);
    if (proc.child.exitCode !== null || proc.child.signalCode !== null) {
      throw new Error(`serve exited code=${proc.child.exitCode} stdout=${JSON.stringify(text)} stderr=${JSON.stringify(proc.stderr())}`);
    }
    await delay(10);
  }
  throw new Error(`timeout stdout=${JSON.stringify(proc.stdout())} stderr=${JSON.stringify(proc.stderr())}`);
}

async function stopCli(proc) {
  if (proc.child.exitCode === null && proc.child.signalCode === null) {
    proc.child.kill("SIGTERM");
    const finished = await Promise.race([proc.closed, delay(1000).then(() => null)]);
    if (!finished && proc.child.exitCode === null && proc.child.signalCode === null) {
      proc.child.kill("SIGKILL");
      await proc.closed;
    }
  }
  return proc.closed;
}

test("serve prints its address and the state directory, keeps running, ignores --user, and a bad flag exits 2 while a taken port exits 1", async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts.start, "node cli.js serve");

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-serve-"));
  const proc = openCli(["serve", temp, "--port", "0"]);
  try {
    const line = await readServeLine(proc);
    const match = /^127\.0\.0\.1:(\d+)\t(.+)\n$/.exec(line);
    assert.ok(match, JSON.stringify(line));
    const bound = Number(match[1]);
    assert.equal(match[2], await fs.realpath(temp));
    const page = await getPage(bound, "/");
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('id="editor"'));
    assert.equal(proc.child.exitCode, null);
    assert.equal(proc.stderr(), "");
    await stopCli(proc);
    assert.equal(proc.stdout(), line);
  } finally {
    await stopCli(proc);
    await fs.rm(temp, { recursive: true, force: true });
  }

  const ignored = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-serve-user-"));
  const ignoreProc = openCli(
    ["--user", "a<b", "serve", ignored, "--port", "0"],
    { VIEWMARK_USER: "x<y", VIEWMARK_PORT: "1" },
  );
  try {
    const line = await readServeLine(ignoreProc);
    const match = /^127\.0\.0\.1:(\d+)\t(.+)\n$/.exec(line);
    assert.ok(match, JSON.stringify(line));
    assert.notEqual(Number(match[1]), 1);
    assert.equal(match[2], await fs.realpath(ignored));
    const page = await getPage(Number(match[1]), "/");
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('id="editor"'));
    assert.equal(ignoreProc.stderr(), "");
  } finally {
    await stopCli(ignoreProc);
    await fs.rm(ignored, { recursive: true, force: true });
  }

  const fromEnv = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-serve-env-"));
  const envProc = openCli(["serve", fromEnv], { VIEWMARK_PORT: "0" });
  try {
    const line = await readServeLine(envProc);
    assert.match(line, /^127\.0\.0\.1:\d+\t.+\n$/);
    assert.equal(line.slice(line.indexOf("\t") + 1, -1), await fs.realpath(fromEnv));
  } finally {
    await stopCli(envProc);
    await fs.rm(fromEnv, { recursive: true, force: true });
  }

  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-serve-cwd-"));
  const relative = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-serve-rel-"));
  const relName = path.basename(relative);
  const relParent = path.dirname(relative);
  const relProc = openCli(["serve", relName, "--port", "0"], {}, relParent);
  const defaultState = path.join(root, "state");
  let defaultExisted = true;
  try {
    await fs.lstat(defaultState);
  } catch {
    defaultExisted = false;
  }
  const defaultProc = openCli(["serve", "--port", "0"], {}, scratch);
  try {
    const relLine = await readServeLine(relProc);
    const relDir = relLine.slice(relLine.indexOf("\t") + 1, -1);
    assert.equal(relDir, await fs.realpath(relative));

    const line = await readServeLine(defaultProc);
    const match = /^127\.0\.0\.1:(\d+)\t(.+)\n$/.exec(line);
    assert.ok(match, JSON.stringify(line));
    assert.equal(match[2], await fs.realpath(defaultState));
    assert.notEqual(match[2], await fs.realpath(scratch));
    const page = await getPage(Number(match[1]), "/");
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('id="editor"'));
  } finally {
    await stopCli(relProc);
    await stopCli(defaultProc);
    await fs.rm(scratch, { recursive: true, force: true });
    await fs.rm(relative, { recursive: true, force: true });
    if (!defaultExisted) await fs.rm(defaultState, { recursive: true, force: true });
  }

  const gate = await trap();
  try {
    for (const args of [
      ["serve", "--repo", "x"],
      ["serve", "--json"],
      ["serve", "--closed"],
      ["serve", "--rev", "1"],
      ["serve", "--find", "a"],
      ["serve", "--replace", "b"],
      ["serve", "--title", "t"],
      ["serve", "--state", "new"],
      ["serve", "--type", "bug"],
      ["serve", "--priority", "high"],
      ["serve", "--parent", "none"],
      ["serve", "--depends", "none"],
      ["serve", "--assignee", "writer"],
      ["serve", "--name", "n"],
      ["serve", "--description", "d"],
      ["serve", "--path", "p"],
      ["serve", "--message", "hi"],
      ["serve", "--start", "1:0"],
      ["serve", "--end", "1:1"],
      ["serve", "one", "two"],
      ["serve", "--port", "nope"],
      ["serve", "--port", "65536"],
    ]) {
      const res = await run(args, { VIEWMARK_PORT: String(gate.port), VIEWMARK_USER: "writer" });
      assert.equal(res.code, 2, args.join(" "));
      assert.equal(res.stdout, "", args.join(" "));
    }
    assert.equal(gate.hits.length, 0);
    const plainRepo = await run(["serve", "--repo", "x"]);
    assert.equal(plainRepo.code, 2);
    assert.equal(plainRepo.stdout, "");
    const plainJson = await run(["serve", "--json"]);
    assert.equal(plainJson.code, 2);
    assert.equal(plainJson.stdout, "");
    assert.equal(gate.hits.length, 0);

    const blocked = path.join(os.tmpdir(), `viewmark-cli-serve-file-${gate.port}`);
    await fs.writeFile(blocked, "x");
    try {
      const failed = await run(["serve", blocked, "--port", "0"]);
      assert.equal(failed.code, 1);
      assert.equal(failed.stdout, "");
      assert.notEqual(failed.stderr, "");
    } finally {
      await fs.rm(blocked, { force: true });
    }

    const busyDir = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-cli-serve-busy-"));
    try {
      const busy = await run(["serve", busyDir, "--port", String(gate.port)]);
      assert.equal(busy.code, 1);
      assert.equal(busy.stdout, "");
      assert.match(busy.stderr, /EADDRINUSE/);
      assert.equal(gate.hits.length, 0);
    } finally {
      await fs.rm(busyDir, { recursive: true, force: true });
    }
  } finally {
    await gate.close();
  }
});

const GROK_LINE = "@2026-10-05T04:14:24.392Z Helper";
const THREAD_BODY = ["How?", "::", GROK_LINE, "Because."].join("\n");
const THREAD_DOC = `See {c1}this{/c1}.\n\n\`\`\`comment c1\n${THREAD_BODY}\n\`\`\`\n`;
const THREAD_REL = "notes/thread.md";
const ORIGINAL_NOTE = `${GROK_LINE}\nBecause.`;

function commentArgs(port, user, args) {
  return ["--port", String(port), "--user", user, "--repo", "docs", "comment", ...args];
}

async function writeThread(dir) {
  const full = path.join(dir, "notes", "thread.md");
  await fs.writeFile(full, THREAD_DOC);
  return full;
}

function notesOf(doc) {
  const thread = commentThreads(doc).find((item) => item.id === "c1");
  if (!thread) return null;
  return parseCommentNotes(thread.body);
}

test("comment list and comment show print what is stored, and comment reply appends the next note with the poster line", async () => {
  await withDocs(async ({ dir, port }) => {
    const full = await writeThread(dir);
    await fs.writeFile(
      path.join(dir, "notes", "done.md"),
      "See {c2}that{/c2}.\n\n```comment c2 resolved\ndone\n```\n",
    );

    const plain = await run(commentArgs(port, "Helper", ["list", THREAD_REL]));
    assert.equal(plain.code, 0);
    assert.equal(plain.stdout, "c1\n");
    assert.equal(plain.stderr, "");
    assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);

    const json = await run(["--json", ...commentArgs(port, "Helper", ["list", THREAD_REL])]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    const listed = JSON.parse(json.stdout);
    assert.deepEqual(Object.keys(listed), ["path", "rev", "threads"]);
    assert.equal(listed.path, THREAD_REL);
    assert.equal(listed.rev, 0);
    assert.deepEqual(listed.threads, [{
      id: "c1",
      resolved: false,
      notes: [
        { id: 0, author: "", time: "", text: "How?" },
        { id: 1, author: "Helper", time: "2026-10-05T04:14:24.392Z", text: "Because." },
      ],
    }]);
    assert.deepEqual(listed.threads[0].notes.map((note) => note.id), [0, 1]);
    assert.deepEqual(Object.keys(listed.threads[0]), ["id", "resolved", "notes"]);
    assert.deepEqual(Object.keys(listed.threads[0].notes[0]), ["id", "author", "time", "text"]);

    const resolved = await run(commentArgs(port, "Helper", ["list", "notes/done.md"]));
    assert.equal(resolved.code, 0);
    assert.equal(resolved.stdout, "c2 resolved\n");
    assert.equal(resolved.stderr, "");

    const shown = await run(commentArgs(port, "Helper", ["show", THREAD_REL, "c1"]));
    assert.equal(shown.code, 0);
    assert.equal(shown.stdout, `${THREAD_BODY}\n`);
    assert.equal(shown.stderr, "rev 0\n");
    const shownJson = await run(["--json", ...commentArgs(port, "Helper", ["show", THREAD_REL, "c1"])]);
    assert.equal(shownJson.code, 0);
    assert.equal(shownJson.stderr, "");
    const one = JSON.parse(shownJson.stdout);
    assert.deepEqual(one, {
      path: THREAD_REL,
      rev: 0,
      id: "c1",
      resolved: false,
      notes: listed.threads[0].notes,
    });

    const empty = await run(commentArgs(port, "Helper", ["list", "hello.md"]));
    assert.equal(empty.code, 0);
    assert.equal(empty.stdout, "");
    assert.equal(empty.stderr, "");

    const separator = await run(commentArgs(port, "Helper", ["reply", THREAD_REL, "c1"]), {}, "Yes.\n::\nno");
    assert.equal(separator.code, shellStatus(400));
    assert.equal(separator.stdout, "");
    assert.equal(separator.stderr, "error 400\n");
    assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);

    const watcher = await hello(port, "watcher");
    try {
      await openDoc(watcher, "watcher", THREAD_REL);
      const replied = await run(commentArgs(port, "Helper", ["reply", THREAD_REL, "c1"]), {}, "Yes.\n");
      assert.equal(replied.code, 0);
      assert.equal(replied.stdout, "note 2\n");
      assert.equal(replied.stderr, "rev 1\n");
      const docMsg = await watcher.next((msg) => msg.type === "doc" && msg.path === THREAD_REL);
      assert.equal(docMsg.type, "doc");
      const live = notesOf(docMsg.text);
      assert.equal(live[0].raw, "How?");
      assert.equal(live[1].raw, ORIGINAL_NOTE);
      assert.equal(live[2].id, 2);
      assert.match(live[2].raw, /^@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z Helper\nYes\.\n$/);
      const stored = notesOf(await fs.readFile(full, "utf8"));
      assert.equal(stored[0].raw, "How?");
      assert.equal(stored[1].raw, ORIGINAL_NOTE);
      assert.equal(stored[2].raw, live[2].raw);

      const replyJson = await run(
        ["--json", ...commentArgs(port, "Helper", ["reply", THREAD_REL, "c1"])],
        {},
        "And.\n",
      );
      assert.equal(replyJson.code, 0);
      assert.equal(replyJson.stderr, "");
      assert.deepEqual(JSON.parse(replyJson.stdout), {
        path: THREAD_REL,
        id: "c1",
        note: 3,
        rev: 2,
      });

      const stale = await hello(port, "Helper");
      try {
        stale.send({
          type: "comment.reply",
          username: "Helper",
          path: THREAD_REL,
          id: "c1",
          rev: 0,
          text: "Later.\n",
        });
        const again = await stale.next((msg) => msg.type === "comment" || msg.type === "error");
        assert.equal(again.type, "comment");
        assert.equal(again.note, 4);
        assert.equal(again.rev, 3);
        const notes = notesOf(await fs.readFile(full, "utf8"));
        assert.equal(notes[0].raw, "How?");
        assert.equal(notes[1].raw, ORIGINAL_NOTE);
      } finally {
        stale.ws.close();
      }
    } finally {
      watcher.ws.close();
    }
  });
});

test("comment edit replaces one note when --expect matches its text, a bad note number or a stale rev on the socket is refused, and a note edit after a document edit still applies", async () => {
  await withDocs(async ({ dir, port }) => {
    const full = await writeThread(dir);
    const helper = await hello(port, "Helper");
    try {
      helper.send({
        type: "comment.edit",
        username: "Helper",
        path: THREAD_REL,
        id: "c1",
        note: "1",
        rev: 99,
        text: "Updated.",
      });
      const badNote = await helper.next((msg) => msg.type === "error" || msg.type === "comment");
      assert.equal(badNote.status, 400);
      helper.send({
        type: "comment.edit",
        username: "Helper",
        path: THREAD_REL,
        id: "c1",
        note: -1,
        rev: 0,
        text: "Updated.",
      });
      const negative = await helper.next((msg) => msg.type === "error" || msg.type === "comment");
      assert.equal(negative.status, 400);
      assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);
    } finally {
      helper.ws.close();
    }

    const same = await run(
      commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Because."]),
      {},
      "Because.",
    );
    assert.equal(same.code, 0);
    assert.equal(same.stdout, "note 1\n");
    assert.equal(same.stderr, "rev 0\n");
    assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);

    const edited = await run(
      commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Because."]),
      {},
      "Updated.",
    );
    assert.equal(edited.code, 0);
    assert.equal(edited.stdout, "note 1\n");
    assert.equal(edited.stderr, "rev 1\n");
    const notes = notesOf(await fs.readFile(full, "utf8"));
    assert.equal(notes[0].raw, "How?");
    assert.equal(notes[1].raw, `${GROK_LINE}\nUpdated.`);
    assert.equal(notes[1].id, 1);
    const changed = await fs.readFile(full, "utf8");

    const again = await run(
      commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Updated."]),
      {},
      "Updated.",
    );
    assert.equal(again.code, 0);
    assert.equal(again.stdout, "note 1\n");
    assert.equal(again.stderr, "rev 1\n");
    assert.equal(await fs.readFile(full, "utf8"), changed);

    const json = await run(
      ["--json", ...commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Updated."])],
      {},
      "Updated. again",
    );
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.deepEqual(JSON.parse(json.stdout), { path: THREAD_REL, id: "c1", note: 1, rev: 2 });
    assert.equal(notesOf(await fs.readFile(full, "utf8"))[1].raw, `${GROK_LINE}\nUpdated. again`);

    const separator = await run(
      commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Updated. again"]),
      {},
      "no\n::\n",
    );
    assert.equal(separator.code, shellStatus(400));
    assert.equal(separator.stdout, "");
    assert.equal(separator.stderr, "error 400\n");
    assert.equal(notesOf(await fs.readFile(full, "utf8"))[1].raw, `${GROK_LINE}\nUpdated. again`);
  });

  await withDocs(async ({ dir, port }) => {
    const full = await writeThread(dir);
    const helper = await hello(port, "Helper");
    try {
      helper.send({
        type: "comment.edit",
        username: "Helper",
        path: THREAD_REL,
        id: "c1",
        note: 1,
        rev: 99,
        text: "Updated.",
      });
      const stale = await helper.next((msg) => msg.type === "error" || msg.type === "comment");
      assert.equal(stale.status, 409);
      assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);
    } finally {
      helper.ws.close();
    }

    const saw = await run(
      editArgs(port, THREAD_REL),
      {},
      diffText([["-See {c1}this{/c1}.", "+Saw {c1}this{/c1}."]]),
    );
    assert.equal(saw.code, 0);
    const later = await run(
      commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Because."]),
      {},
      "Later.",
    );
    assert.equal(later.code, 0);
    const stored = await fs.readFile(full, "utf8");
    assert.equal(splitCommentNote(notesOf(stored)[1].raw).text, "Later.");
    assert.equal(stored.split("\n")[0], "Saw {c1}this{/c1}.");
  });
});

test("comment edit by anyone but the note's author, or of a note with no author line, exits 403 and writes nothing", async () => {
  await withDocs(async ({ dir, port }) => {
    const full = await writeThread(dir);
    const watcher = await hello(port, "watcher");
    try {
      await openDoc(watcher, "watcher", THREAD_REL);
      const writer = await run(
        commentArgs(port, "Writer", ["edit", THREAD_REL, "c1", "1", "--expect", "Because."]),
        {},
        "Updated.",
      );
      assert.equal(writer.code, shellStatus(403));
      assert.equal(writer.stdout, "");
      assert.equal(writer.stderr, "error 403\n");
      const note0 = await run(
        commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "0", "--expect", "How?"]),
        {},
        "Updated.",
      );
      assert.equal(note0.code, shellStatus(403));
      assert.equal(note0.stdout, "");
      assert.equal(note0.stderr, "error 403\n");
      assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);
      await listed(watcher);
      assert.equal(watcher.queue.some((msg) => msg.type === "doc"), false);
    } finally {
      watcher.ws.close();
    }
  });
});

test("a comment reply on a held span exits 409 held by that user, and a comment edit whose --expect no longer matches exits 409 with context", async () => {
  await withDocs(async ({ dir, port }) => {
    const full = await writeThread(dir);
    const holder = await hello(port, "Writer");
    const witness = await hello(port, "witness");
    try {
      await openDoc(witness, "witness", THREAD_REL);
      const opened = await openDoc(holder, "Writer", THREAD_REL);
      holder.send({
        type: "lock",
        username: "Writer",
        path: THREAD_REL,
        rev: opened.rev,
        anchor: 0,
        cursor: opened.text.length,
      });
      const locks = await holder.next((msg) => msg.type === "locks" && msg.path === THREAD_REL);
      assert.ok(locks.lines.some((line) => line && line.username === "Writer" && line.index === 0));
      const blocked = await run(commentArgs(port, "Helper", ["reply", THREAD_REL, "c1"]), {}, "Yes.\n");
      assert.equal(blocked.code, shellStatus(409));
      assert.equal(blocked.stdout, "");
      assert.equal(blocked.stderr, "error 409\nheld by Writer\n");
      assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);
      await listed(witness);
      assert.equal(witness.queue.some((msg) => msg.type === "doc"), false);

      const released = witness.next((msg) => (
        msg.type === "locks" && msg.path === THREAD_REL && !msg.lines.some((line) => line && line.username === "Writer")
      ));
      holder.ws.close();
      await released;
    } finally {
      holder.ws.close();
      witness.ws.close();
    }

    const edited = await run(
      commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Because."]),
      {},
      "Updated.",
    );
    assert.equal(edited.code, 0);
    assert.equal(edited.stderr, "rev 1\n");
    const changed = await fs.readFile(full, "utf8");
    assert.notEqual(changed, THREAD_DOC);
    const stale = await run(
      commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Because."]),
      {},
      "Nope.",
    );
    assert.equal(stale.code, shellStatus(409));
    assert.equal(stale.stdout, "");
    assert.equal(stale.stderr, "error 409\ncontext\n");
    assert.equal(await fs.readFile(full, "utf8"), changed);
    const moved = await run(
      commentArgs(port, "Helper", ["edit", THREAD_REL, "c1", "1", "--expect", "Updated."]),
      {},
      "Nope.",
    );
    assert.equal(moved.code, 0);
    assert.equal(moved.stderr, "rev 2\n");
    assert.equal(notesOf(await fs.readFile(full, "utf8"))[1].raw, `${GROK_LINE}\nNope.`);
  });
});

test("help lists the comment commands, a bad comment command exits 2 without a socket, and a missing thread or path exits 404", async () => {
  const help = await run(["help"]);
  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes("comment:"));
  assert.ok(help.stdout.includes("comment list"));
  assert.ok(help.stdout.includes("comment reply"));
  for (const line of [
    "comment list <path>",
    "comment show <path> <thread>",
    "comment reply <path> <thread>",
    "comment add <path> --start LINE:OFFSET --end LINE:OFFSET",
    "comment edit <path> <thread> <note> --expect TEXT",
    "comment resolve <path> <thread>",
    "comment open <path> <thread>",
    "comment delete <path> <thread>",
    "An agent leaves a question with `comment add PATH --start LINE:OFFSET --end LINE:OFFSET --expect TEXT` and the question on stdin.",
  ]) {
    assert.ok(help.stdout.includes(line), line);
  }
  assert.match(help.stdout, /--repo is required on list, show, create, edit, attach, delete, move, rename, rev, comment, ticket, directory, and search\./);

  const gate = await trap();
  try {
    const noRepo = await run(["--port", String(gate.port), "--user", "Helper", "comment", "list", THREAD_REL]);
    assert.equal(noRepo.code, 2);
    assert.equal(noRepo.stdout, "");
    assert.equal(noRepo.stderr, "viewmark: --repo is required\n");

    const cases = [
      [["comment", "list"], "path required"],
      [["comment", "show"], "path required"],
      [["comment", "reply"], "path required"],
      [["comment", "edit"], "path required"],
      [["comment", "list", "a.md", "b.md"], "unexpected argument"],
      [["comment", "show", "a.md"], "unexpected argument"],
      [["comment", "reply", "a.md", "c1", "extra"], "unexpected argument"],
      [["comment", "edit", "a.md", "c1", "1", "extra", "--expect", "x"], "unexpected argument"],
      [["comment", "nope", "a.md"], "unexpected argument"],
      [["comment", "edit", "a.md", "c1"], "invalid note"],
      [["comment", "edit", "a.md", "c1", "abc", "--expect", "x"], "invalid note"],
      [["comment", "edit", "a.md", "c1", "1.5", "--expect", "x"], "invalid note"],
      [["comment", "edit", "a.md", "c1", "1"], "edit requires --expect"],
      [["comment", "edit", "a.md", "c1", "1", "--rev", "nope"], "unexpected flag"],
      [["comment", "edit", "a.md", "c1", "1", "--rev", "1.5", "--expect", "x"], "unexpected flag"],
      [["comment", "reply", "a.md", "c1", "--rev", "1"], "unexpected flag"],
      [["comment", "resolve"], "path required"],
      [["comment", "open"], "path required"],
      [["comment", "delete"], "path required"],
      [["comment", "resolve", "a.md"], "unexpected argument"],
      [["comment", "open", "a.md"], "unexpected argument"],
      [["comment", "delete", "a.md"], "unexpected argument"],
      [["comment", "resolve", "a.md", "c1", "extra"], "unexpected argument"],
      [["comment", "open", "a.md", "c1", "extra"], "unexpected argument"],
      [["comment", "delete", "a.md", "c1", "extra"], "unexpected argument"],
      [["comment", "resolve", "a.md", "c1", "--rev", "1"], "unexpected flag"],
      [["comment", "open", "a.md", "c1", "--rev", "0"], "unexpected flag"],
      [["comment", "delete", "a.md", "c1", "--rev", "2"], "unexpected flag"],
      [["comment", "resolve", "a.md", "c1", "--expect", "x"], "unexpected flag"],
      [["comment", "open", "a.md", "c1", "--start", "1:0"], "unexpected flag"],
      [["comment", "delete", "a.md", "c1", "--end", "1:1"], "unexpected flag"],
      [["comment", "add"], "path required"],
      [["comment", "add", "a.md"], "add requires --start and --end"],
      [["comment", "add", "a.md", "--start", "1:0"], "add requires --start and --end"],
      [["comment", "add", "a.md", "--end", "1:1"], "add requires --start and --end"],
      [["comment", "add", "a.md", "--start", "foo", "--end", "1:1"], "invalid position"],
      [["comment", "add", "a.md", "--start", "1:0", "--end", "1:1", "extra"], "unexpected argument"],
      [["comment", "add", "a.md", "--start", "1:0", "--end", "1:1"], "add requires --expect"],
      [["comment", "add", "a.md", "--start", "1:0", "--end", "1:1", "--find", "x"], "unexpected flag"],
      [["comment", "add", "a.md", "--start", "1:0", "--end", "1:1", "--rev", "0"], "unexpected flag"],
      [["comment", "list", "a.md", "--start", "1:0", "--end", "1:1"], "unexpected flag"],
      [["comment", "show", "a.md", "c1", "--start", "1:0"], "unexpected flag"],
      [["comment", "reply", "a.md", "c1", "--end", "1:1"], "unexpected flag"],
      [["comment", "edit", "a.md", "c1", "0", "--expect", "x", "--start", "1:0"], "unexpected flag"],
      [["list", "--start", "1:0"], "unexpected flag"],
      [["show", "hello.md", "--end", "1:0"], "unexpected flag"],
    ];
    for (const [args, message] of cases) {
      const res = await run(["--port", String(gate.port), "--user", "Helper", "--repo", "docs", ...args]);
      assert.equal(res.code, 2, args.join(" "));
      assert.equal(res.stdout, "", args.join(" "));
      assert.equal(res.stderr, `viewmark: ${message}\n`, args.join(" "));
    }

    const negative = await run([
      "--port", String(gate.port),
      "--user", "Helper",
      "--repo", "docs",
      "comment", "edit",
      THREAD_REL,
      "c1",
      "-1",
    ]);
    assert.equal(negative.code, shellStatus(400));
    assert.equal(negative.stdout, "");
    assert.equal(negative.stderr, "error 400\n");
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withDocs(async ({ dir, port }) => {
    const full = await writeThread(dir);
    await fs.writeFile(path.join(dir, "notes", "keep.markdown"), "See {k}k{/k}.\n\n```comment k\nhi\n```\n");
    const markdown = await run(commentArgs(port, "Helper", ["list", "notes/keep.markdown"]));
    assert.equal(markdown.code, 0);
    assert.equal(markdown.stdout, "k\n");

    const missingThread = await run(commentArgs(port, "Helper", ["show", THREAD_REL, "missing"]));
    assert.equal(missingThread.code, shellStatus(404));
    assert.equal(missingThread.stdout, "");
    assert.equal(missingThread.stderr, "error 404\n");
    const missingReply = await run(commentArgs(port, "Helper", ["reply", THREAD_REL, "missing"]), {}, "Yes.\n");
    assert.equal(missingReply.code, shellStatus(404));
    assert.equal(missingReply.stderr, "error 404\n");
    assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);

    const badId = await run(commentArgs(port, "Helper", ["reply", THREAD_REL, "1c"]), {}, "Yes.\n");
    assert.equal(badId.code, shellStatus(400));
    assert.equal(badId.stderr, "error 400\n");

    const ticket = await run(commentArgs(port, "Helper", ["list", "tickets/x.md"]));
    assert.equal(ticket.code, shellStatus(400));
    assert.equal(ticket.stdout, "");
    assert.equal(ticket.stderr, "error 400\n");
    const text = await run(commentArgs(port, "Helper", ["list", "skip.txt"]));
    assert.equal(text.code, shellStatus(400));
    assert.equal(text.stderr, "error 400\n");
    const bare = await run(commentArgs(port, "Helper", ["reply", "hello", "c1"]), {}, "Yes.\n");
    assert.equal(bare.code, shellStatus(400));
    assert.equal(bare.stderr, "error 400\n");
    const missing = await run(commentArgs(port, "Helper", ["list", "missing.md"]));
    assert.equal(missing.code, shellStatus(404));
    assert.equal(missing.stderr, "error 404\n");
    const parent = await run(commentArgs(port, "Helper", ["list", "../hello.md"]));
    assert.equal(parent.code, shellStatus(404));
    assert.equal(parent.stderr, "error 404\n");
    const rooted = await run(commentArgs(port, "Helper", ["show", "/hello.md", "c1"]));
    assert.equal(rooted.code, shellStatus(404));
    assert.equal(await fs.readFile(full, "utf8"), THREAD_DOC);

    const alone = await hello(port, "Helper", null);
    try {
      alone.send({ type: "comment.threads", username: "Helper", path: "hello.md" });
      const msg = await alone.next((item) => item.type === "error" || item.type === "comments");
      assert.equal(msg.type, "error");
      assert.equal(msg.status, 400);
    } finally {
      alone.ws.close();
    }
  });
});

async function captureComment(args, input, text, rev = 4) {
  const messages = [];
  let peer = null;
  const server = http.createServer();
  server.on("upgrade", (req, socket) => {
    peer = socket;
    const key = req.headers["sec-websocket-key"];
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n` +
        "\r\n",
    );
    const parser = createParser({
      requireMask: true,
      onText(payload) {
        const msg = JSON.parse(payload.toString("utf8"));
        messages.push(msg);
        let reply = null;
        if (msg.type === "open") reply = { type: "file", path: msg.path, rev, text, locks: [] };
        else if (msg.type === "comment.add") {
          reply = { type: "comment", path: msg.path, id: "c1", note: 0, rev: rev + 1 };
        }
        if (reply) socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(reply))));
      },
      onPing(payload) {
        socket.write(encodeFrame(0xa, payload));
      },
      onClose() {
        socket.end();
      },
      onError() {
        socket.destroy();
      },
    });
    socket.on("data", (chunk) => parser.push(chunk));
    socket.on("error", () => {});
  });
  await listen(server);
  try {
    const res = await run(
      ["--port", String(server.address().port), "--user", "Writer", "--repo", "docs", ...args],
      {},
      input,
    );
    return { res, messages };
  } finally {
    peer?.destroy();
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

function addedMessage(messages) {
  return messages.find((msg) => msg.type === "comment.add");
}

test("comment add wraps the --start and --end range when --expect matches and stores the question as note 0, and a refused comment add writes nothing", async () => {
  const fox = "See the fox.\n";
  const question = "Is this the right animal?\n";
  const gate = await trap();
  try {
    const silent = [
      [["comment", "add", "notes/fox.md", "--start", "1:8", "--end", "1:11", "--expect", "fox"], ""],
      [["comment", "add", "notes/fox.md", "--start", "1:8", "--end", "1:11", "--expect", "fox"], "Yes.\n::\nno\n"],
      [["comment", "add", "notes/fox.md", "--start", "1:8", "--end", "1:11", "--expect", "fox"], ":: 3\n"],
      [["comment", "add", "notes/fox.md", "--start", "1:8", "--end", "1:8", "--expect", "fox"], question],
      [["comment", "add", "notes/fox.md", "--start", "0:0", "--end", "1:1", "--expect", "x"], question],
      [["comment", "add", "notes/fox.md", "--start", "1:-1", "--end", "1:2", "--expect", "x"], question],
      [["comment", "add", "notes/fox.md", "--start", "-3:0", "--end", "1:1", "--expect", "x"], question],
    ];
    for (const [args, input] of silent) {
      const res = await run(
        ["--port", String(gate.port), "--user", "Writer", "--repo", "docs", ...args],
        {},
        input,
      );
      assert.equal(res.code, shellStatus(400), `${args.join(" ")} ${JSON.stringify(input)}`);
      assert.equal(res.stdout, "", args.join(" "));
      assert.equal(res.stderr, "error 400\n", args.join(" "));
    }
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  const sent = await captureComment(
    ["comment", "add", "notes/fox.md", "--start", "1:8", "--end", "1:11", "--expect", "fox"],
    question,
    fox,
  );
  assert.equal(sent.res.code, 0);
  assert.equal(sent.res.stdout, "c1\n");
  assert.equal(sent.res.stderr, "rev 5\n");
  assert.deepEqual(sent.messages.map((msg) => msg.type), ["hello", "repo", "comment.add"]);
  assert.deepEqual(addedMessage(sent.messages), {
    type: "comment.add",
    username: "Writer",
    path: "notes/fox.md",
    start: { line: 1, offset: 8 },
    end: { line: 1, offset: 11 },
    expect: "fox",
    text: question,
  });

  const jsonWire = await captureComment(
    ["--json", "comment", "add", "notes/fox.md", "--start", "1:8", "--end", "1:11", "--expect", "fox"],
    question,
    fox,
  );
  assert.equal(jsonWire.res.code, 0);
  assert.equal(jsonWire.res.stderr, "");
  assert.deepEqual(JSON.parse(jsonWire.res.stdout), {
    path: "notes/fox.md",
    id: "c1",
    note: 0,
    rev: 5,
  });

  const wrapped = await captureComment(
    ["comment", "add", "notes/pair.md", "--start", "1:0", "--end", "2:0", "--expect", "one\n"],
    question,
    "one\ntwo\n",
  );
  assert.equal(wrapped.res.code, 0);
  assert.deepEqual(addedMessage(wrapped.messages).start, { line: 1, offset: 0 });
  assert.deepEqual(addedMessage(wrapped.messages).end, { line: 2, offset: 0 });
  assert.equal(addedMessage(wrapped.messages).expect, "one\n");

  const throughPeriod = await captureComment(
    ["comment", "add", "notes/fox.md", "--start", "1:8", "--end", "1:12", "--expect", "fox."],
    question,
    fox,
  );
  assert.equal(throughPeriod.res.code, 0);
  assert.deepEqual(addedMessage(throughPeriod.messages).end, { line: 1, offset: 12 });
  assert.equal(addedMessage(throughPeriod.messages).expect, "fox.");

  const reversed = await captureComment(
    ["comment", "add", "notes/fox.md", "--start", "1:11", "--end", "1:8", "--expect", "fox"],
    question,
    fox,
  );
  assert.equal(reversed.res.code, 0);
  assert.deepEqual(addedMessage(reversed.messages).start, { line: 1, offset: 11 });
  assert.deepEqual(addedMessage(reversed.messages).end, { line: 1, offset: 8 });
  assert.equal(addedMessage(reversed.messages).expect, "fox");

  await withDocs(async ({ dir, port }) => {
    const rel = "notes/fox.md";
    const full = path.join(dir, rel);
    await fs.writeFile(full, fox);
    const wrong = await run(
      commentArgs(port, "Writer", ["add", rel, "--start", "1:8", "--end", "1:11", "--expect", "cat"]),
      {},
      question,
    );
    assert.equal(wrong.code, shellStatus(409));
    assert.equal(wrong.stdout, "");
    assert.equal(wrong.stderr, "error 409\ncontext\n");
    assert.equal(await fs.readFile(full, "utf8"), fox);
    const witness = await hello(port, "witness");
    try {
      await openDoc(witness, "witness", rel);
      const added = await run(
        commentArgs(port, "Writer", ["add", rel, "--start", "1:8", "--end", "1:11", "--expect", "fox"]),
        {},
        question,
      );
      assert.equal(added.code, 0);
      assert.equal(added.stdout, "c1\n");
      assert.equal(added.stderr, "rev 1\n");
      const stored = await fs.readFile(full, "utf8");
      assert.equal(stored.startsWith("See the {c1}fox{/c1}.\n"), true);
      const thread = commentThreads(stored).find((item) => item.id === "c1");
      const notes = parseCommentNotes(thread.body);
      assert.equal(notes.length, 1);
      assert.equal(notes[0].id, 0);
      const parts = splitCommentNote(notes[0].raw);
      assert.equal(parts.author, "Writer");
      assert.equal(parts.text, question);
      assert.match(parts.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      const doc = await witness.next((msg) => msg.type === "doc" && msg.path === rel);
      assert.equal(doc.rev, 1);
      assert.equal(doc.actor, "Writer");
      assert.equal(doc.text, stored);
      await listed(witness);
      assert.equal(witness.queue.filter((msg) => msg.type === "doc").length, 0);
    } finally {
      witness.ws.close();
    }

    const revFull = path.join(dir, "notes/rev.md");
    await fs.writeFile(revFull, fox);
    const backward = await run(
      commentArgs(port, "Writer", ["add", "notes/rev.md", "--start", "1:11", "--end", "1:8", "--expect", "fox"]),
      {},
      question,
    );
    assert.equal(backward.code, 0);
    assert.equal(backward.stdout, "c1\n");
    assert.equal((await fs.readFile(revFull, "utf8")).startsWith("See the {c1}fox{/c1}.\n"), true);

    const dotFull = path.join(dir, "notes/dot.md");
    await fs.writeFile(dotFull, fox);
    const dotted = await run(
      commentArgs(port, "Writer", ["add", "notes/dot.md", "--start", "1:8", "--end", "1:12", "--expect", "fox."]),
      {},
      question,
    );
    assert.equal(dotted.code, 0);
    assert.equal((await fs.readFile(dotFull, "utf8")).startsWith("See the {c1}fox.{/c1}\n"), true);

    const pairFull = path.join(dir, "notes/pair.md");
    await fs.writeFile(pairFull, "one\ntwo\n");
    const pair = await run(
      commentArgs(port, "Writer", ["add", "notes/pair.md", "--start", "1:0", "--end", "2:0", "--expect", "one\n"]),
      {},
      question,
    );
    assert.equal(pair.code, 0);
    assert.equal(pair.stdout, "c1\n");
    assert.equal((await fs.readFile(pairFull, "utf8")).startsWith("{c1}one{/c1}\ntwo\n"), true);

    const shortFull = path.join(dir, "notes/short.md");
    await fs.writeFile(shortFull, fox);
    const watcher = await hello(port, "witness");
    try {
      await openDoc(watcher, "witness", "notes/short.md");
      const missing = await run(
        commentArgs(port, "Writer", ["add", "notes/short.md", "--start", "9:0", "--end", "9:1", "--expect", "x"]),
        {},
        question,
      );
      assert.equal(missing.code, shellStatus(400));
      assert.equal(missing.stdout, "");
      assert.equal(missing.stderr, "error 400\n");
      assert.equal(await fs.readFile(shortFull, "utf8"), fox);
      await listed(watcher);
      assert.equal(watcher.queue.some((msg) => msg.type === "doc"), false);
    } finally {
      watcher.ws.close();
    }

    const over = await run(
      commentArgs(port, "Writer", ["add", "notes/short.md", "--start", "1:0", "--end", "1:13", "--expect", "x"]),
      {},
      question,
    );
    assert.equal(over.code, shellStatus(400));
    assert.equal(over.stderr, "error 400\n");
    assert.equal(await fs.readFile(shortFull, "utf8"), fox);

    const jsonFull = path.join(dir, "notes/json.md");
    await fs.writeFile(jsonFull, fox);
    const json = await run(
      ["--json", ...commentArgs(port, "Writer", ["add", "notes/json.md", "--start", "1:8", "--end", "1:11", "--expect", "fox"])],
      {},
      question,
    );
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.deepEqual(JSON.parse(json.stdout), { path: "notes/json.md", id: "c1", note: 0, rev: 1 });
    const jsonDoc = await fs.readFile(jsonFull, "utf8");
    assert.equal(jsonDoc.startsWith("See the {c1}fox{/c1}.\n"), true);
    const jsonNote = splitCommentNote(parseCommentNotes(commentThreads(jsonDoc)[0].body)[0].raw);
    assert.equal(jsonNote.author, "Writer");
    assert.equal(jsonNote.text, question);

    const fence = "```\ncode\n```\n";
    const fenceFull = path.join(dir, "notes/fence.md");
    await fs.writeFile(fenceFull, fence);
    const fenced = await run(
      commentArgs(port, "Writer", ["add", "notes/fence.md", "--start", "1:0", "--end", "1:3", "--expect", "```"]),
      {},
      question,
    );
    assert.equal(fenced.code, shellStatus(409));
    assert.equal(fenced.stdout, "");
    assert.equal(fenced.stderr, "error 409\noverlaps a fence\n");
    assert.equal(await fs.readFile(fenceFull, "utf8"), fence);

    const table = "| Login stalls | Ends the character |\n| --- | --- |\n| yes | no |\n";
    const tableFull = path.join(dir, "notes/table.md");
    await fs.writeFile(tableFull, table);
    const row = await run(
      commentArgs(port, "Writer", ["add", "notes/table.md", "--start", "3:2", "--end", "3:9", "--expect", "yes | n"]),
      {},
      question,
    );
    assert.equal(row.code, shellStatus(409));
    assert.equal(row.stdout, "");
    assert.equal(row.stderr, "error 409\noverlaps a table\n");
    assert.equal(await fs.readFile(tableFull, "utf8"), table);
    const cell = await run(
      commentArgs(port, "Writer", ["add", "notes/table.md", "--start", "3:2", "--end", "3:5", "--expect", "yes"]),
      {},
      question,
    );
    assert.equal(cell.code, 0);
    assert.equal((await fs.readFile(tableFull, "utf8")).includes("{c1}yes{/c1}"), true);

    const marked = "See {c1}fox{/c1}.\n";
    const splitFull = path.join(dir, "notes/split.md");
    await fs.writeFile(splitFull, marked);
    const split = await run(
      commentArgs(port, "Writer", ["add", "notes/split.md", "--start", "1:9", "--end", "1:16", "--expect", "ox{/c1}"]),
      {},
      question,
    );
    assert.equal(split.code, shellStatus(409));
    assert.equal(split.stdout, "");
    assert.equal(split.stderr, "error 409\nsplits a comment\n");
    assert.equal(await fs.readFile(splitFull, "utf8"), marked);

    // Ticket ytbrpsuq: a range that ends at the next item's start keeps its tags in its own item.
    const items = "- a\n- b\n- c\n";
    const itemsFull = path.join(dir, "notes/items.md");
    await fs.writeFile(itemsFull, items);
    const item = await run(
      commentArgs(port, "Ada", ["add", "notes/items.md", "--start", "2:2", "--end", "3:0", "--expect", "b\n"]),
      {},
      question,
    );
    assert.equal(item.code, 0);
    assert.equal((await fs.readFile(itemsFull, "utf8")).startsWith("- a\n- {c1}b{/c1}\n- c\n"), true);

    const image = "![a](b.png)\nx\n";
    const imageFull = path.join(dir, "notes/image.md");
    await fs.writeFile(imageFull, image);
    const pictured = await run(
      commentArgs(port, "Ada", ["add", "notes/image.md", "--start", "1:0", "--end", "2:1", "--expect", "![a](b.png)\nx"]),
      {},
      question,
    );
    assert.equal(pictured.code, 0);
    assert.equal((await fs.readFile(imageFull, "utf8")).startsWith("![a](b.png)\n{c1}x{/c1}\n"), true);

    const stray = "|---|---|\n---\n";
    const strayFull = path.join(dir, "notes/stray.md");
    await fs.writeFile(strayFull, stray);
    const drawn = await run(
      commentArgs(port, "Ada", ["add", "notes/stray.md", "--start", "1:0", "--end", "1:1", "--expect", "|"]),
      {},
      question,
    );
    assert.equal(drawn.code, shellStatus(409));
    assert.equal(drawn.stdout, "");
    assert.equal(drawn.stderr, "error 409\nchanges how a block is drawn\n");
    assert.equal(await fs.readFile(strayFull, "utf8"), stray);

    const holdFull = path.join(dir, "notes/hold.md");
    await fs.writeFile(holdFull, fox);
    const holder = await hello(port, "Writer");
    const seeing = await hello(port, "witness");
    try {
      await openDoc(seeing, "witness", "notes/hold.md");
      const opened = await openDoc(holder, "Writer", "notes/hold.md");
      holder.send({
        type: "lock",
        username: "Writer",
        path: "notes/hold.md",
        rev: opened.rev,
        anchor: 0,
        cursor: opened.text.length,
      });
      await holder.next((msg) => msg.type === "locks" && msg.path === "notes/hold.md");
      await seeing.next((msg) => msg.type === "locks" && msg.path === "notes/hold.md");
      const blocked = await run(
        commentArgs(port, "Reader", ["add", "notes/hold.md", "--start", "1:8", "--end", "1:11", "--expect", "fox"]),
        {},
        question,
      );
      assert.equal(blocked.code, shellStatus(409));
      assert.equal(blocked.stdout, "");
      assert.equal(blocked.stderr, "error 409\nheld by Writer\n");
      assert.equal(await fs.readFile(holdFull, "utf8"), fox);
      await listed(seeing);
      assert.equal(seeing.queue.some((msg) => msg.type === "doc"), false);
    } finally {
      holder.ws.close();
      seeing.ws.close();
    }

    const gone = await run(
      commentArgs(port, "Writer", ["add", "notes/missing.md", "--start", "1:0", "--end", "1:1", "--expect", "x"]),
      {},
      question,
    );
    assert.equal(gone.code, shellStatus(404));
    assert.equal(gone.stdout, "");
    assert.equal(gone.stderr, "error 404\n");
  });
});

const PARAS = "Alpha paragraph stays put.\n\nBeta paragraph has a tail the bot would change.\n\nGamma paragraph stays put.\n";
const TAIL_QUESTION = "Is the tail right?\n";

function linePos(text, needle) {
  const at = text.indexOf(needle);
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const offset = at - lineStart;
  return { line: text.slice(0, at).split("\n").length, offset, end: offset + needle.length };
}

function botEditArgs(port, rel) {
  return ["--port", String(port), "--user", "bot", "--repo", "docs", "edit", rel];
}

function tailDiff() {
  return diffText([[
    "-Beta paragraph has a tail the bot would change.",
    "+Beta paragraph has a tail the bot did change.",
  ]]);
}

function tailComment(port, rel) {
  const pos = linePos(PARAS, "would change");
  return commentArgs(port, "bot", [
    "add",
    rel,
    "--start", `${pos.line}:${pos.offset}`,
    "--end", `${pos.line}:${pos.end}`,
    "--expect", "would change",
  ]);
}

test("a caret in one paragraph does not hold the next paragraph or the blank line between them", async () => {
  await withDocs(async ({ dir, port }) => {
    const would = linePos(PARAS, "would change");
    const gamma = linePos(PARAS, "Gamma");
    assert.equal(would.line, 3);
    assert.equal(gamma.line, 5);
    assert.equal(gamma.offset, 0);

    // PARAS is five blocks: Alpha 0, a blank line 1, Beta 2, a blank line 3, and Gamma 4.
    async function place(rel, caret, heldIndex) {
      await fs.writeFile(path.join(dir, rel), PARAS);
      const writer = await hello(port, "Writer");
      const witness = await hello(port, "witness");
      const opened = await openDoc(writer, "Writer", rel);
      await openDoc(witness, "witness", rel);
      assert.equal(opened.text, PARAS);
      assert.equal(opened.rev, 0);
      writer.send({
        type: "lock",
        username: "Writer",
        path: rel,
        anchor: caret,
        cursor: caret,
        rev: 0,
      });
      const locks = await writer.next((msg) => msg.type === "locks" && msg.path === rel);
      assert.deepEqual(locks.lines, [{ index: heldIndex, username: "Writer" }]);
      await witness.next((msg) => msg.type === "locks" && msg.path === rel);
      return { writer, witness };
    }

    async function rejectBot(rel) {
      const blocked = await run(botEditArgs(port, rel), {}, tailDiff());
      assert.equal(blocked.code, shellStatus(409));
      assert.equal(blocked.stdout, PARAS);
      assert.equal(blocked.stderr, "rev 0\nconflict\nheld by Writer\n");
      const comment = await run(tailComment(port, rel), {}, TAIL_QUESTION);
      assert.equal(comment.code, shellStatus(409));
      assert.equal(comment.stdout, "");
      assert.equal(comment.stderr, "error 409\nheld by Writer\n");
      assert.equal(await fs.readFile(path.join(dir, rel), "utf8"), PARAS);
      assert.equal((await fs.readFile(path.join(dir, rel), "utf8")).includes("```comment"), false);
    }

    const heldAt = PARAS.indexOf("Beta");
    const held = await place("held.md", heldAt, 2);
    try {
      await rejectBot("held.md");
      await listed(held.witness);
      assert.equal(held.witness.queue.some((msg) => msg.type === "doc"), false);

      held.writer.send({
        type: "edit",
        username: "Writer",
        path: "held.md",
        rev: 0,
        op: "insert",
        text: "X",
        anchor: heldAt,
        cursor: heldAt,
      });
      const inserted = await held.writer.next((msg) => msg.type === "doc" || msg.type === "error");
      assert.equal(inserted.type, "doc");
      const xBody = `${PARAS.slice(0, heldAt)}X${PARAS.slice(heldAt)}`;
      assert.equal(xBody.split("\n")[2].startsWith("X"), true);
      assert.equal(inserted.actor, "Writer");
      assert.equal(inserted.inserted, "X");
      assert.equal(inserted.text, xBody);
      const seen = await held.witness.next((msg) => msg.type === "doc" && msg.path === "held.md");
      assert.equal(seen.actor, "Writer");
      assert.equal(seen.inserted, "X");
      assert.equal(seen.text, xBody);
      assert.equal(await fs.readFile(path.join(dir, "held.md"), "utf8"), xBody);

      const again = await run(
        botEditArgs(port, "held.md"),
        {},
        diffText([[
          "-XBeta paragraph has a tail the bot would change.",
          "+XBeta paragraph has a tail the bot did change.",
        ]]),
      );
      assert.equal(again.code, shellStatus(409));
      assert.equal(again.stdout, xBody);
      assert.equal(again.stderr, "rev 1\nconflict\nheld by Writer\n");
      const shifted = linePos(xBody, "would change");
      const commented = await run(
        commentArgs(port, "bot", [
          "add",
          "held.md",
          "--start", `${shifted.line}:${shifted.offset}`,
          "--end", `${shifted.line}:${shifted.end}`,
          "--expect", "would change",
        ]),
        {},
        TAIL_QUESTION,
      );
      assert.equal(commented.code, shellStatus(409));
      assert.equal(commented.stdout, "");
      assert.equal(commented.stderr, "error 409\nheld by Writer\n");
      assert.equal(await fs.readFile(path.join(dir, "held.md"), "utf8"), xBody);
      assert.equal(xBody.includes("```comment"), false);
      await listed(held.witness);
      assert.equal(held.witness.queue.some((msg) => msg.type === "doc"), false);
    } finally {
      held.writer.ws.close();
      held.witness.ws.close();
    }

    const inside = await place("inside.md", PARAS.indexOf("the bot would change"), 2);
    try {
      await rejectBot("inside.md");
      await listed(inside.witness);
      assert.equal(inside.witness.queue.some((msg) => msg.type === "doc"), false);
    } finally {
      inside.writer.ws.close();
      inside.witness.ws.close();
    }

    const other = await place("other.md", PARAS.indexOf("Alpha"), 0);
    try {
      const edited = await run(botEditArgs(port, "other.md"), {}, tailDiff());
      assert.equal(edited.code, 0);
      const changed = PARAS.replace("the bot would change", "the bot did change");
      assert.equal(edited.stdout, changed);
      assert.equal(edited.stdout.split("\n")[0], "Alpha paragraph stays put.");
      assert.equal(edited.stdout.split("\n")[2].endsWith("the bot did change."), true);
      assert.equal(await fs.readFile(path.join(dir, "other.md"), "utf8"), changed);

      const added = await run(
        commentArgs(port, "bot", [
          "add",
          "other.md",
          "--start", `${gamma.line}:${gamma.offset}`,
          "--end", `${gamma.line}:${gamma.end}`,
          "--expect", "Gamma",
        ]),
        {},
        TAIL_QUESTION,
      );
      assert.equal(added.code, 0);
      const stored = await fs.readFile(path.join(dir, "other.md"), "utf8");
      assert.equal(stored.split("\n")[0], "Alpha paragraph stays put.");
      assert.match(stored, /\{c1\}Gamma\{\/c1\}/);
      assert.match(stored, /```comment c1/);
      const thread = commentThreads(stored).find((item) => item.id === "c1");
      assert.ok(thread);
      const note = splitCommentNote(parseCommentNotes(thread.body)[0].raw);
      assert.equal(note.author, "bot");
      assert.equal(note.text, TAIL_QUESTION);
      assert.equal(stored.split("\n")[2], "Beta paragraph has a tail the bot did change.");
    } finally {
      other.writer.ws.close();
      other.witness.ws.close();
    }

    const gap = await place("gap.md", PARAS.indexOf("\n\n") + 1, 1);
    try {
      const edited = await run(botEditArgs(port, "gap.md"), {}, tailDiff());
      assert.equal(edited.code, 0);
      const changed = PARAS.replace("the bot would change", "the bot did change");
      assert.equal(edited.stdout.split("\n")[0], "Alpha paragraph stays put.");
      assert.equal(edited.stdout.split("\n")[2].endsWith("the bot did change."), true);
      assert.equal(await fs.readFile(path.join(dir, "gap.md"), "utf8"), changed);
      const marked = linePos(changed, "Gamma");
      const added = await run(
        commentArgs(port, "bot", [
          "add",
          "gap.md",
          "--start", `${marked.line}:${marked.offset}`,
          "--end", `${marked.line}:${marked.end}`,
          "--expect", "Gamma",
        ]),
        {},
        TAIL_QUESTION,
      );
      assert.equal(added.code, 0);
      const stored = await fs.readFile(path.join(dir, "gap.md"), "utf8");
      assert.equal(stored.split("\n")[0], "Alpha paragraph stays put.");
      assert.match(stored, /\{c1\}Gamma\{\/c1\}/);
    } finally {
      gap.writer.ws.close();
      gap.witness.ws.close();
    }
  });
});

function dropQueued(client, pred) {
  for (let i = client.queue.length - 1; i >= 0; i -= 1) {
    if (pred(client.queue[i])) client.queue.splice(i, 1);
  }
}

async function lockWhole(port, username, rel) {
  const holder = await hello(port, username);
  const opened = await openDoc(holder, username, rel);
  holder.send({
    type: "lock",
    username,
    path: rel,
    rev: opened.rev,
    anchor: 0,
    cursor: opened.text.length,
  });
  const locks = await holder.next((msg) => msg.type === "locks" && msg.path === rel);
  assert.ok(locks.lines.some((line) => line && line.username === username));
  return holder;
}

async function releaseHold(holder, witness, rel, username) {
  dropQueued(witness, (msg) => msg.type === "locks" && msg.path === rel);
  const released = witness.next((msg) => (
    msg.type === "locks" && msg.path === rel && !msg.lines.some((line) => line && line.username === username)
  ));
  holder.ws.close();
  await released;
}

async function captureCommentCommand(args, replyFor) {
  const messages = [];
  let peer = null;
  const server = http.createServer();
  server.on("upgrade", (req, socket) => {
    peer = socket;
    const key = req.headers["sec-websocket-key"];
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n` +
        "\r\n",
    );
    const parser = createParser({
      requireMask: true,
      onText(payload) {
        const msg = JSON.parse(payload.toString("utf8"));
        messages.push(msg);
        const reply = replyFor(msg);
        if (reply) socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(reply))));
      },
      onPing(payload) {
        socket.write(encodeFrame(0xa, payload));
      },
      onClose() {
        socket.end();
      },
      onError() {
        socket.destroy();
      },
    });
    socket.on("data", (chunk) => parser.push(chunk));
    socket.on("error", () => {});
  });
  await listen(server);
  try {
    const res = await run(
      ["--port", String(server.address().port), "--user", "Writer", "--repo", "docs", ...args],
    );
    return { res, messages };
  } finally {
    peer?.destroy();
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

function commentCommandReply(msg) {
  if (msg.type === "comment.resolve") {
    const body = { type: "comment", path: msg.path, id: msg.id, resolved: msg.resolved, rev: 5 };
    if (msg.id === "same") body.unchanged = true;
    return body;
  }
  if (msg.type === "comment.delete") return { type: "comment", path: msg.path, id: msg.id, rev: 6 };
  return null;
}

test("comment resolve, comment open, and comment delete change only that thread, answer 0 when already done, and refuse another author with 403 and a held span with 409", async () => {
  const resolvedWire = await captureCommentCommand(
    ["comment", "resolve", "notes/thread.md", "c1"],
    commentCommandReply,
  );
  assert.equal(resolvedWire.res.code, 0);
  assert.equal(resolvedWire.res.stdout, "c1 resolved\n");
  assert.equal(resolvedWire.res.stderr, "rev 5\n");
  assert.deepEqual(resolvedWire.messages.map((msg) => msg.type), ["hello", "repo", "comment.resolve"]);
  assert.deepEqual(resolvedWire.messages[2], {
    type: "comment.resolve",
    username: "Writer",
    path: "notes/thread.md",
    id: "c1",
    resolved: true,
  });

  const resolveJson = await captureCommentCommand(
    ["--json", "comment", "resolve", "notes/thread.md", "c1"],
    commentCommandReply,
  );
  assert.equal(resolveJson.res.code, 0);
  assert.equal(resolveJson.res.stderr, "");
  assert.deepEqual(JSON.parse(resolveJson.res.stdout), {
    path: "notes/thread.md",
    id: "c1",
    resolved: true,
    rev: 5,
  });
  assert.deepEqual(Object.keys(JSON.parse(resolveJson.res.stdout)), ["path", "id", "resolved", "rev"]);

  const openedWire = await captureCommentCommand(
    ["comment", "open", "notes/thread.md", "c1"],
    commentCommandReply,
  );
  assert.equal(openedWire.res.code, 0);
  assert.equal(openedWire.res.stdout, "c1 open\n");
  assert.equal(openedWire.res.stderr, "rev 5\n");
  assert.deepEqual(openedWire.messages[2], {
    type: "comment.resolve",
    username: "Writer",
    path: "notes/thread.md",
    id: "c1",
    resolved: false,
  });

  const openJson = await captureCommentCommand(
    ["--json", "comment", "open", "notes/thread.md", "c1"],
    commentCommandReply,
  );
  assert.equal(openJson.res.code, 0);
  assert.equal(openJson.res.stderr, "");
  assert.deepEqual(JSON.parse(openJson.res.stdout), {
    path: "notes/thread.md",
    id: "c1",
    resolved: false,
    rev: 5,
  });

  const same = await captureCommentCommand(
    ["comment", "resolve", "notes/thread.md", "same"],
    commentCommandReply,
  );
  assert.equal(same.res.code, 0);
  assert.equal(same.res.stdout, "");
  assert.equal(same.res.stderr, "");
  const sameJson = await captureCommentCommand(
    ["--json", "comment", "open", "notes/thread.md", "same"],
    commentCommandReply,
  );
  assert.equal(sameJson.res.code, 0);
  assert.equal(sameJson.res.stdout, "");
  assert.equal(sameJson.res.stderr, "");

  const deletedWire = await captureCommentCommand(
    ["comment", "delete", "notes/thread.md", "c1"],
    commentCommandReply,
  );
  assert.equal(deletedWire.res.code, 0);
  assert.equal(deletedWire.res.stdout, "c1\n");
  assert.equal(deletedWire.res.stderr, "rev 6\n");
  assert.deepEqual(deletedWire.messages.map((msg) => msg.type), ["hello", "repo", "comment.delete"]);
  assert.deepEqual(deletedWire.messages[2], {
    type: "comment.delete",
    username: "Writer",
    path: "notes/thread.md",
    id: "c1",
  });
  const deleteJson = await captureCommentCommand(
    ["--json", "comment", "delete", "notes/thread.md", "c1"],
    commentCommandReply,
  );
  assert.equal(deleteJson.res.code, 0);
  assert.equal(deleteJson.res.stderr, "");
  assert.deepEqual(JSON.parse(deleteJson.res.stdout), { path: "notes/thread.md", id: "c1", rev: 6 });
  assert.deepEqual(Object.keys(JSON.parse(deleteJson.res.stdout)), ["path", "id", "rev"]);

  const writerLine = "@2026-10-05T16:00:00.000Z Writer";
  const doc = [
    "See {c1}this{/c1} and {c2}that{/c2}.",
    "",
    "```comment c1",
    ":: 0",
    writerLine,
    "Question.",
    "```",
    "",
    "```comment c2",
    ":: 0",
    writerLine,
    "Other.",
    "```",
    "",
  ].join("\n");
  const rel = "notes/gate.md";

  await withDocs(async ({ dir, port }) => {
    const full = path.join(dir, rel);
    await fs.writeFile(full, doc);
    await writeThread(dir);
    const anon = path.join(dir, THREAD_REL);

    const helper = await run(commentArgs(port, "Helper", ["resolve", rel, "c1"]));
    assert.equal(helper.code, shellStatus(403));
    assert.equal(helper.stdout, "");
    assert.equal(helper.stderr, "error 403\n");
    const helperJson = await run(["--json", ...commentArgs(port, "Helper", ["delete", rel, "c1"])]);
    assert.equal(helperJson.code, shellStatus(403));
    assert.equal(helperJson.stdout, "");
    assert.equal(helperJson.stderr, "error 403\n");
    const helperOpen = await run(commentArgs(port, "Helper", ["open", rel, "c1"]));
    assert.equal(helperOpen.code, shellStatus(403));
    assert.equal(helperOpen.stdout, "");
    assert.equal(await fs.readFile(full, "utf8"), doc);

    const anonResolve = await run(commentArgs(port, "Helper", ["resolve", THREAD_REL, "c1"]));
    assert.equal(anonResolve.code, shellStatus(403));
    assert.equal(anonResolve.stdout, "");
    assert.equal(anonResolve.stderr, "error 403\n");
    assert.equal(await fs.readFile(anon, "utf8"), THREAD_DOC);

    const probe = await hello(port, "Writer");
    const witness = await hello(port, "witness");
    try {
      await openDoc(witness, "witness", rel);
      probe.send({ type: "comment.resolve", username: "Writer", path: rel, id: "c1", resolved: "yes" });
      assert.equal((await probe.next((msg) => msg.type === "error" || msg.type === "comment")).status, 400);
      probe.send({ type: "comment.delete", username: "Writer", path: rel, id: "missing" });
      assert.equal((await probe.next((msg) => msg.type === "error" || msg.type === "comment")).status, 404);
      assert.equal(await fs.readFile(full, "utf8"), doc);

      const resolved = await run(commentArgs(port, "Writer", ["resolve", rel, "c1"]));
      assert.equal(resolved.code, 0);
      assert.equal(resolved.stdout, "c1 resolved\n");
      assert.equal(resolved.stderr, "rev 1\n");
      const resolvedDoc = await witness.next((msg) => msg.type === "doc" && msg.path === rel && msg.rev === 1);
      assert.equal(resolvedDoc.actor, "Writer");
      assert.match(resolvedDoc.text, /```comment c1 resolved\n/);
      assert.equal(await fs.readFile(full, "utf8"), resolvedDoc.text);
      const resolvedBytes = resolvedDoc.text;
      assert.equal((await run(commentArgs(port, "Writer", ["list", rel]))).stdout, "c1 resolved\nc2\n");

      probe.send({ type: "comment.resolve", username: "Writer", path: rel, id: "c1", resolved: true });
      const unchanged = await probe.next((msg) => msg.type === "comment" || msg.type === "error");
      assert.equal(unchanged.type, "comment");
      assert.equal(unchanged.unchanged, true);
      assert.equal(unchanged.resolved, true);
      assert.equal(unchanged.rev, 1);
      assert.equal(unchanged.id, "c1");
      const again = await run(commentArgs(port, "Writer", ["resolve", rel, "c1"]));
      assert.equal(again.code, 0);
      assert.equal(again.stdout, "");
      assert.equal(again.stderr, "");
      const againJson = await run(["--json", ...commentArgs(port, "Writer", ["resolve", rel, "c1"])]);
      assert.equal(againJson.code, 0);
      assert.equal(againJson.stdout, "");
      assert.equal(againJson.stderr, "");
      assert.equal(await fs.readFile(full, "utf8"), resolvedBytes);
      assert.match(resolvedBytes, /```comment c1 resolved\n/);
      await listed(witness);
      assert.equal(witness.queue.some((msg) => msg.type === "doc" && msg.path === rel), false);

      const holder = await lockWhole(port, "Reader", rel);
      try {
        const blocked = await run(["--json", ...commentArgs(port, "Writer", ["open", rel, "c1"])]);
        assert.equal(blocked.code, shellStatus(409));
        assert.equal(blocked.stdout, "");
        assert.equal(blocked.stderr, "error 409\nheld by Reader\n");
        assert.equal(await fs.readFile(full, "utf8"), resolvedBytes);
        await listed(witness);
        assert.equal(witness.queue.some((msg) => msg.type === "doc" && msg.path === rel), false);
      } finally {
        await releaseHold(holder, witness, rel, "Reader");
      }

      const opened = await run(commentArgs(port, "Writer", ["open", rel, "c1"]));
      assert.equal(opened.code, 0);
      assert.equal(opened.stdout, "c1 open\n");
      assert.equal(opened.stderr, "rev 2\n");
      const openedDoc = await witness.next((msg) => msg.type === "doc" && msg.path === rel && msg.rev === 2);
      assert.equal(await fs.readFile(full, "utf8"), openedDoc.text);
      assert.equal(commentThreads(openedDoc.text).find((item) => item.id === "c1").resolved, false);
      assert.equal(commentThreads(openedDoc.text).find((item) => item.id === "c2").resolved, false);
      const openedBytes = openedDoc.text;
      const openedAgain = await run(commentArgs(port, "Writer", ["open", rel, "c1"]));
      assert.equal(openedAgain.code, 0);
      assert.equal(openedAgain.stdout, "");
      assert.equal(openedAgain.stderr, "");
      const openedJson = await run(["--json", ...commentArgs(port, "Writer", ["open", rel, "c1"])]);
      assert.equal(openedJson.code, 0);
      assert.equal(openedJson.stdout, "");
      assert.equal(openedJson.stderr, "");
      assert.equal(await fs.readFile(full, "utf8"), openedBytes);

      const resolveSecond = await run(["--json", ...commentArgs(port, "Writer", ["resolve", rel, "c2"])]);
      assert.equal(resolveSecond.code, 0);
      assert.equal(resolveSecond.stderr, "");
      assert.deepEqual(JSON.parse(resolveSecond.stdout), { path: rel, id: "c2", resolved: true, rev: 3 });
      const openSecond = await run(["--json", ...commentArgs(port, "Writer", ["open", rel, "c2"])]);
      assert.equal(openSecond.code, 0);
      assert.equal(openSecond.stderr, "");
      assert.deepEqual(JSON.parse(openSecond.stdout), { path: rel, id: "c2", resolved: false, rev: 4 });
      assert.equal(await fs.readFile(full, "utf8"), openedBytes);
      const openSecondAgain = await run(["--json", ...commentArgs(port, "Writer", ["open", rel, "c2"])]);
      assert.equal(openSecondAgain.code, 0);
      assert.equal(openSecondAgain.stdout, "");
      assert.equal(openSecondAgain.stderr, "");

      const foreignDelete = await run(commentArgs(port, "Reader", ["delete", rel, "c1"]));
      assert.equal(foreignDelete.code, shellStatus(403));
      assert.equal(foreignDelete.stdout, "");
      assert.equal(foreignDelete.stderr, "error 403\n");
      assert.equal(await fs.readFile(full, "utf8"), openedBytes);

      const deleter = await lockWhole(port, "Reader", rel);
      try {
        const blocked = await run(commentArgs(port, "Writer", ["delete", rel, "c1"]));
        assert.equal(blocked.code, shellStatus(409));
        assert.equal(blocked.stdout, "");
        assert.equal(blocked.stderr, "error 409\nheld by Reader\n");
        assert.equal(await fs.readFile(full, "utf8"), openedBytes);
      } finally {
        await releaseHold(deleter, witness, rel, "Reader");
      }

      const deletedSecond = await run(["--json", ...commentArgs(port, "Writer", ["delete", rel, "c2"])]);
      assert.equal(deletedSecond.code, 0);
      assert.equal(deletedSecond.stderr, "");
      assert.deepEqual(JSON.parse(deletedSecond.stdout), { path: rel, id: "c2", rev: 5 });
      const withoutSecond = await fs.readFile(full, "utf8");
      assert.equal(withoutSecond, "See {c1}this{/c1} and that.\n\n```comment c1\n:: 0\n@2026-10-05T16:00:00.000Z Writer\nQuestion.\n```\n");
      const deleted = await run(commentArgs(port, "Writer", ["delete", rel, "c1"]));
      assert.equal(deleted.code, 0);
      assert.equal(deleted.stdout, "c1\n");
      assert.equal(deleted.stderr, "rev 6\n");
      assert.equal(await fs.readFile(full, "utf8"), "See this and that.\n");
      const gone = await run(commentArgs(port, "Writer", ["delete", rel, "c1"]));
      assert.equal(gone.code, shellStatus(404));
      assert.equal(gone.stdout, "");
      assert.equal(gone.stderr, "error 404\n");
      const missingPath = await run(commentArgs(port, "Writer", ["resolve", "notes/missing.md", "c1"]));
      assert.equal(missingPath.code, shellStatus(404));
      assert.equal(missingPath.stdout, "");
      assert.equal(missingPath.stderr, "error 404\n");
      const missingThread = await run(commentArgs(port, "Writer", ["open", "hello.md", "c1"]));
      assert.equal(missingThread.code, shellStatus(404));
      assert.equal(missingThread.stderr, "error 404\n");
      const badId = await run(commentArgs(port, "Writer", ["delete", rel, "1c"]));
      assert.equal(badId.code, shellStatus(400));
      assert.equal(badId.stdout, "");
      assert.equal(badId.stderr, "error 400\n");
      assert.equal(await fs.readFile(full, "utf8"), "See this and that.\n");
    } finally {
      probe.ws.close();
      witness.ws.close();
    }
  });
});

test("comment commands work on a ticket body and keep its header, and a path under tickets/ that is not a ticket is 400", async () => {
  await withDocs(async ({ dir, port }) => {
    const id = "abcdefgh";
    const rel = `tickets/${id}.md`;
    const body = "Alpha paragraph here.\n";
    const fields = {
      id,
      title: "Door",
      state: "new",
      type: "task",
      priority: "medium",
      parent: "",
      depends: [],
      reporter: "indexer",
      created: "2026-10-05T00:00:00.000Z",
      body,
    };
    const full = path.join(dir, "tickets", `${id}.md`);
    // A comment changes the ticket body. The header lines stay as written.
    const written = await writeTicket(dir, fields);
    const header = written.slice(0, written.length - body.length);
    await fs.mkdir(path.join(dir, "tickets", "nested"), { recursive: true });
    await fs.writeFile(path.join(dir, "tickets", "nested", "yyyyyyyy.md"), "x\n");
    await fs.writeFile(path.join(dir, "tickets", "readme.md"), "x\n");
    await fs.writeFile(path.join(dir, "tickets", "abcdefgh.markdown"), "x\n");
    await fs.writeFile(path.join(dir, "tickets", "yyyyyyyy.txt"), "x\n");
    await fs.writeFile(path.join(dir, "tickets", "zzzzzzzz.md"), "nope\n");

    const rejected = [
      ["list", "tickets"],
      ["reply", "tickets/nested/yyyyyyyy.md", "c1"],
      ["list", "tickets/readme.md"],
      ["list", "tickets/iiiiiiii.md"],
      ["resolve", "tickets/yyyyyyyy.txt", "c1"],
      ["delete", "tickets/abcdefgh.markdown", "c1"],
      ["open", "tickets", "c1"],
    ];
    for (const args of rejected) {
      const res = await run(commentArgs(port, "Writer", args), {}, "No.\n");
      assert.equal(res.code, shellStatus(400), args.join(" "));
      assert.equal(res.stdout, "", args.join(" "));
      assert.equal(res.stderr, "error 400\n", args.join(" "));
    }
    assert.equal(await fs.readFile(path.join(dir, "tickets", "readme.md"), "utf8"), "x\n");
    assert.equal(await fs.readFile(path.join(dir, "tickets", "nested", "yyyyyyyy.md"), "utf8"), "x\n");
    const missingTicket = await run(commentArgs(port, "Writer", ["resolve", "tickets/yyyyyyyy.md", "c1"]));
    assert.equal(missingTicket.code, shellStatus(404));
    assert.equal(missingTicket.stdout, "");
    assert.equal(missingTicket.stderr, "error 404\n");
    const garbage = await run(commentArgs(port, "Writer", ["reply", "tickets/zzzzzzzz.md", "c1"]), {}, "No.\n");
    assert.equal(garbage.code, shellStatus(404));
    assert.equal(garbage.stdout, "");
    assert.equal(await fs.readFile(path.join(dir, "tickets", "zzzzzzzz.md"), "utf8"), "nope\n");

    const writer = await hello(port, "Writer");
    const witness = await hello(port, "witness");
    try {
      await openDoc(witness, "witness", rel);
      const opened = await openDoc(writer, "Writer", rel);
      assert.equal(opened.text, body);
      assert.equal(opened.rev, 0);
      writer.send({
        type: "lock",
        username: "Writer",
        path: rel,
        rev: opened.rev,
        anchor: 0,
        cursor: opened.text.length,
      });
      await writer.next((msg) => msg.type === "locks" && msg.path === rel);
      writer.send({
        type: "edit",
        username: "Writer",
        path: rel,
        rev: opened.rev,
        op: "comment.add",
        anchor: 0,
        cursor: 5,
      });
      const added = await writer.next((msg) => msg.type === "doc" && msg.path === rel);
      assert.equal(added.rev, 1);
      assert.match(added.text, /\{c1\}Alpha\{\/c1\}/);
      const parked = parseTicket(id, await fs.readFile(full, "utf8"));
      assert.equal(parked.body, added.text);
      assert.equal(parked.title, "Door");
      const empty = commentThreads(parked.body).find((item) => item.id === "c1");
      assert.ok(empty);
      assert.equal(empty.body, "");
      assert.equal(empty.resolved, false);

      const replied = await run(commentArgs(port, "Writer", ["reply", rel, "c1"]), {}, "A note.\n");
      assert.equal(replied.code, 0);
      assert.equal(replied.stdout, "note 0\n");
      assert.equal(replied.stderr, "rev 2\n");
      const noted = await witness.next((msg) => msg.type === "doc" && msg.path === rel && msg.rev === 2);
      assert.equal(noted.actor, "Writer");
      const stored = parseTicket(id, await fs.readFile(full, "utf8"));
      assert.equal(stored.body, noted.text);
      assert.equal(stored.title, fields.title);
      assert.equal(stored.state, "new");
      assert.equal(stored.type, "task");
      assert.equal(stored.priority, "medium");
      assert.equal(stored.parent, "");
      assert.deepEqual(stored.depends, []);
      assert.equal(stored.reporter, "indexer");
      assert.equal(stored.created, fields.created);
      assert.equal(await fs.readFile(full, "utf8"), header + stored.body);
      const thread = commentThreads(stored.body).find((item) => item.id === "c1");
      assert.match(thread.body, /^:: 0\n@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z Writer\nA note\.\n$/);
      const notes = parseCommentNotes(thread.body);
      assert.equal(notes.length, 1);
      assert.equal(notes[0].id, 0);
      assert.match(notes[0].raw, /^@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z Writer\nA note\.\n$/);
      const parts = splitCommentNote(notes[0].raw);
      assert.equal(parts.author, "Writer");
      assert.equal(parts.text, "A note.\n");
      assert.match(parts.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.equal((await run(commentArgs(port, "Writer", ["list", rel]))).stdout, "c1\n");

      const second = await run(commentArgs(port, "Reader", ["reply", rel, "c1"]), {}, "Second.\n");
      assert.equal(second.code, 0);
      assert.equal(second.stdout, "note 1\n");
      assert.equal(second.stderr, "rev 3\n");
      const both = parseTicket(id, await fs.readFile(full, "utf8"));
      const bothNotes = parseCommentNotes(commentThreads(both.body).find((item) => item.id === "c1").body);
      assert.equal(splitCommentNote(bothNotes[0].raw).author, "Writer");
      assert.match(bothNotes[1].raw, /^@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z Reader\nSecond\.\n$/);
      const afterReplies = await fs.readFile(full, "utf8");

      await releaseHold(writer, witness, rel, "Writer");

      const foreign = await run(commentArgs(port, "Reader", ["resolve", rel, "c1"]));
      assert.equal(foreign.code, shellStatus(403));
      assert.equal(foreign.stdout, "");
      assert.equal(foreign.stderr, "error 403\n");
      assert.equal(await fs.readFile(full, "utf8"), afterReplies);
      const missingOnTicket = await run(commentArgs(port, "Writer", ["open", rel, "missing"]));
      assert.equal(missingOnTicket.code, shellStatus(404));
      assert.equal(missingOnTicket.stderr, "error 404\n");

      const resolved = await run(commentArgs(port, "Writer", ["resolve", rel, "c1"]));
      assert.equal(resolved.code, 0);
      assert.equal(resolved.stdout, "c1 resolved\n");
      assert.equal(resolved.stderr, "rev 4\n");
      const resolvedTicket = parseTicket(id, await fs.readFile(full, "utf8"));
      assert.equal(resolvedTicket.title, "Door");
      assert.equal(commentThreads(resolvedTicket.body).find((item) => item.id === "c1").resolved, true);
      assert.equal(splitCommentNote(parseCommentNotes(commentThreads(resolvedTicket.body)[0].body)[0].raw).author, "Writer");
      const resolvedBytes = await fs.readFile(full, "utf8");
      const resolvedAgain = await run(["--json", ...commentArgs(port, "Writer", ["resolve", rel, "c1"])]);
      assert.equal(resolvedAgain.code, 0);
      assert.equal(resolvedAgain.stdout, "");
      assert.equal(resolvedAgain.stderr, "");
      assert.equal(await fs.readFile(full, "utf8"), resolvedBytes);

      const openedCmd = await run(commentArgs(port, "Writer", ["open", rel, "c1"]));
      assert.equal(openedCmd.code, 0);
      assert.equal(openedCmd.stdout, "c1 open\n");
      assert.equal(openedCmd.stderr, "rev 5\n");
      const openedTicket = parseTicket(id, await fs.readFile(full, "utf8"));
      assert.equal(commentThreads(openedTicket.body).find((item) => item.id === "c1").resolved, false);
      assert.equal(openedTicket.reporter, "indexer");
      const openedBytes = await fs.readFile(full, "utf8");
      const openedAgain = await run(commentArgs(port, "Writer", ["open", rel, "c1"]));
      assert.equal(openedAgain.code, 0);
      assert.equal(openedAgain.stdout, "");
      assert.equal(openedAgain.stderr, "");
      assert.equal(await fs.readFile(full, "utf8"), openedBytes);

      const holder = await lockWhole(port, "Reader", rel);
      try {
        const blocked = await run(commentArgs(port, "Writer", ["delete", rel, "c1"]));
        assert.equal(blocked.code, shellStatus(409));
        assert.equal(blocked.stdout, "");
        assert.equal(blocked.stderr, "error 409\nheld by Reader\n");
        assert.equal(await fs.readFile(full, "utf8"), openedBytes);
      } finally {
        await releaseHold(holder, witness, rel, "Reader");
      }

      const foreignDelete = await run(commentArgs(port, "Reader", ["delete", rel, "c1"]));
      assert.equal(foreignDelete.code, shellStatus(403));
      assert.equal(foreignDelete.stdout, "");
      assert.equal(await fs.readFile(full, "utf8"), openedBytes);

      const deleted = await run(["--json", ...commentArgs(port, "Writer", ["delete", rel, "c1"])]);
      assert.equal(deleted.code, 0);
      assert.equal(deleted.stderr, "");
      assert.deepEqual(JSON.parse(deleted.stdout), { path: rel, id: "c1", rev: 6 });
      const after = parseTicket(id, await fs.readFile(full, "utf8"));
      assert.equal(after.body, body);
      assert.equal(after.title, "Door");
      assert.equal(after.state, "new");
      assert.equal(after.created, fields.created);
      assert.equal(commentThreads(after.body).length, 0);
      assert.equal(await fs.readFile(full, "utf8"), header + after.body);
    } finally {
      writer.ws.close();
      witness.ws.close();
    }
  });
});

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function rawGet(port, requestPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path: requestPath, method: "GET", headers: { Connection: "close" } },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode, type: res.headers["content-type"] ?? "", body: Buffer.concat(chunks) });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("picture: empty and oversized stdin do not open a socket", async () => {
  const place = ["--start", "1:0", "--end", "1:5", "--expect", "alpha"];
  const empty = await run(["--port", "1", "--user", "Writer", "--repo", "docs", "attach", "pic.md", ...place], {}, Buffer.alloc(0));
  assert.equal(empty.code, shellStatus(400));
  assert.equal(empty.stdout, "");
  assert.equal(empty.stderr, "error 400\nempty image\n");

  const over = await run(
    ["--port", "1", "--user", "Writer", "--repo", "docs", "attach", "pic.md", ...place],
    {},
    Buffer.alloc(MAX_PAYLOAD + 1),
  );
  assert.equal(over.code, shellStatus(400));
  assert.equal(over.stdout, "");
  assert.equal(over.stderr, "error 400\nimage is too large\n");

  const bare = await run(["--port", "1", "--user", "Writer", "--repo", "docs", "attach", "pic.md"], {}, PNG_BYTES);
  assert.equal(bare.code, 2);
  assert.equal(bare.stdout, "");
  assert.equal(bare.stderr, "viewmark: attach requires --start and --end\n");

  const onlyStart = await run(
    ["--port", "1", "--user", "Writer", "--repo", "docs", "attach", "pic.md", "--start", "1:0"],
    {},
    PNG_BYTES,
  );
  assert.equal(onlyStart.code, 2);
  assert.equal(onlyStart.stdout, "");
  assert.equal(onlyStart.stderr, "viewmark: attach requires --start and --end\n");

  const noExpect = await run(
    ["--port", "1", "--user", "Writer", "--repo", "docs", "attach", "pic.md", "--start", "1:0", "--end", "1:5"],
    {},
    PNG_BYTES,
  );
  assert.equal(noExpect.code, 2);
  assert.equal(noExpect.stdout, "");
  assert.equal(noExpect.stderr, "viewmark: attach requires --expect\n");
});

test("picture: attach stores the paragraph and a refusal writes nothing", async () => {
  await withDocs(async ({ dir, port }) => {
    await fs.writeFile(path.join(dir, "pic.md"), "alpha beta\n");
    const args = ["--port", String(port), "--user", "Writer", "--repo", "docs"];
    const attached = await run(
      [...args, "attach", "pic.md", "--start", "1:6", "--end", "1:8", "--expect", "be"],
      {},
      PNG_BYTES,
    );
    assert.equal(attached.code, 0);
    assert.match(attached.stderr, /^rev \d+\n$/);
    const match = /^alpha beta\n\n!\[([23456789abcdefghjkmnpqrstuvwxyz]{8}\.png)\]\(pic\/\1\)\n$/.exec(attached.stdout);
    assert.ok(match, attached.stdout);
    const name = match[1];
    assert.ok((await fs.readFile(path.join(dir, "pic", name))).equals(PNG_BYTES));
    const raw = await rawGet(port, `/raw/docs/pic/${name}`);
    assert.equal(raw.status, 200);
    assert.equal(raw.type, "image/png");
    assert.ok(raw.body.equals(PNG_BYTES));

    const json = await run(
      ["--json", ...args, "attach", "pic.md", "--start", "1:6", "--end", "1:8", "--expect", "be"],
      {},
      PNG_BYTES,
    );
    assert.equal(json.code, 0);
    const body = JSON.parse(json.stdout);
    const names = [...body.text.matchAll(/!\[([23456789abcdefghjkmnpqrstuvwxyz]{8}\.png)\]\(pic\/\1\)/g)].map((item) => item[1]);
    assert.equal(names.length, 2);
    assert.ok(names.includes(name));
    assert.notEqual(names[0], names[1]);
    assert.equal(body.text.startsWith("alpha beta\n"), true);
    assert.equal(body.path, "pic.md");
    const second = names.find((file) => file !== name);
    assert.ok((await fs.readFile(path.join(dir, "pic", second))).equals(PNG_BYTES));

    const listed = await run([...args, "list"]);
    assert.equal(listed.code, 0);
    assert.ok(listed.stdout.split("\n").includes("pic.md"));
    assert.equal(listed.stdout.includes("pic/"), false);

    await fs.writeFile(path.join(dir, "plain.md"), "alpha beta\n");
    const text = await run(
      [...args, "attach", "plain.md", "--start", "1:6", "--end", "1:8", "--expect", "be"],
      {},
      Buffer.from("not an image"),
    );
    assert.equal(text.code, shellStatus(400));
    assert.equal(text.stdout, "");
    assert.equal(text.stderr, "error 400\nnot an image\n");
    assert.equal(await fs.readFile(path.join(dir, "plain.md"), "utf8"), "alpha beta\n");
    await assert.rejects(fs.lstat(path.join(dir, "plain")), (err) => err.code === "ENOENT");

    const missing = await run(
      [...args, "attach", "missing.md", "--start", "1:0", "--end", "1:0", "--expect", ""],
      {},
      PNG_BYTES,
    );
    assert.equal(missing.code, shellStatus(404));
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "error 404\n");

    const holder = await lockWhole(port, "Reader", "plain.md");
    try {
      const blocked = await run(
        [...args, "attach", "plain.md", "--start", "1:0", "--end", "1:5", "--expect", "alpha"],
        {},
        PNG_BYTES,
      );
      assert.equal(blocked.code, shellStatus(409));
      assert.equal(blocked.stdout, "");
      assert.equal(blocked.stderr, "error 409\nheld by Reader\n");
      assert.equal(await fs.readFile(path.join(dir, "plain.md"), "utf8"), "alpha beta\n");
      await assert.rejects(fs.lstat(path.join(dir, "plain")), (err) => err.code === "ENOENT");
    } finally {
      holder.ws.close();
    }
  });
});

test("picture: a range follows its block and a bad range writes nothing", async () => {
  await withDocs(async ({ dir, port }) => {
    await fs.writeFile(path.join(dir, "pic.md"), "alpha beta\n");
    await fs.writeFile(path.join(dir, "gap.md"), "alpha\n\nbeta\n");
    await fs.writeFile(path.join(dir, "wide.md"), "alpha\n\nbeta\n");
    const args = ["--port", String(port), "--user", "Writer", "--repo", "docs"];
    const attached = await run(
      [...args, "attach", "pic.md", "--start", "1:6", "--end", "1:8", "--expect", "be"],
      {},
      PNG_BYTES,
    );
    assert.equal(attached.code, 0);
    assert.match(attached.stdout, /^alpha beta\n\n!\[[23456789abcdefghjkmnpqrstuvwxyz]{8}\.png\]\(pic\/[23456789abcdefghjkmnpqrstuvwxyz]{8}\.png\)\n$/);

    const wrong = await run(
      [...args, "attach", "pic.md", "--start", "1:6", "--end", "1:8", "--expect", "no"],
      {},
      PNG_BYTES,
    );
    assert.equal(wrong.code, shellStatus(409));
    assert.equal(wrong.stdout, "");
    assert.equal(wrong.stderr, "error 409\ncontext\n");
    assert.equal(await fs.readFile(path.join(dir, "pic.md"), "utf8"), attached.stdout);
    assert.equal((await fs.readdir(path.join(dir, "pic"))).length, 1);

    const reversed = await run(
      [...args, "attach", "pic.md", "--start", "1:8", "--end", "1:6", "--expect", "be"],
      {},
      PNG_BYTES,
    );
    assert.equal(reversed.code, 0);
    assert.match(reversed.stdout, /^alpha beta\n/);
    assert.equal((reversed.stdout.match(/!\[[23456789abcdefghjkmnpqrstuvwxyz]{8}\.png\]/g) || []).length, 2);

    const onBlank = await run(
      [...args, "attach", "gap.md", "--start", "2:0", "--end", "2:0", "--expect", ""],
      {},
      PNG_BYTES,
    );
    assert.equal(onBlank.code, 0);
    const blank = /^alpha\n!\[([23456789abcdefghjkmnpqrstuvwxyz]{8}\.png)\]\(gap\/\1\)\nbeta\n$/.exec(onBlank.stdout);
    assert.ok(blank, onBlank.stdout);
    assert.equal(onBlank.stdout.startsWith("alpha\n"), true);
    assert.equal(onBlank.stdout.includes("alpha\n\n"), false);
    assert.ok((await fs.readFile(path.join(dir, "gap", blank[1]))).equals(PNG_BYTES));

    const across = await run(
      [...args, "attach", "wide.md", "--start", "1:0", "--end", "3:4", "--expect", "alpha\n\nbeta"],
      {},
      PNG_BYTES,
    );
    assert.equal(across.code, shellStatus(400));
    assert.equal(across.stdout, "");
    assert.equal(across.stderr, "error 400\n");
    assert.equal(await fs.readFile(path.join(dir, "wide.md"), "utf8"), "alpha\n\nbeta\n");
    await assert.rejects(fs.lstat(path.join(dir, "wide")), (err) => err.code === "ENOENT");

    const outside = await run(
      [...args, "attach", "wide.md", "--start", "9:0", "--end", "9:0", "--expect", ""],
      {},
      PNG_BYTES,
    );
    assert.equal(outside.code, shellStatus(400));
    assert.equal(outside.stdout, "");
    assert.equal(outside.stderr, "error 400\n");
    assert.equal(await fs.readFile(path.join(dir, "wide.md"), "utf8"), "alpha\n\nbeta\n");
    await assert.rejects(fs.lstat(path.join(dir, "wide")), (err) => err.code === "ENOENT");
  });
});

test("directory create prints the stored path and directory delete removes an empty directory", async () => {
  const gate = await trap();
  try {
    const noRepo = await run(["--port", String(gate.port), "--user", "user", "directory", "create", "notes"]);
    assert.equal(noRepo.code, 2);
    assert.equal(noRepo.stdout, "");
    assert.equal(noRepo.stderr, "viewmark: --repo is required\n");

    const missing = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "directory", "create"]);
    assert.equal(missing.code, 2);
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "viewmark: path required\n");
    const missingDelete = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "directory", "delete"]);
    assert.equal(missingDelete.code, 2);
    assert.equal(missingDelete.stderr, "viewmark: path required\n");
    const unknown = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "directory", "nope", "notes"]);
    assert.equal(unknown.code, 2);
    assert.equal(unknown.stderr, "viewmark: unknown command\n");
    const extra = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "directory", "create", "notes", "extra"]);
    assert.equal(extra.code, 2);
    assert.equal(extra.stderr, "viewmark: unexpected argument\n");
    const flagged = await run([
      "--port", String(gate.port),
      "--user", "user",
      "--repo", "docs",
      "directory",
      "create",
      "notes",
      "--file",
      "x",
    ]);
    assert.equal(flagged.code, 2);
    assert.equal(flagged.stdout, "");
    assert.equal(flagged.stderr, "viewmark: unexpected flag\n");
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withDocs(async ({ dir, port }) => {
    const args = (...more) => ["--port", String(port), "--user", "user", "--repo", "docs", ...more];
    const made = await run(args("directory", "create", "Notes/Drafts"));
    assert.equal(made.code, 0);
    assert.equal(made.stdout, "notes/drafts\n");
    assert.equal(made.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "notes", "drafts", ".viewmark-dir"), "utf8"), "");

    const again = await run(args("directory", "create", "notes/drafts"));
    assert.equal(again.code, 0);
    assert.equal(again.stdout, "notes/drafts\n");
    assert.equal(again.stderr, "");

    const json = await run(["--json", ...args("directory", "create", "Area 51")]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: "area-51" })}\n`);

    const removed = await run(args("directory", "delete", "notes/drafts"));
    assert.equal(removed.code, 0);
    assert.equal(removed.stdout, "notes/drafts\n");
    assert.equal(removed.stderr, "");
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "drafts")));
    const jsonGone = await run(["--json", ...args("directory", "delete", "area-51")]);
    assert.equal(jsonGone.code, 0);
    assert.equal(jsonGone.stderr, "");
    assert.equal(jsonGone.stdout, `${JSON.stringify({ path: "area-51" })}\n`);

    const occupied = await run(args("directory", "delete", "notes"));
    assert.equal(occupied.code, shellStatus(409));
    assert.equal(occupied.stdout, "");
    assert.equal(occupied.stderr, "error 409\ndirectory is not empty\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft.md"), "utf8"), DRAFT);

    const picture = await run(args("directory", "create", "hello"));
    assert.equal(picture.code, shellStatus(409));
    assert.equal(picture.stdout, "");
    assert.equal(picture.stderr, "error 409\nThat directory holds pictures for hello.md.\n");
    await assert.rejects(() => fs.lstat(path.join(dir, "hello")));

    const bad = await run(args("directory", "create", ".git"));
    assert.equal(bad.code, shellStatus(400));
    assert.equal(bad.stdout, "");
    assert.equal(bad.stderr, "error 400\nname\n");

    const inbox = await run(args("directory", "create", "inbox"));
    assert.equal(inbox.code, 0);
    assert.equal(inbox.stdout, "inbox\n");
    const moved = await run(args("move", "hello.md", "--dir", "inbox"));
    assert.equal(moved.code, 0);
    assert.equal(moved.stdout, "inbox/hello.md\n");
    assert.equal(moved.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "inbox", "hello.md"), "utf8"), HELLO);
    const held = await run(args("directory", "delete", "inbox"));
    assert.equal(held.code, shellStatus(409));
    assert.equal(held.stdout, "");
    assert.equal(await fs.readFile(path.join(dir, "inbox", "hello.md"), "utf8"), HELLO);

    await fs.mkdir(path.join(dir, "My Notes"));
    const reused = await run(args("directory", "create", "my-notes"));
    assert.equal(reused.code, 0);
    assert.equal(reused.stdout, "My Notes\n");
    assert.equal(reused.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "My Notes", ".viewmark-dir"), "utf8"), "");

    await fs.mkdir(path.join(dir, "Draft Box"));
    await fs.mkdir(path.join(dir, "draft_box"));
    const clash = await run(args("directory", "create", "draft-box"));
    assert.equal(clash.code, shellStatus(409));
    assert.equal(clash.stdout, "");
    assert.equal(clash.stderr, "error 409\n");
    await assert.rejects(() => fs.lstat(path.join(dir, "Draft Box", ".viewmark-dir")));
    await assert.rejects(() => fs.lstat(path.join(dir, "draft_box", ".viewmark-dir")));
  });
});

test("rename changes the last segment of a document or a directory and prints the new paths, and a bad or taken name writes nothing", async () => {
  const gate = await trap();
  try {
    const noRepo = await run(["--port", String(gate.port), "--user", "user", "rename", "hello.md", "hello-there.md"]);
    assert.equal(noRepo.code, 2);
    assert.equal(noRepo.stdout, "");
    assert.equal(noRepo.stderr, "viewmark: --repo is required\n");
    const missingPath = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "rename"]);
    assert.equal(missingPath.code, 2);
    assert.equal(missingPath.stdout, "");
    assert.equal(missingPath.stderr, "viewmark: path required\n");
    const missingName = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "rename", "hello.md"]);
    assert.equal(missingName.code, 2);
    assert.equal(missingName.stdout, "");
    assert.equal(missingName.stderr, "viewmark: name required\n");
    const extra = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", "rename", "hello.md", "a.md", "b.md"]);
    assert.equal(extra.code, 2);
    assert.equal(extra.stdout, "");
    assert.equal(extra.stderr, "viewmark: unexpected argument\n");
    for (const args of [
      ["rename", "hello.md", "a.md", "--dir", "notes"],
      ["rename", "hello.md", "a.md", "--file", "x"],
    ]) {
      const flagged = await run(["--port", String(gate.port), "--user", "user", "--repo", "docs", ...args]);
      assert.equal(flagged.code, 2, args.join(" "));
      assert.equal(flagged.stdout, "");
      assert.equal(flagged.stderr, "viewmark: unexpected flag\n");
    }
    assert.equal(gate.hits.length, 0);
  } finally {
    await gate.close();
  }

  await withDocs(async ({ dir, port }) => {
    const args = (...more) => ["--port", String(port), "--user", "user", "--repo", "docs", ...more];
    const titled = "# Title\n\nprose\n";
    await fs.writeFile(path.join(dir, "hello.md"), titled);
    await fs.writeFile(path.join(dir, "notes", "hello.md"), "taken\n");
    const clash = await run(args("rename", "notes/draft.md", "Hello.md"));
    assert.equal(clash.code, shellStatus(409));
    assert.equal(clash.stdout, "");
    assert.equal(clash.stderr, "error 409\nThat name is already used.\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft.md"), "utf8"), DRAFT);
    assert.equal(await fs.readFile(path.join(dir, "notes", "hello.md"), "utf8"), "taken\n");
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "hello-2.md")));
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "draft-2.md")));

    await fs.mkdir(path.join(dir, "notes", "draft"));
    await fs.writeFile(path.join(dir, "notes", "draft", "a.png"), "png");
    await fs.mkdir(path.join(dir, "notes", "parked"));
    const blocked = await run(args("rename", "notes/draft.md", "parked.md"));
    assert.equal(blocked.code, shellStatus(409));
    assert.equal(blocked.stdout, "");
    assert.equal(blocked.stderr, "error 409\nA picture directory is in the way.\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft.md"), "utf8"), DRAFT);
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft", "a.png"), "utf8"), "png");
    await fs.rm(path.join(dir, "notes", "parked"), { recursive: true });

    const slash = await run(args("rename", "notes/draft.md", "a/b.md"));
    assert.equal(slash.code, shellStatus(400));
    assert.equal(slash.stdout, "");
    assert.equal(slash.stderr, "error 400\nThat name is not allowed.\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "draft.md"), "utf8"), DRAFT);

    const ticketPath = await run(args("rename", "tickets/aaaaaaaa.md", "other.md"));
    assert.equal(ticketPath.code, shellStatus(400));
    assert.equal(ticketPath.stdout, "");
    assert.equal(ticketPath.stderr, "error 400\nThat name is not allowed.\n");

    const missing = await run(args("rename", "missing.md", "other.md"));
    assert.equal(missing.code, shellStatus(404));
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "error 404\n");

    const renamed = await run(args("rename", "hello.md", "Hello There.md"));
    assert.equal(renamed.code, 0);
    assert.equal(renamed.stdout, "hello-there.md\n");
    assert.equal(renamed.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "hello-there.md"), "utf8"), titled);
    await assert.rejects(() => fs.lstat(path.join(dir, "hello.md")));
    await assert.rejects(() => fs.lstat(path.join(dir, "hello-2.md")));

    const parent = await run(args("rename", "notes/draft.md", "Side Note"));
    assert.equal(parent.code, 0);
    assert.equal(parent.stdout, "notes/side-note.md\n");
    assert.equal(parent.stderr, "");
    assert.equal(await fs.readFile(path.join(dir, "notes", "side-note.md"), "utf8"), DRAFT);
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "draft.md")));

    await fs.writeFile(path.join(dir, "notes", "draft.md"), DRAFT);
    const json = await run(["--json", ...args("rename", "notes/draft.md", "Again.md")]);
    assert.equal(json.code, 0);
    assert.equal(json.stderr, "");
    assert.equal(json.stdout, `${JSON.stringify({ path: "notes/draft.md", dest: "notes/again.md" })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "notes", "again.md"), "utf8"), DRAFT);

    await fs.mkdir(path.join(dir, "archive"));
    await fs.writeFile(path.join(dir, "archive", "keep.md"), "keep\n");
    const dirClash = await run(args("rename", "notes", "archive"));
    assert.equal(dirClash.code, shellStatus(409));
    assert.equal(dirClash.stdout, "");
    assert.equal(dirClash.stderr, "error 409\nThat name is already used.\n");
    assert.equal(await fs.readFile(path.join(dir, "notes", "again.md"), "utf8"), DRAFT);

    const dirRename = await run(args("rename", "notes", "My Notes"));
    assert.equal(dirRename.code, 0);
    assert.equal(dirRename.stderr, "");
    assert.equal(dirRename.stdout, "my-notes/again.md\nmy-notes/hello.md\nmy-notes/side-note.md\n");
    assert.equal(await fs.readFile(path.join(dir, "my-notes", "side-note.md"), "utf8"), DRAFT);
    await assert.rejects(() => fs.lstat(path.join(dir, "notes", "side-note.md")));

    await fs.writeFile(path.join(dir, "my-notes", "side-note.md"), DRAFT);
    const dirBack = await run(args("rename", "my-notes", "notes"));
    assert.equal(dirBack.code, 0);
    assert.equal(dirBack.stdout, "notes/again.md\nnotes/hello.md\nnotes/side-note.md\n");

    const dirJson = await run(["--json", ...args("rename", "notes", "My Notes")]);
    assert.equal(dirJson.code, 0);
    assert.equal(dirJson.stderr, "");
    assert.equal(dirJson.stdout, `${JSON.stringify({
      moves: [
        { path: "notes/again.md", dest: "my-notes/again.md" },
        { path: "notes/hello.md", dest: "my-notes/hello.md" },
        { path: "notes/side-note.md", dest: "my-notes/side-note.md" },
      ],
    })}\n`);

    const made = await run(args("directory", "create", "inbox"));
    assert.equal(made.code, 0);
    assert.equal(made.stdout, "inbox\n");
    const emptyJson = await run(["--json", ...args("rename", "inbox", "In Box")]);
    assert.equal(emptyJson.code, 0);
    assert.equal(emptyJson.stderr, "");
    assert.equal(emptyJson.stdout, `${JSON.stringify({ path: "inbox", dest: "in-box" })}\n`);
    assert.equal(await fs.readFile(path.join(dir, "in-box", ".viewmark-dir"), "utf8"), "");
    const dashed = await run(args("rename", "in-box", "drafts.md"));
    assert.equal(dashed.code, 0);
    assert.equal(dashed.stdout, "drafts-md\n");
    assert.equal(await fs.readFile(path.join(dir, "drafts-md", ".viewmark-dir"), "utf8"), "");
  });
});
