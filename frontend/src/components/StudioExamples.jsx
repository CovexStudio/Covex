// StudioExamples.jsx (grokbot3 gb3studio2). The Examples row on Build. Loads real, working SilverScript
// and its constructor values into the editor. It compiles nothing and sends nothing.
import { STUDIO_EXAMPLES } from '../lib/studioExamples.js';

export default function StudioExamples({ activeId = '', onPick }) {
  return (
    <section className="studio-examples" aria-label="Examples" data-testid="studio-examples">
      <div className="studio-examples-head">
        <h2 className="studio-examples-title">Examples</h2>
        <p className="studio-examples-sub">Each one compiles as written and has run on Kaspa mainnet.</p>
      </div>
      <div className="studio-examples-row" role="group" aria-label="Load an example into the editor">
        {STUDIO_EXAMPLES.map((ex) => (
          <button
            key={ex.id}
            type="button"
            className="studio-example"
            data-testid={`studio-example-${ex.id}`}
            data-example={ex.id}
            aria-label={`Load example: ${ex.label}`}
            aria-pressed={activeId === ex.id}
            onClick={() => onPick?.(ex)}
          >
            <span className="studio-example-name">{ex.label}</span>
            <span className="studio-example-note">{ex.note}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
