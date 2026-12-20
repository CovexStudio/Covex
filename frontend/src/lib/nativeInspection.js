// Treat a replay digest as transaction correlation only. Inspection can
// explain an ordinary VM result, never grant permission or replace it.
import { normalizeScriptHex } from './kaspaScript.js';
import { disassemble } from './scriptBench.js';
import { isRawRedeemHex, resolveKaspaScript } from './opcodeScript.js';

export const MAX_VISITS=256;
const inRange=(n,limit)=>Number.isInteger(n)&&n>=0&&n<=limit;

const errors=[
  ['EmptyStack InvalidStackOperation','A required stack item was missing. Check the number and order of witness pushes.'],
  ['EvalFalse','The final value was false. Check the branch and its final comparison.'],
  ['CleanStack','Extra items remained at the end. Leave exactly one true result.'],
  ['VerifyError','A required condition failed. Check the inputs to the verification instruction.'],
  ['NullFail InvalidSignature SigcacheSignatureInvalid InvalidSigHashType InvalidSignatureCount','A signature check failed. Review the temporary participants, signature order and exact transaction fields.'],
  ['InvalidPubkey InvalidPubKeyCount PubKeyFormat','Check the public key encoding, key count and signing group.'],
  ['UnsatisfiedLockTime','The transaction timing did not satisfy a lock. Check lock time, sequence and their units.'],
  ['InvalidOutputIndex InvalidInputIndex InvalidIndex','An input or output index is outside the simulated transaction. Indices start at zero.'],
  ['InvalidCovInputIndex CovenantsError','The instruction needs a compatible covenant context. These samples have no covenant ID or output bindings.'],
  ['InvalidSource NotATransactionInput BlockNotSelected BlockAlreadyPruned BlockIsTooDeep InvalidLengthOfBlockHash','The operation needs context that this synthetic transaction could not supply.'],
  ['ErrUnbalancedConditional InvalidState','Check conditional nesting, argument types and the current stack.'],
  ['MalformedPushSize MalformedPush SignatureScriptNotPushOnly NotMinimalData','Check push lengths, witness encoding and minimal number representation.'],
  ['InvalidOpcode OpcodeReserved OpcodeDisabled','The VM did not allow this instruction. Review its availability in the opcode reference.'],
  ['EarlyReturn','The script reached a return instruction and stopped.'],
  ['NoScripts','The VM had no script to evaluate.'],
  ['Serialization NumberTooBig','Check the size and encoding of script numbers and data.'],
  ['InvalidRange OutOfBoundsSubstring','Check the start, end and length against the actual byte string.'],
  ['StackSizeExceeded TooManyOperations ElementTooBig ScriptSize','Reduce script size, stack depth or item lengths.'],
  ['ExceededCommittedScriptUnits ExceededSigOpLimit','The execution exceeded its declared budget. Check the signature operations and reduce script work.'],
];
const hints=new Map(errors.flatMap(([names,detail])=>names.split(' ').map(code=>[code,detail])));
export function diagnostic(code){
  return hints.has(code)?{code,detail:hints.get(code)}:null;
}
export function readInspection(raw,{index,digest,redeem,verdict,items,sigops}){
  if(raw?.state!=='recorded'){
    return {state:['disabled','timeout','limit','mismatch'].includes(raw?.state)?raw.state:'unavailable'};
  }
  const bad={state:'mismatch'};
  // Pinned v2.0.1 v0 budgets. 100,000 script units per sigop plus
  // 9,999 free units, with at most 244 items across the two stacks.
  if(!['accepted','rejected'].includes(verdict)||!inRange(items,64)||!inRange(sigops,64)||
    !/^[a-f0-9]{64}$/.test(digest)||raw.digest!==digest||raw.vm!=='2.0.1'||raw.index!==index||
    !Array.isArray(raw.rows)||!raw.rows.length||raw.rows.length>MAX_VISITS||
    !inRange(raw.operations,MAX_VISITS)||raw.rows.length>raw.operations||
    !inRange(raw.used_units,0xffffffff)||raw.allowed_units!==9999+100000*sigops||
    !inRange(raw.used_sigops,sigops)||raw.used_units>raw.allowed_units||raw.used_units<100000*raw.used_sigops||
    (verdict==='accepted'&&raw.rows.length!==raw.operations))return bad;
  let instructions;
  try{instructions=disassemble(redeem);}catch{return bad;}
  if(instructions.length!==raw.operations)return bad;
  const rows=[],parents=[];
  let enabled=true;
  for(const [i,row] of raw.rows.entries()){
    if(!Array.isArray(row)||row.length!==5)return bad;
    const [offset,byte,main,alt,active]=row;
    if(instructions[i].offset!==offset||instructions[i].byte!==byte||
      !inRange(main,244)||!inRange(alt,244)||main+alt>244||active!==enabled||
      (i===0&&(main!==items||alt!==0)))return bad;
    const next=raw.rows[i+1];
    if(i+1<raw.rows.length){
      if(!Array.isArray(next))return bad;
      const enter=byte===0x63||byte===0x64;
      if(enter||byte===0x67||byte===0x68||!active){
        if(next[2]!==main-(enter&&active?1:0)||next[3]!==alt)return bad;
        if(enter){
          parents.push(active);
          // Condition values are intentionally never included in the response.
          if(typeof next[4]!=='boolean')return bad;
          enabled=active&&next[4];
        }else if(byte===0x67||byte===0x68){
          if(!parents.length)return bad;
          enabled=byte===0x67?parents.at(-1)&&!active:parents.pop();
        }
      }
    }
    // The branch flag is reconstructed from the VM's recorded IF input.
    // IF, NOTIF, ELSE, ENDIF are control instructions even in skipped blocks.
    const visit=[0x63,0x64,0x67,0x68].includes(byte)?'Control':active?'Active':'Skipped';
    rows.push({offset,byte,main,alt,visit,active});
  }
  return {state:'recorded',vm:raw.vm,digest,index,operations:raw.operations,
    used:raw.used_units,limit:raw.allowed_units,sigops:raw.used_sigops,rows};
}

