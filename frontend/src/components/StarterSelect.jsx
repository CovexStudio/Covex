// StarterSelect.jsx (grokbot3 gb3build, gb3term2). One compact example picker that sits in a terminal bar. It
// loads an example source into the editor. These are examples, not a limit on what you can write. It compiles nothing and sends nothing.
export default function StarterSelect({ items = [], activeId = '', onPick, testid = 'studio-starter', label = 'Examples', wrapTestid = '', groupLabel = 'Load an example into the editor' }) {
  const active = items.find((item) => item.id === activeId) || null;
  return (
    <div className="term-starter" role="group" aria-label={groupLabel} data-testid={wrapTestid || undefined}>
      <label className="term-starter-label" htmlFor={`${testid}-select`}>{label}</label>
      <select
        id={`${testid}-select`}
        className="term-starter-select"
        data-testid={testid}
        value={active ? active.id : ''}
        onChange={(e) => {
          const next = items.find((item) => item.id === e.target.value);
          if (next) onPick?.(next);
        }}
      >
        <option value="" disabled>Load an example</option>
        {items.map((item) => (
          <option key={item.id} value={item.id} data-testid={`${testid}-option-${item.id}`} data-example={item.id}>{item.label}</option>
        ))}
      </select>
    </div>
  );
}
