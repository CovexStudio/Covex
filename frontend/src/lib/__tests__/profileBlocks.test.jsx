import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Render } from '@measured/puck';
import { puckConfig } from '../puckConfig.jsx';
import { covenantProfile, releaseProfileForHolding } from '../covenantProfile.js';
import { gradeDisclosure } from '../covenantDisclosure.js';
import { redeemBinaryOracleSelect, redeemLeaf } from '../composer/redeem.js';
import { expectedP2shScriptHex } from '../redeemer/covenantRedeemer.js';
import { ADDRESS_VERSION, encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { lockHashFromScript } from '../lockHash.js';

// THE BLOCKS THAT DESCRIBE THE COVENANT MUST NEVER OVERSTATE WHAT IS KNOWN.
//
// These four read the profile, which is derived from the redeem script where one is on
// record. The failure mode that matters is not a crash: it is a block that renders a
// confident sentence about a covenant nobody can actually read, or that quietly omits the
// release condition so the page looks complete when it is not.

const KEY = 'a'.repeat(64);
const HASH = 'b'.repeat(64);
const toHex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('');

const page = (type, props = {}) => ({
  content: [{ type, props: { id: `${type}-1`, ...(puckConfig.components[type].defaultProps || {}), ...props } }],
  root: { props: {} },
});

const live = (cov, answers = {}) => ({
  name: 'Test Covenant',
  network: 'mainnet',
  daa_score: 500,
  deployed_daa: 100,
  profile: covenantProfile(cov),
  disclosure: gradeDisclosure(cov, answers),
  p2sh_address: cov.p2sh_address || '',
  redeem_script_hex: cov.redeem_script_hex || '',
});

const render = (data, l) => renderToStaticMarkup(<Render config={puckConfig} data={data} metadata={{ live: l }} />);

const hexToBytes = (h) => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const hashlockRedeem = toHex(redeemLeaf('hashlock', { hash32: HASH, pubkey: KEY }));
// A real Covex deploy stores the aa20<hash>87 wrapper in script_hex, so the commitment can be
// recomputed and matched. Without it the profile correctly refuses to say "verified".
const hashlockCov = {
  tx_id: 'abc',
  funding_state: 'funded',
  spendable: true,
  redeem_script_hex: hashlockRedeem,
  script_hex: expectedP2shScriptHex(hexToBytes(hashlockRedeem)),
  p2sh_address: 'kaspa:pzhashlockaddress',
};
const importedCov = { tx_id: 'def', covenant_type: 'unknown', source: 'import', funding_state: 'unverified' };

describe('ReleaseCondition', () => {
  it('states who can release a hashlock, and that the secret alone cannot', () => {
    const html = render(page('ReleaseCondition'), live(hashlockCov));
    expect(html).toMatch(/Hashlock/);
    expect(html).toMatch(/secret alone cannot/i);
    expect(html).not.toContain('absolute lock time');
    // The strongest claim available, and it is only made when the commitment matched.
    expect(html).toMatch(/Verified against this covenant/i);
  });

  it('does not call the indexed script verified against a different continuation lock', () => {
    const other = encodeKaspaAddress(new Uint8Array(32).fill(0xcd), { version: ADDRESS_VERSION.SCRIPT_HASH });
    const profile = releaseProfileForHolding(hashlockCov, other);
    expect(profile.confidence).toBe('script');
    expect(profile.confidence).not.toBe('verified');
    expect(covenantProfile(hashlockCov).confidence).toBe('verified');
    const html = render(page('ReleaseCondition'), { ...live(hashlockCov), profile });
    expect(html).not.toMatch(/Verified against this covenant(?:'|&#x27;)s own lock:/);
    expect(html).toContain('The coin at the lock address is a continuation. The script on the indexed record does not open that coin.');
    expect(html).toMatch(/not verified against this covenant/i);
  });

  it('keeps the verified sentence when the holding address is the indexed lock', () => {
    const same = encodeKaspaAddress(
      Uint8Array.from(lockHashFromScript(hashlockCov.script_hex).match(/../g).map((b) => parseInt(b, 16))),
      { version: ADDRESS_VERSION.SCRIPT_HASH },
    );
    const matched = releaseProfileForHolding(hashlockCov, same);
    const blank = releaseProfileForHolding(hashlockCov, '');
    expect(matched.confidence).toBe('verified');
    expect(blank.confidence).toBe('verified');
    expect(blank.unknowns || []).not.toContain('The script on the indexed record does not open that coin.');
    const html = render(page('ReleaseCondition'), { ...live(hashlockCov), profile: blank });
    expect(html).toMatch(/Verified against this covenant(?:'|&#x27;)s own lock:/);
    expect(html).not.toContain('does not open that coin');
  });

  it('says a script was parsed but NOT verified when there is no lock to check it against', () => {
    const unbound = { ...hashlockCov, script_hex: undefined };
    const html = render(page('ReleaseCondition'), live(unbound));
    expect(html).toMatch(/not verified against this covenant/i);
    expect(html).not.toMatch(/Verified against this covenant.s own lock:/i);
  });

  it('WARNS when the stored script does not open this covenant', () => {
    const wrong = { ...hashlockCov, redeem_script_hex: toHex(redeemLeaf('singlesig', { pubkey: KEY })) };
    const html = render(page('ReleaseCondition'), live(wrong));
    expect(html).toMatch(/does not match the lock this covenant publishes/i);
  });

  it('on an undisclosed covenant it says so instead of inventing a condition', () => {
    const html = render(page('ReleaseCondition'), live(importedCov));
    expect(html).toMatch(/not been disclosed|not knowable/i);
    // The dangerous outcome is a confident release sentence for a script nobody has read.
    expect(html).not.toMatch(/Verified against this covenant/i);
    expect(html).toMatch(/cannot be determined/i);
  });

  it('lists what is not known rather than dropping it', () => {
    const html = render(page('ReleaseCondition'), live({ ...hashlockCov, redeem_script_hex: null, covenant_type: 'p2sh-hashlock' }));
    expect(html).toMatch(/not been read here/i);
  });

  it('shows the refund path block count only when that script opens the coin', () => {
    const script = toHex(redeemBinaryOracleSelect({
      hA: HASH,
      winnerA: KEY,
      hB: 'c'.repeat(64),
      winnerB: 'd'.repeat(64),
      minSequence: 315360000,
      refund: KEY,
    }));
    const cov = {
      tx_id: 'year',
      funding_state: 'funded',
      spendable: true,
      redeem_script_hex: script,
      script_hex: expectedP2shScriptHex(hexToBytes(script)),
    };
    const shown = render(page('ReleaseCondition'), {
      ...live(cov),
      tip_daa: 596891430,
      utxo_daa: 566521388,
    });
    expect(shown).toContain('The refund path waits 315,360,000 blocks of coin age.');
    expect(shown).toContain('The other paths do not wait.');
    expect(shown).toContain('284,989,958 blocks are still left on the refund path.');
    expect(shown).toMatch(/Verified against this covenant(?:'|&#x27;)s own lock:/);
    expect(shown).not.toContain('absolute lock time');
    const other = encodeKaspaAddress(new Uint8Array(32).fill(0xcd), { version: ADDRESS_VERSION.SCRIPT_HASH });
    const hidden = render(page('ReleaseCondition'), {
      ...live(cov),
      profile: releaseProfileForHolding(cov, other),
      tip_daa: 596891430,
      utxo_daa: 566521388,
    });
    expect(hidden).not.toContain('The refund path waits');
    expect(hidden).toContain('The coin at the lock address is a continuation. The script on the indexed record does not open that coin.');
  });

  it('names absolute lock times the index label left out, and not on a continuation', () => {
    const arm = (n) => {
      let x = n;
      const bytes = [];
      for (let i = 0; i < 4; i += 1) {
        bytes.push(x % 256);
        x = Math.floor(x / 256);
      }
      return `04${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}7600050088526a74a569b0`;
    };
    const script = `${arm(627366316)}${arm(633414316)}${arm(660198316)}`;
    const cov = {
      tx_id: 'ath',
      funding_state: 'funded',
      spendable: true,
      redeem_kind: 'hashlock',
      redeem_script_hex: script,
      script_hex: expectedP2shScriptHex(hexToBytes(script)),
    };
    const shown = render(page('ReleaseCondition'), { ...live(cov), tip_daa: 596903827 });
    expect(shown).toContain('data-testid="absolute-lock-time"');
    expect(shown).toContain('This script opens this lock. It checks absolute lock time at DAA 627,366,316, DAA 633,414,316, and DAA 660,198,316.');
    expect(shown).toContain('30,462,489 blocks are still left before DAA 627,366,316.');
    expect(shown).not.toContain('The refund path waits');
    const other = encodeKaspaAddress(new Uint8Array(32).fill(0xcd), { version: ADDRESS_VERSION.SCRIPT_HASH });
    const hidden = render(page('ReleaseCondition'), {
      ...live(cov),
      profile: releaseProfileForHolding(cov, other),
      tip_daa: 596903827,
    });
    expect(hidden).not.toContain('absolute lock time');
    expect(hidden).toContain('The coin at the lock address is a continuation. The script on the indexed record does not open that coin.');
  });

  it('renders an honest empty state when there is no profile at all', () => {
    const html = render(page('ReleaseCondition'), { name: 'x' });
    expect(html).toMatch(/not available/i);
  });
});

describe('DisclosurePanel', () => {
  const answers = { purpose: 'This covenant holds the deposit until the shipment is confirmed received.' };

  it('shows what was answered', () => {
    const html = render(page('DisclosurePanel'), live(hashlockCov, answers));
    expect(html).toMatch(/until the shipment is confirmed received/);
  });

  it('shows the questions that were NOT answered, by default', () => {
    const html = render(page('DisclosurePanel'), live(hashlockCov, answers));
    expect(html).toMatch(/Not written/i);
    expect(html).toMatch(/Who holds the secret/i);
  });

  it('counts honestly', () => {
    const html = render(page('DisclosurePanel'), live(hashlockCov, answers));
    expect(html).toMatch(/1 of \d+ answered/);
  });

  it('says plainly when nothing has been disclosed', () => {
    const html = render(page('DisclosurePanel'), { name: 'x' });
    expect(html).toMatch(/Nothing has been disclosed/i);
  });
});

describe('TimelockProgress', () => {
  const timelockCov = {
    tx_id: 'ghi',
    funding_state: 'funded',
    spendable: true,
    redeem_script_hex: toHex(redeemLeaf('timelock', { lock_daa: 1000, pubkey: KEY })),
  };

  it('shows the remaining blocks against the committed score', () => {
    const html = render(page('TimelockProgress'), live(timelockCov));
    expect(html).toMatch(/500 blocks remaining/);
    expect(html).toMatch(/1,000/);
  });

  it('offers a duration as an estimate, never as a promise', () => {
    const html = render(page('TimelockProgress'), live(timelockCov));
    expect(html).toMatch(/roughly/i);
    expect(html).toMatch(/if block production stays on target/i);
  });

  it('says the lock has elapsed once the score is reached, and that someone must still sign', () => {
    const l = { ...live(timelockCov), daa_score: 5000 };
    const html = render(page('TimelockProgress'), l);
    expect(html).toMatch(/elapsed/i);
    expect(html).toMatch(/sign to release/i);
  });

  it('refuses to draw a countdown for a covenant that commits no unlock score', () => {
    const html = render(page('TimelockProgress'), live(hashlockCov));
    expect(html).toMatch(/does not commit an unlock DAA score/i);
    expect(html).not.toMatch(/blocks remaining/);
  });
});

describe('VerifyIt', () => {
  it('hands the visitor the two values the check actually needs', () => {
    const html = render(page('VerifyIt'), live(hashlockCov));
    expect(html).toContain('kaspa:pzhashlockaddress');
    expect(html).toContain(HASH);
    expect(html).toMatch(/blake2b/i);
  });

  it('tells the visitor the page is the creator word when no script is on record', () => {
    const html = render(page('VerifyIt'), live(importedCov));
    expect(html).toMatch(/not on record/i);
    // renderToStaticMarkup escapes the apostrophe, so match around it rather than through it.
    expect(html).toMatch(/everything above is the creator/i);
    expect(html).toMatch(/word\./i);
  });

  it('leads by telling the visitor not to trust the page', () => {
    const html = render(page('VerifyIt'), live(hashlockCov));
    expect(html).toMatch(/Check it/i);
  });
});

describe('none of them throw on a covenant they know nothing about', () => {
  for (const type of ['ReleaseCondition', 'DisclosurePanel', 'TimelockProgress', 'VerifyIt']) {
    it(`${type} survives empty metadata`, () => {
      expect(() => render(page(type), {})).not.toThrow();
      const html = render(page(type), {});
      expect(html.length).toBeGreaterThan(20);
    });
  }
});
