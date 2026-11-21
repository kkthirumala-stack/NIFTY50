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
}

# Update all legPrices blocks
def update_legprices(match):
    block = match.group(0)
    # Extract key-value pairs
    pairs = re.findall(r"'([^']+)':\s*([\d.]+)", block)
    updated = []
    for key, val in pairs:
        if key in live_prices:
            updated.append("'{}': {}".format(key, live_prices[key]))
        else:
            updated.append("'{}': {}".format(key, val))
    # Reconstruct
    new_block = "legPrices: { " + ", ".join(updated) + " }"
    return new_block

# Find and replace legPrices blocks
pattern = r"legPrices:\s*\{[^}]+\}"
new_content = re.sub(pattern, update_legprices, content)

with open('Nifty_Strategy_Builder.html', 'w', encoding='utf-8') as f:
    f.write(new_content)

print("Updated legPrices with live NSE data")
print("Keys updated:", len(live_prices))