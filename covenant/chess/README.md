# Kaspa Chess on Covex

Two equal seats. Thirty minutes each, counted as 18,000 Kaspa DAA (10 blocks per second). Winner takes 98 percent of the locked coin. Two percent is the script fee. After a release, open a new lock to play again.

No ZK. No invented opcodes. Covex Wallet signs every button.

## Covenant family

```mermaid
flowchart TD
  host[Host locks stake S] --> seeking[Seeking P2SH]
  seeking -->|second seat locks S| live[Live P2SH 2S]
  seeking -->|host refund| host
  live -->|legal ply| hop[Next P2SH 2S]
  hop -->|ply| hop
  hop -->|resign / flag| win[Winner 98 percent plus 2 percent fee]
  hop -->|both sign draw| split[Each seat 49 percent plus 2 percent fee]
  win --> again[Play again: new seeking lock]
  split --> again
```

### Packed game UTXO (160 bytes)

| Offset | Bytes | Field |
| --- | --- | --- |
| 0 | 32 | Board, 4 bits per square |
| 32 | 1 | Turn (0 white, 1 black) |
| 33 | 1 | Castling + phase |
| 34 | 1 | En passant square |
| 35 | 1 | Halfmove clock |
| 36 | 2 | Fullmove |
| 38 | 8 | Last move DAA |
| 46 | 4 | White remaining DAA |
| 50 | 4 | Black remaining DAA |
| 54 | 32 | White x-only key |
| 86 | 32 | Black x-only key |
| 118 | 32 | Fee x-only key |
| 150 | 8 | Seat stake, sompi |
| 158 | 2 | Round |

Timeout deadline = `lastDaa + remaining of the side to move`.

## Example flow

1. Host presses **Lock 1 KAS and open**. Covex Wallet signs a fund to the seeking P2SH.
2. Guest opens `/chess?m=<txid>` and presses **Sit and lock 1 KAS**. Wallet signs the join hop. Both clocks start at 18,000 DAA.
3. White drags e2-e4. The page checks FIDE with chess.js, packs the next board, and Wallet signs the hop.
4. If Black never moves and DAA passes the deadline, White presses **Claim flag**. Wallet signs the timeout branch. White receives 1.96 KAS. Fee key receives 0.04 KAS.

## Deploy on Covex.studio

1. Open [covex.studio/chess](https://covex.studio/chess).
2. Connect Covex Wallet.
3. Lock an equal seat. Share the invite link.
4. Optional: after the join hop, open Studio on that tx id and publish a page. Opcode buttons come from the redeem. The board on `/chess` is the live hall.

Compile notes: `frontend/src/lib/chessMachine.js` builds the redeem the node pays. `ChessMatch.sil` documents the same branches for SilverScript readers. Production silverc cannot express the hop body; the JS builder is what Kaspa executes.
