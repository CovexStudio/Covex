import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import AutoLoadSentinel from '../../components/AutoLoadSentinel.jsx';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXPLORER = readFileSync(join(root, 'Explorer.jsx'), 'utf8');
const SENTINEL = readFileSync(join(root, '../components/AutoLoadSentinel.jsx'), 'utf8');

describe('Explorer history strip (owner t8u)', () => {
  it('has no History of spent covenants (owner t277u replaces t8u)', () => {
    expect(EXPLORER).not.toContain('data-history-section');
    expect(EXPLORER).not.toMatch(/>\s*History\s*</);
    expect(EXPLORER).not.toContain('Settled history');
    expect(EXPLORER).not.toContain('Hide history');
    expect(EXPLORER).not.toContain('All covenants shown');
    expect(EXPLORER).not.toMatch(/spentCovenants\.length\.toLocaleString\(\)/);
  });

  it('ends infinite scroll with no done line by default', () => {
    expect(SENTINEL).toMatch(/doneText\s*=\s*['"]{2}/);
    expect(SENTINEL).not.toContain('All covenants shown');
    expect(renderToStaticMarkup(<AutoLoadSentinel hasMore={false} loading={false} onLoad={() => {}} />)).toBe('');
  });
});
