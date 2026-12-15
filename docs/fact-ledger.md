# Fact ledger

Checklist for the instrument pass. Not a site page. If a sentence and this file disagree, this file wins and the sentence is rewritten.

## Custody

- Custody is the P2SH output. Kaspa holds each lock. Covex does not hold keys.
- This site will not broadcast a market settlement.
- Covex servers do not receive or store wallet keys.
- The hosted wallet keeps its encrypted vault at wallet.covex.studio. Private keys stay in the wallet browser context. Every signature and transaction request requires an explicit review.
- Some scripts let a relayer spend once the encoded conditions are met.

## Compiler

- Production compiler is silverc v1.0.0 (tag 3ed9733).
- Source needs `pragma silverscript ^0.1.0`. POST /api/compile accepts SilverScript only with that pragma. Build always prepends it.
- The redeem script is what consensus runs. Compiled source is declared logic and metadata. It is not what consensus runs.
- Argent is not compiled here. A `covex-continuation` pragma is not silverc and is not a live fund.
- This compiler rejects `++`, `checkDataSig`, `lockingBytecode`, and `scriptPublicKey`.
- `scriptPubKey` compiles and can emit OpTxOutputSpk (0xc3).
- `g16.verify` compiles and can emit opcode 0xa6. A compile is not a checked proof. This page does not build one.
- Production silverc emits concatenation via array `.append()` (OpCat). Kaspa executes concatenation, multiply, and divide.
- Relative time uses `this.ageDaa`. Absolute time uses `tx.daa`. Retired forms `this.age` and `tx.locktime` are not the samples this compiler accepts.
- Kaspa will still execute an opcode already present in a redeem when this compiler does not offer it as a Build chip.
- Kaspa names 256 opcodes. The engine executes 210. Six are disabled. Two always fail. Thirty-eight are invalid opcodes. Those three groups stay in the Atlas and stay non-executable.

## Kaspa, live and not live

- Kaspa launched on 7 November 2021. No premine, no insider allocation, no pre-sale.
- Consensus on Kaspa is still GHOSTDAG. PHANTOM / GHOSTDAG paper: IACR 2018/104. DAGKnight paper: IACR 2022/1494.
- Crescendo: 5 May 2025, DAA 110,165,000, KIP-14. Target moved from 1 block per second to 10. Interval 100 ms. KIP-10 introspection opcodes included. k raised from 18 to 124. Pruning depth 1,080,000 blocks (about 30 hours). Crescendo node release is rusty-kaspa v1.0.0, distinct from silverc v1.0.0.
- Toccata: 30 June 2026, DAA 474,165,565. Covenant redeem scripts became valid (KIP-17, KIP-20, KIP-21).
- Covex indexes outputs whose DAA score is at or after 474,165,565. A pre-Toccata P2SH is not a Covex lock. The crawler indexes nothing below that score.
- Confirmation is probabilistic.
- DAGKnight is not live. KIP-2 is still Proposed. It does not order Kaspa blocks. An older public target of the end of Q3 2026 passed without activation. There is no new date.
- A 100 block-per-second target is not live. kaspa.org/lore places a 10 ms block time on a 2027 hard fork. It is not a feature of DAGKnight.
- rusty-kaspa v2.1.0 was released 22 September 2026. Master commits after that tag are not a tagged release.
- vProgs are not a stable API. No Covex prover.
- KIP-10 bytes: OpTxInputCount 0xb3, OpTxOutputCount 0xb4, OpTxInputIndex 0xb9, OpTxInputAmount 0xbe, OpTxInputSpk 0xbf, OpTxOutputAmount 0xc2, OpTxOutputSpk 0xc3.
- P2SH lock is 35 bytes: 0xaa, 0x20, blake2b256(redeem), 0x87. Addresses look like `kaspa:p...`. The redeem stays hidden until spend.

## KIP-22

