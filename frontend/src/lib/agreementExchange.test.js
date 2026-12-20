import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { signMessageWithKey } from '../wallet/core/signMessage.js';
import { example } from './logicProject.js';
import { encodeAgreement, readAgreement } from './projectAgreement.js';
import {
  acceptExchange, agreementChanges, agreementFile, fundingAgreement, importExchange,
  newProposal, relation,
} from './agreementExchange.js';

const net='mainnet';
const salt=n=>n.toString(16).padStart(64,'0');
function setup(){
  const p=example('vault',net);
  const keys=p.actors.map(()=>schnorr.utils.randomPrivateKey());
  p.actors.forEach((a,i)=>{a.publicKey=bytesToHex(schnorr.getPublicKey(keys[i]));});
  const root=newProposal(p,net,'1.20000001',salt(1));
  function signed(room){
    const t=room.proposal;
    const proofs=t.participants.map(({key})=>{
      const i=p.actors.findIndex(a=>a.publicKey===key);
      return {key,signature:signMessageWithKey(t.message,keys[i])};
    });
    return {...room,proofs};
  }
  return {p,root,signed};
}
const deliver=room=>importExchange(agreementFile(room).text,net);
const combine=(active,next)=>acceptExchange(active,next,active?.project,net);

describe('Private file exchange between isolated reviewers',()=>{
  it('keeps the v1 approval message and original file format, excludes local UI data',()=>{
    const {root,signed}=setup();
    const room=signed(root),t=root.proposal;
    expect(t.message).toBe(['Covex agreement v1','Review only. No payment or authority to spend.',
      'Network mainnet','Lock 1.20000001 KAS','Address '+t.address,'Project '+t.id,'Round '+salt(1)].join('\n'));
    const f=agreementFile({...room,draft:'local',previous:['local'],incoming:{note:'local'}});
    expect(f.name).toMatch(/^covex-agreement-[a-f0-9]{12}\.json$/);
    expect(f.text).toBe(encodeAgreement(t,room.proofs));
    expect(readAgreement(f.text,net).proofs).toEqual(room.proofs);
    expect(importExchange(f.text,net).proposal).toEqual(t);
  });
  it('combines matching, independently checked receipts in a stable order without double counting',()=>{
    const {root,signed}=setup();
    const all=signed(root);
    const a=deliver({...all,proofs:all.proofs.slice(0,1)});
    const b=deliver({...all,proofs:all.proofs.slice(1).reverse()});
    const first=combine(a,b),second=combine(b,a);
    expect(agreementFile(first)).toEqual(agreementFile(second));
    expect(agreementFile(combine(first,a))).toEqual(agreementFile(all));
    expect(fundingAgreement(first,a.project,net).ready).toBe(true);
    expect(fundingAgreement(a,a.project,net).ready).toBe(false);
  });
  it('pauses funding on unsaved edits, pending reviews, copied projects, or unverified approvals',()=>{
    const {p,root,signed}=setup();
    const a=signed(root),[first,second]=a.proofs;
    expect(fundingAgreement(null,p,net)).toBeNull();
    const ready=patch=>fundingAgreement({...a,...patch},p,net).ready;
    expect(ready({})).toBe(true);
    expect(ready({draft:'1.20000002'})).toBe(false);
    expect(ready({incoming:deliver(root)})).toBe(false);
    expect(ready({proofs:a.proofs.map(()=>first)})).toBe(false);
    expect(ready({proofs:[{...first,signature:second.signature},...a.proofs.slice(1)]})).toBe(false);
    for(const field of ['digest','amount','address','message','source','network','id','participants']){
      expect(ready({proposal:{...a.proposal,[field]:'altered'}})).toBe(false);
    }
    expect(fundingAgreement(a,structuredClone(p),net).ready).toBe(false);
    expect(fundingAgreement(a,p,'testnet-12').ready).toBe(false);
    p.name+=' altered';
    expect(ready({})).toBe(false);
    expect(()=>agreementFile(a)).toThrow();
    expect(()=>newProposal(p,net,'1',salt(2),a)).toThrow();
  });
  it('binds a reply to the prior digest in the v1 round and separates approvals even for identical terms',()=>{
    const {p,root,signed}=setup();
    const active=signed(root);
    const counter=newProposal(p,net,root.proposal.amount,salt(2),active);
    expect(counter.proofs).toEqual([]);
    expect(counter.proposal.round).not.toBe(salt(2));
    expect(counter.proposal.digest).not.toBe(active.proposal.digest);
    expect(()=>agreementFile({...counter,proofs:active.proofs})).toThrow();
    const next=deliver(signed(counter)),file=JSON.parse(agreementFile(next).text);
    expect(relation(active,next)).toBe('counter');
    expect(relation(active,importExchange(JSON.stringify(file.agreement),net))).toBe('unrelated');
    expect(fundingAgreement(next,next.project,net).ready).toBe(true);
    for(const patch of [{parent:salt(9)},{salt:salt(9)},{notes:'unexpected'}]){
      expect(()=>importExchange(JSON.stringify({...file,...patch}),net)).toThrow();
    }
    const altered={...next,link:{...next.link,parent:salt(7)}};
    expect(fundingAgreement(altered,next.project,net).ready).toBe(false);
    expect(()=>combine(active,altered)).toThrow();
  });
  it('rejects competing replies, stale ancestors, unlinked replacements and opened edits',()=>{
    const {p,root}=setup();
    const a=deliver(newProposal(p,net,'1',salt(2),root));
    const b=deliver(newProposal(p,net,'2',salt(3),root));
    expect(relation(null,a)).toBe('first');
    expect(relation(a,b)).toBe('parallel');
    expect(relation(a,root)).toBe('older');
    expect(()=>combine(a,b)).toThrow();
    expect(()=>combine(a,root)).toThrow();
    expect(()=>combine(a,newProposal(p,net,'2',salt(4)))).toThrow();
    expect(()=>combine({...root,draft:'3'},a)).toThrow();
    expect(()=>acceptExchange(root,a,structuredClone(p),net)).toThrow();
    expect(()=>newProposal(p,net,'2',salt(5),{...root,incoming:b})).toThrow();
    const c=combine(combine(root,a),deliver(newProposal(p,net,'3',salt(4),a)));
    expect(relation(c,root)).toBe('older');
    expect(()=>combine(c,root)).toThrow();
  });
  it('compares exact amounts, signing keys, path order, rules and lock addresses',()=>{
    const {p,root}=setup();
    const q=structuredClone(p);
    q.name+=' revised';
    q.actors[0].publicKey=bytesToHex(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
    q.paths[1].rules[0].value='800000000';
    q.paths.reverse();
    const next=deliver(newProposal(q,net,'1.20000002',salt(3),root));
    const changes=agreementChanges(root,next);
    expect(changes).toContainEqual({name:'Lock amount',from:'1.20000001 KAS',to:'1.20000002 KAS'});
    expect(changes.map(c=>c.name)).toEqual(expect.arrayContaining([
      'Participant '+q.actors[0].id+' key','P2SH address','Project name','Path 1 name','Path 1 rule 1',
    ]));
    expect(agreementChanges(root,deliver(root))).toEqual([]);
  });
  it('bounds imported bytes, suppresses malformed document excerpts and rejects added approval fields',()=>{
    expect(()=>importExchange('é'.repeat(175000),net)).toThrow(/350 KB/);
    expect(()=>importExchange('private input',net)).toThrow('Choose a complete agreement JSON file.');
    const {root,signed}=setup();
    const a=JSON.parse(agreementFile(signed(root)).text);
    a.approvals[0].extra='unused';
    expect(()=>importExchange(JSON.stringify(a),net)).toThrow();
  });
});
