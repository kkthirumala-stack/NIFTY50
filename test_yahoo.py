import urllib.request
import json

headers = {'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json'}
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())

for symbol in ['^NSEI', '^INDIAVIX']:
    url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + symbol
    req = urllib.request.Request(url, headers=headers)
    with opener.open(req, timeout=10) as resp:
        raw = json.loads(resp.read().decode())
        chart = raw['chart']['result'][0]
        meta = chart['meta']
        print(symbol + ':', meta.get('regularMarketPrice'), '(prev:', meta.get('previousClose') + ')')