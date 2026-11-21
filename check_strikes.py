import urllib.request
import json

headers = {'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json'}
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
req = urllib.request.Request('http://127.0.0.1:8765/api/option-chain?symbol=NIFTY', headers=headers)
with opener.open(req, timeout=5) as resp:
    raw = json.loads(resp.read().decode())
    data = raw['records']['data']
    user_strikes = [22750, 23350, 23750, 24350, 24550, 25050, 25150, 25650, 25850, 26450, 26850, 27450]
    for row in data:
        if row['strikePrice'] in user_strikes:
            ce = row.get('CE', {})
            pe = row.get('PE', {})
            print('Strike', row['strikePrice'], ': CE=', ce.get('lastPrice'), ', PE=', pe.get('lastPrice'))