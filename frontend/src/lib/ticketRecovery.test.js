import { describe,expect,it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { signPsktWithKey } from '../wallet/ext/signPskt.js';
import * as lucky from './luckyKaspian.js';
import * as luckyPlan from './luckyPlan.js';
import * as ten from './ticket10.js';
import * as tenPlan from './ticket10Plan.js';
import { preferNewerKit } from './covenantReuse.js';
import { boardCoin, drawFeeRequest } from './ticketBoard.js';
import { publicBoard, boardFromFile, deviceBackup, importDrawRecords, currentRecords, freshDrawSecret, recoveryRecord, privateFile,
  openingBoard, rememberBoard, readDrawRecords, drawReveals, legacyBackup, saveDrawRecord } from './ticketRecovery.js';

function device() {
  const values=new Map();
  return { get length(){return values.size;}, key:i=>[...values.keys()][i], getItem:k=>values.get(k)??null,
    setItem:(k,v)=>values.set(k,String(v)), values };
}

for (const [family,script,planner] of [['ten',ten,tenPlan],['fifty',lucky,luckyPlan]]) {
  const codec={...planner,tickets:script.TICKETS};
  function fixture() {
    const store=device();
    const key=schnorr.utils.randomPrivateKey(), pub=schnorr.getPublicKey(key);
    const payer=encodeKaspaAddress(pub);
    const creator=freshDrawSecret();
    const terms=script.termsFrom(pub,pub,script.blake2b256(creator),565768305n);
    const secrets=[];
    let board=script.emptyBoard();
    const blank=planner.publicKit(terms,board);
    for(let i=0;i<script.TICKETS;i++) {
      const reveal=freshDrawSecret();
      secrets.push(reveal);
      board=script.buyBoard(board,pub,script.blake2b256(reveal));
    }
    const kit=planner.publicKit(terms,board);
    const records=[creator,...secrets].map((reveal,seat)=>recoveryRecord(family,kit,seat,reveal));
    const cfg={ family,codec,store:()=>store,page:'draw',preferNewerKit,visitor:true,published:JSON.stringify(blank) };
    return { cfg,store,kit,records,creator,secrets,payer,key,terms,board };
  }
  describe(family+' seat board recovery',()=>{
    it('never promotes an unrelated newer kit, raw text, a legacy kit or a different page',()=>{
      const a=fixture(), b=fixture();
      a.store.setItem(family,JSON.stringify(b.kit));
      expect(JSON.parse(openingBoard(a.cfg)).commitment===b.kit.commitment).toBe(false);
      expect(rememberBoard({...a.cfg,text:JSON.stringify(a.kit)})).toBe(true);
      expect(rememberBoard({...a.cfg,text:a.cfg.published})).toBe(false);
      expect(JSON.parse(openingBoard(a.cfg)).slots.filter(Boolean)).toHaveLength(script.TICKETS);
      expect(JSON.parse(openingBoard({...a.cfg,page:'separate'})).slots.filter(Boolean)).toHaveLength(0);
      expect(openingBoard({...a.cfg,published:''})).toBe('');
      const text=publicBoard(JSON.stringify({...a.kit,private:a.creator}),codec);
      expect(text.includes(a.creator)).toBe(false);
      expect(publicBoard(privateFile(a.records),codec)).toBe('');
    });
    it('saves independent private records, reopens in sale order and never erases a conflict',()=>{
      const a=fixture(),b=fixture();
      for(const row of [...a.records,...b.records].reverse()) expect(saveDrawRecord(row,a.cfg.store)).toBe(true);
      const archive=deviceBackup(family,a.cfg.store);
      expect(boardFromFile(archive,family,codec)).toBe('');
      expect(importDrawRecords(archive,family,b.kit).length).toBe(script.TICKETS+1);
      expect(JSON.parse(boardFromFile(privateFile(a.records),family,codec)).commitment===a.kit.commitment).toBe(true);
      const recovered=readDrawRecords(family,a.kit,a.cfg.store);
      expect(recovered.length).toBe(script.TICKETS+1);
      expect(currentRecords(family,b.kit,recovered)).toHaveLength(0);
      const {creatorSecret,ticketSecrets}=drawReveals(family,a.kit,recovered);
      expect(script.drawIndex(a.board,creatorSecret,ticketSecrets)).toBeLessThan(script.TICKETS);
      const first=a.store.key(0);
      a.store.setItem(first,'unreadable');
      expect(saveDrawRecord(b.records.at(-1),a.cfg.store)).toBe(false);
      expect(a.store.getItem(first)).toBe('unreadable');
    });
    it('recovers legacy commitments by hash and preserves malformed unmatched legacy data',()=>{
      const a=fixture();
      a.store.setItem(family+'.secret',a.creator);
      a.store.setItem(family+'.tickets',JSON.stringify([...a.secrets].reverse()));
      const exported=legacyBackup(family,a.cfg.store);
      expect(importDrawRecords(exported,family,a.kit).length).toBe(script.TICKETS+1);
      expect(()=>importDrawRecords(exported,family,fixture().kit)).toThrow(/matching/);
      a.store.setItem(family+'.tickets','unparsed bytes');
      expect(JSON.parse(legacyBackup(family,a.cfg.store)).legacy.tickets==='unparsed bytes').toBe(true);
      expect(()=>drawReveals(family,a.kit,readDrawRecords(family,a.kit,a.cfg.store))).toThrow(/seat 1/);
    });
    it('still supports offline files with blocked storage or failed readback',()=>{
      const a=fixture(), blocked=()=>{throw new Error('blocked');};
      expect(saveDrawRecord(a.records[0],blocked)).toBe(false);
      expect(saveDrawRecord(a.records[0],()=>({ getItem:()=>null,setItem(){} }))).toBe(false);
      expect(rememberBoard({...a.cfg,text:JSON.stringify(a.kit),store:blocked})).toBe(false);
      expect(openingBoard({...a.cfg,store:blocked})).toBeTruthy();
      const items=importDrawRecords(privateFile(a.records),family,a.kit);
      expect(drawReveals(family,a.kit,items).ticketSecrets.length).toBe(script.TICKETS);
      expect(()=>drawReveals(family,a.kit,items,'unrelated')).toThrow(/matching|match/);
      expect(()=>importDrawRecords(privateFile([{...a.records[1],seat:2}]),family,a.kit)).toThrow(/matching/);
    });
    it('withholds draw witnesses from the fee signer while verifying the original signature hashes',()=>{
      const a=fixture();
      const reveals=drawReveals(family,a.kit,a.records);
      const seat=script.drawIndex(a.board,reveals.creatorSecret,reveals.ticketSecrets);
      const live=planner.kitAddress(a.kit);
      const plan=planner.planTicket10Draw({ board:a.board, terms:a.terms,
        covenant:{ txid:'ab'.repeat(32), index:0, amount:live.value, scriptHex:live.scriptHex },
        utxos:[{txid:'cd'.repeat(32),index:1,amountSompi:'1000000000'}],payerAddress:a.payer,
        ...reveals,winner:a.board.slots[seat].owner });
      const wire=drawFeeRequest(plan,planner.walletTxJson);
      expect(JSON.parse(wire).inputs[0].signatureScript==='').toBe(true);
      const signed=signPsktWithKey({ privateKey:a.key, txJsonString:wire,
        options:{signInputs:plan.buyerIndexes.map(index=>({index,sighashType:1}))} });
      const signatures=planner.signaturesFromWallet(signed.signedJson,plan);
      expect(signatures.length).toBe(plan.buyerIndexes.length);
      const result=planner.restTransaction(plan,signatures);
      expect(result.transaction.inputs[0].signatureScript===plan.inputs[0].signatureScriptHex).toBe(true);
      plan.outputs[0].valueSompi+=1n;
      expect(()=>planner.signaturesFromWallet(signed.signedJson,plan)).toThrow();
    });
  });
}

it('filters unrelated or imprecise coins and distinguishes a pending output',()=>{
  const row={txid:'ab'.repeat(32),index:0,scriptHex:'aa20'+'12'.repeat(32)+'87',amountSompi:'200000000',daaScore:8};
  const coin=(rows,expected='')=>boardCoin(rows,row.scriptHex,200000000n,expected);
  expect(coin([{...row,amountSompi:5},row]).pending).toBe(false);
  expect(coin([{...row,pending:true}]).pending).toBe(true);
  expect(coin([{...row,daaScore:null}]).pending).toBe(true);
  expect(coin([{...row,reorged:true}])).toBeNull();
  expect(coin([{...row,scriptHex:''}])).toBeNull();
  expect(coin([row],'ef'.repeat(32))).toBeNull();
  expect(()=>coin([row,{...row,index:1}])).toThrow(/More than one/);
});
