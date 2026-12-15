// CC-AUDIT-MOBILE (grokbot2): the narrow screen fixes stay in place. The live check is
// e2e/overflow (npm run test:e2e:overflow); this guards the source of each fix.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('mobile audit fixes', () => {
  it('mobileFit.css keeps hero facts on one row and route paths, hints and opcode names whole', () => {
    const css = SRC('styles/mobileFit.css');
    expect(css).toMatch(/CC-AUDIT-MOBILE/);
    expect(css).toMatch(/\.cs-hero-facts \{ gap: 10px 14px; \}/);
    expect(css).toMatch(/\.cs-hero-facts dt \{ letter-spacing: 0\.06em; \}/);
    expect(css).toMatch(/\.api-route \{ white-space: normal;/);
    expect(css).toMatch(/\.lx-machine-hint \{ white-space: normal;/);
    expect(css).toMatch(/\.lx-op-compact \.lx-op-hit/);
  });

  it('the Developer API Run row wraps its path and hides the keyboard hint on phones', () => {
    const page = SRC('pages/Developers.jsx');
    expect(page).toContain('<span className="hidden text-[12px] text-[#f7f8fa] sm:inline">Ctrl+Enter</span>');
    expect(page).toContain('min-w-0 flex-1 break-all font-mono text-[12px] text-[#f7f8fa]">{request.path}');
    expect(page).not.toMatch(/max-h-\[22rem\] overflow-auto whitespace-pre-wrap break-all/);
  });

  it('a deadline in Details reads once, as its DAA score plus the UTC estimate', () => {
    const d = SRC('components/details/CovenantDetails.jsx');
    expect(d).toMatch(/if \(isDeadlineName\(k\) && Number\(v\) > 1e6\) return \[hn\(k\), <span key=\{k\}>\{daaUtc\(v, daaNow\)\}<\/span>, ''\];/);
    expect(d).toMatch(/isDeadlineName\(k\) && Number\(v\) > 1e6 \? \[hn\(k\), <span key=\{k\}>\{daaUtc\(v, daaNow\)\}<\/span>, ''\] : \[hn\(k\), <span className="cd-mono cd-break"/);
    expect(d).not.toMatch(/isDeadlineName\(k\) && Number\(v\) > 1e6 \? daaUtc\(v, daaNow\) : ''/);
  });
});
