import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ATH_NO_TX,
  CHESS_EVENT_TX,
  closedChessWebsiteHtml,
  closedMakerPageHtml,
  closedMakerSnapshot,
  closedTicketSnapshot,
  closedTicketWebsiteHtml,
  FOMC_NO_TX,
  iframeDeployPaused,
  MAKER_PAGE_CLOSED_NOTE,
  iframeSpendRecoveryUrl,
  studioDisplaySentence,
  depositClosedNote,
  ticketDepositClosed,
  TICKET_DEPOSIT_CLOSED_NOTE,
  ZK_DEPOSIT_CLOSED_NOTE,
  websiteActionNotice,
  WEBSITE_LOCK_PAUSE,
  WEBSITE_MOVE_NOTE,
  WEBSITE_OUTCOME_NOTE,
  WEBSITE_SPEND_NOTE,
} from '../eventWebsite.js';

const chessApp = readFileSync(new URL('../../../public/vendor/chess.browser.js', import.meta.url), 'utf8')
  .slice(readFileSync(new URL('../../../public/vendor/chess.browser.js', import.meta.url), 'utf8').lastIndexOf('window.__cvxChessApp'));
const bridge = readFileSync(new URL('../../../public/custom-ui-bridge.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');

describe('event website clicks', () => {
  it('opens a chess table without creating a lock', () => {
    const open = chessApp.slice(chessApp.indexOf("$('openBtn').onclick"), chessApp.indexOf("$('joinBtn').onclick"));
    const join = chessApp.slice(chessApp.indexOf("$('joinBtn').onclick"), chessApp.indexOf("$('readyBtn').onclick"));
    expect(open).not.toContain('Covex.deploy');
    expect(open).toContain('Covex.stateSet');
    expect(open).toContain('This does not lock KAS.');
    expect(join).not.toContain('Covex.send');
    expect(join).not.toContain('Covex.deploy');
    expect(join).toContain('Covex.stateSet');
    expect(chessApp).toContain('Open a table');
    expect(chessApp).toContain(WEBSITE_MOVE_NOTE);
    expect(chessApp).not.toContain("board.classList.add('hidden')");
    expect(chessApp).toContain("photo.style.display = 'none'");
  });

  it('shows a parent refusal inside the creator page', () => {
    expect(bridge).toContain("d.type !== 'COVENANT_NOTICE'");
    expect(bridge).toContain('showWebsiteNotice');
  });

  it('serves the chess covenant page as a closed notice', () => {
    const html = closedChessWebsiteHtml();
    expect(html).toContain('Winner payout stays closed because the script cannot pay the winner from that coin.');
    expect(html).toContain('This page does not lock KAS and does not pay a winner.');
    expect(html).not.toContain('Lock KAS and wait');
    expect(html).not.toContain('Pay winner');
    expect(html).not.toContain('Winner takes');
    expect(html).not.toContain('custom-ui-bridge');
    expect(html).not.toContain('<script');
    expect(page).toContain('closedChessWebsiteHtml()');
    const send = page.slice(page.indexOf('const handleStudioSend ='), page.indexOf('const handleStudioSpend ='));
    expect(send.indexOf('CHESS_EVENT_TX')).toBeGreaterThan(-1);
    expect(send.indexOf('CHESS_EVENT_TX')).toBeLessThan(send.indexOf('sendKaspa'));
    const spend = page.slice(page.indexOf('const handleStudioSpend ='), page.indexOf('const routeCovenantIntent ='));
    expect(spend.indexOf('CHESS_EVENT_TX')).toBeGreaterThan(-1);
    expect(spend.indexOf('CHESS_EVENT_TX')).toBeLessThan(spend.indexOf('prepare-spend'));
  });

  it('serves the opposite ticket pages as a closed notice', () => {
    for (const html of [closedTicketSnapshot(ATH_NO_TX), closedTicketSnapshot(FOMC_NO_TX), closedTicketWebsiteHtml('Kaspa ATH 2026')]) {
      expect(html).toContain(TICKET_DEPOSIT_CLOSED_NOTE);
      expect(html).not.toContain('Buy Yes');
      expect(html).not.toContain('data-covex-bet');
      expect(html).not.toContain('custom-ui-bridge');
      expect(html).not.toContain('<script');
    }
    // Owner rule t55u: the closed notice names no house market.
    expect(closedTicketSnapshot(ATH_NO_TX)).not.toContain('Kaspa ATH 2026');
    expect(closedTicketSnapshot(FOMC_NO_TX)).not.toContain('Bitcoin 78k at FOMC');
    expect(closedTicketSnapshot(ATH_NO_TX)).toContain('This covenant');
    expect(closedTicketSnapshot(CHESS_EVENT_TX)).toBe('');
    expect(page).toContain('closedTicketSnapshot(tx)');
    expect(page).toContain('data-ticket-deposit="closed"');
    expect(page).toContain('ticketDepositClosed(covenant)');
    const execute = page.slice(page.indexOf('const handleExecute = useCallback('), page.indexOf('const replyToFrame ='));
    expect(execute.indexOf('ticketDepositClosed(covenant)')).toBeGreaterThan(-1);
    expect(execute.indexOf('ticketDepositClosed(covenant)')).toBeLessThan(execute.indexOf('prepareWalletWindow()'));
    expect(execute).not.toContain('Chess seats are random');
    expect(execute).not.toContain('/chess?stake=');
    expect(ticketDepositClosed({ tx_id: ATH_NO_TX, redeem_kind: 'hashlock' })).toBe(true);
    expect(ticketDepositClosed({ tx_id: FOMC_NO_TX, redeem_kind: 'hashlock' })).toBe(true);
    expect(ticketDepositClosed({ tx_id: CHESS_EVENT_TX, redeem_kind: 'hashlock' })).toBe(true);
    expect(ticketDepositClosed({ tx_id: 'ab'.repeat(32), redeem_kind: 'parimutuel_bid:432000' })).toBe(true);
    expect(ticketDepositClosed({ tx_id: 'ab'.repeat(32), redeem_kind: 'binary_oracle_select:309370' })).toBe(false);
    expect(ticketDepositClosed({ tx_id: 'ab'.repeat(32), redeem_kind: 'zk_market_escrow:432000' })).toBe(true);
    expect(ticketDepositClosed({ tx_id: 'ab'.repeat(32), redeem_kind: 'hashlock' })).toBe(false);
    expect(ticketDepositClosed({ tx_id: 'ab'.repeat(32), redeem_kind: 'timelock:1' })).toBe(false);
    expect(depositClosedNote({ redeem_kind: 'zk_market_escrow:432000' })).toBe(ZK_DEPOSIT_CLOSED_NOTE);
    expect(depositClosedNote({ redeem_kind: 'parimutuel_bid:432000' })).toBe(TICKET_DEPOSIT_CLOSED_NOTE);
    expect(depositClosedNote({ tx_id: ATH_NO_TX, redeem_kind: 'hashlock' })).toBe(TICKET_DEPOSIT_CLOSED_NOTE);
    expect(TICKET_DEPOSIT_CLOSED_NOTE).not.toMatch(/\b(bet|wager|odds|pot|jackpot|players|casino)\b/i);
    expect(ZK_DEPOSIT_CLOSED_NOTE).not.toMatch(/\b(bet|wager|odds|pot|jackpot|players|casino)\b/i);
    expect(page).toContain('ZK market is not open');
    expect(page).toContain('depositClosedNote(covenant)');
  });

  it('replaces a stored attestor-settlement sentence with the page limit', () => {
    expect(studioDisplaySentence('Live signed quote. The named attestor settles the question.')).toBe('The signed quote on this page is a display. This page will not broadcast a settlement.');
    expect(studioDisplaySentence('The owner can refresh this lock.')).toBe('The owner can refresh this lock.');
  });

  it('replaces a maker document that would create another lock', () => {
    const html = closedMakerPageHtml();
    expect(html).toContain(MAKER_PAGE_CLOSED_NOTE);
    expect(html).not.toContain('Lock your own vault');
    expect(html).not.toContain('Arm your own switch');
    expect(html).not.toContain('Seal a payment');
    expect(html).not.toContain('COVENANT_DEPLOY');
    expect(html).not.toContain('<script');
    expect(MAKER_PAGE_CLOSED_NOTE).not.toMatch(/\b(bet|wager|odds|pot|jackpot|players|casino|predict(?:s|ed|ing|ion|ions)?)\b/i);
    const stored = '<button>Lock your own vault</button><script>parent.postMessage({ type: \'COVENANT_DEPLOY\' })</script>';
    expect(closedMakerSnapshot({ redeem_kind: 'timelock:1', custom_ui_html: stored })).toBe(html);
    expect(closedMakerSnapshot({ redeem_kind: 'deadman', custom_ui_html: stored })).toBe(html);
    expect(closedMakerSnapshot({ redeem_kind: 'htlc:1', custom_ui_html: stored })).toBe(html);
    expect(closedMakerSnapshot({ redeem_kind: 'timelock:1', custom_ui_html: '<p>Fourteen nights</p>' })).toBe('');
    expect(closedMakerSnapshot({ redeem_kind: 'hashlock', custom_ui_html: stored })).toBe('');
    expect(closedMakerSnapshot({ redeem_kind: 'singlesig', custom_ui_html: stored })).toBe('');
    expect(page).toContain('closedMakerSnapshot(covenant)');
    const snapshot = page.slice(page.indexOf('const creatorHtmlSnapshot'), page.indexOf('const deployUri'));
    expect(snapshot.indexOf('closedMakerSnapshot(covenant)')).toBeGreaterThan(snapshot.indexOf('closedTicketSnapshot(tx)'));
    expect(snapshot.indexOf('closedMakerSnapshot(covenant)')).toBeLessThan(snapshot.indexOf('creatorHtmlForLive'));
  });

  it('refuses a new lock from chess and from vault, switch, and sealed pages', () => {
    expect(iframeDeployPaused({ tx_id: CHESS_EVENT_TX, redeem_kind: 'hashlock' }, { redeem: { kind: 'singlesig' } })).toBe(true);
    expect(iframeDeployPaused({ tx_id: 'c'.repeat(64), redeem_kind: 'timelock:1' }, { redeem: { kind: 'timelock' } })).toBe(true);
    expect(iframeDeployPaused({ tx_id: 'c'.repeat(64), redeem_kind: 'deadman' }, {})).toBe(true);
    expect(iframeDeployPaused({ tx_id: 'c'.repeat(64), redeem_kind: 'htlc' }, {})).toBe(true);
    expect(iframeDeployPaused({ tx_id: 'c'.repeat(64), redeem_kind: 'hashlock' }, { redeem: { kind: 'singlesig' } })).toBe(false);
    expect(WEBSITE_LOCK_PAUSE).not.toMatch(/bet|wager|players|jackpot|casino/i);
  });

  it('sends vault, switch, and sealed spends to Recover', () => {
    const id = 'ab'.repeat(32);
    const base = { tx_id: id, redeem_script_hex: '51' };
    expect(iframeSpendRecoveryUrl({ ...base, redeem_kind: 'timelock' }, {})).toBe(`/recover?id=${id}&kind=timelock&branch=claim`);
    expect(iframeSpendRecoveryUrl({ ...base, redeem_kind: 'deadman' }, { branch: 'owner' })).toBe(`/recover?id=${id}&kind=deadman&branch=claim`);
    expect(iframeSpendRecoveryUrl({ ...base, redeem_kind: 'htlc' }, { branch: 'refund' })).toBe(`/recover?id=${id}&kind=htlc&branch=refund`);
    expect(iframeSpendRecoveryUrl({ ...base, redeem_kind: 'hashlock' }, { branch: 'reveal' })).toBe('');
    expect(iframeSpendRecoveryUrl({ tx_id: id, redeem_kind: 'timelock' }, {})).toBe('');
    expect(WEBSITE_SPEND_NOTE).toContain('Recover');
  });

  it('answers an outcome button with a sentence instead of a payment', () => {
    expect(websiteActionNotice('outcome')).toBe(WEBSITE_OUTCOME_NOTE);
    expect(websiteActionNotice('interact')).toBe(WEBSITE_OUTCOME_NOTE);
    expect(websiteActionNotice('deposit')).toBe('');
    expect(websiteActionNotice('claim')).toBe('');
    const route = page.slice(page.indexOf('const routeCovenantIntent ='), page.indexOf('useEffect(() => {\n    const onMsg'));
    expect(route.indexOf('websiteActionNotice(action)')).toBeGreaterThan(-1);
    const parsed = route.indexOf('const amt = creatorPayment(amountKas)?.kas');
    expect(route.indexOf('websiteActionNotice(action)')).toBeLessThan(parsed);
    expect(parsed).toBeLessThan(route.indexOf('if (hasSuggestedAmount) setAmount(amt)'));
    const deploy = page.slice(page.indexOf('const handleStudioDeploy ='), page.indexOf('const handleStudioSend ='));
    expect(deploy.indexOf('iframeDeployPaused(covenant, d)')).toBeGreaterThan(-1);
    expect(deploy.indexOf('iframeDeployPaused(covenant, d)')).toBeLessThan(deploy.indexOf('prepare-deploy'));
    const spend = page.slice(page.indexOf('const handleStudioSpend ='), page.indexOf('const routeCovenantIntent ='));
    expect(spend.indexOf('iframeSpendRecoveryUrl(covenant, d)')).toBeGreaterThan(-1);
    expect(spend.indexOf('iframeSpendRecoveryUrl(covenant, d)')).toBeLessThan(spend.indexOf('prepare-spend'));
  });

  it('lets a published website own the page and spend on this URL', () => {
    expect(page).not.toContain('fixed bottom-0 inset-x-0 z-40');
    const surface = page.slice(page.indexOf('{hasCustomSurface && ('), page.indexOf("id={hasCustomSurface ? 'covenant-details-panel'"));
    expect(surface.indexOf('{fullBleedCreatorSurface}')).toBeGreaterThan(-1);
    expect(surface).not.toContain('to="/claim"');
    expect(surface).toContain('{liveSite.leadType ? null : lockActions}');
    expect(page).toContain('{lockActions}');
    expect(surface.indexOf('{fullBleedCreatorSurface}')).toBeLessThan(surface.indexOf('lockActions'));
    expect(page).toContain('openOnPageSpend');
    expect(page).toContain('SiteSpendSheet');
    expect(page).toContain('SiteTerminal');
    expect(page).toContain('setSiteDetails');
    expect(page).not.toContain('aria-label="Back to Explore"');
    expect(page).not.toContain('<ArrowLeft');
    expect(page).not.toContain('Hosted on Covex');
    expect(page).not.toContain('EnforcedDeploy claimOnly');
  });
});

describe('indexed iframe recovery output', () => {
  const tx = 'ab'.repeat(32);
  const page = { tx_id:tx, network:'mainnet', redeem_script_hex:'51', redeem_kind:'deadman' };
  const recover = (patch, request = {}) => iframeSpendRecoveryUrl({ ...page, ...patch }, { branch:'heir', ...request });
  const href = index => '/recover?id='+tx+'%3A'+index+'&kind=deadman&branch=refund';

  it('keeps zero, explicit nonzero and legacy indexed nonzero origins through the heir branch', () => {
    expect(recover({tx_id:tx+':0'})).toBe(href(0));
    expect(recover({tx_id:tx+':7'})).toBe(href(7));
    expect(recover({outpoint_index:7})).toBe(href(7));
    expect(recover({outpoint_index:7},{deployTxId:tx+':7'})).toBe(href(7));
  });

  it('refuses contradictory and malformed references instead of opening the wrong exit', () => {
    for (const patch of [{tx_id:tx+':7',outpoint_index:0},{tx_id:tx+':07'},{outpoint_index:-1},
      {outpoint_index:'7'},{network:'testnet'},{tx_id:tx+':4294967296'}]) expect(recover(patch)).toBe('');
    for (const deployTxId of [tx+':8',tx+':0','cd'.repeat(32),tx+':07'])
      expect(recover({outpoint_index:7},{deployTxId})).toBe('');
  });
});
