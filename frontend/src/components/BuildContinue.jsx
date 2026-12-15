// Build to Deploy (owner t237). Build is the one place to write and compile. Once the source
// compiles, this hands the source, its constructor values and the contract name to Deploy,
// which opens at Coins. When Deploy sent a stored contract here to edit, it goes back into
// that event instead.
import { useNavigate } from 'react-router-dom';
import { saveDeployDraft, readBuildEdit, deployPathOf } from '../lib/claim/publishHandoff.js';
import { artifactFrom } from '../lib/platform/myCovenants.js';

/** The contract name: from the compile result, else from the source. */
export function contractName(result, source) {
  const c = result?.contract;
  if (typeof c === 'string') return c;
  if (c && typeof c.name === 'string') return c.name;
  return (String(source || '').match(/\bcontract\s+([A-Za-z_][A-Za-z0-9_]*)/) || [])[1] || '';
}

export function saveForDeploy(result, source) {
  const edit = readBuildEdit();
  const contract = contractName(result, source) || edit?.contract || '';
  saveDeployDraft({ source, constructorArgs: result.constructor_args || [], contract, edit, artifact: artifactFrom(result, contract) });
  return deployPathOf(edit);
}

export default function BuildContinue({ compiled, source, onDeploy }) {
  const navigate = useNavigate();
  const result = compiled?.result;
  if (!result?.success || compiled?.stale) return null;
  const edit = readBuildEdit();
  // grokbot3 CS-30 R2: outside an event edit the review card holds the one Deploy on Kaspa button.
  if (!edit) return null;
  const go = () => {
    const path = saveForDeploy(result, source);
    if (!edit && onDeploy) { onDeploy(); return; }
    navigate(path);
  };
  return (
    <div className="build-continue" data-testid="build-continue">
      <p className="build-continue-line">{edit ? `It compiles. Take it back to ${edit.contract || 'the contract'} in your event.` : 'It compiles. Next, put it on Kaspa with its first coin.'}</p>
      <button type="button" className="cs-btn" onClick={go}>{edit ? 'Back to your event' : 'Deploy on Kaspa'}</button>
    </div>
  );
}
