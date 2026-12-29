// Inventory of the actual public API and wallet provider surface. CORS and
import { siteUrl } from './siteOrigin.js';
// hosted-wallet origins stay exact lists. This file does not register apps
// and does not widen origins.

export const LIVE_API_ORIGIN = siteUrl('/api');

export const API_GROUPS = Object.freeze([
  { id: 'index', label: 'Index' },
  { id: 'covenants', label: 'Covenants' },
  { id: 'address', label: 'Address' },
  { id: 'compile', label: 'Compile' },
  { id: 'write', label: 'Write' },
  { id: 'broadcast', label: 'Broadcast' },
  { id: 'reports', label: 'Reports' },
]);

// One signature, no constructor. Live POST /api/compile accepts this source.
export const COMPILE_SAMPLE = [
  'pragma silverscript ^0.1.0;',
  '',
  'contract Signed() {',
  '    entry spend(sig s, pubkey owner) {',
  '        require(checkSig(s, owner));',
  '    }',
  '}',
  '',
].join('\n');

function p(name, loc, extra = {}) {
  return Object.freeze({ name, in: loc, required: !!extra.required, label: extra.label || name, default: extra.default || '' });
}

export const API_ENDPOINTS = Object.freeze([
  {
    id: 'GET /status',
    method: 'GET',
    path: '/status',
    group: 'index',
    try: 'get',
    summary: 'Indexer status, networks, and the running commit.',
  },
  {
    id: 'GET /stats',
    method: 'GET',
    path: '/stats',
    group: 'index',
    try: 'get',
    summary: 'The summary shows tvl_kas at deployment and verified_balance_kas for checked mainnet balances after activation.',
  },
  {
    id: 'GET /tiers',
    method: 'GET',
    path: '/tiers',
    group: 'index',
    try: 'get',
    summary: 'Paid-tier names and prices as the backend serves them.',
  },
  {
    id: 'GET /openapi.json',
    method: 'GET',
    path: '/openapi.json',
    group: 'index',
    try: 'get',
    summary: 'The live OpenAPI document this inventory is checked against.',
  },
  {
    id: 'GET /covenants',
    method: 'GET',
    path: '/covenants',
    group: 'covenants',
    try: 'get',
    summary: 'Covenants by tier, then balance. Unchecked entries use their initial value for sorting.',
    params: [p('limit', 'query', { label: 'Limit', default: '5' }), p('offset', 'query', { label: 'Offset' }), p('q', 'query', { label: 'Search' })],
  },
  {
    id: 'GET /covenants/{covenant_id}',
    method: 'GET',
    path: '/covenants/{covenant_id}',
    group: 'covenants',
    try: 'get',
    summary: 'One covenant, including redeem hex and the hosted page config.',
    params: [p('covenant_id', 'path', { required: true, label: 'Covenant tx id' })],
  },
  {
    id: 'GET /events',
    method: 'GET',
    path: '/events',
    group: 'covenants',
    try: 'get',
    summary: 'Recent indexer events. Pass address to narrow to one creator.',
    params: [p('limit', 'query', { label: 'Limit', default: '10' }), p('address', 'query', { label: 'Creator address' })],
  },
  {
    id: 'GET /analytics',
    method: 'GET',
    path: '/analytics',
    group: 'covenants',
    try: 'get',
    experimental: true,
    summary: 'Creator or global analytics. Experimental: the shape may change.',
    params: [p('creator', 'query', { label: 'Creator address' })],
  },
  {
    id: 'GET /address/{addr}',
    method: 'GET',
    path: '/address/{addr}',
    group: 'address',
    try: 'get',
    summary: 'Public portfolio for a Kaspa address.',
    params: [p('addr', 'path', { required: true, label: 'Address' })],
  },
  {
    id: 'GET /address/{addr}/balance',
    method: 'GET',
    path: '/address/{addr}/balance',
    group: 'address',
    try: 'get',
    summary: 'Balance in sompi, read from this service node.',
    params: [p('addr', 'path', { required: true, label: 'Address' })],
  },
  {
    id: 'GET /address/{addr}/utxos',
    method: 'GET',
    path: '/address/{addr}/utxos',
    group: 'address',
    try: 'get',
    summary: 'Unspent outputs for a Kaspa address.',
    params: [p('addr', 'path', { required: true, label: 'Address' })],
  },
  {
    id: 'GET /address/balances',
    method: 'GET',
    path: '/address/balances',
    group: 'address',
    try: 'get',
    summary: 'Balances for up to 50 addresses in one node call. Absent means the node gave no answer, never zero.',
    params: [p('addresses', 'query', { required: true, label: 'Addresses, comma separated' })],
  },
  {
    id: 'GET /balance/{addr}',
    method: 'GET',
    path: '/balance/{addr}',
    group: 'address',
    try: 'get',
    summary: 'Alias of GET /address/{addr}/balance.',
    params: [p('addr', 'path', { required: true, label: 'Address' })],
  },
  {
    id: 'GET /resolve/{query}',
    method: 'GET',
    path: '/resolve/{query}',
    group: 'address',
    try: 'get',
    summary: 'Resolve a .kas name, a kaspa address, a tx id, or a keyword.',
    params: [p('query', 'path', { required: true, label: 'Query' })],
  },
  {
    id: 'GET /profile/{address}/names',
    method: 'GET',
    path: '/profile/{address}/names',
    group: 'address',
    try: 'get',
    summary: 'Self-chosen display name and attested .kas name for an address.',
    params: [p('address', 'path', { required: true, label: 'Address' })],
  },
  {
    id: 'POST /compile',
    method: 'POST',
    path: '/compile',
    group: 'compile',
    try: 'compile',
    experimental: true,
    summary: 'Compile SilverScript to redeem bytecode. Experimental: the response fields may grow.',
  },
  {
    id: 'GET /profile/name-challenge/{address}',
    method: 'GET',
    path: '/profile/name-challenge/{address}',
    group: 'write',
    try: 'get',
    summary: 'Enter a display name to set or leave it blank to clear the current name. This request only creates a one-use challenge.',
    params: [
      p('address', 'path', { required: true, label: 'Address' }),
      p('display_name', 'query', { label: 'New display name' }),
    ],
  },
  {
    id: 'POST /profile/display-name',
    method: 'POST',
    path: '/profile/display-name',
    group: 'write',
    try: 'signed',
    summary: 'Set or clear a display name. Needs the challenge signature from that address.',
  },
  {
    id: 'GET /profile/attest-challenge/{address}',
    method: 'GET',
    path: '/profile/attest-challenge/{address}',
    group: 'write',
    try: 'get',
    summary: 'Enter a .kas domain to claim or leave it blank to clear the current claim. This request only creates a one-use challenge.',
    params: [
      p('address', 'path', { required: true, label: 'Address' }),
      p('kas_domain', 'query', { label: 'New .kas domain' }),
    ],
  },
  {
    id: 'POST /profile/attested-name',
    method: 'POST',
    path: '/profile/attested-name',
    group: 'write',
    try: 'signed',
    summary: 'Claim or clear a .kas name. Needs the challenge signature from that address.',
  },
  {
    id: 'POST /broadcast',
    method: 'POST',
    path: '/broadcast',
    group: 'broadcast',
    try: 'broadcast',
    summary: 'Relay a transaction the client already signed. This page will not send one.',
  },
  {
    id: 'POST /csp-report',
    method: 'POST',
    path: '/csp-report',
    group: 'reports',
    try: 'none',
    summary: 'Browser Content-Security-Policy report sink. Not a product API.',
  },
  {
    id: 'GET /csp-reports/summary',
    method: 'GET',
    path: '/csp-reports/summary',
    group: 'reports',
    try: 'get',
    experimental: true,
    summary: 'CSP violations grouped by directive. Experimental.',
  },
]);

