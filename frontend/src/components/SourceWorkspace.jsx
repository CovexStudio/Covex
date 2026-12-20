// An active editor revision stays mounted beneath this view. Only its current
// successful compilation may enter the simulator. No compile is inferred on load.
import { lazy, Suspense, useMemo, useState } from 'react';
import { sourceWitnessTypes } from '../lib/sourceProject.js';
import { compileProject, example, simulationKeys } from '../lib/logicProject.js';
import '../pages/logicStudio.css';
import './sourceWorkspace.css';

const ScenarioLab = lazy(() => import('../pages/ScenarioLab.jsx'));

function exactProgram(script, network, witness) {
  const project = {...example('custom',network),name:'Compiled script',raw:script,witness};
  const view = compileProject(project,network);
  if (view.redeem !== script.toLowerCase()) throw Error('The inspected script differs from the compiler output. Return to Code and check the bytes.');
  return {project,view};
}

function RawTest({active,network,script,witness,setWitness,onCode}) {
  const [fixture] = useState(simulationKeys);
  // Values are ephemeral test inputs. Neither drafts nor exports contain them.
  const [examples, change] = useState([]);
  const [revision, reset] = useState(0);
  const target = useMemo(() => {
    try { return exactProgram(script,network,witness); }
    catch (error) { return {error:error.message}; }
  },[script,network,witness]);
  const items = useMemo(() => witness.map((_,i)=>examples[i]||''), [witness,examples]);
  function edit(types,next) {
    if(types!==witness) setWitness(types);
    change(next);
    reset(n=>n+1);
  }
  if(target.error) return <p role="alert" className="cv-project-problem">{target.error}</p>;
  return <section className="logic-studio source-test" aria-label="Compiled script tests">
    <details className="raw-samples">
      <summary>Witness inputs · {witness.length}</summary>
      <p>Use invented samples in push order, first item at the bottom. Enter encoded bytes in hex. A blank sample pushes an empty item. Types describe each input. You supply the bytes.</p>
      <p>Changing samples resets test results. Only the types are saved. Never use live signatures or secrets.</p>
      {witness.map((type,i)=><div className="raw-sample-row" key={i}>
        <label>Item {i+1}
          <select value={type} onChange={event=>edit(witness.map((t,j)=>i===j?event.target.value:t),items)}>
            {sourceWitnessTypes.map(t=><option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label>Sample {i+1} in hex
          <input value={items[i]} autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize="none"
            maxLength={8192} onChange={event=>edit(witness,items.map((v,j)=>i===j?event.target.value:v))}/>
        </label>
      </div>)}
      <div className="ls-tools">
        <button type="button" onClick={()=>edit([...witness,'bytes'],[...items,''])} disabled={witness.length>=32}>Add witness</button>
        {witness.length>0&&<button type="button" onClick={()=>edit(witness.slice(0,-1),items.slice(0,-1))}>Remove last item</button>}
        {witness.length===32&&<small>This editor supports up to 32 items.</small>}
      </div>
    </details>
    <Suspense fallback={<p role="status">Opening test bench…</p>}>
      <div className="ls-test-dock">
        <ScenarioLab key={revision} active={active} {...target} network={network} items={items} fixture={fixture} index={0}
          pathRequest={0} dedicated onEdit={onCode}/>
      </div>
    </Suspense>
  </section>;
}

// Keep witness samples in memory for the current executable revision only.
export default function SourceWorkspace({test,compiled,onCode,...props}) {
  const script=compiled?.result?.script_hex;
  if(!script||compiled.stale) return null;
  return <RawTest key={props.network+':'+script} {...props} active={test} script={script} onCode={onCode}/>;
}
