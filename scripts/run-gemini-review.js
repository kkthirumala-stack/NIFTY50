'use strict';
const fs = require('node:fs');
const path = require('node:path');
const fetch = require('node-fetch');

(async () => {
  const outPath = path.join(__dirname, 'gemini-review-latest.json');
  try {
    const res = await fetch('http://127.0.0.1:8765/api/gemini/layout-review', {
      method: 'POST',
      timeout: 180000,
      headers: { 'Origin': 'http://127.0.0.1:8765', 'Content-Type': 'application/json' }
    });
    console.log('status:', res.status);
    const text = await res.text();
    console.log('length:', text.length);
    if (!res.ok) {
      console.error('Gemini review failed (HTTP ' + res.status + '), keeping previous results file.');
      console.log('body preview:', text.slice(0, 800));
      process.exitCode = 1;
      return;
    }
    let j;
    try {
      j = JSON.parse(text);
    } catch (e) {
      console.error('Unparseable review response:', text.slice(0, 800));
      process.exitCode = 1;
      return;
    }
    console.log('keys:', Object.keys(j).join(','));
    if (j.review) console.log('review preview:\n' + j.review.slice(0, 1200));
    const tmpPath = outPath + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(j, null, 2), 'utf8');
    fs.renameSync(tmpPath, outPath);
    console.log('wrote', outPath);
  } catch (e) {
    console.error('ERR', e.message);
    process.exitCode = 1;
  }
})();
