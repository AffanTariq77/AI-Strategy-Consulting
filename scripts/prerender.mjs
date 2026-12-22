// Runs after `vite build`. Opens each public route in headless Chrome and
// writes the rendered #root markup into static HTML (dist/index.html,
// dist/_pages/<route>.html), so crawlers that do not run JavaScript (GPTBot,
// ClaudeBot, PerplexityBot) get real content. Also writes dist/sitemap.xml and
// dist/404.html (the bare app shell; .htaccess serves it with a 404 status).
//
// Chrome: CHROME_PATH, else the usual macOS / Linux install. GitHub's
// ubuntu-latest runners ship Google Chrome, so CI needs no download.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { preview } from "vite";
import puppeteer from "puppeteer-core";

const SITE = "https://strategy.airbridgedevs.com";
const ROUTES = ["/"];

const chrome =
  process.env.CHROME_PATH ||
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
  ].find(existsSync);
if (!chrome) throw new Error("prerender: no Chrome found, set CHROME_PATH");

const template = readFileSync("dist/index.html", "utf8");
// Vite moves to the next free port if 4173 is taken; read back the one it used
const server = await preview({ logLevel: "warn" });
const origin = new URL(server.resolvedUrls.local[0]).origin;
// GitHub runners have no GPU, and Chrome no longer falls back to software WebGL
// on its own; without this the 3D hero throws and the page renders blank
const browser = await puppeteer.launch({ executablePath: chrome, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
// No analytics hits or pixel fires from the build
await page.setRequestInterception(true);
page.on("request", (r) =>
  /googletagmanager|google-analytics|facebook|calendly/.test(r.url()) ? r.abort() : r.continue(),
);

const escape = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const pages = [];
try {
  for (const route of ROUTES) {
    // A third-party request that hangs on the CI network must not block the
    // build: wait up to 30s for quiet, then snapshot whatever has rendered (the
    // h1 check below still fails the build if the page itself did not render)
    await page
      .goto(`${origin}${route}`, { waitUntil: "networkidle0", timeout: 30000 })
      .catch((e) => console.warn(`prerender: ${route} never went idle, using what rendered (${e.message})`));
    const out = await page.evaluate(() => ({
      title: document.title,
      description: document.querySelector('meta[name="description"]').content,
      h1: document.querySelector("h1")?.textContent,
      root: document.getElementById("root").innerHTML,
    }));
    if (!out.h1 || out.h1 === "404") throw new Error(`prerender: ${route} did not render (h1 "${out.h1}")`);
    console.log(`prerender: ${route}  "${out.title}"`);
    pages.push({ route, ...out });
  }
} finally {
  await browser.close();
  server.httpServer.close();
}

writeFileSync(
  "dist/404.html",
  template
    .replace(/<title>.*?<\/title>/, "<title>Page not found | AirBridge Devs</title>")
    .replace(/\s*<link rel="canonical"[^>]*>/, ""),
);

for (const p of pages) {
  const url = `${SITE}${p.route}`;
  const t = escape(p.title);
  const d = escape(p.description);
  const html = template
    .replace(/<title>.*?<\/title>/, `<title>${t}</title>`)
    .replace(/(<meta name="description" content=")[^"]*/, `$1${d}`)
    .replace(/(<link rel="canonical" href=")[^"]*/, `$1${url}`)
    .replace(/(<meta property="og:title" content=")[^"]*/, `$1${t}`)
    .replace(/(<meta property="og:description" content=")[^"]*/, `$1${d}`)
    .replace(/(<meta property="og:url" content=")[^"]*/, `$1${url}`)
    .replace(/(<meta name="twitter:title" content=")[^"]*/, `$1${t}`)
    .replace(/(<meta name="twitter:description" content=")[^"]*/, `$1${d}`)
    .replace('<div id="root"></div>', () => `<div id="root">${p.root}</div>`);
  // _pages/ keeps page files apart from real folders
  const file = p.route === "/" ? "dist/index.html" : `dist/_pages${p.route}.html`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
}

writeFileSync(
  "dist/sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${ROUTES.map((r) => `  <url><loc>${SITE}${r}</loc></url>`).join("\n")}
</urlset>
`,
);
console.log(`prerender: ${pages.length} pages, sitemap written`);
