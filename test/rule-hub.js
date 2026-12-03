// A hub started in this process, for tests that run an edit the way the page
// sends it. Each run creates its own document, opens it, sends the frames in
// order, and reads back the stored bytes and the sender's caret.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { start } from "../server.js";

const WRITER = "writer";
const REPO = "rules";

function messageText(data) {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  return null;
}

function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws`);
  const queue = [];
  const waiters = [];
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
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(messageText(ev.data));
    if (msg.type === "ping") return;
    queue.push(msg);
    drain();
  });
  const ready = new Promise((resolve, reject) => {
    let opened = false;
    ws.addEventListener("open", () => {
      opened = true;
      resolve();
    });
    ws.addEventListener("error", () => {
      if (!opened) reject(new Error("websocket failed"));
    });
  });
  return {
    ws,
    queue,
    ready,
    send(obj) {
      ws.send(JSON.stringify(obj));
    },
    next(pred, timeout = 3000) {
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
    },
  };
}

async function hello(port, username) {
  const client = connect(port);
  await client.ready;
  client.send({ type: "hello", username });
  const greeted = await client.next((msg) => msg.type === "hello" || msg.type === "error");
  if (greeted.type !== "hello") throw new Error(`hello failed ${JSON.stringify(greeted)}`);
  return client;
}

// The hub answers an edit, an undo, or a redo with the sender's own doc, a
// noop, or an error. A doc is followed by its locks.
async function answer(client, rel) {
  const msg = await client.next((item) => (item.type === "doc" && item.path === rel)
    || (item.type === "noop" && item.path === rel)
    || item.type === "error");
  if (msg.type === "doc") {
    await client.next((item) => item.type === "locks" && item.path === rel && item.rev === msg.rev);
  }
  return msg;
}

// frame(doc, anchor, cursor) returns the frame the page sends for one step,
// built from the text and caret the page holds at that moment.
export async function startRuleHub() {
  const state = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-rules-state-"));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "viewmark-rules-repo-"));
  const server = await start(0, state);
  const port = server.address().port;
  const client = await hello(port, WRITER);
  client.send({ type: "repo.register", username: WRITER, name: REPO, description: "Rules", path: dir });
  const registered = await client.next((msg) => msg.type === "repos" || msg.type === "error");
  if (registered.type !== "repos") throw new Error(`register failed ${JSON.stringify(registered)}`);
  // The hub handles one frame at a time, so the selection is in place before the first create.
  client.send({ type: "repo", username: WRITER, name: REPO });
  let count = 0;

  async function run(text, anchor, cursor, frames) {
    count += 1;
    const rel = `row-${count}.md`;
    client.queue.length = 0;
    client.send({ type: "create", username: WRITER, path: rel, text });
    const file = await client.next((msg) => (msg.type === "file" && msg.path === rel) || msg.type === "error");
    if (file.type !== "file") throw new Error(`create failed ${JSON.stringify(file)}`);
    if (file.text !== text) throw new Error(`create stored ${JSON.stringify(file.text)}`);
    let doc = file.text;
    let rev = file.rev;
    let caret = { anchor, cursor };
    const answers = [];
    for (const frame of frames) {
      const body = frame(doc, caret.anchor, caret.cursor);
      // An edit carries the page's caret unless the step names its own range
      // (editor.js sendEdit). Undo and redo carry none (editor.js emit).
      const held = body.type === "edit" ? { anchor: caret.anchor, cursor: caret.cursor } : {};
      client.send({ username: WRITER, path: rel, rev, ...held, ...body });
      const msg = await answer(client, rel);
      answers.push(msg.type === "error" ? `error ${msg.status}` : msg.type);
      if (msg.type === "error") break;
      if (msg.type === "doc") {
        doc = msg.text;
        rev = msg.rev;
        caret = { anchor: msg.anchor, cursor: msg.cursor };
      }
    }
    const stored = await fs.readFile(path.join(dir, rel), "utf8");
    if (stored !== doc) throw new Error(`the hub sent ${JSON.stringify(doc)} and stored ${JSON.stringify(stored)}`);
    return { doc: stored, anchor: caret.anchor, cursor: caret.cursor, answers };
  }

  async function close() {
    client.ws.close();
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections();
    });
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(state, { recursive: true, force: true });
  }

  return { run, close };
}
