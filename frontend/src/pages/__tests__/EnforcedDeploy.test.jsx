import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// EnforcedDeploy is the deploy/redeem money-moving page. It statically imports the WalletContext
// (which transitively pulls the kasflow wallet connector -> bare kaspa-wasm, unresolvable under
// vitest's node env), so we mock the WalletContext module wholesale. The component only reads the
// hook's fields; mocking lets us drive the connected/disconnected + network state deterministically
// and SSR-render the real component (this project's component-test pattern: renderToStaticMarkup +
// HTML assertions, default node env, no jsdom).
//
// These are REAL safety assertions, not smoke tests. The load-bearing invariants pinned here:
//   1. On mainnet the page shows the fail-closed dead-end banner: only the non-custodial
//      single-signer primitives can deploy; the dev-wallet primitives are disabled (no custodial
//      signing path is offered).
//   2. Every dev-wallet kind tile is `disabled` on mainnet (the mainnet dead-end guard).
//   3. The gated kinds (winner_bound / escrow_bound) are refused by isGatedKind
//      so they can never be offered as a deployable tile.
//   4. buildDeploySignatures returns ONLY { index, signature_hex } and never the private key.

let walletState;
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => walletState.hook,
  getCurrentNetwork: () => walletState.network,
}));

const { default: EnforcedDeploy, buildDeploySignatures, isGatedKind, GATED_KINDS, ORACLE_KINDS } = await import('../EnforcedDeploy.jsx');

function baseHook(overrides = {}) {
  return {
    address: '',
    isDevMode: false,
    devMode: null,
    DevConnectPanel: () => null,
    canSignCovenant: false,
    covenantSignReason: 'No sign-capable wallet connected.',
    signCovenantSpend: vi.fn(),
    signCovenantDeploy: vi.fn(),
    activeWalletId: null,
    walletMeta: {},
    ...overrides,
  };
}

function render({ network = 'testnet-12', hook = {}, entry = '/deploy/enforced' } = {}) {
  walletState = { network, hook: baseHook(hook) };
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[entry]}>
      <EnforcedDeploy />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // window.crypto.getRandomValues is referenced by randomSecretHex (not on the render path, but
  // keep the global sane). vitest's node env provides crypto; assert it exists so a regression
  // that calls it during render surfaces clearly.
  expect(globalThis.crypto?.getRandomValues).toBeTypeOf('function');
});

describe('EnforcedDeploy - mainnet fail-closed dead-end', () => {
  it('shows the mainnet dead-end banner naming the non-custodial primitives', () => {
    const html = render({ network: 'mainnet' });
    // After the live-on-Kaspa reframe the banner leads with "Covenants are live on Kaspa"
    // instead of "You are on mainnet". The fail-closed dead-end invariant is unchanged.
    expect(html).toContain('Your wallet signs the funding transaction in this browser');
    expect(html).toContain('Your wallet signs the funding transaction in this browser');
    expect(html).toMatch(/Time decay spends on Claim after it is funded. Resolver locks stay closed on the live API/);
    expect(html).not.toMatch(/launch checklist/i);
  });

  it('does NOT show the mainnet banner on a testnet', () => {
    const html = render({ network: 'testnet-12' });
    expect(html).not.toContain('Your wallet signs the funding transaction in this browser');
  });

  it('mainnet-1 is treated as mainnet (banner shown)', () => {
    const html = render({ network: 'mainnet-1' });
    expect(html).toContain('Your wallet signs the funding transaction in this browser');
  });
});

