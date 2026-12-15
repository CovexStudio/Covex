// An opaque sandbox identifies itself by BOTH its WindowProxy and the literal "null"
// origin. An origin check alone would trust every sandboxed sibling on the page.
export function trustedCreatorMessage(event, { frameWindow, pageWindow, pageOrigin, allowPageActions = false }) {
  if (!event || !event.data || typeof event.data !== 'object') return false;
  if (frameWindow && event.source === frameWindow && event.origin === 'null') return true;
  // React Puck blocks live in this page and post only the typed CTA protocol. They
  // never gain the creator iframe's SEND/SPEND/DEPLOY/state/feed bridge capabilities.
  return Boolean(allowPageActions && pageWindow && pageOrigin && pageOrigin !== 'null'
    && event.source === pageWindow && event.origin === pageOrigin
    && event.data.type === 'COVENANT_ACTION');
}
