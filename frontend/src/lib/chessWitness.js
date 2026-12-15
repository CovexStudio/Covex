// Local toccata-exec replay results for the witnesses the chess buttons spend.
// A true value means the engine accepted that witness. It is not a transaction id.
// Leave a flag false when the replay rejects the path the button would spend.
// The compiled ChessMatch entries are a different script from the ply machine.

// Replay on 2026-11-19. Machine timeout and timeout-with-change accepted.
// Machine resign, draw, and refund hit that same clock path and were rejected.
// Compiled ChessMatch whiteTimeout, blackTimeout, resign, and draw accepted.
// A changed amount, an early clock, and a stranger signature were rejected.
export const MACHINE_TIMEOUT_ACCEPTED = true;
export const MACHINE_RESIGN_ACCEPTED = false;
export const MACHINE_DRAW_ACCEPTED = false;
export const MACHINE_REFUND_ACCEPTED = false;
export const COMPILED_WHITE_TIMEOUT_ACCEPTED = true;
export const COMPILED_BLACK_TIMEOUT_ACCEPTED = true;
export const COMPILED_RESIGN_ACCEPTED = true;
export const COMPILED_DRAW_ACCEPTED = true;
