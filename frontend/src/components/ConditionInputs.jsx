import { bindingDefaults } from '../lib/conditionBindings.js';
const types={sig:'Signature',bool:'Boolean',int:'Integer','byte[]':'Bytes','byte[32]':'32-byte value'};
export default function ConditionInputs({rule,values,setValue,available,scope,argent}) {
  const defaults=bindingDefaults(rule,scope,values);
  const keys=rule.ctor||[];
  const known=available.filter(p=>p.type==='pubkey');
  const mode=values.keySource??'inline';
  const numbered=(label,list,i)=>list.length===1?label:label+' '+(i+1);
  return <>
    {!!keys.length && <>
      {!argent && <label>Key source
        <select value={mode} onChange={e=>setValue('keySource',e.target.value)}>
          <option value="inline">Enter public keys</option>
          {!!known.length && <option value="existing">Use constructor keys</option>}
          <option value="constructor">Set when compiling</option>
        </select>
      </label>}
      {mode==='inline' && keys.map(({name},i)=><label key={name}>{numbered('Public key',keys,i)}
        <textarea rows={3} aria-label={numbered('Public key',keys,i)} value={values['key_'+name]??''} onChange={e=>setValue('key_'+name,e.target.value)}
          spellCheck={false} autoComplete="off" autoCapitalize="none" placeholder="64 hex characters"/>
      </label>)}
      {mode==='existing' && keys.map(({name},i)=><label key={name}>{numbered('Constructor key',keys,i)}
        <select value={values['use_'+name]??''} onChange={e=>setValue('use_'+name,e.target.value)}>
          <option value="" disabled>Choose a key</option>
          {known.map(p=><option key={p.name}>{p.name}</option>)}
        </select>
      </label>)}
      {mode==='constructor' && <p>Supply {keys.length===1?'the public key':'distinct public keys'} in the compiler fields.</p>}
    </>}
    {rule.params?.map(p=>{
      const matches=available.filter(q=>q.type===p.type);
      const label=numbered((types[p.type]||p.type)+' parameter',rule.params.filter(x=>x.type===p.type),rule.params.filter(x=>x.type===p.type).indexOf(p));
      const reuse=values['reuse_'+p.name]||'';
      return <div key={p.name}>
        {!!matches.length && <label>{label}
          <select value={reuse} onChange={e=>setValue('reuse_'+p.name,e.target.value)}>
            <option value="">New parameter</option>
            {matches.map(q=><option key={q.name} value={q.name}>{q.name}</option>)}
          </select>
        </label>}
        {!reuse && <label>{matches.length?'New '+label.toLowerCase():label}
          <input value={defaults[p.name]} onChange={e=>setValue('name_'+p.name,e.target.value)}
            spellCheck={false} autoComplete="off" autoCapitalize="none" />
        </label>}
      </div>;
    })}
  </>;
}
