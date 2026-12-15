// signingRequest.test.js - gates for the I8 portable signing-request container
// (multi-party plan I8: kill co-signer blind-signing).
//
// The container is a self-contained JSON document a coordinator hands a remote
// co-signer. It carries EVERYTHING the co-signer's browser needs to independently
// reconstruct and verify the spend before signing: the redeem script (quorum
// truth), the exact tx parameters (outpoint, amount, destination, fee, lockTime,
// sequence, sig-op count), the claimed sighash, and the member set. The verifier
// (parseSigningRequest) is fail-closed at every layer:
//
//   layer 0 - malformed/truncated JSON, wrong type            -> refused
//   layer 1 - unknown/missing version                          -> refused
//   layer 2 - content hash (blake2b-256 over canonical fields) -> truncation or
//             naive tampering refused BEFORE any value is surfaced
//   layer 3 - semantic cross-checks: quorum == the redeem script's own m-of-n,
//             destination prefix == network, output == amount - fee,
//             sig_op_count == total
//   layer 4 - the claimed sighash MUST equal the locally recomputed
//             calcSpendSighashHex over the container's own tx parameters -
//             a "consistent" container that lies about what is being signed
//             (tampered destination/amount/fee/lockTime with a rehashed
//             content_hash) dies here.
//
// The signed response is validated the same way (version, shape, binding to the
// request's sighash + content hash) and the normalized entries round-trip into
// the EXISTING collectQuorum validator (I2), which re-verifies every signature.
//
// All of this went red before lib/multiparty/signingRequest.js existed.

