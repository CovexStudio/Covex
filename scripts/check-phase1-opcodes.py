"""Cross-check the Atlas against a local rusty-kaspa opcodes/mod.rs and export the matrix."""
from pathlib import Path
import json
import re
import sys

root = Path(__file__).resolve().parents[1]
rows = json.loads((root / 'docs/covenant-lab/covenant-atlas.json').read_text())['opcodes']['table']
palette = json.loads((root / 'frontend/src/lib/buildPaletteOpcodes.json').read_text())['rules']
source = Path(sys.argv[1]).read_text()
names = {int(code, 16): name for name, code in re.findall(
    r'opcode (?:\|\w+\| )?(Op\w+)<0x(\w+),', source)}
if sorted(names) != list(range(256)) or len(rows) != 256:
    raise SystemExit('Incomplete opcode table')
lines = ['Byte | Instruction | Kaspa behavior | Example silverc rule or raw script',
         '---|---|---|---']
for i, row in enumerate(rows):
    name = (row.get('covenant_era_overlay') or {}).get('name', row['name'])
    if row['byte'] != i or name != names[i]:
        raise SystemExit(f'0x{i:02x} mismatch between {name} and {names[i]}')
    if i in (0x80, 0x81, 0x8d, 0x8e, 0x98, 0x99):
        status = 'Disabled'
    elif i in (0x65, 0x66):
        status = 'Always illegal'
    elif i == 0xca or i >= 0xdb:
        status = 'Unassigned'
    elif i in (0x50, 0x62, 0x89, 0x8a, 0x6a):
        status = 'Fails if executed'
    else:
        status = 'Context dependent'
    admitted = status in ('Context dependent', 'Fails if executed')
    if admitted != row['engine_executable']:
        raise SystemExit(f'Check admission of {name}')
    rule = next((k for k, v in palette.items() if name in v['opcodes']), 'Raw script')
    lines.append(f'{i:02x} | {name} | {status} | {rule if admitted else "Refused"}')
print('\n'.join(lines))
