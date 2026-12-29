"""Print the tracked product inventory. Does not read credentials or environment files."""
from pathlib import Path
import json
import re
import subprocess
from route_inventory import api

root = Path(__file__).resolve().parents[1]
def paths(folder):
    return subprocess.check_output(['git', 'ls-files', '-z'], cwd=folder).decode().rstrip('\0').split('\0')
tracked = paths(root)
wallet = paths(root.parent / 'Covex-Wallet')
def read(path):
    return (root / path).read_text()
routes=[]
for row in read('frontend/src/App.jsx').splitlines():
    route=re.search(r'<Route\s+path="([^"]+)"',row)
    if not route:
        continue
    dest=re.search(r'<Navigate to="([^"]+)"',row)
    routes.append(dict(path=route[1], components=re.findall(r'<([A-Z][A-Za-z0-9]+)',row)[1:],
        redirect=dest[1] if dest else None, development='import.meta.env.DEV' in row))
backend={}
for p in tracked:
    if p.startswith('backend/src/') and p.endswith('.rs'):
        registered=re.findall(r'\.route\(\s*"([^"]+)"',read(p))
        if registered:
            backend[p]=sorted(set(registered))
catalog=json.loads(read('shared/templates-catalog.json'))
if isinstance(catalog,dict):
    catalog=catalog.get('templates',[])
def starts(prefix,ext):
    return [p for p in tracked if p.startswith(prefix) and p.endswith(ext) and '__tests__' not in p]
items=dict(routes=routes, service_handlers=api(root,tracked), backend_route_literals=backend,
    pages=starts('frontend/src/pages/','.jsx'),components=starts('frontend/src/components/','.jsx'),
    event_sites=starts('frontend/src/sites/','.jsx'),
    contract_sources=starts('',('.sil','.silver')), templates=[row.get('id',row.get('name')) for row in catalog if isinstance(row,dict)],
    wallet=[p for p in wallet if p.endswith(('.js','.mjs','.html','.css')) and '__tests__' not in p])
print(json.dumps(items,indent=2))
