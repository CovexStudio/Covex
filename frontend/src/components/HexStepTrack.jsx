import './buildProgress.css';

export function StepNode({ tone, attention = false }) {
  return (
    <span className={`build-progress-node ${tone}${attention ? ' is-attention' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 28 32" className="build-progress-hex" focusable="false">
        <polygon points="14,1.8 26.2,8.4 26.2,23.6 14,30.2 1.8,23.6 1.8,8.4" />
      </svg>
      {tone === 'is-done' ? (
        <svg viewBox="0 0 16 16" className="build-progress-check" focusable="false">
          <path d="M3.4 8.2l3.1 3.15 6.3-6.7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : null}
    </span>
  );
}

/** Shared Kaspa hex node track, used on Build and Claim. */
export default function HexStepTrack({
  steps,
  active = 0,
  reached = 0,
  attention = false,
  label = 'Progress',
  testId = 'hex-step-track',
  dataReached,
  dataActive,
  className = 'build-progress',
  renderControl,
  compact = true,
  children,
}) {
  const count = steps.length;
  const fill = count <= 1 ? 1 : Math.max(0, Math.min(1, reached / (count - 1)));
  const fillPct = `${fill * 100}%`;
  const pathPos = {
    left: `${50 / Math.max(1, count)}%`,
    width: `${100 - 100 / Math.max(1, count)}%`,
  };
  const current = steps[Math.max(0, Math.min(count - 1, active < 0 ? count - 1 : active))] || steps[0];

  return (
    <div
      role="region"
      aria-label={label}
      data-testid={testId}
      data-reached={dataReached ?? reached}
      data-active={dataActive ?? current?.id}
      className={className}
    >
      {compact ? (
        <div className="build-progress-compact" data-testid={`${testId}-compact`}>
          <span className="build-progress-compact-name">{current?.label}</span>
          <span className="build-progress-compact-count">Step {Math.max(1, Math.min(count, (active < 0 ? count : active + 1)))} of {count}</span>
        </div>
      ) : null}
      <div className="build-progress-graph">
        <div className="build-progress-path" data-testid={`${testId === 'build-progress' ? 'build-progress-path' : `${testId}-path`}`} aria-hidden="true" style={pathPos}>
          <span className="build-progress-path-fill" style={{ width: fillPct }} />
        </div>
        <ol className="build-progress-track">
          {steps.map((step, index) => {
            const isActive = active >= 0 && index === active;
            const isDone = !isActive && index < reached;
            const tone = isActive ? 'is-active' : isDone ? 'is-done' : 'is-todo';
            const inner = (
              <>
                <span aria-hidden="true" className="build-progress-num">{String(index + 1).padStart(2, '0')}</span>
                <span className="build-progress-node-row">
                  <StepNode tone={tone} attention={isActive && attention} />
                </span>
                <span className={`build-progress-name ${tone}`}>{step.label}</span>
                <span className="sr-only">{isDone ? ', done' : isActive ? ', you are here' : ''}</span>
              </>
            );
            const cls = `build-progress-step ${tone} ${isActive && attention ? 'is-attention' : ''} outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb]/60`;
            const control = renderControl
              ? renderControl({ step, index, isDone, isActive, tone, inner, cls })
              : <span className={cls} aria-current={isActive ? 'step' : undefined}>{inner}</span>;
            return (
              <li key={step.id} data-testid={step.checkTestId || `build-check-${step.id}`} data-state={isDone ? 'done' : isActive ? 'active' : 'todo'} className="relative min-w-0">
                {control}
              </li>
            );
          })}
        </ol>
      </div>
      {children}
    </div>
  );
}
