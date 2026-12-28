import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  API_ENDPOINTS,
  COMPILE_SAMPLE,
  EXPERIMENTAL_PATHS,
  buildEndpointRequest,
  curlForEndpoint,
  fetchSnippetForEndpoint,
  originIsExact,
  PUBLIC_API_PATHS,
  requireUserReview,
  runDisabledReason,
} from '../developerApi.js';

const SANDBOX = JSON.parse(readFileSync(new URL('../../../../docs/developers/sandbox.json', import.meta.url), 'utf8'));

describe('developer API inventory', () => {
  it('lists public paths without wildcards and marks experimental endpoints', () => {
    expect(PUBLIC_API_PATHS).toContain('GET /openapi.json');
    expect(PUBLIC_API_PATHS.some((path) => path.includes('*'))).toBe(false);
    expect(EXPERIMENTAL_PATHS).toContain('GET /analytics');
  });

  it('rejects wildcard origins', () => {
    expect(originIsExact('https://covex.studio')).toBe(true);
    expect(originIsExact('*')).toBe(false);
    expect(originIsExact('https://*.studio')).toBe(false);
  });

  it('requires explicit user review for wallet actions', () => {
    expect(requireUserReview('kaspa_signMessage').requiresUserReview).toBe(true);
  });

  it('ships an offline sandbox fixture that does not relay spends', () => {
    expect(SANDBOX.network).toBe('mainnet');
    expect(SANDBOX.cors.some((origin) => origin.includes('*'))).toBe(false);
    expect(SANDBOX.examples['POST /broadcast'].refused).toBe(true);
    expect(EXPERIMENTAL_PATHS).toEqual(SANDBOX.experimental);
    expect(SANDBOX.walletReview.requiresUserReview).toBe(true);
  });

  it('gives every public path a try record and will not send a broadcast from the console', () => {
    expect(API_ENDPOINTS.map((item) => item.id)).toEqual([...PUBLIC_API_PATHS]);
    expect(new Set(API_ENDPOINTS.map((item) => item.id)).size).toBe(PUBLIC_API_PATHS.length);
    for (const id of EXPERIMENTAL_PATHS) {
      expect(API_ENDPOINTS.find((item) => item.id === id)?.experimental).toBe(true);
    }
    const status = API_ENDPOINTS.find((item) => item.id === 'GET /status');
    expect(buildEndpointRequest(status).path).toBe('/status');
    expect(curlForEndpoint(status)).toContain('/status');
    expect(fetchSnippetForEndpoint(status)).toContain('/status');
    const detail = API_ENDPOINTS.find((item) => item.id === 'GET /covenants/{covenant_id}');
    expect(buildEndpointRequest(detail, { covenant_id: 'abc' }).path).toBe('/covenants/abc');
    expect(runDisabledReason(detail, {})).toMatch(/covenant_id/);
    const broadcast = API_ENDPOINTS.find((item) => item.id === 'POST /broadcast');
    expect(runDisabledReason(broadcast)).toMatch(/will not broadcast/i);
    expect(COMPILE_SAMPLE).toContain('contract Signed()');
  });
});

describe('request examples and console output', () => {
  it('passes the compiler a JSON string containing the exact edited source', () => {
    const endpoint = API_ENDPOINTS.find(x => x.id === 'POST /compile');
    const source = 'contract Example() {\n  // "text"\n}';
    const example = fetchSnippetForEndpoint(endpoint, {}, { source });
    expect(example).toContain('body: '+JSON.stringify(JSON.stringify({source})));
    expect(fetchSnippetForEndpoint(endpoint, {}, {source:''})).toContain('body: '+JSON.stringify('{"source":""}'));
  });

  it('preserves multiple query parameters as one shell argument', () => {
    const endpoint = API_ENDPOINTS.find(x => x.id === 'GET /covenants');
    expect(curlForEndpoint(endpoint, { limit:3, offset:1, q:'A B' }, {origin:'https://example.invalid'}))
      .toBe("curl -sS 'https://example.invalid/covenants?limit=3&offset=1&q=A+B'");
  });

  it('formats the API response without changing number tokens', async () => {
    const { formatApiResponse } = await import('../developerApi.js');
    const wire = '{"balance":9007199254740993,"min":1e-8,"amount":3.0000000000000001,"zero":-0}';
    const result = formatApiResponse(wire);
    expect(result.replace(/\s/g,'')).toBe(wire);
    expect(formatApiResponse('Reply unavailable')).toBe('Reply unavailable');
  });
});
