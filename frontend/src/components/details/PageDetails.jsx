import { createContext, useContext, useLayoutEffect, useMemo, useState } from 'react';
import DetailsSheet from './DetailsSheet.jsx';
import { DetailsPlacement } from './detailsState.js';

// Event shells supply the record. The global navigation only owns placement.
// Separate contexts keep a changing record from re-registering its own owner.
const DetailsContent = createContext(null);

export function DetailsProvider({children}) {
  const [slot, setSlot] = useState(false);
  const [workspace, setWorkspace] = useState(false);
  const [content, setContent] = useState(null);
  const placement = useMemo(() => ({
    slot, workspace, setSlot, setWorkspace, setContent,
  }), [workspace, slot]);
  return <DetailsPlacement.Provider value={placement}>
    <DetailsContent.Provider value={content}>{children}</DetailsContent.Provider>
  </DetailsPlacement.Provider>;
}

export function PageDetails({path}) {
  const {setSlot} = useContext(DetailsPlacement);
  const content = useContext(DetailsContent);
  useLayoutEffect(() => {
    setSlot(true);
    return () => setSlot(false);
  }, [setSlot]);
  if (!content?.children) return null;
  return <div className="cx-details-slot">
    <DetailsSheet key={path} icon fallback title={content.title}>
      {content.children}
    </DetailsSheet>
  </div>;
}
