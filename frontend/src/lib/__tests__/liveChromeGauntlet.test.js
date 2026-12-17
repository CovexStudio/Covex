import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const button = read('../../components/WalletButton.jsx');
const manifest = read('../../../public/manifest.json');
const walletCss = read('../../../../wallet/web/style.css');
const walletManifest = read('../../../../wallet/web/manifest.webmanifest');
const market = read('../marketOwnership.js');
const events = read('../eventWebsite.js');
const explorer = read('../../pages/Explorer.jsx');

describe('live chrome gauntlet', () => {
  it('Connect is a wallet card, not a dump of captions', () => {
    expect(button).toContain('wallet-choice-orb');
    expect(button).toContain('Open Covex Wallet');
    expect(button).not.toMatch(/Funds and spends covenants here/);
    const drawer = button.slice(button.indexOf('id="wallet-connect-dialog"'), button.indexOf('aria-label="Connect wallet"'));
    expect(drawer.length).toBeGreaterThan(200);
    expect(drawer).not.toContain('wallet-connect-recover');
    expect(drawer).not.toContain('MobileConnectHelp');
  });

  it('does not put Open app in the product chrome', () => {
    const app = read('../../App.jsx');
    expect(app).not.toContain('InstallAppButton');
    expect(read('../../pages/CovenantInteractive.jsx')).not.toContain('InstallAppButton');
  });

  it('hosted wallet is a 420px sheet with a quiet wordmark', () => {
    expect(walletCss).toContain('max-width: 420px');
    expect(walletCss).toContain('height: 28px');
    expect(walletCss).toContain('text-transform: uppercase');
    expect(walletManifest).toContain('web+covex-wallet');
    expect(walletManifest).toContain('focus-existing');
  });

  it('Explore no longer hides Studio outcome pages as market listings', () => {
    expect(market).toContain('publicationNeedsMarketCheck = !!explicitMarketId || isLegacyOraclePublication');
    expect(events).toContain("new Set(['parimutuel_bid', 'zk_market_escrow'])");
    expect(explorer).toContain('id="explorer-search"');
    expect(explorer).not.toContain("label: 'All'");
    // Owner rule t55u: no house outcome pages or hall cards on Explore.
    expect(explorer).not.toContain('OUTCOME_STANDING');
    expect(explorer).not.toContain('MAKER_STANDING');
    expect(walletCss).not.toMatch(/minmax\(280px,\s*1fr\)/);
    expect(walletCss).toContain('.brand-product { display: none; }');
    const hosted = read('../../wallet/hosted/hostedProvider.js');
    expect(hosted).toContain('SILENT_READ_TYPES');
    expect(hosted).toContain('GET_BALANCE');
    expect(hosted).toContain('if (!create) return false');
    expect(hosted).toContain('userActivation');
    expect(explorer).toContain('websiteRows');
    expect(explorer).toContain('hasStudioUI(c, studioCatalog)');
    expect(explorer).toContain('c.interactive && !isClosedPlayEvent(c)');
    expect(explorer).toContain('exploreCardLive');
    expect(explorer).toContain('catalog={st}');
    expect(explorer).toContain('kind={c.redeem_kind}');
    expect(read('../../lib/puckConfig.jsx')).toContain('data-site-face={siteFace}');
    expect(read('../../components/EventStudioCard.jsx')).toContain('data-event-face={face.id}');
    expect(explorer).toContain('useMainnetTipDaa');
    expect(explorer).toContain('usePaidCreatorCovenants');
    expect(explorer).toContain('hop >= 1');
    expect(explorer).toContain('p2shFollow');
    expect(explorer).toContain('followLiveP2sh');
    expect(explorer).toContain('liveReadingWithFollow');
    expect(explorer).not.toContain('...makerStanding');
    const button = read('../../components/WalletButton.jsx');
    expect(button).toContain('id="wallet-account-popover"');
    expect(button).not.toContain('overflow-y-auto rounded-2xl border border-white/10 bg-[#0c0c12]');
    // 2026-11-30: the account menu is one quiet card (wallet-menu).
    expect(button).toMatch(/wallet-menu-pop[a-z- ]* absolute/); // the menu is portaled (wallet-menu-portal) since the iPhone header pass
    expect(button).toContain('overflow-visible');
    expect(button).not.toContain('max-h-[min(28rem,calc(100dvh-5.5rem))]');
    const ctx = read('../../components/WalletContext.jsx');
    expect(ctx).toContain("activeWalletId === 'CovexWeb'");
    expect(ctx).not.toContain('reconnectHostedWallet');
  });

  it('covenant pages keep one Details control that opens the terminal', () => {
    const page = read('../../pages/CovenantInteractive.jsx');
    const term = read('../../components/SiteTerminal.jsx');
    expect(page).toContain('hideDock');
    expect(page).toContain('setSiteDetails');
    const bar = read('../../components/ExploreReturn.jsx');
    const rail = read('../../components/DetailsRail.jsx');
    expect(bar).toContain('SiteTerminalInspectButton');
    expect(bar).toContain('data-details-rail="1"');
    expect(bar).not.toMatch(/from ['"]\.\/SiteTerminal\.jsx['"]/);
    expect(rail).toContain('SiteTerminalInspectButton');
    expect(rail).toContain("from './SiteTerminalInspectButton.jsx'");
    expect(rail).not.toMatch(/from ['"]\.\/SiteTerminal\.jsx['"]/);
    expect(page).toContain('MassPlayBar');
    expect(page).toContain("liveProfile?.kind === 'raffle_ten'");
    expect(page).toContain('handleRaffleTicketBuy');
    expect(page).toContain('buyPublishedRaffleTicket');
    expect(page).not.toContain('RaffleHall');
    expect(page).toContain('ReuseLock');
    expect(page).toContain('pageId={String(id || \'\')');
    expect(term).toContain('hideDock');
    expect(term).toContain('aria-label="Details"');
    expect(term).toContain('data-site-terminal="act"');
    expect(term).toContain('data-site-terminal="disclosure"');
    expect(term).toContain('aria-label="Covenant command"');
    expect(term).toContain('VisualBoard');
    expect(term).toContain('kind: \'motd\'');
    expect(term).not.toContain('Type dump');
    expect(term).not.toContain('readOnly');
    expect(term).not.toContain('Tab completes');
    expect(term).not.toContain('help | status | buy');
  });
});
