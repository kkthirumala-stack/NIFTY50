import urllib.request
import json

headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json',
    'Referer': 'https://www.nseindia.com'
}

opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())

# Test various NSE endpoints
endpoints = [
    'https://www.nseindia.com/api/chart-databyindex?index=NIFTY%2050&indices=true',
    'https://www.nseindia.com/api/historical/cm/equity?symbol=NIFTY&series=[%22EQ%22]&from=01-11-2026&to=16-11-2026',
    'https://www.nseindia.com/api/historical/fo/cp?symbol=NIFTY&instrumentType=OPTIDX&expiryDate=17-Nov-2026&optionType=CE&strikePrice=25000',
    'https://www.nseindia.com/api/liveEquity-derivatives?index=nifty_50',
    'https://www.nseindia.com/api/market-data-pre-open?key=NIFTY',
    'https://www.nseindia.com/api/equity-stockIndices?index=NIFTY%2050',
]

for url in endpoints:
    print(f'\nTesting: {url}')
    try:
        req = urllib.request.Request(url, headers=headers)
        with opener.open(req, timeout=10) as resp:
            print(f'  Status: {resp.status}')
            raw = json.loads(resp.read().decode())
            print(f'  Keys: {list(raw.keys()) if isinstance(raw, dict) else type(raw)}')
            if isinstance(raw, dict) and 'data' in raw:
                print(f'  Data len: {len(raw["data"]) if isinstance(raw["data"], list) else "N/A"}')
    except Exception as e:
        print(f'  Error: {e}')