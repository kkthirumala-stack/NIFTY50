import urllib.request
import json

headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json',
    'Referer': 'https://www.nseindia.com'
}

opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())

# 1. NSE India public API (equity quotes)
print('1. NSE Equity Quote API:')
try:
    req = urllib.request.Request('https://www.nseindia.com/api/quote-equity?symbol=NIFTY', headers=headers)
    with opener.open(req, timeout=10) as resp:
        print('   Status:', resp.status)
        raw = json.loads(resp.read().decode())
        print('   Spot:', raw.get('priceInfo', {}).get('lastPrice'))
except Exception as e:
    print('   Error:', e)

# 2. NSE India VIX
print('\n2. NSE India VIX API:')
try:
    req = urllib.request.Request('https://www.nseindia.com/api/india-vix', headers=headers)
    with opener.open(req, timeout=10) as resp:
        print('   Status:', resp.status)
        raw = json.loads(resp.read().decode())
        print('   VIX:', raw)
except Exception as e:
    print('   Error:', e)

# 3. NSE Chart data
print('\n3. NSE Chart API:')
try:
    req = urllib.request.Request('https://www.nseindia.com/api/chart-databyindex?index=NIFTY%2050', headers=headers)
    with opener.open(req, timeout=10) as resp:
        print('   Status:', resp.status)
        raw = json.loads(resp.read().decode())
        print('   Data keys:', list(raw.keys()))
except Exception as e:
    print('   Error:', e)

# 4. NSE Market Status
print('\n4. NSE Market Status:')
try:
    req = urllib.request.Request('https://www.nseindia.com/api/marketStatus', headers=headers)
    with opener.open(req, timeout=10) as resp:
        print('   Status:', resp.status)
        raw = json.loads(resp.read().decode())
        print('   Market state:', raw)
except Exception as e:
    print('   Error:', e)