// A sample emitting a byte is not necessarily a meaningful way to author it.
// Only expose the operation the condition actually constrains. In particular,
// never use dispatcher, stack housekeeping or implicit type checks as a recipe.
import { BUILD_FUNCTIONS, fillFunction, renderContract } from './buildFunctions.js';
import { bindCondition } from './conditionBindings.js';
import { recipes } from './conditionRecipes.js';
import { LOCKTIME_THRESHOLD } from './daa.js';

export const RULE_OPS = Object.freeze({
  owner: ['OpCheckSig'],
  'either-fixed': ['OpCheckSig', 'OpBoolOr'],
  'any-of-3': ['OpCheckSig', 'OpBoolOr'],
  'all-of-3': ['OpCheckSig'],
  'two-of-3': ['OpCheckSig'],
  deadline: ['OpCheckLockTimeVerify'],
  timestamp: ['OpCheckLockTimeVerify'],
  age: ['OpCheckSequenceVerify'],
  'one-output': ['OpTxOutputCount', 'OpNumEqual'],
  'at-most': ['OpTxOutputCount', 'OpLessThanOrEqual'],
  'at-least': ['OpTxOutputCount', 'OpGreaterThanOrEqual'],
  'one-input': ['OpTxInputCount', 'OpNumEqual'],
  'input-index': ['OpTxInputIndex', 'OpNumEqual'],
  'input-at-least': ['OpTxInputAmount', 'OpGreaterThanOrEqual'],
  'output-at': ['OpTxOutputAmount', 'OpGreaterThanOrEqual'],
  'exact-at': ['OpTxOutputAmount', 'OpNumEqual'],
  exact: ['OpTxOutputAmount'],
  minimum: ['OpTxOutputAmount', 'OpGreaterThanOrEqual'],
  'fee-left': ['OpSub', 'OpTxInputAmount', 'OpTxOutputAmount'],
  'two-outputs': ['OpAdd', 'OpTxOutputAmount', 'OpTxInputAmount'],
  'three-outputs': ['OpAdd', 'OpTxOutputAmount', 'OpTxInputAmount'],
  arithmetic: ['OpMul', 'OpLessThanOrEqual'],
  'exact-fraction': ['OpDiv'],
  divisible: ['OpMod'],
  greater: ['OpGreaterThan', 'OpTxOutputAmount'],
  'not-this': ['OpNumNotEqual', 'OpTxOutputAmount'],
  version: ['OpTxVersion'],
  'either-count': ['OpBoolOr', 'OpTxOutputCount'],
  branch: ['OpIf', 'OpElse', 'OpEndIf', 'OpTxOutputCount'],
  'else-if': ['OpIf', 'OpElse', 'OpEndIf'],
  range: ['OpGreaterThan', 'OpLessThan', 'OpBoolAnd'],
  blake2b: ['OpBlake2b'],
  blake3: ['OpBlake3'],
  sha256: ['OpSHA256'],
  'known-bytes': ['OpEqual'],
  'byte-len': ['OpSize'],
  slice: ['OpSubstr'],
  'same-value':['OpTxInputAmount','OpTxOutputAmount'],
  'larger-first':['OpGreaterThan','OpTxOutputAmount'],
  'fee-room':['OpAdd','OpLessThanOrEqual'],
  'equal-bytes':['OpEqual'],
  'bool-flag':['Op0NotEqual'],
  'pay-rest':['OpTxOutputAmount','OpTxOutputCount','OpAdd','OpTxInputAmount'],
  even:['OpTxOutputAmount','OpTxOutputCount','OpAdd','OpTxInputAmount'],
  ...Object.fromEntries(recipes.map(f=>[f.id,f.ops])),
});

const rules = new Map([...BUILD_FUNCTIONS,...recipes].map(f => [f.id, f]));
rules.set('timestamp', {
  id:'timestamp', label:'Timestamp', contractName:'TimeLock', entryName:'withdraw',
  fields:[{id:'ms',label:'Unix time (milliseconds)',min:LOCKTIME_THRESHOLD,max:8640000000000000,kind:'int',default:''}],
  lines:['require(tx.time >= temporal({{ms}}));'],
});
export const conditionFor = id => Object.hasOwn(RULE_OPS,id) ? rules.get(id) : null;
// Build the index once. Opening the catalogue should not re-scan every
// condition for each row on every keystroke.
const preferred={OpAdd:'sum',OpNumEqual:'number-eq',OpTxOutputCount:'output-count',OpTxInputCount:'input-count',OpTxOutputAmount:'exact-at',
  OpGreaterThan:'number-gt',OpLessThan:'number-lt',OpNumNotEqual:'number-ne',OpTxInputAmount:'input-exact'};
