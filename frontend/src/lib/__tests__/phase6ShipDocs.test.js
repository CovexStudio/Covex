import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// The public changelog is plain markdown served at /changelog.md. The internal handoff and gap
// files are not part of this repository, so only the changelog is checked here.
describe('the public changelog is markdown, not an app shell', () => {
  const changelog = read('../../../public/changelog.md');

  it('serves a real changelog', () => {
    expect(changelog.startsWith('# Changelog')).toBe(true);
    expect(changelog).not.toContain('<div id="root"');
    expect(changelog.trimStart().startsWith('<!')).toBe(false);
    expect(changelog).toContain('c1147db700c61628487cdfc45d0ea1ff544190b1');
    expect(changelog).toContain('4f2ead8f888840d1cfa2b979dd1feadc13f3d905');
    expect(changelog).not.toContain('Live still c1147db: YES');
  });
});
