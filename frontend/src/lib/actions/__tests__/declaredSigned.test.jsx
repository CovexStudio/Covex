// grokbot3 CC-29: a sig parameter reads "Signed by your wallet", not "which this build does not speak".
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import DeclaredLogicPanel from '../../../components/DeclaredLogicPanel.jsx';
import vault from '../../claim/__tests__/fixtures/compile-vault.json';
import counter from '../../claim/__tests__/fixtures/compile-counter.json';

describe('DeclaredLogicPanel signature parameters', () => {
  it('says Signed by your wallet for a sig parameter and keeps the action out of the inert wording', () => {
    const html = renderToStaticMarkup(<DeclaredLogicPanel silvercDoc={vault.abi} />);
    expect(html).toContain('Signed by your wallet');
    expect(html).toContain('data-testid="declared-signed-arg-s"');
    expect(html).toContain('data-testid="declared-signed-withdraw"');
    expect(html).not.toContain('does not speak');
    expect(html).not.toContain('declared-inert');
  });
  it('still renders the int parameter of a mixed action as its own field', () => {
    const html = renderToStaticMarkup(<DeclaredLogicPanel silvercDoc={counter.abi} />);
    expect(html).toContain('Signed by your wallet');
    expect(html).toContain('data-testid="declared-arg-1"');
    expect(html).not.toContain('does not speak');
  });
});
