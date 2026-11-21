with open('Nifty_Strategy_Builder.html', 'r', encoding='utf-8') as f:
    content = f.read()

checks = [
    ('Yahoo Finance option', 'yahoo_finance'),
    ('yahooFinanceConfig panel', 'yahooFinanceConfig'),
    ('connectYahooFinance function', 'function connectYahooFinance'),
    ('panelMap entry', "'yahoo_finance': 'yahooFinanceConfig'"),
    ('test case', "source === 'yahoo_finance'"),
    ('yahooSymbols input', 'yahooSymbols'),
]

for name, check in checks:
    found = check in content
    print(name + ':', 'FOUND' if found else 'MISSING')