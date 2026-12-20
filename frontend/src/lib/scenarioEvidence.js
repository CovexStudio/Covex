import { hexToBytes } from '@noble/hashes/utils';
import { push } from './logicProject.js';
import { storageMass, MAX_STORAGE_MASS } from './storageMass.js';
import { computeMassForShape, FEE_RATE_SOMPI_PER_GRAM } from './redeemer/spendFeeBound.js';
import { parseItems, validateSampleItems } from './transactionScenario.js';

// One unbound v0 P2SH input, one version-zero output, zero payload. Match
// backend/src/scenario/multi.rs and the v0 branch of broadcast.rs. Compute
// locally from the actual encoded pushes. Never store the witness here.
export function singleCaseCost(body) {
  const scriptBytes = [...body.items,body.redeem].reduce((n, item) => n + push(hexToBytes(item)).length / 2, 0);
  const outBytes = body.output.length / 2;
  const compute = computeMassForShape([[scriptBytes,body.sigops]],[outBytes],0);
  const size = compute - BigInt(2 + outBytes) * 10n - BigInt(body.sigops) * 1000n;
  const transient = 2n * size;
  const storage = storageMass([{value:'100000000',scriptLen:35}],[{value:body.value,scriptLen:outBytes}]);
  const floor = (compute > transient ? compute : transient) * FEE_RATE_SOMPI_PER_GRAM;
  return { scriptBytes, size:String(size), compute:String(compute), transient:String(transient),
    storage, floor:String(floor), belowFloor:100000000n - BigInt(body.value) < floor,
    storageLimit:storage > MAX_STORAGE_MASS };
}

export function effectiveInputs(row,items) {
  // For deduplication only. Leave the user's text and temporary overrides
  // intact. Never coerce an invalid item to a different witness.
  try {
    const stack=row.witness===undefined?validateSampleItems(items):parseItems(row.witness);
    return {...row,sigops:row.sigops??'1',witness:stack.map(x=>x.toLowerCase()||'-').join(' ')};
  } catch { return row; }
}

// Only infer a selector if IF reads the witness before any other instruction.
export function witnessCases(view,row,text) {
  if (!view.opaque) return [];
  const first = view.redeem.slice(0,2).toLowerCase();
  const top = first === '63' || first === '64';
  const base = parseItems(text).slice(0,-1).map(item => item || '-');
  const cases = top
    ? [['Selector 01','01'],['Empty selector','-']]
    : [['Empty top item','-'],['Literal zero','00'],['Top item 01','01']];
  return cases.map(([name,item]) => {
    const witness = [...base,item].join(' ');
    parseItems(witness);
    return { ...row, name, witness, expected:'observe', variant:row.variant==='destination'?'destination':'match' };
  });
}

// Full byte equality only. The optional checked corpus uses the exact v0
// one-input context. v1 binding demos and compile-only examples stay excluded.
export function matchingChecks(view,examples) {
  if (!view.opaque) return [];
  const item = examples.find(e => !e.binding && e.redeem === view.redeem);
  if (!item) return [];
  return ['accepted','rejected'].map((expected,i) => ({
    name:item.id + (i ? ' · negative' : ' · positive'), index:0, variant:'match',
    value:'99000000', lock:'0', sequence:'0', sigops:'1', expected,
    witness:(i ? item.no : item.yes).map(x => x || '-').join(' '),
  }));
}

export function followUpAmounts(parent, child, projectLock) {
  const held = tx => tx.outputs.reduce((sum,o) => o.output === projectLock ? sum + BigInt(o.value) : sum, 0n);
  const parentHeld = held(parent.transaction);
  const accepted = child.result.result === 'accepted';
  const consumed = BigInt(parent.transaction.outputs[parent.index].value);
  return {
    before:String(parentHeld),
    after:String(accepted ? parentHeld - consumed + held(child.transaction) : parentHeld),
    fees:String(BigInt(parent.report.result.fee_sompi) + (accepted ? BigInt(child.result.fee_sompi) : 0n)),
  };
}

export const differentP2sh=(lock,current)=>/^aa20[0-9a-f]{64}87$/.test(lock)&&lock!==current;

// The original and successor locks can both have unspent sibling outputs.
// A rejected child leaves all parent amounts intact.
export function originalRetained(parent,child) {
  const held=tx=>tx.outputs.reduce((sum,o)=>o.output===parent.originalLock?sum+BigInt(o.value):sum,0n);
  return String(held(parent.transaction)+(child.result.result==='accepted'?held(child.transaction):0n));
}
