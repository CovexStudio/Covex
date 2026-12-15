import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(HERE, '..', rel), 'utf8');

describe('claim and compile land in Studio', () => {
  it('a successful claim records owner_addr and opens Studio for the authority check', () => {
    const src = read('CovenantInteractive.jsx');
    expect(src).toContain('owner_addr: address');
    expect(src).toContain('/studio?fresh=1');
    expect(src).toContain('covenant.owner_addr');
  });

  it('Studio limits publishing to the indexed deployer and explains claimed ownership', () => {
    const src = read('CovenantStudio.jsx');
    expect(src).toContain('address === covenant.creator_addr');
    expect(src).toContain('Your wallet claimed this covenant, but page publishing requires a signature from its indexed deployer.');
  });

  it('Build deploy still auto-opens Studio after lock', () => {
    const src = read('../components/BuildDeploy.jsx');
    expect(src).toContain('/studio?fresh=1');
    expect(src).toContain('STUDIO_REDIRECT_MS');
  });

  it('Covex-built covenants skip Claim and continue in Studio', () => {
    const origin = read('../lib/covenantOrigin.js');
    expect(origin).toContain("classification_source === 'deploy-record'");
    const explorer = read('Explorer.jsx');
    expect(explorer).toContain('Continue in Studio');
    const interactive = read('CovenantInteractive.jsx');
    expect(interactive).toContain('!builtOnCovex(covenant)');
    const studio = read('CovenantStudio.jsx');
    expect(studio).toContain('Start from the empty canvas');
    expect(studio).not.toContain('freshAtLoad');
  });
});
