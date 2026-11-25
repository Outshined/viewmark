import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "./harness.js";
import {
  LAST_HEADING,
  SKILLS_HEADING,
  TABLE_HEADER,
  openQuestionsExample,
} from "../test/fixtures/open-questions-example.js";

// A highlight from a heading through the comment fences after it, then d,
// deletes that span. A highlight that stops inside a fence writes nothing.

const note = (id) => `\`\`\`comment ${id}\n:: 0\n@2026-10-05T16:00:00.000Z qa\nNote.\n\`\`\`\n`;
const text = `## Kept\n\nStay.\n\n## Gone\n\nDrop this.\n\n${note("c1")}${note("c2")}`;
const gone = text.indexOf("## Gone");
const inside = text.indexOf(":: 0");
const kept = "## Kept\n\nStay.\n\n";

async function setup(t, body = text, raw = true) {
  const hub = await startHub();
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
    await hub.close();
  });
  const file = await hub.create("a.md", body);
  const page = new Page(browser.session, hub.port);
  await page.init();
  await page.session.send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("viewmark.vim", "1");` });
  await page.login();
  await page.open(file);
  await page.until(() => page.eval(`!!document.querySelector("span.md-vim-status")`), "vim status");
  if (raw) {
    for (let i = 0; i < 4; i += 1) {
      if (await page.eval(`document.getElementById("editor").classList.contains("md-source")`)) break;
      const point = await page.eval(`(() => {
        const button = document.querySelector("button.md-view-toggle");
        if (!button) return null;
        const rect = button.getBoundingClientRect();
        return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
      })()`);
      assert.ok(point, "no button.md-view-toggle");
      await page.click(point.x, point.y);
      await page.quiet();
    }
    assert.equal(await page.eval(`document.querySelector("#editor.md-source") != null`), true, "#editor.md-source");
  }
  return { hub, page, file };
}

async function reveal(page, offset) {
  await page.eval(`(() => {
    const line = [...document.querySelectorAll("#editor .md-line, #editor .md-atom")].find((el) => {
      const start = Number(el.dataset.start);
      const end = el.dataset.end == null || el.dataset.end === "" ? start : Number(el.dataset.end);
      return ${offset} >= start && ${offset} <= end;
    });
    if (line) line.scrollIntoView({ block: "center" });
  })()`);
  await page.quiet();
}

async function place(page, offset) {
  await reveal(page, offset);
  assert.equal(await page.clickOffset(offset), true, `no point at ${offset}`);
  await page.quiet();
  const caret = await page.caret();
  assert.equal(caret.focus, offset, `caret ${caret && caret.focus}`);
  assert.equal(caret.anchor, offset, `anchor ${caret && caret.anchor}`);
}

test("visual d from a heading through the last fence deletes that span", async (t) => {
  const { hub, page, file } = await setup(t);
  await place(page, gone);
  await page.key("v");
  await page.quiet();
  assert.equal(await page.clickOffset(inside), true, "no point inside the fence");
  await page.quiet();
  await page.key("d");
  await page.quiet();
  assert.equal((await hub.show(file)).text, text);

  await page.key("Escape");
  await page.quiet();
  await place(page, gone);
  await page.key("V");
  await page.quiet();
  await page.key("G");
  await page.quiet();
  await page.key("d");
  await page.quiet();
  assert.equal((await hub.show(file)).text, kept);
});

test("visual d from the open-questions heading through the last fence deletes that span", async (t) => {
  const example = openQuestionsExample();
  const heading = example.indexOf(LAST_HEADING);
  const inside = example.indexOf(":: 0\n@2026-11-25T08:30:00.000Z qa\nNote.");
  const { hub, page, file } = await setup(t, example, true);
  await place(page, heading);
  await page.key("v");
  await page.quiet();
  await reveal(page, inside);
  assert.equal(await page.clickOffset(inside), true, "no point inside the fence");
  await page.quiet();
  await page.key("d");
  await page.quiet();
  assert.equal((await hub.show(file)).text, example);

  await page.key("Escape");
  await page.quiet();
  await place(page, heading);
  await page.key("V");
  await page.quiet();
  await page.key("G");
  await page.quiet();
  await page.key("d");
  await page.quiet();
  const next = (await hub.show(file)).text;
  assert.equal(next.includes(LAST_HEADING), false);
  assert.equal(next.includes("```comment c11"), false);
  assert.equal(next.includes("that corpse is not yours."), false);
  assert.equal(next.includes(SKILLS_HEADING), true);
  assert.equal(next.includes(TABLE_HEADER), true);
  assert.equal(next.includes("Middle."), true);
  assert.equal(next.includes("{c2}screen{/c2}"), true);
  assert.equal(next.includes("Kept."), true);
});

test("a formatted highlight from the open-questions heading through the end deletes the fences", async (t) => {
  const example = openQuestionsExample();
  const heading = example.indexOf("gemmage keeps trying to loot gemcleric's corpse");
  const { hub, page, file } = await setup(t, example, false);
  await reveal(page, heading);
  const fit = await page.eval(`(() => {
    const below = window.__qaBelow();
    if (below && below.y > window.innerHeight - 30) window.scrollBy(0, below.y - (window.innerHeight - 30));
    const from = window.__qaClickPoint(${heading});
    const end = window.__qaBelow();
    return {
      from,
      end,
      height: window.innerHeight,
      scroll: window.scrollY,
    };
  })()`);
  assert.ok(fit.from, "no point on the heading");
  assert.ok(fit.end, "no point below the last block");
  assert.ok(fit.from.y >= 0 && fit.from.y < fit.height, `heading y ${fit.from.y} in ${fit.height}`);
  assert.ok(fit.end.y >= 0 && fit.end.y < fit.height, `below y ${fit.end.y} in ${fit.height}`);
  await page.drag(fit.from, fit.end);
  await page.quiet();
  const caret = await page.caret();
  await page.key("d");
  await page.quiet();
  const next = (await hub.show(file)).text;
  const tail = next.slice(next.lastIndexOf("Middle."));
  assert.equal(next.includes(LAST_HEADING), false, `caret ${caret && caret.anchor}..${caret && caret.focus}`);
  assert.equal(next.includes("```comment c11"), false, `caret ${caret && caret.anchor}..${caret && caret.focus}`);
  assert.equal(/##/.test(tail), false, JSON.stringify(tail));
  assert.equal(next.includes("that corpse is not yours."), false);
  assert.equal(next.includes(SKILLS_HEADING), true);
  assert.equal(next.includes(TABLE_HEADER), true);
  assert.equal(next.includes("Middle."), true);
  assert.equal(next.includes("{c2}screen{/c2}"), true);
  assert.equal(next.includes("Kept."), true);
});
