const fetch = require('node-fetch');
(async () => {
  try {
    const res = await fetch('http://127.0.0.1:8765/api/gemini/layout-review', {
      method: 'POST',
      headers: { 'Origin': 'http://127.0.0.1:8765', 'Content-Type': 'application/json' }
    });
    console.log('status:', res.status);
    const text = await res.text();
    console.log('length:', text.length);
    try {
      const j = JSON.parse(text);
      console.log('keys:', Object.keys(j).join(','));
      if (j.review) console.log('review preview:\n' + j.review.slice(0, 1200));
      else console.log('body preview:', text.slice(0, 800));
      require('fs').writeFileSync('scripts/gemini-review-latest.json', JSON.stringify(j, null, 2), 'utf8');
    } catch (e) {
      console.log('raw:', text.slice(0, 800));
    }
  } catch (e) {
    console.log('ERR', e.message);
  }
})();