import { describe, it, expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '../../redeemer/covenantRedeemer';
import { calcSpendSighashHex, spendPlanSighashHex } from '../../redeemer/spendSighash';
import { collectQuorum } from '../multisigSpend';
import {
  SIGNING_REQUEST_VERSION,
  buildSigningRequest,
  encodeSigningRequest,
  parseSigningRequest,
  requestContentHash,
  signingRequestFromSpendPlan,
  describeSigningRequest,
  buildSignedResponse,
  normalizeCosigEntries,
} from '../signingRequest';

// ---- fixed vectors (same conventions as multisigSpend.test.js) ----
const PRIV1 = '11'.repeat(32);
const PRIV2 = '22'.repeat(32);
const PRIV3 = '33'.repeat(32);
const PRIV4 = '44'.repeat(32); // NOT a member
const PK1 = bytesToHex(schnorr.getPublicKey(PRIV1));
const PK2 = bytesToHex(schnorr.getPublicKey(PRIV2));
const PK3 = bytesToHex(schnorr.getPublicKey(PRIV3));
const REDEEM_2OF3 = '52' + [PK1, PK2, PK3].map((p) => '20' + p).join('') + '53ae';

const TXID = '9'.repeat(64);
// Ground-truth address vectors captured from kaspa-wasm (see kaspaAddress.test.js).
const DEST = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const DEST2 = 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva';
const DEST_MAINNET = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
// A REAL kaspatest encoding, kept as the wrong-network probe: the app is mainnet-only.
const DEST_WRONG_NET = 'kaspatest:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes5z8rkmpd';

const baseParams = (overrides = {}) => ({
  network: 'mainnet',
  transactionId: TXID,
  index: 0,
  amountSompi: 300000000,
  redeemHex: REDEEM_2OF3,
  destination: DEST,
  feeSompi: 2000,
  lockTime: 0,
  sequence: 0,
  ...overrides,
});

const expectedSighash = () => calcSpendSighashHex({
  transactionId: TXID,
  index: 0,
  amountSompi: 300000000n,
  redeemHex: REDEEM_2OF3,
  destAddr: DEST,
  outputValueSompi: 299998000n,
  lockTime: 0,
  sequence: 0,
  sigOpCount: 3,
});

// Tamper helper: clone the container, mutate it, optionally recompute the content
// hash the way a sophisticated attacker would, and re-serialize.
const tampered = (req, mutate, { rehash = false } = {}) => {
  const t = JSON.parse(JSON.stringify(req));
  mutate(t);
  if (rehash) t.content_hash = requestContentHash(t);
  return JSON.stringify(t);
};

describe('buildSigningRequest: the container carries everything, verified at build time', () => {
  it('builds a v1 container whose sighash equals the independent calcSpendSighashHex', () => {
    const req = buildSigningRequest(baseParams());
    expect(req.covex_signing_request).toBe(SIGNING_REQUEST_VERSION);
    expect(req.covex_signing_request).toBe(1);
    expect(req.sighash_hex).toBe(expectedSighash());
  });

  it('reads the quorum from the redeem script itself (2-of-3, members in script order)', () => {
    const req = buildSigningRequest(baseParams());
    expect(req.quorum.required).toBe(2);
    expect(req.quorum.total).toBe(3);
    expect(req.quorum.members).toEqual([PK1, PK2, PK3]);
    expect(req.sig_op_count).toBe(3);
  });

  it('carries the exact tx parameters as u64-safe decimal strings', () => {
    const req = buildSigningRequest(baseParams());
    expect(req.network).toBe('mainnet');
    expect(req.kind).toBe('multisig');
    expect(req.redeem_script_hex).toBe(REDEEM_2OF3);
    expect(req.transaction_id).toBe(TXID);
    expect(req.index).toBe(0);
    expect(req.amount_sompi).toBe('300000000');
    expect(req.destination).toBe(DEST);
    expect(req.fee_sompi).toBe('2000');
    expect(req.output_amount_sompi).toBe('299998000'); // amount - fee, derived
    expect(req.lock_time).toBe('0');
    expect(req.sequence).toBe('0');
    expect(req.content_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a non-multisig redeem script (v1 scope is the multisig container)', () => {
    expect(() => buildSigningRequest(baseParams({ redeemHex: '20' + PK1 + 'ac' }))).toThrow(/multisig/i);
  });

  it('refuses a fee that consumes the whole input (no zero/negative output)', () => {
    expect(() => buildSigningRequest(baseParams({ feeSompi: 300000000 }))).toThrow(/fee|output/i);
    expect(() => buildSigningRequest(baseParams({ feeSompi: 300000001 }))).toThrow(/fee|output/i);
  });

  it('refuses a destination on the wrong network', () => {
    expect(() => buildSigningRequest(baseParams({ destination: DEST_WRONG_NET }))).toThrow(/network|prefix|mainnet/i);
  });
});

describe('round-trip: generate -> encode -> parse -> verify', () => {
  it('parse(encode(build(...))) returns the identical container', () => {
    const req = buildSigningRequest(baseParams());
    const back = parseSigningRequest(encodeSigningRequest(req));
    expect(back).toEqual(req);
  });

  it('the parsed sighash is the one a co-signature must verify against (schnorr round-trip)', () => {
    const req = parseSigningRequest(encodeSigningRequest(buildSigningRequest(baseParams())));
    const sig = bytesToHex(schnorr.sign(req.sighash_hex, PRIV2));
    expect(schnorr.verify(sig, req.sighash_hex, PK2)).toBe(true);
  });

  it('a mainnet container round-trips too (the verifier is network-agnostic, the UI warns)', () => {
    const req = buildSigningRequest(baseParams({ network: 'mainnet', destination: DEST_MAINNET }));
    expect(parseSigningRequest(encodeSigningRequest(req))).toEqual(req);
  });
});

describe('layer 0/1: malformed, truncated, wrong-type and unknown-version containers are refused', () => {
  const json = () => encodeSigningRequest(buildSigningRequest(baseParams()));

  it('refuses non-JSON text', () => {
    expect(() => parseSigningRequest('not json at all')).toThrow(/JSON|read/i);
  });

  it('refuses truncated JSON (fell off the end of a paste)', () => {
    expect(() => parseSigningRequest(json().slice(0, json().length - 30))).toThrow();
  });

  it('refuses JSON that is not an object (null, array, string)', () => {
    expect(() => parseSigningRequest('null')).toThrow();
    expect(() => parseSigningRequest('[1,2]')).toThrow();
    expect(() => parseSigningRequest('"hello"')).toThrow();
  });

  it('refuses an unknown version, fail-closed, even if everything else is intact', () => {
    const req = buildSigningRequest(baseParams());
    expect(() => parseSigningRequest(tampered(req, (t) => { t.covex_signing_request = 2; }, { rehash: true })))
      .toThrow(/version/i);
    expect(() => parseSigningRequest(tampered(req, (t) => { t.covex_signing_request = 0; })))
      .toThrow(/version|signing request/i);
  });

  it('refuses a document with no version marker at all', () => {
    const req = buildSigningRequest(baseParams());
    expect(() => parseSigningRequest(tampered(req, (t) => { delete t.covex_signing_request; })))
      .toThrow(/signing request|version/i);
  });

  it('refuses a container missing required fields', () => {
    const req = buildSigningRequest(baseParams());
    for (const field of ['redeem_script_hex', 'transaction_id', 'amount_sompi', 'destination', 'fee_sompi', 'sighash_hex', 'quorum', 'content_hash']) {
      expect(() => parseSigningRequest(tampered(req, (t) => { delete t[field]; }))).toThrow();
    }
  });

  it('refuses a non-multisig kind (v1 scope)', () => {
    const req = buildSigningRequest(baseParams());
    expect(() => parseSigningRequest(tampered(req, (t) => { t.kind = 'htlc'; }, { rehash: true })))
      .toThrow(/multisig|kind/i);
  });
});

describe('layer 2: the content hash catches naive tampering and truncation BEFORE values render', () => {
  const req = () => buildSigningRequest(baseParams());

  it('a tampered destination without a rehash dies on the content hash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.destination = DEST2; })))
      .toThrow(/hash|tamper|truncat/i);
  });

  it('a tampered amount without a rehash dies on the content hash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.amount_sompi = '299000000'; })))
      .toThrow(/hash|tamper|truncat/i);
  });

  it('a tampered claimed sighash without a rehash dies on the content hash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.sighash_hex = 'ab'.repeat(32); })))
      .toThrow(/hash|tamper|truncat/i);
  });

  it('a tampered member list without a rehash dies on the content hash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.quorum.members.reverse(); })))
      .toThrow(/hash|tamper|truncat/i);
  });
});

