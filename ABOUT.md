# About Covex

Covex is a studio for covenants on Kaspa, and the index of the coins those covenants become.

A covenant is a coin with a script. The script is the rule for the next spend: who may sign, what the next outputs must look like, how long a refund waits, what secret has to be revealed. Kaspa nodes enforce that script. Covex compiles it, shows it, and gives it a page. Covex never takes custody of the coin.

## The three parts

**The studio** at [covex.studio](https://covex.studio) is where a rule is written and compiled, and where a page is bound to the coin that locks it. Explore lists coins the indexer has seen on mainnet. The page a visitor opens can only offer an action the script actually has.

**The wallet** at [wallet.covex.studio](https://wallet.covex.studio) holds the key. The vault is encrypted on that device. The site and the wallet are different origins, so a bug in the studio cannot read the vault. The same library signs in the browser extension. Read it in [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet).

**The recovery file** is the promise made concrete. Save [covex-cold-recovery.html](https://github.com/CovexStudio/covex-recovery). If covex.studio is unreachable, the file still builds a spend for a covenant you control. You broadcast that transaction to any Kaspa node you choose.

## Why Kaspa

The rule has to be checked by the network, and the network has to answer while a person is still looking at the page.

Kaspa is proof of work. Miners produce blocks in parallel, and GHOSTDAG orders them. Since Crescendo on 5 May 2025 the target is ten blocks a second. Since Toccata on 30 June 2026 a covenant script is valid on mainnet. There is no sequencer in the middle of a spend. The coin does not depend on Covex staying online, which is the property the recovery file is built on.

A slower single chain makes you wait. A faster chain that elects a block producer makes you trust that producer. Kaspa is the network where proof of work and a real-time block rate are the same design. That is why Covex is here, and not on a chain that separates those two things.

The longer account, with the papers, is [What is Kaspa](https://covex.studio/kaspa) and the [handbook](docs/HANDBOOK.md).

## What Covex will not do

Covex will not hold a signing key. The backend exits if one is configured. Covex will not call a page a finished covenant when the script cannot do the thing the button says. The contributing rules are in [CONTRIBUTING.md](CONTRIBUTING.md).
