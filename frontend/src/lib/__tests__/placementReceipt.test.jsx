import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTierIntent, readTierPayment, readTierIntent, readPlacement } from '../tierIntent.js';
import { availableTierPrice, readTierQuote } from '../tierQuote.js';
import { MAINNET_TREASURY_ADDRESS as treasury } from '../../config/treasury.js';
import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { TierPayInstructions, PaymentProgress } from '../../components/TierPaySheet.jsx';

const tx='ab'.repeat(32), beneficiary=encodeKaspaAddress(new Uint8Array(32).fill(1));
const payer=encodeKaspaAddress(new Uint8Array(32).fill(2));
const tier={name:'Builder',id:'BUILDER',price:'12.00000001'};
const intent={ ok:true,intent_id:'00000000aabbccdd',network:'mainnet',beneficiary,tier:tier.id,
  treasury_address:treasury,price_kas:tier.price,price_sompi_exact:'1200000001',amount_kas:'12.00000002',
  amount_sompi_exact:'1200000002',status:'waiting',confirmations:0,required_confirmations:6,
  as_of:1900000000,permanent:true };
const fetcher=body=>async()=>Response.json(body);
const receipt={ok:true,via:'note',tx_id:tx,network:'mainnet',beneficiary,tier:tier.id,payer,
  treasury_address:treasury,amount_sompi_exact:intent.price_sompi_exact,
  required_confirmations:6,confirmations:6,status:'confirmed'};
const reviewed={intent,via:'note',payer};

it('validates sale availability, quote freshness and a supported plan before displaying a payable price',()=>{
  const tierRow={name:'BUILDER',currency:'EUR',price_eur:10,price_kas_exact:'12.00000001',price_sompi_exact:'1200000001'};
  const body={on_sale:true,tiers:[tierRow],currency:'EUR',rate:{status:'fresh',eur_per_kas:0.83},quote_valid_until:200};
  const read=(patch,now=199)=>availableTierPrice(readTierQuote({...body,...patch}),'BUILDER',now);
  expect(read({})).toBe(tier.price);
  expect(read({},200)).toBeNull();
  for(const patch of [{on_sale:false},{rate:{status:'stale'}},{quote_valid_until:null},
    {rate:{status:'fresh',stale:true,eur_per_kas:1}},{tiers:[tierRow,tierRow]}])expect(read(patch)).toBeNull();
  expect(read({currency:'KAS',tiers:[{name:tier.id,currency:'KAS',price_kas:5}],quote_valid_until:null})).toBe(5);
});
it('binds a newly created payment to the configured treasury, mainnet, reference, tag and clock',async()=>{
  const open=patch=>createTierIntent({tier:tier.id,beneficiary,quotedKas:tier.price},fetcher({...intent,...patch}));
  await expect(open({})).resolves.toMatchObject({intent_id:intent.intent_id});
  for(const patch of [{treasury_address:payer},{network:'testnet'},{intent_id:''},{permanent:false},
    {as_of:0},{required_confirmations:0},{payment_uri:'changed'},{payment_note:'changed'},{status:'confirmed'}])
    await expect(open(patch)).rejects.toThrow();
});
it('matches a payment only to the same payer, method, transaction, account, plan and amount',async()=>{
  const status=patch=>readTierPayment(tx,fetcher({...receipt,...patch}),reviewed);
  await expect(status({})).resolves.toMatchObject({status:'confirmed'});
  for(const patch of [{payer:beneficiary},{beneficiary:payer},{tier:'MAX'},{tx_id:'cc'.repeat(32)},{via:'tag'},
    {confirmations:1},{network:'testnet'},{treasury_address:payer},{amount_sompi_exact:'1200000002'},
    {status:'paid'},{required_confirmations:1},{confirmations:'6'}])
    await expect(status(patch)).rejects.toThrow();
});
it('rejects tag status swaps and observations from before this review',async()=>{
  const seen={...intent,status:'seen',confirmations:1,payer,tx_id:tx,seen_at:intent.as_of};
  const read=patch=>readTierIntent(intent.intent_id,fetcher({...seen,...patch}),intent.as_of,intent);
  await expect(read({})).resolves.toMatchObject({status:'seen'});
  for(const patch of [{seen_at:intent.as_of-1},{payer:null},{tx_id:''},{required_confirmations:1},
    {confirmations:-2},{status:'confirmed'},{as_of:intent.as_of-1}])
    await expect(read(patch)).rejects.toThrow();
});
it('removes payment controls once observed and separates settlement from current placement',()=>{
  const pay=patch=>renderToStaticMarkup(<TierPayInstructions tier={tier} intent={{...intent,...patch}} canSend/>);
  const seen=pay({status:'seen',confirmations:2,payer,tx_id:tx});
  expect(seen).not.toContain('kaspa-pay-link');
  expect(seen).not.toContain('pay-with-covex-wallet');
  expect(seen).toContain(tx);
  const done=renderToStaticMarkup(<PaymentProgress txid={tx} payment={receipt} beneficiary={beneficiary} tierName="Builder"/>);
  expect(done).not.toMatch(/placement active/i);
  expect(done).toContain('Payment confirmed');
});

it('checks current entitlements separately from confirmed history and binds them to the target',async()=>{
  const active={status:'active',highest_tier:'PRO',expires_at:200,network:'mainnet',address:beneficiary};
  const get=patch=>readPlacement(beneficiary,fetcher({...active,...patch}),199);
  await expect(get({})).resolves.toEqual({tier:'PRO',until:200,state:'active'});
  for(const patch of [{network:'other'},{address:payer},{address:undefined},{status:'unavailable'},
    {expires_at:199},{expires_at:0},{highest_tier:'UNKNOWN'}])await expect(get(patch)).rejects.toThrow();
  await expect(get({status:'lapsed',expires_at:198,highest_tier:null,lapsed_tier:'PRO'}))
    .resolves.toEqual({tier:'PRO',until:198,state:'lapsed'});
});
