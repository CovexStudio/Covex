# L1 live mainnet tests: results (2026-11-23, 14:40 to 15:12 CET)

Owner: live (Grok Bot executor for the studio session). Test wallet only (owner grant t70u, cap 50 KAS). Keys never left the box; nothing here contains a key.
All txids below are confirmed accepted on api.kaspa.org. Covenants are internal test locks: never featured, templated or published.

## Money
- Start 58.4485109 KAS, end 58.0546409 KAS (api.kaspa.org, idx0 after sweeping idx1 back). Net cost 0.39387 KAS, all network fees (ledger fees sum to the same 0.39387).
- Gross counted against the cap (every lock + fees): 12.39387 KAS of 50. Nothing is still locked.
- Deploy fee charged by prepare-deploy: 2,757,250 sompi per deploy (x13 = 0.358 KAS of the 0.394 total).

## What worked through Covex's own path
- Compile: POST /api/compile (silverc 1548bbdd..., same as Build).
- Fund: POST /api/covenant/p2sh/prepare-deploy (kind silverscript, redeem_script_hex) then /covenant/p2sh/submit-deploy, signing the server's sighash only after recomputing it locally (all 13 matched). Indexed at once with creator_addr = deployer, interactive true.
- Build page: compiles the same source + constructor values to the same lock address (prwux55...). Its Fund step stays closed for a compiled lock (B8).
- Claim (headless Playwright, throwaway profile, test wallet imported into hosted Covex Wallet): connect, paste redeem + funding txid, Open in Studio opens /covenant/<tx>/studio?device=1 (gate passes via creator wallet even while funding_state is still 'unverified').
- Studio: Heading, Text, Coin value (shows the real 1 KAS / 0.5 KAS), Entry button, Entry form, Combined request, Wallet request blocks; Locks panel adds a second saved lock; Preview renders at 1440 and 390 with no sideways scroll (shots/t5_site_preview_*.png).
- Relay: POST /api/broadcast relayed every SDK-signed spend to the Covex node.

## What failed on Covex (see COORDINATION rows L1-G1 to L1-G6)
- No spend of any compiled covenant entry through Covex: prepare-spend answers "non-custodial wallet signing does not support 'silverscript'" (L1-G2; B7, R1-G1, R6-T1).
- Studio lists no entries for a claimed lock even after compiling the same source on Build in the same tab, so Entry button / Entry form / Combined request / Wallet request show "This lock has no source on this device" (L1-G1).
- Explore: funded test locks are in /api/covenants (funded, interactive) but not on the home Explorer, which lists published sites only. Expected by the rules; no row.

