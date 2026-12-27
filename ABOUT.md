# About Covex Studio

[Covex Studio](https://covex.studio/studio) is a visual editor and script workbench for Kaspa covenants. A creator can design a page locally, test spending conditions and inspect the resulting script. A participant can compare the page with the actual lock and review a proposed spend.

[![Nightwalk in the Studio editor, with its mountain artwork and editable layers](assets/guide/nightwalk.png)](docs/showcase/README.md)

## Follow a project

1. **Design.** Import [Nightwalk](docs/showcase/README.md), edit the title and export a copy. Local designs live in a browser profile shared by its users.
2. **Test.** Try a [timed savings rule](docs/studio-examples/README.md) with an accepted and a rejected spend. Simulations show what the supplied inputs do.
3. **Inspect.** Use [Build → Spend](https://covex.studio/build?mode=spend) to compare the script and public evidence. A project page can change. Spending an existing output still requires the conditions in its script.
4. **Review.** [Covex Wallet](https://github.com/CovexStudio/Covex-Wallet) handles account access, messages and transactions as separate requests. Check every recipient, amount, fee and change output. The public application uses mainnet.
5. **Keep an exit.** Save the [appropriate recovery files](https://github.com/CovexStudio/covex-recovery#which-file-do-you-have) and the evidence required by your branch. A design export alone cannot recover funds.

[Architecture and guides](docs/index.md) · [Local setup](README.md#run-the-site-locally) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
