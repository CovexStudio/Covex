import { stages } from '../lib/pageVariants.js';

export default function PreviewState({stage, setStage, pages, onReset}) {
  const override = Object.hasOwn(pages, stage);
  return (
    <div className="cv-state">
      <label htmlFor="cv-state">Preview state</label>
      <select id="cv-state" value={stage} onChange={e => setStage(e.target.value)}>
        {Object.entries(stages).map(([id, label]) => <option key={id} value={id}>{label}{id !== 'base' && pages[id] ? ' (custom)' : ''}</option>)}
      </select>
      {stage !== 'base' && override && <button type="button" onClick={() => {
        if (!window.confirm('Remove this state’s custom design and return to the default?')) return;
        const next = { ...pages }; delete next[stage]; onReset(next);
      }}>Use default</button>}
      <small>{stage === 'base' ? 'Inherited by unedited states.' : 'Only this state changes.'}</small>
    </div>
  );
}
