import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Eye, Play, Save, TerminalSquare, Zap } from '../lib/routeIcons.js';
import { Button } from './ui/Button';
import { STUDIO_AI_PROMPT } from '../lib/studioToolReference.js';
import { SITE_ORIGIN } from '../lib/siteOrigin.js';
import { CREATOR_FRAME_SRC, creatorDocumentKey, sendCreatorDocument } from '../lib/creatorFrame.js';

export const MAX_CUSTOM_UI_BYTES = 256 * 1024;

const SNIPPETS = [
  {
    id: 'price',
    label: 'Live KAS-USD',
    code: `<div data-covex-price="KAS-USD"  data-covex-strike="0.2074">
  <span data-covex-price-value id="spot">-</span>
  <span data-covex-price-delta></span>
  <span data-covex-price-source></span>
</div>
<script src="${SITE_ORIGIN}/custom-ui-bridge.js"></script>`,
  },
  {
    id: 'price-btc',
    label: 'Live BTC-USD',
    code: `<div data-covex-price="BTC-USD"  data-covex-strike="78000">
  <span data-covex-price-value id="spot">-</span>
  <span data-covex-price-delta></span>
</div>
<script src="${SITE_ORIGIN}/custom-ui-bridge.js"></script>`,
  },
  {
    id: 'oracle',
    label: 'HTTPS JSON feed',
    code: `<div data-covex-price="BTC-USD"  data-covex-strike="78000">
  <span data-covex-price-value>-</span>
</div>
<script src="${SITE_ORIGIN}/custom-ui-bridge.js"></script>`,
  },
  {
    id: 'outcome-action',
    label: 'Outcome request',
    code: `<button onclick="window.parent.postMessage({type:'COVENANT_ACTION',action:'outcome',outcome:'yes',amountKas:1},'*')">Review YES action</button>`,
  },
  {
    id: 'amount',
    label: 'Amount + outcomes',
    code: `<input id="kas" type="number" min="1" value="10">
<button onclick="window.parent.postMessage({type:'COVENANT_ACTION',action:'outcome',outcome:'yes',amountKas:Number(document.getElementById('kas').value)||1},'*')">YES</button>
<button onclick="window.parent.postMessage({type:'COVENANT_ACTION',action:'outcome',outcome:'no',amountKas:Number(document.getElementById('kas').value)||1},'*')">NO</button>`,
  },
];

function byteLen(s) {
  return new TextEncoder().encode(s || '').length;
}

/**
 * Creator HTML/CSS/JS terminal. Preview is a sandboxed iframe (same model as the
 * public covenant page). Publish is the parent's job so Studio and Atlas share
 * the editor without duplicating ownership signing.
 */
