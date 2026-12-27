import { useState } from 'react';
import { Link } from 'react-router-dom';
import { lockStory, opcodeStudioMap, daaToApproxDuration } from '../lib/buildStory.js';
import { sourceShareLink } from '../lib/sharedSource.js';

export default function BuildLockPanel({ source, compiled, authored = source, language = 'silverscript', network = 'mainnet' }) {
  const story = lockStory(source);
  const map = opcodeStudioMap(source);
  const [message, setMessage] = useState('');
  const result = compiled?.result && compiled.result.success && !compiled.stale ? compiled.result : null;
  const share = sourceShareLink(authored,language,network);
  const shareUrl = share && typeof window !== 'undefined'
    ? `${window.location.origin}${share}`
    : '';
  const ageRule = story.rules.find((fn) => fn.id === 'age' || fn.id === 'aged-path');

  if (!String(source || '').trim()) return null;

  return (
    <section className="mt-4 space-y-3 rounded-2xl border border-white/15 bg-[#12161e] p-4 sm:p-5" data-testid="build-lock-panel">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">In this script</p>
        <h2 className="mt-1 text-[17px] font-black tracking-tight text-white">{story.headline}</h2>
        <ul className="mt-2 space-y-1.5">
          {story.lines.map((line) => (
            <li key={line} className="text-[13px] leading-relaxed text-[#f7f8fa]">{line}</li>
          ))}
        </ul>
        {ageRule ? (
          <p className="mt-2 text-[12px] text-[#9aa0a8]">864000 DAA is {daaToApproxDuration(864000)}.</p>
        ) : null}
      </div>

      {map.length > 0 ? (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">Opcodes this page will wire</p>
          <ul className="mt-2 space-y-1">
            {map.map((row) => (
              <li key={`${row.opcode}-${row.rule}`} className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl border border-white/10 px-3 py-2">
                <span className="font-mono text-[12px] text-[#49eacb]">{row.opcode}</span>
                <span className="text-[12px] text-[#f7f8fa]">{row.studio}</span>
              </li>
            ))}
          </ul>
          <Link to="/opcodes" className="mt-2 inline-flex min-h-11 items-center text-[13px] font-semibold text-[#49eacb]">
            Opcodes
          </Link>
        </div>
      ) : null}

      {result ? (
        <div className="rounded-xl border border-white/15 bg-[#0c0e14] px-3 py-3">
          <p className="text-[13px] font-semibold text-white">Compiled</p>
          <p className="mt-1 font-mono text-[12px] tabular-nums text-[#f7f8fa]">
            {result.bytecode_len} bytes
            {result.contract_name ? `, ${result.contract_name}` : ''}
          </p>
          <p className="mt-2 text-[13px] text-[#c5cad3]">The fee depends on the selected coins and change. Review the exact amount in Fund before signing.</p>
          {result.script_hex ? (
            <p className="mt-2 break-all font-mono text-[11px] leading-relaxed text-[#9aa0a8]">{String(result.script_hex).slice(0, 160)}{String(result.script_hex).length > 160 ? '…' : ''}</p>
          ) : null}
        </div>
      ) : (
        <p className="text-[13px] text-[#9aa0a8]">Compile the script to inspect its bytes.</p>
      )}

      {shareUrl ? <div>
        <p id="build-share-notice" className="mb-2 text-[13px] text-[#c5cad3]">Anyone with the link can read the entire source, including comments. Remove private details first.</p>
        <button aria-describedby="build-share-notice"
          type="button"
          className="inline-flex h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-white"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(shareUrl);
              setMessage('Copied build link');
            } catch { setMessage('Copy unavailable. Export the source file to share it.'); }
          }}
        >
          Copy build link
        </button>
        <p role="status" className="mt-2 text-[13px] text-[#c5cad3]">{message}</p>
      </div> : <p role="note">Check for private details, invalid text or a file over 100 KB before sharing.</p>}
    </section>
  );
}
