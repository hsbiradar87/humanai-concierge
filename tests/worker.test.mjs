/* Tests for tools/ai-chatbot-worker.js with fake Cloudflare bindings. Run: node --test tests/worker.test.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../tools/ai-chatbot-worker.js", import.meta.url), "utf8");
// a fresh copy each time, so the in-memory rate limiter starts empty
let n = 0;
const load = async () => (await import("data:text/javascript;base64," + Buffer.from(src + "\n//" + n++).toString("base64"))).default;

const SITE = "https://hsbiradar87.github.io";
function fakeKV(pageSize = 1000) {
  const m = new Map();
  return {
    m,
    async put(k, v, o) { m.set(k, { v, ...o }); },
    async get(k) { return m.has(k) ? m.get(k).v : null; },
    async getWithMetadata(k) { return { value: m.get(k)?.v ?? null, metadata: m.get(k)?.metadata ?? null }; },
    async delete(k) { m.delete(k); },
    async list({ prefix, cursor }) {
      const all = [...m.keys()].filter(k => k.startsWith(prefix)).sort(), from = Number(cursor || 0), to = from + pageSize;
      return { keys: all.slice(from, to).map(name => ({ name, metadata: m.get(name).metadata })), list_complete: to >= all.length, cursor: to < all.length ? String(to) : undefined };
    },
  };
}
const env = (extra = {}) => ({ SITE_URL: SITE + "/humanaihelp.github.io", ADMIN_KEY: "test-key", ENQ: fakeKV(), AI: { run: async () => ({ response: "Hello!" }) }, ...extra });
const ctx = () => { const jobs = []; return { waitUntil: p => jobs.push(p), done: () => Promise.all(jobs) }; };
const post = (path, body, headers = {}) => new Request("https://bot.example" + path, { method: "POST", headers: { Origin: SITE, "CF-Connecting-IP": "1.1.1.1", ...headers }, body: JSON.stringify(body) });
const admin = { Authorization: "Bearer test-key" };
const form = (extra = {}) => ({ name: "Asha", message: "Hi", consent: "yes", ...extra });
const freshKey = () => new Date().toISOString() + ":abcd1234";

globalThis.fetch = async () => new Response(JSON.stringify({ answers: [{ answer: "We help." }] }));
console.log = () => {};

test("chat answers, and refuses other websites", async () => {
  const w = await load(), q = { messages: [{ role: "user", content: "hello" }] };
  assert.deepEqual(await (await w.fetch(post("/chat", q), env(), ctx())).json(), { reply: "Hello!" });
  assert.equal((await w.fetch(post("/chat", q, { Origin: "https://evil.example" }), env(), ctx())).status, 403);
});

test("chat returns 503 when the AI fails, so the site uses built-in answers", async () => {
  const w = await load(), e = env({ AI: { run: async () => { throw new Error("quota"); } } });
  assert.equal((await w.fetch(post("/chat", { messages: [{ role: "user", content: "hi" }] }), e, ctx())).status, 503);
});

test("chat is rate limited per visitor", async () => {
  const w = await load(), e = env(), q = { messages: [{ role: "user", content: "hi" }] };
  for (let i = 0; i < 12; i++) assert.equal((await w.fetch(post("/chat", q), e, ctx())).status, 200);
  const r = await w.fetch(post("/chat", q), e, ctx());
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.equal((await w.fetch(post("/chat", q, { "CF-Connecting-IP": "2.2.2.2" }), e, ctx())).status, 200);
});

test("the same form sent twice is stored once", async () => {
  const w = await load(), e = env(), key = freshKey();
  await w.fetch(post("/enquiry", form({ key })), e, ctx());
  await w.fetch(post("/enquiry", form({ key })), e, ctx());
  assert.equal(e.ENQ.m.size, 1);
  await w.fetch(post("/enquiry", form({ key: "enq:made-up" })), e, ctx());
  assert.equal(e.ENQ.m.size, 2);
});

test("form without consent is refused", async () => {
  const w = await load(), e = env();
  assert.equal((await w.fetch(post("/enquiry", form({ consent: "" })), e, ctx())).status, 400);
  assert.equal(e.ENQ.m.size, 0);
});

test("enquiry log needs the password and blocks guessing", async () => {
  const w = await load(), e = env(), get = h => w.fetch(new Request("https://bot.example/enquiries", { headers: { "CF-Connecting-IP": "3.3.3.3", ...h } }), e, ctx());
  assert.equal((await get(admin)).status, 200);
  for (let i = 0; i < 10; i++) assert.equal((await get({ Authorization: "Bearer wrong" })).status, 401);
  assert.equal((await get({ Authorization: "Bearer wrong" })).status, 429);
});

test("enquiry log returns every page, newest first", async () => {
  const w = await load(), e = env({ ENQ: fakeKV(2) });
  for (let d = 1; d <= 5; d++) await e.ENQ.put(`enq:2026-12-0${d}`, "1", { metadata: { time: `2026-12-0${d}` } });
  const { items } = await (await w.fetch(new Request("https://bot.example/enquiries", { headers: admin }), e, ctx())).json();
  assert.deepEqual(items.map(i => i.time.slice(-1)), ["5", "4", "3", "2", "1"]);
});

test("changing a status keeps the 12-month expiry", async () => {
  const w = await load(), e = env(), time = new Date(Date.now() - 30 * 864e5).toISOString(), id = "enq:" + time + ":x";
  await e.ENQ.put(id, "1", { metadata: { time, status: "New" } });
  await w.fetch(post("/enquiries/status", { id, status: "Won" }, admin), e, ctx());
  const saved = e.ENQ.m.get(id);
  assert.equal(saved.metadata.status, "Won");
  assert.equal(saved.expiration, Math.floor(Date.parse(time) / 1000) + 365 * 86400);
});

test("a WhatsApp message delivered twice is logged and answered once", async () => {
  const w = await load(), e = env({ WA_TOKEN: "t", WA_PHONE_ID: "1", BOT_MODE: "always" }), real = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = async u => { if (String(u).includes("graph.facebook.com")) sent++; return new Response(JSON.stringify({ answers: [] })); };
  const hook = { entry: [{ changes: [{ value: { messages: [{ id: "wamid.HBgMABC123==", from: "919999999999", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "hello" } }] } }] }] };
  for (let i = 0; i < 2; i++) { const c = ctx(); await w.fetch(post("/whatsapp", hook), e, c); await c.done(); }
  globalThis.fetch = real;
  assert.equal(e.ENQ.m.size, 1);
  assert.equal(sent, 1);
});
