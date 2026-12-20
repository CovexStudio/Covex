// Dev-only Playwright harness for the Code tab. This file is not added to the
// production Vite entry, so it is never routed on the public site.
import { useLayoutEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import CodeWorkspace from './CodeWorkspace.jsx';
import { blankCode, parseCode } from './codeCompile.js';

const FIXTURE_LOCKS = [
  {
    id: 'lock-alpha',
    name: 'Alpha',
    address: 'kaspa:alpha',
    scriptHash: 'aa',
  },
  {
    id: 'lock-beta',
    name: 'Beta',
    address: 'kaspa:beta',
    scriptHash: 'bb',
  },
];

const ENTRIES = {
  'lock-alpha': [{ name: 'claim', args: [{ name: 'amount', type: 'int' }], opcodes: ['OpTrue'] }],
  'lock-beta': [{ name: 'refund', args: [], opcodes: ['OpFalse'] }],
};

function Harness() {
  const [code, setCode] = useState(() => blankCode());
  const [requests, setRequests] = useState([]);
  const [sent, setSent] = useState(false);

  const entriesFor = useMemo(() => (lockId) => ENTRIES[lockId] || [], []);
  const readLock = useMemo(() => async (lockId) => ({ lockId, value: '0' }), []);

  const onWalletRequest = (request) => {
    setRequests((rows) => [...rows, request]);
    setSent(false);
  };

  useLayoutEffect(() => {
    window.__covexCodeHarness = {
      setCode: (next) => setCode(parseCode(next)),
      getRequests: () => requests,
      sent,
    };
    return () => { delete window.__covexCodeHarness; };
  }, [requests, sent]);

  return (
    <div style={{ height: '100vh', minHeight: 0, display: 'flex', flexDirection: 'column', background: '#000', color: '#fff' }}>
      <div style={{ flex: 1, minHeight: 0, padding: 8 }}>
        <CodeWorkspace
          locks={FIXTURE_LOCKS}
          entriesFor={entriesFor}
          readLock={readLock}
          onWalletRequest={onWalletRequest}
          value={code}
          onChange={setCode}
        />
      </div>
      <pre data-testid="received-requests" style={{ margin: 0, padding: 8, fontSize: 12, maxHeight: 120, overflow: 'auto' }}>
        {JSON.stringify({ requests, sent, signed: false })}
      </pre>
    </div>
  );
}

const root = typeof document !== 'undefined' ? document.getElementById('root') : null;
if (root) createRoot(root).render(<Harness />);
