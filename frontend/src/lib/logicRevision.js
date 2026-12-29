import { sha256Hex } from './platform/codec.js';
import { memberInputToXonly } from './multiparty/kaspaAddress.js';
import { compileProject } from './logicProject.js';
import { typedRanges } from './logicXray.js';

// Derive IDs without changing the public v1 schema or its commitment. The
// occurrence distinguishes repeated conditions. Moving a condition preserves
// its ID, while changing its predicate changes the ID and invalidates results.
const encoder=new TextEncoder();
const digest=value=>sha256Hex(encoder.encode(JSON.stringify(value)));
export function ruleIndex(project,view) {
  if (project.raw.trim()) return null;
  const ranges=typedRanges(view);
  return project.paths.map((path,i)=>{
    const seen=new Map();
    const id='v1.path.'+i;
    return {id,selectors:view.paths?.[i]?.controls || null,
      nodes:path.rules.map((rule,j)=>{
        const key=digest([rule.type,rule.who,rule.required,rule.value]);
        const n=(seen.get(key)||0)+1;
        seen.set(key,n);
        return {id:id+'.'+key+'.'+n,type:rule.type,actors:[rule.who].flat().filter(Boolean),
          bytes:ranges?.[i]?.[j] || null,witness:view.paths?.[i]?.parts[j].stack || []};
      })};
  });
}

export function quorumProblem(rule) {
  if (rule.type!=='quorum')return '';
  if (rule.who.length<2)return 'Choose at least two participants for this group.';
  if (rule.required>rule.who.length)return 'Choose at most '+rule.who.length+' approvals or add another signer.';
  return '';
}

export function moveConditions(rules,selection,direction) {
  const selected=[...new Set(selection)].sort((a,b)=>a-b);
  if (![-1,1].includes(direction) || !selected.length ||
      selected.some(i=>!Number.isInteger(i) || i<0 || i>=rules.length || i+direction<0 || i+direction>=rules.length))return null;
  const next=rules.slice();
  for(const i of direction===1?[...selected].reverse():selected) {
    [next[i],next[i+direction]]=[next[i+direction],next[i]];
  }
  return {rules:next,selected:selected.map(i=>i+direction)};
}

// Never infer rules from unrecognized bytecode. The proposed visual document
// is the project's own previous typed paths. Compare its actual emission.
export function compareRules(project,network,pub) {
  const inspect=p=>{
    try { return compileProject(p,network,pub); }
    catch (error) { return {error:error.message}; }
  };
  const raw=inspect(project);
  const typed=inspect({...project,raw:'',witness:[]});
  let first=null;
  if (raw.redeem && typed.redeem && raw.redeem!==typed.redeem) {
    first=0;
    while(raw.redeem.slice(first*2,first*2+2)===typed.redeem.slice(first*2,first*2+2))first++;
  }
  return {raw,typed,first};
}

// A user can copy an example's public key from the generated script back
// into the participants form. Its private counterpart disappears with this
// simulator. Never carry that key into an apparently fundable saved project.
export function guardedProject(project,sampleKeys) {
  if (project.analysisOnly) return project;
  const temporary=new Set(Object.values(sampleKeys));
  for (const actor of project.actors) {
    if (!actor.publicKey) continue;
    try {
      if (temporary.has(memberInputToXonly(actor.publicKey,project.network))) return {...project,analysisOnly:true};
    } catch { /* The project validator reports malformed inputs. */ }
  }
  return project;
}
