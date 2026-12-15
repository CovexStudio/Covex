// Contract groups: several compiled contracts that share one covenant id and hand coins to
// each other (docs-drafts/CHESS_DESIGN.md, section 6). Studio groundwork, not mounted on any
// route yet. Neutral: nothing here names a game, a market or a template. A group is whatever
// the builder compiled.
//
// A member is one compiled contract. Its redeem is template prefix + state + template suffix
// (pinned silverc 1548bbdd442ae3bc writes the state between 0x6b and 0x6c), so a coin is
// matched to its member by prefix and suffix, whatever state it carries.
// Every entry of every member becomes one button (owner rule). `next` lists the member roles
// an entry may create; Build's next_output plan (B7) decides the real output.
// Limits are protocol limits, shown as warnings, never caps. Nothing here signs, fetches,
// builds a transaction or sends KAS.
import { defaultEntryButtonText } from './entryArgs.js';

export const GROUP_LIMITS = Object.freeze({
  backendRedeemCap: 19966, // Covex prepare-deploy cap today (R1-G5)
  scriptElementLimit: 1000000, // one script element after Toccata (R1-G4)
  scriptStateBudget: 307200, // script plus state (lib/scriptMass.js)
  blockMass: 500000,
});

const HEX = /^(?:[0-9a-f]{2})*$/;
const ROLE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

function cleanHex(value) {
  return String(value || '').trim().toLowerCase().replace(/^0x/, '');
}

function cleanEntry(raw) {
  const name = String(raw?.name || '').trim();
  const args = (Array.isArray(raw?.args) ? raw.args : (Array.isArray(raw?.inputs) ? raw.inputs : []))
    .map((a) => ({ name: String(a?.name || '').trim(), type: String(a?.type || a?.kind || '').trim() }))
    .filter((a) => a.name);
  const next = (Array.isArray(raw?.next) ? raw.next : []).map((r) => String(r || '').trim()).filter(Boolean);
  return {
    name,
    args,
    next,
    // Who may press it, as the script says: 'any' (no signature), 'state-key' (a key held in
    // state), or '' when unknown. Shown, never enforced here.
    signer: String(raw?.signer || '').trim(),
    // Inputs and outputs this entry needs. More than one input waits on B5/B6.
    inputs: [raw?.inputs_count, raw?.inputCount, raw?.inputs].find(Number.isInteger) ?? 1,
    outputs: [raw?.outputs_count, raw?.outputCount, raw?.outputs].find(Number.isInteger) ?? 1,
  };
}

/** A builder's group description to the stored shape. Unknown keys are dropped. */
export function normalizeGroup(raw = {}) {
  const members = (Array.isArray(raw.members) ? raw.members : []).map((m) => ({
    role: String(m?.role || '').trim(),
    label: String(m?.label || m?.role || '').trim(),
    redeemHex: cleanHex(m?.redeemHex || m?.redeem_hex),
    prefixHex: cleanHex(m?.prefixHex || m?.prefix_hex),
    suffixHex: cleanHex(m?.suffixHex || m?.suffix_hex),
    stateFields: (Array.isArray(m?.stateFields) ? m.stateFields : [])
      .map((f) => ({ name: String(f?.name || '').trim(), type: String(f?.type || '').trim() }))
      .filter((f) => f.name),
    entries: (Array.isArray(m?.entries) ? m.entries : []).map(cleanEntry).filter((e) => e.name),
  }));
  return {
    covenantId: cleanHex(raw.covenantId || raw.covenant_id),
    start: String(raw.start || members[0]?.role || '').trim(),
    members,
  };
}

function redeemBytes(member) {
  if (member.redeemHex) return member.redeemHex.length / 2;
  return (member.prefixHex.length + member.suffixHex.length) / 2;
}

/**
 * Checks a group. Errors stop Studio from offering it; warnings are shown beside it.
 * Returns { ok, errors, warnings } with plain sentences (no dashes).
 */
