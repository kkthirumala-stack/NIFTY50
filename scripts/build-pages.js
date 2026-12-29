'use strict';
/*
 * Build the GitHub Pages static site (free) from the adjust125 repo.
 *
 *   NIFTY_API_ORIGIN=https://nifty-api.<subdomain>.workers.dev \
 *     node scripts/build-pages.js [outDir]        (default: _site)
 *
 * Only public assets are copied (same allowlist spirit as the Node
 * server's PUBLIC_ASSETS + pages + snapshots/history) — no tests, no
 * server code, no scripts. Source files are NOT modified; the Pages
 * copies get three build-time transforms so the same source keeps
 * working unchanged on Render/local:
 *   1. /api/* and /health fetches are rewritten to the Worker origin
 *      (injected fetch patch) and the CSP connect-src gains that origin
 *      (classic page CSP is 'self'-only, which would block the Worker).
 *   2. Absolute route links (/classic, /ratio, data-src="ratio", ...)
 *      become relative filenames — Pages serves under /NIFTY50/, where
 *      absolute paths would escape the project site.
 *   3. The share-link fallback stops pointing at Render.
 * If NIFTY_API_ORIGIN is unset the site still builds (static data +
 * snapshot/stale fallback) and prints a loud warning — never a silent
 * blank, and no figure is presented as live without the chain.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, '_site'));
const API_ORIGIN = (process.env.NIFTY_API_ORIGIN || '').replace(/\/$/, '');
const PAGES_URL = 'https://kkthirumala-stack.github.io/NIFTY50/';

if (API_ORIGIN && !/^https:\/\/[a-z0-9.-]+$/i.test(API_ORIGIN)) {
  console.error(`NIFTY_API_ORIGIN must be a bare https origin, got: ${API_ORIGIN}`);
  process.exit(1);
}
if (!API_ORIGIN) {
  console.warn('WARNING: NIFTY_API_ORIGIN not set — Pages site will have NO live chain/quote API ' +
    '(snapshot/stale fallback only). Set the repo variable after deploying cloudflare/worker.mjs.');
}

// page file -> extra alias names (Render route parity; index = classic builder)
const PAGES = {
  'Nifty_Strategy_Builder.html': ['index.html', 'classic.html'],
  'Nifty_Strategy_Builder_V2.html': ['v2.html'],
  'Nifty_Portfolio.html': ['portfolio.html'],
  'Nifty_50_1-4_Ratio_Strategy_Builder.html': ['ratio.html'],
  'Nifty_Ladder_Simulator.html': ['ladder.html'],
  'backtest_simulator.html': ['backtest.html'],
};
const ASSETS = [
  'payoff-math.js', 'backtest-core.js', 'historical-data.js',
  'chain-data.csv', 'chain-data-daily.csv',
  'libs/chart.umd.min.js', 'libs/tailwind-play.min.js',
];
const ASSET_DIRS = ['snapshots', 'history'];

const ROUTE_LINKS = [
  [/href="\/classic(#portfolio)?"/g, 'href="Nifty_Strategy_Builder.html$1"'],
  [/href="\/(backtest|portfolio|ratio|ladder|gemini-review)"/g, (m, r) => `href="${r}.html"`],
  [/href="\/"/g, 'href="index.html"'],
  [/data-src="(ratio|ladder)"/g, 'data-src="$1.html"'],
  [/'\/' \+ tab/g, "tab + '.html'"], // embedFailed direct-link fallback
];

function transformHtml(html, fileName) {
  let out = html;
  for (const [pattern, replacement] of ROUTE_LINKS) out = out.replace(pattern, replacement);
  out = out.split('https://nifty-strategy-builder.onrender.com/classic').join(PAGES_URL);

  if (API_ORIGIN) {
    // CSP: allow the Worker origin in connect-src (meta CSP in classic;
    // other pages rely on this injected patch + Worker CORS).
    out = out.replace(/(connect-src 'self')/, `$1 ${API_ORIGIN}`);
    const patch = `<script>/* Pages build: API lives on the free Cloudflare Worker. */
(function(){var API=${JSON.stringify(API_ORIGIN)};var orig=window.fetch.bind(window);
window.__NIFTY_API_ORIGIN=API;
window.fetch=function(input,init){try{
var url=typeof input==='string'?input:(input&&input.url);
if(url){var u=new URL(url,location.href);
if(u.origin===location.origin&&(/^\\/api\\//.test(u.pathname)||u.pathname==='/health')){
var target=API+u.pathname+u.search;
input=(typeof input==='string')?target:new Request(target,input);}}
}catch(e){}return orig(input,init);};})();
</script>`;
    if (!out.includes('</head>')) throw new Error(`${fileName}: no </head> to inject API patch`);
    out = out.replace('</head>', patch + '\n</head>');
  }
  return out;
}

function copyFile(rel) {
  const src = path.join(ROOT, rel);
  const dest = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return fs.statSync(dest).size;
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

let total = 0;
const written = [];
for (const [file, aliases] of Object.entries(PAGES)) {
  const html = transformHtml(fs.readFileSync(path.join(ROOT, file), 'utf8'), file);
  for (const name of [file, ...aliases]) {
    fs.writeFileSync(path.join(OUT, name), html);
    total += Buffer.byteLength(html);
    written.push(name);
  }
}
// Gemini layout review is local-server-only (needs GEMINI_API_KEY +
// Playwright); on Pages it is an honest stub, never a silent 404.
const stub = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
  '<title>Gemini layout review — local only</title></head><body style="font-family:sans-serif">' +
  '<h1>Gemini layout review is local-only</h1><p>It needs the local Node server ' +
  '(<code>node Nifty_Option_Chain_Server.js</code>) and your own GEMINI_API_KEY. ' +
  'It does not run on the free GitHub Pages site. ' +
  '<a href="index.html">Back to the builder</a></p></body></html>';
fs.writeFileSync(path.join(OUT, 'gemini-review.html'), stub);
total += Buffer.byteLength(stub);
written.push('gemini-review.html');

for (const rel of ASSETS) { total += copyFile(rel); written.push(rel); }
for (const dir of ASSET_DIRS) {
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    if (!/^(\d{4}-\d{2}-\d{2}\.json|index\.json|nifty-option-history\.(csv\.gz|json))$/.test(name)) continue;
    total += copyFile(path.join(dir, name));
    written.push(path.join(dir, name));
  }
}

console.log(`Pages site built: ${written.length} files, ${(total / 1048576).toFixed(2)} MB -> ${OUT}`);
console.log(API_ORIGIN ? `API origin: ${API_ORIGIN}` : 'API origin: NONE (static/stale fallback only)');
if (total > 1024 * 1024 * 1024) { console.error('Exceeds GitHub Pages 1 GB site limit'); process.exit(1); }
