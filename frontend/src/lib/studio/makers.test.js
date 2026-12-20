import { describe, expect, it } from 'vitest';
import { intendedDeployRedeemHex } from '../redeemer/intendedDeployRedeem.js';
import { buildMakerRedeem, nextSwitchAddress, parseDays, parseStake, randomPreimageHex } from './makers.js';
import { renderMakerPage } from './makerPage.js';

const OWNER = 'a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628';
const HEIR = 'a8e95e1374e09dd234caa38ed5e5611392818c7c06dcdd64ae84591f465d4a08';
const TIP = 548256244;

describe('covenant makers', () => {
  it('builds a switch, a vault, and a sealed payment the wallet can rebuild', () => {
    const secret = 'ab'.repeat(16);
    const specs = {
      switch: buildMakerRedeem({ maker: 'switch', ownerXonly: OWNER, counterparty: HEIR, days: 1, tipDaa: TIP }),
      vault: buildMakerRedeem({ maker: 'vault', ownerXonly: OWNER, days: 7, tipDaa: TIP }),
      sealed: buildMakerRedeem({ maker: 'sealed', ownerXonly: OWNER, counterparty: HEIR, days: 3, tipDaa: TIP, preimageHex: secret }),
    };
    expect(specs.switch.redeem).toEqual({ kind: 'deadman', pubkeys_hex: [HEIR], lock_daa: TIP + 864000 });
    const custom = buildMakerRedeem({
      maker: 'switch', ownerXonly: OWNER, counterparty: HEIR, days: 1, tipDaa: TIP, absoluteLockDaa: 580000000,
    });
    expect(custom.redeem.lock_daa).toBe(580000000);
    expect(() => buildMakerRedeem({
      maker: 'switch', ownerXonly: OWNER, counterparty: HEIR, days: 1, tipDaa: TIP, absoluteLockDaa: TIP,
    })).toThrow(/after the live DAA/);
    expect(specs.vault.redeem).toEqual({ kind: 'timelock', lock_daa: TIP + 7 * 864000 });
    expect(specs.sealed.redeem).toMatchObject({
      kind: 'htlc',
      receiver_pubkey_hex: HEIR,
      sender_pubkey_hex: OWNER,
      lock_daa: TIP + 3 * 864000,
    });
    expect(specs.sealed.redeem).not.toHaveProperty('preimage_hex');
    expect(specs.sealed.redeem.hash_hex).toMatch(/^[0-9a-f]{64}$/);
    expect(specs.sealed.preimage).toBe(secret);
    for (const built of Object.values(specs)) {
      expect(intendedDeployRedeemHex(built.redeem, OWNER)).toMatch(/^[0-9a-f]+$/);
    }
    expect(nextSwitchAddress(OWNER, HEIR, specs.switch.lockDaa)).toMatch(/^kaspa:p/);
    const duo = buildMakerRedeem({ maker: 'duo', ownerXonly: OWNER, counterparty: HEIR, days: 7, tipDaa: TIP });
    const cooling = buildMakerRedeem({ maker: 'cooling', ownerXonly: OWNER, days: 3, tipDaa: TIP });
    expect(duo.redeem.kind).toBe('channel');
    expect(cooling.redeem).toEqual({ kind: 'relative_timelock', lock_daa: 3 * 864000 });
    const refresh = buildMakerRedeem({ maker: 'refresh', ownerXonly: OWNER, days: 1, tipDaa: TIP });
    expect(refresh.redeem).toEqual({ kind: 'keep', fee_sompi: 100000 });
    expect(intendedDeployRedeemHex(refresh.redeem, OWNER)).toMatch(/^20a6d6092d/);
    const pay = buildMakerRedeem({ maker: 'paylist', ownerXonly: OWNER, counterparty: HEIR, days: 1, tipDaa: TIP });
    expect(pay.redeem).toEqual({ kind: 'whitelist', fee_sompi: 100000, pubkeys_hex: [HEIR] });
    expect(intendedDeployRedeemHex(pay.redeem, OWNER)).toContain(HEIR);
    expect(intendedDeployRedeemHex(duo.redeem, OWNER)).toMatch(/^[0-9a-f]+$/);
    expect(intendedDeployRedeemHex(cooling.redeem, OWNER)).toMatch(/^[0-9a-f]+$/);
    const predict = buildMakerRedeem({
      maker: 'predict',
      ownerXonly: OWNER,
      days: 1,
      tipDaa: TIP,
      hashA: '11'.repeat(32),
      hashB: '22'.repeat(32),
      yesKey: OWNER,
      noKey: HEIR,
    });
    expect(predict.redeem.kind).toBe('binary_oracle_select');
    expect(predict.redeem.hash_a_hex).toBe('11'.repeat(32));
    expect(predict.redeem.pubkeys_hex).toEqual([OWNER, HEIR]);
    expect(predict.redeem.lock_daa).toBe(864000);
    expect(intendedDeployRedeemHex(predict.redeem, OWNER)).toMatch(/^[0-9a-f]+$/);
  });

  it('refuses a window, a stake, or a party that would not be the lock the person described', () => {
    expect(() => parseDays(0)).toThrow(/1 to 365/);
    expect(() => parseStake(0.5)).toThrow(/at least 1/);
    expect(parseStake('1.01')).toBe(1.01);
    expect(parseStake('4.00000001')).toBe(4.00000001);
    for (const raw of ['90071992.54740987', '90071992.54740990', '90071992.54740991', '90071992.54740992', '1e8']) {
      expect(() => parseStake(raw)).toThrow();
    }
    expect(() => buildMakerRedeem({ maker: 'switch', ownerXonly: OWNER, counterparty: OWNER, days: 1, tipDaa: TIP })).toThrow(/same key/);
    expect(() => buildMakerRedeem({ maker: 'sealed', ownerXonly: OWNER, counterparty: OWNER, days: 1, tipDaa: TIP, preimageHex: 'aa' })).toThrow(/same key/);
    expect(randomPreimageHex()).toMatch(/^[0-9a-f]{32}$/);
  });

  it('renders a public page that asks the parent to deploy and to spend this covenant', () => {
    const html = renderMakerPage({ role: 'vault', txId: 'ab'.repeat(32), lockDaa: TIP + 864000, ownerXonly: OWNER, bundleJs: 'void 0', publishedTip: TIP, publishedAt: 1_780_000_000_000 });
    expect(html).toContain('Nothing moves before the deadline');
    expect(html).not.toContain('api.kaspa.org');
    expect(html).toContain('Any connected wallet can create its own lock');
    expect(html).toContain('id="create" type="button"');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('type="submit"');
    expect(html).toContain("data.type === 'COVEX_COLLECT'");
    expect(html).toContain("type: 'COVENANT_DEPLOY'");
    expect(html).toContain("type: 'COVENANT_SPEND'");
    expect(html).toContain('This vault opens at DAA');
    const switched = renderMakerPage({ role: 'switch', txId: 'ef'.repeat(32), lockDaa: TIP + 864000, ownerXonly: OWNER, bundleJs: '', partyValue: 'kaspa:q', publishedTip: TIP, publishedAt: 1_780_000_000_000 });
    expect(switched).toContain('Press this so it is not sent');
    expect(switched).toContain('id="renew-btn" type="button"');
    expect(html).not.toContain('mnemonic');
    const sealed = renderMakerPage({ role: 'sealed', txId: 'cd'.repeat(32), lockDaa: TIP, ownerXonly: OWNER, bundleJs: '', publishedTip: TIP, publishedAt: 1_780_000_000_000 });
    expect(sealed).toContain('Claim with the secret');
    expect(sealed).toContain("branch: 'claim'");
    expect(sealed).toContain('preimageHex: raw');
    expect(sealed).toContain("branch = 'refund'");
  });
});
