//! (user 7:00 PM step 4): the next state each Covex chess script demands, mirrored from
//! contracts-next/chess (chess_mux.sil route, the eight workers' apply). Pure std, no crate deps,
//! so the chess engine harness includes this same file and replays every step in the script
//! engine. The scripts stay the judge of legality: a move this file accepts that a script refuses
//! fails the engine check before anything can be sent.
#![allow(dead_code)]

pub const PAWN: usize = 0;
pub const KNIGHT: usize = 1;
pub const VERT: usize = 2;
pub const HORIZ: usize = 3;
pub const DIAG: usize = 4;
pub const KING: usize = 5;
pub const CASTLE: usize = 6;
pub const PREP: usize = 7;
pub const MUX: usize = 8;

/// The game fields of a mux or worker state (templates, players, deposit, fee and owner
/// pass through unchanged and are not mirrored).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct G {
    pub board: [u8; 64],
    pub turn: i64,
    pub status: i64,
    pub castle: [u8; 4],
    pub ep: i64,
    pub psrc: i64,
    pub pdst: i64,
    pub ppromo: i64,
    pub rcastle: i64,
    pub draw: i64,
    pub wl: i64,
    pub bl: i64,
    pub lmd: i64,
    pub ply: i64,
}

pub const START_BOARD: [u8; 64] = {
    let mut b = [0u8; 64];
    let back = [4u8, 2, 3, 5, 6, 3, 2, 4];
    let mut x = 0;
    while x < 8 {
        b[x] = back[x];
        b[8 + x] = 1;
        b[48 + x] = 9;
        b[56 + x] = back[x] + 8;
        x += 1;
    }
    b
};

impl G {
    pub fn start(clock: i64, start_daa: i64) -> G {
        G {
            board: START_BOARD,
            turn: 0,
            status: 0,
            castle: [1, 1, 1, 1],
            ep: -1,
            psrc: -1,
            pdst: -1,
            ppromo: 0,
            rcastle: 0,
            draw: 3,
            wl: clock,
            bl: clock,
            lmd: start_daa,
            ply: 0,
        }
    }
}

fn need(c: bool, why: &'static str) -> Result<(), &'static str> {
    if c {
        Ok(())
    } else {
        Err(why)
    }
}
fn is_white(p: u8) -> bool {
    (1..=6).contains(&p)
}
fn is_black(p: u8) -> bool {
    (9..=14).contains(&p)
}

/// ChessMux.route: the worker (or, for selector 8, the mux) state it must output.
#[allow(clippy::too_many_arguments)]
pub fn route(
    g: &G,
    sel: usize,
    from: (i64, i64),
    to: (i64, i64),
    promo: i64,
    action: i64,
    elapsed: i64,
    last_daa: i64,
) -> Result<G, &'static str> {
    need(g.status == 0, "The game is over.")?;
    need(elapsed >= 0, "Elapsed time cannot be negative.")?;
    need(
        last_daa == g.lmd + elapsed,
        "The move time must equal the last move time plus the elapsed time.",
    )?;
    let mut n = g.clone();
    if g.turn == 0 {
        need(elapsed < g.wl, "White has no time left for this move.")?;
        n.wl = g.wl - elapsed;
    } else {
        need(elapsed < g.bl, "Black has no time left for this move.")?;
        n.bl = g.bl - elapsed;
    }
    need(sel <= MUX, "Unknown route.")?;
    need((0..=4).contains(&action), "Unknown side action.")?;
    n.lmd = last_daa;
    n.psrc = -1;
    n.pdst = -1;
    n.ppromo = 0;
    n.rcastle = 0;
    if sel == MUX {
        need(
            from == (-1, -1) && to == (-1, -1) && promo == 0,
            "A side action carries no move.",
        )?;
        n.ep = -1;
        match action {
            2 => {
                need(
                    g.draw == 3 && g.rcastle == 0,
                    "A draw can be claimed only from normal play.",
                )?;
                n.turn = 1 - g.turn;
                n.draw = 1;
                n.ply = g.ply + 1;
            }
            3 => {
                n.status = 2 - g.turn;
                n.draw = 3;
            }
            4 => {
                need(
                    g.draw + g.turn == 5,
                    "There is no draw offer from the other player to accept.",
                )?;
                n.status = 3;
                n.draw = 3;
            }
            _ => return Err("This side action needs a move."),
        }
        return Ok(n);
    }
    let on = |v: i64| (0..8).contains(&v);
    need(
        on(from.0) && on(from.1) && on(to.0) && on(to.1),
        "Squares are on the 8 by 8 board.",
    )?;
    need(
        promo == 0 || (sel == PAWN && (2..=5).contains(&promo)),
        "Only a pawn move promotes, to a knight, bishop, rook or queen.",
    )?;
    need(
        action == 0 || action == 1,
        "A move may only carry a draw offer.",
    )?;
    need(
        g.draw >= 3 || sel <= KING,
        "During a draw claim only ordinary moves are allowed.",
    )?;
    need(
        action == 0 || (sel <= CASTLE && g.draw >= 3),
        "A draw offer rides only on a normal move.",
    )?;
    if g.draw > 3 {
        n.draw = 3;
    }
    if action == 1 {
        n.draw = 4 + g.turn;
    }
    if sel == PREP {
        need(g.rcastle != 0, "A castle challenge follows a castle only.")?;
        n.rcastle = g.rcastle;
    }
    n.psrc = from.1 * 8 + from.0;
    n.pdst = to.1 * 8 + to.0;
    n.ppromo = promo;
    Ok(n)
}

