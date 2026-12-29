export const SDK = [
  { group: 'Chain', items: [
    { name: 'Covex.chain.tip()', ret: '{ daa, at }', info: 'The current DAA score of Kaspa.' },
    { name: 'Covex.chain.utxos(address)', ret: 'coins[]', info: 'Open coins at a kaspa: address.' },
    { name: 'Covex.chain.coin(covenantId)', ret: 'coin', info: 'The current coin of a covenant id.' },
    { name: 'Covex.chain.tx(txid)', ret: 'tx', info: 'One transaction with its inputs and outputs.' },
  ] },
  { group: 'Registry', items: [
    { name: 'Covex.registry.project()', ret: 'project', info: 'This event: its record, contracts and roots.' },
    { name: 'Covex.registry.instances(contract)', ret: 'instances[]', info: 'Every live coin of a contract with its state.' },
    { name: 'Covex.registry.companions()', ret: 'companions[]', info: 'Companion contracts: compiled code, state fields, entries and code hash, for coins the page builds itself.' },
    { name: 'Covex.registry.companion(name)', ret: 'companion', info: 'One companion contract by name.' },
  ] },
  { group: 'Wallet', items: [
    { name: 'Covex.wallet.address()', ret: 'string | null', info: 'The visitor wallet address, or null.' },
    { name: 'Covex.wallet.info()', ret: '{ address, name }', info: 'Which wallet is connected.' },
    { name: 'Covex.wallet.connect()', ret: 'string', info: 'Asks the visitor to connect Covex Wallet.' },
    { name: 'Covex.wallet.connectOnTap(el, done)', ret: 'stop()', info: 'Connects the wallet when the visitor taps el (an element or selector). done(result, error).' },
    { name: 'Covex.wallet.signMessage(message, { hash, scheme, encoding })', ret: '{ signature, xonly }', info: 'Covex Wallet signs a message after showing it. hash is personal, sha256 or blake2b, so a covenant can check it with checkMsgSig.' },
    { name: 'Covex.wallet.publicKey()', ret: 'string', info: 'The compressed ECDSA public key of the visitor wallet, 33 bytes in hex. The wallet signs one fixed note to prove it.' },
    { name: 'Covex.session.signMessage(label, message, { hash, scheme, encoding })', ret: '{ signature, xonly, public_key }', info: 'Signs a message with the browser move key, no wallet prompt. Same options as the wallet call.' },
    { name: 'Covex.session.publicKey(label)', ret: '{ xonly, compressed }', info: 'The public keys of a browser move key.' },
  ] },
  { group: 'Transactions', items: [
    { name: 'Covex.tx.sign(plan)', ret: 'signed', info: 'Shows a review, then Covex Wallet signs the plan.' },
    { name: 'Covex.tx.send(body, checkOnly)', ret: '{ tx_id }', info: 'Broadcasts a signed body. checkOnly runs every check without sending.' },
    { name: 'Covex.tx.hint({ txid, outputs, payload_hex })', ret: 'ok', info: 'Tells Covex about new coins right after a send.' },
    { name: 'Covex.tx.partial(plan, note, { host })', ret: '{ code, link, file_name, partial, complete, waiting_on }', info: 'A spend more than one person signs. Signs this visitor\'s part and gives a link and file to pass on. Slots may name a signer, sighash and scheme; min_signatures with optional slots makes M of N.' },
    { name: 'Covex.tx.cosign(partial, { host })', ret: 'status', info: 'The next person adds their own signatures in Covex Wallet. partial is the link, code or object.' },
    { name: 'Covex.tx.waiting()', ret: 'spends[]', info: 'Spends left waiting on Covex for this visitor and this event.' },
    { name: 'Covex.tx.status(partial, other)', ret: 'status', info: 'Reads a passed on spend, or joins two copies, with a plain words story.' },
    { name: 'Covex.tx.complete(partial, checkOnly)', ret: '{ body }', info: 'Once every signature is in: the body for Covex.tx.send.' },
  ] },
  { group: 'Steps', items: [
    { name: 'Covex.steps.due()', ret: 'steps[]', info: 'Steps of this event that anyone can run now.' },
    { name: 'Covex.steps.run(label, covenantId)', ret: 'txid', info: 'Runs one due step.' },
  ] },
  { group: 'Facts', items: [
    { name: 'Covex.oracle.feeds()', ret: 'feeds[]', info: 'Facts feeds this event declares.' },
    { name: 'Covex.oracle.read(name)', ret: 'feed', info: 'The latest agreed value of a feed.' },
    { name: 'Covex.oracle.watch(name, fn)', ret: 'stop()', info: 'Calls fn on every new agreed value.' },
    { name: 'Covex.attest.list(label, prefix)', ret: 'items[]', info: 'Signed messages from a declared signer.' },
    { name: 'Covex.attest.verify(message, signature, label)', ret: 'bool', info: 'Checks one signed message.' },
  ] },
  { group: 'Session keys', items: [
    { name: 'Covex.session.key(label, create)', ret: '{ pubkey }', info: 'A key kept in this browser for this event.' },
    { name: 'Covex.session.secret(label, create)', ret: '{ hash }', info: 'A secret kept in this browser. Only its hash leaves.' },
    { name: 'Covex.session.reveal(label)', ret: '{ secret }', info: 'Reveals a kept secret when the visitor agrees.' },
    { name: 'Covex.session.forget(label)', ret: 'ok', info: 'Deletes a kept key or secret.' },
  ] },
  { group: 'Chat on Kaspa', items: [
    { name: 'Covex.chat.cost()', ret: '{ per_message_sompi, fund_default_sompi, ... }', info: 'What one message costs in network fees and what a chat key is funded with.' },
    { name: 'Covex.chat.key(room, { seat })', ret: '{ ready, chat_key, balance_sompi, messages_left }', info: 'The chat key this device keeps for a room and seat, if any.' },
    { name: 'Covex.chat.setup(room, { seat, fund_sompi })', ret: 'key', info: 'Makes a chat key, has Covex Wallet sign the link to the player and fund it once.' },
    { name: 'Covex.chat.send(room, text, { seat, to })', ret: '{ txid, fee_sompi }', info: 'Sends an encrypted message to the player with wallet key to. With { open: true } anyone can read it.' },
    { name: 'Covex.chat.read(room, after)', ret: '{ roster, messages, next }', info: 'Messages of a room after a cursor, checked and decrypted by the Covex page.' },
    { name: 'Covex.chat.watch(room, fn, { every })', ret: 'stop()', info: 'Calls fn with new messages as they arrive.' },
    { name: 'Covex.chat.render(listEl, messages)', ret: 'void', info: 'Adds one unstyled li per message, text only.' },
    { name: 'Covex.chat.topUp(room, { seat, sompi })', ret: 'key', info: 'Sends more KAS to the chat key from Covex Wallet.' },
    { name: 'Covex.chat.sweep(room, { seat })', ret: '{ swept_sompi }', info: 'Sends what the chat key holds back to the player wallet.' },
    { name: 'Covex.chat.mute(player, on)', ret: '{ muted }', info: 'Mute a participant in this browser or pass false to unmute. You can mute up to 500 participants. At the limit, unmute someone before adding another.' },
  ] },
  { group: 'Storage', items: [
    { name: 'Covex.store.get(key)', ret: 'string | null', info: 'Reads a value saved for this visitor.' },
    { name: 'Covex.store.set(key, value)', ret: 'ok', info: 'Saves a text value up to 16 KB.' },
    { name: 'Covex.store.remove(key)', ret: 'ok', info: 'Deletes a saved value.' },
    { name: 'Covex.store.keys()', ret: '{ key, size }[]', info: 'Lists each saved key and the length of its text value in UTF-16 code units.' },
  ] },
  { group: 'Live updates', items: [
    { name: "Covex.live.on('tip', fn)", ret: 'stop()', info: 'fn({ daa, at }) on every new DAA score. Pushed by the Covex page, so the page never polls.' },
    { name: "Covex.live.on('coin', fn)", ret: 'stop()', info: 'fn({ covenant_id, txid, index, value, contract, state_hex, unspent }) when a coin of this event appears, moves or is spent. value is sompi as text.' },
    { name: "Covex.live.on('live', fn)", ret: 'stop()', info: 'fn({ state }): open (pushed), polling (the page reads every few seconds while the push channel is down) or closed.' },
    { name: "Covex.live.on('*', fn)", ret: 'stop()', info: 'fn(type, data) for every update, including types added later. A type is 1 to 40 letters, digits, dots, dashes or underscores; data is at most 64 KB of JSON.' },
    { name: 'Covex.live.state()', ret: '{ state }', info: 'The push channel right now: open, polling or closed.' },
  ] },
  { group: 'Live data', items: [
    { name: "Covex.data.get('price.usd')", ret: 'value', info: 'One value now: a field of a source in covex-data.json (set it up under Data), or a Covex feed. Information for visitors only; it never settles the covenant.' },
    { name: "Covex.data.subscribe('price.usd', fn)", ret: 'stop()', info: 'fn(value, source) now and on every refresh. source has fields, at (ms), stale and error.' },
    { name: 'Covex.data.list()', ret: '{ sources, chain }', info: 'The data sources of this page and the Covex feeds.' },
    { name: "Covex.data.get('chain.locked')", ret: '{ sompi, kas }', info: 'KAS locked in this event, updated as coins move.' },
    { name: "Covex.data.get('chain.daa')", ret: '{ daa, at, utc, bps }', info: 'The current DAA score with its UTC time and the measured blocks a second.' },
    { name: "Covex.data.get('chain.coins')", ret: '{ count, coins }', info: "This event's open coins with contract, value and state." },
    { name: "Covex.data.subscribe('chain.activity', fn)", ret: 'stop()', info: 'The coins of this event that appeared or were spent since the page opened, newest last, for an activity feed or a leaderboard.' },
    { name: "Covex.data.get('chain.balance:kaspa:...')", ret: '{ address, sompi, kas }', info: 'The KAS balance of any address.' },
    { name: '<span data-covex-value="price.usd" data-format="number" data-decimals="2" data-prefix="$" data-fallback="Updating">', ret: 'element', info: 'Shows a live value with no code. data-format: number, compact, kas, percent, text, utc, local. data-rate="price.usd" multiplies, for KAS in a currency. data-covex-stale is set while a value is old.' },
    { name: '<time data-covex-countdown="614800000">', ret: 'element', info: 'Counts down to a DAA score with its UTC estimate. data-format="local" for the visitor\'s time zone, "short" for only the time left.' },
    { name: '<div data-covex-qr="kaspa:...">', ret: 'element', info: 'A QR code for an address or any text up to 600 characters.' },
    { name: '<button data-covex-connect="address">', ret: 'element', info: 'Opens Covex Wallet on a tap and then shows the short address.' },
    { name: 'Covex.bind(root)', ret: 'void', info: 'Binds data-covex elements added later (new ones are found on their own too).' },
  ] },
  { group: 'Time and numbers', items: [
    { name: 'Covex.time.daa(score)', ret: '{ seconds, passed, utc, local, zone }', info: 'When a DAA score comes, in UTC and in the visitor\'s time zone.' },
    { name: 'Covex.time.zone()', ret: 'string', info: "The visitor's time zone, for example Europe/Copenhagen." },
    { name: 'Covex.format.value(v, { format, decimals, prefix, suffix, rate })', ret: 'string', info: 'Formats a number, KAS amount or time the same way bindings do, in the visitor\'s language.' },
    { name: 'Covex.format.kas(sompi, { decimals })', ret: 'string', info: 'KAS from sompi.' },
    { name: 'Covex.format.span(seconds)', ret: 'string', info: 'A span such as 2 h 5 min.' },
  ] },
  { group: 'Sound, haptics and dialogs', items: [
    { name: "Covex.sound.play('sfx/win.ogg', { volume, loop, rate })", ret: 'Promise<stop()>', info: 'Plays one of your sound files with Web Audio. Sound starts after the visitor first taps the page.' },
    { name: 'Covex.sound.load(path)', ret: 'Promise<AudioBuffer>', info: 'Loads a sound ahead of time.' },
    { name: 'Covex.ui.haptic([20, 40, 20])', ret: 'bool', info: 'A short vibration on phones that have one.' },
    { name: 'Covex.ui.confirm({ title, text, ok, cancel })', ret: 'bool', info: 'Asks the visitor on the Covex page and answers true or false.' },
    { name: 'Covex.ui.alert(text)', ret: 'ok', info: 'A message the visitor closes.' },
    { name: 'Covex.ui.qr(text, size)', ret: 'svg text', info: 'A QR code as SVG.' },
  ] },
  { group: 'Languages', items: [
    { name: "Covex.i18n.use({ en: { hi: 'Hello {name}' }, da: { hi: 'Hej {name}' } })", ret: 'lang', info: "Picks the visitor's language from the ones you give and fills data-covex-t elements." },
    { name: "Covex.i18n.load(['en', 'da'], 'i18n/')", ret: 'Promise<lang>', info: 'The same from i18n/en.json, i18n/da.json in your files.' },
    { name: "Covex.i18n.t('hi', { name: 'Ana' })", ret: 'string', info: 'One text in the chosen language.' },
    { name: '<h2 data-covex-t="title"> <input data-covex-t-attr="placeholder:search">', ret: 'element', info: 'Text and attributes filled in the visitor\'s language.' },
  ] },
  { group: 'Files and big storage', items: [
    { name: 'Covex.assets.url(path)', ret: 'string', info: "The full address of one of this version's files, for fetch(), three.js or Pixi loaders, audio and wasm. A page may fetch only its own files." },
    { name: "Covex.assets.worker(path, { type: 'module' })", ret: 'Promise<Worker>', info: 'Starts a worker from one of your .js files. Inside it, self.COVEX_BASE is the folder of your files.' },
    { name: 'WebAssembly.instantiateStreaming(fetch(Covex.assets.url(path)))', ret: 'module', info: 'WebAssembly runs from your own .wasm files in Chrome and Safari.' },
    { name: 'Covex.storage.get(key)', ret: 'value | null', info: 'Reads a saved value for this event in this browser.' },
    { name: 'Covex.storage.set(key, value)', ret: 'ok', info: 'Saves text, a number, true or false, plain JSON or bytes (Uint8Array), up to 8 MB a value and 50 MB an event.' },
    { name: 'Covex.storage.remove(key)', ret: 'ok', info: 'Deletes a saved value.' },
    { name: 'Covex.storage.keys()', ret: 'string[]', info: 'Every saved key.' },
    { name: 'Covex.storage.clear()', ret: 'ok', info: 'Deletes every value of this event.' },
    { name: 'Covex.storage.estimate()', ret: '{ used, quota, keys }', info: 'Bytes used and allowed.' },
    { name: 'localStorage, sessionStorage', ret: 'Storage', info: 'Work as usual for libraries. localStorage is kept with Covex.storage; await Covex.storageReady before the first read.' },
  ] },
  { group: 'Network', items: [
    { name: 'Covex.net.get(path)', ret: '{ status, json, text }', info: 'Reads the public Covex API.' },
  ] },
  { group: 'Page', items: [
    { name: 'Covex.ui.toast(text)', ret: 'ok', info: 'A short note on the Covex page.' },
    { name: 'Covex.ui.copy(text)', ret: 'ok', info: 'Copies text for the visitor.' },
    { name: 'Covex.ui.download(name, mime, base64)', ret: 'ok', info: 'Saves a file for the visitor.' },
    { name: 'Covex.ui.resize(height)', ret: 'ok', info: 'Sets the frame height in pixels.' },
    { name: 'Covex.ui.open(url)', ret: '{ opened }', info: 'Opens an http, https or mailto address after the visitor agrees on the Covex page, in a new tab with no link back. Plain <a href="https://..."> links do this on their own.' },
    { name: 'Covex.ui.fullscreen(el)', ret: 'bool', info: 'Puts an element (or the whole page) in fullscreen from a tap, or leaves fullscreen.' },
    { name: 'Covex.on(fn)', ret: 'void', info: 'fn(event, data) for wallet changes and other page events.' },
  ] },
  { group: 'Pages and routes', items: [
    { name: 'Covex.pages.go(path, values)', ret: 'path', info: 'Opens a page of your app at its top, with optional route values such as { level: 3 }.' },
    { name: 'Covex.pages.params()', ret: '{ name: text }', info: 'The route values of the open page, from the address.' },
    { name: 'Covex.pages.set(values, options)', ret: '{ values }', info: 'Changes route values without reloading. null removes one. Options: push, top.' },
    { name: 'Covex.pages.link(path, values)', ret: 'url', info: 'The shareable address of a page with route values.' },
    { name: 'Covex.pages.back()', ret: 'ok', info: 'Goes back one step.' },
    { name: 'Covex.pages.on(fn)', ret: 'stop()', info: 'fn({ page, params }) whenever route values change.' },
  ] },
  { group: 'Event history', items: [
    { name: 'Covex.history.list(options)', ret: '{ items, next, total, state }', info: 'Indexed transactions, newest first. A null fee or sompi value is unknown. Rows with amounts_complete false are excluded from totals. Filter by before, address or kind (start, move, end). Limit 200.' },
    { name: 'Covex.history.all(options, max)', ret: '{ items, state }', info: 'The same through every page, up to max (1000 by default).' },
    { name: 'Covex.history.stats()', ret: '{ stats, state }', info: 'Totals and daily activity for indexed transactions. Amounts are decimal sompi strings. The deposited total already includes unattributed_deposited. Transactions with missing addresses do not count toward received or address totals. See excluded_amounts for the number of records with incomplete amounts.' },
    { name: 'Covex.history.leaderboard(options)', ret: '{ rows, by, state }', info: 'Rank addresses by received, deposited, moves or spent. Deposit shares are estimated from net contributions after change. Rows exclude transactions with unknown participants. Check state.unattributed_transactions for the count. Filter with by, limit, since and until.' },
  ] },
  { group: 'Event info in your design', items: [
    { name: 'Covex.page.info()', ret: '{ id, name, url, locked_sompi, instances, creator_address, cover_url, layout }', info: 'What Covex knows about this event, to place inside your own layout.' },
    { name: "Covex.page.on('info', fn)", ret: 'stop()', info: 'fn(info) again whenever value locked or the coin count changes.' },
    { name: 'Covex.page.share()', ret: '{ url, image, copied }', info: 'Returns the event link and card image address. Show a copy confirmation only when copied is true.' },
    { name: 'Covex.page.shareCard()', ret: '{ url, image }', info: 'The share address and share image address, without copying.' },
    { name: 'Covex.page.details(part)', ret: 'ok', info: 'Opens the automatic Details sheet. part: code, rules, steps, coins or history.' },
    { name: 'Covex.openDetails(part)', ret: 'ok', info: 'Opens the Covex Details sheet from a control in your own header. part: code, rules, steps, coins or history. A visible data-covex="details" control, or <meta name="covex:details" content="own">, tells Covex your page has its own Details trigger.' },
    { name: 'Covex.backToExplore()', ret: 'ok', info: 'Goes back to Explore from a control in your own header.' },
    { name: 'Covex.page.theme(vars)', ret: '{ theme, fell_back, problems }', info: 'Changes the event theme live: bg, surface, text, muted, accent, line, font (sans, serif, mono), radius 0 to 28.' },
    { name: 'Covex.page.slots()', ret: 'void', info: 'Fills data-covex slots added after load: name, locked, share, details, byline, cover.' },
    { name: '<meta name="covex:layout" content="integrated">', ret: 'meta', info: 'One Covex row in your theme above your page, with no strip or cover block around it.' },
    { name: '<meta name="covex:theme" content="bg=#000; text=#fff; accent=#49eacb">', ret: 'meta', info: 'Your colours, font and radius for the Covex row and sheets. Text on bg needs 4.5:1.' },
  ] },
];

