import { useEffect, useState } from 'react';
import { matchingChecks, witnessCases } from '../lib/scenarioEvidence.js';
import { comparePayments, rolePairs } from '../lib/scenarioBench.js';
import { signerRoles } from '../lib/scenarioLab.js';

export function SampleChecks({view,row,text,disabled,add}) {
  const [known,setKnown]=useState(null);
  useEffect(()=>{
    // Lookup is local, by exact script bytes. No test data leaves the page.
    let live=true;
    import('../lib/opcodeLessonsData.js').then(({default:data})=>{
      if(live)setKnown(matchingChecks(view,data.examples));
    }).catch(()=>{if(live)setKnown(false);});
    return ()=>{live=false;};
  },[view]);
  const branch=/^(63|64)/i.test(view.redeem);
  let rows;
  try { rows=witnessCases(view,row,text); } catch { rows=[]; }
  return <div className="sb-probes">
    <div className="sb-tools">
      <button type="button" disabled={disabled||!rows.length} onClick={()=>add(rows)}>
        {branch?'Try both selectors':'Vary top item'}
      </button>
      {known?.length>0&&<button type="button" disabled={disabled} onClick={()=>add(known)}>
        Add checked examples
      </button>}
    </div>
    <small>{branch?'The first instruction reads the top witness item. Compare 01 and an empty selector.':
      'Compare an empty item, a literal zero byte and 01.'}
      {' '}Other items stay in order. Only new inputs are added. Run again to check the results.</small>
    {known?.length>0&&<small>These bytes match a checked v0 example. Add its positive and negative witnesses with the original test amounts.</small>}
    {known===false&&<small>Checked examples are unavailable. You can still enter your own samples.</small>}
  </div>;
}

export function RoleCheck({project,view,row,disabled,add}) {
  const roles=signerRoles(view.paths[row.index]);
  if(!roles.length)return null;
  return <label className="sb-role-check">Compare one participant
    <select value="" disabled={disabled} onChange={event=>{
      const id=event.target.value;
      if(id) {
        const name=project.actors.find(a=>a.id===id)?.name||id.toUpperCase();
        add(rolePairs(view,row,id).map(check=>({...check,
          name:((check.roles.includes(id)?'Only ':'Without ')+name).slice(0,60)})));
      }
    }}>
      <option value="">Only and without…</option>
      {roles.map(id=><option key={id} value={id}>{project.actors.find(a=>a.id===id)?.name||'Participant'} ({id.toUpperCase()})</option>)}
    </select>
    {row.variant!=='match'&&row.variant!=='destination'&&<small>These cases use normal witnesses with your current amounts and timing.</small>}
  </label>;
}

export function OutcomeSummary({view,project,cases,results}) {
  const tally=comparePayments(view,project,cases,results);
  if(!tally.tested)return null;
  const cells=[
    ['Paid to key',tally.payments],['Same lock',tally.retained],
    ...(tally.successors?[['Other contract',tally.successors]]:[]),['Rejected',tally.blocked],
  ];
  return <div className="sb-outcomes" aria-label="Sample outcomes">
    <div>{cells.map(([label,count])=><span key={label}>{label} <b>{count}</b></span>)}</div>
    {!view.opaque&&<small>{tally.paths} of {view.paths.length} paths tested.</small>}
    {!tally.payments&&<small>No tested case released funds to a key. Other paths or different inputs may succeed.</small>}
    {tally.belowFloor>0&&<small className="ls-warn">{tally.belowFloor} accepted {tally.belowFloor===1?'case is':'cases are'} below the fee model.</small>}
  </div>;
}

export function CaseCost({cost}) {
  if(!cost)return <small>Run the case to estimate mass from the actual witness. Relay and coin availability remain unchecked.</small>;
  return <>
    {cost.belowFloor&&<small className="ls-warn">Proposed fee below the modeled floor of {cost.floor} sompi.</small>}
    {cost.storageLimit&&<small className="ls-warn">Storage mass exceeds 500,000. Try a larger output.</small>}
    <details>
      <summary>Fee and mass estimate</summary>
      <dl>{[
        ['Estimated size',cost.size+' bytes'],['Signature script',cost.scriptBytes+' bytes'],['Compute mass',cost.compute],
        ['Normalized transient',cost.transient],['Storage mass',cost.storage],['Model fee floor',cost.floor+' sompi']
      ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <small>Local v0 model using the proposed output, encoded witness and declared signature operations. The VM tests the script. It does not check coin availability, fees or relay.</small>
    </details>
  </>;
}
