// flag.js - the switch for the renewal prompt. ON unless a build turns it off.
//
// The renewal prompt ships ON (owner decision, accounts phase 4): a customer whose window is
// ending and is never told finds out by noticing their covenant slipped down a list. So the
// default here is the opposite of lib/composer/flag.js: the prompt renders unless the build
// says, in one of two plain spellings, that it must not.
//
// Only '0' and 'false' turn it off. Absent, empty or any other value reads as ON, so a build
// that forgot the variable ships the prompt and a build that typed ' 0 ' still turns it off. A
// garbage value does NOT turn it off: this is the placement kill-switch's rule
// (backend/src/placement.rs), where a feature whose absence is itself a defect must not be
// disabled by a typo.
//
// WHAT THIS FLAG DOES NOT GATE. The renewal paragraph in the terms (pages/Terms.jsx) ships
// unconditionally: the terms describe what the Service MAY do, and the mechanism, the setting
// and the signed control are in the tree whether or not this build shows the prompt. A prompt
// with no terms behind it would be wrong; terms describing a prompt a build has turned off are
// merely complete.
//
// Nothing here charges anyone: a renewal is a prompt the person answers in their own wallet.
//
// Dependency-free on purpose, like its sibling: it is imported into eager pages.

/**
 * Is the renewal prompt enabled in THIS build? Default ON. Turn it off with the Vite env
 * `VITE_COVEX_RENEWAL_PROMPT=0` (or `false`) at build time; nothing else turns it off.
 */
export function renewalPromptEnabled() {
  try {
    const v = import.meta?.env?.VITE_COVEX_RENEWAL_PROMPT;
    if (v === false) return false;
    const s = String(v ?? '').trim().toLowerCase();
    return !(s === '0' || s === 'false');
  } catch {
    return true;
  }
}
