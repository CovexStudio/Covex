import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { WalletContext } from '../../components/WalletContext';
import {
  CoinRuleBody, coinRuleAddAllowed, coinRuleAddIntent, coinRuleMove, coinRuleMoveIntent,
  coinRuleSentence, coinRuleState, readCoinRule,
} from '../studioCoinRule.jsx';
import { STUDIO_SPEND_BLOCKS } from '../covenantOrigin.js';
import { STUDIO_TOOL_IDS, STUDIO_TOOL_ROWS, studioToolComponents } from '../studioTools.jsx';

// The four funded showcase rules, byte for byte as they sit on mainnet.
const KEY = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';
const R = {
  key: `20${KEY}ac`,
  score: `04154dc723b020${KEY}ac`,
  age: `02100eb120${KEY}ac`,
  secret: `aa207e21adf9b7d2813799d29e47028ced5be9d84708ac99d6e03e04d8ca1f66662a8820${KEY}ac`,
};
const CREATOR = 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm';
const VISITOR = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const live = (redeem, extra = {}) => ({ redeem_script_hex: redeem, tip_daa: 600240000, utxo_daa: 600229588, page_locks: [{ amount_kas: 1 }], ...extra });
const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b|[\u2013\u2014]/i;

const html = (redeem, address, props = {}, extra) => renderToStaticMarkup(
  <WalletContext.Provider value={{ address }}>
    <CoinRuleBody live={live(redeem, extra)} {...props} />
  </WalletContext.Provider>,
);

describe('Coin rule tool: the four plain rules', () => {
  it('reads key, block score, age and secret rules from the real bytes', () => {
    expect(readCoinRule(R.key)).toEqual({ shape: 'key', key: KEY });
    expect(readCoinRule(R.score)).toEqual({ shape: 'after-score', key: KEY, score: 600263957 });
    expect(readCoinRule(R.age)).toEqual({ shape: 'after-age', key: KEY, age: 3600 });
    expect(readCoinRule(R.secret)).toMatchObject({ shape: 'key-secret', key: KEY });
    expect(readCoinRule('51').shape).toBe('other');
    expect(readCoinRule('').shape).toBe('other');
  });

  it('the status line follows the live block score', () => {
    const st = (r, x) => coinRuleState(readCoinRule(r), live(r, x)).status;
    expect(st(R.key).key).toBe('open');
    expect(st(R.score).text).toMatch(/^Opens in about \d+(\.\d)? (minutes|hours)$/);
    expect(st(R.score, { tip_daa: 600263957 }).key).toBe('open');
    expect(st(R.age, { tip_daa: 600229688 }).key).toBe('waiting');
    expect(st(R.age).key).toBe('open');
    expect(st(R.secret).key).toBe('secret');
    expect(st(R.key, { utxo_daa: null, page_locks: [{ amount_kas: 0 }] }).key).toBe('moved');
    expect(st(R.key, { utxo_daa: null, tip_daa: null, page_locks: [] }).key).toBe('reading');
  });

  it('copy and rendered markup use no banned word or long dash', () => {
    for (const r of Object.values(R)) {
      expect(coinRuleSentence(readCoinRule(r))).not.toMatch(BANNED);
      for (const who of ['', VISITOR, CREATOR]) {
        const text = html(r, who).replace(/<[^>]+>/g, ' ');
        expect(text).not.toMatch(BANNED);
      }
    }
  });
});

describe('Owner rule t14u: visitors never put KAS into a rule the creator alone can empty', () => {
  it('Add is allowed only for the key named in the rule, never for an unread rule', () => {
    for (const r of Object.values(R)) {
      const rule = readCoinRule(r);
      expect(coinRuleAddAllowed(rule, CREATOR)).toBe(true);
      expect(coinRuleAddAllowed(rule, VISITOR)).toBe(false);
      expect(coinRuleAddAllowed(rule, '')).toBe(false);
      expect(coinRuleAddAllowed(rule, 'kaspa:pr26ea5ay7vk534l5f9m987vv64xhx3tqj6unrhm3v9556wypa6nse2u4yc6z')).toBe(false);
    }
    expect(coinRuleAddAllowed(readCoinRule('51'), CREATOR)).toBe(false);
  });

  it('a visitor, or nobody connected, gets no Add control and the read-only note', () => {
    for (const r of Object.values(R)) {
      for (const who of [VISITOR, '']) {
        const out = html(r, who);
        expect(out).not.toContain('data-coin-add');
        expect(out).not.toContain('Add KAS');
        expect(out).toContain('data-coin-owner-note');
        expect(out).toContain('Only the named key can move these coins');
      }
    }
  });

  it('only the creator key sees Add, and it hands a deposit to the page', () => {
    const out = html(R.key, CREATOR);
    expect(out).toContain('data-coin-add');
    expect(out).toContain('Add KAS');
    expect(out).not.toContain('data-coin-owner-note');
    expect(coinRuleAddIntent('1')).toEqual({ message: { type: 'COVENANT_ACTION', action: 'deposit', outcome: null, amountKas: 1 } });
    expect(coinRuleAddIntent('0.1').message).toBeUndefined();
    expect(coinRuleAddIntent('abc').message).toBeUndefined();
  });

  it('a moved coin offers no Add even to the creator', () => {
    expect(html(R.key, CREATOR, {}, { utxo_daa: null, page_locks: [{ amount_kas: 0 }] })).not.toContain('data-coin-add');
  });
});

