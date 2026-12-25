/* Opens the site in a real browser. Needs Playwright: npm install --no-save playwright && npx playwright install chromium */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json" };
const pages = readdirSync(ROOT).filter(f => f.endsWith(".html"));
let server, browser, base;

before(async () => {
  server = createServer((req, res) => {
    let f = join(ROOT, normalize(decodeURIComponent(req.url.split("?")[0])));
    if (existsSync(f) && statSync(f).isDirectory()) f = join(f, "index.html");
    if (!existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "application/octet-stream" }); res.end(readFileSync(f));
  });
  await new Promise(r => server.listen(0, r));
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

async function open(path, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 }, ...opts }), page = await context.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(base + path);
  return { page, errors, close: () => context.close() };
}
const withWorker = async (page, onCall) => {
  await page.route("**/assets/site.json", async r => r.fulfill({ json: { ...JSON.parse(readFileSync(join(ROOT, "assets/site.json"))), worker_url: "https://bot.example" } }));
  await page.route("https://bot.example/**", onCall);
};

test("no page has errors or scrolls sideways, from small phone to desktop", async () => {
  for (const width of [320, 768, 1280]) {
    for (const p of pages) {
      const s = await open(p, { viewport: { width, height: 800 } });
      const over = await s.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(over <= 0, `${p} at ${width}px is ${over}px too wide`);
      assert.deepEqual(s.errors, [], p);
      await s.close();
    }
  }
});

test("chat assistant answers from the built-in list", async () => {
  const s = await open("index.html");
  await s.page.click(".ai-fab");
  await s.page.waitForSelector(".ai-chip");
  await s.page.fill(".ai-in", "how much does it cost"); await s.page.press(".ai-in", "Enter");
  await s.page.waitForSelector('.ai-link[href="pricing.html"]');
  assert.equal(await s.page.locator(".ai-skel").count(), 0);
  await s.close();
});

test("chat stops calling a broken AI service after two failures", async () => {
  const s = await open("index.html"); let calls = 0;
  await withWorker(s.page, r => { calls++; return r.fulfill({ status: 503, body: "{}" }); });
  await s.page.click(".ai-fab"); await s.page.waitForSelector(".ai-chip");
  for (let i = 1; i <= 4; i++) {
    await s.page.fill(".ai-in", "price"); await s.page.press(".ai-in", "Enter");
    await s.page.waitForFunction(k => document.querySelectorAll(".ai-msg.bot:not(.ai-typing)").length === k + 1, i);
  }
  assert.equal(calls, 2);
  await s.close();
});

test("contact form opens WhatsApp and sends one key for a double tap", async () => {
  const s = await open("contact.html"), keys = [];
  await withWorker(s.page, r => { if (r.request().method() === "POST") keys.push(r.request().postDataJSON().key); return r.fulfill({ json: { ok: true }, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" } }); });
  await s.page.evaluate(() => { window.opened = []; window.open = u => { window.opened.push(u); }; });
  await s.page.fill("#name", "Asha"); await s.page.fill("#message", "Hello"); await s.page.check("[name=consent]");
  await s.page.click("#contact-form [type=submit]"); await s.page.click("#contact-form [type=submit]");
  await s.page.waitForTimeout(500);
  assert.match((await s.page.evaluate(() => window.opened))[0], /^https:\/\/wa\.me\/\d+\?text=/);
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
  await s.close();
});

test("enquiry list: empty message, show more, and undo when saving fails", async () => {
  const s = await open("admin/", { viewport: { width: 1280, height: 800 } }); let items = [], fail = false;
  await withWorker(s.page, r => {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type" };
    return fail && r.request().method() === "POST" ? r.fulfill({ status: 500, headers, body: "{}" }) : r.fulfill({ headers, json: { items } });
  });
  await s.page.evaluate(() => { document.querySelector("#login").style.display = "none"; document.querySelector("#app").style.display = "grid"; document.querySelector("#tabEnq").click(); });
  await s.page.fill("#enqKey", "k"); await s.page.click("#enqLoad");
  await s.page.waitForSelector("#enqList .empty");
  items = Array.from({ length: 60 }, (_, i) => ({ id: "enq:" + i, time: new Date(2026, 0, 1, 0, 60 - i).toISOString(), name: "Person " + i, message: "Hi", status: "New" }));
  await s.page.click("#enqLoad"); await s.page.waitForSelector("#enqList .it");
  assert.equal(await s.page.locator("#enqList .it").count(), 50);
  await s.page.click("#enqList > button"); assert.equal(await s.page.locator("#enqList .it").count(), 60);
  fail = true;
  await s.page.locator("#enqList .st").first().selectOption("Won");
  await s.page.waitForFunction(() => document.querySelector("#toast").textContent.startsWith("Not saved"));
  assert.equal(await s.page.locator("#enqList .st").first().inputValue(), "New");
  await s.close();
});
