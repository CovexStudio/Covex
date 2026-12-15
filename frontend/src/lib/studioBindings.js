const TOKEN = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;
const TERMINAL_CLAIM = /\b(settled|resolved|closed|live|active|open)\b/i;

export function walkStudioStrings(data, visit) {
  const walk = (value, path) => {
    if (typeof value === 'string') visit(value, path);
    else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${path}[${index}]`));
    else if (value && typeof value === 'object') {
      Object.entries(value).forEach(([key, child]) => walk(child, path ? `${path}.${key}` : key));
    }
  };
  walk(data, '');
}

export function listStudioBindings(data) {
  const bindings = [];
  walkStudioStrings(data, (text, path) => {
    TOKEN.lastIndex = 0;
    let match;
    while ((match = TOKEN.exec(text))) {
      bindings.push({ path, token: match[1], raw: match[0] });
    }
  });
  return bindings;
}

export function listAuthoredClaims(data) {
  const claims = [];
  walkStudioStrings(data, (text, path) => {
    if (text.includes('{{')) return;
    if (TERMINAL_CLAIM.test(text)) claims.push({ path, text });
  });
  TOKEN.lastIndex = 0;
  return claims;
}

function liveValue(live, token) {
  return token.split('.').reduce((object, key) => (object == null ? undefined : object[key]), live);
}

export function validateStudioBindings(data, live, projection) {
  const bindings = listStudioBindings(data);
  const stale = bindings.filter((row) => {
    const value = liveValue(live, row.token);
    return value === undefined || value === null || value === '';
  }).map((row) => ({
    ...row,
    reason: `Binding {{${row.token}}} has no current live value.`,
  }));
  const machine = String(projection?.event_lifecycle || '');
  const authored = listAuthoredClaims(data).filter((row) => {
    if (machine === 'open' || machine === 'awaiting_resolution') {
      return /\b(settled|resolved|closed)\b/i.test(row.text);
    }
    return false;
  }).map((row) => ({
    ...row,
    reason: 'Creator text claims a closed state while the machine status is still live.',
  }));
  return {
    ok: stale.length === 0 && authored.length === 0,
    stale,
    authored,
    bindings,
  };
}

export function bindingClassName(text) {
  return /\{\{/.test(String(text || '')) ? 'studio-bound-data' : 'studio-authored-copy';
}

export function publishSignatureSummary({ covenantId, revision, digest }) {
  return [
    'This signature publishes one immutable page revision for this covenant.',
    `Covenant: ${covenantId}`,
    `Expected current revision: ${revision}`,
    digest ? `Content digest: ${digest}` : 'Content digest is bound by the wallet challenge.',
    'It does not move KAS, it does not sign a spend, and it does not change the redeem script.',
    'If the server revision moved, this publish is refused and the local draft stays on this device.',
  ].join(' ');
}

export const STUDIO_PREVIEW_SIZES = Object.freeze({
  desktop: { width: 1440, height: 900, label: 'Desktop 1440' },
  mobile: { width: 390, height: 844, label: 'Phone 390' },
});