const byName=new Map();
for(const [id,names] of Object.entries(RULE_OPS)) for(const name of names) {
  const values=byName.get(name)??[];
  if(preferred[name]===id)values.unshift(conditionFor(id));
  else values.push(conditionFor(id));
  byName.set(name,values);
}
const empty=Object.freeze([]);
for(const values of byName.values())Object.freeze(values);
export const choicesFor = name => byName.get(name)??empty;

const failed = error => ({ok:false,error});
const scopeError = 'Choose a complete contract with an entry. You can also start a new file.';

// Mask literals and comments without shifting editor UTF-16 offsets. Reject
// incomplete scopes. Never append an unexpected second contract or change an
// existing parameter to make an inserted expression fit.
function scan(source) {
  const hidden = [];
  let clean = '', start = 0;
  const pairs = new Map(), stack = [];
  for (let i=0; i<source.length; i++) {
    const ch = source[i];
    let end;
    if (source.startsWith('//',i)) {
      end = source.indexOf('\n', i+2);
      if (end === -1) end = source.length;
    } else if (source.startsWith('/*',i)) {
      end = source.indexOf('*/',i+2);
      if (end === -1) return null;
      end += 2;
    } else if (ch === '"' || ch === "'") {
      end = i+1;
      while (end<source.length && source[end]!==ch) {
        if (source[end]==='\\') end++;
        end++;
      }
      if (end>=source.length) return null;
      end++;
    } else if ('{[('.includes(ch)) stack.push(i);
    else if ('}])'.includes(ch)) {
      const open=stack.pop();
      if (open===undefined || '{[('.indexOf(source[open])!=='}])'.indexOf(ch)) return null;
      pairs.set(open,i);
    }
    if (end != null) {
      hidden.push([i,end]);
      clean+=source.slice(start,i)+' '.repeat(end-i);
      start=end;
      i=end-1;
    }
  }
  if (stack.length) return null;
  return {clean:clean+source.slice(start),pairs,hidden};
}

