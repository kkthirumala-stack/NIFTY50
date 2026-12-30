# Free deploy: GitHub Pages + Cloudflare Workers (Render replacement)

Prepared on the adjust125 base. **Render is NOT deleted by any of this.**
Delete Render only after step 5 verification passes on the new site —
the one real unknown is whether NSE answers Cloudflare's IPs (NSE 403s
some datacentres; the Worker then returns the adjust112 soft envelope
and the builder falls back to snapshot/stale, never fake-live).

## What goes where (complete free, no card)

| Piece | Host | Cost / limit |
|---|---|---|
| Pages, JS, CSV, snapshots, history | GitHub Pages (public repo) | $0; site ≤1 GB (ours ~15 MB), soft 100 GB/mo bandwidth |
| `/api/option-chain`, `/api/nse`, `/api/quote`, `/health` | Cloudflare Worker `cloudflare/worker.mjs` | $0; 100,000 req/day, 10 ms CPU/req (chain JSON is text pass-through for this) |

Site URL becomes `https://kkthirumala-stack.github.io/NIFTY50/`
(index = classic builder; `v2.html`, `ratio.html`, `ladder.html`,
`backtest.html`, `portfolio.html` keep working, incl. Ratio/Ladder embeds).

Not ported yet: `/api/free-recommendation` + pricing POSTs (Worker
returns an honest 501; UI shows "Suggestions unavailable" + Retry) and
Gemini layout review (local-only stub page). No secrets anywhere in
this setup — do not add GEMINI_API_KEY or broker keys to the Worker.

## Steps

1. **Upload these files to GitHub main** (normal commit; CI must pass):
   `cloudflare/worker.mjs`, `cloudflare/wrangler.toml`,
   `cloudflare/worker.test.mjs`, `scripts/build-pages.js`,
   `.github/workflows/pages.yml`, this doc.
   Source HTML/server are untouched, so Render keeps working as-is.
2. **Cloudflare (you, free account, no card):** sign up at
   dash.cloudflare.com → Workers & Pages → Create Worker → either
   paste `cloudflare/worker.mjs` in the editor and Deploy, or locally
   `cd cloudflare && npx wrangler login && npx wrangler deploy`.
   Note the URL: `https://nifty-api.<your-subdomain>.workers.dev`.
3. **Smoke the Worker before touching Pages:**
   `…workers.dev/health` → `{"status":"ok",…}`;
   `…workers.dev/api/option-chain?symbol=NIFTY` → real `records.data`
   with `meta.freshness` (live only in market hours, else last-close
   label). If it returns `ok:false` / "NSE returned HTTP 403" repeatedly,
   NSE is blocking Cloudflare — STOP, keep Render, report back.
4. **GitHub:** repo Settings → Pages → Source: **GitHub Actions**;
   Settings → Secrets and variables → Actions → Variables → add
   `NIFTY_API_ORIGIN` = the Worker URL from step 2 (no trailing slash).
   Then Actions → "Deploy free site (GitHub Pages)" → Run workflow
   (it also runs on every push to main).
5. **Verify the Pages site at your window width:** hard-refresh,
   adjust125 stamp, all 13 tabs, chain loads with correct live/stale
   label, spot/VIX quote, Ratio + Ladder embeds load, backtest CSV +
   snapshots load, no console errors. Compare spot/expiry vs Render.
6. **Only after step 5 passes — delete Render:** Render dashboard →
   nifty-strategy-builder → Settings → Delete service. Then in a
   follow-up commit remove `render.yaml`, point
   `scripts/append-daily-close.js` + `scripts/capture-chain-snapshot.js`
   at the Worker (`NIFTY_RENDER_BASE` env already overrides the base —
   rename later), and update any bookmarked Render URL. Keep the
   Node server file: it is still the local bridge (`127.0.0.1:8765`).

## Local checks already run (prep)

- `node --test cloudflare/worker.test.mjs` — 3/3 (health/CORS allowlist,
  chain meta injection + soft envelope on upstream 403, honest 501).
- `NIFTY_API_ORIGIN=https://nifty-api.example.workers.dev node scripts/build-pages.js`
  — 40 files, 14.96 MB; CSP `connect-src` gains the Worker origin,
  `/api/*` fetch rewrite injected, no absolute-route or Render links
  left in built pages; local static serve: all pages/assets 200.
- Zero stored strategy figures changed; no source HTML edited.
