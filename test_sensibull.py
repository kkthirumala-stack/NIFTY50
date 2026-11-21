import urllib.request

headers = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Referer': 'https://web.sensibull.com/'}
urls = [
    'https://api.sensibull.com/v1/option-chain?symbol=NIFTY',
    'https://web.sensibull.com/api/option-chain?symbol=NIFTY',
    'https://web.sensibull.com/api/v1/option-chain/NIFTY',
]
for url in urls:
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            print(url + ': ' + str(resp.status) + ' - ' + str(resp.headers.get('Content-Type')))
            content = resp.read().decode()[:500]
            print(content)
    except Exception as e:
        print(url + ': ' + str(e))