import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let walletState;
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => walletState,
  getCurrentNetwork: () => 'mainnet',
}));
walletState = {
  address: '',
  isDevMode: false,
  devMode: null,
  DevConnectPanel: () => null,
  canSignCovenant: false,
  covenantSignReason: '',
  signCovenantSpend: vi.fn(),
  signCovenantDeploy: vi.fn(),
  activeWalletId: null,
  walletMeta: {},
};

const { default: EnforcedDeploy } = await import('../EnforcedDeploy.jsx');

const SRC = readFileSync(
  fileURLToPath(new URL('../EnforcedDeploy.jsx', import.meta.url)),
  'utf8',
).replace(/\r\n/g, '\n');

function renderClaim() {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/claim']}>
      <EnforcedDeploy claimOnly />
    </MemoryRouter>,
  );
}

describe('/claim is a form, not a hero', () => {
  const html = renderClaim();

  it('puts the fields and the non-custodial spend action on the first screen', () => {
    const title = html.search(/Claim a <span[^>]*>covenant<\/span>/);
    const redeem = html.indexOf('Redeem script hex');
    const tx = html.indexOf('Funding tx id');
    const index = html.indexOf('Output index');
    const kind = html.indexOf('data-claim-selected="Your key"');
    const dest = html.indexOf('Destination address');
    const cta = html.indexOf('Review the spend in your wallet');
    expect(title).toBeGreaterThanOrEqual(0);
    expect(redeem).toBeGreaterThan(title);
    expect(tx).toBeGreaterThan(redeem);
    expect(index).toBeGreaterThan(tx);
    expect(dest).toBeGreaterThan(index);
    expect(kind).toBeGreaterThan(dest);
    expect(cta).toBeGreaterThan(kind);
    expect(html).toContain('value="0"');
    expect(html).toContain('value="singlesig"');
    expect(html).toContain('data-claim-form="1"');
    expect(html).toContain('data-claim-step="detail"');
    const typeButtons = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0]);
    const oneSignature = typeButtons.find((button) => button.includes('data-claim-type="singlesig"'));
    expect(oneSignature).toContain('aria-pressed="true"');
    expect(oneSignature).toContain('Your key');
    expect(html).toContain('aria-label="Choose a lock"');
    expect(html).toContain('Choose a different lock');
    // Declutter pass: only locks this page can spend are offered. The fold of
    // dim chips for locks it cannot spend, and the fold that repeated the chip list, are gone.
    expect(typeButtons.filter((button) => button.includes('data-claim-type=')).length).toBe(13);
    expect(typeButtons.filter((button) => button.includes('data-claim-closed="1"')).length).toBe(0);
    expect(html).toContain('Conditional outcome');
    expect(html).toContain('Ticket refund');
    expect(html).toContain('Time decay');
    expect(html).not.toContain('Locks this page does not spend');
    expect(html).not.toContain('Two-ticket pool');
    expect(html).not.toContain('Chess proof');
    expect(html).not.toContain('Resolver escrow');
    expect(html).not.toContain('A dim chip cannot.');
    expect(html).toContain('data-claim-types="open"');
    expect(html).toContain('This browser signs the spend. The key is never sent.');
    expect(html).not.toContain('What this page can spend');
    expect(html).toContain('Kaspa accepts a redeem script, not a fixed menu.');
    expect(html).not.toContain('fourteen locks');
    expect(html).not.toContain('Pay one named key stays closed on mainnet until output binding is enabled.');
    expect(html).not.toContain('Refreshing lock stays closed on mainnet until this lock is prepared and output binding is enabled.');
    expect(html).not.toContain('Refreshing lock stays closed on mainnet because Covex cannot prepare this lock.');
    expect(html).toContain('One signature from the key that can spend this output opens it.');
    expect(html).toContain('data-claim-wallet="missing"');
    expect(html).toContain('Connect Covex Wallet from the header. It signs in this browser.');
    expect(html).not.toContain('data-claim-step="ready"');
    expect(html).not.toContain('detail-hero-enhanced');
    expect(html).not.toContain('covex-aurora');
    expect(html).not.toContain('text-emerald-400');
    expect(html).not.toContain('Spend any deterministic');
    expect(SRC).toContain('function fundingTxError');
    expect(SRC).toContain("aria-invalid={txIdError ? 'true' : undefined}");
    expect(SRC).toContain('id="funding-tx-error"');
    expect(SRC).toContain('aria-label={done ? \'Copied\' : \'Copy\'}');
  });

  it('links offline signing to Recover and does not ask for key material', () => {
    expect(html).toContain('Offline or air-gapped signing is on');
    expect(html).toContain('href="/recover"');
    expect(html).toContain('>Recover<');
    expect(html).not.toMatch(/placeholder="[^"]*(seed phrase|mnemonic|\bWIF\b|private key)/i);
    expect(html).not.toMatch(/aria-label="[^"]*(seed phrase|mnemonic|\bWIF\b|private key)/i);
    expect(SRC).not.toMatch(/\bWIF\b/);
    expect(SRC).not.toMatch(/mnemonic/i);
    expect(SRC).not.toMatch(/seed phrase/i);
  });

  it('opens the kind and branch an Atlas spend link names', () => {
    const deadman = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=deadman&branch=heir']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(deadman).toContain('data-claim-kind="deadman"');
    expect(deadman).toContain('data-claim-branch="heir"');
    expect(deadman).toContain('The heir signature spends this after the time lock in the script.');
    const deadmanButtons = [...deadman.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0]);
    const heirPath = deadmanButtons.find((button) => button.includes('data-branch="heir"'));
    const ownerPath = deadmanButtons.find((button) => button.includes('data-branch="owner"'));
    expect(heirPath).toContain('aria-pressed="true"');
    expect(heirPath).toContain('Heir after the lock');
    expect(ownerPath).toContain('aria-pressed="false"');
    expect(ownerPath).toContain('>Owner<');
    expect(deadmanButtons.find((button) => button.includes('data-claim-type="deadman"'))).toContain('aria-pressed="true"');
    const channel = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=channel&branch=cooperative_close']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(channel).toContain('data-claim-kind="channel"');
    expect(channel).toContain('data-claim-branch="close"');
    const relative = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=rcsv&branch=spend']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(relative).toContain('data-claim-kind="relative_timelock"');
    expect(relative).toMatch(/data-claim-type="relative_timelock"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-claim-type="relative_timelock"/);
    expect(relative).toContain('data-claim-branch=""');
    expect(relative).toContain('The node rejects this spend until the relative time lock in the script has matured. Connect Covex Wallet from the header. It signs in this browser.');
    expect(relative).not.toContain('on the next page');
    const unknown = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=not-a-kind&branch=heir']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(unknown).toContain('data-claim-kind="singlesig"');
    expect(unknown).toContain('data-claim-branch=""');
    const closed = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=keep']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(closed).toContain('data-claim-kind="singlesig"');
    expect(closed).not.toContain('data-claim-type="keep"');
    expect(closed).not.toContain('data-claim-closed="1"');
    const outcome = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=binary_oracle_select']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(outcome).toContain('data-claim-kind="binary_oracle_select"');
    expect(outcome).toContain('The YES key spends this when the YES secret is revealed.');
    expect(outcome).toContain('aria-label="Preimage"');
    const ticket = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=parimutuel_bid']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(ticket).toContain('data-claim-kind="parimutuel_bid"');
    expect(ticket).toContain('This page returns the ticket after it ages. It does not settle a roster.');
    expect(ticket).not.toContain('aria-label="Preimage"');
    const heirAlias = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=deadman&branch=refund']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(heirAlias).toContain('data-claim-branch="heir"');
    expect(heirAlias).toContain('The heir signature spends this after the time lock in the script.');
    const noSide = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=binary_oracle_select&branch=revealB']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(noSide).toContain('data-claim-branch="reveal_b"');
    expect(noSide).toContain('The NO key spends this when the NO secret is revealed.');
    const decay = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/claim?kind=timedecay&branch=after']}>
        <EnforcedDeploy claimOnly />
      </MemoryRouter>,
    );
    expect(decay).toContain('data-claim-kind="timedecay"');
    expect(decay).toContain('data-claim-branch="after"');
    expect(decay).toContain('After the lock DAA, 1 of 2 named keys can spend.');
  });

  it('keeps the same external spend wiring', () => {
    const start = SRC.indexOf('function interactExternal()');
    const end = SRC.indexOf('function downloadRecoveryBundle', start);
    const body = SRC.slice(start, end);
    expect(body).toContain('redeem_script_hex: ext.redeem_script_hex.trim()');
    expect(body).toContain('tx: ext.tx.trim()');
    expect(body).toContain('const index = safeUint(ext.outpoint)');
    expect(body).toContain('index === null || index > 0xffffffff');
    expect(body).toContain('outpoint_index: index');
    expect(body).not.toContain('Number(ext.outpoint) || 0');
    expect(body).toContain('const closed = claimKindClosed(ext.kind);');
    expect(SRC).toContain("preimage: typeof initialRedeem.preimage === 'string' ? initialRedeem.preimage : ''");
    expect(SRC).not.toContain(': prev.preimage');
    expect(body).toContain('kind: spendKind');
    expect(body).toContain('branch: spendBranch');
    expect(body).toContain('claimApiKind(ext.kind)');
    expect(SRC).toContain("base === 'relative_timelock' ? 'rcsv' : base");
    expect(SRC).toContain('return opts[0] || null;');
    expect(body).toContain('destOverride: ext.dest.trim() || null');
    expect(body).toContain('redeem(c)');
    expect(html.match(/Review the spend in your wallet/g)).toHaveLength(1);
  });

  it('follows the wallet that is already connected', () => {
    const saved = {
      address: walletState.address,
      canSignCovenant: walletState.canSignCovenant,
      isDevMode: walletState.isDevMode,
      devMode: walletState.devMode,
    };
    try {
      walletState.address = 'kaspa:qqshortaddr';
      walletState.canSignCovenant = true;
      walletState.isDevMode = false;
      walletState.devMode = null;
      const ready = renderToStaticMarkup(
        <MemoryRouter initialEntries={['/claim']}>
          <EnforcedDeploy claimOnly />
        </MemoryRouter>,
      );
      expect(ready).toContain('data-claim-wallet="ready"');
      expect(ready).toContain('The connected wallet kaspa:qqshortaddr signs this in this browser.');
      expect(ready).not.toContain('from the header');
      walletState.canSignCovenant = false;
      const unable = renderToStaticMarkup(
        <MemoryRouter initialEntries={['/claim']}>
          <EnforcedDeploy claimOnly />
        </MemoryRouter>,
      );
      expect(unable).toContain('data-claim-wallet="unable"');
      expect(unable).toContain('This wallet cannot sign the spend here. Use Recover.');
      expect(unable).not.toContain('It signs in this browser');
    } finally {
      walletState.address = saved.address;
      walletState.canSignCovenant = saved.canSignCovenant;
      walletState.isDevMode = saved.isDevMode;
      walletState.devMode = saved.devMode;
    }
  });
});
