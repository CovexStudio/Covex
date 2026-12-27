// Event websites may start a supported action. A click that cannot enforce a
// payout must stay on the page as a sentence, and must not create a lock.
import { indexedCovenantId } from './covenantDetailRead.js';
import { recoveryIntentUrl, recoveryKind } from './recoveryIntent.js';

export const CHESS_EVENT_TX = '6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779';
export const CHESS_YES_TX = CHESS_EVENT_TX;
export const CHESS_NO_TX = '4629bdaca4a9778c9435940d7d842a17d534cb69ca9d088a776f33155c0de1e5';
export const ATH_YES_TX = 'b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237';
export const ATH_NO_TX = '026c8d708704f40ff5b02bb155d32d30433e07c49842c87ead26189628670679';
export const FOMC_YES_TX = '1c4e1c3f7a5c673d98e6b13fb7616f17da2cb08b44458c2f75e340041e54b929';
export const FOMC_NO_TX = '3b15a234c51a831bb7180167fabb253d55c5f9afff8d1c2406598f2ae23ef60b';

const TICKET_DEPOSIT_CLOSED_TX = new Set([
  CHESS_EVENT_TX,
  CHESS_NO_TX,
  ATH_YES_TX,
  ATH_NO_TX,
  FOMC_YES_TX,
  FOMC_NO_TX,
]);
// binary_oracle_select is a same-coin outcome page. Visitors can add their own
// amount to that lock. Parimutuel tickets and ZK escrow stay closed.
const MARKET_DEPOSIT_KINDS = new Set(['parimutuel_bid', 'zk_market_escrow']);

export const TICKET_DEPOSIT_CLOSED_NOTE = 'New tickets stay closed. This page does not lock KAS. It does not take a side, and it will not broadcast a settlement.';
export const ZK_DEPOSIT_CLOSED_NOTE = 'This page does not lock KAS. The ZK market is not offered on Covex.';

export function ticketDepositClosed(covenant) {
  const tx = String(covenant?.tx_id || '').split(':')[0].toLowerCase();
  if (TICKET_DEPOSIT_CLOSED_TX.has(tx)) return true;
  const kind = String(covenant?.redeem_kind || '').split(':')[0].toLowerCase();
  return MARKET_DEPOSIT_KINDS.has(kind);
}

export function depositClosedNote(covenant) {
  const kind = String(covenant?.redeem_kind || '').split(':')[0].toLowerCase();
  if (kind === 'zk_market_escrow') return ZK_DEPOSIT_CLOSED_NOTE;
  return TICKET_DEPOSIT_CLOSED_NOTE;
}

export function closedTicketWebsiteHtml(title) {
  const heading = String(title || 'This covenant').replace(/[&<>"]/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
  }[ch]));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${heading}</title></head><body style="margin:0;background:#07080c;color:#f7f8fa;font:16px/1.5 sans-serif"><main style="max-width:40rem;margin:0 auto;padding:3rem 1.25rem"><h1 style="font-size:1.75rem">${heading}</h1><p>${TICKET_DEPOSIT_CLOSED_NOTE}</p></main></body></html>`;
}

export function closedTicketSnapshot(tx) {
  const id = String(tx || '').split(':')[0].toLowerCase();
  if (id === ATH_NO_TX) return closedTicketWebsiteHtml('This covenant');
  if (id === FOMC_NO_TX) return closedTicketWebsiteHtml('This covenant');
  return '';
}

export const CHESS_COVENANT_NOTICE = 'New chess host funding is paused until participant seats can be authenticated. A matching deposit stays closed on this page. Nothing is sent from a seat. Winner payout stays closed because the script cannot pay the winner from that coin.';

export const WEBSITE_LOCK_PAUSE = 'This button does not lock KAS. A new lock from this page stays paused.';

export function closedChessWebsiteHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>This covenant</title></head><body style="margin:0;background:#07080c;color:#f7f8fa;font:16px/1.5 sans-serif"><main style="max-width:40rem;margin:0 auto;padding:3rem 1.25rem"><h1 style="font-size:1.75rem">This covenant</h1><p>${CHESS_COVENANT_NOTICE}</p><p>This page does not lock KAS and does not pay a winner.</p></main></body></html>`;
}

export const MAKER_PAGE_CLOSED_NOTE = 'This page does not create a new lock. A time vault, a dead-man switch, or a sealed payment starts on its own lock page. Opening the lock already on this page stays on Recover.';

export function closedMakerPageHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>This page does not create a new lock</title></head><body style="margin:0;background:#07080c;color:#f7f8fa;font:16px/1.5 sans-serif"><main style="max-width:40rem;margin:0 auto;padding:3rem 1.25rem"><h1 style="font-size:1.75rem">This page does not create a new lock</h1><p>${MAKER_PAGE_CLOSED_NOTE}</p></main></body></html>`;
}

export function closedMakerSnapshot(covenant) {
  const kind = String(covenant?.redeem_kind || '').split(':')[0].toLowerCase();
  if (!PAUSED_LOCK_KINDS.has(kind)) return '';
  const html = String(covenant?.custom_ui_html || '');
  if (!html.includes('COVENANT_DEPLOY')) return '';
  return closedMakerPageHtml();
}

export function studioDisplaySentence(text) {
  const raw = String(text || '');
  if (/attestor settles/i.test(raw)) {
    return 'The signed quote on this page is a display. This page will not broadcast a settlement.';
  }
  return raw;
}
export const WEBSITE_MOVE_NOTE = 'Moves wait until both seats are ready. This click does not lock KAS.';
export const WEBSITE_OUTCOME_NOTE = 'This button does not lock KAS. The lock action is on this page.';
export const WEBSITE_SPEND_NOTE = 'This lock opens on Recover. This page does not broadcast the spend.';

const PAUSED_LOCK_KINDS = new Set(['deadman', 'timelock', 'relative_timelock', 'htlc', 'rcsv']);

export function websiteActionNotice(action) {
  if (action === 'outcome' || action === 'interact') return WEBSITE_OUTCOME_NOTE;
  return '';
}

export function iframeDeployPaused(covenant, request) {
  const tx = String(covenant?.tx_id || '').toLowerCase().split(':')[0];
  if (tx === CHESS_EVENT_TX) return true;
  const requested = String(request?.redeem?.kind || '').split(':')[0].toLowerCase();
  const pageKind = String(covenant?.redeem_kind || '').split(':')[0].toLowerCase();
  return PAUSED_LOCK_KINDS.has(requested) || PAUSED_LOCK_KINDS.has(pageKind);
}

export function iframeSpendRecoveryUrl(covenant, request) {
  if (!covenant?.redeem_script_hex || !covenant?.redeem_kind) return '';
  const kind = recoveryKind(covenant.redeem_kind);
  if (kind !== 'timelock' && kind !== 'rcsv' && kind !== 'deadman' && kind !== 'htlc') return '';
  const id = indexedCovenantId(covenant, request?.deployTxId);
  if (!id) return '';
  let action = typeof request?.branch === 'string' ? request.branch : '';
  if (!action && (kind === 'timelock' || kind === 'rcsv')) action = 'spend';
  if (!action) return '';
  return recoveryIntentUrl(id, { kind: covenant.redeem_kind, branch: action }) || '';
}