describe('layer 3/4: a REHASHED (internally consistent) tamper still cannot lie about the spend', () => {
  const req = () => buildSigningRequest(baseParams());

  it('tampered destination + rehash -> refused: recomputed sighash != claimed sighash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.destination = DEST2; }, { rehash: true })))
      .toThrow(/sighash/i);
  });

  it('tampered amount (output kept consistent) + rehash -> refused on the sighash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => {
      t.amount_sompi = '300000001';
      t.output_amount_sompi = '299998001';
    }, { rehash: true }))).toThrow(/sighash/i);
  });

  it('tampered amount (output NOT kept consistent) + rehash -> refused on output != amount - fee', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.amount_sompi = '300000001'; }, { rehash: true })))
      .toThrow(/output|fee/i);
  });

  it('tampered fee (output kept consistent) + rehash -> refused on the sighash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => {
      t.fee_sompi = '5000';
      t.output_amount_sompi = '299995000';
    }, { rehash: true }))).toThrow(/sighash/i);
  });

  it('tampered lockTime + rehash -> refused on the sighash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.lock_time = '12345'; }, { rehash: true })))
      .toThrow(/sighash/i);
  });

  it('tampered sequence + rehash -> refused on the sighash', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.sequence = '7'; }, { rehash: true })))
      .toThrow(/sighash/i);
  });

  it('a forged claimed sighash + rehash -> refused: it does not match the recomputation', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.sighash_hex = 'ab'.repeat(32); }, { rehash: true })))
      .toThrow(/sighash/i);
  });

  it('a quorum that lies about the redeem script + rehash -> refused (the script is the truth)', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.quorum.required = 1; }, { rehash: true })))
      .toThrow(/quorum|redeem/i);
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.quorum.members = [PK1, PK3, PK2]; }, { rehash: true })))
      .toThrow(/quorum|redeem|member/i);
  });

  it('a swapped redeem script + rehash -> refused (members/quorum/sighash all disagree)', () => {
    const otherRedeem = '52' + [PK1, PK2].map((p) => '20' + p).join('') + '52ae';
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.redeem_script_hex = otherRedeem; }, { rehash: true })))
      .toThrow(/quorum|redeem|member|sighash/i);
  });

  it('a lying sig_op_count + rehash -> refused', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.sig_op_count = 1; }, { rehash: true })))
      .toThrow(/sig.?op/i);
  });

  it('a cross-network destination + rehash -> refused', () => {
    expect(() => parseSigningRequest(tampered(req(), (t) => { t.destination = DEST_WRONG_NET; }, { rehash: true })))
      .toThrow(/network|prefix|mainnet/i);
  });
});

