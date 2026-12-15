import { useEffect, useMemo, useState } from 'react';
import { designFor, pageHtml } from '../lib/covenantPageDesign.js';

/**
 * Edits a script-free preview for one covenant. The preview is not a published site.
 */
export default function CovenantPageDesigner({ title, entries, bytes, onChange }) {
  const seed = useMemo(() => designFor({ title, entries, bytes }), [title, entries, bytes]);
  const [design, setDesign] = useState(seed);
  useEffect(() => {
    setDesign(seed);
  }, [seed]);
  useEffect(() => {
    if (typeof onChange === 'function') onChange(design);
  }, [design, onChange]);
  const html = pageHtml(design);

  function setButton(index, label) {
    setDesign((current) => ({
      ...current,
      buttons: current.buttons.map((button, at) => (at === index ? { label } : button)),
    }));
  }

  return (
    <div data-testid="covenant-page-designer" className="grid items-start gap-4 lg:grid-cols-2">
      <div>
        <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Visitor page</h3>
        <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">
          Name the page and the buttons. The preview is what a visitor reads. A button stays off until the covenant id is in the index and that entry has a tested witness. The buttons do not send KAS.
        </p>
        <label className="mt-3 block text-[12px] font-semibold text-white light:text-slate-900">
          Title
          <input
            className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-3 text-[14px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
            value={design.title}
            onChange={(event) => setDesign((current) => ({ ...current, title: event.target.value }))}
          />
        </label>
        <label className="mt-3 block text-[12px] font-semibold text-white light:text-slate-900">
          Sentence
          <input
            className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-3 text-[14px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
            value={design.sentence}
            onChange={(event) => setDesign((current) => ({ ...current, sentence: event.target.value }))}
          />
        </label>
        {design.buttons.map((button, index) => (
          <label key={`${button.entry || button.label}-${index}`} className="mt-3 block text-[12px] font-semibold text-white light:text-slate-900">
            {`Entry ${button.entry || button.label}`}
            <input
              className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-3 text-[14px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
              value={button.label}
              onChange={(event) => setButton(index, event.target.value)}
            />
          </label>
        ))}
      </div>
      <iframe
        title="Covenant page preview"
        className="h-80 w-full rounded-2xl border border-white/15 bg-[#07080c] lg:h-[28rem]"
        sandbox=""
        srcDoc={html}
      />
    </div>
  );
}
