// Synthetic board and published game state for isolated clock and Details checks.
const hash = '1'.repeat(64), game = '3'.repeat(64), id = 'e'.repeat(64), tip = 602700000;
const fields = {
  board:'0402030506000004010101010001010100000000000200000000000001000000000300000900000009000a000000000000090909000909090c000b0d0e0b0a0c',
  turn:0, castle_rights:'01010101', en_passant_idx:-1, ply:6, status:0,
  white_player:'a'.repeat(64), black_player:'b'.repeat(64), white_left:630, black_left:55800,
  last_move_daa:tip-80, fee_bps:200,
};
const row = {
  cursor:17, covenant_id:id, genesis_tx_id:game, deposit_sompi:500000000, status:'active',
  white_pk:fields.white_player, black_pk:fields.black_player, state:{member:'router',fields},
  current_coin:{unspent:true,tx_id:'f'.repeat(64),index:0,value_sompi:1000000000,redeem_hex:'00'},
};
export { hash, game, id, tip, row };
