# Chess fee samples (O-03)

The vendored files in open/, clock/, and 443d519e/ are unchanged. This directory holds the O-03 fee fixtures for the contracts-next chess family.

Owner decision t9u: chess takes a 2% fee that stays in the covenant, and the creator can withdraw it as profit at any time, always leaving at least 1% in the coin. Creators may set 0% through 50%. The fee cap stays 5000000 sompi.

Sources live in /srv/covex/studio/contracts-next/chess. Pins live in contracts-next/silverc-check (fee_bps 200 by default). Engine tests are backend/toccata-engine/src/chess_fee.rs.

Pinned sizes on silverc 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f:
- chess_mux 3199 bytes, template 468972aac53b61e821c0fef21ddc269a2f190260aa7eaa3da789f113a3ea30af
- chess_open_10min 1002 bytes, template c7db6f4985490adbf6beb9040d2f4f715feac835f290a471c3a9f4d35a829a76
- chess_open_30min 1002 bytes, template 6437a292b3e2f2e91246732cbef3545fbf153125278dafa5fb743fbf74add1e2
- pawn 2282, knight 1917, vert 2449, horiz 2448, diag 2415, king 1944, castle 1981, castle_challenge 2072

check_fee.sh compiles those pins on the pinned compiler and checks the sizes. It does not fund or broadcast.
