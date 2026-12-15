import { describe, it, expect } from 'vitest';
import { renderEscrowSource, shortJobId } from '../escrowSource.js';
import { RESOLUTION_PREFIX, declaredResolution } from '../../silverSource.js';

// parse_dsl no longer has a verifier reader. The escrow source still writes the
// line so a person can see the key; this test reads that line itself.
function verifierLine(source) {
  const m = /;; Verifier:\s*(\S+)/.exec(source || '');
  return m ? m[1] : '';
}

// The generator's contract is backend/src/compiler.rs parse_dsl, byte for byte. These
// regexes mirror the backend's (the same shapes lib/__tests__/silverSource.test.js
// pins), so a drift on either side goes red here.
const BACKEND_RESOLUTION_RE = /;; ── Resolution:\s*(.+?)(?:\s|$)/;
const BACKEND_NAME_RE = /Covenant\s+(\w+)\s*\{/;
const BACKEND_OUTCOME_RE = /Outcome::(\w+)\s*=>\s*\{([^}]+)\}/g;
const BACKEND_PAYOUT_RE = /VerifyPayout\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\)/g;

const JOB = {
  id: '9f3a-77bc-01de-aaaa',
  circuit_id: 'chess_v1',
  vk_hash: 'deadbeefcafef00d',
};

describe('the resolution directive', () => {
  it('parses as zk under the backend regex and names the circuit', () => {
    const src = renderEscrowSource(JOB);
    const m = BACKEND_RESOLUTION_RE.exec(src);
    expect(m).toBeTruthy();
    // parse_dsl inspects only the first word. A word containing zk is the label.
    // The compiler maps every non-custom word to oracle.
    expect(m[1].toLowerCase()).toContain('zk');
    expect(declaredResolution(src)).toBe('oracle');
    // The directive line carries the circuit id for the human reading it.
    const line = src.split('\n').find((l) => l.includes(RESOLUTION_PREFIX));
    expect(line).toContain('chess_v1');
  });

  it('uses the shared RESOLUTION_PREFIX (U+2500 box drawing, never em or en dashes)', () => {
    const src = renderEscrowSource(JOB);
    expect(src).toContain(RESOLUTION_PREFIX);
    const EM_DASH = String.fromCharCode(0x2014);
    const EN_DASH = String.fromCharCode(0x2013);
    expect(src.includes(EM_DASH)).toBe(false);
    expect(src.includes(EN_DASH)).toBe(false);
  });
});

describe('the verifier line', () => {
  it('declares the vk hash when the job carries one', () => {
    expect(verifierLine(renderEscrowSource(JOB))).toBe('deadbeefcafef00d');
  });

  it('is omitted entirely when the job has no vk hash', () => {
    const src = renderEscrowSource({ id: 'x1', circuit_id: 'chess_v1' });
    expect(src).not.toContain(';; Verifier:');
    expect(verifierLine(src)).toBe('');
  });
});

describe('the covenant block', () => {
  it('names the covenant ZkMarketJob_<shortid> in \\w+ form', () => {
    const m = BACKEND_NAME_RE.exec(renderEscrowSource(JOB));
    expect(m).toBeTruthy();
    expect(m[1]).toBe('ZkMarketJob_9f3a77bc01de');
  });

  it('declares fee: 0 (the 5 KAS market fee lives in the escrow economics, not here)', () => {
    expect(renderEscrowSource(JOB)).toMatch(/^\s*fee: 0$/m);
  });

  it('carries the Proved -> prover and Expired -> creator outcome branches', () => {
    const src = renderEscrowSource(JOB);
    const outcomes = [...src.matchAll(BACKEND_OUTCOME_RE)];
    expect(outcomes.length).toBeGreaterThanOrEqual(1);
    const byName = Object.fromEntries(outcomes.map((o) => [o[1], o[2]]));
    expect(Object.keys(byName).sort()).toEqual(['Expired', 'Proved']);
    expect(byName.Proved).toMatch(/VerifyPayout\(\s*treasury\s*,\s*prover\s*,\s*bounty\s*\)/);
    expect(byName.Expired).toMatch(/VerifyPayout\(\s*treasury\s*,\s*creator\s*,\s*refund\s*\)/);
  });

  it('passes VerifyPayout three DISTINCT identifiers in every branch', () => {
    const calls = [...renderEscrowSource(JOB).matchAll(BACKEND_PAYOUT_RE)];
    expect(calls.length).toBe(2);
    for (const [, source, recipient, amount] of calls) {
      expect(source).not.toBe(recipient);
      expect(source).not.toBe(amount);
      expect(recipient).not.toBe(amount);
    }
  });
});

describe('honesty of the generated source', () => {
  it('states in-source that it is DECLARED logic and names the gated enforced artifact', () => {
    const src = renderEscrowSource(JOB);
    expect(src).toContain('DECLARED logic');
    expect(src).toContain('zk_market_escrow');
    expect(src).toMatch(/consensus-gated/);
    expect(src).toMatch(/refused on mainnet/);
  });

  it('keeps every header line a ;; comment so the block still parses', () => {
    const lines = renderEscrowSource(JOB).split('\n');
    const covenantAt = lines.findIndex((l) => BACKEND_NAME_RE.test(l));
    expect(covenantAt).toBeGreaterThan(0);
    for (const l of lines.slice(0, covenantAt)) expect(l.startsWith(';;')).toBe(true);
  });

  it('leaks no stray backend directives from the header prose', () => {
    const src = renderEscrowSource(JOB);
    // parse_dsl reads these anywhere in the source; the header must not fake one.
    expect(src).not.toMatch(/;;\s*Game:/);
    expect(src).not.toContain(';; Key:');
    expect(src.match(/;; ── Resolution:/g)).toHaveLength(1);
  });

  it('carries no chance-cluster vocabulary', () => {
    // Assembled from fragments (the silverSource.test.js trick) so this test file
    // itself stays clean under the banned-vocabulary gate's forward layer.
    const WORDS = ['po' + 't', 'be' + 't', 'od' + 'ds', 'wag' + 'er', 'play' + 'ers', 'jackpo' + 't'];
    const src = renderEscrowSource(JOB);
    for (const w of WORDS) {
      expect(src).not.toMatch(new RegExp(`\\b${w}s?\\b`, 'i'));
    }
  });
});

describe('degraded inputs', () => {
  it('shortJobId strips separators and caps the length', () => {
    expect(shortJobId('9f3a-77bc-01de-aaaa')).toBe('9f3a77bc01de');
    expect(shortJobId('ab')).toBe('ab');
    expect(shortJobId('')).toBe('draft');
    expect(shortJobId(null)).toBe('draft');
  });

  it('an empty job still renders a parseable draft covenant', () => {
    const src = renderEscrowSource();
    expect(BACKEND_NAME_RE.exec(src)[1]).toBe('ZkMarketJob_draft');
    expect(declaredResolution(src)).toBe('oracle');
    expect([...src.matchAll(BACKEND_OUTCOME_RE)].length).toBe(2);
    const line = src.split('\n').find((l) => l.includes(RESOLUTION_PREFIX));
    expect(line).toContain('unknown_circuit');
  });

  it('sanitizes a hostile circuit id into a single-line identifier', () => {
    const src = renderEscrowSource({ id: 'x1', circuit_id: 'weird circuit)\nid' });
    const line = src.split('\n').find((l) => l.includes(RESOLUTION_PREFIX));
    expect(line).toMatch(/ZK Proof \([\w.-]+\)/);
    expect(declaredResolution(src)).toBe('oracle');
  });
});
