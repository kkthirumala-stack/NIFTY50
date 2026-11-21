import json

with open('user_12leg_strategy.json', 'r') as f:
    data = json.load(f)

print('Strategy:', data['name'])
print('Spot ref:', data.get('underlierCurrentSpotValue'))
print('DTE ref:', data.get('daysToMaturityCalculated'))
print('Total legs:', len(data['legs']))
print()
for i, leg in enumerate(data['legs']):
    print('  Leg {}: {} {} {} x{} @ premium={} batch={}'.format(
        i+1, leg['action'], leg['type'], leg['strike'], leg['lots'], leg['premium'], leg['batch']))