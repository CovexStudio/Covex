import { pathToFileURL } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL;
  const bare = specifier.split('?')[0];
  const query = specifier.includes('?') ? specifier.slice(specifier.indexOf('?')) : '';
  if (query.includes('raw') && parent && (specifier.startsWith('.') || specifier.startsWith('/'))) {
    const parentPath = fileURLToPath(parent);
    const resolved = specifier.startsWith('/')
      ? bare
      : path.resolve(path.dirname(parentPath), bare);
    return {
      shortCircuit: true,
      url: pathToFileURL(resolved).href + '?raw',
      format: 'module',
    };
  }
  if (
    parent
    && (specifier.startsWith('.') || specifier.startsWith('/'))
    && !path.extname(bare)
  ) {
    const parentPath = fileURLToPath(parent);
    const base = specifier.startsWith('/')
      ? specifier
      : path.resolve(path.dirname(parentPath), specifier);
    for (const ext of ['.js', '.jsx', '.mjs']) {
      if (existsSync(base + ext)) {
        return nextResolve(pathToFileURL(base + ext).href, context);
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.includes('?raw')) {
    const file = url.slice(0, url.indexOf('?'));
    const text = readFileSync(fileURLToPath(file), 'utf8');
    return {
      format: 'module',
      shortCircuit: true,
      source: `export default ${JSON.stringify(text)};`,
    };
  }
  return nextLoad(url, context);
}
