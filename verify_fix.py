with open('Nifty_Strategy_Builder.html', 'r', encoding='utf-8') as f:
    content = f.read()

checks = [
    ('generateSimulatedExpiries', 'function generateSimulatedExpiries'),
    ('fallback in fetchChain', "state.chainSource = 'simulated'"),
    ('populateExpiries call', 'populateExpiries(simulatedExpiries)'),
    ('simulateChainForExpiry', 'simulateChainForExpiry('),
    ('formatExpiryDate', 'function formatExpiryDate'),
]

for name, check in checks:
    found = check in content
    print(name + ':', 'FOUND' if found else 'MISSING')