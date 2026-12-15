import { describe, it, expect } from 'vitest';
import { explorerBase, explorerTxUrl, explorerAddressUrl } from '../explorer.js';

// MAINNET ONLY (owner directive 2026-08-10): one network, one explorer. A testnet id no
// longer routes anywhere of its own - it takes the mainnet fallback like every unknown id.
describe('explorer URLs', () => {
  it('routes every mainnet id to the one explorer, and testnet ids get no explorer of their own', () => {
    expect(explorerBase('mainnet')).toBe('https://explorer.kaspa.org');
    expect(explorerBase('mainnet-1')).toBe('https://explorer.kaspa.org');
    expect(explorerBase('testnet-10')).toBe('https://explorer.kaspa.org');
    expect(explorerBase('testnet-12')).toBe('https://explorer.kaspa.org');
  });

  it('falls back to mainnet for an unknown or missing network', () => {
    expect(explorerBase('bogus-net')).toBe('https://explorer.kaspa.org');
    expect(explorerBase(undefined)).toBe('https://explorer.kaspa.org');
  });

  it('strips the :0 outpoint suffix from a Covex tx id before linking', () => {
    expect(explorerTxUrl('deadbeef:0', 'mainnet')).toBe('https://explorer.kaspa.org/txs/deadbeef');
    expect(explorerTxUrl('abc123', 'testnet-12')).toBe('https://explorer.kaspa.org/txs/abc123');
  });

  it('builds address URLs on the one explorer and encodes the address', () => {
    expect(explorerAddressUrl('kaspa:abc', 'mainnet')).toBe('https://explorer.kaspa.org/addresses/kaspa%3Aabc');
    expect(explorerAddressUrl('kaspa:abc', 'testnet-10')).toBe('https://explorer.kaspa.org/addresses/kaspa%3Aabc');
  });
});
