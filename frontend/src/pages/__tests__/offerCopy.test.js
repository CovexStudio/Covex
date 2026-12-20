import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const NO_ACCOUNT = 'There is no account.';

describe('visitor copy matches what Covex can offer', () => {
  it('About, Readme and the whitepaper state the one publish path and who decides', () => {
    for (const rel of ['../About.jsx', '../Readme.jsx', '../Whitepaper.jsx']) {
      const src = read(rel);
      expect(src, rel).not.toContain('\u2014');
      expect(src, rel).not.toContain('\u2013');
      expect(src, rel).not.toContain(' pot');
      expect(src, rel).not.toContain('template');
      expect(src, rel).toMatch(/one signature/);
      expect(src, rel).toMatch(/Covex never (decides|holds)/);
      expect(src, rel).not.toContain('hashlock or a single signature');
    }
    expect(read('../About.jsx')).toContain(NO_ACCOUNT.replace('.', ''));
    expect(read('../About.jsx')).not.toContain('Load a vault, a counter or an escrow');
    expect(read('../Readme.jsx')).toContain('Once the funding output is verified, approve the publication record separately');
    expect(read('../Whitepaper.jsx')).toContain('Once the node accepts the transaction');
    expect(read('../Whitepaper.jsx')).not.toContain('funding the first coin when there is none');
    expect(read('../Readme.jsx')).toContain('Refund deadline');
    expect(read('../Whitepaper.jsx')).toContain('Covex knows no signer of its own');
  });

  it('does not call the stored field the 32-byte lock hash', () => {
    const recover = read('../Recover.jsx');
    expect(recover).toContain('Stored field, not the 32-byte lock hash');
    expect(recover).not.toContain('On-chain script hash');
    expect(recover).toContain('value={kit.script_hash}');
    const preview = read('../../components/CovenantPreview.jsx');
    expect(preview).toContain("lockHash ? 'Lock hash' : 'Stored field, not the 32-byte lock hash'");
    expect(preview).not.toContain('>Script Hash<');
    const terminal = read('../../lib/siteTerminal.js');
    expect(terminal).toContain('32-byte lock hash from the locking script');
    expect(terminal).not.toContain('On-chain script hash');
    expect(terminal).not.toContain("line('Script hash'");
  });
});
