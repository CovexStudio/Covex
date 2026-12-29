"""Check an exported grant-042 rehearsal offline. Python 3 standard library only."""
import hashlib
import json
import re
import sys


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def unique(pairs):
    require(len(pairs) == len(dict(pairs)), 'Duplicate field')
    return dict(pairs)


def same(left, right):
    return json.dumps(left) == json.dumps(right)


def reconstruct(kit, expected_history=None):
    require(list(kit) == ['schema', 'plan', 'events', 'checksum'] and
            kit['schema'] == 'covex.local.settlement.v1', 'Unsupported kit version')
    plan = kit['plan']
    require(plan.get('inputs') == ['community:1000', 'vote:Mira:042', 'vote:Leo:042'],
            'Missing or changed input. Restore opening credits and both votes for grant 042.')
    require(same(plan, dict(program='covex.vprog.grants.v1', network='fictional',
            lane='treasury/042', history='origin/1', grantId='042', recipient='River Workshop',
            total=1000, amount=250, inputs=plan['inputs'], approvalsRequired=2,
            costUnit='fictional sponsor credit', lifetimeMs=120000)), 'Wrong model, target or limits')
    events = kit['events']
    require(type(events) is list and len(events) <= 128, 'Incomplete or excessive history')
    # Replay a ledger of three balances. Each accepted operation moves exactly 250.
    balances = [plan['total'], 0, 0]
    review = pending = None
    clock = fees = proofs = 0
    quote = 1
    receipts = []
    for seq, event in enumerate(events, 1):
        phase = len(receipts)
        at, action = event['at'], event['action']
        require(type(at) is int and clock <= at <= 9007199254620991, 'Clock or event order invalid')
        clock = at
        expected = dict(seq=seq, at=at, action=action)
        require(not pending or action in ['receipt', 'reprice'], 'Unresolved intent cannot be superseded')
        require(seq < 128 or action == 'receipt', 'Last event reserved for a receipt')
        if action == 'review':
            require((not review or at >= review['expires']) and phase < 2 and seq <= 126,
                    'Unexpected review')
            fee, proof = {1: [(3, 0), (5, 7)], 2: [(5, 0), (7, 9)]}[quote][phase]
            review = dict(step=phase+1, revision=quote, grant='042',
                          input=receipts[-1] if phase else plan['history'],
                          recipient=plan['recipient'], output=['reserved:250', 'recipient:250'][phase],
                          amount=250, fee=fee, proofCost=proof,
                          intent='042/%d/%d' % (phase+1, seq), expires=at+120000)
            expected['terms'] = review
        elif action == 'reprice':
            require(phase < 2 and quote == 1, 'Unexpected quote')
            quote, review = 2, None
        elif action in ['submit', 'cancel']:
            require(review and (action == 'cancel' or at < review['expires']), 'Absent or expired review')
            expected['intent'] = review['intent']
            pending = review if action == 'submit' else None
            review = None
        elif action == 'receipt':
            require(pending and balances[phase] >= 250, 'Missing intent or insufficient credits')
            expected['intent'] = pending['intent']
            expected['receipt'] = 'local/' + pending['intent'] + '/' + pending['output']
            receipts.append(expected['receipt'])
            balances[phase] -= 250
            balances[phase+1] += 250
            fees += pending['fee']
            proofs += pending['proofCost']
            pending = None
        elif action == 'invalidate':
            require(phase > 0 and balances[phase] >= 250, 'No checkpoint to remove')
            expected['removed'] = receipts.pop()
            balances[phase] -= 250
            balances[phase-1] += 250
            review = None
        else:
            raise ValueError('Unknown event')
        require(same(event, expected), 'Changed event or missing receipt at position %d' % seq)
    raw_events = json.dumps(events, separators=(',', ':')).encode()
    require(hashlib.sha256(raw_events).hexdigest() == kit['checksum'], 'Public history changed or truncated')
    if expected_history is not None:
        require(expected_history == kit['checksum'],
                'History differs from the saved checkpoint. Restore the matching public kit.')
    require(sum(balances) == 1000 and min(balances) >= 0, 'Balances do not reconcile')
    exit_path = 'wait' if pending else ['retain', 'return', 'received'][len(receipts)]
    return dict(ok=True, model='fictional credits only', grant='042', payee=plan['recipient'],
                available=balances[0], reserved=balances[1], recipient=balances[2], fees=fees,
                proofCosts=proofs, pending=pending, receipts=receipts, realSettlement=False,
                history=kit['checksum'], historyMatched=expected_history is not None,
                exit=exit_path, instruction={
                    'retain': 'Treasury retains 1000. No transfer or return is needed.',
                    'return': 'Only the treasury can reclaim 250. Returning it restores 1000 available.',
                    'received': 'River Workshop holds 250 in this model. No second claim is allowed.',
                    'wait': 'Missing receipt. Recover the exact ordered record before any exit.',
                }[exit_path])


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2 or (len(sys.argv) == 4 and sys.argv[2] == '--expect-history'),
                'Use python3 treasuryExit.py treasury-042.json [--expect-history CHECKSUM]')
        expected_history = sys.argv[3] if len(sys.argv) == 4 else None
        source = sys.stdin.buffer if sys.argv[1] == '-' else open(sys.argv[1], 'rb')
        raw = source.read(131073)
        require(len(raw) <= 131072, 'Kit exceeds the size limit')
        text = raw.decode('utf-8')
        kit = json.loads(text, object_pairs_hook=unique)
        # Match the browser's canonical public format. This fixed vocabulary
        # has only plain ASCII tokens, including the space in the recipient.
        require('\\' not in text, 'Unexpected escape in public record')
        compact = re.sub(r'"[^"]*"|\s+', lambda m: m[0] if m[0][0] == '"' else '', text)
        require(compact == json.dumps(kit, separators=(',', ':')), 'Ambiguous public record')
        print(json.dumps(reconstruct(kit, expected_history), indent=2))
    except (ValueError, KeyError, TypeError, AttributeError, OSError, RecursionError) as error:
        reason = str(error) if type(error) is ValueError else 'Invalid kit or missing public history'
        print(json.dumps(dict(ok=False, error=reason, exit=None, realSettlement=False)))
        sys.exit(1)
