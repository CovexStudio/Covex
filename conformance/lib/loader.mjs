// Resolve hooks so plain node can import the frontend's Vite-style modules
// (extensionless relative imports, JSON without an import attribute).
// Read-only: nothing here writes or rewrites a frontend file.
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    const relative = specifier.startsWith('.') || specifier.startsWith('/');
    if (relative && (err.code === 'ERR_MODULE_NOT_FOUND' || err.code === 'ERR_UNSUPPORTED_DIR_IMPORT')) {
      for (const ext of ['.js', '.mjs', '/index.js']) {
        try { return await next(specifier + ext, context); } catch { /* try the next one */ }
      }
    }
    throw err;
  }
}

export async function load(url, context, next) {
  if (url.endsWith('.json')) {
    return next(url, { ...context, importAttributes: { ...(context.importAttributes || {}), type: 'json' } });
  }
  return next(url, context);
}