## Engine proofs (built and signed with our own code, relayed via Covex /broadcast)
- T1: fund probe covenant via Covex prepare-deploy/submit-deploy | 1.0 KAS | fee 0.0275725 | 7b1285f0d8c21d9955beda63c8222088e5ea00a5736e30ff02b129e142558998 | recovered via recover 22fb53d02a8a
- T1: engine proof: entry recover (owner signature) returns 1 KAS to owner; built+signed with SDK code, relayed via Covex /broadcast | 0.997 KAS | fee 0.003 | 22fb53d02a8ad240844848629a004784815a1ffda8a06d883f9f2e8c13b7372e | recovered (accepted)
- T2: fund multi-entry covenant (coin 1 of 3) via Covex prepare-deploy/submit-deploy | 1.0 KAS | fee 0.0275725 | 476c974eb8912de16274c30f231c3ff14c6063fc6ad6f7090b0cf373f1f03733 | spent by keep bbce5554ab85
- T2: fund multi-entry covenant (coin 2 of 3) via Covex prepare-deploy/submit-deploy | 1.0 KAS | fee 0.0275725 | 1d889afc92f9c6d39f9040317c8808690f4a55621a36af901dd0e5866149d687 | spent by reveal 02128410ddb0
- T2: fund multi-entry covenant (coin 3 of 3) via Covex prepare-deploy/submit-deploy | 1.0 KAS | fee 0.0275725 | d26e381c1b477e93e39e25ee5bf91c7dffc3e4b13f260ae50a5b1a890be0d309 | spent by payBack b2b5f3843793
- T2: engine proof: entry reveal (preimage + owner signature) pays the owner | 0.997 KAS | fee 0.003 | 02128410ddb089cb02abd3f1be08bce31448f8882fdd4f70ac45745ecdb65764 | recovered (accepted)
- T2: engine proof: entry payBack (no signature) pays the coin to the owner | 0.997 KAS | fee 0.003 | b2b5f384379302c4f7d62299e7590860618d124063c9ba32787a48357fa64e97 | recovered (accepted)
- T2: engine proof: entry keep (no signature) moves the coin to the same covenant script (continuation) | 0.997 KAS | fee 0.003 | bbce5554ab8580011875587b8cbe3a02bd1ddd190f88df4f012e725b7a2c0d4f | spent by later 173f46c58cb4
- T2: engine proof: entry later (DAA lock + owner signature) pays the owner | 0.994 KAS | fee 0.003 | 173f46c58cb4eae62070c55c322f755e29f81acf0c6ec8456f92b15236899303 | recovered (accepted)
- T3: internal transfer idx0 -> idx1 (same mnemonic, not an outflow) | 2.2 KAS | fee 0.003 | 7164c16d0733f3c0da8f77f9c322286bc4dbefbfdc69f37d47ba2c9eab381281 | internal
- T3: open side A stake (round 1, result path) via Covex prepare-deploy | 1.0 KAS | fee 0.0275725 | 968f49ad17374377a4469f11b5886f048e624a02cccd9c38df57bf23e5722baf | spent by join 06ae5b001f84
- T3: open side A stake (round 2, deadline refund path) via Covex prepare-deploy | 1.0 KAS | fee 0.0275725 | d66b45af4a6234892822952eb35e44c774e975122fc48f7754b80c408c2080ef | spent by join 239728fc26f6
- T3: engine proof: side B joins with an equal 1 KAS (2 inputs: covenant entry join + B's own coin) into the shared lock, r1 | 2.0 KAS | fee 0.004 | 06ae5b001f84ffadfc363e97dca4f3640d23b04e79f3ee72d8af372fcff0394a | spent by win 075b71646df7
- T3: engine proof: attested result pays side B the whole 2 KAS (entry winB, referee signature), r1 | 1.996 KAS | fee 0.004 | 075b71646df73a834bafd88fd964f833faa6c8efbbbf02829ac4f35adc56d9b3 | paid out to wallet idx1
- T3: engine proof: side B joins with an equal 1 KAS (2 inputs: covenant entry join + B's own coin) into the shared lock, r2 | 2.0 KAS | fee 0.004 | 239728fc26f603953a1d85c788800e8349a02ad2dc7c96e4c7a24491707774a5 | spent by refund 87f17073c334
- T3: engine proof: after the deadline each side gets its stake back (entry refund, no signature, 2 enforced outputs), r2 | 1.996 KAS | fee 0.004 | 87f17073c33430057e158f726f76bb0ed44ae08474d3da8fa0e9fca39f815960 | recovered (split to idx0 + idx1)
- T4: position p0 (pool 1, 1 KAS) via Covex prepare-deploy | 1.0 KAS | fee 0.0275725 | 453afdf2bf089463073a87463dcbf8cf1202cfbed2d92863a0198a4bf11df06b | settled 98f83cee20ff
- T4: position p1 (pool 1, 0.5 KAS) via Covex prepare-deploy | 0.5 KAS | fee 0.0275725 | 621c4351a32940a9cfb6d8e370fa69297df5d23a3f285179a48b212c0cb8b276 | settled 98f83cee20ff
- T4: position p2 (pool 2, 0.5 KAS) via Covex prepare-deploy | 0.5 KAS | fee 0.0275725 | e8e6e86f2bdd6ae4850a98665a0b3603fea36629d8c33dba0db1574c138ff5df | settled 98f83cee20ff
- T4: position p3 (pool 2, 1 KAS) via Covex prepare-deploy | 1.0 KAS | fee 0.0275725 | 822bdae450484e3cc5d44b28a394466c5c2834466a4277d53ce35e944924debb | settled 98f83cee20ff
- T4: engine proof: one settlement spends all 4 positions (pool 1 wins); payouts p0 1.99, p1 0.995 KAS match the expected math | 2.985 KAS | fee 0.015 | 98f83cee20ffaf60a28800b9d342b9ec3cd2e41f8a71ff9497e74587f64aff81 | paid out to wallet idx0 + idx1
- T5: first lock of the combined pair via Covex prepare-deploy | 0.5 KAS | fee 0.0275725 | 25692d01583eea8f28701a34f6d193381c2966e452c30743106988afb6bc160f | spent by combined 564f7fdc8835
- T5: second lock of the combined pair via Covex prepare-deploy | 0.5 KAS | fee 0.0275725 | a01dd6f503884f955ba60a3464d60868341964c6a70c14d12680cc627a15351b | spent by combined 564f7fdc8835
- T5: engine proof: combined spend of two different covenants in one transaction (each entry checks the other coin is present); pays owner the sum | 0.996 KAS | fee 0.004 | 564f7fdc88350054a5228f8af27522f3bc10910aaa29bf356416eaae6bf02c6a | recovered
- end: internal sweep idx1 -> idx0 (same mnemonic, not an outflow) | 3.6434275 KAS | fee 0.01 | ff10b4fac7bdced205ebffc18f406bab0e80732d7de2d7219b74d3118f5bed18 | internal

Negative checks (rejected by the mainnet node, nothing spent): T1 payBack with a 10,000 sompi fee (min fee is 100 sompi/gram: 170100 needed for mass 1701); T2 reveal with a wrong preimage (script ran, verification failed); T2 later with lockTime after-1 (Unsatisfied lock time 600218513 > 600218512); T3 refund with lockTime deadline-1 (600219835 > 600219834); T4 settlement with payouts shifted by 0.001 KAS (verification failed); T5 second lock spent alone (verification failed).

## T4 payout math
Pools: pool 1 = p0 1.0 + p1 0.5 = 1.5 KAS; pool 2 = p2 0.5 + p3 1.0 = 1.5 KAS; all 3.0 KAS; fee 50 bps; outcome pool 1.
Expected p0 gross 1.0*3.0/1.5 = 2.0, net 1.99 KAS; p1 gross 1.0, net 0.995 KAS; network fee 0.015. On chain 98f83cee...: outputs 199000000 and 99500000 sompi, exactly as expected. A 0.001 KAS shift was refused.

## Files
Scripts: lib/ (wallet loader reads ~/.secrets on the box only, sighash port, spend builder, ledger), compile.mjs, deploy.mjs, t1_spend.mjs, t2_spend.mjs, t3_compile.mjs, t3_play.mjs, t4_compile.mjs, t4_settle.mjs, t5.mjs, transfer.mjs, sweep.mjs, pw_*.mjs. Sources: covenants/*.sil. Raw answers: out/. Screens: shots/.
