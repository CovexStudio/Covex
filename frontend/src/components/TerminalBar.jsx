// TerminalBar.jsx (grokbot3 gb3term2). Shared header for the SilverScript and Argent terminals:
// language or lane on the first row, a byte count and an example picker, then Clear and Compile.
export default function TerminalBar({ lead, bytes, bytesHint = null, bytesTestid, starter = null, children }) {
  return (
    <div className="silver-title flex flex-wrap items-center gap-1.5 border-b border-[#49eacb]/25 bg-[#0c1018] px-2 py-1.5 light:border-slate-200 light:bg-slate-50 sm:gap-2 sm:px-4">
      {lead}
      {bytes != null && bytes !== '' ? (
        <span className="silver-bytes" data-testid={bytesTestid} aria-live="off">{bytes}{bytesHint}</span>
      ) : null}
      {starter}
      <div className="silver-actions ml-auto flex shrink-0 items-center gap-1.5 bg-transparent p-0">
        {children}
      </div>
    </div>
  );
}
