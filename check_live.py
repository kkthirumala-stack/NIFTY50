import urllib.request
import json

headers = {'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json'}
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())

print('=== LIVE DATA SOURCE STATUS ===\n')

# 1. Yahoo Finance NIFTY
print('1. Yahoo Finance (^NSEI):')
try:
    req = urllib.request.Request('https://query1.finance.yahoo.com/v8/finance/chart/^NSEI', headers=headers)
    with opener.open(req, timeout=10) as resp:
        raw = json.loads(resp.read().decode())
        meta = raw['chart']['result'][0]['meta']
        print('   LIVE - Spot:', meta['regularMarketPrice'], '| Prev:', meta['previousClose'], '| Currency:', meta['currency'])
except Exception as e:
    print('   ERROR:', e)

# 2. Yahoo Finance VIX
print('\n2. Yahoo Finance (^INDIAVIX):')
try:
    req = urllib.request.Request('https://query1.finance.yahoo.com/v8/finance/chart/^INDIAVIX', headers=headers)
    with opener.open(req, timeout=10) as resp:
        raw = json.loads(resp.read().decode())
        meta = raw['chart']['result'][0]['meta']
        print('   LIVE - VIX:', meta['regularMarketPrice'], '| Prev:', meta['previousClose'])
except Exception as e:
    print('   ERROR:', e)

# 3. NSE Market Status
print('\n3. NSE Market Status:')
try:
    req = urllib.request.Request('https://www.nseindia.com/api/marketStatus', headers=headers)
    with opener.open(req, timeout=10) as resp:
        raw = json.loads(resp.read().decode())
        mkt = raw['marketState'][0]
        print('   LIVE - Market:', mkt['marketStatus'], '| NIFTY:', mkt['last'], '| Time:', mkt['tradeDate'])
except Exception as e:
    print('   ERROR:', e)

# 4. NSE Chart Data
print('\n4. NSE Chart API:')
try:
    req = urllib.request.Request('https://www.nseindia.com/api/chart-databyindex?index=NIFTY%2050', headers=headers)
    with opener.open(req, timeout=10) as resp:
        raw = json.loads(resp.read().decode())
        gd = raw.get('grapthData', [])
        print('   Status:', resp.status, '| Graph points:', len(gd))
        if gd:
            print('   Last point:', gd[-1])
        else:
            print('   Empty data')
except Exception as e:
    print('   ERROR:', e)

# 5. NSE Option Chain (blocked)
print('\n5. NSE Option Chain (Indices):')
try:
    req = urllib.request.Request('https://www.nseindia.com/api/option-chain-indices?symbol=NIFTY', headers=headers)
    with opener.open(req, timeout=10) as resp:
        raw = json.loads(resp.read().decode())
        print('   Status:', resp.status)
        print('   Keys:', list(raw.keys()) if isinstance(raw, dict) else type(raw))
except Exception as e:
    print('   BLOCKED:', e)

# 6. NSE Option Chain v3 (blocked)
print('\n6. NSE Option Chain v3:')
try:
    req = urllib.request.Request('https://www.nseindia.com/api/option-chain-v3?type=Indices&symbol=NIFTY', headers=headers)
    with opener.open(req, timeout=10) as resp:
        raw = json.loads(resp.read().decode())
        print('   Status:', resp.status)
        print('   Keys:', list(raw.keys()) if isinstance(raw, dict) else type(raw))
except Exception as e:
    print('   BLOCKED:', e)