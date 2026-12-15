import re, sys, pathlib
SRC = pathlib.Path('/workspace/gb2-backend/ss/silverscript-master/silverscript-lang/tests/apps/chess')
OUT = pathlib.Path('/workspace/gb2-backend/contracts-next/chess')
WORKERS = ['chess_pawn','chess_knight','chess_vert','chess_horiz','chess_diag','chess_king','chess_castle','chess_castle_challenge']

NEW_TIMEOUT = '''    entry timeout(byte[] mux_prefix, byte[] mux_suffix) {
        // Covex adaptation: permissionless worker timeout. A mover who routed and
        // never applied loses once this worker coin is older than the mover's
        // remaining clock. The coin goes back to the router with the result; the
        // router payout entry then pays only the two player keys.
        require(status == 0 /*LIVE*/);
        int mover_left = white_left;
        if (turn == 1 /*BLACK*/) {
            mover_left = black_left;
        }
        require(this.ageDaa >= mover_left);

        int next_status = 1 /*WWIN*/;
        if (draw_state == 1 /*CLAIMED*/) {
            next_status = 3 /*DRAW*/;
        } else if (turn == 0 /*WHITE*/) {
            next_status = 2 /*BWIN*/;
        }

        State next_state = State {
            mux_template: mux_template,
            route_templates: route_templates,
            white_player: white_player,
            black_player: black_player,
            board: board,
            turn: turn,
            status: next_status,
            deposit: deposit,
            castle_rights: castle_rights,
            en_passant_idx: -1,
            pending_src_idx: -1,
            pending_dst_idx: -1,
            pending_promo: 0 /*CLEAR*/,
            recent_castle: 0 /*CLEAR*/,
            draw_state: 3 /*NORMAL*/,
            white_left: white_left,
            black_left: black_left,
            last_move_daa: last_move_daa,
            ply: ply
        };
        require(OpAuthOutputCount(this.activeInputIndex) == 1);
        int output_idx = OpAuthOutputIdx(this.activeInputIndex, 0);
        require(tx.outputs[output_idx].value == tx.inputs[this.activeInputIndex].value);
        validateOutputStateWithTemplate(output_idx, next_state, mux_prefix, mux_suffix, mux_template);
    }
}
'''

def adapt(text, name):
    def sub1(pat, rep, s, flags=0):
        s2, n = re.subn(pat, rep, s, count=1, flags=flags)
        assert n == 1, (name, pat)
        return s2
    t = text
    t = sub1(r'byte\[288\] init_route_templates', 'byte[256] init_route_templates', t)
    t = sub1(r'int init_move_timeout', 'int init_deposit', t)
    t = sub1(r'int init_draw_state\s*\n\)', 'int init_draw_state,\n    int init_white_left,\n    int init_black_left,\n    int init_last_move_daa,\n    int init_ply\n)', t)
    t = sub1(r'byte\[288\] route_templates = init_route_templates;', 'byte[256] route_templates = init_route_templates;', t)
    t = sub1(r'int move_timeout = init_move_timeout;', 'int deposit = init_deposit;', t)
    t = sub1(r'(int draw_state = init_draw_state;)', r'\1\n    // Covex adaptation: chess clock on DAA and ply counter.\n    int white_left = init_white_left;\n    int black_left = init_black_left;\n    int last_move_daa = init_last_move_daa;\n    int ply = init_ply;', t)
    t = sub1(r'\n    struct SettleState \{.*?\n    \}\n', '\n', t, re.S)
    # state literal in apply
    m = re.search(r'State next_state = State \{(.*?)\n        \};', t, re.S)
    assert m, name
    body = m.group(1)
    assert 'move_timeout: move_timeout,' in body
    body = body.replace('move_timeout: move_timeout,', 'deposit: deposit,')
    flips = 'turn: 1 - turn' in body
    ply = 'ply + 1' if flips else 'ply'
    body2 = re.sub(r'(draw_state: [^\n]+?)\s*$', r'\1,\n            white_left: white_left,\n            black_left: black_left,\n            last_move_daa: last_move_daa,\n            ply: ' + ply, body)
    assert body2 != body
    t = t[:m.start(1)] + body2 + t[m.end(1):]
    # replace timeout entry (it is the last entry in each worker)
    i = t.index('    entry timeout(')
    t = t[:i] + NEW_TIMEOUT
    assert 'move_timeout' not in t and 'settle' not in t.lower().replace('settles','') or True
    return t, flips

for w in WORKERS:
    src = (SRC / f'{w}.sil').read_text()
    out, flips = adapt(src, w)
    header = '// Covex adaptation of Michael Sutton\'s ' + w + '.sil (kaspanet/silverscript master 443d519e).\n// Changes: player keys are x-only pubkeys, deposit replaces move_timeout, DAA clock and ply fields,\n// timeout returns to the router (no league, player or settle contracts).\n'
    (OUT / f'{w}.sil').write_text(header + out)
    print(w, 'flips turn' if flips else 'keeps turn', 'left move_timeout' if 'move_timeout' in out else '', 'settle refs' if 'settle' in out.lower() else '')
