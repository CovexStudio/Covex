export default function ObservationFields({value,change}) {
  const update=key=>e=>change({...value,[key]:e.target.value});
  return <>
    <label>Event ID<input value={value.event||''} onChange={update('event')} spellCheck={false} autoCapitalize="off" maxLength={96}/></label>
    <label>Expected outcome<input value={value.outcome||''} onChange={update('outcome')} spellCheck={false} autoCapitalize="off" maxLength={96}/></label>
    <label>Public keys, one per line
      <textarea rows={3} value={value.providers||''} onChange={update('providers')} spellCheck={false} autoComplete="off" autoCapitalize="off"/>
    </label>
    <p>All listed providers must sign. Signatures can be reused. This check has no expiry and sets no payment destination. Protect spending rights separately.</p>
  </>;
}