describe('signingRequestFromSpendPlan: the coordinator side maps a backend spend_plan', () => {
  const plan = () => ({
    kind_base: 'multisig',
    total: 3,
    sig_op_count: 3,
    redeem_hex: REDEEM_2OF3,
    fee_sompi: 2000,
    output_amount_sompi: 299998000,
    lock_time: 0,
    sequence: 0,
    input: { transaction_id: TXID, index: 0, amount_sompi: 300000000 },
  });

  it('produces the same container as buildSigningRequest over the same parameters', () => {
    const fromPlan = signingRequestFromSpendPlan(plan(), { network: 'mainnet', destination: DEST });
    expect(fromPlan).toEqual(buildSigningRequest(baseParams()));
  });

  it('its sighash equals spendPlanSighashHex (the I2-verified local recomputation)', () => {
    const fromPlan = signingRequestFromSpendPlan(plan(), { network: 'mainnet', destination: DEST });
    expect(fromPlan.sighash_hex).toBe(spendPlanSighashHex(plan(), { intendedDest: DEST }));
  });

  it('refuses a plan whose sig_op_count lies about the redeem script', () => {
    expect(() => signingRequestFromSpendPlan({ ...plan(), sig_op_count: 1 }, { network: 'mainnet', destination: DEST }))
      .toThrow(/sig.?op/i);
  });

  it('refuses a plan whose output is not amount - fee', () => {
    expect(() => signingRequestFromSpendPlan({ ...plan(), output_amount_sompi: 1 }, { network: 'mainnet', destination: DEST }))
      .toThrow(/output|fee/i);
  });

  it('refuses a non-multisig plan (v1 scope)', () => {
    expect(() => signingRequestFromSpendPlan({ ...plan(), kind_base: 'deadman' }, { network: 'mainnet', destination: DEST }))
      .toThrow(/multisig/i);
  });
});

describe('describeSigningRequest: who-pays-what-where, in plain numbers', () => {
  it('turns the sompi fields into KAS strings and a quorum sentence fragment', () => {
    const d = describeSigningRequest(buildSigningRequest(baseParams()));
    expect(d.amountKas).toBe('3');
    expect(d.outputKas).toBe('2.99998');
    expect(d.feeSompi).toBe('2000');
    expect(d.destination).toBe(DEST);
    expect(d.network).toBe('mainnet');
    expect(d.quorumText).toBe('2 of 3');
    expect(d.outpointText).toBe(`${TXID}:0`);
  });
});

describe('signed response: verified before it is emitted, bound to the request', () => {
  const req = () => buildSigningRequest(baseParams());
  const signOver = (priv, msg) => bytesToHex(schnorr.sign(msg, priv));

  it('emits a single-line v1 JSON response bound to the request hash and sighash', () => {
    const r = req();
    const line = buildSignedResponse({ request: r, xonly: PK2, sigHex: signOver(PRIV2, r.sighash_hex) });
    expect(line).not.toContain('\n');
    const obj = JSON.parse(line);
    expect(obj.covex_signed_response).toBe(1);
    expect(obj.request_hash).toBe(r.content_hash);
    expect(obj.sighash_hex).toBe(r.sighash_hex);
    expect(obj.signer_xonly).toBe(PK2);
    expect(schnorr.verify(obj.signature_hex, r.sighash_hex, PK2)).toBe(true);
  });

  it('refuses to emit a response for a non-member key', () => {
    const r = req();
    const pk4 = bytesToHex(schnorr.getPublicKey(PRIV4));
    expect(() => buildSignedResponse({ request: r, xonly: pk4, sigHex: signOver(PRIV4, r.sighash_hex) }))
      .toThrow(/member/i);
  });

  it('refuses to emit a response whose signature does not verify over the request sighash', () => {
    const r = req();
    expect(() => buildSignedResponse({ request: r, xonly: PK2, sigHex: signOver(PRIV2, 'ab'.repeat(32)) }))
      .toThrow(/verify/i);
  });
});

