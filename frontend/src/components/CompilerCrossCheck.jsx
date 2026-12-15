// CompilerCrossCheck.jsx (buildform stream, gap G9). After a SilverScript compile on the compiler
// Covex publishes with, the same source and values are compiled once more on SilverScript 1.0.2,
// the current upstream release, and the two scripts are compared. Studio keeps publishing on the
// pinned compiler, which also verifies every live event's source; this line tells the creator
// whether the current release agrees byte for byte, so a creator following the SilverScript docs
// sees at once if a difference matters.
import { useEffect, useState } from 'react';
import { apiUrl } from '../lib/apiBase';

export const CURRENT_RELEASE = { id: 'silverscript-latest', label: 'SilverScript 1.0.2' };

export function crossCheckWords(state) {
  if (!state || state.state === 'idle') return '';
  if (state.state === 'running') return `Comparing with ${CURRENT_RELEASE.label}, the current release.`;
  if (state.state === 'same') return `${CURRENT_RELEASE.label}, the current release, compiles this to the same script.`;
  if (state.state === 'different') return `${CURRENT_RELEASE.label} compiles this to a different script. Covex publishes the script above, from the compiler that verifies every event's source.`;
  if (state.state === 'refused') return `${CURRENT_RELEASE.label} refuses this source: ${state.message}`;
  return '';
}

export default function CompilerCrossCheck({ source, constructorArgs, scriptHex, fetchImpl = globalThis.fetch }) {
  const [state, setState] = useState({ state: 'idle' });
  useEffect(() => {
    if (!source || !scriptHex) { setState({ state: 'idle' }); return undefined; }
    let live = true;
    setState({ state: 'running' });
    const t = setTimeout(async () => {
      try {
        const body = { source, compiler: CURRENT_RELEASE.id, ...(constructorArgs ? { constructor_args: constructorArgs } : {}) };
        const r = await fetchImpl(apiUrl('/compile'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => null);
        if (!live) return;
        if (!d || r.status === 429) { setState({ state: 'idle' }); return; }
        if (d.success && typeof d.script_hex === 'string') {
          setState({ state: d.script_hex.toLowerCase() === String(scriptHex).toLowerCase() ? 'same' : 'different' });
        } else {
          setState({ state: 'refused', message: String(d.compiler_message || d.error || 'no reason given').split('\n')[0].replace(/^compile error:\s*/i, '').slice(0, 200) });
        }
      } catch { if (live) setState({ state: 'idle' }); }
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [source, scriptHex, constructorArgs, fetchImpl]);
  const words = crossCheckWords(state);
  if (!words) return null;
  return <p className="text-[12px] leading-5 text-[#c5d0dc] [overflow-wrap:anywhere]" role="status" data-testid="compiler-crosscheck" data-state={state.state}>{words}</p>;
}