export function sdkCompletions() {
  const out = [{ label: 'Covex', type: 'namespace', info: 'The Covex page SDK.' }];
  for (const g of SDK) {
    for (const it of g.items) {
      if (!it.name.startsWith('Covex.')) continue;
      const label = it.name.replace(/\(.*$/, '');
      out.push({ label, type: 'function', detail: it.ret, info: it.info, apply: it.name.includes('()') ? `${label}()` : `${label}(` });
    }
  }
  return out;
}

export function covenantCompletions(facts, cid, address) {
  const out = [];
  if (!facts) return out;
  if (cid) out.push({ label: 'COVENANT_ID', type: 'constant', detail: `'${cid.slice(0, 10)}…'`, info: 'This covenant id.', apply: `'${cid}'` });
  if (address || facts.address) out.push({ label: 'COVENANT_ADDRESS', type: 'constant', detail: 'kaspa:…', info: 'The covenant address.', apply: `'${address || facts.address}'` });
  if (facts.contract) out.push({ label: facts.contract, type: 'class', info: 'Your compiled contract.', apply: `'${facts.contract}'` });
  for (const e of facts.entries || []) {
    const args = (facts.entryAbi?.[e]?.args || facts.entryAbi?.[e]?.params || []).map((a) => `${a.type || ''} ${a.name || ''}`.trim()).join(', ');
    out.push({ label: e, type: 'method', detail: args ? `(${args})` : 'entry', info: 'A spend path of your covenant.', apply: `'${e}'` });
  }
  for (const f of facts.fields || []) out.push({ label: f.name, type: 'property', detail: f.type, info: 'A state field of your covenant.', apply: `'${f.name}'` });
  return out;
}
