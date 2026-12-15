import { describe, it, expect } from 'vitest';
import { humanizeCovenantType, OPAQUE_TYPES } from '../covenantType.js';

describe('humanizeCovenantType', () => {
  it('reads opaque commitment ids as Script Commitment, never a claimed type', () => {
    for (const t of ['p2sh-commitment', 'p2sh', 'unknown', '', null, undefined]) {
      expect(humanizeCovenantType(t)).toBe('Script Commitment');
    }
  });

  it('maps deploy-record stems with parameters to their specific primitive label', () => {
    expect(humanizeCovenantType('timelock:110524301')).toBe('Time lock');
    expect(humanizeCovenantType('htlc:86400')).toBe('Secret or refund');
    expect(humanizeCovenantType('winner_bound:1')).toBe('Pay one key');
    expect(humanizeCovenantType('escrow_bound:40')).toBe('Two-key escrow');
    expect(humanizeCovenantType('binary_oracle_select')).toBe('Conditional outcome');
    expect(humanizeCovenantType('parimutuel_bid:40')).toBe('Ticket refund');
    expect(humanizeCovenantType('p2sh-keep')).toBe('Refreshing lock');
    expect(humanizeCovenantType('p2sh-whitelist')).toBe('Pay list');
    expect(humanizeCovenantType('deadman:110524301')).toBe('Owner or heir');
  });

  it('surfaces the multisig key count', () => {
    expect(humanizeCovenantType('multisig:3')).toBe('3-Key Multisig');
    expect(humanizeCovenantType('multisig')).toBe('Several keys');
  });

  it('labels archival protocol fallback types specifically', () => {
    expect(humanizeCovenantType('krc-20')).toBe('KRC-20 Token');
    expect(humanizeCovenantType('krc-721')).toBe('KRC-721 Collectible');
    expect(humanizeCovenantType('inscription')).toBe('Inscription');
    expect(humanizeCovenantType('kns')).toBe('KNS Name');
  });

  it('labels every per-template archival id, never Title Case mush', () => {
    // One assertion per template id the reclassify script can write
    // (deploy/reclassify-covenants.sh; lowercased index template names).
    const wanted = {
      'krc-20-deploy': 'KRC-20 Deploy',
      'krc-20-mint': 'KRC-20 Mint',
      'krc-20-transfer': 'KRC-20 Transfer',
      'krc-721-deploy': 'KRC-721 Deploy',
      'krc-721-mint': 'KRC-721 Mint',
      'krc-721-transfer': 'KRC-721 Transfer',
      'krc-721-list': 'KRC-721 Listing',
      'krc-721-send': 'KRC-721 Send',
      'krc-721-discount': 'KRC-721 Discount',
      'kns-create': 'KNS Registration',
      'kns-list': 'KNS Listing',
      'kns-transfer': 'KNS Transfer',
      'kns-send': 'KNS Send',
    };
    for (const [id, label] of Object.entries(wanted)) {
      expect(humanizeCovenantType(id)).toBe(label);
    }
  });

  it("resolves the deploy path's p2sh-<stem> spelling to the stem's label", () => {
    // covenant_builder.rs writes covenant_type 'p2sh-<kind>' on deploy inserts.
    expect(humanizeCovenantType('p2sh-singlesig')).toBe('Your key');
    expect(humanizeCovenantType('p2sh-timelock')).toBe('Time lock');
    expect(humanizeCovenantType('p2sh-rcsv')).toBe('Output age');
    expect(humanizeCovenantType('p2sh-relative_timelock')).toBe('Output age');
    expect(humanizeCovenantType('p2sh-oracle_escrow')).toBe('Resolver Escrow');
    expect(humanizeCovenantType('p2sh-multisig')).toBe('Several keys');
    // The opaque id must NEVER resolve through the stem path to something claimed.
    expect(humanizeCovenantType('p2sh-commitment')).toBe('Script Commitment');
  });

  it('falls back to Title Case for ids it has never seen', () => {
    expect(humanizeCovenantType('brand_new-thing')).toBe('Brand New Thing');
    // An unknown p2sh- stem keeps the full honest id rather than inventing a label.
    expect(humanizeCovenantType('p2sh-somethingnew')).toBe('P2sh Somethingnew');
  });

  it('every OPAQUE_TYPES member renders as Script Commitment', () => {
    for (const t of OPAQUE_TYPES) expect(humanizeCovenantType(t)).toBe('Script Commitment');
  });

  it('labels p2sh-silverscript as Compiled Contract instead of P2sh Silverscript (L1-G5)', () => {
    expect(humanizeCovenantType('p2sh-silverscript')).toBe('Compiled Contract');
    expect(humanizeCovenantType('silverscript')).toBe('Compiled Contract');
  });
});
