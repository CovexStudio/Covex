import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// "THIS ID DOES NOT EXIST ON THE BLOCKDAG" WAS SAID ABOUT COVENANTS THAT DO.
//
// Reproduced against a REAL backend outage, not a stubbed fetch. With the backend
// up, /covenant/c23935a1...9c08 rendered normally. The backend was then stopped
// (/api/covenants/<id> answers 502), the same URL reloaded, and the page said
// "Covenant not found. We could not locate a covenant for this link. It may have
// been mistyped, or this id does not exist on the BlockDAG." The covenant holds
// 1,118,967 KAS. The box restarts the backend on every autodeploy, so this is a
// window that opens on the live site by routine, on a trust surface, about the
// chain.
//
// It could not recover either: the API answered 200 again from inside the same
// page, and the 20-second poller merged its result into `covenant` only when
// `covenant` was already non-null, so null stayed null until a manual reload. The
// screen's only control was "Return to Explorer" - no retry, because there was
// nothing a retry could have been wired to.
//
// The fix splits one state into two answers and gives the recoverable one a
// retry. The repo has no jsdom, so the failure screen is exported and rendered
// directly here, and the wiring behind it is pinned against the source.

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({
    address: '', balance: null, sendPayment: vi.fn(), buildUri: vi.fn(), signMessage: vi.fn(), connecting: false,
  }),
  getCurrentNetwork: () => 'mainnet',
  NETWORK_LABELS: { mainnet: 'Mainnet', 'testnet-10': 'Testnet 10', 'testnet-12': 'Testnet 12' },
}));

const { CovenantUnavailable } = await import('../CovenantInteractive.jsx');
const SRC = readFileSync(fileURLToPath(new URL('../CovenantInteractive.jsx', import.meta.url)), 'utf8');

const render = (el) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);

describe('a covenant that could not be READ is not reported as nonexistent', () => {
  it('never claims the id is absent from the BlockDAG when the record was unreadable', () => {
    const html = render(<CovenantUnavailable reason="unreadable" onRetry={() => {}} />);
    expect(html).not.toContain('does not exist on the BlockDAG');
    expect(html).not.toContain('Covenant not found');
    expect(html.replace(/<[^>]+>/g, '')).toContain('Covenant could not be loaded');
  });

  it('offers a retry on the unreadable state, which is the recoverable one', () => {
    const html = render(<CovenantUnavailable reason="unreadable" onRetry={() => {}} />);
    expect(html).toMatch(/<button[^>]*type="button"/);
    expect(html).toContain('Try again');
  });

  it('keeps the honest not-found copy for a genuine miss, with no retry theatre', () => {
    // A 404 IS a real answer, and retrying it would be a button that cannot succeed.
    const html = render(<CovenantUnavailable reason="missing" onRetry={() => {}} />);
    expect(html.replace(/<[^>]+>/g, '')).toContain('Covenant not found');
    expect(html).not.toContain('does not exist on the BlockDAG');
    expect(html).toContain('index');
    expect(html).not.toContain('Try again');
    expect(html).not.toContain('Return to Explorer');
    expect(html).not.toContain('Registry');
  });

  it('announces outages and leaves a keyboard retry and an exit on the Studio route', () => {
    const html = render(<CovenantUnavailable reason="unreadable" studio onRetry={() => {}} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('min-h-11');
    expect(html).toContain('Try again');
    expect(html).toContain('href="/"');
    expect(html).toContain('Back to Explorer');
    expect(html).not.toContain('not found');
  });

  it('allows a creator to retry a just-deployed covenant while the index catches up', () => {
    const html = render(<CovenantUnavailable reason="missing" studio onRetry={() => {}} />);
    expect(html.replace(/<[^>]+>/g, '')).toContain('Covenant not found');
    expect(html).toContain('Try again');
    expect(html).toContain('index');
    expect(html).not.toContain('does not exist on the BlockDAG');
  });

  it('does not invent its own way back; the app shell owns that button', () => {
    for (const reason of ['missing', 'unreadable']) {
      const html = render(<CovenantUnavailable reason={reason} onRetry={() => {}} />);
      expect(html).not.toContain('Return to Explorer');
      expect(html).not.toContain('href="/"');
    }
  });
});

describe('the wiring behind that screen', () => {
  it('only lets a 404 mean "missing"', () => {
    expect(SRC).toContain('.then(readCovenantDetail)');
    expect(SRC).toMatch(/setLoadFailure\(e && e\.httpStatus === 404 \? 'missing' : 'unreadable'\)/);
    // The line that collapsed every rejection into the same false claim.
    expect(SRC).not.toMatch(/\.catch\(\(\) => setCovenant\(null\)\)/);
  });

  it('wires the retry to a nonce the load effect depends on', () => {
    // Without the dependency the button is decoration: it would set state and
    // refetch nothing, which is the same dead control in a new costume.
    expect(SRC).toMatch(/const \[fetchNonce, setFetchNonce\] = useState\(0\)/);
    expect(SRC).toMatch(/onRetry=\{\(\) => setFetchNonce\(\(n\) => n \+ 1\)\}/);
    expect(SRC).toMatch(/\}, \[id, fetchNonce\]\);/);
  });

  it('lets the live poller recover a page whose first load failed', () => {
    // The merge was `c ? {...c, volatile} : c`, so a null covenant stayed null
    // however many successful polls followed it.
    expect(SRC).not.toMatch(/timestamp: f\.timestamp \} : c\)\)/);
    expect(SRC).toContain('setCovenant((c) => (c ? { ...c, ...refreshedFunding(f) } : f))');
  });
});
