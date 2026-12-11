const fetch = require('node-fetch');
fetch('http://127.0.0.1:8765/backtest_simulator.html')
  .then(r => r.text())
  .then(t => {
    console.log('mojibake E2 20AC count:', (t.match(/\u00E2\u20AC/g) || []).length);
    console.log('mojibake E2 F0 9F count:', (t.match(/\u00F0\u009F/g) || []).length);
    console.log('legit em-dash count:', (t.match(/\u2014/g) || []).length);
    console.log('legit rupee count:', (t.match(/\u20B9/g) || []).length);
    console.log('has Playback Controls:', t.includes('Playback Controls'));
    console.log('length:', t.length);
  })
  .catch(e => console.log('ERR', e.message));
