import { lazy, Suspense, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { WorkspaceBar } from './WorkspaceBar.jsx';
const Inspector = lazy(() => Promise.all([import('../pages/LogicInspector.jsx'),import('../pages/logicStudio.css')]).then(([module]) => module));

export default function BuildViews({ compiled, stage, network, change, hasSource }) {
  const [message,setMessage] = useState('');
  const navigate = useNavigate();
  const hex = compiled?.script_hex;
  const current = { design:'Design', logic:'Logic', test:'Test' }[stage] || 'Code';
  function select(next) {
    setMessage('');
    if (next === 'Logic' && !hasSource) { navigate('/design'); return; }
    if (next === 'Code') return change('script');
    if (!hex) { setMessage('Compile the current source first, or start a visual project in the Project menu.'); return; }
    if (next === 'Test' && compiled.language !== 'silverscript') return inspect(true);
    if (next === 'Design' && compiled.language !== 'silverscript') return inspect(false, true);
    change(next.toLowerCase());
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
      <Link to="/design">Visual builder</Link>
      {hex && <button type="button" onClick={()=>inspect(false)}>Open a script copy in Logic</button>}
    </WorkspaceBar>
    {message && <p className="cv-project-problem" role="status">{message}</p>}
    {stage === 'logic' && (hex ? <div className="logic-studio">
      <Suspense fallback={<p role="status">Reading instructions…</p>}>
        <Inspector key={hex} project={{raw:hex}} view={{redeem:hex}} onCode={()=>select('Code')} onTest={()=>select('Test')}/>
      </Suspense>
    </div> : <p role="status">Return to Code and compile this revision to inspect it.</p>)}
  </div>;
}
