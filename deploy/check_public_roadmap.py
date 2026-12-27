"""Read-only public roadmap receipt for a verified release. No browser or wallet."""
import argparse
import datetime
import hashlib
import http.client
import json
from pathlib import Path
import re
import sys

import release_set as gate
from release_set import require


MIME = {'.js': ('text/javascript', 'application/javascript'), '.css': ('text/css',),
        '.xml': ('text/xml', 'application/xml'), '.png': ('image/png',),
        '.html': ('text/html',), '.json': ('application/json',)}


def route(name):
    return {'index.html':'/', 'roadmap/index.html':'/roadmap'}.get(name, '/'+name)


def paths(site, files):
    # Derive the content import and social card only from the verified local
    # shell. A response, error page or redirect cannot add any requests.
    names = gate.check_roadmap(site, files) | {'build-info.json', 'release.json'}
    for tag, attrs in gate.Shell(site/'roadmap/index.html').tags:
        if tag == 'script' and 'src' in attrs:
            url = attrs['src']
        elif tag == 'link' and attrs.get('rel') in ('modulepreload','stylesheet'):
            url = attrs['href']
        else:
            continue
        require(re.fullmatch(r'/(?:assets/[a-zA-Z0-9_-]+\.(?:js|css)|startup-recovery-v[0-9]+\.js)', url)
                and 'site'+url in files, 'Unexpected roadmap resource')
        names.add(url[1:])
    return ['roadmap/index.html', *sorted(names-{'roadmap/index.html'}), 'roadmap/index.html']


def fetch(path, mime, size):
    connection = http.client.HTTPSConnection('covex.studio', timeout=12)
    try:
        connection.request('GET', path, headers={'Cache-Control':'no-cache', 'Accept-Encoding':'identity'})
        response = connection.getresponse()
        require(response.status == 200, f'{path} HTTP {response.status}')
        kind = (response.getheader('content-type') or '').partition(';')[0].strip().lower()
        require(kind in mime and response.getheader('content-encoding') in (None, 'identity'),
                f'{path} unexpected content type or encoding')
        return response.read(size+1)
    finally:
        connection.close()


def observe(stage, manifest, digest):
    require(manifest.is_file() and not manifest.is_symlink(), 'Inventory unavailable')
    raw = manifest.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, 'Unreviewed inventory')
    selected = gate.parse(raw)
    require(gate.release(stage, selected['source']) == selected, 'Unexpected staged release')
    site = stage/'site'
    targets = paths(site, selected['files'])
    observed = {}
    started = datetime.datetime.now(datetime.timezone.utc).isoformat()
    for name in targets:
        uri = route(name)
        size = (site/name).stat().st_size
        data = fetch(uri, MIME[Path(name).suffix], size)
        received = hashlib.sha256(data).hexdigest()
        require(len(data) == size and received == selected['files']['site/'+name],
                f'{uri} different from reviewed release')
        observed[uri] = received
    return dict(url='https://covex.studio/roadmap', inventory=digest, source=selected['source'],
                files=observed, requests=len(targets), started=started,
                finished=datetime.datetime.now(datetime.timezone.utc).isoformat())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', type=Path, required=True)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--digest', required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(observe(args.stage, args.manifest, args.digest), sort_keys=True))
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException) as error:
        # Keep response bodies and local deployment details out of diagnostics.
        message = str(error) if type(error) is ValueError and str(error).startswith('/') else type(error).__name__
        sys.exit('Public roadmap comparison refused. '+message)