export default function CodeTerminal({
  value,
  onChange,
  onPublish,
  publishing = false,
  publishLabel = 'Publish to Covex',
  helper,
}) {
  const taRef = useRef(null);
  const [preview, setPreview] = useState(value || '');
  const [copied, setCopied] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setPreview(value || ''), 250);
    return () => clearTimeout(t);
  }, [value]);

  const bytes = byteLen(value);
  const over = bytes > MAX_CUSTOM_UI_BYTES;
  const usedPct = Math.min(100, Math.round((bytes / MAX_CUSTOM_UI_BYTES) * 100));

  const onKey = useCallback((e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault();
      if (!over && typeof onPublish === 'function') onPublish();
      return;
    }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = taRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = `${(value || '').slice(0, start)}  ${(value || '').slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = start + 2;
    });
  }, [onChange, onPublish, over, value]);

  const insertSnippet = useCallback((code) => {
    const el = taRef.current;
    if (!el) {
      onChange(code);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const cur = value || '';
    if (!cur.trim()) {
      onChange(code);
      return;
    }
    const next = `${cur.slice(0, start)}${code}${cur.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = el.selectionEnd = start + code.length;
    });
  }, [onChange, value]);

  const copyApi = useCallback(() => {
    const text = `{ type: 'COVENANT_ACTION', action: 'outcome', outcome: 'yes', amountKas: 1 }`;
    try { if (navigator.clipboard) navigator.clipboard.writeText(text); } catch { /* private mode */ }
    setCopied('api');
    setTimeout(() => setCopied(''), 1200);
  }, []);
  const copyAi = useCallback(() => {
    try { if (navigator.clipboard) navigator.clipboard.writeText(STUDIO_AI_PROMPT); } catch { /* private mode */ }
    setCopied('ai');
    setTimeout(() => setCopied(''), 1500);
  }, []);

  const meterCls = over ? 'bg-rose-400' : usedPct > 80 ? 'bg-amber-400' : 'bg-kaspa-green';

  const hint = useMemo(() => (
    helper || 'Write the page in this terminal. There is no starter page. Wallet approval is required before any transaction.'
  ), [helper]);

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="flex flex-wrap items-center gap-2 px-3 md:px-4 py-2 border-b border-white/[0.08] light:border-slate-200 bg-[#08080c] light:bg-slate-50">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-kaspa-green">
          <TerminalSquare size={13} /> Code terminal
        </span>
        <span className="text-[11px] text-gray-500 light:text-slate-500 hidden sm:inline">HTML / CSS / JS</span>
        <div className="flex flex-wrap items-center gap-1.5 ml-auto">
          {SNIPPETS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => insertSnippet(s.code)}
              className="text-[10px] font-semibold px-2 h-8 rounded-lg border border-white/15 light:border-slate-300 text-gray-200 light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100"
            >
              {s.label}
            </button>
          ))}
          <button
            type="button"
            onClick={copyApi}
            className="text-[10px] font-semibold px-2 h-8 rounded-lg border border-white/15 light:border-slate-300 text-kaspa-green hover:bg-kaspa-green/[0.08]"
          >
            <Zap size={11} className="inline mr-1" />
            {copied === 'api' ? 'Copied' : 'Action API'}
          </button>
          <button
            type="button"
            onClick={copyAi}
            className="text-[10px] font-semibold px-2 h-8 rounded-lg border border-white/15 light:border-slate-300 text-gray-400 light:text-slate-600 hover:bg-white/5"
          >
            {copied === 'ai' ? 'Copied prompt' : 'Copy AI prompt'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 min-h-0 flex-1">
        <div className="flex flex-col min-h-0 border-b lg:border-b-0 lg:border-r border-white/[0.08] light:border-slate-200">
          <div className="flex items-center gap-2 px-3 py-1.5 text-[10px] uppercase tracking-widest font-bold text-gray-500 light:text-slate-500 border-b border-white/[0.06] light:border-slate-200">
            <Code2 size={12} className="text-kaspa-green" /> Source
            <span className="ml-auto font-mono normal-case tracking-normal">
              {bytes.toLocaleString()} / {MAX_CUSTOM_UI_BYTES.toLocaleString()} bytes
            </span>
          </div>
          <div className="h-1 bg-white/[0.04] light:bg-slate-100">
            <div className={`h-full ${meterCls}`} style={{ width: `${usedPct}%` }} />
          </div>
          <textarea
            ref={taRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKey}
            spellCheck={false}
            aria-label="Covenant page HTML"
            className="flex-1 min-h-[42vh] lg:min-h-0 w-full resize-none bg-[#0b0d12] light:bg-white text-[12.5px] leading-relaxed text-kaspa-green light:text-slate-800 font-mono p-3 md:p-4 outline-none"
            placeholder="Write the page in HTML, CSS, and JS. There is no starter page. Ctrl+S publishes to Covex."
          />
        </div>
        <div className="flex flex-col min-h-0 bg-[#05070b] light:bg-slate-50">
          <div className="flex items-center gap-2 px-3 py-1.5 text-[10px] uppercase tracking-widest font-bold text-gray-500 light:text-slate-500 border-b border-white/[0.06] light:border-slate-200">
            <Eye size={12} className="text-kaspa-green" /> Preview
            <span className="ml-auto normal-case tracking-normal font-medium">sandbox allow-scripts</span>
          </div>
          <iframe
            key={creatorDocumentKey(preview)}
            title="Code preview"
            src={CREATOR_FRAME_SRC}
            onLoad={(event) => sendCreatorDocument(event.currentTarget, preview)}
            sandbox="allow-scripts"
            className="flex-1 min-h-[42vh] lg:min-h-0 w-full border-0 bg-[#05070b]"
          />
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 px-3 md:px-4 py-2.5 border-t border-white/[0.08] light:border-slate-200 bg-[#08080c] light:bg-slate-50">
        <p className="text-[11px] text-gray-400 light:text-slate-500 leading-snug flex-1">
          {over ? `This document is over the 256 KB cap (${bytes.toLocaleString()} bytes). Trim it before publishing.` : hint}
        </p>
        <Button
          shimmer
          onClick={onPublish}
          disabled={publishing || over || !(value || '').trim()}
          aria-label={publishLabel}
          className="shrink-0 h-10"
        >
          {publishing ? <Play size={14} /> : <Save size={14} />}
          {publishing ? 'Publishing...' : publishLabel}
        </Button>
      </div>
    </div>
  );
}