export const PUBLIC_API_PATHS = Object.freeze(API_ENDPOINTS.map((item) => item.id));

export const EXPERIMENTAL_PATHS = Object.freeze([
  'GET /analytics',
  'POST /compile',
  'GET /csp-reports/summary',
]);

export const AUTH_LAYERS = Object.freeze({
  transport: 'HTTPS to covex.studio. CORS is an exact origin list, never a wildcard.',
  authentication: 'A wallet signature over a server challenge proves control of one address.',
  organization: 'There is no organization role. A signature is not a tenant grant.',
  covenant: 'Spend permission is the redeem script. An API token cannot satisfy a covenant.',
});

// The inventory keeps its original identifiers across releases. Display
// only the actual JavaScript method of the injected Covex provider.
export const WALLET_ACTIONS = Object.freeze({
  kaspa_requestAccounts: { method:'requestAccounts', description:'Ask to connect this site or return accounts already shared with it.' },
  getReceiveAddress: { method:'getReceiveAddress', description:'Read the connected account’s receiving address. It can differ from the account address.' },
  kaspa_getBalance: { method:'getBalance', description:'Read the connected account’s balance. Keep sompi values as exact integers.' },
  kaspa_signMessage: { method:'signMessage', description:'Ask the user to review and sign a message. This does not transfer KAS.' },
  kaspa_sendTransaction: { method:'sendKaspa', description:'Request a payment in sompi. After approval the wallet can broadcast it.' },
  kaspa_signPskt: { method:'signPskt', description:'Request signatures for selected transaction inputs. Submission is a separate step.' },
});

