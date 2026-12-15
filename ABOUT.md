# About Covex

The script is the rule. Covex compiles it, gives it a page, and indexes the coin. Kaspa nodes enforce the script. Covex never holds the key.

## The three parts

**Studio** at [covex.studio](https://covex.studio) is where a rule is written and compiled, and where a page is bound to the coin. Explore lists coins the indexer has seen on mainnet. A page can offer only an action the script has.

**Wallet** at [wallet.covex.studio](https://wallet.covex.studio) holds the key. The vault is encrypted on that device. The site and the wallet are different origins, so the studio cannot read the vault. The same library signs in the browser extension. Read it in [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet).

**Recovery** is the file you keep. Save [covex-cold-recovery.html](https://github.com/CovexStudio/covex-recovery). If covex.studio is unreachable, the file still builds a spend for a coin you control. You broadcast that transaction to a Kaspa node you choose.

Kaspa is proof of work. Ten blocks a second since 5 May 2025. Covenant script has been valid since Toccata on 30 June 2026. There is no sequencer in the spend. The longer account is [What is Kaspa](https://covex.studio/kaspa). The runbook is the [handbook](docs/HANDBOOK.md).

## What Covex will not do

Covex will not hold a signing key. The backend exits if one is configured. Covex will not call a page finished when the script cannot do what the button says. The contributing rules are in [CONTRIBUTING.md](CONTRIBUTING.md).
