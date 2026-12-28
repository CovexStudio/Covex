import { useContext, useLayoutEffect } from 'react';
import { DetailsPlacement } from './detailsState.js';

// A full-screen editor owns the keyboard and its toolbar until it closes.
export function WorkspaceSlot() {
  const {setWorkspace} = useContext(DetailsPlacement) || {};
  useLayoutEffect(() => {
    if (!setWorkspace) return undefined;
    setWorkspace(true);
    return () => setWorkspace(false);
  }, [setWorkspace]);
  return null;
}
