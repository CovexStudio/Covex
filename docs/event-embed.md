# Show a Covex event on another website

Add the following to a page you control. Replace `EVENT_ID` in both places with the 64 hexadecimal characters after `/studio/c/` in a published Studio event URL. Load the script once per document.

```html
<script defer src="https://covex.studio/covex-event.js"></script>
<covex-event event-id="EVENT_ID" theme="auto">
  <a href="https://covex.studio/studio/c/EVENT_ID"
     target="_blank" rel="noopener noreferrer">Open in Covex</a>
</covex-event>
```

The inner link is a fallback for browsers with JavaScript disabled or pages where the script cannot load. The element renders a read-only summary in its shadow root. Choose `light`, `dark` or `auto` for `theme`. The default follows the browser. The card fits its parent and does not load external fonts or images.

## What readers see

The card shows the published event name and description, contract and root counts, published website version and a shortened event ID. The creator supplies the title and description. The counts come from the publication record. They don't measure live coins, active users, available funds or the outcome of an event. A listing is no guarantee of contract safety or settlement.

**Open in Covex** goes to the exact event on `https://covex.studio` in a separate tab. Readers can inspect the publication and decide whether to connect their wallet there. The card has no wallet API, signing capability, iframe, event scripts, local draft, or form to collect credentials. Creator text is inserted as plain text. The card never takes a redirect destination from that text.

## Network and hosting

The script requests `GET https://covex.studio/api/platform/projects/{id}/embed` without cookies, authorization headers or a referring URL. This public route returns compact listing metadata. Your visitor's browser still contacts Covex and discloses the requested event ID and network address. Do not put private information in attributes.

Changing the event ID cancels the previous request and loads the new event. Theme changes require no request. The card does not poll. It only displays data when the response ID matches, the event is listed and its published website passed review. If the event is unavailable, the request takes longer than eight seconds, or cross-origin reads are blocked, the card offers **Retry** and a direct link. It never uses an old summary for a different event. Invalid IDs make no request.

For a restrictive Content Security Policy, allow the script origin in `script-src` and the API origin in `connect-src`. If inline styles require a nonce, set the current page's nonce on the script and authorize that nonce in `style-src`. The card uses it for the scoped stylesheet. Sites that pin third-party code may serve a reviewed copy of the script locally. The API and event link remain on the canonical Covex origin.

## Check the embed locally

From the repository's `frontend` directory with Playwright browsers installed, run the browser checks against local intercepted responses.

```sh
node scripts/check-event-embed.mjs
ENGINES="chromium firefox webkit" node scripts/check-event-embed.mjs
```

The checks cover rendering at 320, 390, 768 and 1440 pixels, theme switching, exact destination links, text escaping, malformed IDs, wrong-event and unavailable responses, request options, retries, expiry and cancellation. The tests do not contact production or use a wallet. Verify the deployed cross-origin headers separately from a host page with the actual domain and content policy.
