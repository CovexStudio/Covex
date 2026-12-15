// Product availability is narrower than protocol capability or script construction.
// Each offered kind needs a local funding-script check and an available recovery flow.
// Keep this explicit: adding a compiler must not silently enable funding.
export const PRODUCT_DEPLOY_KINDS = Object.freeze([
  'singlesig', 'hashlock', 'timelock', 'relative_timelock',
  'htlc', 'channel', 'deadman', 'multisig', 'timedecay', 'binary_oracle_select', 'parimutuel_bid', 'winner_bound', 'escrow_bound', 'keep', 'whitelist',
]);

export function isProductDeployAvailable(kind) {
  return typeof kind === 'string' && PRODUCT_DEPLOY_KINDS.includes(kind);
}
