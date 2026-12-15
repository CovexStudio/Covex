import { describe, expect, it } from 'vitest';
import { siblingWitnessBody, siblingWitnessReport } from './siblingWitnessCheck.js';

describe('sibling witness check', () => {
  it('sends the checked-in witnesses without a node url', () => {
    const alone = siblingWitnessBody('alone');
    const touch = siblingWitnessBody('touch');
    expect(alone.entry).toBe('alone');
    expect(alone.witness_hex).toBe('04bbff5f2b');
    expect(touch.entry).toBe('touch');
    expect(touch.witness_hex).toBe('04e84db6b0');
    expect(alone).not.toHaveProperty('node_url');
    expect(touch).not.toHaveProperty('outputs');
    const report = siblingWitnessReport(
      { engineAccepted: true, submitted: false, broadcast: false, indexed: false, reason: 'accepted' },
      { engineAccepted: false, submitted: false, broadcast: false, indexed: false, reason: 'VerifyError' },
    );
    expect(report.aloneAccepted).toBe(true);
    expect(report.touchAccepted).toBe(false);
    expect(report.secondInputAdded).toBe(false);
    expect(report.extraInputs).toBe(false);
    expect(report.touchVerifyError).toBe(true);
    expect(report.submitted).toBe(false);
    expect(report.broadcast).toBe(false);
    expect(report.indexed).toBe(false);
    expect(report.reason).toContain('The touch witness stays a VerifyError');
    expect(report.reason).toContain('does not add a second covenant input');
    expect(report.reason).toContain('Touch still needs an amount-state input');
    expect(report.reason).toContain('Neither call broadcasts');
    expect(report.simulationCovenantId).toBe(true);
    expect(report.postedCovenantId).toBe('');
    expect(alone).not.toHaveProperty('covenant_id');
    expect(alone).not.toHaveProperty('amount_pair');
    expect(touch.amount_pair).toBe(true);
    expect(touch).not.toHaveProperty('extra_inputs');
    expect(JSON.stringify(alone)).not.toContain('covenant-submit');
  });

  it('names the amount-state accept when the pair is accepted and does not submit', () => {
    const report = siblingWitnessReport(
      { engineAccepted: true, submitted: false, broadcast: false, indexed: false, reason: 'accepted' },
      {
        engineAccepted: true,
        submitted: false,
        broadcast: false,
        indexed: false,
        exec_verified: false,
        amountPair: true,
        simulationCovenantId: true,
        reason: 'Touch accepted beside the amount-state lock. Input 0 is that lock. This route does not submit.',
      },
    );
    expect(report.touchAccepted).toBe(true);
    expect(report.secondInputAdded).toBe(true);
    expect(report.extraInputs).toBe(false);
    expect(report.submitted).toBe(false);
    expect(report.broadcast).toBe(false);
    expect(report.reason).toContain('Touch accepted beside the amount-state lock');
    expect(report.reason).toContain('does not submit');
    expect(report.reason).not.toContain('does not add a second covenant input');
  });

  it('posts a found covenant id and keeps touch a VerifyError', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const alone = siblingWitnessBody('alone', id);
    const touch = siblingWitnessBody('touch', id);
    expect(alone.covenant_id).toBe(id);
    expect(touch.covenant_id).toBe(id);
    expect(alone).not.toHaveProperty('node_url');
    expect(touch).not.toHaveProperty('outputs');
    expect(siblingWitnessBody('alone', '07'.repeat(32))).not.toHaveProperty('covenant_id');
    const report = siblingWitnessReport(
      {
        engineAccepted: true,
        submitted: false,
        broadcast: false,
        indexed: false,
        simulationCovenantId: false,
        covenantId: id,
        reason: 'accepted',
      },
      { engineAccepted: false, submitted: false, broadcast: false, indexed: false, reason: 'VerifyError' },
      id,
    );
    expect(report.aloneAccepted).toBe(true);
    expect(report.touchAccepted).toBe(false);
    expect(report.touchVerifyError).toBe(true);
    expect(report.secondInputAdded).toBe(false);
    expect(report.submitted).toBe(false);
    expect(report.broadcast).toBe(false);
    expect(report.indexed).toBe(false);
    expect(report.simulationCovenantId).toBe(false);
    expect(report.aloneCovenantId).toBe(id);
    expect(report.touchCovenantId).toBe('');
    expect(report.reason).toContain(id);
    expect(report.reason).toContain('not the local simulation id');
    expect(report.reason).toContain('Touch did not echo a covenant id');
    expect(report.reason).toContain('Neither call submits or broadcasts');
    expect(report.reason).toContain('does not add a second covenant input');
    expect(report.reason).not.toContain('node');
  });

  it('shows an echoed touch covenant id without accepting touch', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const report = siblingWitnessReport(
      {
        engineAccepted: true,
        submitted: false,
        broadcast: false,
        indexed: false,
        simulationCovenantId: false,
        covenantId: id,
        reason: 'accepted',
      },
      {
        engineAccepted: false,
        submitted: false,
        broadcast: false,
        indexed: false,
        exec_verified: false,
        simulationCovenantId: false,
        covenantId: id,
        reason: 'VerifyError',
      },
      id,
    );
    expect(report.touchAccepted).toBe(false);
    expect(report.touchVerifyError).toBe(true);
    expect(report.touchCovenantId).toBe(id);
    expect(report.secondInputAdded).toBe(false);
    expect(report.submitted).toBe(false);
    expect(report.broadcast).toBe(false);
    expect(report.indexed).toBe(false);
    expect(report.reason).toContain(`Touch returned covenant id ${id}`);
    expect(report.reason).toContain('Neither call submits or broadcasts');
    expect(report.reason).not.toContain('Touch did not echo a covenant id');
    expect(report.reason).not.toContain('node');
  });
});
