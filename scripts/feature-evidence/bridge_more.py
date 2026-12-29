"""Reconcile creator SDK requests with isolated event-host results and refusal behavior."""
import argparse
from pathlib import Path

from check import ROOT, digest, encode, require
from public_routes import measure_routes
from studio import binding


PROBE = Path(__file__).with_name('bridge-more-probe.mjs')
FRONT = ROOT/'frontend'
LIB = FRONT/'src/lib'
PLATFORM = LIB/'platform'
HOST = FRONT/'src/sites/CreatorEventPage.jsx'
SDK = FRONT/'public/site-sdk/v1.js'
PID, CID, TX = 'ab'*32, 'cd'*32, 'ef'*32
AMOUNT = '9007199254740993'
PLAYER = 'ff'*32  # invalid key material, for a local mute preference only
INCOMPLETE = 'Some current output details are missing. Check the node and try again.'


def ok(value, **observed):
    return dict(result=value, entered=1, replies=1, **observed)


def error(message, **observed):
    return dict(error=message, entered=1, replies=1, **observed)


def stale(**observed):
    return dict(error='No answer from the Covex page.', entered=0, replies=0, **observed)


def invalid(name, reason, **observed):
    return dict(error='Bad params for '+name+': '+reason+'.', entered=0, replies=1, **observed)


