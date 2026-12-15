// Owner rule t55u: Covex's own pre-made pages, events, markets or rooms never return;
// only user-published covenants appear. This is the one list of what counts as Covex's
// own: covenant ids, the creator wallets Covex used for its rooms, and the room kinds
// only Covex built. Explorer drops these rows and /covenant/:id shows them as a plain
// record that points to Claim and Recover, so holders can still reclaim.
// Ids and addresses only. No names, hooks or pictures.

import { isUnsafeChessCovenant } from './chessFence.js';
import { isUnsafeTttCovenant } from './tttFence.js';

export const HOUSE_CREATOR_ADDRESSES = new Set([
  // standingEvents.js DRAW_CREATOR_ADDRESS (draw, ticket seed and outcome doors).
  'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4',
  // dotkVenue.js NAMES_HALL_CREATOR_ADDRESS (chess, grid and .k venue rooms).
  'kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv',
  // Research R4-G1, checked 2026-11-23: this wallet created exactly three covenants,
  // all pre-made room pages (a ticket raffle, a price pick and a riddle vault).
  'kaspa:qqqjgag2snma4p3fmyw4j009map06e2m2ykzrhyelvfrzxcrvv3s7fl5x9ewh',
]);

export const HOUSE_ROOM_KINDS = new Set(['chess_clock', 'tictactoe_grid', 'raffle_lucky', 'raffle_ten']);

export const HOUSE_COVENANT_IDS = new Set([
  '25e200bd041340aaa2b7c2f05ac74e749b2670635135e9c68a1355ead0c13991',
  '9e0adfc4b674d88bc990266303d13402eb2c79dd3466be00f11878589fc3d92b',
  'add45ee6e37a2a8afa0967feacbf5d23591e08ea96d426cd6e3f0665fe443724',
  '3fa4bb8b2f8d0bf613eff8e891389d14e9c528137fcb1bcf64b047e0c3ea435d',
  '7a5541c6d9a2dab78d0ac834ceb677a97d2dcea089456749a7d6ab6d7956c53f',
  '84918a3a51eb190604859316de39e2f88bdcee751d7a08dbdb4730adafba6a35',
  'a07fbdbec3c4589303dc2c8f8af68b7aae11df3b8198111e0f02ea7770d4d960',
  '37752a3340e89fe257cb64d33eb001d449f72504d3286ec2e2cee57ef81df2f6',
  'b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237',
  '1c4e1c3f7a5c673d98e6b13fb7616f17da2cb08b44458c2f75e340041e54b929',
  '6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779',
  '02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c',
  '75cd72554f9fe55560fe7a547d6cd8fef23ce3a03540e5f3d723fee069cf411c',
  '06989b50cb9e0b1ebadd87820ed375dc610cab63eaa5466588ca412ecc64bf78',
  '7dcf49a0fef9c4ab545ef14d4d0eafc4fee0d202f027c318127007979d346636',
  'd294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1',
  '2a351f689231b3d4895ec7af8cce5eaa52b9fdd250f5f1f65b96438a1743d026',
  'f010c76cf04ac928cfcaa3d359c52047fd53b42c203a1a521a1698586166cd2c',
  '41e94b872c9bab17aadc4f2c9abba248f123709144902c5c1da05014ab811737',
  'db9dfe76b4270411f47bb03d7da2107f5890b6cb4c9fa92a4b2ec9970fe75ba6',
  '100b20f93b35900a1acd37c331f78d1fd015b404c4d67671b046bf98922794be',
  'c758dc803c3689c08603aa6dcf72a71ae80b9576e35f9dfdf4842596dbdc935d',
  'f0e1daba64cd7101eb68beb12d685db164bd4f5b897b50fda71e56433631553f',
  // Owner t5u, 2026-11-23: two old personal locks to hide from Explore by id
  // only. Do not add their creator wallet to HOUSE_CREATOR_ADDRESSES.
  'cdbc5b9dd81b0bfc0b15e63e7dc5319093677f6c23d60e22e1fe3798fc081cf4',
  '554f84fb36e9a504e2d59b87d1f5c234d2f4dc662df3e1243c5eb607abf9c976',
]);

export function bareCovenantId(tx) {
  return String(tx || '').split(':')[0].trim().toLowerCase();
}

function creatorOf(row) {
  return String(row?.creator_address || row?.creator_addr || '').trim();
}

/** True for a covenant that is one of Covex's own pre-made rooms. */
export function isHouseCovenant(row) {
  if (!row) return false;
  if (HOUSE_COVENANT_IDS.has(bareCovenantId(row.tx_id || row.id))) return true;
  if (HOUSE_CREATOR_ADDRESSES.has(creatorOf(row))) return true;
  const kind = String(row.redeem_kind || '').toLowerCase();
  if (HOUSE_ROOM_KINDS.has(kind)) return true;
  // The chess ply machine by its redeem, whatever kind the row names (lib/chessFence.js).
  if (isUnsafeChessCovenant(row)) return true;
  // The unfinished grid script by kind, whatever alias the row uses (lib/tttFence.js).
  if (isUnsafeTttCovenant(row)) return true;
  return /chess|tictactoe/.test(String(row.covenant_type || '').toLowerCase());
}
