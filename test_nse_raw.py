import urllib.request
import json

headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json,text/plain,*/*',
    'Referer': 'https://www.nseindia.com/option-chain'
}
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())

expiry = '17-Nov-2026'
url = f'https://www.nseindia.com/api/option-chain-v3?symbol=NIFTY&expiryDate={expiry}'
req_v3 = urllib.request.Request(url, headers=headers)

print(f'URL: {url}')
with opener.open(req_v3, timeout=15) as resp:
    print(f'Status: {resp.status}')
    print(f'Headers: {dict(resp.headers)}')
    raw_bytes = resp.read()
    print(f'Raw length: {len(raw_bytes)}')
    print(f'Raw first 500: {raw_bytes[:500]}')
    try:
        raw = json.loads(raw_bytes.decode('utf-8'))
        print(f'Parsed: {raw}')
    except Exception as e:
        print(f'JSON parse error: {e}')