def contracts():
    """Expected results are specified independently of the observer and any packet."""
    result = {}
    bridge = binding(PLATFORM/'bridge.js')
    host, sdk, probe = binding(HOST), binding(SDK), binding(PROBE)
    modules = dict(storage='siteStorage', store='viewerStore', history='siteHistory',
                   net='netBridge', chat='chat/bridge')
    helpers = dict(
        chain=['api', 'eventCoins', '../composer/nowDaa'],
        registry=['api', 'eventCoins', 'descendantCoins', 'companions'],
        attest=['api', 'attest'], steps=['stepReadings', 'keeper', 'codec', 'api', '../composer/nowDaa'],
        wallet=['walletBridge'], chat=['chat/keys', 'chat/tx', 'chat/messages'],
    )

    def add(name, purpose, positive, negative):
        group = name.partition('.')[0]
        source = PLATFORM/(modules[group]+'.js') if group in modules else HOST
        if name == 'wallet.info':
            source = PLATFORM/'walletBridge.js'
        entry = "'"+name+"':"
        require(entry in source.read_text(), 'missing event implementation '+name)
        key = 'bridge:'+name
        require(key not in result, 'duplicate bridge evidence '+name)
        live = dict(method=name, sdkSha256=sdk['sha256'], emittedHandler=True,
                    isolatedReplayMatched=True, liveWalletRequests=0, liveMutations=0)
        result[key] = dict(
            version='covex.creator-bridge.v1', owner='Creator event runtime', entry=entry,
            implementation=binding(source), host=host, sdk=sdk, validator=bridge,
            dependencies=[binding((PLATFORM/(f+'.js')).resolve()) for f in helpers.get(group, [])],
            expectedSource=purpose,
            boundary=('Use the candidate SDK, host source and an isolated message channel. External reads, '
                      'browser APIs and all local state are fixtures. Require the shipped SDK and emitted '
                      'handlers on the served build and repeat both cases offline. No real account, identity, '
                      'signature, network action or settlement. This check does not exercise a browser.'),
            liveMode='read-only',
            cases={case:dict(observer='native', test=probe, expected=expected)
                   for case, expected in [('positive', positive), ('negative', negative), ('live', live)]})

    prefix = 'live:'+PID+'\0'
    neighbors = {'preview:'+PID+'\0draft':'preview', 'live:'+CID+'\0draft':'other'}
    live = {prefix+'draft':dict(page=2), prefix+'ls:theme':'mint', prefix+'ls:flag':False}
    initial = neighbors | live
    without = {k:v for k,v in initial.items() if k != prefix+'draft'}
    add('storage.get', 'Return the requested JSON document. Reject an empty key before storage access.',
        ok(dict(page=2), contents=initial),
        invalid('storage.get', 'a key of 1 to 200 plain characters', contents=initial))
    add('storage.set', 'Persist only the visible slice of a byte array. Reject a 201-character key.',
        ok(True, contents=without | {prefix+'draft':{'0':2, '1':254}}),
        invalid('storage.set', 'a key and a value (text, number, JSON or bytes up to 8 MB)', contents=initial))
    add('storage.delete', 'Remove only the named live value and preserve both neighboring scopes.',
        ok(True, contents=without), invalid('storage.delete', 'a key', contents=initial))
    for action, purpose, value in [
        ('keys', 'List only keys under this project and scope.', ['draft','ls:theme','ls:flag']),
        ('clear', 'Clear only this event’s live data.', True),
        ('text', 'Expose only text entries with the local storage prefix removed.', dict(theme='mint')),
        ('estimate', 'Count UTF-16 keys, encoded JSON and primitive bytes against the 50 MiB quota.',
         dict(used=76, quota=50*1024*1024, keys=3)),
    ]:
        add('storage.'+action, purpose+' Surface a failed read without deleting data.',
            ok(value, contents=neighbors if action == 'clear' else initial),
            error('Storage unavailable', contents=initial))

    guest = dict(mode='guest')
    reader = dict(mode='day', panel='history')
    unchanged = dict(writes=0, reader=reader, guest=guest)
    blocked = error('This browser would not keep the value (storage is full or blocked).', **unchanged)
    add('store.get', 'Use the normalized viewer slot and reject a malformed preference key.',
        ok('day', **unchanged),
        invalid('store.get', 'a key of 1 to 64 letters, digits, dot, dash, colon or underscore', **unchanged))
    add('store.set', 'Overwrite one viewer preference, retaining the rest. Report a blocked write.',
        ok(True, writes=1, reader=dict(reader, mode='night'), guest=guest), blocked)
    add('store.delete', 'Delete one viewer preference, preserving guest data. Report a blocked write.',
        ok(True, writes=1, reader=dict(panel='history'), guest=guest), blocked)
    add('store.keys', 'Include text lengths and keep guest and viewer preference lists separate.',
        ok([dict(key='mode', size=3), dict(key='panel', size=7)], **unchanged),
        ok([dict(key='mode', size=5)], **unchanged))

    base = '/api/site-history/'+PID
    state = dict(indexed=2, waiting=1, capped=True, indexing=True)
    add('history.list', 'Encode the cursor and filter, preserve exact deposit strings and reject excessive limits.',
        ok(dict(state=state, total=2, items=[dict(txid=TX, kind='move', deposited=AMOUNT)], next='41-'+CID),
           paths=[base+'?limit=2&before=42-'+TX+'&address=reader+A&kind=move']),
        invalid('history.list', 'limit 1 to 200, before from a previous answer, address, kind start, move or end', paths=[]))
    add('history.stats', 'Preserve the index state and exact totals. Never present an unavailable read as zero.',
        ok(dict(state=state, stats=dict(txs=2, deposited=AMOUNT, received='125000000')), paths=[base+'/stats']),
        error('History unavailable', paths=[base+'/stats']))
    add('history.leaderboard', 'Pass through the requested measure and time range. Reject unsupported ordering.',
        ok(dict(state=state, by='deposited', rows=[dict(address='reader A', deposited=AMOUNT)]),
           paths=[base+'/leaderboard?by=deposited&limit=10&since=1000&until=2000']),
        invalid('history.leaderboard', 'by received, deposited, moves or spent, limit 1 to 100, since and until in milliseconds', paths=[]))
    add('net.get', 'Request public data via a credential-free GET without following redirects. Refuse private paths.',
        ok(dict(status=200, ok=True, json=dict(count=3), text=''),
           requests=[dict(url='/api/explore?limit=3', method='GET', credentials='omit', redirect='error',
                          accept='application/json, text/plain')]),
        error('net.get: that area of the API is not readable from an event.', requests=[]))

    empty = dict(reads=[], muted=None, slots=0)
    muted = dict(reads=[], muted=[PLAYER], slots=1)
    add('chat.cost', 'Check the reviewed relay-fee estimates in integer sompi and ignore detached frames.',
        ok(dict(per_message_sompi='237000', per_message_floor_sompi='205700', largest_message_sompi='289000',
                fund_default_sompi='20000000', min_balance_sompi='3000000', max_text_bytes=500,
                messages_per_default_fund=71), **empty), stale(**empty))
    add('chat.key', 'An empty room reports an unlinked reader without creating a key. Require a room name.',
        ok(dict(ready=False, linked=False), **empty),
        invalid('chat.key', 'room (1 to 64 characters) and seat (1 to 32)', **empty))
    reads = dict(empty, reads=[dict(room='lobby', after=7)])
    add('chat.read', 'Preserve the room and cursor and discard a read if the active account changes in flight.',
        ok(dict(room='lobby', roster=[], messages=[], next=9), **reads),
        error('The active chat account changed.', **reads))
    add('chat.mute', 'Persist a normalized mute preference and reject a malformed identifier before writing.',
        ok(dict(muted=[PLAYER]), **muted), invalid('chat.mute', 'player (a wallet key) and on', **empty))
    add('chat.muted', 'Return only the current viewer’s existing mute preferences.',
        ok(dict(muted=[PLAYER]), **muted), ok(dict(muted=[]), **muted))

    info = dict(connected=True, address='invalid display account', xonly='invalid display key',
                network='mainnet', wallet='Reader', can_sign_covenant=False,
                reason='This wallet cannot sign covenant coins here.')
    offline = dict(connected=False, address='', xonly='', network='mainnet', wallet='',
                   can_sign_covenant=False, reason='No wallet is connected.')
    add('wallet.info', 'Report limited capability and disconnected state without opening a provider.', ok(info), ok(offline))
    add('wallet.address', 'Read an existing synthetic account and require an explicit gesture when disconnected.',
        ok(dict(address=info['address'], xonly=info['xonly']), trace=[]), error('Connect a wallet first.', trace=[]))
    add('wallet.connect', 'Reuse existing display metadata or refuse a gestureless connection. Never open a provider.',
        ok(info, trace=[]), error('Connect a wallet first.', trace=[]))

    add('ui.toast', 'Constrain notification length and invoke the host callback exactly once.',
        ok(True, trace=['Saved locally']), invalid('ui.toast', 'text up to 200 characters', trace=[]))
    add('ui.copy', 'Acknowledge copying only after the clipboard accepts the text.',
        ok(True, trace=['Event notes']), error('Clipboard unavailable', trace=[]))
    add('ui.haptic', 'Round and clamp durations and preserve an unavailable-device result.',
        ok(True, trace=[[13,0,1000]]), ok(False, trace=[[13,0,1000]]))
    add('ui.resize', 'Enforce the event minimum height and reject heights above 20,000 pixels.',
        ok(True, trace=[360]), invalid('ui.resize', 'height in pixels', trace=[]))
    add('ui.open', 'Normalize the destination and preserve a declined navigation. No prompt without activation.',
        ok(dict(opened=False), trace=['https://example.invalid/Read%20this']),
        error('A link opens only from a tap in the event.', trace=[]))
    add('ui.download', 'Decode exact file bytes, remove the element and release the object URL. Refuse an unsupported MIME type.',
        ok(True, trace=['a',['blob:fixture','draft.txt','noopener'],'remove',4000,'blob:fixture',['text/plain','Notes']]),
        invalid('ui.download', 'name, an allowed type and base64 up to 8 MB', trace=[]))
    add('page.back', 'Request one history traversal and ignore detached frames.', ok(True, trace=['back']), stale(trace=[]))
    add('page.explore', 'Return to Explore at the canonical root and ignore detached frames.', ok(True, trace=['/']), stale(trace=[]))
    add('live.state', 'Report the current event stream state, including closure.', ok('open', trace=[]), ok('closed', trace=[]))

    addr = ['/api/address/kaspa%3A'+'0'*61+'/utxos']
    add('chain.utxos', 'Keep exact amounts and output indexes and reject duplicate outpoints.',
        ok([dict(txid=TX, index=4, amount=AMOUNT, daa='299', script='aa', covenant_id=CID)], trace=addr),
        error(INCOMPLETE, trace=addr))
    coin = ['/api/platform/coins/'+CID]
    add('chain.coin', 'Use the requested covenant and surface a missing coin without substitution.',
        ok(dict(covenant_id=CID, value_sompi=AMOUNT), trace=coin), error('Coin unavailable', trace=coin))
    tx = ['https://api.kaspa.org/transactions/'+TX+'?resolve_previous_outpoints=no']
    add('chain.tx', 'Normalize output order and exact amounts. Reject incomplete positional indexes.',
        ok(dict(txid=TX, accepted=True, block_time=5000, payload='ab', inputs=[], outputs=[
            dict(amount='10000', script='aa', covenant_id=None, authorizing_input=None),
            dict(amount=AMOUNT, script='ff', covenant_id=None, authorizing_input=None)]), trace=tx),
        error('Incomplete transaction index.', trace=tx))
    add('chain.tip', 'Read the requested mainnet score, confirm its timestamp and refuse stale observations.',
        ok(dict(daa='300', sampledDuringCall=True), trace=['/api/status']),
        error('The node reading is stale. Refresh to check the chain again. Last successful node read 10000 seconds ago.',
              trace=['/api/status']))
    project = '/api/platform/projects/'+PID
    instances = project+'/instances'
    filtered = instances+'?contract=Book'
    add('registry.instances', 'Read the selected contract and inspect descendants. Reject truncated output lists.',
        ok([dict(contract='Book', txid=TX, index=0, unspent=True, value=AMOUNT, covenant_id=CID)],
           trace=[filtered, instances]), error(INCOMPLETE, trace=[filtered]))
    add('registry.project', 'Return the host project to the active frame only.',
        ok(dict(id=PID, record=dict(name='Field notes', contracts=[dict(name='Book')])), trace=[]), stale(trace=[]))
    add('registry.companions', 'Normalize compiled companion metadata and exclude empty companion references.',
        ok([dict(name='Page', companion_of='Book', source='', ctor_args=[], code_prefix_hex='01',
                 code_suffix_hex='02', state_fields=[], state_len=0, state_offset=0, entries={},
                 code_hash='0001feff', script_hash='', script_hex='', source_sha256='', compiler_sha256='')], trace=[]),
        ok([], trace=[]))
    add('attest.list', 'Apply the requested prefix, discard unsigned claims and reject undeclared sources.',
        ok(dict(label='reading', pubkey=PLAYER, hash='blake2b256', items=[]),
           trace=[project+'/attestations/reading?prefix=value%3A']),
        error('This event declares no attester with that label.', trace=[]))
    step_reads = ['/api/status', instances]
    add('steps.due', 'At the inclusive score boundary expose only the due action. Reject an inconsistent observed script.',
        ok([dict(label='Continue', contract='Book', covenant_id=CID)], trace=step_reads),
        error('Current outputs are incomplete. Refresh the event before running a step.', trace=step_reads))
    return result


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure_routes(args.bundle, args.directory, PROBE, contracts)
    print('Offline creator bridge cases', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