/// The worker a move needs, from the piece on the source square (castling is selector 6).
pub fn selector_for(
    board: &[u8; 64],
    from: (i64, i64),
    to: (i64, i64),
) -> Result<usize, &'static str> {
    let p = board[(from.1 * 8 + from.0) as usize];
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    let base = if p > 8 { p - 8 } else { p };
    Ok(match base {
        1 => PAWN,
        2 => KNIGHT,
        3 => DIAG,
        4 | 5 if dx == 0 && dy != 0 => VERT,
        4 | 5 if dy == 0 && dx != 0 => HORIZ,
        5 if dx.abs() == dy.abs() && dx != 0 => DIAG,
        6 if from.0 == 4 && dy == 0 && dx.abs() == 2 => CASTLE,
        6 => KING,
        0 => return Err("There is no piece on that square."),
        _ => return Err("That piece cannot move that way."),
    })
}

/// A worker's apply. Returns the next state and, for the castle challenge prep (selector 7),
/// the selector of the piece worker its output goes to (the proof move); None means the mux.
pub fn apply(g: &G, sel: usize) -> Result<(G, Option<usize>), &'static str> {
    need(g.status == 0, "The game is over.")?;
    let (from, to) = (g.psrc, g.pdst);
    need(
        (0..64).contains(&from) && (0..64).contains(&to) && from != to,
        "There is no routed move.",
    )?;
    let (fu, tu) = (from as usize, to as usize);
    match sel {
        CASTLE => apply_castle(g, fu, tu).map(|n| (n, None)),
        PREP => apply_prep(g, fu, tu),
        PAWN..=KING => apply_piece(g, sel, fu, tu).map(|n| (n, None)),
        _ => Err("Unknown worker."),
    }
}

