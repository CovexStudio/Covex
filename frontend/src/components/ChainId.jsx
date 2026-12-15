// One shared display for every kaspa address, covenant id, txid, script hash
// and public key (owner t96u). The value never wraps mid-string. If the full
// string fits, it stays on one line (the font may scale down). If it does not,
// the middle is truncated, the last characters stay, and a copy button plus
// title/hover/tap expose the full value.
import { useCallback, useEffect, useRef, useState } from 'react';
import './ChainId.css';

const KEEP_END = 5;

export function truncateMiddle(value, maxChars, keepEnd = KEEP_END) {
  const s = String(value ?? '');
  if (maxChars <= 0 || s.length <= maxChars) return s;
  const end = Math.min(keepEnd, s.length);
  const ellipsis = '…';
  const budget = maxChars - end - ellipsis.length;
  if (budget < 1) return ellipsis + s.slice(-end);
  return s.slice(0, budget) + ellipsis + s.slice(-end);
}

export function ChainId({
  value,
  kind = 'id',
  keepEnd = KEEP_END,
  className = '',
  label,
  copy = true,
}) {
  // gb3fix (owner t167u): the shortening is pure CSS now. The value is split in two spans, the head
  // shrinks with an ellipsis and the last characters always stay, so it can never push past its card
  // whatever the parent measures. JS only notes whether the head is cut, for tap to copy.
  const raw = value == null ? '' : String(value);
  const headRef = useRef(null);
  const [fitted, setFitted] = useState(true);
  const [copied, setCopied] = useState(false);
  const tailLen = raw.length > keepEnd + 4 ? Math.max(1, keepEnd) : 0;
  const head = tailLen ? raw.slice(0, raw.length - tailLen) : raw;
  const tail = tailLen ? raw.slice(raw.length - tailLen) : '';

  const layout = useCallback(() => {
    const el = headRef.current;
    if (!el) { setFitted(true); return; }
    setFitted(!(el.scrollWidth > el.clientWidth + 1));
  }, []);

  useEffect(() => {
    layout();
    const el = headRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        layout();
      });
    });
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [layout, raw]);

  const onCopy = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!raw) return;
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  if (!raw) return null;
  const aria = label || (kind === 'address' ? 'Address' : kind === 'txid' ? 'Transaction id' : kind === 'pubkey' ? 'Public key' : kind === 'script' ? 'Script hash' : 'Identifier');
  return (
    <span className={`cvx-id ${className}`.trim()} data-kind={kind} data-fitted={fitted ? '1' : '0'}>
      <span
        className="cvx-id-text"
        title={raw}
        aria-label={`${aria}: ${raw}`}
        // covexbot 2026-11-30 (owner t32u): with copy off (the header account pill) a click on a
        // shortened address must reach the parent button, or the account menu never opens.
        onClick={!fitted && copy ? onCopy : undefined}
      >
        <span ref={headRef} className="cvx-id-head">{head}</span>
        {tail ? <span className="cvx-id-tail">{tail}</span> : null}
      </span>
      {copy ? (
        <button
          type="button"
          className="cvx-id-copy"
          onClick={onCopy}
          aria-label={copied ? `${aria} copied` : `Copy ${aria}`}
          title={copied ? 'Copied' : 'Copy'}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      ) : null}
    </span>
  );
}

export default ChainId;
