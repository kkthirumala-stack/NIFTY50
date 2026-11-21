import urllib.request
import json

headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json,text/plain,*/*',
    'Referer': 'https://www.nseindia.com/option-chain'
}
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())

print('Step 1: Loading nseindia.com homepage...')
try:
    req_home = urllib.request.Request('https://www.nseindia.com', headers=headers)
    resp = opener.open(req_home, timeout=10)
    print(f'  Homepage status: {resp.status}')
except Exception as e:
    print(f'  Homepage error: {e}')

print('Step 2: Calling NSE API v1 (/api/option-chain-indices)...')
try:
    req_api = urllib.request.Request('https://www.nseindia.com/api/option-chain-indices?symbol=NIFTY', headers=headers)
    with opener.open(req_api, timeout=15) as resp:
        print(f'  API status: {resp.status}')
        raw = json.loads(resp.read().decode('utf-8'))
        print(f'  Spot: {raw["records"]["underlyingValue"]}')
        print(f'  Expiry dates: {raw["records"]["expiryDates"][:5]}')
        print(f'  Rows: {len(raw["records"]["data"])}')
except Exception as e:
    print(f'  API error: {e}')

print('Step 3: Trying v3 API (/api/option-chain-v3)...')
try:
    req_v3 = urllib.request.Request('https://www.nseindia.com/api/option-chain-v3?symbol=NIFTY', headers=headers)
    with opener.open(req_v3, timeout=15) as resp:
        print(f'  v3 status: {resp.status}')
        raw = json.loads(resp.read().decode('utf-8'))
        print(f'  Keys: {list(raw.keys())}')
except Exception as e:
    print(f'  v3 error: {e}')

print('Step 4: Trying contract info API...')
try:
    req_ci = urllib.request.Request('https://www.nseindia.com/api/option-chain-contract-info?symbol=NIFTY', headers=headers)
    with opener.open(req_ci, timeout=15) as resp:
        print(f'  Contract info status: {resp.status}')
        raw = json.loads(resp.read().decode('utf-8'))
        print(f'  Keys: {list(raw.keys())}')
        if 'expiryDates' in raw:
            print(f'  Expiry dates: {raw["expiryDates"][:5]}')
except Exception as e:
    print(f'  Contract info error: {e}')