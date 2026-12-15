# Scripts

`ci-local.sh` is the local check. The stages are listed in `ci-local.steps`. A stage that cannot find the repository root fails. Exit 2 is not a pass.

What those stages cover:

- The cold-recovery file can start, and its satisfier matches the golden bytes.
- Content-Security-Policy hashes and origins match the built site.
- Security headers match `deploy/security-headers.mjs`.
- Product copy stays inside the vocabulary and punctuation rules (`check-banned-vocab.sh`, `check-no-emdash.sh`).
- A covenant pack commitment is recomputed from the redeem script (`check-covenant-packs.mjs`).
- Frontend tests and the production build both run, and every relative link in the docs resolves.

Generators beside the checks write the artifacts those checks pin. A self-test next to a check proves the check can fail.
