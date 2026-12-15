// Atomic references for the Studio code terminal. These document focused capabilities
// creators can combine freely; this module deliberately contains no full-page starter documents.

import { SITE_ORIGIN } from './siteOrigin.js';

export const STUDIO_AI_PROMPT = `You are building a Covex.studio event in the Studio code terminal only. No SSH, no env vars, no Covex repo.

Event = covenant (creator wallet deploys) + HTML published in this terminal (creator wallet publishes).
Visitors use window.Covex. Creator code cannot alter the indexed covenant deposit target.
Creator code may propose an ordinary transfer recipient or a recipient for a supported spend path. Covex labels any recipient that is not the indexed covenant target. The parent review shows the exact recipient and amount for an ordinary transfer, and the exact recipient, amount, source, and fee for a prepared supported covenant spend. The hosted Covex Wallet reviews the final fee before signing; an external wallet controls its own final review. Every signing or transaction request requires wallet approval.

<script src="${SITE_ORIGIN}/custom-ui-bridge.js"></script>
window.Covex:

Covex.BOARD = { light:'#eeeed2', dark:'#769656' }  // chess.com greens
Covex.deploy(kas, redeem) → { hostTx, hostP2sh, owner, redeemHex }  // propose one supported covenant deployment
Covex.send(kaspa:addr, kas)  // propose an ordinary wallet transfer; this does not join a pool or pay a protocol fee
Covex.spend(destination, currentPageTx, redeemHex, { branch })  // propose a supported spend of this page's covenant only
Covex.call({ target:{ covenantId | address, redeemHex }, source, constructorArgs, entry, values, stateFields, outputs }) → { txid, next, spawned }  // call one entry of any covenant coin; outputs pay { to, kas }, stay { keep:true, state, kas | rest:true }, or start a new covenant { spawn:true, source, constructorArgs, kas }. The wallet pays the fee and shows every output; the engine checks it before it is sent
Covex.coin({ covenantId | address }) → { tx_id, index, value_sompi, address, covenant_id, redeem_hex }  // the live coin of a covenant
Covex.stateGet(id) / Covex.stateSet(id, obj) / Covex.watchState(id, cb)  // coordination data only; never custody
Covex.assignSides(addrA, addrB, id) → { white, black }  // deterministic UI helper; no payout authority
parent.postMessage({ type:'COVENANT_ACTION', action:'outcome', outcome:'yes', amountKas:kas }, '*')  // request a YES or NO covenant action
Covex.nav('/covenant/…')
Covex.onBoot(cb)  // { address, txId, tableId }
Covex.help()

Engines:
<script src="${SITE_ORIGIN}/vendor/chess.browser.js"></script> → window.Chess (works in Studio iframe)
Put starting pieces in the HTML (♜♞♝♛♚♙…) so the board is visible before scripts run.
import { Checkers } from '${SITE_ORIGIN}/vendor/checkers.esm.js'

Transaction safety:
- deploy creates one covenant output from one wallet. It does not create a pooled game.
- send is an independent ordinary transfer. It is never merged into another covenant automatically.
- spend targets only the covenant backing the current page and only a supported decoded branch.
- shared state and assignSides coordinate interface state; they do not control an on-chain payout.
- do not describe multiple transfers as one pool, pot, fee, or winner payout.

Explorer event (publish with the HTML):
In the Code terminal left rail set a truthful interface kind that matches the indexed covenant.
That writes theme.seats or theme.market. Explorer featured cards, names, and volume chips read it. Hide a NO ticket with theme.market.no_txid.
theme.background_image is a same-origin path such as /bg-eth.jpg (Studio refuses https:// links). Explorer posters and the event page chrome use it.
theme.feed attaches an optional display quote (HTTPS JSON). Settlement is still the redeem script.

Oracles (display quote; settlement is still the redeem script):
<div data-covex-price="BTC-USD" data-covex-strike="78000">
  <span data-covex-price-value></span>
</div>
KAS: data-covex-price="KAS-USD"
Or publish theme.feed = { source:'http', symbol:'BTC-USD', url:'https://…', path:'price', strike: 78000 }
Or Covex.feed({ source:'http', symbol:'BTC-USD', url:'https://…' })
Parent fetches the HTTPS JSON you named. Display only.

Kaspa names:
Covex.names.lookup('alice') / Covex.names.quote('alice') / directory() / prices() → live .k directory through the host
Covex.names.inscribe('alice') → opens the host Inscribe board. An iframe click cannot open your wallet.
Covex.names.finish / transfer / release / records → same host board for wallet signing
Prefer the Studio NamesBoard block so lookup, inscribe, transfer, records, release, and the directory run on the host page with user activation.
This is not Covex.send. Send is an ordinary transfer and does not inscribe a name.

Tokens: {{name}} {{total_locked}} {{network}} {{status}} {{creator}} {{raffle_filled}} {{raffle_tickets}} {{raffle_open}} {{raffle_yours}}
No API keys. The connected Kaspa wallet is the only credential.`;