// Narrow source map for the Test view. No heuristic matching. Either the
// complete source and every individual token round-trip or use offsets only.
// Preserve the recovery kit's existing assembler and authorization surface.
function rawPositions(source,redeem,ops){
  if(typeof source!=='string'||source.length>100000)return [];
  // Offsets are measured in original UTF-16 code units. The assembler
  // normalizes CRLF. Keep the corresponding source index at every boundary.
  let text='';
  const positions=[];
  for(let i=0;i<source.length;i++){
    positions.push(i);
    if(source[i]==='\r'){
      text+='\n';
      if(source[i+1]==='\n')i++;
    }else text+=source[i];
  }
  positions.push(source.length);
  const offsets=[],spans=[];
  if(isRawRedeemHex(text)){
    // Read-only disassembly is available even for a refused instruction.
    // The full bytes must still match. No compile or funding rule changes.
    if(normalizeScriptHex(text)!==redeem)return [];
    let start=text.search(/\S/);
    if(/^0x/i.test(text.slice(start)))start+=2;
    for(let i=start;i<text.length;i++)if(!/\s/.test(text[i]))offsets.push(i);
    if(offsets.length!==redeem.length)return [];
    for(const op of ops)spans.push([offsets[op.offset*2],offsets[(op.offset+op.length)*2-1]+1]);
  }else{
    if(resolveKaspaScript(text).hex!==redeem)return [];
    const token=/[\s,]+|\/\/[^\n]*|#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|<[^>\n]*>|0[xX][0-9a-fA-F]+|-?\d+|[A-Za-z_][A-Za-z0-9_]*|./g;
    let i=0;
    for(const match of text.matchAll(token)){
      const word=match[0];
      if(/^[\s,#]/.test(word)||word.startsWith('//'))continue;
      // Preserve assembly interpretation of a bare number or a data push.
      if(!ops[i]||resolveKaspaScript(word+' // token').hex!==ops[i].hex)return [];
      spans.push([match.index,match.index+word.length]);
      i++;
    }
    if(i!==ops.length)return [];
  }
  let cursor=0,line=1,column=1;
  return spans.map(([target,after])=>{
    while(cursor<target){
      if(text[cursor]==='\n'){line++;column=1;}else column++;
      cursor++;
    }
    return {start:positions[target],end:positions[after],line,column,location:'Line '+line+' · column '+column};
  });
}

function rulePositions(view,ops){
  if(!Array.isArray(view.paths)||!view.paths.length||view.paths.length>12||
    !view.paths.every(path=>Array.isArray(path?.parts)&&path.parts.length<=32&&
      path.parts.every(part=>typeof part?.hex==='string'&&part.hex.length<=view.redeem.length&&/^(?:[0-9a-f]{2})+$/.test(part.hex))))return [];
  let bytes='';
  const labels=[];
  function append(hex,label){
    for(let i=0;i<hex.length;i+=2)labels.push(label);
    bytes+=hex;
  }
  for(const [i,path] of view.paths.entries()){
    const name='Path '+(i+1);
    if(i)append('67',name+' · alternate branch');
    if(i<view.paths.length-1)append('63',name+' · selector');
    path.parts.forEach((part,j)=>append(part.hex,name+' · condition '+(j+1)));
    append('51',name+' · true result');
  }
  append('68'.repeat(view.paths.length-1),'Close branch');
  return bytes===view.redeem?ops.map(op=>({location:labels[op.offset]})):[];
}
export function instructionLocations(redeem,view,source=''){
  let ops;
  try{ops=disassemble(redeem);}catch{return [];}
  const locations=view?.redeem===redeem
    ?(view.opaque?rawPositions(source,redeem,ops):rulePositions(view,ops)):[];
  return ops.map(({offset,byte,ref,length},i)=>({offset,byte,length,
    name:ref.name,effect:ref.stack,meaning:ref.text,location:'',...locations[i]}));
}

// Only compare states the VM actually visited. In particular a terminal
// rejection has no next stack snapshot. No values are inferred from depths.
export function explainVisit(rows, index) {
  const row=rows[index],next=rows[index+1];
  if (!row) return null;
  let branch='';
  if (row.visit==='Skipped') branch='Skipped in an inactive branch.';
  else if (row.byte===0x63 || row.byte===0x64) {
    if (!row.active) branch='Nested condition skipped. No selector consumed.';
    else if (next) {
      const positive=row.byte===0x63?next.active:!next.active;
      branch='Selector was '+(positive?'true':'false')+'. '+(next.active?'Entered':'Skipped')+' the first arm.';
    }
  } else if (row.byte===0x67 && next) branch=next.active?'Entered the alternate arm.':'Skipped the alternate arm.';
  else if (row.byte===0x68 && next) branch=next.active?'Rejoined an active branch.':'Still inside a skipped branch.';
  const depth=key=>next?row[key]+' → '+next[key]:String(row[key])+' before';
  return {branch,main:depth('main'),alt:depth('alt')};
}

// Only highlight a verified exact token or the actual encoded instruction.
// Bound the preview to avoid duplicating a long script or showing comments.
export function instructionSample(op, source, redeem) {
  if (!op) return null;
  const mapped=typeof source==='string' && Number.isInteger(op.start) && Number.isInteger(op.end) &&
    op.start>=0 && op.end>op.start && op.end<=source.length;
  const start=op.offset*2,end=start+op.length*2;
  const token=mapped?source.slice(op.start,op.end):redeem.slice(start,end);
  return {
    token:token.length<=72?token:token.slice(0,34)+'…'+token.slice(-34),
    before:mapped?'':(start>16?'…':'')+redeem.slice(Math.max(start-16,0),start),
    after:mapped?'':redeem.slice(end,end+16)+(redeem.length>end+16?'…':''),
    mapped,
  };
}
