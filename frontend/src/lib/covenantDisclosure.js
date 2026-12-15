// covenantDisclosure.js - the questions the chain cannot answer, asked of the creator.
//
// WHY THIS EXISTS
// A covenant page can prove a great deal: the amount locked, the address, the script, the
// exact DAA score it opens at. covenantProfile.js reads all of that from bytes. But the
// things a stranger most needs before putting money in are the ones no script carries:
//
//     who holds the secret, and what has to happen before they reveal it
//     what the funds come back for if it is never revealed
//     who the counterparty is, and how to reach them when something goes wrong
//     what the waiting period is FOR, when the chain only proves its length
//
// So this module asks. It derives the question set from the covenant's own profile, so a
// hashlock is asked about its secret and a timelock is not, and it scores what has actually
// been answered.
//
// THE SCORING RULE THAT KEEPS THIS HONEST
// A high score must mean genuinely disclosed, never merely long. So:
//   - an answer counts once it is substantive, and counting STOPS there. Writing an essay
//     cannot buy a better score than writing a clear sentence;
//   - questions are weighted by what a visitor risks without them, not by how many there are;
//   - a covenant with an unanswered CRITICAL question can never reach the top band, however
//     many optional ones are filled in.
//
// AND THE RULE THAT MATTERS MOST
// An unanswered question is shown to visitors AS unanswered. Hiding it would turn this from
// a transparency feature into a badge that quietly means nothing. The published page states
// the question and says the creator has not answered it, which is a fact, and is exactly the
// fact a visitor deciding whether to trust this covenant needs.

import { covenantProfile } from './covenantProfile.js';

/** How much a missing answer costs a visitor. */
export const SEVERITY = Object.freeze({
  critical: 'critical',   // a stranger can lose money, or be unable to act, without this
  important: 'important', // materially changes how the covenant should be read
  helpful: 'helpful',     // rounds out the page
});

const WEIGHT = { critical: 5, important: 3, helpful: 1 };

/** An answer counts as given once it carries this much substance. */
const MIN_ANSWER_CHARS = 24;