export const STUDIO_TOOL_GROUPS = Object.freeze([
  {
    title: 'Reviewed transaction intents',
    items: [
      { name: 'Covex.deploy(kas, redeem)', blurb: 'Propose one supported covenant deployment. Parent review and wallet approval are required.' },
      { name: 'Covex.send(addr, kas)', blurb: 'Propose an ordinary transfer. It does not join a pool or pay a protocol fee.' },
      { name: 'Covex.spend(destination, tx, redeem, { branch })', blurb: 'Propose a supported spend of the current page covenant. Multi-input pooling is not supported.' },
      { name: 'Covex.call({ target, source, entry, values, outputs })', blurb: 'Call one entry of any covenant coin. Outputs pay, keep the coin with new state, or start a new covenant in the same call. The wallet pays the fee and shows every output; the engine checks it first.' },
      { name: 'Covex.coin({ covenantId | address })', blurb: 'The live coin of a covenant and its script when known, to drive coins a call started.' },
      { name: 'Covex.names.lookup / quote / inscribe / directory / prices', blurb: 'Live .k lookup, directory, and prices on the host. Inscribe, transfer, records, and release open the host board so Covex Wallet can sign. Not Covex.send.' },
      { name: 'Covex.assignSides(a,b,id)', blurb: 'Deterministic UI helper only. It grants no payout authority.' },
    ],
  },
  {
    title: 'Shared state',
    items: [
      { name: 'Covex.stateGet(id)', blurb: 'Load shared interface JSON. This is not on-chain state.' },
      { name: 'Covex.stateSet(id, obj)', blurb: 'Write shared interface JSON after parent validation.' },
      { name: 'Covex.watchState(id, cb)', blurb: 'Poll shared interface state every 1.5 seconds.' },
      { name: 'Covex.onBoot(cb)', blurb: 'Wallet address + ?m= table id.' },
    ],
  },
  {
    title: 'Engines + look',
    items: [
      { name: 'chess.browser.js', blurb: 'FIDE chess as window.Chess. Works in the iframe.' },
      { name: 'checkers.esm.js', blurb: 'American draughts. Dark squares. Mandatory jumps.' },
      { name: 'Covex.BOARD', blurb: 'chess.com greens #eeeed2 / #769656.' },
      { name: 'Covenant page tokens', blurb: '{{name}}, {{total_locked}}, {{network}}, {{status}}, and {{creator}}.' },
      { name: 'Isolated creator frame', blurb: 'HTML, CSS, and JavaScript run without same-origin or wallet access.' },
    ],
  },
  {
    title: 'Markets',
    items: [
      { name: 'COVENANT_ACTION { outcome, amountKas }', blurb: 'Request the YES or NO branch for this covenant.' },
    ],
  },
  {
    title: 'Oracles / live feeds',
    items: [
      { name: 'data-covex-price="BTC-USD"', blurb: 'Display-only BTC-USD quote. Settlement is the redeem.' },
      { name: 'data-covex-price="KAS-USD"', blurb: 'Display-only KAS-USD quote.' },
      { name: 'data-covex-feed + data-covex-json', blurb: 'Optional custom HTTPS JSON. Parent proxies CORS.' },
      { name: 'theme.feed in Publish', blurb: '{ source, symbol, url, path, strike } on the covenant.' },
      { name: 'Covex.feed({…})', blurb: 'Subscribe from JS. No API keys. Display only until the redeem says otherwise.' },
    ],
  },
]);
