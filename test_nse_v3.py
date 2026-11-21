import urllib.request
import json

headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json,text/plain,*/*',
    'Referer': 'https://www.nseindia.com/option-chain'
}
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())

print('Step 1: Get contract info for available expiries...')
try:
    req_ci = urllib.request.Request('https://www.nseindia.com/api/option-chain-contract-info?symbol=NIFTY', headers=headers)
    with opener.open(req_ci, timeout=10) as resp:
        raw = json.loads(resp.read().decode('utf-8'))
        expiries = raw.get('expiryDates', [])
        print(f'  Expiries: {expiries[:5]}')
        if expiries:
            first_expiry = expiries[0]
            print(f'  Using first expiry: {first_expiry}')
            
            print('Step 2: Calling v3 option chain with expiry...')
            url = f'https://www.nseindia.com/api/option-chain-v3?symbol=NIFTY&expiryDate={first_expiry}'
            req_v3 = urllib.request.Request(url, headers=headers)
            with opener.open(req_v3, timeout=15) as resp:
                print(f'  v3 with expiry status: {resp.status}')
                raw = json.loads(resp.read().decode('utf-8'))
                print(f'  Keys: {list(raw.keys())}')
                if 'records' in raw:
                    print(f'  Spot: {raw["records"].get("underlyingValue")}')
                    print(f'  Rows: {len(raw["records"].get("data", []))}')
except Exception as e:
    print(f'  Error: {e}')