fn apply_piece(g: &G, sel: usize, from: usize, to: usize) -> Result<G, &'static str> {
    need(g.turn == 0 || g.turn == 1, "Bad turn.")?;
    let draw_mode = g.draw < 3;
    let eff = if draw_mode { 1 - g.turn } else { g.turn };
    let mv = g.board[from];
    let tg = g.board[to];
    let ok_piece = match sel {
        PAWN => mv == 1 || mv == 9,
        KNIGHT => mv == 2 || mv == 10,
        VERT | HORIZ => matches!(mv, 4 | 5 | 12 | 13),
        DIAG => matches!(mv, 3 | 5 | 11 | 13),
        _ => mv == 6 || mv == 14,
    };
    need(ok_piece, "That worker does not move this piece.")?;
    if eff == 0 {
        need(
            is_white(mv) && !is_white(tg),
            "Move your own piece, not onto your own piece.",
        )?;
    } else {
        need(
            is_black(mv) && !is_black(tg),
            "Move your own piece, not onto your own piece.",
        )?;
    }
    let (fx, fy, tx, ty) = (
        (from % 8) as i64,
        (from / 8) as i64,
        (to % 8) as i64,
        (to / 8) as i64,
    );
    let (dx, dy) = (tx - fx, ty - fy);
    match sel {
        VERT => need(dx == 0 && dy != 0, "A vertical move keeps the file.")?,
        HORIZ => need(dy == 0 && dx != 0, "A horizontal move keeps the rank.")?,
        DIAG => need(
            dx.abs() == dy.abs() && dx != 0,
            "A diagonal move changes file and rank equally.",
        )?,
        KNIGHT => need(
            (dx.abs() == 1 && dy.abs() == 2) || (dx.abs() == 2 && dy.abs() == 1),
            "A knight moves in an L.",
        )?,
        KING => need(dx.abs() <= 1 && dy.abs() <= 1, "A king moves one square.")?,
        _ => {}
    }
    if matches!(sel, VERT | HORIZ | DIAG) {
        // chess_vert/horiz/diag.sil: every square strictly between source and destination is empty.
        let (sx, sy) = (dx.signum(), dy.signum());
        let steps = dx.abs().max(dy.abs());
        for i in 1..steps {
            need(
                g.board[((fy + sy * i) * 8 + fx + sx * i) as usize] == 0,
                "A sliding piece cannot jump over another piece.",
            )?;
        }
    }
    let mut board = g.board;
    let mut arrived = mv;
    let mut next_ep = -1;
    if sel == PAWN {
        let black = mv == 9;
        let (dir, start_rank, ep_cap) = if black { (-1i64, 6i64, 1u8) } else { (1, 1, 9) };
        let enemy = if black { is_white(tg) } else { is_black(tg) };
        let one_step = dx == 0 && dy == dir && tg == 0;
        let two_step = fy == start_rank
            && dx == 0
            && dy == 2 * dir
            && tg == 0
            && g.board[((fy + dir) * 8 + fx) as usize] == 0;
        let capture = dx.abs() == 1 && dy == dir && enemy;
        let mut en_passant = false;
        if dx.abs() == 1 && dy == dir && tg == 0 && to as i64 == g.ep {
            let cap = (to as i64 - dir * 8) as usize;
            en_passant = g.board[cap] == ep_cap;
            if en_passant {
                board[cap] = 0;
            }
        }
        need(
            one_step || two_step || capture || en_passant,
            "That is not a pawn move.",
        )?;
        let back = ty == 0 || ty == 7;
        if g.rcastle != 0 {
            need(g.ppromo == 0, "A castle challenge never promotes.")?;
        } else if back {
            need(g.ppromo != 0, "A pawn on the last rank must promote.")?;
            arrived = (g.ppromo + if black { 8 } else { 0 }) as u8;
        } else {
            need(g.ppromo == 0, "Only a pawn on the last rank promotes.")?;
        }
        if two_step {
            next_ep = from as i64 + dir * 8;
        }
    }
    let mut status = g.status;
    if g.rcastle != 0 {
        // The castle challenge proof: the move must capture the king placed on the lane.
        if is_white(mv) {
            need(tg == 14, "The challenge must capture the castling king.")?;
            status = 1;
        } else {
            need(tg == 6, "The challenge must capture the castling king.")?;
            status = 2;
        }
    } else if draw_mode {
        if (eff == 0 && tg == 14) || (eff == 1 && tg == 6) {
            status = if g.turn == 0 { 1 } else { 2 };
        }
    } else {
        if g.turn == 0 && tg == 14 {
            status = 1;
        }
        if g.turn == 1 && tg == 6 {
            status = 2;
        }
    }
    let mut draw = g.draw;
    if g.draw == 1 {
        draw = 2;
    } else if g.draw == 2 && status == 0 {
        status = if g.turn == 0 { 2 } else { 1 };
    }
    let mut castle = g.castle;
    if sel == VERT || sel == HORIZ {
        for (corner, bit) in [(0usize, 1usize), (7, 0), (56, 3), (63, 2)] {
            if from == corner || to == corner {
                castle[bit] = 0;
            }
        }
    }
    if sel == KING {
        if is_white(mv) {
            castle[0] = 0;
            castle[1] = 0;
        } else {
            castle[2] = 0;
            castle[3] = 0;
        }
    }
    board[from] = 0;
    board[to] = arrived;
    Ok(G {
        board,
        turn: 1 - g.turn,
        status,
        castle,
        ep: next_ep,
        psrc: -1,
        pdst: -1,
        ppromo: 0,
        rcastle: 0,
        draw,
        ply: g.ply + 1,
        ..g.clone()
    })
}

