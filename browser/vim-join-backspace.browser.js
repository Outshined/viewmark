import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, Page, startHub } from "./harness.js";

// A newline inside a paragraph is drawn as a space. Backspace of the only
// character on that joined line leaves the space, and the next letter stays
// on the paragraph.

async function setup(t, text) {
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
  return { hub, page, file };
}

test("vim insert Backspace of the last letter on a joined line keeps the space", async (t) => {
  const { hub, page, file } = await setup(t, "hello\nworld\n");
  assert.ok(await page.clickOffset(10), "no point on d");
  await page.quiet();
  await page.key("Escape");
  await page.key("a");
  await page.quiet();
  for (let n = 0; n < 4; n += 1) {
    await page.key("Backspace");
    await page.quiet();
  }
  assert.equal((await hub.show(file)).text, "hello\nw\n");
  await page.key("Backspace");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "hello \n");
  await page.key("x");
  await page.quiet();
  assert.equal((await hub.show(file)).text, "hello x\n");
});