export function validateGroup(input) {
  const group = normalizeGroup(input);
  const errors = [];
  const warnings = [];
  if (!group.members.length) errors.push('A group needs at least one compiled contract.');
  const roles = new Set();
  for (const m of group.members) {
    if (!ROLE.test(m.role)) errors.push(`The role "${m.role}" needs letters, digits, _ or - and must start with a letter.`);
    if (roles.has(m.role)) errors.push(`The role "${m.role}" is used twice.`);
    roles.add(m.role);
    for (const field of ['redeemHex', 'prefixHex', 'suffixHex']) {
      if (!HEX.test(m[field])) errors.push(`${m.role}: ${field} is not even length hex.`);
    }
    if (!m.redeemHex && !m.prefixHex && !m.suffixHex) errors.push(`${m.role}: add the compiled redeem or its template prefix and suffix.`);
    if (!m.entries.length) warnings.push(`${m.role} has no entries, so it has no buttons.`);
    const names = new Set();
    for (const e of m.entries) {
      if (names.has(e.name)) errors.push(`${m.role}: the entry "${e.name}" is listed twice.`);
      names.add(e.name);
      if (e.inputs > 1) warnings.push(`${m.role}.${e.name} spends ${e.inputs} inputs. Covex sends one input per request until multi input spends are live (B5, B6).`);
      if (e.outputs > 1) warnings.push(`${m.role}.${e.name} binds ${e.outputs} outputs. Several bound outputs wait on R1-G3.`);
    }
    const size = redeemBytes(m);
    if (size > GROUP_LIMITS.scriptElementLimit) warnings.push(`${m.role} is ${size} bytes, over the ${GROUP_LIMITS.scriptElementLimit} byte script element limit.`);
    else if (size > GROUP_LIMITS.backendRedeemCap) warnings.push(`${m.role} is ${size} bytes, over the ${GROUP_LIMITS.backendRedeemCap} bytes Covex prepares today.`);
    if (size > GROUP_LIMITS.scriptStateBudget) warnings.push(`${m.role} is over the ${GROUP_LIMITS.scriptStateBudget} byte script and state budget.`);
  }
  for (const m of group.members) {
    for (const e of m.entries) {
      for (const r of e.next) {
        if (!roles.has(r)) errors.push(`${m.role}.${e.name} hands coins to "${r}", which is not in this group.`);
      }
    }
  }
  if (group.members.length && !roles.has(group.start)) errors.push(`The first contract "${group.start}" is not in this group.`);
  if (!group.covenantId) warnings.push('The covenant id comes from the deploy (R1-G9). Until then the group is a draft.');
  else if (!/^[0-9a-f]{64}$/.test(group.covenantId)) errors.push('The covenant id must be 64 hex characters.');
  const unreachable = group.members.map((m) => m.role).filter((r) => roles.has(group.start) && !reachableRoles(group).has(r));
  for (const r of unreachable) warnings.push(`${r} cannot be reached from ${group.start}.`);
  return { ok: errors.length === 0, errors, warnings };
}

/** Every handover in the group as { from, entry, to }. */
export function transitions(group) {
  const out = [];
  for (const m of group.members) {
    for (const e of m.entries) {
      for (const to of e.next) out.push({ from: m.role, entry: e.name, to });
    }
  }
  return out;
}

/** Roles reachable from `start` (default group.start) through entry handovers. */
export function reachableRoles(group, start = group.start) {
  const seen = new Set();
  const queue = [start];
  const edges = transitions(group);
  while (queue.length) {
    const role = queue.shift();
    if (seen.has(role) || !group.members.some((m) => m.role === role)) continue;
    seen.add(role);
    for (const t of edges) if (t.from === role && !seen.has(t.to)) queue.push(t.to);
  }
  return seen;
}

/**
 * Which member a coin's redeem belongs to, and the state bytes it carries.
 * Exact redeem first, then template prefix + state + suffix. Returns null when none match.
 */
export function memberForRedeem(group, redeemHex) {
  const hex = cleanHex(redeemHex);
  if (!hex || !HEX.test(hex)) return null;
  for (const m of group.members) {
    if (m.redeemHex && m.redeemHex === hex) return { member: m, stateHex: '' };
  }
  let best = null;
  for (const m of group.members) {
    if (!m.prefixHex && !m.suffixHex) continue;
    if (!hex.startsWith(m.prefixHex) || !hex.endsWith(m.suffixHex)) continue;
    if (hex.length < m.prefixHex.length + m.suffixHex.length) continue;
    const span = m.prefixHex.length + m.suffixHex.length;
    if (!best || span > best.span) {
      best = { member: m, stateHex: hex.slice(m.prefixHex.length, hex.length - m.suffixHex.length), span };
    }
  }
  return best ? { member: best.member, stateHex: best.stateHex } : null;
}

/**
 * One button per entry of a member. `ready` says whether Covex can send that entry today;
 * when it cannot, `reason` names the blocker so the button shows it instead of acting.
 */
export function entryButtons(group, role, { ready = () => ({ ok: false, reason: '' }) } = {}) {
  const m = group.members.find((x) => x.role === role);
  if (!m) return [];
  return m.entries.map((e) => {
    const state = ready(m, e) || { ok: false, reason: '' };
    return {
      id: `${m.role}.${e.name}`,
      role: m.role,
      entry: e.name,
      label: defaultEntryButtonText(e.name),
      args: e.args,
      next: e.next,
      signer: e.signer,
      ready: Boolean(state.ok),
      reason: state.ok ? '' : String(state.reason || 'Covex cannot send this entry yet.'),
    };
  });
}

/** Default readiness today: multi input and multi output entries wait on Build. */
export function entryReadyToday(member, entry) {
  if (entry.inputs > 1) return { ok: false, reason: 'Needs several inputs in one request (B5, B6).' };
  if (entry.outputs > 1) return { ok: false, reason: 'Needs several bound outputs (R1-G3).' };
  if (entry.next.length) return { ok: false, reason: 'Needs the next output plan for a successor contract (B7).' };
  return { ok: false, reason: 'Needs the unlock script and prepare spend for compiled entries (R1-G1, L1-G2).' };
}
