// covenantActionPayload.test.js
//
// THE FRONTEND SECURITY PROPERTY THE PRODUCT CLAIMS IN NINE PLACES, WITH A GATE UNDER IT.
//
// README.md, pages/About.jsx and pages/CovenantStudio.jsx all promise the same thing in
// different words: a creator-placed button never carries a spend DESTINATION. The button
// posts a typed INTENT; the covenant page derives the real address and scriptHash from the
// indexed covenant record. Structurally that has always held, because lib/puckConfig.jsx's
// ctaClick posts exactly four keys and nothing else. What did not exist was a test, so an
// edit that slipped an address-shaped field into that payload would have shipped green and
// falsified every one of those claims at once. That is the gap this file closes.
//
// WHY THE KEY SET AND NOT A SNAPSHOT
// A snapshot string passes the moment somebody re-records it, which is the normal reflex
// when a test goes red. The assertion here is SET EQUALITY on the payload keys, so adding
// any field at all fails and the failure names the extra key. Widening the permitted set is
// then a deliberate, reviewable edit to the list below rather than a snapshot refresh.
//
// HOW THE HANDLERS ARE REACHED
// ctaClick is module-private, which is correct: nothing outside puckConfig should be able to
// mint one. So this file does not import it and does not ask for it to be exported. It
// renders EVERY block in the catalog with that block's own defaultProps, walks the returned
// React element tree for every onClick it can find, and invokes all of them against a
// stubbed window.parent.postMessage. A new block with a new CTA is therefore covered on the
// day it is added, with nobody needing to remember this file exists.
//
// WATCHED FAIL, NOT ASSUMED. Planting `address: 'kaspa:qqxyz'` in the ctaClick payload of
// lib/puckConfig.jsx takes three of these seven tests red at once, verbatim:
//
//   x every CTA in the catalog posts exactly the permitted keys, and nothing else
//   AssertionError: the COVENANT_ACTION payload posted by handler 1 of 6 (block HeroImage)
//   carries keys the creator-configured button is not allowed to send. A spend destination
//   is ALWAYS derived server-side from the indexed covenant record, never from the button
//   the creator configured.: expected [ 'action', 'address', ...(3) ] to deeply equal
//   [ 'action', 'amountKas', ...(2) ]
//     [ "action", + "address", "amountKas", "outcome", "type" ]
//   x no key anywhere in a posted payload is address shaped
//   AssertionError: block HeroImage posts an address shaped field; the destination is
//   derived server-side: expected [ 'address' ] to deeply equal []
//   x no value anywhere in a posted payload looks like an address, a script hash or a key
//   AssertionError: block HeroImage posts "kaspa:qqxyz", which is shaped like a destination
//
// Reverting the plant returns the file to 7 passed. A test nobody has watched fail is not a
// test, so if you change what this grades, break it again and watch it again.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { puckConfig } from '../puckConfig.jsx';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../..');
const read = (rel) => readFileSync(resolve(SRC, rel), 'utf8');

// ---------------------------------------------------------------------------
// The contract.
// ---------------------------------------------------------------------------

/** Every key a creator-placed CTA may put on the wire, and there are no others. `type`
 *  routes the message, `action` and `outcome` are enum-ish intent words the page validates,
 *  `amountKas` is a SUGGESTED display amount that the page range-checks. None of them can
 *  name a place for value to go. */
const ALLOWED_KEYS = ['action', 'amountKas', 'outcome', 'type'];

/** A key name that could plausibly carry a destination. This is belt and braces beside the
 *  set equality above: set equality is what actually fails first, and this names WHY it
 *  matters when it does. Every permitted key is asserted clean against it below, so the
 *  pattern cannot be quietly loosened until it matches nothing. */
const ADDRESS_SHAPED_KEY = /addr|dest|recipient|payee|payto|payout|refund|change|script|utxo|pubkey|treasury|wallet/i;

/** A value that looks like somewhere value could be sent: a Kaspa address of any network,
 *  a bare bech32-ish blob, or a 32 byte hex hash (a script hash or an x-only key). */
const ADDRESS_SHAPED_VALUE = [
  /kaspa(test|dev|sim)?:/i,
  /\bq[ac-hj-np-z02-9]{25,}\b/i,
  /\b[0-9a-f]{64}\b/i,
];

