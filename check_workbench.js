const http = require('http');

const options = { 
  hostname: '127.0.0.1', 
  port: 8765, 
  path: '/workbench.html', 
  method: 'GET', 
  timeout: 5000 
};

const req = http.request(options, (res) => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    console.log('fetch:', data.includes('fetch('));
    console.log('XMLHttpRequest:', data.includes('XMLHttpRequest'));
    console.log('WebSocket:', data.includes('WebSocket'));
    console.log('nseindia:', data.includes('nseindia'));
    console.log('proxy:', data.includes('proxy'));
    const scripts = data.match(/<script[^>]*src=["']([^"']+)["']/g);
    console.log('Script src:', scripts);
    // Save full HTML for inspection
    require('fs').writeFileSync('workbench_dump.html', data);
    console.log('Saved to workbench_dump.html');
  });
});
req.on('error', (e) => console.log('Error:', e.message));
req.on('timeout', () => { req.destroy(); console.log('Timeout'); });
req.end();