describe('Move hands the spend to the page, which opens Covex Wallet', () => {
  it('asks for spend on key rules and reveal on the secret rule', () => {
    expect(coinRuleMoveIntent(readCoinRule(R.key)).action).toBe('spend');
    expect(coinRuleMoveIntent(readCoinRule(R.age)).action).toBe('spend');
    expect(coinRuleMoveIntent(readCoinRule(R.secret)).action).toBe('reveal');
  });

  it('is closed before the rule opens and for a different key, open before connecting', () => {
    const m = (r, who, x) => { const rule = readCoinRule(r); return coinRuleMove(rule, coinRuleState(rule, live(r, x)), who); };
    expect(m(R.score, CREATOR).ok).toBe(false);
    expect(m(R.key, VISITOR).ok).toBe(false);
    expect(m(R.key, VISITOR).why).toMatch(/different key/);
    expect(m(R.key, '').ok).toBe(true);
    expect(m(R.key, CREATOR).ok).toBe(true);
    expect(html(R.score, CREATOR)).toMatch(/<button[^>]*data-coin-move="true"[^>]*disabled=""/);
  });

  it('a banned label falls back to the plain default', () => {
    const out = html(R.key, CREATOR, { moveLabel: 'Lock', addLabel: 'Settle' });
    expect(out).toContain('Move to my wallet');
    expect(out).toContain('Add KAS');
    expect(out).not.toMatch(/>Lock<|>Settle</);
  });
});

describe('Coin rule is a Studio tool and counts as a spend control', () => {
  it('is registered in the tool list, the tool rows and the spend blocks', () => {
    expect(STUDIO_TOOL_IDS).toContain('CoinRule');
    expect(STUDIO_TOOL_ROWS.some((row) => row.id === 'CoinRule')).toBe(true);
    expect(Object.keys(studioToolComponents())).toContain('CoinRule');
    expect(STUDIO_SPEND_BLOCKS).toContain('CoinRule');
  });
});

describe('Owner rule t14u on the page itself: the deposit path refuses other wallets', () => {
  it('blocks every creator-key rule for a visitor or no wallet, and lets the named key through', async () => {
    const { creatorKeyDepositBlocked } = await import('../coinRule.js');
    for (const r of Object.values(R)) {
      expect(creatorKeyDepositBlocked(r, VISITOR)).toBe(true);
      expect(creatorKeyDepositBlocked(r, '')).toBe(true);
      expect(creatorKeyDepositBlocked(r, CREATOR)).toBe(false);
    }
    // A rule this module does not read is left to its own checks.
    expect(creatorKeyDepositBlocked('51', VISITOR)).toBe(false);
  });

  it('handleExecute and the amount field both consult the guard', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(__dirname, '../../pages/CovenantInteractive.jsx'), 'utf8');
    const exec = src.slice(src.indexOf('const handleExecute = useCallback'), src.indexOf('setExecuting(true);', src.indexOf('const handleExecute = useCallback')));
    expect(exec).toContain('creatorKeyDepositBlocked(covenant.redeem_script_hex, address)');
    const topups = src.slice(src.indexOf('const allowTopups ='), src.indexOf('const allowTopups =') + 400);
    expect(topups).toContain('!creatorKeyDepositBlocked(covenant?.redeem_script_hex, address)');
  });
});

describe('A published page keeps the Coin rule block', () => {
  it('safePuckData does not replace CoinRule with an unknown block', async () => {
    const { safePuckData } = await import('../puckSafe.js');
    const { default: puckConfig } = await import('../puckConfig.jsx');
    const doc = { root: { props: {} }, content: [{ type: 'CoinRule', props: { id: 'CoinRule-1', moveLabel: 'Move to my wallet', addLabel: 'Add KAS', ownerNote: '' } }], zones: {} };
    expect(safePuckData(doc, puckConfig).content[0].type).toBe('CoinRule');
  });
});