// ---------------------------------------------------------------------------
// Reaching the real handlers.
// ---------------------------------------------------------------------------

/** Walk a React element tree and collect every onClick it carries. Traverses children AND
 *  element-valued props, so a CTA tucked into a slot prop is still found. */
function collectClickHandlers(node, out = [], seen = new Set()) {
  if (node == null || typeof node !== 'object') return out;
  if (seen.has(node)) return out;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node) collectClickHandlers(child, out, seen);
    return out;
  }
  const props = node.props;
  if (!props || typeof props !== 'object') return out;
  if (typeof props.onClick === 'function') out.push(props.onClick);
  for (const value of Object.values(props)) collectClickHandlers(value, out, seen);
  return out;
}

/** Render every block in the catalog with its own defaultProps and return every onClick in
 *  the whole catalog. Rendering is NOT wrapped in a try/catch on purpose: a block that
 *  throws here must fail this suite rather than silently shrink the set being graded. */
function everyCatalogClickHandler() {
  const handlers = [];
  for (const [name, block] of Object.entries(puckConfig.components)) {
    if (typeof block.render !== 'function') continue;
    const tree = block.render({ ...(block.defaultProps || {}), puck: { metadata: { live: {} } } });
    for (const handler of collectClickHandlers(tree)) handlers.push({ name, handler });
  }
  return handlers;
}

/** Invoke a handler with window.parent.postMessage stubbed, and return what it posted.
 *  ctaClick swallows its own errors, so this deliberately reports the count of posts and
 *  the caller asserts on it: a stub that was never reached must not read as a pass. */
function postedBy(handler) {
  const posted = [];
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previous = globalThis.window;
  globalThis.window = { parent: { postMessage: (message, targetOrigin) => posted.push({ message, targetOrigin }) } };
  try {
    handler({ preventDefault: () => {} });
  } finally {
    if (hadWindow) globalThis.window = previous;
    else delete globalThis.window;
  }
  return posted;
}

/** Every string anywhere inside a payload, keys included, flattened for the value scan. */
function deepStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) deepStrings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) deepStrings(v, out);
  return out;
}

