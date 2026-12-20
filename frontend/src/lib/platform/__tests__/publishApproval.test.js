import { expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from '../../multiparty/kaspaAddress.js';
import { signMessageWithKey } from '../../../wallet/core/signMessage.js';
import { canonical, fingerprint } from '../publication.js';
import { deployEvent, publishProject, setOnExplore } from '../api.js';
import { newEventId } from '../publicationHints.js';
import { bytesToHex } from '../codec.js';

function setup(change) {
  const key = schnorr.utils.randomPrivateKey();
  const pub = schnorr.getPublicKey(key);
  const address = encodeKaspaAddress(pub);
  const root = {contract:'Demo',txid:'ab'.repeat(32),index:0,covenant_id:''};
  const id = newEventId(bytesToHex(pub),root);
  const record = {name:'Demo',summary:'Sample',listed:true,contracts:[{name:'Demo',source:'sample',ctor_args:[]}],roots:[root],
    ui:{entry:'index.html',files:{'index.html':{size:1,sha256:fingerprint('x')}}}};
  const stored = {...record,kind:null,cover:null,fee_vault:null,steps:[],attesters:[],
    ui:{...record.ui,digest:fingerprint('index.html\nindex.html 1 '+fingerprint('x')+'\n')}};
  const nonce = '446b81d8-6ede-45ca-8309-b5a3f654a195';
  const digest = fingerprint(canonical(stored));
  const project = {id,owner_address:address,owner_xonly:bytesToHex(pub),record:stored,digest,revision:1,ui:{digest:stored.ui.digest,review:'passed',version:1}};
  const signMessage = vi.fn(message => signMessageWithKey(message, change === 'key' ? schnorr.utils.randomPrivateKey() : key));
  let signed;
  const fetchImpl = vi.fn(async (url, opts) => {
    const body = JSON.parse(opts.body || '{}');
    const data = () => {
      if(url.includes('/digest')) {
        const normalized = change === 'source' ? {...stored,contracts:[]} : typeof change === 'object' ? {...stored,...change} : stored;
        return {record:normalized,digest:fingerprint(canonical(normalized))};
      }
      if(url.includes('/challenge')) {
        const params = new URL(url,'https://example.test').searchParams;
        signed = ['Covex creator platform','purpose: '+params.get('purpose'),'target: '+params.get('target'),'digest: '+params.get('digest'),'nonce: '+nonce].join('\n');
        return {nonce,message:change === 'challenge' ? signed+' ' : signed};
      }
      return {project:{...project,id:change==='id'?'cd'.repeat(32):id,digest:change==='receipt'?'ff'.repeat(32):digest,signed_message:signed,signature:body.signature,creator_hidden_now:true}};
    };
    return {ok:true,json:async()=>data()};
  });
  return {args:{record,project,address,signMessage,onExplore:false},opts:{fetchImpl}};
}

it('verifies the publication and the creator listing receipt',async()=>{
  const {args,opts}=setup();
  expect((await publishProject(args,opts)).project.id).toBe(args.project.id);
  expect((await setOnExplore(args,opts)).creator_hidden_now).toBe(true);
});
it.each(['source','challenge','key','receipt','id'])('rejects a changed %s', async change=>{
  const {args,opts}=setup(change);
  await expect(publishProject(args,opts)).rejects.toThrow();
  expect(args.signMessage).toHaveBeenCalledTimes(['source','challenge'].includes(change)?0:1);
  expect(opts.fetchImpl.mock.calls.some(([url])=>url.endsWith('/platform/projects'))).toBe(['receipt','id'].includes(change));
});

it.each([{summary:'changed'},{name:'Other'},{listed:false},{attesters:[{label:'other'}]},{steps:[{}]},{kind:{}},{fee_vault:{}},{card:{}},{cover:{}}])('does not sign unreviewed changes to %j',async change=>{
  const {args,opts}=setup(change);
  await expect(publishProject(args,opts)).rejects.toThrow();
  expect(args.signMessage).not.toHaveBeenCalled();
});
it('does not send an approved record after the account changed',async()=>{
  const {args,opts}=setup();
  args.isCurrent=()=>args.signMessage.mock.calls.length===0;
  await expect(publishProject(args,opts)).rejects.toThrow(/wallet/i);
  expect(args.signMessage).toHaveBeenCalledOnce();
  expect(opts.fetchImpl.mock.calls.some(([url])=>url.endsWith('/platform/projects'))).toBe(false);
});

it('rejects changed interface bytes before requesting a publication signature',async()=>{
  const {args,opts}=setup();
  const uiFiles={'index.html':new TextEncoder().encode('y')};
  await expect(deployEvent({...args,uiFiles},opts)).rejects.toThrow(/files changed/i);
  expect(args.signMessage).not.toHaveBeenCalled();
  expect(opts.fetchImpl).not.toHaveBeenCalled();
});

it.each(['accepted','manifest','receipt','revision'])('checks the exact uploaded and published interface (%s)',async mode=>{
  const {args,opts}=setup();
  const uiFiles={'index.html':new TextEncoder().encode('x')};
  const upload='cc'.repeat(32);
  const {digest}=args.project.ui;
  const reply=body=>({ok:true,json:async()=>body});
  let project;
  const chunks=[];
  const fetchImpl=async(url,o)=>{
    if(url.endsWith('/platform/projects')){
      const result=await (await opts.fetchImpl(url,o)).json();
      project=result.project;
      // Changing the active editor after signing cannot change the approved upload.
      uiFiles['index.html'][0]=0;
      return reply({project:{...project,ui:{digest,review:'pending',version:null}}});
    }
    if(url.endsWith('/site/begin'))return reply({upload,digest:mode==='manifest'?upload:digest});
    if(url.endsWith('/'+upload+'/chunk')){
      chunks.push(JSON.parse(o.body));
      return reply({ok:true});
    }
    if(url.endsWith('/'+upload+'/finish'))return reply({...project.ui,digest:mode==='receipt'?upload:digest});
    if(url.endsWith('/'+args.project.id))return reply({project:{...project,revision:mode==='revision'?2:1}});
    return opts.fetchImpl(url,o);
  };
  const publish=deployEvent({...args,uiFiles},{fetchImpl});
  if(mode==='accepted')await expect(publish).resolves.toMatchObject({id:args.project.id,ui:args.project.ui});
  else await expect(publish).rejects.toThrow(/changed|verified/);
  expect(chunks).toEqual(mode==='manifest'?[]:[{path:'index.html',offset:0,data:'eA=='}]);
  expect(args.signMessage).toHaveBeenCalledOnce();
});
