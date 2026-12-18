import { Link, useNavigate } from 'react-router-dom';
import { saveForDeploy } from './BuildContinue.jsx';
import { buildChecklist } from '../lib/buildSteps.js';
import { listClaimSites } from '../lib/claimSite.js';
import { claimPathOf, readHandoff } from '../lib/claim/publishHandoff.js';
import HexStepTrack from './HexStepTrack.jsx';
import './buildProgress.css';

// 2026-11-23: the Build progress line. One thin
// Kaspa-teal path that fills as you advance, five quiet labels, and one human
// line for the step you are on. It replaces the five-row checklist and the
// 1 Script, 2 Add a rule, 3 Fund stepper, so the page has one sense of where
// you are. Colours sit in style where the site theme would repaint a class.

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
  const stale = !!(result && result.success && compiled?.stale);
  // A refused compile arrives either as a result with success false or, from the
  // editor, as an error with no result. Either one is refused while the source
  // is still the one that was sent.
  const refused = !!(result && result.success === false)
    || !!(!result && compiled?.error && (compiled?.compiledFor == null || compiled.compiledFor === source));
  const wrote = byId.write.state === 'done';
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
    line = 'It is on Kaspa. Build its interface in Studio.';
    action = { kind: 'link', to: handoff ? `/studio/w/${handoff.covenant_id || handoff.script_hash}` : (funded.tx ? `/studio/w/${funded.tx}` : '/studio'), label: 'Open Studio' };
  } else if (stage === 'design') {
    line = ok
      ? 'Shape the page visitors will use: text, look, actions and sections. Then deploy it on Kaspa.'
      : 'Nothing to design yet.';
    action = ok ? { kind: 'stage', to: 'fund', label: 'Next: Deploy on Kaspa' } : { kind: 'stage', to: 'script', label: 'Back to the editor' };
  } else if (stage === 'fund') {
    line = ok
      ? 'Choose an amount and approve it in your wallet. The coin is then locked by this script.'
      : 'Compile your covenant first.';
    action = { kind: 'stage', to: 'script', label: 'Back to the editor' };
  } else if (ok) {
    line = `It compiles to ${bytes} ${bytes === 1 ? 'byte' : 'bytes'}${entries ? ` with ${entries} ${entries === 1 ? 'spend path' : 'spend paths'}` : ''}. Check spending paths before funding.`;
    action = null; //  the review card holds the one Deploy on Kaspa button.
  } else if (stale) {
    line = 'Source or values changed. Compile again before funding.';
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


export default function BuildProgress({ source, compiled, stage = 'script', fundClosed = false, onStage, fundTick = 0, receiverBound = false, argent = false, opcode = false, draftIssue = '' }) {
  const hex = compiled?.result?.success && !compiled?.stale ? compiled.result.script_hex : '';
  // fundTick changes after a deploy saves its covenant on this device.
  const funded = fundTick >= 0 ? fundedSiteFor(hex) : null;
  const saved = readHandoff();
  const handoff = hex && saved && String(saved.redeem_hex || '').toLowerCase() === String(hex).toLowerCase() ? saved : null;
  const state = buildProgressState({ source, compiled, stage, fundClosed, funded, receiverBound, handoff });
  // On the Argent side there are no rules, and the editor holds Argent until it is compiled.
  if (argent && state.line === 'Write SilverScript in the editor, then compile.') {
    state.line = 'Write Argent in the editor, then compile.';
    state.action = null;
  }
  if (stage === 'script' && !state.attention && !state.reached) {
    state.line = argent ? 'Write Argent to generate SilverScript.' : opcode
      ? 'Enter instructions or paste a redeem script.' : 'Write your own rules or';
    if (opcode) state.action = null;
  }
  if (draftIssue) {
    state.attention = true;
    state.line = 'Check the rule values before compiling.';
  } else if (stage === 'script' && !state.attention && state.reached === 1) {
    state.line = 'Review the source and any required values.';
  }
  const action = state.action;
  const navigate = useNavigate();
  return (
    <HexStepTrack
      steps={STEPS.map((step) => ({
        ...step,
        checkTestId: `build-check-${step.id}`,
      }))}
      active={state.active}
      reached={state.reached}
      attention={!!state.attention}
      label="Build progress"
      testId="build-progress"
      dataReached={state.reached}
      dataActive={STEPS[state.active].id}
      className="build-progress relative z-10 mt-6 sm:mt-8"
      renderControl={({ step, index, isDone, isActive, inner, cls }) => {
        const testStage = step.id === 'write' ? 'script' : step.id === 'fund' ? 'fund' : null;
        if (step.stage === 'studio') {
          return state.reached >= 3 && action?.kind === 'link'
            ? <Link to={action.to} className={cls} aria-current={isActive ? 'step' : undefined}>{inner}</Link>
            : <span className={cls} aria-disabled="true">{inner}</span>;
        }
        return (
          <button
            type="button"
            className={cls}
            aria-current={isActive ? 'step' : undefined}
            disabled={step.stage === 'fund' && state.reached < 2}
            title={step.stage === 'fund' && state.reached < 2 ? 'Compile your covenant before reviewing deployment.' : undefined}
            aria-controls={step.stage === 'fund' ? 'build-fund' : 'build-editor'}
            data-testid={testStage ? `build-step-${testStage}` : undefined}
            onClick={() => onStage?.(step.stage, step.id)}
          >
            {inner}
          </button>
        );
      }}
    >
      <div className="build-progress-say" aria-live="polite">
        <p key={state.line} className="build-progress-line">{state.line}
          {action?.kind === 'stage' ? (
            <>
              {' '}
              <button
                type="button"
                data-testid={action.to === 'rules' ? 'build-step-rules' : undefined}
                onClick={() => onStage?.(action.to)}
                className="build-progress-act"
              >
                {action.to === 'rules' ? 'browse the library' : action.label}
              </button>
            </>
          ) : action?.kind === 'deploy' ? (
            <>
              {' '}
              <button type="button" data-testid="build-progress-deploy" onClick={() => { saveForDeploy(compiled.result, source); if (onStage) onStage('fund'); else navigate('/sandbox?step=fund'); }} className="build-progress-act">{action.label}</button>
            </>
          ) : action?.kind === 'link' ? (
            <>
              {' '}
              <Link to={action.to} className="build-progress-act">{action.label}</Link>
            </>
          ) : null}
        </p>
      </div>
    </HexStepTrack>
  );
}