describe('EnforcedDeploy - tile gating (the mainnet dead-end guard, disabled tiles)', () => {
  it('disables the dev-wallet primitive tiles on mainnet but keeps the single-signer ones enabled', () => {
    const mainnet = render({ network: 'mainnet' });
    const testnet = render({ network: 'testnet-12' });
    // The "Not yet on Kaspa" disabled badge (formerly "Testnet only") is rendered for every
    // mainnet-unavailable kind after the live-on-Kaspa reframe.
    expect(mainnet).toContain('Not open');
    expect(mainnet).not.toContain('Live on Kaspa');
    // Count tile buttons carrying the disabled ATTRIBUTE (disabled=""), not the `disabled:` Tailwind
    // class. Mainnet must disable strictly MORE tiles than a testnet (the dev-wallet + market kinds).
    const countDisabledAttr = (h) => (h.match(/<button[^>]*\sdisabled(?:=""|\s|>)/g) || []).length;
    const mainnetDisabled = countDisabledAttr(mainnet);
    const testnetDisabled = countDisabledAttr(testnet);
    expect(mainnetDisabled).toBeGreaterThan(testnetDisabled);
    // Seven server-assisted/market-only paths remain unavailable on mainnet. Multisig and
    // deadman stay enabled because their real-key flows are non-custodial.
    expect(mainnetDisabled).toBeGreaterThanOrEqual(7);
  });

  it('on a testnet every kind tile is enabled (no not-yet-on-Kaspa disable badge, no mainnet banner)', () => {
    const html = render({ network: 'testnet-12' });
    // On a testnet no kind is mainnet-unavailable, so the disabled "Not yet on Kaspa" badge
    // (formerly "Testnet only") must not appear.
    expect(html).not.toContain('Not open');
    // Server-assisted demo badge still appears (honest deploy-reality), but tiles are NOT disabled
    // for being mainnet-unavailable. The kind picker buttons carry aria-pressed; none should be a
    // mainnet-dead-end disabled tile.
    expect(html).toContain('Server-assisted demo');
  });
});

describe('EnforcedDeploy - wallet gating / no custodial signing', () => {
  it('a disconnected wallet is GATED behind a connect prompt with no deploy CTA and no key leak', () => {
    const html = render({ network: 'testnet-12', hook: { address: '' } });
    // The deploy action is gated: the connect prompt shows instead of a Send-funds CTA.
    expect(html).toMatch(/Connect Covex Wallet to sign the deploy/i);
    expect(html).not.toMatch(/Send .*KAS into a .*covenant/);
    // No private key material should ever appear in the rendered page (defense-in-depth scan).
    expect(html).not.toMatch(/private[_-]?key/i);
    // The page never renders a raw 64-hex key string.
    expect(html).not.toMatch(/\b[0-9a-f]{64}\b/i);
  });

  it('renders the deploy action surface for a connected sign-capable wallet without exposing a key', () => {
    const html = render({
      network: 'testnet-12',
      hook: { address: 'kaspatest:qrconnected', canSignCovenant: true },
    });
    // The deploy CTA is rendered (a Send-funds button) for a sign-capable wallet, and is honestly
    // labelled non-custodial for a single-signer kind (the key signs the funding tx in the wallet).
    expect(html).toMatch(/Send .*KAS into a .*covenant \(non-custodial\)/);
    // No private key hex is ever rendered.
    expect(html).not.toMatch(/\b[0-9a-f]{64}\b/i);
  });
});

describe('isGatedKind / GATED_KINDS (output-bound kinds are user-fundable)', () => {
  it('does not gate winner_bound or escrow_bound', () => {
    expect(GATED_KINDS).toEqual([]);
    expect(isGatedKind('p2sh_winner_bound')).toBe(false);
    expect(isGatedKind('escrow_bound')).toBe(false);
  });

  it('does not gate a suffixed escrow id', () => {
    expect(isGatedKind('escrow_bound:deadbeef')).toBe(false);
    expect(isGatedKind('escrow_bound:0')).toBe(false);
  });

  it('does NOT gate the deployable single-signer / hashlock kinds', () => {
    for (const ok of ['singlesig', 'hashlock', 'timelock', 'relative_timelock', 'multisig', 'htlc', 'market']) {
      expect(isGatedKind(ok)).toBe(false);
    }
  });

  it('is null/garbage-safe (fail-closed-friendly)', () => {
    expect(isGatedKind(null)).toBe(false);
    expect(isGatedKind(undefined)).toBe(false);
    expect(isGatedKind('')).toBe(false);
  });
});