- KIP-22 is a draft wallet convention, 19 October 2026, Ori Newman. Not a consensus change. Not a post-quantum signature.
- It receives to a P2SH of `<P> OP_CHECKSIG` with BIP44 purpose 22' and coin type 111111'. The public key stays hidden until spend. Spending still reveals it. Use a fresh address after a spend.
- Ordinary spends remain vulnerable during confirmation.
- Covex Wallet uses this as the default receive address.
- Treasury tier payments use the KIP-22 address. Covenant fees still pay the P2PK key.

## Explorer placement

- Explorer placement is paid and then lapses. It does not change the script Kaspa will run.
- Rank weight: MAX 100, PRO 50, BUILDER 10, FREE 0, then locked KAS descending, then newest first.
- VERIFIED means a tier payment reached the treasury address with 6 DAA confirmations.
- Tier prices are a different fact (EXPLORER 0, BUILDER 50, PRO 100, MAX 250) and are not this rank weight.
- Indexed: the redeem script is not on record, so this site cannot spend it. The card can still show the address and the live balance.
- Interactive: the redeem script is on record and the covenant is unspent, so a supported action can be prepared. The wallet still reviews and signs. A script can still require a witness Covex does not know how to build.
- Explorer does not fill empty states with sample data. An empty view says zero.

## Closed or refused

- Pay one named key stays closed on this site until output binding is on. The script pays one named key, minus the fee written in the script.
- Two-key escrow stays closed on this site until output binding is on. Party A or party B can take the coin to their own key. The funder can sign a return after it ages.
- Pay list stays closed on mainnet until this lock is prepared and output binding is enabled.
- Refreshing lock stays closed on mainnet until this lock is prepared and output binding is enabled.
- Output binding stays off in this product, even though Crescendo shipped the introspection opcodes. Deploy stays closed until that path is proven end to end.
- Studio authoring refuses `winner_bound` and `escrow_bound` even if a backend flag for KIP-10 is on.
- A hosted market pays only when the deployed script already names every winner and every output. Otherwise the funds stay on the refund path the script already has.
- A missing or invalid reveal does not become a payout.
- New ticket funding and roster settlement stay closed. The owner can return a ticket after it ages. Roster settlement is not offered.
- Resolver-enforced deploys that the site already refuses stay refused. A live-network deploy of resolver escrow is refused today.
- Payment does not bypass preflight. The backend rejects developer signing and raw private keys.
- Recovery support is per route. Covex does not invent an arbitrary witness stack.
- A conditional outcome pays the matching key when that secret is revealed. A silent resolver refunds after the delay.
- Oracle rule: `require(checkSig(oracleSig, oracle))`. This rule does not read a price. The signature does not by itself pay anyone.
- Attestor signatures and committed hashes are checked as bytes. Kaspa does not know the outside event.
- Compiled receiver binding stays false until proven. Product Deploy stays closed.
- Closed paths stay unlabeled as live. A button that cannot complete a spend does not appear as an open action.

## Recovery

- Recovery is the saved local HTML tool for supported branches only.
- The tool builds and signs locally without a Covex server, then uses the Kaspa network to query and broadcast.
- It still depends on the actual script, keys, secrets, witnesses, delays, and tool support.
- If a lock has a recovery secret, Continue in Studio stays paused until the creator confirms that secret is saved.
- Covex does not generate a recovery stack for arbitrary compiled SilverScript.

## Product surfaces

- Studio changes the page. It does not change the redeem script. Spend controls come from the opcodes in the redeem, not from the heading the creator typed.
- Creator HTML, CSS, and JS run in an isolated frame. Creator code cannot read the parent page or the wallet. An iframe cannot open the wallet. Host-page controls call the wallet from the gesture.
- Build funds supported built-in scripts, and a freshly compiled redeem only when the selected route passes preflight. Compilation does not promise wallet support or recovery support.
- Whitepaper updated 20 October 2026. It is not a token paper. It does not describe a protocol other than GHOSTDAG.
- Four moves: Write a lock (/sandbox), Spend from here (/claim), Outlive this site (/recover), Open a lock (/#explorer-results).
