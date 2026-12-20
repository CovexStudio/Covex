import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canonicalJson,
  normalizeTerminalConfigPayload,
  signCovenantOwnership,
  terminalConfigDigest,
} from '../ownership.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Studio publish content binding', () => {
  it('canonicalizes nested object keys while preserving array order', () => {
    expect(canonicalJson({ z: 1, a: { y: 2, x: [3, 1] } }))
      .toBe('{"a":{"x":[3,1],"y":2},"z":1}');
  });

  it('normalizes every editable field and treats omitted values as null', () => {
    const normalized = normalizeTerminalConfigPayload({ name: 'Page', theme: undefined });
    expect(normalized.name).toBe('Page');
    expect(normalized.theme).toBeNull();
    expect(normalized.puck_data).toBeNull();
    expect(Object.keys(normalized)).toHaveLength(14);
  });

  it('has a stable cross-language digest fixture and changes with content', async () => {
    const payload = {
      name: 'Page',
      fee_percent: 2,
      reusable: true,
      puck_data: { root: { props: { b: 2, a: 1 } }, content: [] },
    };
    expect(await terminalConfigDigest(payload))
      .toBe('391e74d374059f42e23aa864d009750481d52ae8be471a9b62ab625b19ab9e40');
    expect(await terminalConfigDigest({ ...payload, name: 'Changed' }))
      .not.toBe(await terminalConfigDigest(payload));
  });

  it('requests and signs the exact v2 revision and digest challenge', async () => {
    const payload = { name: 'Page', description: 'Description' };
    const digest = await terminalConfigDigest(payload);
    const nonce = 'nonce-1';
    const message = `covex-config-v2:abc:7:${digest}:${nonce}`;
    vi.stubGlobal('fetch', vi.fn(async (url) => ({
      ok: true,
      json: async () => ({ nonce, message, version: 2 }),
      url,
    })));
    const signMessage = vi.fn(async () => 'signature');

    const proof = await signCovenantOwnership('abc', 'kaspa:qtest', signMessage, {
      payload,
      expectedRevision: 7,
    });

    expect(fetch).toHaveBeenCalledWith(expect.stringContaining(
      `/terminal-config-challenge/abc?digest=${digest}&revision=7`,
    ), expect.objectContaining({ cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal) }));
    expect(signMessage).toHaveBeenCalledWith(message, null, expect.any(AbortSignal));
    expect(proof).toEqual({
      signer_address: 'kaspa:qtest',
      signature: 'signature',
      nonce,
      expected_revision: 7,
      content_digest: digest,
    });
  });

  it('refuses a server message that is not the requested content binding', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ nonce: 'n', message: 'covex-config:wrong:n' }),
    })));
    const signMessage = vi.fn();

    await expect(signCovenantOwnership('abc', 'kaspa:qtest', signMessage, {
      payload: { name: 'Page' },
      expectedRevision: 0,
    })).rejects.toThrow('invalid ownership challenge');
    expect(signMessage).not.toHaveBeenCalled();
  });
});
