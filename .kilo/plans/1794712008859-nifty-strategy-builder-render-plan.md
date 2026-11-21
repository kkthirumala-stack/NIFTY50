# Deployment Plan: Nifty Strategy Builder to Render.com

## Overview
Deploy the Nifty Strategy Builder application to Render.com at `https://nifty-strategy-builder.onrender.com/`.

## Current State
- **`render.yaml`** exists but configures deployment of `nse-proxy.js` (port 3001)
- **`Nifty_Option_Chain_Server.js`** is the primary server that:
  - Serves `Nifty_Strategy_Builder.html` on a port
  - Provides `/api/option-chain` endpoint for live option data
  - Handles expiry dates, strikes, Greeks, OI, Max Pain, PCR
- **`package.json`** is configured for `nse-proxy` (not the main server)
- Main HTML: `Nifty_Strategy_Builder.html` (8309 lines, 406KB)

## Decisions Needed

### 1. Which Server to Deploy?
**Option A:** Deploy `Nifty_Option_Chain_Server.js` - serves HTML + API
**Option B:** Deploy `nse-proxy.js` - only provides NSE proxy (no HTML)

**Recommended:** Option A - `Nifty_Option_Chain_Server.js` provides the full experience.

### 2. Render.com Port Configuration
Render.com assigns a **dynamic port** via `PORT` env variable. The current servers use:
- `Nifty_Option_Chain_Server.js`: `PORT = resolvePort(process.env.PORT)` - already handles this ✅
- `nse-proxy.js`: `const PORT = 3001` - **hardcoded, needs fix** ❌

**Fix needed:** Update `nse-proxy.js` or `render.yaml` to use `process.env.PORT`.

### 3. Start Command
- **Current:** `npm start` → `node nse-proxy.js`
- **Needed:** `npm start` → `node Nifty_Option_Chain_Server.js`

### 3. Health Check
- **render.yaml:** `healthCheckPath: /health`
- **`Nifty_Option_Chain_Server.js`:** Has `/health` endpoint ✅ (returns `{status: 'ok'}`)
- **`nse-proxy.js`:** May not have `/health` - needs verification

### 4. Environment Variables
| Variable | Current | Needed |
|----------|---------|--------|
| `HOST` | `0.0.0.0` (render.yaml) | ✅ Keep |
| `PORT` | Dynamic (Render) | ✅ Auto-assigned |
| `NSE_BASE` | `https://www.nseindia.com` | ✅ Keep |

## Action Items (Implementation)

1. **Update `render.yaml`** - Change start command from `npm start` (nse-proxy.js) to deploy `Nifty_Option_Chain_Server.js`
   - Change `buildCommand: npm install` (keep)
   - Change `startCommand: npm start` → needs to run `Nifty_Option_Chain_Server.js`

2. **Update `package.json`** (optional) - Add a script for the main server:
   ```json
   "scripts": {
     "start": "node Nifty_Option_Chain_Server.js"
   }
   ```

3. **Verify `/health` endpoint** works on `Nifty_Option_Chain_Server.js` - already verified ✅

## Risk Assessment
- **NSE data access:** Same as local - works via Node.js fetch (verified live)
- **Static file serving:** `Nifty_Option_Chain_Server.js` reads `Nifty_Strategy_Builder.html` from `__dirname` - works on Render.com
- **CORS:** The HTML file fetches from `http://127.0.0.1:8765` - on Render.com, the URL will be the Render subdomain, need to ensure API calls point to the correct host

## Validation
After deployment, verify:
1. `https://nifty-strategy-builder.onrender.com/` loads the HTML
2. Strategies can be loaded and displayed
3. Live data updates (via `/api/option-chain`)
4. Health check at `/health` returns 200

## Next Steps
[Implementation agent: execute plan items]

## Plan File
`C:\Code_Project\.kilo\plans\1794712008859-nifty-strategy-builder-render-plan.md`