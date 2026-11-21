import re

with open('Nifty_Strategy_Builder.html', 'r', encoding='utf-8') as f:
    content = f.read()

# Live prices from NSE (16-Nov-2026)
live_prices = {
    '22750 PE': 0.80, '23350 PE': 1.05, '23750 PE': 1.35, '24350 PE': 2.30, '24550 PE': 3.10, '25050 PE': 23.90,
    '25150 CE': 157.10, '25650 CE': 6.90, '25850 CE': 2.85, '26450 CE': 1.20, '26850 CE': 0.90, '27450 CE': 0.60,
    '25000 PE': 17.95, '24600 PE': 3.40, '24400 PE': 2.45, '23800 PE': 1.40, '23300 PE': 1.05, '22800 PE': 0.80,
    '25300 CE': 70.10, '25700 CE': 5.15, '25900 CE': 2.65, '26500 CE': 1.05, '27000 CE': 0.75, '27500 CE': 0.65,
    '25100 PE': 32.90, '24600 PE': 3.40, '24400 PE': 2.45, '23800 PE': 1.40, '23400 PE': 1.05, '22800 PE': 0.80,
    '25200 CE': 123.40, '25700 CE': 5.15, '25900 CE': 2.65, '26500 CE': 1.05, '26900 CE': 0.75, '27500 CE': 0.65,
    # Additional for workbench
    '25200 PE': 60.95,
}

# Workbench offset mapping to nearest live strikes
workbench_mapping = {
    'PE_-50_1': '25200 PE',
    'PE_-550_2': '24600 PE',
    'PE_-750_2': '24550 PE',
    'PE_-1350_6': '23800 PE',
    'PE_-1750_4': '23350 PE',
    'PE_-2350_1': '22800 PE',
    'CE_50_1': '25300 CE',
    'CE_550_2': '25850 CE',
    'CE_750_2': '25900 CE',
    'CE_1350_6': '26500 CE',
    'CE_1750_4': '27000 CE',
    'CE_2350_1': '27500 CE',
}

# Find and update the workbench legPrices block
pattern = r"legPrices:\s*\{[^}]*PE_-50_1[^}]+\}"
match = re.search(pattern, content)
if match:
    block = match.group(0)
    pairs = re.findall(r"'([^']+)':\s*([\d.]+)", block)
    updated = []
    for key, val in pairs:
        if key in workbench_mapping and workbench_mapping[key] in live_prices:
            new_val = live_prices[workbench_mapping[key]]
            updated.append("'{}': {}".format(key, new_val))
            print("  {} -> {} = {}".format(key, workbench_mapping[key], new_val))
        else:
            updated.append("'{}': {}".format(key, val))
            print("  {} -> NO MAP, keeping {}".format(key, val))
    new_block = "legPrices: { " + ", ".join(updated) + " }"
    content = content.replace(block, new_block)
    print("Updated workbench block")

with open('Nifty_Strategy_Builder.html', 'w', encoding='utf-8') as f:
    f.write(content)

print("Done")