export const WALLET_PROVIDER_METHODS = Object.freeze([
  'kaspa_requestAccounts',
  'kaspa_getBalance',
  'kaspa_signMessage',
  'kaspa_sendTransaction',
  'kaspa_signPskt',
  'getReceiveAddress',
]);

export function originIsExact(origin) {
  const value = String(origin || '');
  return value !== '*' && !value.includes('*') && /^https?:\/\/[^/\s]+$/.test(value);
}

export function requireUserReview(action) {
  return {
    action,
    requiresUserReview: true,
    copy: 'Every wallet action requested by an integration is shown for explicit review before signing.',
  };
}

export function endpointById(id) {
  return API_ENDPOINTS.find((item) => item.id === id) || null;
}

export function paramValue(param, values) {
  const typed = values && values[param.name] != null ? String(values[param.name]) : '';
  const trimmed = typed.trim();
  if (trimmed) return trimmed;
  return String(param.default || '');
}

export function buildEndpointRequest(endpoint, values = {}) {
  const missing = [];
  let path = String(endpoint.path || '');
  const params = Array.isArray(endpoint.params) ? endpoint.params : [];
  for (const param of params) {
    if (param.in !== 'path') continue;
    const value = paramValue(param, values);
    // A browser collapses dot segments even when percent-encoded. Keep
    // the placeholder in examples and block Run until the path is valid.
    if (!value || value === '.' || value === '..') {
      missing.push(param.name);
      continue;
    }
    path = path.split(`{${param.name}}`).join(encodeURIComponent(value));
  }
  const query = new URLSearchParams();
  for (const param of params) {
    if (param.in !== 'query') continue;
    const value = paramValue(param, values);
    if (!value) {
      if (param.required) missing.push(param.name);
      continue;
    }
    query.set(param.name, value);
  }
  const qs = query.toString();
  return {
    missing,
    path: qs ? `${path}?${qs}` : path,
  };
}

function shellSingleQuote(text) {
  return `'${String(text).split("'").join("'\\''")}'`;
}

export function fetchSnippetForEndpoint(endpoint, values = {}, extras = {}) {
  const origin = extras.origin || LIVE_API_ORIGIN;
  const req = buildEndpointRequest(endpoint, values);
  const url = `${origin}${req.path}`;
  if (endpoint.try === 'compile') {
    const body = JSON.stringify({ source: extras.source ?? COMPILE_SAMPLE });
    return `await fetch(${JSON.stringify(url)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(body)} })`;
  }
  if (endpoint.method === 'GET') return `await fetch(${JSON.stringify(url)})`;
  return `await fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(endpoint.method)} })`;
}

export function curlForEndpoint(endpoint, values = {}, extras = {}) {
  const origin = extras.origin || LIVE_API_ORIGIN;
  const req = buildEndpointRequest(endpoint, values);
  const url = shellSingleQuote(`${origin}${req.path}`);
  if (endpoint.try === 'compile') {
    const body = JSON.stringify({ source: extras.source ?? COMPILE_SAMPLE });
    return `curl -sS -H 'Content-Type: application/json' -d ${shellSingleQuote(body)} ${url}`;
  }
  if (endpoint.method === 'GET') return `curl -sS ${url}`;
  return `curl -sS -X ${endpoint.method} ${url}`;
}

// Display a response without reinterpreting financial integers as doubles.
// Older browsers without access to the original token get the wire text.
export function formatApiResponse(raw) {
  try {
    let preserve = true;
    const value = JSON.parse(raw, (key, item, context) => {
      if (typeof item !== 'number') return item;
      if (context?.source && typeof JSON.rawJSON === 'function') return JSON.rawJSON(context.source);
      preserve = false;
      return item;
    });
    return preserve ? JSON.stringify(value, null, 2) : raw;
  } catch {
    return raw;
  }
}

export function runDisabledReason(endpoint, values = {}, extras = {}) {
  if (!endpoint) return 'Pick a path.';
  if (endpoint.try === 'broadcast') return 'This page will not broadcast a signed transaction.';
  if (endpoint.try === 'signed') return 'Profile changes require a signature on the matching challenge and its one-use nonce.';
  if (endpoint.try === 'none') return 'Not a product call from this console.';
  if (endpoint.try === 'compile') {
    return String(extras.source || '').trim() ? '' : 'Paste SilverScript to compile.';
  }
  const req = buildEndpointRequest(endpoint, values);
  if (req.missing.length) {
    const invalid = req.missing.find(name => ['.', '..'].includes(String(values?.[name] ?? '').trim()));
    if (invalid) return `For ${invalid}, enter a value other than "." or "..".`;
    return `Fill ${req.missing.join(', ')}.`;
  }
  return '';
}