fn apply_castle(g: &G, from: usize, to: usize) -> Result<G, &'static str> {
    need(g.draw >= 3, "No castling during a draw claim.")?;
    let mv = g.board[from];
    need(mv == 6 || mv == 14, "Castling moves the king.")?;
    let black = mv == 14;
    need(
        if g.turn == 0 { !black } else { black },
        "Castle with your own king.",
    )?;
    let home = if black { 7 } else { 0 };
    let rook = if black { 12u8 } else { 4u8 };
    let (fx, fy, tx, ty) = (from % 8, from / 8, to % 8, to / 8);
    need(
        fx == 4 && fy == home && ty == home && (tx == 6 || tx == 2),
        "The king castles from its start square two squares left or right.",
    )?;
    let king_side = tx == 6;
    let right = if black {
        if king_side {
            g.castle[2]
        } else {
            g.castle[3]
        }
    } else if king_side {
        g.castle[0]
    } else {
        g.castle[1]
    };
    need(right == 1, "That castling right is gone.")?;
    need(g.board[to] == 0, "The king's square must be empty.")?;
    let r = home * 8;
    let (rook_from, between): (usize, &[usize]) = if king_side {
        (r + 7, &[5, 6])
    } else {
        (r, &[1, 2, 3])
    };
    need(
        g.board[rook_from] == rook,
        "The rook must be on its corner.",
    )?;
    need(
        between.iter().all(|&i| g.board[r + i] == 0),
        "The squares between must be empty.",
    )?;
    let mut board = g.board;
    if king_side {
        board[r + 4] = 0;
        board[r + 5] = rook;
        board[r + 6] = mv;
        board[r + 7] = 0;
    } else {
        board[r] = 0;
        board[r + 2] = mv;
        board[r + 3] = rook;
        board[r + 4] = 0;
    }
    let mut castle = g.castle;
    if black {
        castle[2] = 0;
        castle[3] = 0;
    } else {
        castle[0] = 0;
        castle[1] = 0;
    }
    let rc = if king_side { 1 } else { 2 } + if black { 2 } else { 0 };
    Ok(G {
        board,
        turn: 1 - g.turn,
        castle,
        ep: -1,
        psrc: -1,
        pdst: -1,
        ppromo: 0,
        rcastle: rc,
        ply: g.ply + 1,
        ..g.clone()
    })
}

