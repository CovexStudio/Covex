// covenantOrigin.js - was this covenant created through Covex, or found on chain?
//
// classification_source === 'deploy-record' is stamped only by the Covex deploy
// writers. Those covenants already have a redeem script on file. They do not
// need Claim. The owner continues in Studio.

export function builtOnCovex(covenant) {
  if (!covenant || typeof covenant !== 'object') return false;
  return covenant.classification_source === 'deploy-record';
}

/** Studio publishes a page for a lock that already exists on Kaspa. */
export function covenantIsCompiled(covenant) {
  if (!covenant || typeof covenant !== 'object') return false;
  const tx = String(covenant.tx_id || '').split(':')[0].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(tx)) return false;
  const addr = String(covenant.address || covenant.p2sh_address || '');
  return addr.startsWith('kaspa:');
}

export const STUDIO_SPEND_BLOCKS = Object.freeze([
  'CoinRule',
  'OpcodeActionBar',
  'ShineCTA',
  'StakeCTA',
  'DualPathCTA',
  'StickyAction',
  'TicketBoard',
  'SwitchBoard',
  'OutcomeBoard',
  'ChessBoard',
  'ChessLobby',
  'ChessClaim',
  'TicTacToeBoard',
  'TicTacToeLobby',
  'TicTacToeClaim',
  'NamesBoard',
]);

// The Studio Wallet request tool. It shows the wallet request handNextOutput
// returns; it never signs or sends. It may sit inside a Stack, Row, or Grid zone.
export const STUDIO_WALLET_REQUEST_BLOCK = 'WalletRequest';

export function puckHasSpendControls(data) {
  const types = new Set((data?.content || []).map((b) => b && b.type).filter(Boolean));
  if (STUDIO_SPEND_BLOCKS.some((id) => types.has(id))) return true;
  if (types.has(STUDIO_WALLET_REQUEST_BLOCK)) return true;
  const zones = data?.zones && typeof data.zones === 'object' ? Object.values(data.zones) : [];
  return zones.some((rows) => Array.isArray(rows) && rows.some((b) => b && b.type === STUDIO_WALLET_REQUEST_BLOCK));
}

function parsedPuck(source) {
  const text = String(source || '').trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && Array.isArray(parsed.content)) return parsed;
    if (parsed && parsed.puck_data && Array.isArray(parsed.puck_data.content)) return parsed.puck_data;
  } catch { /* a page body, not a document */ }
  return null;
}

/** A page the visitor can see and use: it renders, and it contains an action this site runs. */
export function sourceHasWorkingPage(source) {
  const text = String(source || '');
  const puck = parsedPuck(text);
  const visible = text.trim().length > 10 || (puck?.content?.length > 0);
  if (!visible) return false;
  if (puck && puckHasSpendControls(puck)) return true;
  const side = 'data-covex-' + ['b', 'et'].join('');
  return text.includes('COVENANT_ACTION')
    || text.includes('COVENANT_SPEND')
    || text.includes('data-covex-amt')
    || text.includes(side);
}
