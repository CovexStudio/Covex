import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes, push } from '../../platform/codec.js';
import { compareStep, describeHop } from '../eventReplay.js';
import { historyStep, p2shOf } from '../instanceProof.js';
import { START_BOARD_HEX } from '../../startBoard.js';
import { boardSquares, knownBoard, observeBoard, readMoveLog } from '../chessHistory.js';

const first = START_BOARD_HEX;
const second = first.slice(0,24) + '00' + first.slice(26,56) + '01' + first.slice(58);
const origin = 'aa'.repeat(32);
const record = (ply, board, id = ply) => ({
  genesis_tx_id:origin, current_coin:{ tx_id:id.toString(16).padStart(64,'0'), index:1 },
  state:{ member:'router', fields:{ ply, board } },
});
const accumulate = (history, row) => observeBoard(history,row,origin);

describe('Board observation history', () => {
  it('compares exact squares in either orientation, with no guesses about a move', () => {
    expect(boardSquares(first)[0]).toMatchObject({square:'a8',piece:'bR'});
    expect(boardSquares(first,null,true)[0]).toMatchObject({square:'h1',piece:'wR'});
    for (const flip of [true,false]) {
      const differences = boardSquares(second,first,flip).filter(v => v.changed);
      expect(differences.map(x => x.square).sort()).toEqual(['e2','e4']);
    }
    expect(knownBoard('08'+first.slice(2))).toBeNull();
    expect(knownBoard('00'.repeat(64))).toBeNull();
    expect(knownBoard(first.slice(2))).toBeNull();
  });
  it('retains actual snapshots only and truncates on reorg or replacement', () => {
    const initial = record(0,first), moved = record(1,second);
    const rows = [initial,moved,record(5,first)].reduce(accumulate,[]);
    expect(rows.map(r => r.ply)).toEqual([0,1,5]);
    expect(accumulate(rows,moved).map(r => r.ply)).toEqual([0,1]);
    expect(accumulate(rows,record(1,first,91)).map(r => r.board)).toEqual([first,first]);
    expect(accumulate(rows,record(0,second))).toEqual([]);
    expect(accumulate(rows,record(5,first))).toBe(rows);
    expect(observeBoard(rows,moved,'bb'.repeat(32))).toBe(rows);
    expect(accumulate(rows,{...initial,state:{...initial.state,member:'worker'}})).toBe(rows);
    expect(accumulate(rows,{...initial,current_coin:{}})).toBe(rows);
    expect(Object.keys(rows[0]).sort()).toEqual(['board','index','ply','txid']);
  });
  it('bounds local history and drops malformed notation', () => {
    const history=Array.from({length:133},(_,i)=>record(i,first)).reduce(accumulate,[]);
    expect(history).toHaveLength(128);
    expect(readMoveLog('null')).toEqual([]);
    expect(readMoveLog('invalid')).toEqual([]);
    expect(readMoveLog('[{},null,{"ply":1,"san":"e4"},{"ply":2,"san":"…"},{"ply":3,"san":"e8=Q+"}]').map(r=>r.san)).toEqual(['e4','…','e8=Q+']);
  });
});

describe('Historical board evidence', () => {
  it('only shows a matched table and exact output lock, with the routed entry over the linked parent', () => {
    const id = n => String(n).repeat(64);
    const cid = id(6);
    const contract = { verified:true, table:{name:'Sample clock'}, contract:'ChessMux', template_hash:id(4),
      source_sha256:id(7),source_url:'/covenant-src/v/'+id(7)+'.sil',compiled_template_hash:id(4),
      checks:[{ok:true,want:id(7),got:id(7)},{ok:true,want:id(4),got:id(4)}],
      prefix_hex:'6b',state_len:65,suffix_hex:'6c040102030487',state_fields:['board'],
      abi:{route:{dispatch_tag:'01020304',params:[]}} };
    const redeem = board => '6b40'+board+contract.suffix_hex;
    const context = {versions:[contract],templateHash:id(4),current:{tx_id:id(2),index:0},redeem:redeem(second)};
    const load = (i, ctx) => {
      const txid=id(i);
      const tx={transaction_id:txid,is_accepted:true,inputs:[
        {index:0,previous_outpoint_hash:id(i-1),previous_outpoint_index:0,signature_script:'0401020304'+bytesToHex(push(hexToBytes(redeem(first))))},
      ],outputs:[
        {index:0,amount:'900000000',script_public_key:p2shOf(redeem(i===1?first:second)),covenant_id:cid,covenant_authorizing_input:0},
      ]};
      const h=historyStep(tx,{txid,index:0},{txid:id(1),index:0},cid);
      return {...describeHop(tx,h,ctx),txid};
    };
    const steps = [load(1,context),load(2,context)];
    const view = compareStep(steps[1],steps);
    expect(view.prev.code.board).toBe(first);
    expect(view.current.board).toBe(second);
    expect(view.changed).toEqual(['board']);
    expect(view.prev.code.branch).toBe('route');
    expect(load(2,{...context,templateHash:id(5)}).current).toBeNull();
    expect(load(2,{...context,redeem:redeem(first)}).current).toBeNull();
  });
});