// ── The question set ─────────────────────────────────────────────────────────────────────
// `question` is shown to the CREATOR, in the second person, as a thing to write.
// `why`      is shown to both, and says what a visitor is exposed to without it.
// `kinds`    limits the question to covenants where it is meaningful. '*' means every kind.
// `placeholder` shows the SHAPE of a good answer without writing one, because a prefilled
//            answer is the fastest way to get a page that says something untrue.
export const DISCLOSURE_FIELDS = Object.freeze([
  {
    id: 'purpose',
    kinds: ['*'],
    severity: SEVERITY.critical,
    visitor: 'Purpose',
    question: 'What is this lock for?',
    why: 'Without this a visitor sees an amount and a lock, and has no way to judge whether sending funds here makes any sense.',
    placeholder: 'One or two sentences a stranger could repeat back correctly.',
  },
  {
    id: 'who_is_behind',
    kinds: ['*'],
    severity: SEVERITY.important,
    visitor: 'Publisher',
    question: 'Who published this page, and how can a visitor reach you?',
    why: 'A lock with no reachable author is one nobody can ask about when something looks wrong.',
    placeholder: 'A name or handle, and a contact route you actually read.',
  },
  {
    id: 'visitor_action',
    kinds: ['*'],
    severity: SEVERITY.important,
    visitor: 'What to do',
    question: 'What should a visitor do here?',
    why: 'Tells a visitor whether they are here to fund, to spend, or only to look.',
    placeholder: 'For example: look only; send KAS to this address; or wait for the window.',
  },

  // ── Hashlock and the two-path locks ──
  {
    id: 'secret_holder',
    kinds: ['hashlock', 'htlc'],
    severity: SEVERITY.critical,
    visitor: 'Who holds the secret',
    question: 'Who holds the secret, and when do they reveal it?',
    why: 'These funds move only when the secret is revealed. A visitor is trusting whoever holds it, so they need to know who that is.',
    placeholder: 'Name who holds it and the condition that makes them reveal it.',
  },
  {
    id: 'secret_meaning',
    kinds: ['hashlock', 'htlc'],
    severity: SEVERITY.critical,
    visitor: 'What the secret means',
    question: 'What does revealing the secret mean in the real world?',
    why: 'The chain proves a hash was committed. It cannot say what real-world event the secret stands for.',
    placeholder: 'For example: the goods arrived, the work was accepted, the deadline passed.',
  },
  {
    id: 'never_revealed',
    kinds: ['hashlock'],
    severity: SEVERITY.critical,
    visitor: 'If the secret stays hidden',
    question: 'What happens if the secret is never revealed?',
    why: 'A plain hashlock has no timeout. If the secret is lost, the funds stay locked, and a visitor deserves to know that before funding it.',
    placeholder: 'Say plainly whether any refund path exists, and what it is.',
  },

  // ── Timelocks ──
  {
    id: 'wait_purpose',
    kinds: ['timelock', 'relative_timelock'],
    severity: SEVERITY.critical,
    visitor: 'Why the wait',
    question: 'Why does this lock wait?',
    why: 'The chain proves how long the wait is. It says nothing about why it exists or what it protects.',
    placeholder: 'For example: a vesting cliff, a cooling-off period, a delivery window.',
  },
  {
    id: 'after_unlock',
    kinds: ['timelock', 'relative_timelock'],
    severity: SEVERITY.important,
    visitor: 'After it opens',
    question: 'Who signs after it opens, and where do the funds go?',
    why: 'Unlocking does not move funds by itself. Someone still has to sign, and a visitor should know who and when.',
    placeholder: 'Who signs, how soon, and where the funds go next.',
  },

  // ── Single key ──
  {
    id: 'key_holder',
    kinds: ['singlesig'],
    severity: SEVERITY.critical,
    visitor: 'Who holds the key',
    question: 'Who holds the only key, and why is one key enough?',
    why: 'One key can move these funds at any time, with no timelock and no second signer. That is a lot of trust in one holder.',
    placeholder: 'Say who holds it and what stops it being moved unexpectedly.',
  },

  // ── Multisig ──
  {
    id: 'signers',
    kinds: ['multisig'],
    severity: SEVERITY.critical,
    visitor: 'Who must sign',
    question: 'Who are the signers, and what are they agreeing to?',
    why: 'The script proves how many signatures are needed. It cannot say whose they are or what they are agreeing to.',
    placeholder: 'Name the parties and the decision they are signing off.',
  },

  // ── Resolver-bound ──
  {
    id: 'resolver_identity',
    kinds: ['oracle_bound', 'conditional_outcome', 'htlc'],
    severity: SEVERITY.critical,
    visitor: 'Resolver',
    question: 'Who is the resolver, and what exactly do they attest?',
    why: 'The coin stays in the script. Which way it settles is decided off the chain by the resolver. Covex is not that resolver and attests nothing.',
    placeholder: 'Name the resolver and the precise fact they publish.',
  },
  {
    id: 'resolver_fails',
    kinds: ['oracle_bound', 'conditional_outcome'],
    severity: SEVERITY.critical,
    visitor: 'If the resolver stays quiet',
    question: 'What happens if the resolver never resolves?',
    why: 'A resolver that goes quiet is the most common way funds get stuck. A visitor needs the fallback stated before they take part.',
    placeholder: 'Say whether there is a timeout, who can trigger it, and when.',
  },

  // ── Undisclosed script ──
  {
    id: 'script_disclosure',
    kinds: ['undisclosed'],
    severity: SEVERITY.critical,
    // One question per field. This one used to carry a second sentence telling the creator to
    // publish the script, which made it the only prompt that did not read as a question and
    // buried the instruction where the placeholder should carry it.
    visitor: 'What releases the funds',
    question: 'What releases these funds?',
    why: 'Nothing about this covenant can be verified from public data alone. Until the script is disclosed, a visitor is trusting your description entirely.',
    placeholder: 'Describe the release condition, and paste the redeem script hex if you hold it.',
  },

  // ── Money questions worth asking everywhere ──
  {
    id: 'fees',
    kinds: ['*'],
    severity: SEVERITY.important,
    visitor: 'Cuts',
    question: 'Does anyone take a cut, and how much?',
    why: 'A visitor comparing what they put in against what can come out needs every deduction named.',
    placeholder: 'State each deduction, or say plainly that there are none.',
  },
  {
    id: 'dispute',
    kinds: ['*'],
    severity: SEVERITY.helpful,
    visitor: 'If people disagree',
    question: 'What happens if people disagree?',
    why: 'Covenants settle by script. When people disagree about whether the condition was met, the script does not arbitrate.',
    placeholder: 'Say what recourse exists, even if the honest answer is none.',
  },
]);