/** Every key anywhere inside a payload, so a nested object cannot smuggle one in. */
function deepKeys(value, out = []) {
  if (Array.isArray(value)) for (const v of value) deepKeys(v, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      deepKeys(v, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------

describe('a creator-placed CTA posts an INTENT and never a destination', () => {
  const handlers = everyCatalogClickHandler();

  it('the catalog really does expose the CTA handlers this test grades', () => {
    // NON-VACUITY. Four ctaClick call sites in lib/puckConfig.jsx (HeroImage, CTABanner,
    // PricingTier, StakeCTA) and PricingTier renders three tiers from its defaultProps, so
    // six handlers is the floor. If this drops, the walk above stopped finding them and
    // every assertion below became an assertion about an empty list.
    expect(handlers.length, 'no CTA handlers were found in the block catalog').toBeGreaterThanOrEqual(6);
  });

  it('every CTA in the catalog posts exactly the permitted keys, and nothing else', () => {
    handlers.forEach(({ name, handler }, i) => {
      const posted = postedBy(handler);
      expect(posted.length, `block ${name}: the CTA handler posted nothing, so nothing was graded`).toBe(1);
      const { message } = posted[0];
      expect(message.type, `block ${name}: unexpected message type`).toBe('COVENANT_ACTION');
      expect(
        Object.keys(message).sort(),
        `the COVENANT_ACTION payload posted by handler ${i + 1} of ${handlers.length} (block ${name}) carries keys the creator-configured button is not allowed to send. A spend destination is ALWAYS derived server-side from the indexed covenant record, never from the button the creator configured.`,
      ).toEqual(ALLOWED_KEYS);
    });
  });

  it('no key anywhere in a posted payload is address shaped', () => {
    for (const { name, handler } of handlers) {
      const posted = postedBy(handler);
      expect(posted.length, `block ${name}: nothing posted`).toBe(1);
      const offenders = deepKeys(posted[0].message).filter((k) => ADDRESS_SHAPED_KEY.test(k));
      expect(offenders, `block ${name} posts an address shaped field; the destination is derived server-side`).toEqual([]);
    }
  });

  it('no value anywhere in a posted payload looks like an address, a script hash or a key', () => {
    for (const { name, handler } of handlers) {
      const posted = postedBy(handler);
      const strings = deepStrings(posted[0].message);
      for (const s of strings) {
        for (const pattern of ADDRESS_SHAPED_VALUE) {
          expect(pattern.test(s), `block ${name} posts "${s}", which is shaped like a destination`).toBe(false);
        }
      }
    }
  });

  it('the permitted keys are themselves clean, so the key pattern cannot rot into a no-op', () => {
    // If ADDRESS_SHAPED_KEY were ever widened until it matched a permitted key, the suite
    // would go red here rather than in a way somebody would be tempted to silence by
    // trimming the pattern.
    for (const key of ALLOWED_KEYS) expect(ADDRESS_SHAPED_KEY.test(key), `${key} must not match the address-shaped key pattern`).toBe(false);
    // And the pattern does still catch the shapes it exists for.
    for (const planted of ['address', 'toAddress', 'destination', 'recipient', 'scriptHash', 'payoutAddress', 'changeAddr']) {
      expect(ADDRESS_SHAPED_KEY.test(planted), `${planted} must be caught`).toBe(true);
    }
    for (const planted of ['kaspa:qqabcdef', 'kaspatest:qqabcdef', '0'.repeat(64)]) {
      expect(ADDRESS_SHAPED_VALUE.some((p) => p.test(planted)), `${planted} must be caught`).toBe(true);
    }
  });
});

describe('there is exactly one sender and it is the one graded above', () => {
  it('lib/puckConfig.jsx posts from a single call site', () => {
    // A second postMessage would be a second payload shape that the loop above may never
    // reach. The catalog builds one COVENANT_ACTION object and hands it to the one sender.
    const src = read('lib/puckConfig.jsx');
    const sender = read('lib/studioAction.js');
    expect(src.match(/postMessage\s*\(/g) || [], 'puckConfig must not grow a second sender').toEqual([]);
    expect((sender.match(/postMessage\s*\(/g) || []).length, 'studioAction.js must post from exactly one place').toBe(1);
    expect(src).toContain("type: 'COVENANT_ACTION'");
    expect(src).toContain('publishCovenantAction(');
  });

  it('the covenant page reads only the permitted keys off the message', () => {
    // The other half of the property: even a hostile frame that posted an address-shaped
    // field would get nowhere, because the receiver never reads one. Scoped to the message
    // listener, since `d` is a common local name for a fetch body elsewhere in the page.
    const src = read('pages/CovenantInteractive.jsx');
    const start = src.indexOf('const onMsg = (e) =>');
    expect(start, 'the message listener was not found; this assertion graded nothing').toBeGreaterThan(-1);
    let depth = 0;
    let end = start;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    const listener = src.slice(start, end + 1);
    const marker = "else if (d.type === 'COVENANT_ACTION') {";
    const actionStart = listener.indexOf(marker);
    expect(actionStart, 'the message listener has no creator action branch').toBeGreaterThan(-1);
    let actionDepth = 0;
    let actionEnd = actionStart;
    for (let i = listener.indexOf('{', actionStart); i < listener.length; i++) {
      if (listener[i] === '{') actionDepth++;
      else if (listener[i] === '}') {
        actionDepth--;
        if (actionDepth === 0) { actionEnd = i; break; }
      }
    }
    expect(actionEnd, 'the creator action branch could not be extracted').toBeGreaterThan(actionStart);
    const actionBranch = listener.slice(actionStart, actionEnd + 1);
    const readKeys = [...actionBranch.matchAll(/\bd\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
    expect(readKeys, 'the action branch must read the posted intent fields').toEqual(expect.arrayContaining(['type', 'action', 'amountKas', 'outcome']));
    const notPermitted = [...new Set(readKeys)].filter((k) => !ALLOWED_KEYS.includes(k));
    expect(notPermitted, 'the covenant page reads a field off the posted message that a creator button may not send').toEqual([]);
  });
});
