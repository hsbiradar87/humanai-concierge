/* Checks every page's files, links and security policy. Run: node --test tests/site.test.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = f => readFileSync(join(ROOT, f), "utf8");
const pages = readdirSync(ROOT).filter(f => f.endsWith(".html"));

for (const page of pages) {
  const html = read(page);
  test(page + ": links and files exist", () => {
    for (const [, raw] of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      if (/^(https?:|mailto:|tel:|data:|sms:)/.test(raw) || raw === "#" || raw === "") continue;
      const [path, hash] = raw.replace(/\?[^#]*/, "").split("#"), file = !path ? page : path === "./" ? "index.html" : path;
      assert.ok(existsSync(join(ROOT, file)), "missing file: " + raw);
      if (hash && file.endsWith(".html")) assert.ok(read(file).includes(`id="${hash}"`), "missing section: " + raw);
    }
  });
  test(page + ": security policy allows its own inline script", () => {
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
    assert.ok(csp, "no Content-Security-Policy");
    for (const [, body] of html.matchAll(/<script>([\s\S]*?)<\/script>/g))
      assert.ok(csp.includes("'sha256-" + createHash("sha256").update(body).digest("base64") + "'"), "inline script is not in the policy");
  });
  test(page + ": images have a size and a description", () => {
    for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) assert.match(tag, /(?=.*\swidth=)(?=.*\sheight=)(?=.*\salt=)/, tag);
  });
}

test("offline list and app manifest point to real files", () => {
  const core = read("sw.js").match(/const CORE = \[([\s\S]*?)\];/)[1];
  for (const [, f] of core.matchAll(/"([^"]+)"/g)) assert.ok(existsSync(join(ROOT, f)), "sw.js: " + f);
  const m = JSON.parse(read("site.webmanifest"));
  for (const i of [...m.icons, ...m.screenshots]) assert.ok(existsSync(join(ROOT, i.src)), "manifest: " + i.src);
});

test("settings files are valid JSON", () => {
  for (const f of ["assets/site.json", "assets/assistant.json", ".well-known/assetlinks.json"]) JSON.parse(read(f));
});

test("every page and the sitemap use one website address", () => {
  const home = read("index.html").match(/rel="canonical" href="([^"]+)"/)[1];
  for (const page of pages) {
    const html = read(page), want = page === "index.html" ? home : home + page;
    assert.equal(html.match(/rel="canonical" href="([^"]+)"/)[1], want);
    assert.equal(html.match(/property="og:url" content="([^"]+)"/)[1], want);
    assert.ok(html.match(/property="og:image" content="([^"]+)"/)[1].startsWith(home), page + " og:image");
  }
  for (const [, u] of read("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)) {
    assert.ok(u.startsWith(home), u);
    assert.ok(existsSync(join(ROOT, u.slice(home.length) || "index.html")), u);
  }
});
