import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CovenantActionPanel, { renderableActions } from '../CovenantActionPanel.jsx';

// The Write tab's one rule (Atlas phase 3): controls exist ONLY for a matched,
// re-emit-verified decode of a registered kind. These specs assert both sides: the right
// controls for a verified decode, and no control for every other shape. An unrecognized
// redeem shows a report and still has no button. The wallet/preview split is the
// hostile-critic fix from this phase's review: a wallet-styled button exists only when a
// host actually wires an intent consumer, and it FAILS CLOSED on unknown chain state.
// Live typing rides in e2e; initial disabled state is asserted here against the specific
// button element, not a substring.

function mkDecoded(kind, { params = [], branches, matched = true, verified = true } = {}) {
  return {
    matched,
    verified,
    kind,
    label: 'x',
    reality: 'REALITY_SENTINEL_DO_NOT_RENDER',
    params,
    branches: branches || [{ name: 'spend', condition: 'Signed by the key holder', satisfier: '<sig>' }],
  };
}

const HASHLOCK = mkDecoded('hashlock', {
  params: [
    { role: 'hash', type: 'hash32', value: 'ab'.repeat(32) },
    { role: 'xonly_pubkey', type: 'pubkey', value: 'cd'.repeat(32) },
  ],
  branches: [{ name: 'reveal', condition: 'Reveal preimage P where blake2b256(P) == hash, then sign', satisfier: '<sig> <preimage>' }],
});

const TIMELOCK = mkDecoded('timelock:9000', {
  params: [
    { role: 'lock_daa', type: 'daa', value: '9000' },
    { role: 'xonly_pubkey', type: 'pubkey', value: 'cd'.repeat(32) },
  ],
  branches: [{ name: 'spend', condition: 'After chain DAA reaches 9000, signed by the key holder', satisfier: '<sig>' }],
});

const render = (decoded, commitmentMatch = true, onIntent = undefined) =>
  renderToStaticMarkup(
    <CovenantActionPanel decoded={decoded} commitmentMatch={commitmentMatch} onIntent={onIntent} />,
  );

/** The tag for one data-testid, so disabled-state assertions hit the element, not the page. */
function tagOf(html, testid) {
  const m = html.match(new RegExp(`<(button|textarea|input)[^>]*data-testid="${testid}"[^>]*>`));
  return m ? m[0] : null;
}

describe('CovenantActionPanel - verified decodes grow real controls', () => {
  it('renders one action per branch, deferring secrets to the signing flow, as a PREVIEW when unwired', () => {
    const html = render(HASHLOCK);
    expect(html).toContain('data-testid="covenant-action-panel"');
    expect(html).toContain('data-testid="action-reveal"');
    // hashlock is spend-pinned but nothing here wired an intent consumer: no wallet claim.
    expect(html).not.toContain('continue to signing');
    expect(html).toContain('attached in the signing flow; not typed here');
    expect(html).toContain('Preview spend intent');
    // Pinned kinds never demand witness secrets outside the signing flow (the wiring
    // critic's finding): the preimage renders as an informational row, not a field.
    expect(html).toContain('entered in the signing flow');
    expect(html).not.toContain('data-testid="action-input-0"');
    // With nothing to type, the preview arms immediately.
    expect(tagOf(html, 'action-export-reveal')).not.toMatch(/ disabled=""/);
  });

  it('renders the wallet-styled button ONLY when a host wires onIntent, and it fails closed on unknown DAA', () => {
    const html = render(TIMELOCK, true, () => {});
    expect(html).toContain('data-testid="action-go-spend"');
    expect(html).toContain('continue to signing');
    expect(html).toContain('signing flow this button opens');
    // Server-side render never reached the status endpoint: chain state is unknown, so
    // the money button is DISABLED. Unknown never arms a spend.
    expect(tagOf(html, 'action-go-spend')).toContain('disabled');
    expect(html).toContain('current DAA unavailable');
  });

  it('shows the DAA precondition read-only with the decoded lock value', () => {
    const html = render(TIMELOCK);
    expect(html).toContain('data-testid="pre-daa"');
    expect(html).toContain('Requires chain DAA 9000');
    expect(html).toContain('current DAA unavailable');
  });

  it('a precondition whose parameter did not decode reads as unknown, never as passed', () => {
    const d = mkDecoded('timelock:9000', {
      params: [{ role: 'xonly_pubkey', type: 'pubkey', value: 'cd'.repeat(32) }],
      branches: [{ name: 'spend', condition: 'After chain DAA reaches 9000, signed by the key holder', satisfier: '<sig>' }],
    });
    const html = render(d, true, () => {});
    expect(html).toContain('data-testid="pre-missing"');
    expect(html).toContain('missing from this decode');
    expect(html).not.toContain('reached');
    // And the wallet button stays disabled: fail closed.
    expect(tagOf(html, 'action-go-spend')).toContain('disabled');
  });

  it('refuses live spends for a kind off the spend pin, honestly, while keeping export', () => {
    const d = mkDecoded('timedecay:9000', {
      params: [
        { role: 'req_now', type: 'int', value: '2' },
        { role: 'req_after', type: 'int', value: '1' },
        { role: 'lock_daa', type: 'daa', value: '9000' },
      ],
      branches: [
        { name: 'now', condition: 'IF: two signatures at any time', satisfier: '' },
        { name: 'after', condition: 'ELSE: one signature after DAA 9000', satisfier: '' },
      ],
    });
    const html = render(d, true, () => {});
    // Even WITH a wired host, an unpinned kind never gets a wallet-styled control.
    expect(html).not.toContain('continue to signing');
    expect(html).toContain('data-testid="action-refusal-now"');
    expect(html).toContain('Export spend intent');
    expect(tagOf(html, 'action-export-now')).toContain('disabled');
  });

  it('wallet-wired multisig never asks the user to paste signatures into the page', () => {
    const d = mkDecoded('multisig:3', {
      params: [{ role: 'threshold', type: 'int', value: '2' }],
      branches: [{ name: 'spend', condition: '2-of-3 signatures in key order', satisfier: '' }],
    });
    const html = render(d, true, () => {});
    expect(html).toContain('signatures (2 required, one per line, in key order)');
    expect(html).toContain('produced in the signing flow this button opens');
    expect(html).not.toContain('textarea');
  });
});

