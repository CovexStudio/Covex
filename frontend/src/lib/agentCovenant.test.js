import { describe, expect, it } from 'vitest';
import { AGENT_PROBE_SOURCE, addressRecordFromUtxo, agentCall, agentLanguages, agentScale, agentPost, agentSign, agentStudio, agentUnsigned, agentWitness, amountEngineBody, fanoutEngineBody, covenantLock, covenantPostBody, entryNamesFromAbi, indexDecision, namedCovenantId, ownerCoinAmounts, ownerNodeUrl, ownerSpendAttachment, pingEngineBody, pingEngineReading, selectLiveOutpoint, studioButtonState, compileCeiling, compileChipGuard, compileLaneReading, compileScriptSpellings, compileUnwired, covenantExecAttachment, launchReadout, launchSteps, namedSpendMiss, sighashMatchNote, walletAnswerOutcome, keepSpendSignRequest, lowerSpendSignRequest, spendSignOutcome, studioPagePreview, studioSpendPreview, walletOwnerFields } from './agentCovenant.js';
import { compilingOpcodeButtons } from './buildOpcodeButtons.js';
import { unsignedAmountTx } from './covenantTx.js';
import { amountSignJson } from './amountSignRequest.js';

describe('agent covenant surface', () => {
  it('returns tested witnesses and refuses an unknown entry', () => {
    const keep = agentWitness('keep');
    expect(keep.ok).toBe(true);
    expect(keep.engineAccepted).toBe(true);
    expect(keep.broadcast).toBe(false);
    expect(keep.witnessHex).toBe('08e80300000000000004249d2ebf');
    const lower = agentWitness('lower');
    expect(lower.witnessHex).toBe('08840300000000000004249d2ebf');
    const hold = agentWitness('hold');
    expect(hold.ok).toBe(true);
    expect(hold.engineAccepted).toBe(false);
    expect(hold.witnessHex).toBe('04c5350aa3');
    const missing = agentWitness('move');
    expect(missing.ok).toBe(false);
    expect(missing.witnessHex).toBe('');
    expect(missing.reason).toContain('does not invent one');
    const pingWitness = agentWitness('ping');
    expect(pingWitness.ok).toBe(true);
    expect(pingWitness.witnessHex).toBe('0481876f37');
    expect(pingWitness.engineAccepted).toBe(false);
    expect(pingWitness.broadcast).toBe(false);
    const pingBody = pingEngineBody(AGENT_PROBE_SOURCE);
    expect(pingBody.entry).toBe('ping');
    expect(pingBody.witness_hex).toBe('0481876f37');
    expect(pingBody.covenant_id).toBeUndefined();
    const indexedId = 'c5'.repeat(32);
    const indexedBody = pingEngineBody(AGENT_PROBE_SOURCE, indexedId);
    expect(indexedBody.covenant_id).toBe(indexedId);
    expect(pingEngineBody(AGENT_PROBE_SOURCE, '07'.repeat(32)).covenant_id).toBeUndefined();
    expect(JSON.stringify(indexedBody)).not.toContain('node_url');
    const accepted = pingEngineReading({ engineAccepted: true, submitted: false, broadcast: false, witnessHex: '0481876f37' });
    expect(accepted.engineAccepted).toBe(true);
    expect(accepted.submitted).toBe(false);
    expect(accepted.broadcast).toBe(false);
    expect(accepted.simulationCovenantId).toBe(true);
    const indexed = pingEngineReading({ engineAccepted: true, submitted: false, covenantId: indexedId, simulationCovenantId: false });
    expect(indexed.covenantId).toBe(indexedId);
    expect(indexed.simulationCovenantId).toBe(false);
    expect(indexed.reason).toContain('this covenant id');
    expect(indexed.submitted).toBe(false);
    const refusedEngine = pingEngineReading(null);
    expect(refusedEngine.engineAccepted).toBe(false);
    expect(refusedEngine.submitted).toBe(false);
    const lowerBody = amountEngineBody('contract CovenantId(int maxIns, int maxOuts, int initAmount) {}', 'lower', indexedId);
    expect(lowerBody.entry).toBe('lower');
    expect(lowerBody.covenant_id).toBe(indexedId);
    expect(lowerBody.constructor_args).toHaveLength(3);
    expect(JSON.stringify(lowerBody)).not.toContain('node_url');
    expect(amountEngineBody('source', 'keep', '07'.repeat(32)).covenant_id).toBeUndefined();
    expect(amountEngineBody('source', 'keep').entry).toBe('keep');
    const fanout = fanoutEngineBody('contract CovenantId(int maxIns, int maxOuts, int initAmount) {}', indexedId);
    expect(fanout.entry).toBe('fanout');
    expect(fanout.covenant_id).toBe(indexedId);
    expect(fanout.constructor_args).toHaveLength(3);
    expect(JSON.stringify(fanout)).not.toContain('node_url');
    expect(fanoutEngineBody('source', '07'.repeat(32)).covenant_id).toBeUndefined();
  });

  it('asks for a signature and refuses the post', () => {
    const sign = agentUnsigned('keep');
    expect(sign.ok).toBe(true);
    expect(sign.signed).toBe(false);
    expect(sign.broadcast).toBe(false);
    expect(sign.submitted).toBe(false);
    expect(sign.holdsKey).toBe(false);
    expect(sign.version).toBe(0);
    expect(sign.feeSompi).toBe(0);
    expect(sign.stateAmount).toBe(1000);
    expect(sign.covenantId).toBe('07'.repeat(32));
    expect(sign.output.covenant.authorizingInput).toBe(0);
    expect(sign.output.covenant.stateAmount).toBe(1000);
    expect(sign.sighashHex).toBe(amountSignJson(1000).sighashHex);
    expect(sign.witnessHex).toBe('08e80300000000000004249d2ebf');
    expect(agentUnsigned('lower').stateAmount).toBe(900);
    expect(agentUnsigned('lower').sighashHex).toBe(amountSignJson(900).sighashHex);
    const refused = agentSign('move');
    expect(refused.ok).toBe(false);
    expect(refused.sighashHex).toBeUndefined();
    expect(refused.reason).toContain('No engine accept');
    const post = agentPost();
    expect(post.ok).toBe(false);
    expect(post.submitted).toBe(false);
    expect(post.broadcast).toBe(false);
    expect(post.reason).toContain('No node is connected');
    const studio = agentStudio('keep');
    expect(studio.enabled).toBe(false);
    expect(studio.reason).toContain('does not send KAS');
    const call = agentCall({ step: 'compile' });
    expect(call.endpoint).toBe('/api/compile');
    expect(call.execVerified).toBe(false);
    expect(call.broadcast).toBe(false);
    expect(agentCall({ step: 'witness', entry: 'move' }).ok).toBe(false);
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
    expect(agentCall({ step: 'nope' }).reason).toContain('Unknown step');
    const languages = agentLanguages();
    expect(languages.argentcInstalled).toBe(false);
    expect(languages.fixtures.map((row) => row.bytes)).toEqual([189, 34, 36]);
    expect(languages.batch.compiles).toBe(false);
    expect(languages.arbitraryAg.compiles).toBe(false);
    expect(languages.hold.engineAccepted).toBe(false);
    expect(languages.kcc20.offersTokenButton).toBe(false);
    expect(languages.kcc20.byteCompiles).toBe(true);
    expect(languages.kcc20.intCompiles).toBe(false);
    expect(languages.kcc20.bytesCompiles).toBe(false);
    expect(languages.kcc20.errors[0]).toContain('cannot convert artifact int to byte');
    expect(languages.kcc20.errors[1]).toContain('cannot convert artifact bytes to byte');
    const scale = agentScale();
    expect(scale.gameBuilt).toBe(false);
    expect(scale.machineFunded).toBe(false);
    expect(scale.refundDeleted).toBe(false);
    expect(scale.chess.engineAccepted).toBe(true);
    expect(scale.chess.witnessHex).toBe('');
    expect(scale.chess.witnessSha256).toBe('e3a18412527327d9ac2f117d9e3751ed9f8b1d82c3b241c1763cb750eefc5871');
    expect(scale.chess.timeoutCompiles).toBe(true);
    expect(scale.chess.timeoutBytes).toBe(82);
    expect(scale.chess.reason).toContain('whiteTimeout');
    expect(scale.chess.reason).toContain('live coin was not moved');
    expect(scale.chess.machine.codeBytes).toBe(1024);
    expect(scale.chess.machine.funded).toBe(false);
    expect(scale.pool.pairRoutesLeague).toBe(false);
    expect(scale.pool.routesPool).toBe(false);
    expect(scale.pool.gateIdentifiesContract).toBe(false);
    expect(scale.pool.reason).toContain('do not route a pool');
    expect(scale.amountProgram.entries).toBe(1);
    expect(scale.amountProgram.staysOneEntry).toBe(true);
    expect(scale.amountProgram.split).toBe(false);
    expect(scale.amountProgram.workers).toBe(0);
    expect(scale.amountProgram.reason).toContain('stays one entry');
    expect(scale.amountProgram.reason).toContain('does not split it');
    expect(agentWitness('move').ok).toBe(false);
    expect(agentUnsigned('move').ok).toBe(false);
  });

  it('names a 32-byte covenant id and does not call covenant-submit', () => {
    const empty = namedCovenantId('   ');
    expect(empty.ok).toBe(true);
    expect(empty.send).toBe(false);
    expect(empty.covenantId).toBe('');
    const short = namedCovenantId('aa');
    expect(short.ok).toBe(false);
    expect(short.send).toBe(false);
    expect(short.covenantId).toBe('');
    expect(short.reason).toBe('The covenant id must be 32 bytes. This page does not submit.');
    const named = namedCovenantId(`${'AA'.repeat(32)} `);
    expect(named.ok).toBe(true);
    expect(named.send).toBe(true);
    expect(named.covenantId).toBe('aa'.repeat(32));
    expect(JSON.stringify(namedCovenantId('zz'))).not.toContain('covenant-submit');
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
  });

  it('attaches an owner signature without a node url and does not call covenant-submit', () => {
    const empty = ownerSpendAttachment({});
    expect(empty.ok).toBe(true);
    expect(empty.send).toEqual({});
    expect(empty.simulationOutpoint).toBe(true);
    expect(empty.nodeUrlSent).toBe(false);
    const badKey = ownerSpendAttachment({ pubkeyHex: 'aa', signatureHex: 'bb' });
    expect(badKey.ok).toBe(false);
    expect(badKey.send).toEqual({});
    expect(badKey.reason).toBe('The owner key must be 32 bytes and the signature must be 64 bytes. This page does not submit.');
    const badOutpoint = ownerSpendAttachment({ outpointHex: '05' });
    expect(badOutpoint.ok).toBe(false);
    expect(badOutpoint.send).toEqual({});
    expect(badOutpoint.reason).toBe('The outpoint must be 32 bytes. This page does not submit.');
    const outpoint = '05'.repeat(32);
    const row = ownerSpendAttachment({
      pubkeyHex: `${'AA'.repeat(32)} `,
      signatureHex: '11'.repeat(64),
      outpointHex: outpoint,
    });
    expect(row.ok).toBe(true);
    expect(row.simulationOutpoint).toBe(false);
    expect(row.nodeUrlSent).toBe(false);
    expect(row.reason).toContain('recomputed for this outpoint');
    expect(row.reason).toContain('does not send a node url');
    expect(row.send).toEqual({
      pubkey_hex: 'aa'.repeat(32),
      signature_hex: '11'.repeat(64),
      outpoint_hex: outpoint,
    });
    expect(Object.keys(row.send)).not.toContain('node_url');
    expect(JSON.stringify(row)).not.toContain('covenant-submit');
    const simulation = ownerSpendAttachment({ outpointHex: '04'.repeat(32) });
    expect(simulation.ok).toBe(true);
    expect(simulation.simulationOutpoint).toBe(true);
    expect(simulation.send.outpoint_hex).toBe('04'.repeat(32));
    const fromWallet = walletOwnerFields({
      inputs: [{ partialSigs: { [`${'AB'.repeat(32)}`]: '22'.repeat(64) } }],
    });
    expect(fromWallet.ok).toBe(true);
    expect(fromWallet.pubkeyHex).toBe('ab'.repeat(32));
    expect(fromWallet.signatureHex).toBe('22'.repeat(64));
    expect(walletOwnerFields('not-json').ok).toBe(false);
    const signerShape = walletOwnerFields({
      xonlyHex: 'cd'.repeat(32),
      signatures: [{ index: 0, signatureHex: '33'.repeat(64) }],
      signedJson: JSON.stringify({ inputs: [{ partialSigs: { ['ee'.repeat(32)]: '44'.repeat(64) } }] }),
    });
    expect(signerShape.ok).toBe(true);
    expect(signerShape.pubkeyHex).toBe('cd'.repeat(32));
    expect(signerShape.signatureHex).toBe('33'.repeat(64));
    expect(JSON.stringify(signerShape)).not.toContain('node_url');
    expect(JSON.stringify(signerShape)).not.toContain('covenant-submit');
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
  });

  it('sends a websocket url only and does not call covenant-submit', () => {
    const empty = ownerNodeUrl('  ');
    expect(empty.ok).toBe(true);
    expect(empty.send).toBe(false);
    expect(empty.nodeUrl).toBe('');
    const http = ownerNodeUrl('http://node.example');
    expect(http.ok).toBe(false);
    expect(http.send).toBe(false);
    expect(http.nodeUrl).toBe('');
    expect(http.reason).toBe('The node url must start with ws:// or wss://. This page does not submit.');
    const ws = ownerNodeUrl(' wss://node.example/path ');
    expect(ws.ok).toBe(true);
    expect(ws.send).toBe(true);
    expect(ws.nodeUrl).toBe('wss://node.example/path');
    expect(JSON.stringify(ws)).not.toContain('covenant-submit');
    expect(ownerSpendAttachment({}).send).not.toHaveProperty('node_url');
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
  });

  it('reads a coin at index 0 and does not invent one', () => {
    const lock = `aa20${'11'.repeat(32)}87`;
    const coin = { txid: 'ab'.repeat(32), index: 0, scriptHex: lock };
    const match = selectLiveOutpoint([coin], lock);
    expect(match.ok).toBe(true);
    expect(match.outpointHex).toBe('ab'.repeat(32));
    expect(match.index).toBe(0);
    expect(match.scriptMatches).toBe(true);
    expect(match.amountSompi).toBe('');
    const priced = selectLiveOutpoint([{ ...coin, amountSompi: '20000000' }], lock);
    expect(priced.amountSompi).toBe('20000000');
    expect(ownerCoinAmounts('20000000')).toEqual({ ok: true, inputAmount: 20000000, outputAmount: 19000000 });
    expect(ownerCoinAmounts('1000').ok).toBe(false);
    expect(match.reason).toContain('does not submit');
    const other = selectLiveOutpoint([coin], `aa20${'22'.repeat(32)}87`);
    expect(other.ok).toBe(true);
    expect(other.scriptMatches).toBe(false);
    expect(other.reason).toContain('not this covenant');
    const later = selectLiveOutpoint([{ txid: 'cd'.repeat(32), index: 2, scriptHex: lock }], lock);
    expect(later.ok).toBe(false);
    expect(later.outpointHex).toBe('');
    const sim = selectLiveOutpoint([{ txid: '04'.repeat(32), index: 0, scriptHex: lock }], lock);
    expect(sim.ok).toBe(false);
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
  });

  it('names the covenant address and does not invent a coin', () => {
    const missing = covenantLock('');
    expect(missing.ok).toBe(false);
    expect(missing.address).toBe('');
    const lock = covenantLock('51');
    expect(lock.ok).toBe(true);
    expect(lock.address.startsWith('kaspa:p')).toBe(true);
    expect(lock.lockScript).toBe(`aa20${lock.lockScript.slice(4, 68)}87`);
    expect(lock.lockScript).toHaveLength(70);
    const none = selectLiveOutpoint([], lock.lockScript);
    expect(none.ok).toBe(false);
    expect(none.outpointHex).toBe('');
    expect(none.scriptMatches).toBe(false);
    const coin = selectLiveOutpoint([{ txid: 'ab'.repeat(32), index: 0, scriptHex: lock.lockScript }], lock.lockScript);
    expect(coin.scriptMatches).toBe(true);
    expect(JSON.stringify(lock)).not.toContain('covenant-submit');
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
  });

  it('reads an address record without inventing a covenant field', () => {
    const empty = addressRecordFromUtxo(null);
    expect(empty.ok).toBe(false);
    expect(empty.covenantField).toBe(false);
    expect(empty.reason).toContain('does not invent a covenant field');
    const row = {
      address: 'kaspa:example',
      outpoint: { transactionId: 'ab'.repeat(32), index: 0 },
      utxoEntry: {
        amount: '1000',
        scriptPublicKey: { version: 0, scriptPublicKey: 'aa' },
        blockDaaScore: '1',
        isCoinbase: false,
      },
    };
    const record = addressRecordFromUtxo(row);
    expect(record.ok).toBe(true);
    expect(record.covenantField).toBe(false);
    expect(record.fields).toEqual(['transactionId', 'index', 'amount', 'lockingScript', 'blockDaaScore', 'isCoinbase']);
    expect(record.reason).toContain('no covenant field');
    expect(record.reason).toContain('no state bytes');
    expect(Object.prototype.hasOwnProperty.call(record, 'stateBytes')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(row.utxoEntry, 'covenantId')).toBe(false);
    const withField = addressRecordFromUtxo({ ...row, utxoEntry: { ...row.utxoEntry, covenantId: 'aa' } });
    expect(withField.covenantField).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(withField, 'covenantId')).toBe(false);
    const id = 'ab'.repeat(32);
    const copied = addressRecordFromUtxo({ ...row, utxoEntry: { ...row.utxoEntry, covenantId: id.toUpperCase() } });
    expect(copied.covenantField).toBe(true);
    expect(copied.covenantId).toBe(id);
    expect(copied.fields).toContain('covenantId');
    expect(copied.reason).toContain('the node returned');
    expect(Object.prototype.hasOwnProperty.call(copied, 'authorizingInput')).toBe(false);
    const bound = addressRecordFromUtxo({ ...row, utxoEntry: { ...row.utxoEntry, covenantId: id, authorizingInput: 0 } });
    expect(bound.authorizingInput).toBe(0);
    expect(bound.covenantId).toBe(id);
    expect(bound.fields).toContain('authorizingInput');
    expect(bound.reason).toContain('authorizing input');
    expect(bound.reason).toContain('no state bytes');
    const withState = addressRecordFromUtxo({ ...row, utxoEntry: { ...row.utxoEntry, covenantId: id, covenantState: 'ABCD' } });
    expect(withState.stateBytes).toBe('abcd');
    expect(withState.fields).toContain('stateBytes');
    expect(withState.reason).toContain('included the state bytes');
    expect(withState.reason).not.toContain('no state bytes');
    const bogus = addressRecordFromUtxo({ ...row, utxoEntry: { ...row.utxoEntry, authorizingInput: 'none' } });
    expect(Object.prototype.hasOwnProperty.call(bogus, 'authorizingInput')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(record, 'covenantId')).toBe(false);
    expect(JSON.stringify(record)).not.toContain('covenant-submit');
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
  });

  it('keeps the studio button off until an id is indexed', () => {
    const sim = studioButtonState({ entry: 'move', covenantId: '07'.repeat(32), found: true });
    expect(sim.enabled).toBe(false);
    expect(sim.indexed).toBe(false);
    expect(sim.submitted).toBe(false);
    expect(sim.reason).toContain('not an index record');
    const missing = studioButtonState({ entry: 'move', covenantId: 'aa'.repeat(32), found: false });
    expect(missing.enabled).toBe(false);
    expect(missing.indexed).toBe(false);
    expect(missing.reason).toContain('not in the Covex index');
    const move = studioButtonState({ entry: 'move', covenantId: 'aa'.repeat(32), found: true });
    expect(move.indexed).toBe(true);
    expect(move.enabled).toBe(false);
    expect(move.broadcast).toBe(false);
    expect(move.submitted).toBe(false);
    const keep = studioButtonState({ entry: 'keep', covenantId: 'aa'.repeat(32), found: true });
    expect(keep.enabled).toBe(true);
    expect(keep.publishes).toBe(false);
    expect(keep.broadcast).toBe(false);
    expect(keep.submitted).toBe(false);
    expect(keep.reason).toContain('does not submit');
    const absent = entryNamesFromAbi({ contracts: { AgentProbe: { entries: { ping: { dispatch_tag: '81876f37' } } } } });
    expect(absent.ok).toBe(true);
    expect(absent.entries).toEqual(['ping']);
    const missingAbi = entryNamesFromAbi({});
    expect(missingAbi.ok).toBe(false);
    expect(missingAbi.entries).toEqual([]);
    const compiledMove = studioButtonState({ entry: 'move', covenantId: 'aa'.repeat(32), found: true, compiledEntries: ['ping'] });
    expect(compiledMove.enabled).toBe(false);
    expect(compiledMove.entryInContract).toBe(false);
    expect(compiledMove.compiledEntries).toEqual(['ping']);
    expect(compiledMove.witnessHex).toBe('');
    expect(compiledMove.submitted).toBe(false);
    expect(compiledMove.reason).toContain('no entry named move');
    expect(compiledMove.reason).toContain('does not invent a witness');
    const compiledPing = studioButtonState({ entry: 'ping', covenantId: 'aa'.repeat(32), found: true, compiledEntries: ['ping'] });
    expect(compiledPing.enabled).toBe(true);
    expect(compiledPing.entryInContract).toBe(true);
    expect(compiledPing.witnessHex).toBe('0481876f37');
    expect(compiledPing.submitted).toBe(false);
    const ping = studioButtonState({ entry: 'ping', covenantId: 'aa'.repeat(32), found: true });
    expect(ping.enabled).toBe(true);
    expect(ping.indexed).toBe(true);
    expect(ping.submitted).toBe(false);
    expect(ping.broadcast).toBe(false);
    expect(ping.witnessHex).toBe('0481876f37');
    expect(ping.reason).toContain('does not submit');
    expect(JSON.stringify(ping)).not.toContain('node_url');
    expect(JSON.stringify(missing)).not.toContain('covenant-submit');
    expect(agentStudio('keep').enabled).toBe(false);
    const preview = studioSpendPreview();
    const built = unsignedAmountTx(1000);
    const lowered = unsignedAmountTx(900);
    expect(preview.buttonEnabled).toBe(false);
    expect(preview.indexed).toBe(false);
    expect(preview.submitted).toBe(false);
    expect(preview.broadcast).toBe(false);
    expect(preview.fundable).toBe(false);
    expect(preview.witnessHex).toBe(built.witnessHex);
    expect(preview.sighashHex).toBe(built.sighashHex);
    expect(preview.outputState).toBe(1000);
    expect(preview.lowerWitnessHex).toBe(lowered.witnessHex);
    expect(preview.lowerSighashHex).toBe(lowered.sighashHex);
    expect(preview.lowerOutputState).toBe(900);
    expect(preview.lowerWitnessHex).not.toBe(preview.witnessHex);
    expect(preview.reason).toContain('button stays off');
    const signKeep = keepSpendSignRequest();
    expect(signKeep.ok).toBe(true);
    expect(signKeep.sighashHex).toBe(preview.sighashHex);
    expect(signKeep.witnessHex).toBe(preview.witnessHex);
    expect(signKeep.buttonEnabled).toBe(false);
    expect(signKeep.submitted).toBe(false);
    expect(signKeep.broadcast).toBe(false);
    expect(signKeep.txJsonString).not.toContain('node_url');
    const signLower = lowerSpendSignRequest();
    expect(signLower.ok).toBe(true);
    expect(signLower.sighashHex).toBe(preview.lowerSighashHex);
    expect(signLower.witnessHex).toBe(preview.lowerWitnessHex);
    expect(signLower.sighashHex).not.toBe(signKeep.sighashHex);
    expect(signLower.buttonEnabled).toBe(false);
    expect(signLower.submitted).toBe(false);
    expect(signLower.broadcast).toBe(false);
    expect(signLower.txJsonString).not.toContain('node_url');
    const outcome = spendSignOutcome({
      kind: 'keep',
      signed: { inputs: [{ partialSigs: { ['ab'.repeat(32)]: '11'.repeat(64) } }] },
    });
    expect(outcome.hasSignature).toBe(true);
    expect(outcome.posted).toBe(false);
    expect(outcome.submitted).toBe(false);
    expect(outcome.buttonEnabled).toBe(false);
    expect(outcome.reason).toContain('stays off the covenant check');
    expect(outcome.reason).not.toContain('11'.repeat(64));
    const emptyOutcome = spendSignOutcome({ kind: 'lower', signed: {} });
    expect(emptyOutcome.hasSignature).toBe(false);
    expect(emptyOutcome.posted).toBe(false);
    const page = studioPagePreview();
    expect(page.scriptFree).toBe(true);
    expect(page.keepEnabled).toBe(false);
    expect(page.lowerEnabled).toBe(false);
    expect(page.submitted).toBe(false);
    expect(page.html).toContain('>Keep the amount</button>');
    expect(page.html).toContain('>Lower the amount</button>');
    expect(page.html).toContain('disabled');
    expect(page.html).toContain('does not send KAS');
    expect(page.html).toContain(preview.witnessHex);
    expect(page.html).toContain(preview.lowerWitnessHex);
    expect(page.html).toContain(preview.sighashHex);
    expect(page.html).toContain(preview.lowerSighashHex);
    expect(page.html).toContain('The buttons stay off.');
    expect(page.html).toContain('Version 0.');
    expect(page.html).toContain(`Covenant id ${'07'.repeat(32)}.`);
    expect(page.html).toContain('not an index record');
    expect(page.fields).toEqual([]);
    expect(page.coinLocked).toBe(false);
    expect(page.ownerSigned).toBe(false);
    expect(page.submitReturned).toBe(false);
    expect(page.html).toContain('coinLocked false.');
    expect(page.html).toContain('ownerSigned false.');
    expect(page.html).toContain('The keep sighash and the lower sighash are not an owner signature over a coin.');
    const miss = namedSpendMiss(new Error('No wallet connected to sign this transaction.'));
    expect(miss.ownerSigned).toBe(false);
    expect(miss.holdsKey).toBe(false);
    expect(miss.submitted).toBe(false);
    expect(miss.copied).toBe(false);
    expect(miss.reason).toBe('No wallet is connected. This page does not hold a key and does not submit.');
    expect(namedSpendMiss(new Error('rejected')).reason).toContain('does not hold a key');
    expect(JSON.stringify(miss)).not.toMatch(/[0-9a-f]{64}/);
    const badAnswer = walletAnswerOutcome('not a signature');
    expect(badAnswer.ok).toBe(false);
    expect(badAnswer.filled).toBe(false);
    expect(badAnswer.ownerSigned).toBe(false);
    expect(badAnswer.submitted).toBe(false);
    expect(badAnswer.holdsKey).toBe(false);
    expect(badAnswer.reason).toBe('The wallet answer is not a signature. This page does not hold a key and does not submit.');
    expect(walletAnswerOutcome('').reason).toBe('');
    const goodAnswer = walletAnswerOutcome(JSON.stringify({
      xonlyHex: 'cd'.repeat(32),
      signatures: [{ index: 0, signatureHex: '33'.repeat(64) }],
    }));
    expect(goodAnswer.ok).toBe(true);
    expect(goodAnswer.filled).toBe(true);
    expect(goodAnswer.ownerSigned).toBe(false);
    expect(goodAnswer.submitted).toBe(false);
    expect(goodAnswer.pubkeyHex).toBe('cd'.repeat(32));
    expect(goodAnswer.signatureHex).toBe('33'.repeat(64));
    expect(goodAnswer.reason).toContain('The node url is cleared.');
    expect(goodAnswer.reason).toContain('ownerSigned stays false until a coin is locked');
    expect(goodAnswer.reason).toContain('does not submit');
    const quiet = sighashMatchNote({ signatureMatches: false, coinLocked: false });
    expect(quiet.shown).toBe(false);
    expect(quiet.ownerSigned).toBe(false);
    const matched = sighashMatchNote({ signatureMatches: true, coinLocked: false });
    expect(matched.shown).toBe(true);
    expect(matched.ownerSigned).toBe(false);
    expect(matched.submitted).toBe(false);
    expect(matched.reason).toContain('The sighash matched.');
    expect(matched.reason).toContain('no coin is locked');
    expect(matched.reason).toContain('does not submit');
    const idleLaunch = launchReadout(launchSteps(), sighashMatchNote({ signatureMatches: false }));
    expect(idleLaunch.sighashMatched).toBe(false);
    expect(idleLaunch.ownerSigned).toBe(false);
    expect(idleLaunch.reason).toContain('coin locked to the covenant');
    const matchedLaunch = launchReadout(launchSteps(), matched);
    expect(matchedLaunch.sighashMatched).toBe(true);
    expect(matchedLaunch.ownerSigned).toBe(false);
    expect(matchedLaunch.submitted).toBe(false);
    expect(matchedLaunch.reason).toBe(matched.reason);
    const signedBody = covenantExecAttachment({
      pubkeyHex: 'cd'.repeat(32),
      signatureHex: '33'.repeat(64),
      nodeUrl: 'wss://node.example/kaspa',
    });
    expect(signedBody.ok).toBe(true);
    expect(signedBody.nodeUrlSent).toBe(false);
    expect(signedBody.send.node_url).toBeUndefined();
    expect(signedBody.send.signature_hex).toBe('33'.repeat(64));
    const openBody = covenantExecAttachment({ nodeUrl: 'wss://node.example/kaspa' });
    expect(openBody.nodeUrlSent).toBe(true);
    expect(openBody.send.node_url).toBe('wss://node.example/kaspa');
    expect(JSON.stringify(signedBody)).not.toContain('covenant-submit');
    expect(page.html).toContain('submitReturned false.');
    expect(page.html).toContain('This address has no coin.');
    expect(page.html).toContain('does not fund this address');
    expect(page.html).toContain('does not write an index row');
    expect(page.html).toContain('The field list is empty.');
    expect(page.html).not.toContain('The record fields are');
    expect(page.html).not.toMatch(/<script/i);
    expect(JSON.stringify(page)).not.toContain('covenant-submit');
    const ceiling = compileCeiling();
    expect(ceiling.executable).toBe(210);
    expect(ceiling.refused).toBe(46);
    expect(ceiling.silver).toBe(compilingOpcodeButtons().length);
    expect(ceiling.silver + ceiling.script).toBe(210);
    expect(ceiling.fundable).toBe(false);
    expect(ceiling.submitted).toBe(false);
    expect(ceiling.reason).toContain('are not chips');
    expect(ceiling.reason).toContain('does not fund');
    const lanes = compileLaneReading('760481876f37876375516951676a68');
    expect(lanes).toMatchObject({
      readable: true,
      opcodes: 11,
      silver: 8,
      script: 3,
      unwired: 0,
      unwiredNames: [],
      fundable: false,
      execVerified: false,
      submitted: false,
    });
    expect(lanes.reason).toContain('are not chips');
    expect(lanes.reason).toContain('Verification stays unchecked');
    expect(lanes.reason).toContain('does not fund');
    expect(lanes.reason).toContain('does not broadcast');
    const unwired = compileLaneReading('80');
    expect(unwired.readable).toBe(true);
    expect(unwired.unwired).toBe(1);
    expect(unwired.unwiredNames).toEqual(['OpLeft']);
    expect(unwired.execVerified).toBe(false);
    expect(unwired.fundable).toBe(false);
    expect(unwired.submitted).toBe(false);
    expect(unwired.reason).toContain('stays unwired');
    const idle = compileLaneReading('');
    expect(idle.readable).toBe(false);
    expect(idle.execVerified).toBe(false);
    expect(idle.fundable).toBe(false);
    expect(idle.reason).toContain('Compile a script');
    expect(compileLaneReading('4c').readable).toBe(false);
    expect(JSON.stringify(lanes)).not.toContain('covenant-submit');
    expect(JSON.stringify(lanes)).not.toContain('node_url');
    const unwiredList = compileUnwired();
    const chipNames = new Set(compilingOpcodeButtons().map((button) => button.name));
    expect(unwiredList.disabled).toEqual(['OpLeft', 'OpRight', 'Op2Mul', 'Op2Div', 'OpLShift', 'OpRShift']);
    expect(unwiredList.illegal).toEqual(['OpVerIf', 'OpVerNotIf']);
    expect(unwiredList.reserved).toHaveLength(38);
    expect(unwiredList.reserved[0]).toBe('OpUnknown202');
    expect(unwiredList.reserved.at(-1)).toBe('OpInvalidOpCode');
    expect(unwiredList.refused).toBe(46);
    expect(unwiredList.chips).toBe(false);
    expect(unwiredList.fundable).toBe(false);
    expect(unwiredList.submitted).toBe(false);
    expect(unwiredList.reason).toContain('stay unwired');
    expect(unwiredList.reason).toContain('does not add them as chips');
    expect(unwiredList.reason).toContain('does not fund');
    for (const name of [...unwiredList.disabled, ...unwiredList.reserved, ...unwiredList.illegal]) {
      expect(chipNames.has(name)).toBe(false);
    }
    expect(unwiredList.disabled.includes('OpVer')).toBe(false);
    expect(unwiredList.reserved.includes('OpReserved')).toBe(false);
    expect(JSON.stringify(unwiredList)).not.toContain('covenant-submit');
    expect(JSON.stringify(unwiredList)).not.toContain('node_url');
    expect(JSON.stringify(preview)).not.toContain('node_url');
    expect(JSON.stringify(preview)).not.toContain('covenant-submit');
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
  });

  it('groups script spellings and does not add them as chips', () => {
    const spellings = compileScriptSpellings();
    const chipNames = new Set(compilingOpcodeButtons().map((button) => button.name));
    expect(spellings.pushes).toHaveLength(96);
    expect(spellings.pushes[0]).toBe('OpFalse');
    expect(spellings.pushes).toContain('OpData1');
    expect(spellings.pushes).toContain('OpData75');
    expect(spellings.pushes).toContain('OpPushData4');
    expect(spellings.pushes).toContain('Op1Negate');
    expect(spellings.pushes).toContain('OpTrue');
    expect(spellings.pushes.at(-1)).toBe('Op16');
    expect(spellings.pushes).not.toContain('OpReserved');
    expect(spellings.locking).toEqual([]);
    expect(spellings.covenant).toEqual([
      'OpInputCovenantId',
      'OpCovInputCount',
      'OpCovInputIdx',
      'OpCovOutputCount',
      'OpCovOutputIdx',
      'OpOutputCovenantId',
      'OpOutputAuthorizingInput',
    ]);
    expect(spellings.rest).toHaveLength(24);
    expect(spellings.rest).toEqual(expect.arrayContaining([
      'OpReserved', 'OpNop', 'OpVer', 'OpReserved1', 'OpReserved2', 'OpAbs', 'OpMin', 'OpMax',
    ]));
    expect(spellings.rest).not.toContain('OpZkPrecompile');
    expect(spellings.script).toBe(127);
    expect(spellings.chips).toBe(false);
    expect(spellings.fundable).toBe(false);
    expect(spellings.submitted).toBe(false);
    expect(spellings.reason).toContain('are not chips');
    expect(spellings.reason).toContain('scriptPubKey can emit a locking-script opcode');
    expect(spellings.reason).toContain('Those opcodes are rules on this page.');
    expect(spellings.reason).toContain('does not fund');
    const guard = compileChipGuard();
    expect(guard.chips).toBe(83);
    expect(guard.overlap).toEqual([]);
    expect(guard.fundable).toBe(false);
    expect(guard.submitted).toBe(false);
    expect(guard.held).toBeGreaterThan(46);
    expect(guard.reason).toContain('pinned compiler emits its byte');
    expect(guard.reason).toContain('does not fund');
    for (const name of [...spellings.pushes, ...spellings.locking, ...spellings.covenant, ...spellings.rest]) {
      expect(chipNames.has(name)).toBe(false);
    }
    expect(JSON.stringify(spellings)).not.toContain('covenant-submit');
    expect(JSON.stringify(spellings)).not.toContain('node_url');
  });

  it('keeps the three launch steps closed without writing an index row', () => {
    const closed = launchSteps();
    expect(closed.coinLocked).toBe(false);
    expect(closed.ownerSigned).toBe(false);
    expect(closed.submitReturned).toBe(false);
    expect(closed.studioEnabled).toBe(false);
    expect(closed.indexed).toBe(false);
    expect(closed.written).toBe(false);
    expect(closed.fundable).toBe(false);
    expect(closed.submitted).toBe(false);
    expect(closed.reason).toContain('coin locked to the covenant');
    expect(closed.reason).toContain('does not write an index row');
    const typed = launchSteps({ submitTxId: 'bb'.repeat(32), submitReturned: false });
    expect(typed.submitReturned).toBe(false);
    expect(typed.written).toBe(false);
    const mismatch = launchSteps({
      coin: { ok: true, scriptMatches: false, outpointHex: 'aa'.repeat(32), address: 'kaspa:example' },
    });
    expect(mismatch.coinLocked).toBe(false);
    expect(mismatch.address).toBe('kaspa:example');
    const otherScript = launchSteps({
      coin: {
        ok: false,
        mismatch: true,
        scriptMatches: false,
        outpointHex: '',
        address: 'kaspa:pz5s23pwq579m8g5u74kfpata42da6du6qpkks0ueg407nqa4a0ryr8myctq7',
      },
    });
    expect(otherScript.coinLocked).toBe(false);
    expect(otherScript.ownerSigned).toBe(false);
    expect(otherScript.submitReturned).toBe(false);
    expect(otherScript.fundable).toBe(false);
    expect(otherScript.written).toBe(false);
    expect(otherScript.studioEnabled).toBe(false);
    expect(otherScript.reason).toContain('locking script is not this covenant');
    expect(otherScript.reason).toContain('does not use that coin');
    expect(otherScript.reason).toContain('does not write an index row');
    expect(otherScript.covenantField).toBe(null);
    const recorded = launchSteps({
      coin: otherScript && {
        ok: false,
        mismatch: true,
        scriptMatches: false,
        outpointHex: '',
        address: 'kaspa:pz5s23pwq579m8g5u74kfpata42da6du6qpkks0ueg407nqa4a0ryr8myctq7',
      },
      record: { seen: true, covenantField: false },
    });
    expect(recorded.coinLocked).toBe(false);
    expect(recorded.covenantField).toBe(false);
    expect(recorded.fundable).toBe(false);
    expect(recorded.written).toBe(false);
    expect(recorded.studioEnabled).toBe(false);
    expect(recorded.reason).toContain('has no covenant field');
    expect(recorded.reason).toContain('does not invent a covenant field');
    expect(recorded.reason).toContain('does not use that coin');
    expect(recorded.fields).toEqual([]);
    const named = launchSteps({
      coin: {
        ok: false,
        mismatch: true,
        scriptMatches: false,
        outpointHex: '',
        address: 'kaspa:pz5s23pwq579m8g5u74kfpata42da6du6qpkks0ueg407nqa4a0ryr8myctq7',
      },
      record: {
        seen: true,
        covenantField: false,
        fields: ['amount', '1000', 'lockingScript', 'blockDaaScore', 'isCoinbase', 'transactionId', 'index', 'covenantId'],
      },
    });
    expect(named.fields).toEqual(['transactionId', 'index', 'amount', 'lockingScript', 'blockDaaScore', 'isCoinbase']);
    expect(named.coinLocked).toBe(false);
    expect(named.covenantField).toBe(false);
    expect(named.written).toBe(false);
    expect(named.reason).toContain('The record fields are transactionId, index, amount, lockingScript, blockDaaScore, isCoinbase.');
    expect(named.reason).not.toContain('1000');
    expect(named.reason).not.toContain('covenantId');
    expect(JSON.stringify(named.fields)).not.toContain('1000');
    const present = launchSteps({
      coin: { ok: false, mismatch: true, scriptMatches: false, outpointHex: '' },
      record: { seen: true, covenantField: true },
    });
    expect(present.covenantField).toBe(true);
    expect(present.coinLocked).toBe(false);
    expect(present.reason).not.toContain('has no covenant field');
    const simulated = launchSteps({
      coin: { ok: true, scriptMatches: true, outpointHex: '04'.repeat(32) },
      signatureMatches: true,
      signedOutpoint: '04'.repeat(32),
    });
    expect(simulated.coinLocked).toBe(false);
    expect(simulated.ownerSigned).toBe(false);
    const coin = 'ab'.repeat(32);
    const locked = launchSteps({
      coin: { ok: true, scriptMatches: true, outpointHex: coin, address: 'kaspa:locked' },
      signatureMatches: true,
      signedOutpoint: 'ac'.repeat(32),
    });
    expect(locked.coinLocked).toBe(true);
    expect(locked.ownerSigned).toBe(false);
    expect(locked.submitReturned).toBe(false);
    expect(locked.studioEnabled).toBe(false);
    const signed = launchSteps({
      coin: { ok: true, scriptMatches: true, outpointHex: coin },
      signatureMatches: true,
      signedOutpoint: coin,
      submitTxId: 'bb'.repeat(32),
    });
    expect(signed.ownerSigned).toBe(true);
    expect(signed.submitReturned).toBe(false);
    expect(signed.written).toBe(false);
    expect(signed.studioEnabled).toBe(false);
    const returned = launchSteps({
      coin: { ok: true, scriptMatches: true, outpointHex: coin },
      signatureMatches: true,
      signedOutpoint: coin,
      submitReturned: true,
      submitTxId: 'bb'.repeat(32),
    });
    expect(returned.submitReturned).toBe(true);
    expect(returned.studioEnabled).toBe(false);
    expect(returned.indexed).toBe(false);
    expect(returned.written).toBe(false);
    expect(returned.fundable).toBe(false);
    expect(returned.submitted).toBe(false);
    expect(returned.reason).toContain('does not write an index row');
    const simTx = launchSteps({
      coin: { ok: true, scriptMatches: true, outpointHex: coin },
      signatureMatches: true,
      signedOutpoint: coin,
      submitReturned: true,
      submitTxId: '07'.repeat(32),
    });
    expect(simTx.submitReturned).toBe(false);
    const absent = launchSteps({
      coin: {
        ok: false,
        empty: true,
        scriptMatches: false,
        outpointHex: '',
        address: 'kaspa:pps3rljj9tkugqftkvkpw8ly8ex83vasc60x89wkp2t3ea7qf4pccvn4c896q',
      },
    });
    expect(absent.coinLocked).toBe(false);
    expect(absent.ownerSigned).toBe(false);
    expect(absent.submitReturned).toBe(false);
    expect(absent.fundable).toBe(false);
    expect(absent.written).toBe(false);
    expect(absent.studioEnabled).toBe(false);
    expect(absent.reason).toContain('This address has no coin');
    expect(absent.reason).toContain('no covenant field');
    expect(absent.reason).toContain('does not invent a covenant field');
    expect(absent.reason).toContain('does not fund');
    expect(absent.reason).toContain('does not write an index row');
    expect(absent.fields).toEqual([]);
    expect(absent.covenantField).toBe(null);
    const stale = launchSteps({
      coin: {
        ok: false,
        empty: true,
        mismatch: true,
        scriptMatches: false,
        outpointHex: '',
        address: 'kaspa:pps3rljj9tkugqftkvkpw8ly8ex83vasc60x89wkp2t3ea7qf4pccvn4c896q',
      },
      record: {
        seen: true,
        covenantField: false,
        fields: ['amount', 'lockingScript', '1000'],
      },
    });
    expect(stale.fields).toEqual([]);
    expect(stale.coinLocked).toBe(false);
    expect(stale.covenantField).toBe(null);
    expect(stale.fundable).toBe(false);
    expect(stale.written).toBe(false);
    expect(stale.reason).toContain('This address has no coin');
    expect(stale.reason).not.toContain('The record fields are');
    expect(stale.reason).not.toContain('1000');
    const unnamed = launchSteps({ coin: { ok: false, empty: true, address: '' } });
    expect(unnamed.reason).toContain('coin locked to the covenant');
    expect(JSON.stringify(closed)).not.toContain('covenant-submit');
    expect(JSON.stringify(closed)).not.toContain('node_url');
  });

  it('decides an index row without writing one', () => {
    const empty = indexDecision({});
    expect(empty.allowed).toBe(false);
    expect(empty.written).toBe(false);
    expect(empty.submitted).toBe(false);
    const sim = indexDecision({ txId: 'bb'.repeat(32), covenantId: '07'.repeat(32) });
    expect(sim.allowed).toBe(false);
    expect(sim.written).toBe(false);
    expect(sim.reason).toContain('simulation id');
    const same = indexDecision({ txId: 'aa'.repeat(32), covenantId: 'AA'.repeat(32) });
    expect(same.allowed).toBe(false);
    expect(same.reason).toContain('not a covenant id');
    const short = indexDecision({ txId: 'abcd', covenantId: 'aa'.repeat(32) });
    expect(short.allowed).toBe(false);
    const pair = indexDecision({ txId: `BB${'b'.repeat(62)}`, covenantId: 'aa'.repeat(32) });
    expect(pair.allowed).toBe(true);
    expect(pair.written).toBe(false);
    expect(pair.submitted).toBe(false);
    expect(pair.reason).toContain('does not write the row');
    expect(pair.posted).toBe(false);
    expect(JSON.stringify(pair)).not.toContain('covenant-submit');
    const txId = 'bb'.repeat(32);
    const body = covenantPostBody({
      entry: 'move',
      scriptHex: '00',
      witnessHex: '',
      sighashHex: '',
      txId,
      covenantId: 'aa'.repeat(32),
      nodeUrl: 'wss://node.example',
    });
    expect(Object.keys(body)).toEqual(['entry', 'script_hex', 'signature', 'witness_hex', 'sighash_hex']);
    expect(JSON.stringify(body)).not.toContain(txId);
    expect(JSON.stringify(body)).not.toContain('node_url');
    expect(body.signature).toBe('');
    expect(agentCall({ step: 'post' }).submitted).toBe(false);
  });
});
