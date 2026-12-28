import { useContext } from 'react';
import DetailsSheet from './DetailsSheet.jsx';
import { DetailsPlacement } from './detailsState.js';

// Focus mode moves the same button to a reserved track in the visible toolbar.
// Restore the normal header slot as soon as the focused toolbar unmounts.
export function WorkspaceSlot() {
  const {setWorkspace} = useContext(DetailsPlacement) || {};
  return setWorkspace ? <div ref={setWorkspace} className="cx-workspace-slot" /> : null;
}

export function WorkspaceDetails({title,name,fields,children}) {
  return <DetailsSheet icon>
    <article className="cxd-reference">
      <h3>{title}</h3>
      {name && <p><bdi>{name}</bdi></p>}
      <dl>{fields.map(([label,value]) => <div key={label}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}</dl>
      <p>{children}</p>
    </article>
  </DetailsSheet>;
}
