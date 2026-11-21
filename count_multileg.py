with open('Nifty_Strategy_Builder.html', 'r', encoding='utf-8') as f:
    content = f.read()

import re
start = content.find('const templates = [')
if start >= 0:
    section = content[start:start+150000]
    names = re.findall(r"name: '([^']+)'", section)
    print('Total templates:', len(names))
    
    template_blocks = re.split(r"{[^}]*?name: ", section)[1:]
    for block in template_blocks:
        name_match = re.search(r"'([^']+)'", block)
        highpop = 'isHighPop: true' in block
        legs_match = re.search(r'legs:\s*\[([^\]]+)\]', block)
        legs_count = 0
        if legs_match:
            legs_content = legs_match.group(1)
            legs_count = legs_content.count('[')
        if highpop and legs_count >= 6:
            print('  HIGH-POP + Multi-Leg (>{} legs): {}'.format(legs_count, name_match.group(1) if name_match else '?'))