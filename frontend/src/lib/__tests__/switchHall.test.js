import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('Deadman switch hall', () => {
  it('lets the visitor set amount, DAA, and heir, then sign every action', () => {
    const hall = read('../../components/SwitchHall.jsx');
    expect(hall).toContain('fundingAmount(stake, 10000000n)');
    expect(hall).toContain('stakeSompi,');
    expect(hall).toContain('submitPreparedDeploy(');
    expect(hall).not.toContain('Math.round(stakeKas');
    expect(hall).toContain('parseLockDaa');
    expect(hall).toContain('Wait at a DAA score');
    expect(hall).toContain('Heir address');
    expect(hall).toContain('Arm this amount');
    expect(hall).toContain("I'm still here");
    expect(hall).toContain('Send it to my wallet');
    expect(hall).toContain('Take it as the heir');
    expect(hall).toContain('signCovenantDeploy');
    expect(hall).toContain('signCovenantSpend');
    expect(hall).toContain("branch: 'owner'");
    expect(hall).toContain("branch: 'heir'");
    expect(hall).toContain('publishLiveLock');
    expect(hall).toContain('payerFromClick');
    expect(hall).toContain('shareLiveLock');
    expect(hall).not.toMatch(/\b(bet|wager|odds|jackpot|casino)\b/i);
  });

  it('keeps deadman special-cased on the covenant page and redirects /switch home', () => {
    const page = read('../../pages/CovenantInteractive.jsx');
    const app = read('../../App.jsx');
    expect(page).toContain("liveProfile?.kind === 'deadman'");
    expect(page).toContain("liveProfile?.kind !== 'deadman'");
    expect(page).not.toContain('SwitchHall');
    expect(app).toContain('path="/switch"');
    const switchRoute = app.split('\n').find((line) => line.includes('path="/switch"')) || '';
    expect(switchRoute).toContain('<Navigate to="/" replace />');
    expect(app).not.toContain('<SwitchHall chrome />');
  });
});