describe('CovenantActionPanel - everything less renders no spend control', () => {
  it.each([
    ['unverified decode (re-emit failed)', mkDecoded('hashlock', { verified: false }), true],
    ['commitment mismatch', HASHLOCK, false],
    ['kind outside the descriptor registry', mkDecoded('zk_game_settle:64'), true],
  ])('%s -> zero controls', (_label, decoded, commitment) => {
    expect(render(decoded, commitment)).toBe('');
  });

  it.each([
    ['unmatched script', mkDecoded('hashlock', { matched: false }), true],
    ['non-standard fallback', mkDecoded('non-standard', { matched: false, verified: false }), true],
  ])('%s reports and does not offer a spend', (_label, decoded, commitment) => {
    const html = render(decoded, commitment);
    expect(html).toContain('data-testid="unrecognized-sim-report"');
    expect(html).toContain('does not authorize a spend');
    expect(html).toContain('does not open a deploy');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('continue to signing');
    expect(html).not.toContain('data-testid="covenant-action-panel"');
  });

  it('never renders the enforcement-reality text; the banner pipeline owns it', () => {
    const html = render(HASHLOCK);
    expect(html).not.toContain('REALITY_SENTINEL_DO_NOT_RENDER');
  });

  it('renders no reality text for ANY registered kind', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const registry = JSON.parse(readFileSync(
      fileURLToPath(new URL('../../../../shared/covenant-actions/registry.json', import.meta.url)), 'utf8'));
    for (const [kind, entry] of Object.entries(registry)) {
      const d = mkDecoded(kind, {
        branches: entry.actions.map((a) => ({ name: a.branch, condition: 'condition text', satisfier: '' })),
      });
      const html = render(d);
      expect(html, kind).toContain('data-testid="covenant-action-panel"');
      expect(html, kind).not.toContain('REALITY_SENTINEL_DO_NOT_RENDER');
    }
  });
});

describe('renderableActions - the exported rule surfaces bind to', () => {
  it('is null unless matched AND verified AND registered AND commitment not false', () => {
    expect(renderableActions(null, true)).toBeNull();
    expect(renderableActions(mkDecoded('hashlock', { matched: false }), true)).toBeNull();
    expect(renderableActions(mkDecoded('hashlock', { verified: false }), true)).toBeNull();
    expect(renderableActions(HASHLOCK, false)).toBeNull();
    expect(renderableActions(mkDecoded('figment'), true)).toBeNull();
    const ok = renderableActions(HASHLOCK, true);
    expect(ok).not.toBeNull();
    expect(ok.base).toBe('hashlock');
    expect(ok.entry.actions.length).toBeGreaterThan(0);
  });
});
