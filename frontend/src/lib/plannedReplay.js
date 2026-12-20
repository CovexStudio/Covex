// Canonical v1 replay layout in backend/src/toccata_oracle.rs. The server
// constructs both transactions independently from the bounded public fields.
// This correlates a response with this invocation. It does not attest the VM.
import {sha256} from '@noble/hashes/sha256';
import {hexToBytes as bytes,bytesToHex as hex} from '@noble/hashes/utils';
import {p2shLockHex} from './kaspaScript.js';

export const plannedContext='p2sh-v1-funding';
export function plannedWire(req,missing=false){
  const wire=[];
  const put=(n,width)=>{
    let v=BigInt(n);
    if(v<0n||v>=1n<<BigInt(8*width))throw new Error('Value outside the v1 replay range.');
    for(let i=0;i<width;i++){wire.push(Number(v&255n));v>>=8n;}
  };
  const chunk=h=>{const data=bytes(h);put(data.length,4);wire.push(...data);};
  put(1,2);put(req.lock,8);put(0,4); // v1, lock time, no payload
  put(1,2);put(0,32);put(0,4); // one synthetic outpoint
  put(req.sequence,8);put(0,1);put(1,1);put(req.budget,2);
  // Remove exactly the first 0x41 + 65-byte signature, retaining selectors.
  chunk(missing?req.witness.slice(132):req.witness);
  put(req.amount,8);put(0,2);chunk(p2shLockHex(bytes(req.redeem)));
  put(1,8);put(0,1);put(0,1); // DAA 1, regular coin, no covenant ID
  put(1,2);put(req.value,8);put(0,2);chunk(req.output);
  put(0,1);put(0,2); // unbound output, execute input 0
  return Uint8Array.from(wire);
}
export function plannedTrace(req,missing=false){
  return hex(sha256(plannedWire(req,missing)));
}
