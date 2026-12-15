// Read-only view of one unsigned script deploy. This component does not send KAS.

export default function ScriptDeployRecord({ record }) {
  if (!record) return null;
  if (!record.ok || !record.deploy) {
    return (
      <p className="text-[15px] leading-relaxed text-[#f7f8fa]" data-testid="script-deploy" data-deploy-open="0">
        {record.error || ''}
      </p>
    );
  }
  const deploy = record.deploy;
  return (
    <section className="rounded-xl border border-white/[0.07] bg-transparent p-3 space-y-2" data-testid="script-deploy" data-deploy-open="1" data-sends-kas="0">
      <p className="text-[11px] font-bold uppercase tracking-wider text-[#f7f8fa]">This deploy</p>
      <p className="text-[15px] leading-relaxed text-[#f7f8fa]">{deploy.sentence}</p>
      <ul className="space-y-1">
        {deploy.entrypoints.map((entry) => (
          <li key={entry.name} className="font-mono text-[13px] text-[#f7f8fa]" data-entrypoint={entry.name}>
            {entry.name}{entry.dispatchTag ? ` ${entry.dispatchTag}` : ''}
          </li>
        ))}
      </ul>
      {deploy.compilerRevision ? (
        <p className="font-mono text-[13px] text-[#f7f8fa]" data-testid="script-deploy-compiler">{deploy.compilerRevision}</p>
      ) : null}
      {deploy.address ? (
        <p className="break-all font-mono text-[13px] text-[#f7f8fa]" data-testid="script-deploy-address">{deploy.address}</p>
      ) : null}
      {deploy.stateScriptHex ? (
        <p className="break-all font-mono text-[13px] text-[#f7f8fa]" data-testid="script-deploy-state">{deploy.stateScriptHex}</p>
      ) : null}
    </section>
  );
}
