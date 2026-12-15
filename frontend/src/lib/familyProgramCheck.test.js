import { describe, expect, it } from 'vitest';
import { conserveSpendBody, familyCheckReading, familyCompileBodies, familyProgramReading, inputBoundSpendBody, namedSeeSpendBody, outputBoundSpendBody } from './familyProgramCheck.js';

describe('family program check', () => {
  it('leaves the programs unfunded and does not split the amount program', () => {
    const bodies = familyCompileBodies();
    expect(Object.keys(bodies)).toEqual(['sibling', 'named', 'outputBound', 'inputBound', 'conserve']);
    for (const body of Object.values(bodies)) {
      expect(body).not.toHaveProperty('node_url');
      expect(body.source).not.toContain('contract CovenantId');
    }
    const reading = familyProgramReading({
      sibling: { success: true, script_hex: 'aa'.repeat(58) },
      named: { success: true, script_hex: 'aa'.repeat(65) },
      outputBound: { success: true, script_hex: 'aa'.repeat(23) },
      inputBound: { success: true, script_hex: 'aa'.repeat(23) },
      conserve: { success: true, script_hex: 'aa'.repeat(450) },
    });
    expect(reading.siblingBytes).toBe(58);
    expect(reading.namedBytes).toBe(65);
    expect(reading.outputBoundBytes).toBe(23);
    expect(reading.inputBoundBytes).toBe(23);
    expect(reading.conserveBytes).toBe(450);
    expect(reading.fundable).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.splitAmountProgram).toBe(false);
    expect(reading.reason).toContain('not split');
    expect(JSON.stringify(reading)).not.toContain('covenant-submit');
  });

  it('posts one input for OutputBound and keeps five outputs a refusal', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const one = outputBoundSpendBody(1, id);
    const four = outputBoundSpendBody(4, id);
    const five = outputBoundSpendBody(5, id);
    expect(one.entry).toBe('bound');
    expect(one.witness_hex).toBe('044d382b2c');
    expect(one.covenant_id).toBe(id);
    expect(one).not.toHaveProperty('outputs');
    expect(one).not.toHaveProperty('node_url');
    expect(one).not.toHaveProperty('extra_inputs');
    expect(four.outputs).toHaveLength(4);
    expect(five.outputs).toHaveLength(5);
    expect(outputBoundSpendBody(1, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    const reading = familyCheckReading(
      {
        sibling: { success: true, script_hex: 'aa'.repeat(58) },
        named: { success: true, script_hex: 'aa'.repeat(65) },
        outputBound: { success: true, script_hex: 'aa'.repeat(23) },
        inputBound: { success: true, script_hex: 'aa'.repeat(23) },
        conserve: { success: true, script_hex: 'aa'.repeat(450) },
      },
      {
        engineAccepted: true,
        submitted: false,
        broadcast: false,
        indexed: false,
        exec_verified: false,
        simulationCovenantId: false,
        covenantId: id,
        redeemBytes: 23,
        witnessHex: '044d382b2c',
      },
      { engineAccepted: true, submitted: false, broadcast: false, exec_verified: false, redeemBytes: 23 },
      { engineAccepted: false, submitted: false, broadcast: false, exec_verified: false, redeemBytes: 23, reason: 'VerifyError' },
      id,
    );
    expect(reading.outputBoundBytes).toBe(23);
    expect(reading.oneOutputAccepted).toBe(true);
    expect(reading.fourOutputsAccepted).toBe(true);
    expect(reading.fiveOutputsAccepted).toBe(false);
    expect(reading.fiveVerifyError).toBe(true);
    expect(reading.boundRedeemBytes).toBe(23);
    expect(reading.covenantId).toBe(id);
    expect(reading.simulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.splitAmountProgram).toBe(false);
    expect(reading.routesPool).toBe(false);
    expect(reading.reason).toContain('One output was accepted');
    expect(reading.reason).toContain('Four outputs were accepted');
    expect(reading.reason).toContain('VerifyError');
    expect(reading.reason).toContain('not split');
    expect(reading.reason).toContain('does not add a second covenant input');
    expect(JSON.stringify(one)).not.toContain('covenant-submit');
  });

  it('accepts InputBound on one input and refuses extra inputs', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const one = inputBoundSpendBody(id);
    const extra = inputBoundSpendBody(id, true);
    expect(one.entry).toBe('limit');
    expect(one.witness_hex).toBe('040b044441');
    expect(one.covenant_id).toBe(id);
    expect(one).not.toHaveProperty('extra_inputs');
    expect(one).not.toHaveProperty('outputs');
    expect(one).not.toHaveProperty('node_url');
    expect(extra.extra_inputs).toBe(true);
    expect(inputBoundSpendBody('07'.repeat(32))).not.toHaveProperty('covenant_id');
    const reading = familyCheckReading(
      null,
      { engineAccepted: true, submitted: false, broadcast: false, exec_verified: false, simulationCovenantId: false, covenantId: id, redeemBytes: 23 },
      { engineAccepted: true, submitted: false, broadcast: false, exec_verified: false },
      { engineAccepted: false, submitted: false, broadcast: false, exec_verified: false, reason: 'VerifyError' },
      id,
      {
        engineAccepted: true,
        submitted: false,
        broadcast: false,
        exec_verified: false,
        simulationCovenantId: false,
        covenantId: id,
        redeemBytes: 23,
        witnessHex: '040b044441',
      },
      {
        engineAccepted: false,
        submitted: false,
        broadcast: false,
        exec_verified: false,
        reason: 'Extra covenant inputs are refused. This route runs one covenant input and one covenant output.',
      },
    );
    expect(reading.limitAccepted).toBe(true);
    expect(reading.limitRedeemBytes).toBe(23);
    expect(reading.limitCovenantId).toBe(id);
    expect(reading.limitSimulationCovenantId).toBe(false);
    expect(reading.extraInputsRefused).toBe(true);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.routesPool).toBe(false);
    expect(reading.splitAmountProgram).toBe(false);
    expect(reading.oneOutputAccepted).toBe(true);
    expect(reading.fiveVerifyError).toBe(true);
    expect(reading.reason).toContain('InputBound limit was accepted for one covenant input');
    expect(reading.reason).toContain('refused before the engine');
    expect(reading.reason).toContain('does not add a second covenant input');
    expect(JSON.stringify(one)).not.toContain('covenant-submit');
  });

  it('accepts Conserve outputs of 900 and 1000 and refuses 1001', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const nine = conserveSpendBody(900, id);
    const thousand = conserveSpendBody(1000, id);
    const over = conserveSpendBody(1001, id);
    expect(nine.entry).toBe('conserve');
    expect(nine.entry).not.toBe('keep');
    expect(nine.witness_hex).toBe('088403000000000000043b7ca0ba');
    expect(thousand.witness_hex).toBe('08e803000000000000043b7ca0ba');
    expect(over.witness_hex).toBe('08e903000000000000043b7ca0ba');
    expect(nine.covenant_id).toBe(id);
    expect(nine).not.toHaveProperty('outputs');
    expect(nine).not.toHaveProperty('extra_inputs');
    expect(nine).not.toHaveProperty('node_url');
    expect(conserveSpendBody(900, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    const reading = familyCheckReading(
      null,
      { engineAccepted: true, submitted: false, broadcast: false, exec_verified: false, simulationCovenantId: false, covenantId: id, redeemBytes: 23 },
      { engineAccepted: true, submitted: false, broadcast: false, exec_verified: false },
      { engineAccepted: false, submitted: false, broadcast: false, exec_verified: false, reason: 'VerifyError' },
      id,
      { engineAccepted: true, submitted: false, broadcast: false, exec_verified: false, simulationCovenantId: false, covenantId: id, redeemBytes: 23 },
      { engineAccepted: false, submitted: false, broadcast: false, exec_verified: false, reason: 'Extra covenant inputs are refused. This route runs one covenant input and one covenant output.' },
      { engineAccepted: true, submitted: false, broadcast: false, exec_verified: false, simulationCovenantId: false, covenantId: id, redeemBytes: 450 },
      { engineAccepted: true, submitted: false, broadcast: false, exec_verified: false, redeemBytes: 450 },
      { engineAccepted: false, submitted: false, broadcast: false, exec_verified: false, simulationCovenantId: false, covenantId: id, redeemBytes: 450, reason: 'VerifyError' },
    );
    expect(reading.conserve900Accepted).toBe(true);
    expect(reading.conserve1000Accepted).toBe(true);
    expect(reading.conserve1001Accepted).toBe(false);
    expect(reading.conserve1001VerifyError).toBe(true);
    expect(reading.conserveRedeemBytes).toBe(450);
    expect(reading.conserveCovenantId).toBe(id);
    expect(reading.conserve1001CovenantId).toBe(id);
    expect(reading.conserveSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.splitAmountProgram).toBe(false);
    expect(reading.routesPool).toBe(false);
    expect(reading.reason).toContain('not the 710-byte keep path');
    expect(reading.reason).toContain('A named output of 1001 returned VerifyError');
    expect(reading.reason).toContain('not split');
    expect(JSON.stringify(nine)).not.toContain('covenant-submit');
  });

  it('posts Named see as one input and does not add the second', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const body = namedSeeSpendBody(id);
    expect(body.entry).toBe('see');
    expect(body.witness_hex).toBe('045374353e');
    expect(body.covenant_id).toBe(id);
    expect(body.constructor_args[0].kind).toBe('bytes');
    expect(body.constructor_args[0].value).toHaveLength(37);
    expect(body.amount_pair).toBe(true);
    expect(body).not.toHaveProperty('outputs');
    expect(body).not.toHaveProperty('extra_inputs');
    expect(body).not.toHaveProperty('node_url');
    expect(namedSeeSpendBody('07'.repeat(32))).not.toHaveProperty('covenant_id');
    const reading = familyCheckReading(
      null, null, null, null, id, null, null, null, null, null,
      {
        engineAccepted: false,
        submitted: false,
        broadcast: false,
        exec_verified: false,
        simulationCovenantId: false,
        covenantId: id,
        redeemBytes: 65,
        reason: 'VerifyError',
      },
    );
    expect(reading.seeAccepted).toBe(false);
    expect(reading.seeVerifyError).toBe(true);
    expect(reading.seeReason).toBe('VerifyError');
    expect(reading.seeRedeemBytes).toBe(65);
    expect(reading.seeCovenantId).toBe(id);
    expect(reading.seeSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.routesPool).toBe(false);
    expect(reading.splitAmountProgram).toBe(false);
    expect(reading.reason).toContain('does not add a second covenant input');
    expect(reading.reason).toContain('that input lock is this contract\'s redeem');
    expect(reading.reason).toContain('VerifyError');
    expect(JSON.stringify(body)).not.toContain('covenant-submit');
    const accepted = familyCheckReading(
      null, null, null, null, id, null, null, null, null, null,
      {
        engineAccepted: true,
        submitted: false,
        broadcast: false,
        exec_verified: false,
        amountPair: true,
        simulationCovenantId: true,
        covenantId: '07'.repeat(32),
        redeemBytes: 65,
        reason: 'Named see accepted beside the amount-state lock. Input 0 is that lock. This route does not submit.',
      },
    );
    expect(accepted.seeAccepted).toBe(true);
    expect(accepted.secondInputAdded).toBe(true);
    expect(accepted.submitted).toBe(false);
    expect(accepted.broadcast).toBe(false);
    expect(accepted.execVerified).toBe(false);
    expect(accepted.reason).toContain('Named see accepted beside the amount-state lock');
    expect(accepted.reason).toContain('does not submit');
  });
});
