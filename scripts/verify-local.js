'use strict';

const { spawn } = require('node:child_process');
const net = require('node:net');
const { once } = require('node:events');
const path = require('node:path');
const { chromium } = require('playwright');

// Pick a free ephemeral port the same way Nifty_Option_Chain_Server.test.js
// does, so the script never collides with anything already listening.
async function getAvailablePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  listener.close();
  await once(listener, 'close');
  return port;
}

async function main() {
  const port = await getAvailablePort();
  const serverProcess = spawn(process.execPath, [path.join(__dirname, '..', 'Nifty_Option_Chain_Server.js')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe']
  });

  let serverStderr = '';
  serverProcess.stderr.on('data', chunk => { serverStderr += chunk; });

  const baseUrl = `http://127.0.0.1:${port}`;

  // Wait for server to become ready
  let ready = false;
  for (let i = 0; i < 50; i++) {
    if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) break;
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) { ready = true; break; }
    } catch (_) { }
    await new Promise(r => setTimeout(r, 100));
  }

  if (!ready) {
    serverProcess.kill();
    process.exitCode = 1;
    throw new Error(`Server failed to start on ${baseUrl}: ${serverStderr}`);
  }

  console.log(`Server started on ${baseUrl}`);
  const browser = await chromium.launch();

  // Always tear down the browser and the spawned server, whatever happens —
  // a timeout or throw must not leak a node.exe holding the port.
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

    const pagesToCheck = [
      { url: `${baseUrl}/`, label: 'V2 (/)' },
      { url: `${baseUrl}/classic`, label: 'Classic (/classic)' },
      { url: `${baseUrl}/ratio`, label: 'Ratio (/ratio)' },
      { url: `${baseUrl}/portfolio`, label: 'Portfolio (/portfolio)' },
      { url: `${baseUrl}/backtest`, label: 'Backtest (/backtest)' },
    ];

    let totalErrors = 0;

    for (const { url, label } of pagesToCheck) {
      const errors = [];
      page.on('pageerror', e => errors.push('pageerror: ' + e.message));
      page.on('console', msg => {
        if (msg.type() === 'error') errors.push('console: ' + msg.text());
      });

      console.log(`Checking ${label}...`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(2000);

      const title = await page.title();
      console.log(`  ✓ Title: "${title}"`);
      console.log(`  ✓ JS Errors: ${errors.length}`);
      if (errors.length) {
        console.log('    Errors:', errors);
        totalErrors += errors.length;
      }
    }

    console.log('\n=== LOCAL VERIFICATION SUMMARY ===');
    console.log(`Total JS Errors across pages: ${totalErrors}`);
    if (totalErrors > 0) process.exitCode = 1;
    else console.log('ALL LOCAL PAGES PASSED VERIFICATION WITH ZERO JS ERRORS!');
  } finally {
    await browser.close();
    serverProcess.kill();
  }
}

main().catch(err => {
  console.error('Verification failed:', err);
  process.exit(1);
});
