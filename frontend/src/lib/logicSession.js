import { localApplication } from './studioBundle.js';
import { importProject } from './logicProject.js';
import { logicalWorkspaceId, readLogicWorkspace } from './logicWorkspace.js';

export function logicStore(network, id='') {
  return 'covex.logic.v1.'+network+(id?'.'+id:'');
}

// The immutable workspace ID commits to the source network and base bytes.
// A snapshot is an explicit user edit scoped to that ID, never a replacement
// for the original source or authority to access a funded project.
export function openLogicSession(query,network,storage) {
  const ids=query.getAll('workspace');
  if (query.has('project')) {
    if (ids.length || query.getAll('project').length !== 1) return {error:'Choose a single project from Studio.'};
    try {
      const current = localApplication(network,query.get('project'),storage);
      return { workspace:'', project:current.project };
    } catch (e) { return {error:e.message}; }
  }
  if (!ids.length) {
    if (!query.has('start')) {
      try {
        const saved=(storage || sessionStorage).getItem(logicStore(network));
        if (saved) return {workspace:'',project:importProject(saved,network),notice:'Restored your saved project in this tab.'};
      } catch {
        return {workspace:'',notice:'Your saved project could not be verified. Showing a separate sample.'};
      }
    }
    return {workspace:''};
  }
  const workspace=ids.length===1 && logicalWorkspaceId(ids[0]);
  const original=workspace && readLogicWorkspace(workspace,network,storage);
  if (!original) return {error:'This script copy is unavailable in this tab or network. Return to Build and open the current compiled script again.'};
  const key=logicStore(network,workspace);
  try {
    const saved=(storage || sessionStorage).getItem(key);
    if (saved) return {workspace,original,project:importProject(saved,network),notice:'Restored your saved copy in this tab. The compiled original is unchanged.'};
  } catch {
    return {workspace,original,project:original,notice:'The saved copy could not be verified. Showing the original compiled bytes.'};
  }
  return {workspace,original,project:original};
}
