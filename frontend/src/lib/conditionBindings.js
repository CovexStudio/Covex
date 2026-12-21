import { schnorr } from '@noble/curves/secp256k1';

const identifiers = /[A-Za-z_]\w*/g;
const reserved = new Set(('pragma contract entry function if else for return require let var this true false int bool byte pubkey sig datasig bytes string const import tx new state constructor emit break while continue public private void modifier struct mapping enum event checkSig checkMsgSig sha256 blake2b blake3 temporal').split(' '));
const refuse = error => ({ok:false,error});
function argumentsAt(clean,start,end) {
  return clean.slice(start+1,end).split(',').flatMap(item=>{
    const arg=item.trim().match(/^(sig|datasig|pubkey|int|bool|byte\[(?:32)?\])\s+([A-Za-z_]\w*)$/);
    return arg ? [{type:arg[1],name:arg[2]}] : [];
  });
}

// Never use a witness-supplied key as a fixed owner. An entry parameter is
// controlled by the spender. Only constructor keys may replace fixed keys.
export function bindingOptions(info,entry,cursor) {
  if (!info) return [];
  const {entries,ctor,cend,clean}=info;
  const target=entry ? entries.find(e=>e.name===entry) :
    entries.find(e=>cursor>e.open && cursor<=e.close) || (entries.length===1 && entries[0]);
  if (!target) return [];
  const args=argumentsAt(clean,target.param,target.stop);
  const names=new Set(args.map(p=>p.name));
  return [...(info.argent?[]:argumentsAt(clean,ctor,cend)).filter(p=>p.type==='pubkey'&&!names.has(p.name)),
    ...args.filter(p=>p.type!=='pubkey')];
}

function nextName(name, used, taken) {
  let candidate=name;
  for(let n=2;used.has(candidate)||taken.has(candidate);n++) candidate=name+n;
  return candidate;
}

export function bindingDefaults(fn, info, values) {
  const used=new Set(info?.clean.match(identifiers) || []);
  const taken=new Set();
  const names={};
  if(values.keySource==='constructor') {
    for(const k of fn.ctor||[]) taken.add(nextName(k.name,used,taken));
  }
  for(const p of fn.params||[]) {
    if(values['reuse_'+p.name]) continue;
    names[p.name]=values['name_'+p.name]??nextName(p.name,used,taken);
    taken.add(names[p.name]);
  }
  return names;
}

export function bindCondition(fn,values,info,entry,cursor) {
  const available=bindingOptions(info,entry,cursor);
  const used=new Set(info?.clean.match(identifiers) || []);
  const replacements=new Map(),fixed=new Set(),taken=new Set();
  const ctor=[], params=[];
  for(const key of fn.ctor||[]) {
    const mode=values.keySource??'constructor';
    if (mode==='constructor') {
      const name=nextName(key.name,used,taken);
      ctor.push({...key,name});
      taken.add(name);
      replacements.set(key.name,name);
      continue;
    }
    let expr;
    if (mode==='inline') {
      const hex=String(values['key_'+key.name]??'').trim().replace(/^0x/i,'').toLowerCase();
      if(!/^[a-f0-9]{64}$/.test(hex)) return refuse('Enter the 32-byte public key as 64 hex characters.');
      try { schnorr.utils.lift_x(BigInt('0x'+hex)); }
      catch { return refuse('This is not a valid x-only public key.'); }
      expr='pubkey(byte[32](0x'+hex+'))';
    } else if(mode==='existing') {
      expr=values['use_'+key.name];
      if(!available.some(p=>p.type==='pubkey'&&p.name===expr))return refuse('Choose a public key from the constructor.');
    } else return refuse('Select a key source.');
    if (fixed.has(expr)) return refuse('Each signer needs a distinct public key.');
    fixed.add(expr);
    replacements.set(key.name,expr);
  }
  for(const p of fn.params||[]) {
    const reuse=values['reuse_'+p.name];
    if(reuse) {
      if(!available.some(q=>q.type===p.type&&q.name===reuse))return refuse('Choose an existing '+p.type+' parameter in this entry.');
      if(taken.has(reuse))return refuse('Choose separate parameters.');
      taken.add(reuse);
      replacements.set(p.name,reuse);
      continue;
    }
    const change=values['name_'+p.name];
    let name;
    if(change!==undefined) {
      name=String(change).trim();
      if(!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(name)||reserved.has(name)||/^Op[A-Z]/.test(name))
        return refuse('Use a parameter name starting with a letter. Avoid language keywords.');
      if(used.has(name)||taken.has(name))return refuse('That name is in use. Select an existing parameter or choose a new name.');
    } else {
      name=nextName(p.name,used,taken);
    }
    params.push({...p,name});
    taken.add(name);
    replacements.set(p.name,name);
  }
  return {ok:true,fn:{...fn,ctor,params,lines:fn.lines.map(line=>line.replace(identifiers,id=>replacements.get(id)??id))}};
}
