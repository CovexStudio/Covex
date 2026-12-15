import { Link } from 'react-router-dom';
import { entryNames } from '../lib/covenantPage.js';
import { isCovenantTemplate } from '../lib/covenantRail.js';
import { websitePreviewFromCompile } from '../lib/studioBuildSync.js';
import { buildClaimPath } from '../lib/claim/publishHandoff.js';

// What a compile can offer a website. Studio opens only for a covenant that is
// funded (Open in Studio on the deploy result) or claimed in Build's claim section. A compile
// alone does not open Studio, so this card has no Studio link.
export default function BuildStudioSync({ compiled, source = '' }) {
  const result = compiled?.result;
  const stale = compiled?.stale === true;
  const shell = 'rounded-2xl border border-white/15 bg-[#12161e] p-4 sm:p-5';
  const head = (
    <>
      <p className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#f3f5f8]">Studio</p>
      <h2 className="mt-1 text-sm font-bold text-white light:text-slate-900">Interface tools from this compile</h2>
    </>
  );
  const after = (
    <p className="mt-3 text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-700">
      Studio opens once this covenant is funded, from the deploy result. Funded somewhere else? <Link to={buildClaimPath()} className="inline-flex min-h-11 items-center font-semibold text-[#49eacb]">Claim it</Link>
    </p>
  );
  if (!result || stale) {
    return (
      <section className={shell}>
        {head}
        <p className="mt-2 text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-700">
          Compile the script above. This card then lists the opcodes and spend tools its bytes can offer an interface.
        </p>
      </section>
    );
  }
  if (isCovenantTemplate(source)) {
    const entries = entryNames(source);
    return (
      <section className={shell} data-covenant-template="1">
        {head}
        <p className="mt-2 text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-700">
          This program has no lock address. Its state coin needs a funding outpoint, which this card does not create.
        </p>
        {entries.length ? (
          <p className="mt-2 text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-700">Entries: {entries.join(', ')}.</p>
        ) : null}
        {after}
      </section>
    );
  }
  const preview = websitePreviewFromCompile(result);
  if (!preview.ok) {
    return (
      <section className={shell}>
        {head}
        <p className="mt-2 text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-700">{preview.reason}</p>
      </section>
    );
  }
  return (
    <section className={shell}>
      {head}
      {preview.opcodes.length > 0 ? (
        <div className="mt-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#f3f5f8]">Opcodes this compile emits</p>
          <p className="mt-2 break-words font-mono text-[12px] leading-6 text-[#c8c8cc]">
            {preview.opcodes.map((op) => op.name).join(', ')}
          </p>
        </div>
      ) : null}
      {preview.tools.length > 0 ? (
        <div className="mt-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#f3f5f8]">Spend tools Studio can offer</p>
          <ul className="mt-2 space-y-1.5">
            {preview.tools.map((tool) => (
              <li key={tool.id} className="text-[13px] text-[#f7f8fa] light:text-slate-800">
                <span className="font-semibold">{tool.label}</span>
                <span className="block text-[12px] text-[#c8c8cc] light:text-slate-600">{tool.helper}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-3 text-[13px] text-amber-200 light:text-amber-800">No spend button yet. The redeem has no opcode this page can turn into a witness or a recorded spend.</p>
      )}
      {after}
    </section>
  );
}
