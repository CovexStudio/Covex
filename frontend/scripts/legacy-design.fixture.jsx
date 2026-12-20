// Component test only. Historical covex.application.v1 layouts remain readable.
// The live project editor deliberately has no pre-funding design controls.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import UiStudio from '../src/components/UiStudio.jsx';
import ScenarioLab from '../src/pages/ScenarioLab.jsx';
import { example, simulationKeys, compileProject } from '../src/lib/logicProject.js';
import { pathBindings, availableStyles } from '../src/lib/designEditing.js';
import { initialPages, stages, exportBundle, importBundle, designModel } from '../src/lib/studioBundle.js';
import '../src/fonts.css';
import '../src/index.css';
import '../src/pages/logicStudio.css';
import '../src/pages/studioDesk.css';
import '../src/components/workspaceBar.css';

const network = 'mainnet';
const project = example('vault', network);
const fixture = simulationKeys();
const view = compileProject(project, network, fixture.pub);
const model = designModel(project, view);
const bindings = pathBindings(project, view);
const items = [];
function LegacyDesign() {
  const [stage, select] = useState('base');
  const [layer, copyLayer] = useState(null);
  const [path, choose] = useState(null);
  const [pages, setPages] = useState(() => {
    const saved = sessionStorage.getItem('layout');
    return saved ? importBundle(saved, network).pages : initialPages(project);
  });
  const update = config => {
    const next = { ...pages, [stage]:config };
    sessionStorage.setItem('layout', exportBundle(project, next));
    setPages(next);
  };
  if (path !== null) return <ScenarioLab {...{project, network, fixture, items, view, index:path}} dedicated/>;
  return <div className="cv-page-editor">
    <select aria-label="Preview state" id="cv-state" value={stage} onChange={e=>select(e.target.value)}>
      {Object.entries(stages).map(([id,label])=><option key={id} value={id}>{label}</option>)}
    </select>
    <UiStudio key={stage} logic={{layer, copyLayer, model, bindings, update, tryPath:choose, config:pages[stage] || pages.base,
      styles:availableStyles(pages, stages, stage), stage:stages[stage]}}/>
  </div>;
}
createRoot(document.getElementById('root')).render(<MemoryRouter><LegacyDesign/></MemoryRouter>);
