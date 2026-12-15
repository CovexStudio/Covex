import { describe, expect, it } from 'vitest';
import { HASH_OTHER_PREIMAGE, HASH_PREIMAGE, hashRuleBodies, hashRuleReading, hashSpendBody, knownOtherImage, knownSpendBody } from './hashRuleCheck.js';

function fake(bytes, extra = {}) {
  return { success: true, script_hex: 'ab'.repeat(bytes), exec_verified: false, ...extra };
}

describe('hash rule check', () => {
  it('posts four compiles and does not treat a compile as verification', () => {
    const bodies = hashRuleBodies();
    for (const body of Object.values(bodies)) {
      expect(body.constructor_args).toEqual([]);
      expect(body).not.toHaveProperty('node_url');
      expect(JSON.stringify(body)).not.toContain('covenant-submit');
    }
    expect(bodies.blake2b.source).toContain('blake2b(pre)');
    expect(bodies.sha256.source).toContain('sha256(pre)');
    expect(bodies.blake3.source).toContain('blake3(pre)');
    expect(bodies.known.source).toContain('shown == byte[32](0x');
    const reading = hashRuleReading(fake(58), fake(58), fake(58), fake(56));
    expect(reading.blake2bBytes).toBe(58);
    expect(reading.sha256Bytes).toBe(58);
    expect(reading.blake3Bytes).toBe(58);
    expect(reading.knownBytes).toBe(56);
    expect(reading.tooLarge).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.reason).toContain('None of these is too large to compile.');
    expect(reading.reason).toContain('Verification stays unchecked.');
    expect(reading.reason).toContain('does not fund');
  });

  it('drops a compile that claims execution and marks an oversized redeem', () => {
    const claimed = hashRuleReading(fake(58, { exec_verified: true }), fake(58), fake(58), fake(56));
    expect(claimed.blake2bBytes).toBe(0);
    expect(claimed.execVerified).toBe(false);
    expect(claimed.reason).toContain('Verification stays unchecked.');
    const huge = hashRuleReading(fake(10001), fake(58), fake(58), fake(56));
    expect(huge.tooLarge).toBe(true);
    expect(huge.reason).toContain('too large to lock from this page');
    expect(claimed.knownAccepted).toBe(false);
    expect(claimed.reason).toContain('engine was not checked');
    expect(claimed.reason).toContain('The hash engine was not checked.');
  });

  it('posts the known image and keeps a different image a refusal', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const compiled = {
      success: true,
      script_hex: 'ab'.repeat(56),
      exec_verified: false,
      abi: { contracts: { Known: { entries: { spend: { dispatch_tag: '3b09e4d6' } } } } },
    };
    const match = knownSpendBody(compiled, id);
    const wrong = knownSpendBody(compiled, id, knownOtherImage());
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe(`20${'11'.repeat(32)}043b09e4d6`);
    expect(wrong.witness_hex).toBe(`20${'22'.repeat(32)}043b09e4d6`);
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(knownSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(knownSpendBody({ abi: {} }, id)).toBeNull();
    const reading = hashRuleReading(
      fake(58),
      fake(58),
      fake(58),
      compiled,
      {
        engineAccepted: true,
        submitted: false,
        broadcast: false,
        exec_verified: false,
        simulationCovenantId: false,
        covenantId: id,
        redeemBytes: 56,
        reason: 'The local engine accepted this witness for this covenant id.',
      },
      {
        engineAccepted: false,
        submitted: false,
        broadcast: false,
        exec_verified: false,
        simulationCovenantId: false,
        covenantId: id,
        redeemBytes: 56,
        reason: 'VerifyError',
      },
      id,
    );
    expect(reading.knownAccepted).toBe(true);
    expect(reading.knownWrongAccepted).toBe(false);
    expect(reading.knownWrongVerifyError).toBe(true);
    expect(reading.knownTag).toBe('3b09e4d6');
    expect(reading.knownWitness).toBe(match.witness_hex);
    expect(reading.knownCovenantId).toBe(id);
    expect(reading.knownSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('accepted that witness');
    expect(reading.reason).toContain('VerifyError');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(reading.reason).toContain('The hash engine was not checked.');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
    expect(reading.reason).toContain('The hash engine was not checked.');
  });

  it('posts the public preimage for the three hash rules', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const compiled = (name) => ({
      success: true,
      script_hex: 'ab'.repeat(58),
      exec_verified: false,
      abi: { contracts: { [name]: { entries: { spend: { dispatch_tag: '555ac81f' } } } } },
    });
    const blake = compiled('BlakeImage');
    const sha = compiled('ShaImage');
    const blake3 = compiled('Blake3Image');
    const match = hashSpendBody(blake, 'blake2b', id);
    const wrong = hashSpendBody(blake, 'blake2b', id, HASH_OTHER_PREIMAGE);
    expect(match.witness_hex).toBe(`05${HASH_PREIMAGE}04555ac81f`);
    expect(wrong.witness_hex).toBe(`05${HASH_OTHER_PREIMAGE}04555ac81f`);
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('node_url');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(hashSpendBody(blake, 'blake2b', '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(HASH_RULE_SOURCES_IMAGE(match.source)).toBe(true);
    const engine = {
      engineAccepted: true,
      submitted: false,
      broadcast: false,
      exec_verified: false,
      simulationCovenantId: false,
      covenantId: id,
      reason: 'accepted',
    };
    const reading = hashRuleReading(
      blake, sha, blake3, { success: true, script_hex: 'ab'.repeat(56), exec_verified: false },
      null, null, id, engine, engine, engine,
      { ...engine, engineAccepted: false, reason: 'VerifyError' },
    );
    expect(reading.blake2bAccepted).toBe(true);
    expect(reading.sha256Accepted).toBe(true);
    expect(reading.blake3Accepted).toBe(true);
    expect(reading.hashWrongAccepted).toBe(false);
    expect(reading.hashWrongVerifyError).toBe(true);
    expect(reading.blake2bWitness).toBe(match.witness_hex);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.reason).toContain(`public preimage ${HASH_PREIMAGE}`);
    expect(reading.reason).toContain('VerifyError');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });
});

function HASH_RULE_SOURCES_IMAGE(source) {
  return source.includes('f25019da5e3ffe94fe38c20b555f1153ef3902ffeb4ae924809c32fe2f91d6b6');
}
