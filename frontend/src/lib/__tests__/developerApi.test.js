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