fn apply_prep(g: &G, from: usize, to: usize) -> Result<(G, Option<usize>), &'static str> {
    need(
        g.draw == 3,
        "No castle challenge during a draw negotiation.",
    )?;
    need(
        (1..=4).contains(&g.rcastle),
        "A castle challenge follows a castle only.",
    )?;
    let white_castle = g.rcastle <= 2;
    let king_side = g.rcastle == 1 || g.rcastle == 3;
    let r = if white_castle { 0 } else { 56 };
    let (king, rook) = if white_castle {
        (6u8, 4u8)
    } else {
        (14u8, 12u8)
    };
    let start = r + 4;
    let (transit, dest) = if king_side {
        (r + 5, r + 6)
    } else {
        (r + 3, r + 2)
    };
    let phase = if to == start {
        1
    } else if to == transit {
        2
    } else if to == dest {
        3
    } else {
        0
    };
    need(
        phase != 0,
        "A challenge targets the king's start, transit or destination square.",
    )?;
    let mut b = g.board;
    let (sq, vals): ([usize; 4], [u8; 4]) = if king_side {
        (
            [r + 4, r + 5, r + 6, r + 7],
            match phase {
                1 => [king, 0, 0, rook],
                2 => [0, king, 0, rook],
                _ => [0, rook, king, 0],
            },
        )
    } else {
        (
            [r, r + 2, r + 3, r + 4],
            match phase {
                1 => [rook, 0, 0, king],
                2 => [rook, 0, king, 0],
                _ => [0, king, rook, 0],
            },
        )
    };
    for i in 0..4 {
        b[sq[i]] = vals[i];
    }
    let mv = b[from];
    let (fx, fy, tx, ty) = (
        (from % 8) as i64,
        (from / 8) as i64,
        (to % 8) as i64,
        (to / 8) as i64,
    );
    let (dx, dy) = (tx - fx, ty - fy);
    let base = if mv > 8 { mv - 8 } else { mv };
    let target = match base {
        1 => PAWN,
        2 => KNIGHT,
        3 => {
            need(
                dx.abs() == dy.abs() && dx != 0,
                "A bishop moves diagonally.",
            )?;
            DIAG
        }
        4 => {
            if dx == 0 && dy != 0 {
                VERT
            } else {
                need(dy == 0 && dx != 0, "A rook moves straight.")?;
                HORIZ
            }
        }
        5 => {
            if dx == 0 && dy != 0 {
                VERT
            } else if dy == 0 && dx != 0 {
                HORIZ
            } else {
                need(
                    dx.abs() == dy.abs() && dx != 0,
                    "A queen moves straight or diagonally.",
                )?;
                DIAG
            }
        }
        6 => KING,
        _ => return Err("There is no piece of yours on that square."),
    };
    Ok((
        G {
            board: b,
            ep: -1,
            ppromo: 0,
            ..g.clone()
        },
        Some(target),
    ))
}

#[cfg(test)]
mod clock_tests {
    use super::*;

    #[test]
    fn sliding_pieces_cannot_jump() {
        // Ra1-a5 through the a2 pawn is refused, as the worker scripts refuse it.
        let g = G::start(6000, 1000);
        let r = route(&g, VERT, (0, 0), (0, 4), 0, 0, 1, 1001).unwrap();
        assert!(apply(&r, VERT).is_err());
        let r = route(&g, HORIZ, (0, 0), (3, 0), 0, 0, 1, 1001).unwrap();
        assert!(apply(&r, HORIZ).is_err());
        let r = route(&g, DIAG, (2, 0), (5, 3), 0, 0, 1, 1001).unwrap();
        assert!(apply(&r, DIAG).is_err());
        // With the path open the same pieces move: a2 pawn gone, Ra1-a5 is fine.
        let mut open = G::start(6000, 1000);
        open.board[8] = 0;
        open.board[11] = 0;
        let r = route(&open, VERT, (0, 0), (0, 4), 0, 0, 1, 1001).unwrap();
        assert!(apply(&r, VERT).is_ok());
        let r = route(&open, DIAG, (2, 0), (5, 3), 0, 0, 1, 1001).unwrap();
        assert!(apply(&r, DIAG).is_ok());
        // Queen up the board through her own pawn: refused; captures at the end of a clear line are fine.
        let r = route(&g, VERT, (3, 0), (3, 2), 0, 0, 1, 1001).unwrap();
        assert!(apply(&r, VERT).is_err());
    }

    #[test]
    fn route_refuses_clock_dodge() {
        let g = G::start(6000, 1_000_000);
        // Honest move: elapsed == last_daa - lmd
        assert!(route(&g, 0, (4, 1), (4, 3), 0, 0, 300, 1_000_300).is_ok());
        // Zero-elapsed same-DAA move
        assert!(route(&g, 0, (4, 1), (4, 3), 0, 0, 0, 1_000_000).is_ok());
        // Clock dodge: zero elapsed while moving timestamp ahead
        assert!(route(&g, 0, (4, 1), (4, 3), 0, 0, 0, 1_000_300).is_err());
        // Partial dodge: elapsed smaller than timestamp advance
        assert!(route(&g, 0, (4, 1), (4, 3), 0, 0, 100, 1_000_300).is_err());
    }
}
