import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "./harness.js";

// A highlight from a heading through the comment fences after it, then d,
// deletes that span. A highlight that stops inside a fence writes nothing.

const note = (id) => `\`\`\`comment ${id}\n:: 0\n@2026-10-05T16:00:00.000Z qa\nNote.\n\`\`\`\n`;
const text = `## Kept\n\nStay.\n\n## Gone\n\nDrop this.\n\n${note("c1")}${note("c2")}`;
const gone = text.indexOf("## Gone");
const inside = text.indexOf(":: 0");
const kept = "## Kept\n\nStay.\n\n";

async function setup(t) {
  const hub = await startHub();
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
    await hub.close();
  });
  const file = await hub.create("a.md", text);
  const page = new Page(browser.session, hub.port);
  await page.init();
  await page.session.send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("viewmark.vim", "1");` });
  await page.login();
  await page.open(file);
  await page.until(() => page.eval(`!!document.querySelector("span.md-vim-status")`), "vim status");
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
  return { hub, page, file };
}

async function place(page, offset) {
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