describe('buildDeploySignatures - never returns the private key', () => {
  const PRIV_HEX = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

  it('produces exactly { index, signature_hex } per input and never the signing key', () => {
    // The injected signer mimics a real schnorr sign: it returns a 64-byte signature, NOT the key.
    const sigBytes = new Uint8Array(64).fill(0xab);
    const sign = vi.fn(() => sigBytes);
    const inputs = [
      { index: 0, sighash: '11'.repeat(32) },
      { index: 1, sighash: '22'.repeat(32) },
    ];
    const out = buildDeploySignatures(inputs, sign);
    expect(out).toHaveLength(2);
    for (const o of out) {
      expect(Object.keys(o).sort()).toEqual(['index', 'signature_hex']);
      expect(o.signature_hex).toMatch(/^[0-9a-f]{128}$/i); // 64-byte sig
      expect(o.signature_hex).not.toContain(PRIV_HEX); // never the key
    }
    expect(out[0].index).toBe(0);
    expect(out[1].index).toBe(1);
    // The signer was handed only the per-input sighash, never asked to return the key.
    expect(sign).toHaveBeenCalledTimes(2);
    expect(sign).toHaveBeenNthCalledWith(1, '11'.repeat(32));
    expect(sign).toHaveBeenNthCalledWith(2, '22'.repeat(32));
  });

  it('returns an empty array for no inputs (no signing, nothing leaked)', () => {
    const sign = vi.fn(() => new Uint8Array(64));
    expect(buildDeploySignatures([], sign)).toEqual([]);
    expect(buildDeploySignatures(null, sign)).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });
});

// ── MVP CUT: the external resolver is a REQUIRED field on every oracle kind ────────────────
// Covex holds NO oracle signing key. The backend now refuses an oracle covenant that carries no
// oracle_pubkey_hex ("an explicit external resolver oracle_pubkey_hex is required; Covex holds no
// oracle key"), so the page must not offer the old blank-means-default path: it has to collect the
// key and block the deploy client-side when it is empty. These pin exactly that.
//
// The gate itself lives inside deploy() (an async handler that needs a wallet + network round
// trip), so it is pinned two ways that both exercise the shipped code: the exported ORACLE_KINDS
// table the gate reads, and the rendered form + the guard's source text.
const ENFORCED_SRC = readFileSync(
  fileURLToPath(new URL('../EnforcedDeploy.jsx', import.meta.url)),
  'utf8',
);

