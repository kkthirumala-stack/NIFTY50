const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');

const OUTPUT_DIR = path.join(__dirname, 'strategy-snapshots');
const HTML_FILE = 'http://localhost:8080/Nifty_Strategy_Builder.html';

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const templateNames = [
  'Bull Call Spread',
  'Buy Call',
  'Put Credit Spread',
  'Call Ratio Backspread',
  'Bear Put Spread',
  'Buy Put',
  'Call Credit Spread',
  'Put Ratio Backspread',
  'Short Straddle',
  'Long Straddle',
  'Short Strangle',
  'Long Strangle',
  'Iron Condor',
  'Iron Butterfly (Crown)',
  'Calendar Spread',
  'Option Strategy 01 (Base)',
  'Option Strategy 01 (Adjusted)',
  'Double Butterfly Ladder',
  'Double Butterfly (Adjusted)',
  'Iron Fly + Ratio Adjustment',
  'The Batman Strategy (FinTwit)',
  '2-SD Ultra-Wide Iron Condor',
  'Jade Lizard (Zero Upside Risk)',
  'Reverse Jade Lizard (No Downside Risk)',
  'Put Broken Wing Butterfly (BWB)',
  'Call Broken Wing Butterfly (BWB)',
  'Super Strangle (10-Delta Wings)',
  'Overnight Iron Fly (Bhat 2024)',
  'ATM Iron Fly Wide Wings (300pt)',
  'Conditional 1x2 Put Ratio (Vilkov)',
  'Post-Noon Short Put Only (Bhat)',
  'Long ATM Butterfly 0DTE (Low Cap)',
  'Monthly Put Write (0.94 Moneyness)',
  'VRP-Gated Short Strangle',
  'Deep ITM Long Call (Futures Sub)',
  'PUT SELL OI Anchored (Support Seller)',
  'CALL SELL OI Anchored (Resistance Seller)',
  'MAX PAIN Pin Strategy',
  'PCR Contrarian Strangle',
  'VIX Regime Iron Condor (AI-Gated)',
  'Gamma Scalping Long Straddle (Event)',
  'Put Ratio Backspread (Crash Hedge)',
  'Call Ratio Backspread (Melt-Up)',
  'Broken Wing Butterfly (Asymmetric)'
];

function sanitizeFilename(name) {
  return name.replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}

async function main() {
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-web-security']
  });
  
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  
  // Enable console logging from page
  page.on('console', msg => {
    if (msg.type() === 'error') console.log('PAGE ERROR:', msg.text());
  });
  
  page.on('pageerror', error => {
    console.log('PAGE EXCEPTION:', error.message);
  });

  console.log('Loading HTML file...');
  await page.goto(HTML_FILE, { waitUntil: 'networkidle0', timeout: 60000 });
  
  // Wait for the app to initialize
  await page.waitForFunction(() => window.renderAll !== undefined, { timeout: 30000 });
  console.log('App loaded, waiting for chain data...');
  
  // Wait a bit for initial chain fetch or just proceed
  await new Promise(r => setTimeout(r, 3000));
  
  // Try to fetch chain first
  try {
    await page.evaluate(() => {
      if (typeof fetchChain === 'function') fetchChain();
    });
    await new Promise(r => setTimeout(r, 5000));
  } catch (e) {
    console.log('Chain fetch failed, proceeding with mock data...');
  }

  for (const templateName of templateNames) {
    try {
      console.log(`\nCapturing: ${templateName}`);
      
      // Load the template
      await page.evaluate((name) => {
        if (typeof loadTemplate === 'function') loadTemplate(name);
      }, templateName);
      
      // Wait for render
      await new Promise(r => setTimeout(r, 1000));
      
      // Scroll to chart area
      await page.evaluate(() => {
        const chart = document.getElementById('payoffChart');
        if (chart) chart.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      await new Promise(r => setTimeout(r, 500));
      
      // Screenshot the chart canvas
      const chartCanvas = await page.$('#payoffChart');
      if (chartCanvas) {
        const filename = `${sanitizeFilename(templateName)}.png`;
        const filepath = path.join(OUTPUT_DIR, filename);
        await chartCanvas.screenshot({ path: filepath });
        console.log(`  Saved: ${filename}`);
      } else {
        // Fallback: screenshot the chart container
        const chartContainer = await page.$('.chart-container');
        if (chartContainer) {
          const filename = `${sanitizeFilename(templateName)}.png`;
          const filepath = path.join(OUTPUT_DIR, filename);
          await chartContainer.screenshot({ path: filepath });
          console.log(`  Saved (container): ${filename}`);
        } else {
          console.log(`  No chart element found`);
        }
      }
      
    } catch (error) {
      console.error(`  Error capturing ${templateName}:`, error.message);
    }
  }
  
  await browser.close();
  console.log('\nAll snapshots generated in:', OUTPUT_DIR);
}

main().catch(console.error);