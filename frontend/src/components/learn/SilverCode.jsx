import { useEffect, useRef, useState } from 'react';
import CodeViewport from '../CodeViewport.jsx';
import { copyToClipboard } from '../../lib/copy.js';
import { Check, Copy } from '../../lib/icons.js';

// SilverScript with light syntax colour and a copy button. The source is shown as
// written; highlighting only wraps tokens, it never changes a character.
const KEYWORDS = new Set([
  'pragma', 'silverscript', 'contract', 'entry', 'function', 'require', 'if', 'else', 'return',
  'this', 'tx', 'true', 'false', 'const', 'let', 'for', 'while',
]);
const TYPES = new Set(['int', 'bool', 'byte', 'bytes', 'pubkey', 'sig', 'string', 'datasig', 'void']);
const TOKEN = /(\/\/[^\n]*)|("(?:[^"\\]|\\.)*")|(0x[0-9a-fA-F]+)|(\b\d+\b)|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|(.)/g;

export function highlightSilver(source) {
  const out = [];
  const text = String(source || '');
  let match;
  let key = 0;
  TOKEN.lastIndex = 0;
  while ((match = TOKEN.exec(text)) !== null) {
    const [tok, comment, str, hex, num, word] = match;
    let cls = '';
    if (comment) cls = 'lx-tok-comment';
    else if (str) cls = 'lx-tok-string';
    else if (hex || num) cls = 'lx-tok-number';
    else if (word) {
      const next = text.slice(TOKEN.lastIndex).match(/^\s*\(/);
      if (KEYWORDS.has(word)) cls = 'lx-tok-keyword';
      else if (TYPES.has(word) || /^byte\[\d*\]$/.test(word)) cls = 'lx-tok-type';
      else if (next) cls = 'lx-tok-call';
    }
    out.push(cls ? <span key={key++} className={cls}>{tok}</span> : tok);
  }
  return out;
}

export default function SilverCode({ source, label = 'SilverScript', className = '' }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function onCopy() {
    const ok = await copyToClipboard(source).catch(() => false);
    if (ok === false) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }
  return (
    <div className={`lx-code ${className}`}>
      <div className="lx-code-head">
        <span className="lx-code-label">{label}</span>
        <button type="button" className="lx-code-copy" onClick={onCopy} aria-label={copied ? 'Copied' : 'Copy code'}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <CodeViewport label={label} className="lx-code-body"><code>{highlightSilver(source)}</code></CodeViewport>
    </div>
  );
}
