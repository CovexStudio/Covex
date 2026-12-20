export default function ObservationFields({value,change}) {
  const update=key=>e=>change({...value,[key]:e.target.value});
  const n=(value.providers||'').trim().split(/\r?\n/).length;
  return <>
    <label>Event ID<input value={value.event||''} onChange={update('event')} spellCheck={false} autoCapitalize="off" maxLength={96}/></label>
    <label>Expected outcome<input value={value.outcome||''} onChange={update('outcome')} spellCheck={false} autoCapitalize="off" maxLength={96}/></label>
    <label>Public keys, one per line
      <textarea rows={3} value={value.providers||''} onChange={update('providers')} spellCheck={false} autoComplete="off" autoCapitalize="off"/>
    </label>
    {(n>1||value.required) && <label>Signatures required
      <select value={value.required||''} onChange={update('required')}>
        <option value="">All providers</option>
        {[1,2].filter(i=>i<n||i===Number(value.required)).map(i=><option key={i} value={i}>{i} of {n}</option>)}
      </select>
    </label>}
    <p>Signatures can be reused. This check has no expiry and sets no payment destination. Protect spending rights separately.</p>
  </>;
}
