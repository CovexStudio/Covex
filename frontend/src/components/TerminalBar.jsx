import { createContext, useContext } from 'react';
import { FileCode2 } from '../lib/routeIcons.js';

export const SourceTitle = createContext(null);

export default function TerminalBar({ lead, bytes, bytesHint = null, bytesTestid, starter = null, children }) {
  const name = useContext(SourceTitle);
  return (
    <div className="silver-title flex flex-wrap items-center gap-1.5 border-b border-[#49eacb]/25 bg-[#0c1018] px-2 py-1.5 light:border-slate-200 light:bg-slate-50 sm:gap-2 sm:px-4">
      {name !== null ? <span className="bd-source-name"><FileCode2 size={16} aria-hidden="true"/>
        <bdi>{name || 'Untitled'}</bdi>
      </span> : lead}
      {bytes != null && bytes !== '' ? (
        <span className="silver-bytes" data-testid={bytesTestid} title={bytesHint ? 'Source size' : 'Script size'} aria-live="off">{bytes}{name === null && bytesHint}</span>
      ) : null}
      {starter}
      <div className="silver-actions ml-auto flex shrink-0 items-center gap-1.5 bg-transparent p-0">
        {children}
      </div>
    </div>
  );
}
