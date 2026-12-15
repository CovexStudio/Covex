// Host-page boards that actually do work on a published covenant site.
// They run in the parent so Covex Wallet opens on the same click as the money button.

export const STUDIO_LIVE_BOARDS = Object.freeze([
  {
    id: 'NamesBoard',
    recipeId: 'names',
    name: 'Inscribe .k',
    oneLiner: 'Look up, inscribe, transfer, records, release, and directory. Your wallet opens on the same click.',
    aliases: 'names .k inscribe domain kaspa kns hall',
  },
  {
    id: 'TicketBoard',
    recipeId: 'lucky',
    name: 'Ticket board',
    oneLiner: 'Every seat on a raffle lock. Sold seats name the owner. Open seats buy from this page.',
    aliases: 'raffle ticket seat lucky draw hall',
  },
  {
    id: 'SwitchBoard',
    recipeId: 'deadman',
    name: 'Switch board',
    oneLiner: 'Amount, wait, and heir. Arm, stay present, or take the coin from this page.',
    aliases: 'deadman heir switch silence',
  },
  {
    id: 'OutcomeBoard',
    recipeId: 'paths',
    name: 'Outcome board',
    oneLiner: 'YES, NO, and refund for a two-path lock. Each button opens your wallet.',
    aliases: 'yes no refund predict outcome paths',
  },
  {
    id: 'ChessBoard',
    recipeId: 'chess',
    name: 'Clocked board',
    oneLiner: 'Two seats, legal moves, DAA clocks. Your wallet signs the next ply. This page does not send KAS.',
    aliases: 'chess fide play table hall clock board seats',
  },
  {
    id: 'TicTacToeBoard',
    recipeId: 'grid',
    name: 'Grid board',
    oneLiner: 'Two seats, three in a row. The waiting side receives 98 percent. Two percent stays in the house.',
    aliases: 'tic tac toe tictactoe grid three row marks hall',
  },
]);

export const STUDIO_LIVE_COMPANIONS = Object.freeze([
  {
    id: 'ChessLobby',
    recipeId: 'chess',
    name: 'Table lobby',
    oneLiner: 'Open a table, wait for the second lock, or lock an open table. Your wallet opens on the same click.',
    aliases: 'chess lobby seat table',
  },
  {
    id: 'ChessClaim',
    recipeId: 'chess',
    name: 'Winner claim',
    oneLiner: 'Claim flag sends KAS after the clock. Resign and draw stay off. This page does not send KAS for those.',
    aliases: 'chess claim flag resign payout',
  },
  {
    id: 'TicTacToeLobby',
    recipeId: 'grid',
    name: 'Grid lobby',
    oneLiner: 'Open a table or lock the matching KAS. Your wallet opens on the same click.',
    aliases: 'tic tac toe lobby seat table grid',
  },
  {
    id: 'TicTacToeClaim',
    recipeId: 'grid',
    name: 'Grid claim',
    oneLiner: 'Claim 98 percent. Two percent hops into the house for the next game.',
    aliases: 'tic tac toe claim winner house rake',
  },
]);

export const STUDIO_LIVE_BOARD_IDS = Object.freeze(STUDIO_LIVE_BOARDS.map((row) => row.id));

/** Layouts that are someone else's product. They appear only when this lock is that kind. */
export const STUDIO_EVENT_RECIPE_IDS = Object.freeze(['names', 'lucky', 'draw', 'chess', 'grid']);

const ALL = [...STUDIO_LIVE_BOARDS, ...STUDIO_LIVE_COMPANIONS];

const KIND_TO_RECIPE = Object.freeze({
  chess_clock: 'chess',
  tictactoe_grid: 'grid',
  raffle_lucky: 'lucky',
  raffle_ten: 'draw',
  deadman: 'deadman',
  binary_oracle_select: 'paths',
  conditional_outcome: 'paths',
});

/** Recipe id for a lock kind that owns a board. Empty for every other kind. */
export function recipeForLockKind(kind) {
  return KIND_TO_RECIPE[String(kind || '').toLowerCase()] || '';
}

export function liveBoardAliases(id) {
  const row = ALL.find((item) => item.id === id);
  return row ? `${row.aliases} ${row.name}` : '';
}

export function isLiveBoardId(id) {
  return ALL.some((item) => item.id === id);
}

export function liveBoardRecipeIds(id) {
  if (id === 'TicketBoard') return ['lucky', 'draw'];
  const row = ALL.find((item) => item.id === id);
  return row ? [row.recipeId] : [];
}

/** A website block is always allowed. A live board is allowed only for this lock's recipe. */
export function liveBoardAllowed(id, allowedRecipeId) {
  if (!isLiveBoardId(id)) return true;
  return liveBoardRecipeIds(id).includes(String(allowedRecipeId || ''));
}
