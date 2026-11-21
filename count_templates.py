with open('Nifty_Strategy_Builder.html', 'r', encoding='utf-8') as f:
    content = f.read()

# Count templates by finding 'name:' occurrences after templates = [
start = content.find('const templates = [')
if start >= 0:
    section = content[start:start+150000]
    count = section.count("name: '")
    print('Total templates:', count)
    
    # Extract template names
    import re
    names = re.findall(r"name: '([^']+)'", section)
    for i, name in enumerate(names):
        print(f'  {i+1}. {name}')