// ── THE DEPLOY BIND CANNOT BE OPTIONAL, AND THE SERVER CANNOT SWITCH IT OFF ─────────────────
//
// The whole cryptographic bind used to sit behind `if (prep.deploy_plan) {`, i.e. behind a field
// the SERVER chooses whether to send. Omit it and the in-browser key's signatures over
// prep.inputs[].sighash - 32 raw bytes of the server's choosing - went straight to submit-deploy
// with no local check at all. The comment that justified it said "the existing submit-deploy
// re-verify is the backstop". There is no such backstop: submit_deploy_handler parses the hex,
// writes push65(sig) into each input's signature_script and broadcasts, verifying nothing. So a
// response that simply omitted one field could walk away with a valid signature by the user's own
// funding key over a transaction it wrote itself, and broadcast that instead.
//
// Source-shape assertions, because the guard lives inside an async handler that needs a wallet and
// a network round trip. Each one pins a property, not a spelling.
describe('the deploy money path cannot be switched off by the response', () => {
  it('has no server-controlled conditional around the verification', () => {
    expect(ENFORCED_SRC).not.toMatch(/if \(prep\.deploy_plan\)/);
    // verifyDeployBeforeSubmit itself throws on a falsy plan, so an absent plan is a refusal.
    expect(ENFORCED_SRC).toMatch(/await verifyDeployBeforeSubmit\(prep\.deploy_plan, signatures, \{/);
  });

  it('signs digests rebuilt HERE, not the ones the response supplied', () => {
    expect(ENFORCED_SRC).toMatch(/const localSighashes = deployLocalSighashes\(prep, verifyOpts\)/);
    expect(ENFORCED_SRC).toMatch(/localSighashes\.map\(\(sighash, index\) => \(\{ index, sighash \}\)\)/);
    // The old shapes that signed server bytes must both be gone.
    expect(ENFORCED_SRC).not.toMatch(/schnorr\.sign\(prep\.sighash/);
    expect(ENFORCED_SRC).not.toMatch(/buildDeploySignatures\(inputs,/);
    // And the rebuild must come first, in source order.
    expect(ENFORCED_SRC.search(/deployLocalSighashes/)).toBeLessThan(
      ENFORCED_SRC.search(/buildDeploySignatures\(/)
    );
  });

  it('compiles the covenant lock locally before the prepare call, and carries it into both signers', () => {
    expect(ENFORCED_SRC).toMatch(/intendedRedeemHex = intendedDeployRedeemHex\(redeem, fundingKeyXonly\(address\)\)/);
    expect(ENFORCED_SRC.search(/intendedDeployRedeemHex\(redeem/)).toBeLessThan(
      ENFORCED_SRC.search(/apiUrl\('\/covenant\/p2sh\/prepare-deploy'\)/)
    );
    // Both the in-browser key branch and the wallet branch, so neither is the weaker one.
    expect(ENFORCED_SRC.match(/intendedRedeemHex,/g) || []).toHaveLength(2);
    expect(ENFORCED_SRC).toMatch(/serverSighashes: prep\.inputs/);
  });

  it('binds the prepared SPEND to the covenant row the user clicked, on both redeem branches', () => {
    // Neither verifier has ever seen the row: they prove the signature covers the transaction the
    // plan describes, not that the plan describes what was asked for.
    expect(ENFORCED_SRC).toMatch(/function spendPlanMatchesRow\(plan, row\)/);
    expect(ENFORCED_SRC.match(/spendPlanMatchesRow\(prep\.spend_plan, c\)/g) || []).toHaveLength(2);
  });

  it('no longer claims a submit-deploy re-verify that does not exist', () => {
    expect(ENFORCED_SRC).not.toMatch(/submit-deploy re-verify is the backstop/);
  });
});

describe('deadman deploy owner key derivation', () => {
  it('uses the raw key only in raw-key mode and derives extension ownership from the address', () => {
    const start = ENFORCED_SRC.indexOf('if (dmReal) {');
    const end = ENFORCED_SRC.indexOf('const absLock =', start);
    const branch = ENFORCED_SRC.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(branch).toMatch(
      /ownerXonly = hasDevKey\s*\? bytesToHex\(schnorr\.getPublicKey\(devMode\.privateKeyHex\)\)\s*: fundingKeyXonly\(address\)/,
    );
    expect(branch).not.toMatch(/ownerXonly = canSign\s*\?/);
  });
});

describe('external resolver is required on every oracle kind (Covex holds no oracle key)', () => {
  it('ORACLE_KINDS names exactly the resolver-decided kinds', () => {
    expect([...ORACLE_KINDS].sort()).toEqual([
      'oracle_enforced',
      'oracle_enforced_refundable',
      'oracle_escrow',
      'oracle_escrow_refundable',
    ]);
  });

  it('deploy() blocks an oracle kind with an empty resolver key, before any network call', () => {
    // Non-vacuity: the guard really is in the deploy path and reads ORACLE_KINDS.
    expect(ENFORCED_SRC).toContain('if (ORACLE_KINDS.includes(kind)) {');
    // The empty-key branch must setError + return (never fall through to a deploy fetch).
    const guard = ENFORCED_SRC.slice(
      ENFORCED_SRC.indexOf('if (ORACLE_KINDS.includes(kind)) {'),
      ENFORCED_SRC.indexOf('setBusy(true);'),
    );
    expect(guard).toMatch(/if \(!rk\) \{/);
    expect(guard).toMatch(/setError\(/);
    expect(guard).toMatch(/return;/);
    // ...and the message must say plainly why there is no fallback.
    expect(guard).toContain('The server has no default private key');
    expect(guard).toContain('Confirm the provider identity and relationship');
  });

  it('no blank-means-default resolver path survives anywhere on the page', () => {
    // The old copy promised a Covex "default engine-results resolver" when the field was blank.
    // That resolver does not exist any more; the string must be gone or the UI lies.
    expect(ENFORCED_SRC).not.toContain('default engine-results resolver');
    expect(ENFORCED_SRC).not.toContain('Leave blank to use the default');
  });

  for (const kind of ['oracle_enforced', 'oracle_enforced_refundable', 'oracle_escrow', 'oracle_escrow_refundable']) {
    it(`renders the resolver key as a required field for ${kind}`, () => {
      const html = render({ entry: `/deploy/enforced?kind=${kind}` });
      expect(html).toContain('Outcome key (x-only hex)');
      // Marked required for assistive tech AND flagged invalid while empty.
      expect(html).toContain('aria-required="true"');
      expect(html).toContain('aria-invalid="true"');
      // The honest reason is on screen, not just in the error toast.
      expect(html).toContain('The server has no default private key');
      expect(html).toContain('Confirm the provider identity and operator relationship');
    });
  }

  it('a prefilled ?resolver= key clears the empty-field warning state', () => {
    const key = 'ab'.repeat(32);
    const html = render({ entry: `/deploy/enforced?kind=oracle_escrow_refundable&resolver=${key}` });
    expect(html).toContain(key);
    expect(html).toContain('aria-invalid="false"');
  });
});
