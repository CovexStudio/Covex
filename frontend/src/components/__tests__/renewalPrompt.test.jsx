import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readRenewal, RENEWAL_DUE, RENEWAL_NOT_DUE, RENEWAL_UNKNOWN } from '../../lib/paidStatus.js';
import {
  renewalDisclosure,
  readQuote,
  formatEur,
  formatKas,
  withheldReason,
  PRICE_UNAVAILABLE,
  EXPIRY_TEXT,
  OPT_OUT_TEXT_WITH_CONTROL,
  OPT_OUT_TEXT_WITHOUT_CONTROL,
} from '../../lib/renewalPrompt/disclosure.js';
import { MAINNET_TREASURY_ADDRESS } from '../../config/treasury.js';

// WHAT THIS FILE PINS. The renewal prompt is a QUESTION and the surface that asks it must:
//
//   1. render unless the build turned it off, and turn off ONLY on '0' or 'false';
//   2. render nothing unless the backend said `prompt: "due"`, so an older backend with no
//      renewal object, a not-due answer, or a turned-off setting all produce silence;
//   3. state the whole disclosure (amount in KAS and EUR, period, destination address, what
//      happens at expiry, how to turn the prompt off) ABOVE the control, and withhold the
//      control while any sourced element is missing, so signing is unreachable without it;
//   4. never claim, anywhere in its copy, that anything renews or charges by itself;
//   5. leave the terms paragraph UNGATED: the terms describe the prompt whether or not a build
//      shows it, and only the prompt reads the flag.
//
// The flag is read through import.meta.env, so the component is imported fresh per case with
// the env stubbed, rather than mocked around. The treasury address is a build-time constant
// from the committed file, so the one case that needs it absent mocks that module.

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const DUE_LAPSED = {
  highest_tier: null,
  status: 'lapsed',
  paid_at: 1_700_000_000,
  expires_at: 1_702_592_000,
  expires_at_iso: '2023-12-14T22:13:20Z',
  expires_in_secs: 0,
  lapsed_tier: 'PRO',
  validity_secs: 2_592_000,
  renewal: {
    prompt_enabled: true,
    prompt: 'due',
    reason: null,
    tier: 'PRO',
    ends_at: 1_702_592_000,
    ends_at_iso: '2023-12-14T22:13:20Z',
    lead_secs: 604_800,
  },
};

const DUE_ENDING = {
  ...DUE_LAPSED,
  highest_tier: 'MAX',
  status: 'active',
  expires_in_secs: 3600,
  lapsed_tier: null,
  renewal: { ...DUE_LAPSED.renewal, tier: 'MAX' },
};

const NOT_DUE = {
  ...DUE_ENDING,
  renewal: { prompt_enabled: true, prompt: 'not_due', reason: 'not_yet', tier: null, ends_at: 1, ends_at_iso: null, lead_secs: 604_800 },
};

const TURNED_OFF = {
  ...DUE_LAPSED,
  renewal: { prompt_enabled: false, prompt: 'not_due', reason: 'turned_off', tier: null, ends_at: null, ends_at_iso: null, lead_secs: 604_800 },
};

// The served tier object in the REAL /api/tiers shape, with price_eur beside price_kas. The
// figures are fixture values, not prices: this file is never a shipped surface.
const QUOTE = {
  name: 'PRO',
  label: 'PRO',
  price_kas: 1234,
  price_sompi: 123_400_000_000,
  price_eur: 56.7,
  features: [],
  color: 'green',
  featured: true,
};
const QUOTE_KAS_ONLY = { ...QUOTE, price_eur: null };
const QUOTE_NOTHING = { ...QUOTE, price_kas: null, price_eur: null };

const FULL = { status: DUE_LAPSED, quote: QUOTE, treasuryAddress: MAINNET_TREASURY_ADDRESS, canDisable: true };

async function loadPromptWithFlag(value) {
  vi.resetModules();
  if (value === undefined) vi.unstubAllEnvs();
  else vi.stubEnv('VITE_COVEX_RENEWAL_PROMPT', value);
  const mod = await import('../RenewalPrompt.jsx');
  return mod.default;
}

function html(Component, props) {
  return renderToStaticMarkup(<Component {...props} />);
}

const PAY_CONTROL = 'data-testid="renewal-pay"';

