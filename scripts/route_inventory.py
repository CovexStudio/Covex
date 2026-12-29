"""Static service ownership inventory. A route declaration alone grants no permission."""
import re
from pathlib import Path

FUNCTION = re.compile(r'^(?:pub(?:\(\w+\))? )?(?:async )?fn (\w+)\b[\s\S]*?^\}', re.M)
ROUTE = re.compile(r'\.route\(\s*"([^"]+)"\s*,')
BINDING = re.compile(r'(?:^|\.)\s*(get|put|delete|patch|post|head|options|any)\(\s*([\w:]+)')
METHODS = {'post','put','patch','delete','any'}


def registrations(source):
    rows = []
    for match in FUNCTION.finditer(source):
        if not match[1].endswith(('routes', 'router')):
            continue
        chunk = re.sub(r'(?m)^\s*//[^\n]*', '', match[0])
        for route in ROUTE.finditer(chunk):
            depth = 1
            rest = chunk[route.end():]
            if not rest:
                raise ValueError('Missing handler for '+route[1])
            for i, char in enumerate(rest):
                depth += (char == '(') - (char == ')')
                if depth == 0:
                    break
            methods = BINDING.findall(rest[:i])
            if not methods or depth != 0:
                raise ValueError('Review unrecognized route '+route[1])
            rows.extend((route[1], method, handler, match[1]) for method, handler in methods)
    return rows


def api(root, files):
    root = Path(root)
    main = (root/'backend/src/main.rs').read_text()
    router = next(f[0] for f in FUNCTION.finditer(main) if f[1]=='app_router')
    mounts = set(re.findall(r'^\s*\.merge\(\s*(\w+)::(\w+)\(',router,re.M))
    rows = []
    for path in files:
        if not (path.startswith('backend/src/') and path.endswith('.rs')):
            continue
        module = Path(path).stem
        source = (root/path).read_text()
        functions = {f[1]:f[0] for f in FUNCTION.finditer(source)}
        for url,method,handler,fn in registrations(source):
            surface = 'unmounted'
            if module=='main' or (module,fn) in mounts:
                surface='api'
            elif module=='catalog' and 'catalog::routes()' in (root/'backend/src/explore_bundle.rs').read_text():
                surface='api'
            elif module=='console':
                surface='operator'
            body = functions.get(handler, '')
            retired = bool(re.search(r'if (?:crate::event_templates::)?RETIRE_CREATE\s*\{',body) and
                           'pub const RETIRE_CREATE: bool = true;' in (root/'backend/src/event_templates.rs').read_text())
            rows.append(dict(surface=surface, module=path, path=url, method=method.upper(),
                             handler=handler, retired_guard=retired,
                             test_isolated=method in METHODS or 'challenge' in url or surface!='api'))
    if '.nest("/dotk", crate::dotk_proxy::dotk_proxy_routes())' in router:
        for method in ('GET','HEAD'):
            rows.append(dict(surface='api',module='backend/src/dotk_proxy.rs',path='/dotk/*path',
                             method=method,handler='dotk_proxy',retired_guard=False,test_isolated=True))
    return sorted(rows,key=lambda x:(x['surface'],x['path'],x['method']))
