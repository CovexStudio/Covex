import { useState, useCallback } from 'react';
import { Copy, Check } from '../lib/icons.js';
import { copyToClipboard, COPY_DWELL_MS } from '../lib/copy';

// One canonical inline copy-to-clipboard button. Drop next to any address / txid /
// script-hash readout across the explorer so every "copy" affordance morphs the same
// way (icon -> check) on the same 1500ms dwell, instead of ten hand-rolled variants.
//
// Stops the surrounding click (covenant cards are <Link>s, so a bare onClick would
// also navigate). Honest, accessible (aria-label + title), light + dark + mobile safe.
//
//   <CopyButton value={covenant.tx_id} label="Copy txid" />
//
// WORD FORM. Pass `text` and the affordance renders that word instead of the glyph,
// keeping the same dwell, the same aria-label, and the same click-swallowing. It
// exists because a card can carry two copy targets (the address and the txid) and
// two identical glyphs a centimetre apart name neither of them: the second one reads
// as decoration, which is exactly the iconography this round is removing. A word
// costs one affordance's worth of space and says which value it copies.
//
//   <CopyButton value={covenant.tx_id} label="Copy transaction id" text="TXID" />
//
export default function CopyButton({
  value,
  label = 'Copy',
  size = 13,
  className = '',
  stopPropagation = true,
  text = null,
  copiedText = 'COPIED',
}) {
  const [copied, setCopied] = useState(false);

  const onCopy = useCallback(
    async (e) => {
      if (stopPropagation && e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const ok = await copyToClipboard(value);
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), COPY_DWELL_MS.inline);
      }
    },
    [value, stopPropagation],
  );

  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      className={`shrink-0 inline-flex items-center justify-center rounded p-1 text-gray-400 light:text-slate-600 hover:text-kaspa-green light:hover:text-emerald-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 active:scale-90 ${className}`}
    >
      {text ? (
        /* The box is sized by whichever of the two words is longer, held by an
           invisible sizer, and the live word is centred on top of it. Without that,
           swapping the label to its confirmation resizes the control and nudges
           whatever shares its line, on every copy. */
        <span className="relative inline-block label-xs font-mono whitespace-nowrap leading-none">
          <span aria-hidden="true" className="invisible">
            {text.length >= copiedText.length ? text : copiedText}
          </span>
          <span className={`absolute inset-0 flex items-center justify-center ${copied ? 'text-kaspa-green light:text-emerald-700' : ''}`}>
            {copied ? copiedText : text}
          </span>
        </span>
      ) : copied ? (
        <Check size={size} className="text-kaspa-green light:text-emerald-700 motion-safe:animate-[copy-pop_0.3s_cubic-bezier(0.16,1,0.3,1)]" />
      ) : (
        <Copy size={size} />
      )}
    </button>
  );
}
