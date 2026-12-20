import SourceFiles from './SourceFiles.jsx';
import { lazy, Suspense, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { WorkspaceBar } from './WorkspaceBar.jsx';
const Inspector = lazy(() => Promise.all([import('../pages/LogicInspector.jsx'),import('../pages/logicStudio.css')]).then(([module]) => ({default:module.CompiledInspector})));

export default function BuildViews({ compiled, stage, network, change, hasSource, sourceFile, navigationRef }) {
  const [selection,mark] = useState(null);
  const [message,setMessage] = useState('');
  const navigate = useNavigate();
  const hex = compiled?.script_hex;
  const current = { design:'Design', logic:'Logic', test:'Test' }[stage] || 'Code';
  function select(next) {
    setMessage('');
    if (next === 'Logic' && !hasSource) { navigate('/design'); return; }
    if (next === 'Code') return change('script');
    if (next === 'Logic') mark(current==='Code' && sourceFile?.language==='script' ? navigationRef?.current?.selected() : null);
    if (!hex) { setMessage('Compile the current source first, or start a visual project in the Project menu.'); return; }
    if (!sourceFile?.session && next === 'Test' && compiled.language !== 'silverscript') return inspect(true);
    if (!sourceFile?.session && next === 'Design' && compiled.language !== 'silverscript') return inspect(false, true);
    change(next.toLowerCase());
  }
  function reveal(text,range) {
    const field=navigationRef?.current;
    select('Code');
    requestAnimationFrame(()=>{
      if(field && navigationRef?.current===field && !field.reveal(text,range))
        setMessage('The source has changed. Compile again to map instructions.');
    });
  }
  async function inspect(test,design=false) {
    try {
      const { inspectWorkspace } = await import('../lib/logicWorkspace.js');
      const path = inspectWorkspace(hex, network);
      navigate(path + (test ? '&view=test' : design ? '&view=design' : ''));
    } catch (e) { setMessage(e.message); }
  }
  return <div className="cv-build-views">
    <WorkspaceBar active={current} select={select}>
      {sourceFile&&<SourceFiles {...sourceFile} network={network} report={setMessage}/>}
      <Link to="/design">Visual builder</Link>
      {hex && <button type="button" onClick={()=>inspect(false)}>Open a script copy in Logic</button>}
    </WorkspaceBar>
    {message && <p className="cv-project-problem" role="status">{message}</p>}
    {stage === 'logic' && (hex ? <div className="logic-studio">
      <Suspense fallback={<p role="status">Reading instructions…</p>}>
        <Inspector key={hex} hex={hex} network={network} selection={selection}
          source={sourceFile?.language==='script'?sourceFile.source:''} reveal={reveal}
          onCode={()=>select('Code')} onTest={()=>select('Test')}/>
      </Suspense>
    </div> : <p role="status">Return to Code and compile this revision to inspect it.</p>)}
  </div>;
}
