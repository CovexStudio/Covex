import { classifyRail } from '../lib/covenantRail.js';
import { entriesFromCompile } from '../lib/studioEntries.js';
import { websitePreviewFromCompile } from '../lib/studioBuildSync.js';
import { ChainId } from './ChainId.jsx';
import { covenantLife, lifeLabel } from '../lib/covenantLife.js';

/** After a compile: the script hash, lock address and spend paths. The Fund button is in the review panel. */
export default function BuildCompileReview({ compiled, source = '' }) {
  const result = compiled?.result?.success && !compiled?.stale ? compiled.result : null;
  if (!result) return null;
  let rail = null;
  try { rail = classifyRail(source, result); } catch { rail = null; }
  const entries = entriesFromCompile(result, source);
  const preview = websitePreviewFromCompile(result);
  const tools = preview?.ok && Array.isArray(preview.tools) ? preview.tools : [];
  const bytes = Number(result.bytecode_len) || (result.script_hex ? Math.floor(String(result.script_hex).length / 2) : 0);
  const hash = result.script_hash || result.scriptHash || result.redeem_hash || '';
  const life = covenantLife(source);
  const lifeOf = Object.fromEntries((life.entries || []).map((e) => [e.name, e]));
  const lock = rail?.address || result.lock_address || result.p2sh_address || '';

  return (
    <section id="build-compile-review" data-testid="build-compile-review" className="build-review studio-spec" aria-label="Script hash and spend paths">
      <p className="studio-spec-kicker">Compiled</p>
      <p className="studio-spec-sub">
        {bytes ? `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}` : 'Compiled'}
        {result.contract_name ? `, ${result.contract_name}` : ''}
        {entries.length ? `, ${entries.length} ${entries.length === 1 ? 'spend path' : 'spend paths'}` : ''}
      </p>

      <dl className="studio-spec-list">
        {lock ? (
          <div>
            <dt>Lock address</dt>
            <dd><ChainId value={lock} kind="address" /></dd>
          </div>
        ) : null}
        {hash ? (
          <div>
            <dt>Script hash</dt>
            <dd><ChainId value={hash} kind="script" /></dd>
          </div>
        ) : result.script_hex ? (
          <div>
            <dt>Redeem script</dt>
            <dd><ChainId value={result.script_hex} kind="script" keepEnd={8} /></dd>
          </div>
        ) : null}
        {result.p2sh_script_hex ? (
          <div>
            <dt>Lock script</dt>
            <dd><ChainId value={result.p2sh_script_hex} kind="script" keepEnd={8} /></dd>
          </div>
        ) : null}
      </dl>

      {entries.length ? (
        <div className="studio-spec-paths">
          <p className="studio-spec-label">Spend paths</p>
          <ul>
            {entries.map((entry) => (
              <li key={entry.name}>
                <span className="studio-spec-path">{entry.name}</span>
                {Array.isArray(entry.args) && entry.args.length ? (
                  <span className="studio-spec-args"> ({entry.args.map((a) => a.name || a.type).filter(Boolean).join(', ')})</span>
                ) : null}
                {lifeOf[entry.name] ? <span className={'studio-life studio-life-' + lifeOf[entry.name].keeps}>{lifeLabel(lifeOf[entry.name])}</span> : null}
              </li>
            ))}
          </ul>
          {life.issues.length ? (
            <ul className="studio-life-issues" data-testid="build-life-issues" aria-label="Spend path warnings">
              {life.issues.map((i) => <li key={i.entry} className={'studio-life-issue is-' + i.level}><strong>{i.level === 'error' ? 'Fix before deploy' : 'Check'}</strong><span>{i.text}</span></li>)}
            </ul>
          ) : null}
        </div>
      ) : tools.length ? (
        <div className="studio-spec-paths">
          <p className="studio-spec-label">Spend tools</p>
          <ul>
            {tools.map((tool) => (
              <li key={tool.id}>
                <span className="studio-spec-path">{tool.label}</span>
                {tool.helper ? <span className="studio-spec-args block">{tool.helper}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="studio-spec-sub">No named spend path in this compile.</p>
      )}
    </section>
  );
}