export function authorScopes(source,argent=false) {
  const info=scan(source);
  if (!info) return null;
  const {clean,pairs}=info;
  const contracts=[...clean.matchAll(argent?/\bactor\s+\w+\s+owns\s+\w+\s*\{/g:/\bcontract\s+\w+\s*\(/g)];
  if (argent && (clean.match(/\bactor\b/g)||[]).length!==1) return null;
  if (contracts.length!==1) return null;
  const ctor=argent?null:clean.indexOf('(',contracts[0].index);
  const cend=argent?null:pairs.get(ctor);
  const body=clean.indexOf('{',argent?contracts[0].index:cend);
  if (body<0 || (!argent && clean.slice(cend+1,body).trim()) || clean.slice(pairs.get(body)+1).trim()) return null;
  const entries=[];
  const innerOpens = [...pairs].filter(([a])=>a>body && clean[a]==='{').sort((a,b)=>a[0]-b[0]);
  let nextBlock=0, closing=0;
  for (const match of clean.matchAll(/\bentry\s+([A-Za-z_]\w*)\s*\(/g)) {
    while (nextBlock<innerOpens.length && innerOpens[nextBlock][0]<match.index) {
      closing=Math.max(closing,innerOpens[nextBlock++][1]);
    }
    if (closing>match.index) return null;
    const param=clean.indexOf('(',match.index);
    const stop=pairs.get(param);
    const open=clean.indexOf('{',stop);
    if (match.index<=body || open<0) return null;
    const clause=clean.slice(stop+1,open).trim();
    // Other exit shapes can have a consumes block, successor actors or
    // generated bindings. Do not edit them or mistake a consumes block for code.
    if (argent && !/^emits\s+none$/.test(clause)) continue;
    if ((!argent && clause) ||
        entries.some(e=>e.name===match[1] || e.close>match.index)) return null;
    entries.push({name:match[1],param,stop,open,close:pairs.get(open)});
  }
  return {...info,ctor,cend,entries,argent};
}

function spliceCondition(source, fn, entry, cursor, info) {
  if (!info?.entries.length) return failed(scopeError);
  const {clean,pairs,hidden,entries,ctor,cend}=info;
  const contains = e => cursor>e.open && cursor<=e.close;
  const target=entry ? entries.find(e=>e.name===entry) :
    entries.find(contains) || (entries.length===1 && entries[0]);
  if (!target) return failed('Select the entry to change.');
  const {param,stop,open,close}=target;
  if (/\breturn\b/.test(clean.slice(open+1,close))) return failed('This entry can return early. Add the condition by hand before any return.');
  const edits=[];
  function appendParams(start,end,params) {
    if (!params?.length) return;
    const additions=params.map(p=>p.type+' '+p.name);
    const text=clean.slice(start+1,end).trimEnd();
    edits.push([end,(text && !text.endsWith(',') ? ', ' : '')+additions.join(', ')]);
  }
  appendParams(ctor,cend,fn.ctor);
  appendParams(param,stop,fn.params);
  const nl=source.includes('\r\n')?'\r\n':'\n';
  const base=source.slice(source.lastIndexOf('\n',open)+1,open).match(/^[ \t]*/)[0];
  const indent=source.slice(open+1,close).match(/\n([ \t]+)\S/)?.[1] || base+(base.includes('\t')?'\t':'    ');
  // Only top-level statement boundaries qualify. A nested check would
  // accidentally allow a different branch to skip the condition.
  let at=close;
  if (contains(target) && !hidden.some(([a,b])=>cursor>a && cursor<=b) &&
      ![...pairs].some(([a,b])=>a>open && cursor>a && cursor<=b) &&
      /[;{]\s*$/.test(clean.slice(open,cursor))) at=cursor;
  const left=source.slice(source.lastIndexOf('\n',at-1)+1,at);
  if (!left.trim()) at-=left.length;
  const block=fn.lines.map(line=>indent+line).join(nl);
  edits.push([at,(left.trim()?nl:'')+block+nl+(left.trim()?(at===close?base:indent):'')]);
  let next=source;
  for (const [pos,text] of edits.sort((a,b)=>b[0]-a[0])) next=next.slice(0,pos)+text+next.slice(pos);
  return {ok:true,source:next,entry:target.name,placement:at<close && clean.slice(at,close).trim()?'cursor':'end'};
}

export function authorCondition({source,id,input={},entry,cursor,argent=false}) {
  const rule=conditionFor(id);
  if (!rule || typeof source!=='string') return failed('No SilverScript condition for this instruction.');
  for (const field of rule.fields||[]) {
    if (!String(input[field.id]??field.default).trim()) return failed('Enter '+field.label.toLowerCase()+'.');
  }
  const filled=fillFunction(rule,input);
  if (!filled.ok) return filled;
  if (id==='output-sum' && Number(input.index??0)===Number(input.other??1)) return failed('Choose two different output indexes.');
  const info=source.trim()?authorScopes(source,argent):null;
  if (argent && source.trim() && !info?.entries.length) return failed('Select one Argent actor with an entry that emits none.');
  if (argent && rule.ctor?.length && input.keySource!=='inline')return failed('Use inline public keys in this actor.');
  const bound=bindCondition(filled.fn,input,info,entry,cursor);
  if(!bound.ok)return bound;
  const fn=bound.fn;
  if (id==='range' && Number(input.high??rule.fields[1].default)-Number(input.low??rule.fields[0].default)<2)
    return failed('Choose limits with at least one integer between them.');
  if (id==='else-if' && Number(input.first??rule.fields[0].default)===Number(input.second??rule.fields[2].default))
    return failed('Use distinct choices for the two branches.');
  if(argent && fn.params?.some(p=>/^(actor|owns|fn|consumes|emits|none|self|next)$/.test(p.name)))return failed('Use a name outside the Argent keywords.');
  const result=!source.trim() ? {ok:true,source:source+renderContract(fn),placement:'new'} :
    spliceCondition(source,fn,entry,cursor,info);
  if (argent && result.placement==='new') {
    // Lift only our own generated single entry. Never rewrite a handwritten contract.
    const generated=authorScopes(result.source);
    if(generated?.entries.length!==1 || fn.ctor?.length) return failed('Use one entry with inline public keys.');
    const {name,param,stop,open,close}=generated.entries[0];
    result.source=source+'state GuardState {}\n\nactor Guard owns GuardState {\n    entry '+name+
      result.source.slice(param,stop+1)+' emits none '+result.source.slice(open,close+1)+'\n}\n';
  }
  if (result.ok && new TextEncoder().encode(result.source).length>100000)
    return failed('The result exceeds 100 KB. Shorten this file first.');
  return result;
}
