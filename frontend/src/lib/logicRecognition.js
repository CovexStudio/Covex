// Only the canonical Studio grammar is invertible. Parsing never enables
// spending or replaces the low-level source. See docs/logic-studio.md.
import { compileProject, example, exportProject } from './logicProject.js';
import { disassemble } from './scriptBench.js';

function requireMatch(ok) {
  if(!ok) throw Error('This program cannot be reconstructed as exact Studio conditions.');
}

// The full script must pass an independent emission check below. Negative
// numbers, redundant padding and noncanonical push prefixes therefore fail.
function positive(row) {
  if(row.byte>=0x51&&row.byte<=0x60)return String(row.byte-0x50);
  if(row.byte===0x4f)return '129'; // lock-time byte 81, distinct from a signed operand
  requireMatch(row.kind==='push'&&row.size>0&&row.size<=8);
  return String(BigInt('0x'+row.data.match(/../g).reverse().join('')));
}

export function reconstructRules(redeem,network) {
  const rows=disassemble(redeem);
  const p={...example('custom',network),name:'Reconstructed rules',analysisOnly:true,paths:[]};
  const ids=new Map();
  const ranges=[];
  let i=0;
  const byte=()=>rows[i]?.byte;
  function take(op) {
    requireMatch(i<rows.length&&(op===undefined||byte()===op));
    return rows[i++];
  }
  function participant(pub) {
    if(ids.has(pub))return ids.get(pub);
    requireMatch(ids.size<p.actors.length);
    const a=p.actors[ids.size];
    a.publicKey=pub;
    a.name='Participant '+(ids.size+1);
    ids.set(pub,a.id);
    return a.id;
  }
  function condition() {
    if(byte()===0x20){
      const who=participant(take().data);
      take(0xad);
      return {type:'approve',who};
    }
    if(byte()===0xaa||byte()===0xa8){
      const type=take().byte===0xaa?'secret':'sha256';
      const value=take(0x20).data;
      take(0x88);
      return {type,value};
    }
    if(byte()===0xb3){
      // Exactly one input and output, then 0 <= in - out <= cap.
      for(const op of [0xb3,0x51,0x9d,0xb4,0x51,0x9d,0,0xbe,0,0xc2,0x94,0x76,0,0xa2,0x69])take(op);
      const value=positive(take());
      take(0xa1);take(0x69);
      return {type:'feeCap',value};
    }
    if(byte()===0xb4){
      take();take(0x51);take(0x9d);
      if(byte()===0xb9){
        take();take(0xbf);take(0);take(0xc3);take(0x88);
        return {type:'renew'};
      }
      take(0);
      if(byte()===0xc3){
        take();
        const dest=take().data;
        take(0x88);
        if(/^000020[0-9a-f]{64}ac$/.test(dest))return {type:'pay',who:participant(dest.slice(6,-2))};
        requireMatch(/^0000aa20[0-9a-f]{64}87$/.test(dest));
        return {type:'next',value:dest.slice(4)};
      }
      take(0xc2);
      const value=positive(take());
      if(byte()===0x9d){take();return {type:'amount',value};}
      requireMatch(byte()===0xa2||byte()===0xa1);
      const type=take().byte===0xa2?'minOutput':'maxOutput';
      take(0x69);
      return {type,value};
    }
    const value=positive(take());
    if(byte()===0xb0||byte()===0xb1)return {type:take().byte===0xb0?'time':'delay',value};
    const who=[];
    while(byte()===0x20){
      requireMatch(who.length<4);
      who.push(participant(take().data));
    }
    requireMatch(who.length>=2&&Number(value)<=who.length);
    take(0x50+who.length);take(0xaf);
    return {type:'quorum',who,required:Number(value)};
  }

  for(;;){
    requireMatch(p.paths.length<12);
    const fork=byte()===0x63;
    if(fork)take();
    const path={label:'Path '+(p.paths.length+1),rules:[]};
    const positions=[];
    while(!(byte()===0x51&&[0x67,0x68,undefined].includes(rows[i+1]?.byte))){
      requireMatch(i<rows.length&&path.rules.length<32);
      const from=rows[i].offset;
      path.rules.push(condition());
      positions.push({from,to:rows[i-1].offset+rows[i-1].length});
    }
    take(0x51);
    requireMatch(path.rules.length);
    p.paths.push(path);
    ranges.push(positions);
    if(!fork)break;
    take(0x67);
  }
  for(let n=1;n<p.paths.length;n++)take(0x68);
  requireMatch(i===rows.length);
  const program=compileProject(p,network);
  requireMatch(program.redeem===redeem && !program.unbound.length && program.analysisOnly);
  return {project:p,program,ranges};
}

export function exportRuleCopy(project,view) {
  // Re-resolve the latest raw text instead of trusting a previous UI match.
  const source=compileProject(project,project.network);
  requireMatch(source.opaque&&source.redeem===view.redeem&&source.lock===view.lock);
  const copy=reconstructRules(source.redeem,project.network);
  requireMatch(copy.program.lock===source.lock);
  const file=exportProject(copy.project);
  requireMatch(file.length<160000);
  return file;
}
