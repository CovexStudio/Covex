# Covex live mainnet tests: ledger (TEST wallet only)

Owner grant (t70u): "You can spend up to 50 KAS from the test wallet on covenant tests without asking each time".
Cap: total outflow (coins locked in covenants + all fees + anything paid outside the wallet's own addresses) <= 50 KAS.
Start balance 14:37 CET: 58.4485109 KAS (api.kaspa.org). Wallet addresses: idx0 kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm, idx1 kaspa:qzv7hy5w6adz6s7pnpl8f3x5agsl2ve8ne65ks49rfxkfw5tz7wfjqyvclz5u (same mnemonic).

| time CET | test | purpose | amount KAS | fee KAS | txid | status |
|---|---|---|---|---|---|---|
| 2026-11-23 14:43 | T1 | fund probe covenant via Covex prepare-deploy/submit-deploy | 1 | 0.0275725 | 7b1285f0d8c21d9955beda63c8222088e5ea00a5736e30ff02b129e142558998 | recovered via recover 22fb53d02a8a |
| 2026-11-23 14:58 | T1 | engine proof: entry recover (owner signature) returns 1 KAS to owner; built+signed with SDK code, relayed via Covex /broadcast | 0.997 | 0.003 | 22fb53d02a8ad240844848629a004784815a1ffda8a06d883f9f2e8c13b7372e | recovered (accepted) |
| 2026-11-23 14:59 | T2 | fund multi-entry covenant (coin 1 of 3) via Covex prepare-deploy/submit-deploy | 1 | 0.0275725 | 476c974eb8912de16274c30f231c3ff14c6063fc6ad6f7090b0cf373f1f03733 | spent by keep bbce5554ab85 |
| 2026-11-23 14:59 | T2 | fund multi-entry covenant (coin 2 of 3) via Covex prepare-deploy/submit-deploy | 1 | 0.0275725 | 1d889afc92f9c6d39f9040317c8808690f4a55621a36af901dd0e5866149d687 | spent by reveal 02128410ddb0 |
| 2026-11-23 14:59 | T2 | fund multi-entry covenant (coin 3 of 3) via Covex prepare-deploy/submit-deploy | 1 | 0.0275725 | d26e381c1b477e93e39e25ee5bf91c7dffc3e4b13f260ae50a5b1a890be0d309 | spent by payBack b2b5f3843793 |
| 2026-11-23 15:00 | T2 | engine proof: entry reveal (preimage + owner signature) pays the owner | 0.997 | 0.003 | 02128410ddb089cb02abd3f1be08bce31448f8882fdd4f70ac45745ecdb65764 | recovered (accepted) |
| 2026-11-23 15:00 | T2 | engine proof: entry payBack (no signature) pays the coin to the owner | 0.997 | 0.003 | b2b5f384379302c4f7d62299e7590860618d124063c9ba32787a48357fa64e97 | recovered (accepted) |
| 2026-11-23 15:00 | T2 | engine proof: entry keep (no signature) moves the coin to the same covenant script (continuation) | 0.997 | 0.003 | bbce5554ab8580011875587b8cbe3a02bd1ddd190f88df4f012e725b7a2c0d4f | spent by later 173f46c58cb4 |
| 2026-11-23 15:00 | T2 | engine proof: entry later (DAA lock + owner signature) pays the owner | 0.994 | 0.003 | 173f46c58cb4eae62070c55c322f755e29f81acf0c6ec8456f92b15236899303 | recovered (accepted) |
| 2026-11-23 15:01 | T3 | internal transfer idx0 -> idx1 (same mnemonic, not an outflow) | 2.2 | 0.003 | 7164c16d0733f3c0da8f77f9c322286bc4dbefbfdc69f37d47ba2c9eab381281 | internal |
| 2026-11-23 15:02 | T3 | open side A stake (round 1, result path) via Covex prepare-deploy | 1 | 0.0275725 | 968f49ad17374377a4469f11b5886f048e624a02cccd9c38df57bf23e5722baf | spent by join 06ae5b001f84 |
| 2026-11-23 15:02 | T3 | open side A stake (round 2, deadline refund path) via Covex prepare-deploy | 1 | 0.0275725 | d66b45af4a6234892822952eb35e44c774e975122fc48f7754b80c408c2080ef | spent by join 239728fc26f6 |
| 2026-11-23 15:02 | T3 | engine proof: side B joins with an equal 1 KAS (2 inputs: covenant entry join + B's own coin) into the shared lock, r1 | 2 | 0.004 | 06ae5b001f84ffadfc363e97dca4f3640d23b04e79f3ee72d8af372fcff0394a | spent by win 075b71646df7 |
| 2026-11-23 15:02 | T3 | engine proof: attested result pays side B the whole 2 KAS (entry winB, referee signature), r1 | 1.996 | 0.004 | 075b71646df73a834bafd88fd964f833faa6c8efbbbf02829ac4f35adc56d9b3 | paid out to wallet idx1 |
| 2026-11-23 15:03 | T3 | engine proof: side B joins with an equal 1 KAS (2 inputs: covenant entry join + B's own coin) into the shared lock, r2 | 2 | 0.004 | 239728fc26f603953a1d85c788800e8349a02ad2dc7c96e4c7a24491707774a5 | spent by refund 87f17073c334 |
| 2026-11-23 15:03 | T3 | engine proof: after the deadline each side gets its stake back (entry refund, no signature, 2 enforced outputs), r2 | 1.996 | 0.004 | 87f17073c33430057e158f726f76bb0ed44ae08474d3da8fa0e9fca39f815960 | recovered (split to idx0 + idx1) |
| 2026-11-23 15:04 | T4 | position p0 (pool 1, 1 KAS) via Covex prepare-deploy | 1 | 0.0275725 | 453afdf2bf089463073a87463dcbf8cf1202cfbed2d92863a0198a4bf11df06b | settled 98f83cee20ff |
| 2026-11-23 15:05 | T4 | position p1 (pool 1, 0.5 KAS) via Covex prepare-deploy | 0.5 | 0.0275725 | 621c4351a32940a9cfb6d8e370fa69297df5d23a3f285179a48b212c0cb8b276 | settled 98f83cee20ff |
| 2026-11-23 15:05 | T4 | position p2 (pool 2, 0.5 KAS) via Covex prepare-deploy | 0.5 | 0.0275725 | e8e6e86f2bdd6ae4850a98665a0b3603fea36629d8c33dba0db1574c138ff5df | settled 98f83cee20ff |
| 2026-11-23 15:05 | T4 | position p3 (pool 2, 1 KAS) via Covex prepare-deploy | 1 | 0.0275725 | 822bdae450484e3cc5d44b28a394466c5c2834466a4277d53ce35e944924debb | settled 98f83cee20ff |
| 2026-11-23 15:06 | T4 | engine proof: one settlement spends all 4 positions (pool 1 wins); payouts p0 1.99, p1 0.995 KAS match the expected math | 2.985 | 0.015 | 98f83cee20ffaf60a28800b9d342b9ec3cd2e41f8a71ff9497e74587f64aff81 | paid out to wallet idx0 + idx1 |
| 2026-11-23 15:06 | T5 | first lock of the combined pair via Covex prepare-deploy | 0.5 | 0.0275725 | 25692d01583eea8f28701a34f6d193381c2966e452c30743106988afb6bc160f | spent by combined 564f7fdc8835 |
| 2026-11-23 15:07 | T5 | second lock of the combined pair via Covex prepare-deploy | 0.5 | 0.0275725 | a01dd6f503884f955ba60a3464d60868341964c6a70c14d12680cc627a15351b | spent by combined 564f7fdc8835 |
| 2026-11-23 15:11 | T5 | engine proof: combined spend of two different covenants in one transaction (each entry checks the other coin is present); pays owner the sum | 0.996 | 0.004 | 564f7fdc88350054a5228f8af27522f3bc10910aaa29bf356416eaae6bf02c6a | recovered |
| 2026-11-23 15:11 | end | internal sweep idx1 -> idx0 (same mnemonic, not an outflow) | 3.6434275 | 0.01 | ff10b4fac7bdced205ebffc18f406bab0e80732d7de2d7219b74d3118f5bed18 | internal |

Gross outflow counted against the cap (locks + payments out + fees): 12.39387 KAS of 50.