describe('readRenewal', () => {
  it('reads a due prompt with its tier and end', () => {
    const r = readRenewal(DUE_LAPSED);
    expect(r.state).toBe(RENEWAL_DUE);
    expect(r.tier).toBe('PRO');
    expect(r.endsAtIso).toBe('2023-12-14T22:13:20Z');
    expect(r.promptEnabled).toBe(true);
  });
  it('reads a not-due prompt with its reason', () => {
    const r = readRenewal(TURNED_OFF);
    expect(r.state).toBe(RENEWAL_NOT_DUE);
    expect(r.reason).toBe('turned_off');
    expect(r.promptEnabled).toBe(false);
    expect(r.tier).toBeNull();
  });
  it('treats a missing or null object as unknown, never as not-due', () => {
    expect(readRenewal({ status: 'active' }).state).toBe(RENEWAL_UNKNOWN);
    expect(readRenewal({ status: 'active', renewal: null }).state).toBe(RENEWAL_UNKNOWN);
    expect(readRenewal(null).state).toBe(RENEWAL_UNKNOWN);
    expect(readRenewal({ renewal: { prompt: 'banana' } }).state).toBe(RENEWAL_UNKNOWN);
  });
});

describe('the disclosure, as a pure function', () => {
  it('reads both prices off the served tier object, null-safe in every direction', () => {
    expect(readQuote(QUOTE)).toEqual({ kas: 1234, eur: 56.7 });
    expect(readQuote(QUOTE_KAS_ONLY)).toEqual({ kas: 1234, eur: null });
    expect(readQuote(QUOTE_NOTHING)).toEqual({ kas: null, eur: null });
    expect(readQuote(null)).toEqual({ kas: null, eur: null });
    expect(readQuote('unavailable')).toEqual({ kas: null, eur: null });
    expect(readQuote({ price_kas: '1234', price_eur: 'nope' })).toEqual({ kas: null, eur: null });
    expect(readQuote({ price_kas: NaN, price_eur: -1 })).toEqual({ kas: null, eur: null });
  });

  it('formats the two currencies without inventing precision', () => {
    expect(formatKas(1234)).toBe('1,234 KAS');
    expect(formatKas(0.5)).toBe('0.5 KAS');
    expect(formatKas(null)).toBeNull();
    expect(formatEur(56.7)).toBe('EUR 56.70');
    expect(formatEur(1234.5)).toBe('EUR 1,234.50');
    expect(formatEur(null)).toBeNull();
  });

  it('is complete only with every sourced element present', () => {
    const d = renewalDisclosure(FULL);
    expect(d.complete).toBe(true);
    expect(d.missing).toEqual([]);
    expect(d.tier).toBe('PRO');
    expect(d.amountText).toBe('1,234 KAS (EUR 56.70)');
    expect(d.period).toBe('30 days');
    expect(d.address).toBe(MAINNET_TREASURY_ADDRESS);
    expect(d.expiryText).toBe(EXPIRY_TEXT);
    expect(d.optOutText).toBe(OPT_OUT_TEXT_WITH_CONTROL);
  });

  it('states KAS only when EUR is absent, and still offers the control', () => {
    const d = renewalDisclosure({ ...FULL, quote: QUOTE_KAS_ONLY });
    expect(d.complete).toBe(true);
    expect(d.amountText).toBe('1,234 KAS');
    expect(d.amountText).not.toContain('EUR');
  });

  it('says Price unavailable and withholds the control when both prices are absent', () => {
    for (const quote of [QUOTE_NOTHING, null, undefined, 'unavailable', {}]) {
      const d = renewalDisclosure({ ...FULL, quote });
      expect(d.complete, JSON.stringify(quote)).toBe(false);
      expect(d.missing).toContain('amount');
      expect(d.amountText).toBe(PRICE_UNAVAILABLE);
    }
  });

  it('treats a EUR figure with no KAS figure as no amount: KAS is what the wallet sends', () => {
    const d = renewalDisclosure({ ...FULL, quote: { ...QUOTE, price_kas: null } });
    expect(d.complete).toBe(false);
    expect(d.missing).toEqual(['amount']);
    expect(d.amountText).toBe(PRICE_UNAVAILABLE);
  });

  it('treats a zero KAS price as no amount', () => {
    const d = renewalDisclosure({ ...FULL, quote: { ...QUOTE, price_kas: 0 } });
    expect(d.complete).toBe(false);
    expect(d.missing).toEqual(['amount']);
  });

  it('withholds the control when the period is missing', () => {
    for (const validity of [undefined, null, 0, -1, 'thirty days']) {
      const d = renewalDisclosure({ ...FULL, status: { ...DUE_LAPSED, validity_secs: validity } });
      expect(d.complete, String(validity)).toBe(false);
      expect(d.missing).toEqual(['period']);
      expect(d.period).toBeNull();
    }
  });

  it('withholds the control when the destination address is missing or malformed', () => {
    for (const addr of [null, '', 'kaspa:short', 'kaspatest:q' + 'a'.repeat(60), 42]) {
      const d = renewalDisclosure({ ...FULL, treasuryAddress: addr });
      expect(d.complete, String(addr)).toBe(false);
      expect(d.missing).toEqual(['address']);
      expect(d.address).toBeNull();
    }
  });

  it('withholds the control when the backend named no tier', () => {
    const d = renewalDisclosure({ ...FULL, status: { ...DUE_LAPSED, renewal: { ...DUE_LAPSED.renewal, tier: null } } });
    expect(d.complete).toBe(false);
    expect(d.missing).toEqual(['tier']);
  });

  it('is not due, and so never complete, for every non-due body', () => {
    for (const status of [NOT_DUE, TURNED_OFF, { status: 'active' }, null]) {
      const d = renewalDisclosure({ ...FULL, status });
      expect(d.due).toBe(false);
      expect(d.complete).toBe(false);
    }
  });

  it('names every missing element in the withheld reason, and none when nothing is missing', () => {
    expect(withheldReason([])).toBeNull();
    const all = withheldReason(['amount', 'period', 'address', 'tier']);
    expect(all).toContain('price');
    expect(all).toContain('period');
    expect(all).toContain('address');
    expect(all).toContain('tier');
    expect(all).toContain('Nothing can be signed');
  });

  it('spells the opt-out for a wallet that cannot sign, and never claims a control it does not show', () => {
    const d = renewalDisclosure({ ...FULL, canDisable: false });
    expect(d.optOutText).toBe(OPT_OUT_TEXT_WITHOUT_CONTROL);
    expect(d.optOutText).toContain('connect a wallet that can sign');
  });
});