describe('normalizeCosigEntries: responses + plain lines round-trip into collectQuorum', () => {
  const r = () => buildSigningRequest(baseParams());
  const respLine = (priv, pk, request) =>
    buildSignedResponse({ request, xonly: pk, sigHex: bytesToHex(schnorr.sign(request.sighash_hex, priv)) });

  it('a mix of a signed-response line and a plain xonly:sig line reaches quorum', () => {
    const request = r();
    const plain = `${PK2}:${bytesToHex(schnorr.sign(request.sighash_hex, PRIV2))}`;
    const text = `${respLine(PRIV3, PK3, request)}\n${plain}\n`;
    const entries = normalizeCosigEntries(text, { sighashHex: request.sighash_hex, requestHash: request.content_hash });
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => !e.error)).toBe(true);
    const q = collectQuorum({ redeemHex: REDEEM_2OF3, sighashHex: request.sighash_hex, entries });
    expect(q.ok).toBe(true);
    expect(q.signatures).toHaveLength(2);
    expect(q.usedXonlys).toEqual([PK2, PK3]); // script order
  });

  it('a response bound to a DIFFERENT sighash is an error entry (and poisons collectQuorum)', () => {
    const request = r();
    const alien = JSON.parse(respLine(PRIV3, PK3, request));
    alien.sighash_hex = 'ab'.repeat(32);
    const entries = normalizeCosigEntries(JSON.stringify(alien), { sighashHex: request.sighash_hex });
    expect(entries).toHaveLength(1);
    expect(entries[0].error).toMatch(/different|sighash|parameters/i);
    const q = collectQuorum({ redeemHex: REDEEM_2OF3, sighashHex: request.sighash_hex, entries });
    expect(q.ok).toBe(false);
  });

  it('a response bound to a DIFFERENT request hash is an error entry', () => {
    const request = r();
    const alien = JSON.parse(respLine(PRIV3, PK3, request));
    alien.request_hash = 'cd'.repeat(32);
    const entries = normalizeCosigEntries(JSON.stringify(alien), {
      sighashHex: request.sighash_hex, requestHash: request.content_hash,
    });
    expect(entries[0].error).toMatch(/different|request/i);
  });

  it('an unreadable JSON line is an error entry with its line number, never dropped', () => {
    const entries = normalizeCosigEntries('\n{oops', {});
    expect(entries).toHaveLength(1);
    expect(entries[0].line).toBe(2);
    expect(entries[0].error).toMatch(/JSON|read/i);
  });

  it('an unknown response version is an error entry', () => {
    const request = r();
    const alien = JSON.parse(respLine(PRIV3, PK3, request));
    alien.covex_signed_response = 9;
    const entries = normalizeCosigEntries(JSON.stringify(alien), { sighashHex: request.sighash_hex });
    expect(entries[0].error).toMatch(/version/i);
  });

  it('plain malformed lines keep the I2 error semantics and their line numbers', () => {
    const entries = normalizeCosigEntries('nonsense-single-token', {});
    expect(entries).toHaveLength(1);
    expect(entries[0].error).toMatch(/expected/i);
    expect(entries[0].line).toBe(1);
  });

  it('empty and whitespace-only text yields no entries', () => {
    expect(normalizeCosigEntries('', {})).toEqual([]);
    expect(normalizeCosigEntries('  \n \n', {})).toEqual([]);
  });
});
