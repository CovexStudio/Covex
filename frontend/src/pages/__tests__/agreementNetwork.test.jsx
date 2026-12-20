import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { example } from '../../lib/logicProject.js';
import { newProposal } from '../../lib/agreementExchange.js';
import { encodeKaspaAddress } from '../../lib/multiparty/kaspaAddress.js';
import { Agreement } from '../Agreement.jsx';

const session=vi.hoisted(()=>({}));
vi.mock('../../components/WalletContext.jsx',()=>({useWallet:()=>session}));

it('offers explicit review for canonical mainnet wallet aliases while retaining all approval gates',()=>{
  const project=example('vault','mainnet');
  const publicKeys=project.actors.map(()=>schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
  project.actors.forEach((a,i)=>{a.publicKey=bytesToHex(publicKeys[i]);});
  const room=newProposal(project,'mainnet','2','fa'.repeat(32));
  const signMessage=vi.fn();
  const shows=patch=>{
    Object.assign(session,{address:encodeKaspaAddress(publicKeys[0]),network:'mainnet',
      activeWalletId:'Covex',isDevMode:false,networkMismatch:false,signMessage},patch);
    const html=renderToStaticMarkup(<Agreement project={project} network="mainnet" room={room}/>);
    return html.includes('Review agreement in wallet');
  };
  for (const network of ['mainnet','kaspa_mainnet','mainnet-1',{networkId:'mainnet'}])expect(shows({network})).toBe(true);
  for (const network of [null,'','testnet-12','unknown','mainnet-2','devnet'])expect(shows({network})).toBe(false);
  for(const patch of [{networkMismatch:true},{isDevMode:true},{activeWalletId:'other'},
    {address:encodeKaspaAddress(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()))}]){
    expect(shows(patch)).toBe(false);
  }
  expect(signMessage).not.toHaveBeenCalled();
});