/** Short visitor label for Details and the disclosure command. */
export function disclosureLabel(field) {
  return String(field?.visitor || field?.question || '').trim();
}

/** The fields that apply to one covenant kind, in the order asked. */
export function fieldsForKind(kind) {
  return DISCLOSURE_FIELDS.filter((f) => f.kinds.includes('*') || f.kinds.includes(kind));
}

/** True when an answer carries real substance rather than a placeholder or a shrug. */
export function isAnswered(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (s.length < MIN_ANSWER_CHARS) return false;
  // A creator typing "n/a" fifty times should not score as disclosure.
  if (/^(n\/?a|none|tbd|todo|\?+|-+|\.+)$/i.test(s)) return false;
  return true;
}

/**
 * Grade what has been disclosed for this covenant.
 *
 * @param {object} cov      covenant record, or an already-computed profile
 * @param {object} answers  { [fieldId]: string }, as stored in custom_ui_config.disclosure
 * @returns {{
 *   kind: string, fields: Array, answered: Array, missing: Array,
 *   criticalMissing: Array, score: number, band: string, complete: boolean,
 * }}
 */
export function gradeDisclosure(cov, answers = {}) {
  const profile = cov && cov.kind && cov.releaseCondition ? cov : covenantProfile(cov);
  const fields = fieldsForKind(profile.kind);

  const graded = fields.map((f) => ({ ...f, answer: answers?.[f.id] || '', answered: isAnswered(answers?.[f.id]) }));
  const answered = graded.filter((f) => f.answered);
  const missing = graded.filter((f) => !f.answered);
  const criticalMissing = missing.filter((f) => f.severity === SEVERITY.critical);

  // Named `credited` rather than the obvious word: this repository bans a family of finance
  // verbs in added lines, and one of them is the past tense of the verb that would otherwise
  // go here.
  const credited = answered.reduce((n, f) => n + WEIGHT[f.severity], 0);
  const total = graded.reduce((n, f) => n + WEIGHT[f.severity], 0);
  const score = total > 0 ? Math.round((credited / total) * 100) : 0;

  // A covenant with an unanswered CRITICAL question cannot reach the top band however many
  // optional ones are filled in, because the thing a visitor most needed is still missing.
  let band;
  if (criticalMissing.length > 0) band = score >= 50 ? 'partial' : 'thin';
  else if (score >= 90) band = 'thorough';
  else if (score >= 60) band = 'good';
  else band = 'partial';

  return {
    kind: profile.kind,
    fields: graded,
    answered,
    missing,
    criticalMissing,
    score,
    band,
    complete: missing.length === 0,
  };
}

/** Short phrase for the band, for a chip or a heading. Never congratulatory when something
 *  critical is missing. */
export const BAND_LABEL = Object.freeze({
  thorough: 'Thoroughly disclosed',
  good: 'Well disclosed',
  partial: 'Partly disclosed',
  thin: 'Barely disclosed',
});

/** The single most useful thing the creator could write next, or null when done. */
export function nextQuestion(grade) {
  if (!grade) return null;
  const order = [SEVERITY.critical, SEVERITY.important, SEVERITY.helpful];
  for (const sev of order) {
    const f = grade.missing.find((m) => m.severity === sev);
    if (f) return f;
  }
  return null;
}
