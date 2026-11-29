#!/usr/bin/env node
// make_pdfs.mjs PUBLIC_DIR [--jobs N] [--only TEXT] [--keep-print] [--no-cache]
//
// Turns the print version of every page (print.html, made by Hugo from
// themes/notes-github/layouts/_partials/print-page.html) into a LaTeX-style
// A4 PDF next to the page, e.g.
//     public/math/public_key_cryptography/01d_rsa/print.html
//  -> public/math/public_key_cryptography/01d_rsa/01d_rsa.pdf
// Every page of a PDF has "© Benjamin Italiaander · <date from the note>" at
// the top and its page number at the bottom.
//
// Called by deploy.sh after `hugo`. Afterwards all print.html files are
// removed (unless --keep-print). PDFs are cached in .cache/pdf/ (keyed on the
// page, its images and this script), so a deploy only renders changed pages.
//
// Safety: the pages are served from PUBLIC_DIR by a small local web server.
// KaTeX is served from node_modules instead of the CDN, external images and
// fonts may load, and every other request to the internet (scripts, frames,
// ...) is blocked.
//
// Chrome normally runs in its sandbox. On Ubuntu 24.04+ that needs an AppArmor
// rule (pdf/setup.sh prints it); without it the script falls back to running
// without the sandbox and says so.

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { promises as fs, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = "1";                       // bump to re-render every PDF
const KATEX_CDN = "https://cdn.jsdelivr.net/npm/katex@0.16.10/dist/";
const KATEX_DIR = path.join(HERE, "node_modules/katex/dist/");
const CACHE_DIR = path.join(HERE, "..", ".cache", "pdf");

// --- arguments ----------------------------------------------------------------
const args = process.argv.slice(2);
let root = null, jobs = 6, only = null, keepPrint = false, useCache = true;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--jobs") jobs = Number(args[++i]);
  else if (a === "--only") only = args[++i];
  else if (a === "--keep-print") keepPrint = true;
  else if (a === "--no-cache") useCache = false;
  else if (a === "-h" || a === "--help") {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 26).join("\n").replace(/^\/\/ ?/gm, ""));
    process.exit(0);
  } else root = a;
}
if (!root) { console.error("usage: make_pdfs.mjs PUBLIC_DIR [--jobs N] [--only TEXT] [--keep-print] [--no-cache]"); process.exit(2); }
root = path.resolve(root);

// --- find the print pages -------------------------------------------------------
async function* walk(dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!e.name.startsWith(".")) yield* walk(p); }
    else if (e.name === "print.html") yield p;
  }
}
const prints = [];
for await (const p of walk(root)) prints.push(p);
const meta = (html, name) => {
  const m = html.match(new RegExp(`<meta name="?${name}"? content=(?:"([^"]*)"|([^\\s>"]+))`));
  return m ? (m[1] ?? m[2]).replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">") : null;
};
const todo = [];
for (const p of prints) {
  const html = await fs.readFile(p, "utf8");
  const file = meta(html, "pdf-file");
  if (!file) continue;
  const rel = path.relative(root, path.dirname(p));
  if (only && !rel.includes(only)) continue;
  todo.push({ print: p, html, rel, out: path.join(path.dirname(p), file),
    title: meta(html, "pdf-title") || "", header: meta(html, "pdf-header") || "", url: meta(html, "pdf-url") || "" });
}

// --- a tiny static web server for PUBLIC_DIR ----------------------------------
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
  ".woff2": "font/woff2", ".otf": "font/otf", ".woff": "font/woff", ".ttf": "font/ttf", ".ico": "image/x-icon" };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let f = path.normalize(path.join(root, p));
    if (!f.startsWith(root)) { res.writeHead(403).end(); return; }
    if ((await fs.stat(f).catch(() => null))?.isDirectory()) f = path.join(f, "index.html");
    const data = await fs.readFile(f);
    res.writeHead(200, { "content-type": TYPES[path.extname(f).toLowerCase()] || "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// --- header and footer of every PDF page ----------------------------------------
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const lmRegular = readFileSync(path.join(root, "fonts/latin-modern/lmroman10-regular.ttf")).toString("base64");
const lmItalic = readFileSync(path.join(root, "fonts/latin-modern/lmroman10-italic.ttf")).toString("base64");
const tplStyle = `<style>
@font-face{font-family:LMh;src:url(data:font/ttf;base64,${lmRegular}) format("truetype")}
@font-face{font-family:LMh;font-style:italic;src:url(data:font/ttf;base64,${lmItalic}) format("truetype")}
.h{font-family:LMh,serif;font-size:8.5pt;color:#333;width:100%;margin:0 25mm;-webkit-print-color-adjust:exact}
.row{display:flex;justify-content:space-between;gap:8mm;border-bottom:0.4pt solid #555;padding-bottom:1.2mm}
.row>span:first-child{white-space:nowrap;flex-shrink:0}
.t{font-style:italic;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.f{text-align:center;font-size:9.5pt}</style>`;
const headerTpl = (t) => `${tplStyle}<div class="h"><div class="row"><span>${esc(t.header)}</span><span class="t">${esc(t.title)}</span></div></div>`;
const footerTpl = `${tplStyle}<div class="h f"><span class="pageNumber"></span></div>`;

// --- cache key: the page, its local images and this script ---------------------
const scriptHash = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex");
async function cacheKey(t) {
  const h = createHash("sha256").update(VERSION).update(scriptHash).update(t.html);
  const css = path.join(root, "css/print-latex.css");
  if (existsSync(css)) h.update(await fs.readFile(css));
  const srcs = new Set();
  for (const m of t.html.matchAll(/(?:src|srcset)=(?:"([^"]+)"|([^\s>"]+))/g))
    for (const part of (m[1] ?? m[2]).split(",")) { const u = part.trim().split(/\s+/)[0]; if (u.startsWith("/")) srcs.add(u); }
  for (const u of [...srcs].sort()) {
    const f = path.join(root, decodeURIComponent(u.split("?")[0]));
    const st = await fs.stat(f).catch(() => null);
    h.update(`${u}:${st ? st.size + ":" + st.mtimeMs : "-"}`);
  }
  return h.digest("hex");
}

