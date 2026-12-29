import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../Developers.jsx', import.meta.url)), 'utf8');
const APP = readFileSync(fileURLToPath(new URL('../../App.jsx', import.meta.url)), 'utf8');

describe('developer API page', () => {
  it('is a public Learn route that reuses the inventory module', () => {
    expect(APP).toContain("'/developers': () => import('./pages/Developers')");
    expect(APP).toContain('path="/developers"');
    expect(readFileSync(fileURLToPath(new URL('../../components/LearnMenu.jsx', import.meta.url)), 'utf8')).toContain("['Developer API', '/developers']");
    expect(SRC).toContain("from '../lib/developerApi.js'");
    expect(SRC).toContain('PUBLIC_API_PATHS');
    expect(SRC).toContain('EXPERIMENTAL_PATHS');
    expect(SRC).toContain('WALLET_PROVIDER_METHODS');
    expect(SRC).toContain('AUTH_LAYERS');
    expect(SRC).toContain("apiUrl('/openapi.json')");
    expect(SRC).not.toContain('\u2014');
    expect(SRC).not.toContain('\u2013');
    expect(SRC).not.toContain('*');
  });

  it('paints one title word in Kaspa green and runs requests from the page', () => {
    expect(SRC).toContain('text-kaspa-green');
    expect(SRC).toContain('titleClass="text-white light:text-slate-900"');
    expect(SRC).toContain('>API</span>');
    expect(SRC).toContain('api-path api-path-on');
    expect(SRC).toContain('className={on ? \'api-path api-path-on\' : \'api-path\'}');
    expect(SRC).not.toContain('cvx-chip');
    expect(SRC).not.toContain('border-t border-white/10');
    expect(SRC).toContain('data-title-plain="1"');
    expect(SRC).toContain('scrim={false}');
    expect(SRC).toContain('data-api-console');
    expect(SRC).toContain('data-api-run');
    expect(SRC).toContain('fetchSnippetForEndpoint');
    expect(SRC).toContain("if (!reason && next.method === 'GET') run(next, values, source)");
    expect(SRC).toMatch(/this page never broadcasts a transaction/i);
  });

  it('first-paint status run does not steal the title under the header', () => {
    expect(SRC).toContain('run(endpoint, nextValues, nextSource, { follow } = {})');
    expect(SRC).toContain('if (follow)');
    expect(SRC).toContain("run(status, {}, source)");
    expect(SRC).toContain('run(selected, values, source, { follow: true })');
    expect(SRC).not.toContain('run(status, {}, source, { follow: true })');
  });
});

describe('wallet calls in the developer reference',()=>{
  it('documents callable extension methods without an unavailable external SDK',async()=>{
    expect(SRC).not.toContain('wallet.covex.studio/sdk.js');
    expect(SRC).not.toContain('installCovexWallet');
    expect(SRC).toContain('window.covex');
    const {WALLET_ACTIONS,WALLET_PROVIDER_METHODS}=await import('../../lib/developerApi.js');
    const {createCovexProvider}=await import('../../wallet/ext/providerShape.js');
    const extension=createCovexProvider(()=>{throw Error('Documentation must never invoke a wallet');});
    expect(Object.keys(WALLET_ACTIONS).sort()).toEqual([...WALLET_PROVIDER_METHODS].sort());
    expect(WALLET_PROVIDER_METHODS.map(key=>WALLET_ACTIONS[key].method)).toEqual([
      'requestAccounts','getBalance','signMessage','sendKaspa','signPskt','getReceiveAddress',
    ]);
    for(const {method,description} of Object.values(WALLET_ACTIONS)){
      expect(typeof extension[method]).toBe('function');
      expect(description.length).toBeGreaterThan(20);
    }
    expect(SRC).toContain('WALLET_ACTIONS');
  });
});
