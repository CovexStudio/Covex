import { Link } from 'react-router-dom';
import { buildChecklist } from '../lib/buildSteps.js';
import { listClaimSites } from '../lib/claimSite.js';
import { readHandoff } from '../lib/claim/publishHandoff.js';

// Internal stages retain deep-link and review semantics without a numbered wizard.
const STEPS = [
  { id: 'write', label: 'Write', stage: 'script' },
  { id: 'compile', label: 'Compile', stage: 'script' },
  { id: 'fund', label: 'Deploy', stage: 'fund' },
  { id: 'publish', label: 'Studio', stage: 'studio' },
];

function fundedSiteFor(hex) {
  const redeem = String(hex || '').trim().toLowerCase();
  if (!redeem) return null;
  try {
    return listClaimSites().find((row) => row.origin === 'deploy' && String(row.redeemHex || '').toLowerCase() === redeem) || null;
  } catch {
    return null;
  }
}

function bytesOf(result) {
  if (!result) return 0;
  const n = Number(result.bytecode_len);
  if (Number.isFinite(n) && n > 0) return n;
  const hex = result.script_hex || '';
  return typeof hex === 'string' ? Math.floor(hex.length / 2) : 0;
}

function entriesOf(result) {
  if (Array.isArray(result?.entries)) return result.entries.length;
  if (Array.isArray(result?.contract?.entries)) return result.contract.entries.length;
  return 0;
}

/** Pure: where the person stands, which node is lit, and the one line for it. */
export function buildProgressState({ source = '', compiled = null, stage = 'script', fundClosed = false, funded = null, receiverBound = false, handoff = null } = {}) {
  const items = buildChecklist({ source, compiled });
  const byId = Object.fromEntries(items.map((item) => [item.id, item]));
  const result = compiled?.result || null;
  const ok = byId.compile.state === 'done';
  const wrote = byId.write.state === 'done';
  const stale = !!(wrote && compiled?.stale);
  // A refused compile arrives either as a result with success false or, from the
  // editor, as an error with no result. Either one is refused while the source
  // is still the one that was sent.
  const refused = !!(result && result.success === false)
    || !!(!result && compiled?.error && (compiled?.compiledFor == null || compiled.compiledFor === source));
  const isFunded = !!(ok && (funded || handoff));
  // Review is done only when the person moves on to Fund; a clean compile alone leaves it as the step they are on.
  const reached = isFunded ? 3 : ok ? 2 : wrote ? 1 : 0;
  let active = reached;
  if (stage === 'rules') active = 0;
  const done = (index) => index < reached;
  const bytes = bytesOf(result);
  const entries = entriesOf(result);
  let line = '';
  let action = null;
  if (stage === 'rules') {
    line = receiverBound
      ? 'Each rule sets who signs, how much moves, when a path opens, or which bytes must be shown.'
      : 'Pick a rule. It is added to the editor as SilverScript you can change.';
    action = { kind: 'stage', to: 'script', label: 'Back to the editor' };
  } else if (isFunded) {
    line = 'This script matches a deployment saved on this device.';
    action = { kind: 'link', to: handoff ? `/studio/w/${handoff.covenant_id || handoff.script_hash}` : (funded.tx ? `/studio/w/${funded.tx}` : '/studio'), label: 'Open Studio' };
  } else if (stage === 'design') {
    line = ok
      ? 'Shape the page visitors will use: text, look, actions and sections. Then deploy it on Kaspa.'
      : 'Nothing to design yet.';
    action = ok ? { kind: 'stage', to: 'fund', label: 'Next: Deploy on Kaspa' } : { kind: 'stage', to: 'script', label: 'Back to the editor' };
  } else if (stage === 'fund') {
    line = ok
      ? 'Check the amount and spending conditions before approving in your wallet.'
      : 'Compile your covenant first.';
    action = { kind: 'stage', to: 'script', label: 'Back to the editor' };
  } else if (ok) {
    line = `It compiles to ${bytes} ${bytes === 1 ? 'byte' : 'bytes'}${entries ? ` with ${entries} ${entries === 1 ? 'spend path' : 'spend paths'}` : ''}. Check spending paths before funding.`;
    action = null; //  the review card holds the one Deploy on Kaspa button.
  } else if (stale) {
    line = 'Source or values changed. Compile again to review.';
  } else if (refused) {
    line = 'The compile failed. The line and reason are under the editor.';
  } else if (wrote) {
    line = 'Source entered. Compile it.';
  } else {
    line = 'Write SilverScript in the editor, then compile.';
    action = { kind: 'stage', to: 'rules', label: 'Add a rule' };
  }
  return { reached, active, done, line, action, attention: stale || refused, steps: STEPS };
}


export default function BuildProgress({ source, compiled, stage = 'script', fundClosed = false, onStage, fundTick = 0, receiverBound = false, opcode = false, draftIssue = '' }) {
  const hex = compiled?.result?.success && !compiled?.stale ? compiled.result.script_hex : '';
  // fundTick changes after a deploy saves its covenant on this device.
  const funded = fundTick >= 0 ? fundedSiteFor(hex) : null;
  const saved = readHandoff();
  const handoff = hex && saved && String(saved.redeem_hex || '').toLowerCase() === String(hex).toLowerCase() ? saved : null;
  const state = buildProgressState({ source, compiled, stage, fundClosed, funded, receiverBound, handoff });
  // The editor already explains how to start. Show feedback only when there
  // is a result, a problem, or a contextual way back from another panel.
  const quiet = stage === 'script' && state.reached < 2 && !state.attention;
  const action = quiet || draftIssue ? null : state.action;
  let line = quiet ? '' : state.line;
  if (draftIssue) line = 'Check the rule values before compiling.';
  if (opcode && stage === 'script' && state.reached === 2) {
    line = 'Assembled locally. Check the spending conditions in the engine.';
  }
  return (
    <div className="build-feedback relative z-10" data-testid="build-progress"
      data-active={STEPS[state.active].id} data-reached={state.reached}
      data-attention={Boolean(state.attention || draftIssue)}>
      <p role="status">{line}</p>
      {action?.kind === 'stage' && (
        <button type="button" onClick={() => onStage?.(action.to)}>{action.label}</button>
      )}
      {action?.kind === 'link' && <Link to={action.to}>{action.label}</Link>}
    </div>
  );
}
