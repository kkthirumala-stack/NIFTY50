import json

# Check user_12leg_strategy.json
with open('user_12leg_strategy.json') as f:
    data = json.load(f)
print('=== user_12leg_strategy.json ===')
print('Name:', data.get('name'))
print('Spot:', data.get('underlierCurrentSpotValue'))
print('DTE:', data.get('daysToMaturityCalculated'))
print('Net Credit:', data.get('totalNetCreditHarvested'))
print('Legs:', len(data.get('legs', [])))
if data.get('legs'):
    print('First leg:', data['legs'][0])
    print('Last leg:', data['legs'][-1])

# Check launch_workbench.py fallback
print('\n=== launch_workbench.py FALLBACK_NSE ===')
FALLBACK_NSE = {
    'source': 'NSE Closing Snapshot (29-Dec-2026)',
    'spot': 25144.30,
    'quotes': {
        '25000_PE': 334.70, '24600_PE': 218.75, '24400_PE': 173.25,
        '23800_PE': 93.00,  '23300_PE': 58.00,  '22800_PE': 45.00,
        '25300_CE': 468.50, '25700_CE': 293.40, '25900_CE': 224.60,
        '26500_CE': 94.50,  '27000_CE': 47.45, '27500_CE': 25.50
    }
}
print('Source:', FALLBACK_NSE['source'])
print('Spot:', FALLBACK_NSE['spot'])
print('Quotes:', len(FALLBACK_NSE['quotes']), 'strikes')
print('PE strikes:', [k for k in FALLBACK_NSE['quotes'] if '_PE' in k])
print('CE strikes:', [k for k in FALLBACK_NSE['quotes'] if '_CE' in k])