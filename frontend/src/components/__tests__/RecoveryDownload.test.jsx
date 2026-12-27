import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RecoveryDownload from '../RecoveryDownload.jsx';
import { currentKit, recoveryArchive } from '../../lib/recoveryReleases.js';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const reader = (partial = false) => renderToStaticMarkup(<RecoveryDownload partial={partial} />);
const reference = /https:\/\/github\.com\/CovexStudio\/covex-recovery\/blob\/([a-f0-9]{40})\/docs\/offline-kit\.md/;

describe('Dated offline recovery download', () => {
  it.each([[true, 'partial-recovery.html'], [false, 'project-recovery.html']])(
    'binds %s to the dated archive, independent manifest and reader %s',
    (partial, file) => {
      const html = reader(partial);
      expect(html).toContain(`href="/tools/${recoveryArchive}"`);
      expect(html).toContain(file);
      expect(html).toContain(currentKit);
      expect(html).toContain('independently');
      const commit = html.match(reference)?.[1];
      expect(commit).toMatch(/^[a-f0-9]{40}$/);
      const manifest = `https://github.com/CovexStudio/covex-recovery/blob/${commit}/releases/${currentKit}/SHA256SUMS`;
      expect(html).toContain(`href="${manifest}"`);
      const external = html.match(/<a [^>]+href="https:[^>]+>/g) ?? [];
      expect(external).toHaveLength(2);
      for (const link of external) {
        expect(link).toContain('rel="noopener noreferrer"');
        expect(link).not.toContain('?');
      }
    },
  );

  it('uses the same guide revision across the app, recovery instructions and project pages', () => {
    const guide = reader().match(reference)?.[0];
    expect(guide).toBeTruthy();
    for (const name of ['README.md', 'docs/partial-recovery.md', 'docs/external-projects.md', 'docs/local-data.md', 'docs/logic-studio.md']) {
      const text = read('../../../../' + name);
      expect(text, name).toContain(guide);
      expect(text, name).toContain(currentKit);
      expect(text, name).not.toMatch(/revision 2 offline tools|covex-recovery\/blob\/main\/docs\/offline-kit/);
    }
    const instructions = read('../../../../docs/partial-recovery.md');
    expect(instructions).toContain(recoveryArchive);
    expect(instructions).toContain(`releases/${currentKit}/SHA256SUMS`);
    expect(instructions).toContain('independently');
    expect(instructions).toContain('Both require a fresh `covex.unspent.v1` observation');
    expect(instructions).toContain('expires after 15 minutes');
    expect(instructions).toContain('clock that moves backwards during review also blocks export');
    expect(instructions).toContain('Revision 2 clears them immediately');
    expect(instructions).toContain('earlier readers accept records without an observation time or unspent status');
    expect(instructions).toContain('Logic project reader relies on your own check');
  });

  it('matches the exact archive name and first checksum line in the release registry', () => {
    const registry = read('../../../../deploy/recovery-archives.sha256').trimEnd().split('\n');
    const checksum = read('../../../tools/checksums/' + currentKit + '.sha256').split('\n')[0];
    expect(checksum).toMatch(/^[a-f0-9]{64} {2}covex-recovery-[0-9]{8}(?:-r[0-9]+)?\.zip$/);
    expect(checksum.split('  ')[1]).toBe(recoveryArchive);
    expect(registry.at(-1)).toBe(checksum);
  });
});
