import { useState } from 'react';

export default function CopyValue({ value, mono = true, href = '', hrefLabel = 'Explorer', testId }) {
  const [copied, setCopied] = useState(false);
  const v = String(value || '');
  const copy = async () => {
    try { await navigator.clipboard.writeText(v); setCopied(true); setTimeout(() => setCopied(false), 1400); } catch { setCopied(false); }
  };
  return (
    <span className="cv" data-testid={testId}>
      <span className={mono ? 'cv-v cv-mono' : 'cv-v'}>{v}</span>
      <span className="cv-acts">
        <button type="button" className="cv-btn" onClick={copy} aria-label={`Copy ${v}`}>{copied ? 'Copied' : 'Copy'}</button>
        {href ? <a className="cv-btn cv-link" href={href} target="_blank" rel="noopener noreferrer">{hrefLabel}</a> : null}
      </span>
    </span>
  );
}