describe('RenewalPrompt', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('../../config/treasury.js');
  });

  it('is ON by default, and only 0 or false turn it off', async () => {
    for (const on of [undefined, '', '1', 'true', 'yes', 'banana', ' TRUE ']) {
      const Prompt = await loadPromptWithFlag(on);
      expect(html(Prompt, { status: DUE_LAPSED, quote: QUOTE, onRenew: () => {} }), `flag=${JSON.stringify(on)}`).toContain('data-renewal-prompt="due"');
    }
    for (const off of ['0', 'false', ' 0 ', 'FALSE']) {
      const Prompt = await loadPromptWithFlag(off);
      expect(html(Prompt, { status: DUE_LAPSED, quote: QUOTE, onRenew: () => {}, onDisable: () => {} }), `flag=${JSON.stringify(off)}`).toBe('');
    }
  });

  it('renders NOTHING unless the backend said due', async () => {
    const Prompt = await loadPromptWithFlag('1');
    expect(html(Prompt, { status: NOT_DUE, quote: QUOTE })).toBe('');
    expect(html(Prompt, { status: TURNED_OFF, quote: QUOTE })).toBe('');
    expect(html(Prompt, { status: { status: 'active' }, quote: QUOTE })).toBe('');
    expect(html(Prompt, { status: null, quote: QUOTE })).toBe('');
  });

  it('asks the question for a lapsed tier, naming the tier and the instant it ended', async () => {
    const Prompt = await loadPromptWithFlag('1');
    const out = html(Prompt, { status: DUE_LAPSED, quote: QUOTE, onRenew: () => {}, onDisable: () => {} });
    expect(out).toContain('data-renewal-prompt="due"');
    expect(out).toContain('Your PRO tier has ended. Pay again?');
    expect(out).toContain('2023-12-14 22:13 UTC');
    expect(out).toContain('Pay again for PRO');
    expect(out).toContain('30 days');
  });

  it('asks the question for a tier that is ending, without saying it has ended', async () => {
    const Prompt = await loadPromptWithFlag('1');
    const out = html(Prompt, { status: DUE_ENDING, quote: { ...QUOTE, name: 'MAX' }, onRenew: () => {} });
    expect(out).toContain('Your MAX tier is ending soon. Pay again?');
    expect(out).not.toContain('has ended');
  });

  it('renders the whole disclosure above the control: amount in KAS and EUR, period, address, expiry, opt-out', async () => {
    const Prompt = await loadPromptWithFlag('1');
    const out = html(Prompt, { status: DUE_LAPSED, quote: QUOTE, onRenew: () => {}, onDisable: () => {} });
    expect(out).toContain('data-renewal-complete="yes"');
    expect(out).toContain('1,234 KAS (EUR 56.70)');
    expect(out).toContain('30 days from the payment');
    expect(out).toContain(MAINNET_TREASURY_ADDRESS);
    expect(out).toContain('There is no grace period.');
    expect(out).toContain('Everything you deployed and every page you published stays up');
    expect(out).toContain('changes nothing about your tier, your window, or any payment');
    expect(out).toContain(PAY_CONTROL);
    // Order: every disclosure row precedes the control in the markup a person reads.
    const control = out.indexOf(PAY_CONTROL);
    for (const row of ['renewal-disclosure-amount', 'renewal-disclosure-period', 'renewal-disclosure-address', 'renewal-disclosure-expiry', 'renewal-disclosure-optout']) {
      expect(out.indexOf(row), row).toBeGreaterThan(-1);
      expect(out.indexOf(row), `${row} must come before the control`).toBeLessThan(control);
    }
    expect(out).not.toContain('renewal-withheld');
  });

  it('states KAS only when the API served no EUR figure, and still offers the control', async () => {
    const Prompt = await loadPromptWithFlag('1');
    const out = html(Prompt, { status: DUE_LAPSED, quote: QUOTE_KAS_ONLY, onRenew: () => {} });
    expect(out).toContain('1,234 KAS');
    expect(out).not.toContain('EUR');
    expect(out).toContain(PAY_CONTROL);
  });

  it('SIGNING IS UNREACHABLE with the amount missing: Price unavailable, no control, and the reason said', async () => {
    const Prompt = await loadPromptWithFlag('1');
    for (const quote of [QUOTE_NOTHING, null, 'unavailable']) {
      const out = html(Prompt, { status: DUE_LAPSED, quote, onRenew: () => {}, onDisable: () => {} });
      expect(out, JSON.stringify(quote)).toContain('data-renewal-prompt="due"');
      expect(out).toContain('data-renewal-complete="no"');
      expect(out).toContain(PRICE_UNAVAILABLE);
      expect(out).not.toContain(PAY_CONTROL);
      expect(out).not.toContain('Pay again for');
      expect(out).toContain('renewal-withheld');
      expect(out).toContain('the price could not be read');
    }
  });

  it('SIGNING IS UNREACHABLE with the period missing', async () => {
    const Prompt = await loadPromptWithFlag('1');
    const out = html(Prompt, { status: { ...DUE_LAPSED, validity_secs: null }, quote: QUOTE, onRenew: () => {} });
    expect(out).toContain('Period unavailable');
    expect(out).not.toContain(PAY_CONTROL);
    expect(out).toContain('the benefit period could not be read');
  });

  it('SIGNING IS UNREACHABLE with the destination address missing', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_COVEX_RENEWAL_PROMPT', '1');
    vi.doMock('../../config/treasury.js', () => ({ MAINNET_TREASURY_ADDRESS: '' }));
    const Prompt = (await import('../RenewalPrompt.jsx')).default;
    const out = html(Prompt, { status: DUE_LAPSED, quote: QUOTE, onRenew: () => {} });
    expect(out).toContain('Address unavailable');
    expect(out).not.toContain(PAY_CONTROL);
    expect(out).toContain('the payment address could not be read');
  });

  it('SIGNING IS UNREACHABLE with no tier named, and with no handler to reach', async () => {
    const Prompt = await loadPromptWithFlag('1');
    const noTier = html(Prompt, { status: { ...DUE_LAPSED, renewal: { ...DUE_LAPSED.renewal, tier: null } }, quote: QUOTE, onRenew: () => {} });
    expect(noTier).not.toContain(PAY_CONTROL);
    const noHandler = html(Prompt, { status: DUE_LAPSED, quote: QUOTE });
    expect(noHandler).not.toContain(PAY_CONTROL);
  });

  it('shows the disable control only when a signer was provided, and spells the opt-out to match', async () => {
    const Prompt = await loadPromptWithFlag('1');
    const withSigner = html(Prompt, { status: DUE_LAPSED, quote: QUOTE, onRenew: () => {}, onDisable: () => {} });
    expect(withSigner).toContain('data-testid="renewal-disable"');
    expect(withSigner).toContain('ask again below');
    const without = html(Prompt, { status: DUE_LAPSED, quote: QUOTE, onRenew: () => {}, onDisable: null });
    expect(without).not.toContain('data-testid="renewal-disable"');
    expect(without).toContain('connect a wallet that can sign');
  });

  it('never claims that anything renews or charges by itself', async () => {
    // Every sentence about renewal or charging must either deny the automatic version or name
    // the person's own action. This mirrors scripts/check-no-automatic-charge-claims.mjs, which
    // grades the source file; this case grades the RENDERED output, which is what a person reads.
    const Prompt = await loadPromptWithFlag('1');
    const out = html(Prompt, { status: DUE_LAPSED, quote: QUOTE, onRenew: () => {}, onDisable: () => {} });
    const sentences = out.replace(/<[^>]+>/g, ' ').split(/(?<=[.!?])\s+/);
    const BY_ITSELF = /\b(automatic(ally)?|auto|each month|every month|monthly|on its own|for you)\b/i;
    const CHARGE = /\b(renew|renews|renewal|recur|recurring|charge|charged|charges|subscription)\b/i;
    const DENIAL = /\b(no|not|never|nothing|none|without|cannot|unless)\b/i;
    const ACTION = /\b(you (approve|sign|choose|pay)|your own wallet|one tap|you do not)\b/i;
    for (const s of sentences) {
      if (!CHARGE.test(s) || !BY_ITSELF.test(s)) continue;
      expect(DENIAL.test(s) || ACTION.test(s), `claims a charge by itself: ${s.trim()}`).toBe(true);
    }
  });

  it('the shipped copy passes the repository automatic-charge gate, run for real', () => {
    // THE LAYER ABOVE THE RENDER. The case before this one grades the rendered sentences with
    // rules that MIRROR scripts/check-no-automatic-charge-claims.mjs, and a mirror can drift
    // from the thing it reflects. This case runs that script itself, over this repository, and
    // demands exit 0, so "the copy passes the gate" is asserted by the gate rather than by a
    // copy of its reasoning.
    //
    // Exit 2 is the script's "could not observe what it grades" verdict and is not a pass here
    // either (AGENTS.md rule 7): a run that found no shipped surface must fail this case rather
    // than quietly satisfy it.
    const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
    const gate = fileURLToPath(
      new URL('../../../../scripts/check-no-automatic-charge-claims.mjs', import.meta.url),
    );
    expect(existsSync(gate), 'the gate must exist before it can be run').toBe(true);
    const run = spawnSync(process.execPath, [gate, '--root', repoRoot], { encoding: 'utf8' });
    const output = `${run.stdout || ''}${run.stderr || ''}`;
    expect(run.error, `the gate could not be run: ${run.error?.message}`).toBeUndefined();
    expect(run.status, `the automatic-charge gate did not pass:\n${output}`).toBe(0);
    // NON-VACUITY. A green that read nothing is not a pass, and this feature's copy is exactly
    // what the gate should be reading, so both counts it reports must be real numbers.
    const shipped = /(\d+) shipped surface/.exec(output);
    const judged = /OK: (\d+) sentence\(s\) about renewal or charging/.exec(output);
    expect(shipped, `the gate must report how much it read:\n${output}`).not.toBeNull();
    expect(Number(shipped[1])).toBeGreaterThan(0);
    expect(judged, `the gate must report how much it judged:\n${output}`).not.toBeNull();
    expect(Number(judged[1])).toBeGreaterThan(0);
    // The timeout is generous because this case spawns a process that walks the whole repository
    // (about eight seconds on a Windows checkout). It is a real timeout and not a skip: if the
    // gate cannot finish, this case fails.
  }, 120_000);

  it('gates only the prompt: the terms paragraph ships unconditionally and never reads the flag', () => {
    const terms = read('../../pages/Terms.jsx');
    const prompt = read('../RenewalPrompt.jsx');
    expect(terms).not.toContain('renewalPrompt/flag.js');
    expect(terms).not.toContain('renewalPromptEnabled');
    expect(prompt).toContain("from '../lib/renewalPrompt/flag.js'");
    expect(prompt).toContain('if (!renewalPromptEnabled()) return null;');
    expect(prompt).toContain('Nothing renews by itself');
  });

  it('takes the destination address from the committed treasury file and nowhere else', () => {
    const prompt = read('../RenewalPrompt.jsx');
    const disclosure = read('../../lib/renewalPrompt/disclosure.js');
    expect(prompt).toContain("from '../config/treasury.js'");
    // No address literal in either file: the shape a literal would take is the shape the
    // treasury module validates, and neither file may carry one.
    expect(prompt).not.toMatch(/kaspa:q[0-9a-z]{50,}/);
    expect(disclosure).not.toMatch(/kaspa:q[0-9a-z]{50,}/);
  });
});