// --- the browser ------------------------------------------------------------------
async function launch() {
  try {
    return await puppeteer.launch({ headless: "shell" });
  } catch (e) {
    if (!/No usable sandbox|sandbox/i.test(String(e))) throw e;
    console.warn("⚠️  Chrome's sandbox is not available (Ubuntu's AppArmor rule for it is missing;");
    console.warn("   run pdf/setup.sh to see how to add it). Rendering without the sandbox:");
    console.warn("   only this site's own files are loaded, scripts from the internet are blocked.");
    return await puppeteer.launch({ headless: "shell", args: ["--no-sandbox"] });
  }
}

async function render(browser, t) {
  const page = await browser.newPage();
  try {
    await page.setRequestInterception(true);
    page.on("request", async (req) => {
      const u = req.url();
      if (u.startsWith(ORIGIN) || u.startsWith("data:")) return req.continue();
      if (u.startsWith(KATEX_CDN)) {
        const f = path.normalize(path.join(KATEX_DIR, u.slice(KATEX_CDN.length).split("?")[0]));
        if (f.startsWith(KATEX_DIR) && existsSync(f))
          return req.respond({ status: 200, contentType: TYPES[path.extname(f)] || "application/octet-stream",
            headers: { "access-control-allow-origin": "*" }, body: await fs.readFile(f) });
        return req.abort();
      }
      if (/^https:/.test(u) && ["image", "font", "stylesheet", "media"].includes(req.resourceType())) return req.continue();
      return req.abort();
    });
    const pageUrl = `${ORIGIN}/${t.rel.split(path.sep).map(encodeURIComponent).join("/")}${t.rel ? "/" : ""}print.html`;
    await page.goto(pageUrl, { waitUntil: "networkidle0", timeout: 60000 });
    await page.waitForFunction("window.printReady === true", { timeout: 30000 });
    // links must point to the real site, not to the local server
    const site = t.url ? new URL(t.url).origin : "https://tlnd.org";
    await page.evaluate((local, site) => {
      for (const a of document.querySelectorAll("a[href]")) {
        if (a.href.startsWith(local)) a.href = site + a.href.slice(local.length);
      }
    }, ORIGIN, site);
    await page.pdf({
      path: t.out, format: "A4", printBackground: true, displayHeaderFooter: true,
      headerTemplate: headerTpl(t), footerTemplate: footerTpl,
      margin: { top: "27mm", bottom: "22mm", left: "25mm", right: "25mm" },
      tagged: true, outline: true,
    });
  } finally {
    await page.close();
  }
}

// --- run -----------------------------------------------------------------------------
await fs.mkdir(CACHE_DIR, { recursive: true });
let made = 0, cached = 0;
const failed = [];
let browser = null;
const queue = [...todo];
const started = Date.now();
async function worker() {
  for (let t; (t = queue.shift()); ) {
    try {
      const key = useCache ? await cacheKey(t) : null;
      const hit = key && path.join(CACHE_DIR, key + ".pdf");
      if (hit && existsSync(hit)) {
        await fs.copyFile(hit, t.out);
        const now = new Date(); await fs.utimes(hit, now, now);     // still in use: keep it
        cached++; continue;
      }
      browser ??= await launch();
      await render(browser, t);
      if (hit) await fs.copyFile(t.out, hit);
      made++;
      if ((made + cached) % 50 === 0) console.log(`   ${made + cached}/${todo.length}`);
    } catch (e) {
      failed.push(`${t.rel || "/"}: ${String(e.message || e).split("\n")[0]}`);
    }
  }
}
console.log(`Making PDFs of ${todo.length} pages (${jobs} at a time)...`);
// one browser, started before the workers so they share it
if (todo.length) browser = await launch();
await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
if (browser) await browser.close();
server.close();

// --- clean up and check the links ------------------------------------------------
if (!keepPrint && !only) for (const p of prints) await fs.rm(p);
let size = 0;
for (const t of todo) size += (await fs.stat(t.out).catch(() => ({ size: 0 }))).size;
const missing = [];
for (const idx of ["site-index/index.html", "nl/site-index/index.html"]) {
  const f = path.join(root, idx);
  if (!existsSync(f) || only) continue;
  for (const m of (await fs.readFile(f, "utf8")).matchAll(/class="?nb-pdf-link"?[^>]*href="?([^" >]+)/g)) {
    if (!existsSync(path.join(root, decodeURIComponent(m[1])))) missing.push(`${idx}: ${m[1]}`);
  }
}
console.log(`PDFs: ${made} made, ${cached} from the cache, ${(size / 1048576).toFixed(1)} MB in total, ` +
  `${((Date.now() - started) / 1000).toFixed(0)} s.`);
for (const f of failed) console.error(`✗ PDF failed: ${f}`);
for (const m of missing) console.error(`✗ site index links to a missing PDF: ${m}`);
// old cache entries are kept for 30 days
const now = Date.now();
for (const f of await fs.readdir(CACHE_DIR)) {
  const st = await fs.stat(path.join(CACHE_DIR, f));
  if (now - st.mtimeMs > 30 * 86400e3) await fs.rm(path.join(CACHE_DIR, f));
}
process.exit(failed.length || missing.length ? 1 : 0);
