# Conformance results

Run 2026-12-09T04:06:28.207Z UTC on CovexStudio. silverc 1548bbdd442ae3bc (pinned, verified). Compile API http://127.0.0.1:3006.

site.no_premade last checked 2026-12-14T13:46:30.250Z UTC.

Nothing was deployed, signed, submitted or broadcast. Deploy checks are local shape checks against fixtures.

**20 programs, 344 checks: 223 pass, 0 fail, 43 expected fail (known task), 59 unexpected pass, 19 info.**

## Per program

| program | compile.silverc | compile.api | abi.entries | abi.dispatch_tags | abi.api_matches_silverc | api.compiler_identity | api.entry_opcodes | deploy.record_from_api | deploy.record_pinned | deploy.request_shape | studio.entries | studio.source_fallback | studio.buttons | studio.default_label | studio.opcodes | studio.next_output | studio.mass_estimate | studio.sig_args_wallet_filled | abi.state_fields | studio.state_fields | spend.outside_witness | spend.extra_inputs | studio.arg_types_complete |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| c01_single_entry | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| c02_multi_entry | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| c03_multi_party_threshold | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| c04_state_counter | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 | pass | xpass |  |  |  |
| c05_absolute_timelock | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| c06_relative_timelock | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| c07_outside_signature | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  | xfail B3 |  |  |
| c08_outside_reveal | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| c09_equal_inputs_fixed_split | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  | xfail B5 |  |
| c10_proportional_pools | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  | xfail B4 | xfail R1-G7 |
| c11_shared_condition | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  | xfail B6 |  |
| c12_refund_after_timeout | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| c13_many_entries | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  | xpass |
| c14_state_multi_field | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 | pass | xpass |  |  | xpass |
| c15_output_binding | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info |  |  |  |  |  |  |
| c16_helper_functions | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| c17_wide_settlement | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | pass | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  | xfail B4 | xfail R1-G7 |
| c18_large_program | pass | pass | pass | pass | pass | xpass | xpass | xpass | pass | xfail R1-G5 | pass | pass | pass | pass | pass | xfail B7 | info | xfail R1-G7 |  |  |  |  |  |
| n01_syntax_error | pass | pass |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| p01_multisig_builtin | pass | pass |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |

## Global

- pin.silverc_sha256: PASS. /usr/local/bin/silverc 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- deploy.build_page_open: XPASS (B8). Compiled choice reaches the prepare step.
- limits.script_element: INFO. frontend genesisCovenant.SCRIPT_ELEMENT_LIMIT = 1000000; post-Toccata consensus MAX_SCRIPT_ELEMENT_SIZE = 1000000 (KIP-17).
- site.no_premade: PASS. No mounted pre-made routes, no nav/footer/home/Explorer links to them, sitemap and llms.txt are clean, and the published site does not ship those pages. Old URLs that only redirect, Claim, Recover, and Explorer rows that go to a user-published covenant are allowed. reused slug names from the studio check files (markets, pools, raffle, raffle-king, vault, switch, sealed, gift, agree, predict, zk-market, chess, tictactoe, kaspa-chess-event, checkers) live site /tmp/covex-stage-studio (225 reachable JS files from index.html)

## Failures and expected failures

- c01_single_entry.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c01_single_entry.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c01_single_entry.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: release. This page does not send KAS.
- c01_single_entry.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- c01_single_entry.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (release.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c02_multi_entry.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c02_multi_entry.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c02_multi_entry.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: helperRelease, jointRelease, ownerRelease. This page does not send KAS.
- c02_multi_entry.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 3 of 3 prepared requests have next_output null (no next_output_plan)
- c02_multi_entry.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 4 sig/datasig argument(s) render as plain text inputs the visitor must type (helperRelease.s, jointRelease.a, jointRelease.b, ownerRelease.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c03_multi_party_threshold.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c03_multi_party_threshold.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c03_multi_party_threshold.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: approveAll, approveTwo. This page does not send KAS.
- c03_multi_party_threshold.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- c03_multi_party_threshold.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 6 sig/datasig argument(s) render as plain text inputs the visitor must type (approveAll.s1, approveAll.s2, approveAll.s3, approveTwo.s1, ...); studioTools.jsx EntryButtonBody has no wallet-filled path
- c04_state_counter.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c04_state_counter.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c04_state_counter.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: advance, finish, handOver. This page does not send KAS.
- c04_state_counter.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 3 of 3 prepared requests have next_output null (no next_output_plan)
- c04_state_counter.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 3 sig/datasig argument(s) render as plain text inputs the visitor must type (advance.s, finish.s, handOver.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c04_state_counter.sil studio.state_fields: XPASS B2. lock model carries state fields
- c05_absolute_timelock.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c05_absolute_timelock.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c05_absolute_timelock.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: afterDate, afterScore. This page does not send KAS.
- c05_absolute_timelock.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- c05_absolute_timelock.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 2 sig/datasig argument(s) render as plain text inputs the visitor must type (afterDate.s, afterScore.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c06_relative_timelock.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c06_relative_timelock.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c06_relative_timelock.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: afterAge, fixedAge. This page does not send KAS.
- c06_relative_timelock.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- c06_relative_timelock.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 2 sig/datasig argument(s) render as plain text inputs the visitor must type (afterAge.s, fixedAge.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c07_outside_signature.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c07_outside_signature.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c07_outside_signature.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: payFirst, paySecond. This page does not send KAS.
- c07_outside_signature.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- c07_outside_signature.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 4 sig/datasig argument(s) render as plain text inputs the visitor must type (payFirst.s, payFirst.attestation, paySecond.s, paySecond.attestation); studioTools.jsx EntryButtonBody has no wallet-filled path
- c07_outside_signature.sil spend.outside_witness: XFAIL B3. prepared request has no outside signature / witness slot or sighash commitment
- c08_outside_reveal.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c08_outside_reveal.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c08_outside_reveal.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: fallback, first, second. This page does not send KAS.
- c08_outside_reveal.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 3 of 3 prepared requests have next_output null (no next_output_plan)
- c08_outside_reveal.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 3 sig/datasig argument(s) render as plain text inputs the visitor must type (fallback.s, first.s, second.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c09_equal_inputs_fixed_split.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c09_equal_inputs_fixed_split.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c09_equal_inputs_fixed_split.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: settleFirst, settleSecond. This page does not send KAS.
- c09_equal_inputs_fixed_split.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- c09_equal_inputs_fixed_split.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 2 sig/datasig argument(s) render as plain text inputs the visitor must type (settleFirst.s, settleSecond.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c09_equal_inputs_fixed_split.sil spend.extra_inputs: XFAIL B5. validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs
- c10_proportional_pools.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c10_proportional_pools.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c10_proportional_pools.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: settle. This page does not send KAS.
- c10_proportional_pools.sil studio.arg_types_complete: XFAIL R1-G7. Studio keeps only the ABI kind, so a field cannot know a length or item type. settle.poolTotals: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionAmounts: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionPools: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionKeys: ABI {"kind":"dynamic_array","item":{"kind":"pubkey"}} -> Studio "array(pubkey)"
- c10_proportional_pools.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- c10_proportional_pools.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (settle.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c10_proportional_pools.sil spend.extra_inputs: XFAIL B4. validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs
- c11_shared_condition.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c11_shared_condition.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c11_shared_condition.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: sameFamily, together. This page does not send KAS.
- c11_shared_condition.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- c11_shared_condition.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 2 sig/datasig argument(s) render as plain text inputs the visitor must type (sameFamily.s, together.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c11_shared_condition.sil spend.extra_inputs: XFAIL B6. validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs
- c12_refund_after_timeout.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c12_refund_after_timeout.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c12_refund_after_timeout.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: complete, recover. This page does not send KAS.
- c12_refund_after_timeout.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- c12_refund_after_timeout.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 3 sig/datasig argument(s) render as plain text inputs the visitor must type (complete.a, complete.b, recover.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c13_many_entries.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c13_many_entries.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c13_many_entries.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: door1, door10, door2, door3, door4, door5, door6, door7, door8, door9. This page does not send KAS.
- c13_many_entries.sil studio.arg_types_complete: XPASS R1-G7. sized and array types keep their length and item type
- c13_many_entries.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 10 of 10 prepared requests have next_output null (no next_output_plan)
- c13_many_entries.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 10 sig/datasig argument(s) render as plain text inputs the visitor must type (door1.s, door10.s, door2.s, door3.s, ...); studioTools.jsx EntryButtonBody has no wallet-filled path
- c14_state_multi_field.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c14_state_multi_field.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c14_state_multi_field.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: close, commit, deposit. This page does not send KAS.
- c14_state_multi_field.sil studio.arg_types_complete: XPASS R1-G7. sized and array types keep their length and item type
- c14_state_multi_field.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 3 of 3 prepared requests have next_output null (no next_output_plan)
- c14_state_multi_field.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 3 sig/datasig argument(s) render as plain text inputs the visitor must type (close.s, commit.s, deposit.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c14_state_multi_field.sil studio.state_fields: XPASS B2. lock model carries state fields
- c15_output_binding.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c15_output_binding.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c15_output_binding.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: payout. This page does not send KAS.
- c15_output_binding.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- c16_helper_functions.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c16_helper_functions.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c16_helper_functions.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: check. This page does not send KAS.
- c16_helper_functions.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- c16_helper_functions.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (check.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c17_wide_settlement.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c17_wide_settlement.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c17_wide_settlement.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: settle. This page does not send KAS.
- c17_wide_settlement.sil studio.arg_types_complete: XFAIL R1-G7. Studio keeps only the ABI kind, so a field cannot know a length or item type. settle.poolTotals: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionAmounts: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionPools: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionKeys: ABI {"kind":"dynamic_array","item":{"kind":"pubkey"}} -> Studio "array(pubkey)"
- c17_wide_settlement.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- c17_wide_settlement.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (settle.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- c17_wide_settlement.sil spend.extra_inputs: XFAIL B4. validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs
- c18_large_program.sil api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- c18_large_program.sil api.entry_opcodes: XPASS B1. per-entry opcodes present
- c18_large_program.sil deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: release. This page does not send KAS.
- c18_large_program.sil deploy.request_shape: XFAIL R1-G5. Backend 10,000-byte cap on a silverscript redeem is a Covex cap, not a protocol limit. redeem 12078 bytes is over the backend cap 10000 (build_redeem_from_spec)
- c18_large_program.sil studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- c18_large_program.sil studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (release.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- (global) deploy.build_page_open: XPASS B8. Compiled choice reaches the prepare step.

## Details

### c01_single_entry.sil

Contract SingleKey. Features: single entry, signature. Expected to compile: yes. Redeem 56 bytes.

- compile.silverc: PASS. compiled 56 bytes, contract SingleKey
- compile.api: PASS. HTTP 200, 56 bytes
- abi.entries: PASS. 1 entries: release(sig s)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: release. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints release; address kaspa:prvxp4w0ppk3v7zp07e58d59qslph07h735amvl6t5mzgusynsly54hm2dyuq
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (56 bytes) } }; P2SH aa20d860d5cf086d...; fixture plan verified. Not posted.
- studio.entries: PASS. 1 entries, 1 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 1 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: release -> Release
- studio.opcodes: PASS. 16 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1506 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (release.s); studioTools.jsx EntryButtonBody has no wallet-filled path

### c02_multi_entry.sil

Contract ThreeWays. Features: multi entry, hash reveal, two signatures. Expected to compile: yes. Redeem 254 bytes.

- compile.silverc: PASS. compiled 254 bytes, contract ThreeWays
- compile.api: PASS. HTTP 200, 254 bytes
- abi.entries: PASS. 3 entries: helperRelease(sig s, bytes secret); jointRelease(sig a, sig b); ownerRelease(sig s)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: helperRelease, jointRelease, ownerRelease. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints helperRelease, jointRelease, ownerRelease; address kaspa:pqupze064sz5hclumcdrq22rmq4hu6lkhxpwre6xepc4ukw8katz2mwm4ymhk
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (254 bytes) } }; P2SH aa20381165faac05...; fixture plan verified. Not posted.
- studio.entries: PASS. 3 entries, 5 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 3 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: helperRelease -> Helper release; jointRelease -> Joint release; ownerRelease -> Owner release
- studio.opcodes: PASS. 66 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 3 of 3 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1704 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 4 sig/datasig argument(s) render as plain text inputs the visitor must type (helperRelease.s, jointRelease.a, jointRelease.b, ownerRelease.s); studioTools.jsx EntryButtonBody has no wallet-filled path

### c03_multi_party_threshold.sil

Contract Committee. Features: multi party, threshold by counted signatures. Expected to compile: yes. Redeem 325 bytes.

- compile.silverc: PASS. compiled 325 bytes, contract Committee
- compile.api: PASS. HTTP 200, 325 bytes
- abi.entries: PASS. 2 entries: approveAll(sig s1, sig s2, sig s3); approveTwo(sig s1, sig s2, sig s3)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: approveAll, approveTwo. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints approveAll, approveTwo; address kaspa:pqaud6t2nxu85z3g2yag4dzae0hn7r39canxfjheqgfhp23pen0m5vaxy2s0y
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (325 bytes) } }; P2SH aa203bc6e96a99b8...; fixture plan verified. Not posted.
- studio.entries: PASS. 2 entries, 6 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 2 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: approveAll -> Approve all; approveTwo -> Approve two
- studio.opcodes: PASS. 105 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1775 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 6 sig/datasig argument(s) render as plain text inputs the visitor must type (approveAll.s1, approveAll.s2, approveAll.s3, approveTwo.s1, ...); studioTools.jsx EntryButtonBody has no wallet-filled path

### c04_state_counter.sil

Contract Stepper. Features: state carried to next output, validateOutputState. Expected to compile: yes. Redeem 271 bytes.

- compile.silverc: PASS. compiled 271 bytes, contract Stepper
- compile.api: PASS. HTTP 200, 271 bytes
- abi.entries: PASS. 3 entries: advance(sig s); finish(sig s); handOver(sig s, pubkey nextHolder)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.state_fields: PASS. runtime_state.fields = [step, holder], state_span {"offset":1,"len":42}
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: advance, finish, handOver. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints advance, finish, handOver; address kaspa:pqf2987euu0hnsa073q87hrplgqg37qmm4v4n6xpyl7fw5069na7c9na75xup
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (271 bytes) } }; P2SH aa2012a29fd9e71f...; fixture plan verified. Not posted.
- studio.entries: PASS. 3 entries, 4 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 3 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: advance -> Advance; finish -> Finish; handOver -> Hand over
- studio.opcodes: PASS. 168 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 3 of 3 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1721 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 3 sig/datasig argument(s) render as plain text inputs the visitor must type (advance.s, finish.s, handOver.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- studio.state_fields: XPASS B2. lock model carries state fields

### c05_absolute_timelock.sil

Contract AbsoluteLocks. Features: absolute DAA lock, absolute time lock. Expected to compile: yes. Redeem 144 bytes.

- compile.silverc: PASS. compiled 144 bytes, contract AbsoluteLocks
- compile.api: PASS. HTTP 200, 144 bytes
- abi.entries: PASS. 2 entries: afterDate(sig s); afterScore(sig s)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: afterDate, afterScore. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints afterDate, afterScore; address kaspa:pz5d7303jw24czlgqhwcwc6nr6mzvhkedl2r749tz9ch93yr5am3gqcevpr3t
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (144 bytes) } }; P2SH aa20a8df45f19395...; fixture plan verified. Not posted.
- studio.entries: PASS. 2 entries, 2 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 2 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: afterDate -> After date; afterScore -> After score
- studio.opcodes: PASS. 40 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1594 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 2 sig/datasig argument(s) render as plain text inputs the visitor must type (afterDate.s, afterScore.s); studioTools.jsx EntryButtonBody has no wallet-filled path

### c06_relative_timelock.sil

Contract Aging. Features: relative lock (coin age). Expected to compile: yes. Redeem 140 bytes.

- compile.silverc: PASS. compiled 140 bytes, contract Aging
- compile.api: PASS. HTTP 200, 140 bytes
- abi.entries: PASS. 2 entries: afterAge(sig s); fixedAge(sig s)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: afterAge, fixedAge. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints afterAge, fixedAge; address kaspa:pru9z3re4jenn8k0ve83e8wzvxds90ml5d04mjan7hznsrz4aqq4gyv3pcdpn
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (140 bytes) } }; P2SH aa20f8514479acb3...; fixture plan verified. Not posted.
- studio.entries: PASS. 2 entries, 2 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 2 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: afterAge -> After age; fixedAge -> Fixed age
- studio.opcodes: PASS. 41 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1590 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 2 sig/datasig argument(s) render as plain text inputs the visitor must type (afterAge.s, fixedAge.s); studioTools.jsx EntryButtonBody has no wallet-filled path

### c07_outside_signature.sil

Contract Attested. Features: outside signature over a message (checkMsgSig), datasig argument. Expected to compile: yes. Redeem 293 bytes.

- compile.silverc: PASS. compiled 293 bytes, contract Attested
- compile.api: PASS. HTTP 200, 293 bytes
- abi.entries: PASS. 2 entries: payFirst(sig s, datasig attestation, bytes message); paySecond(sig s, datasig attestation, bytes message)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: payFirst, paySecond. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints payFirst, paySecond; address kaspa:pry5c02d0jhyr8pewka87kkvj0j4whnwn8heukj6yxu6z8x3nwrsgwvdagr04
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (293 bytes) } }; P2SH aa20c94c3d4d7cae...; fixture plan verified. Not posted.
- studio.entries: PASS. 2 entries, 6 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 2 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: payFirst -> Pay first; paySecond -> Pay second
- studio.opcodes: PASS. 77 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1743 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 4 sig/datasig argument(s) render as plain text inputs the visitor must type (payFirst.s, payFirst.attestation, paySecond.s, paySecond.attestation); studioTools.jsx EntryButtonBody has no wallet-filled path
- spend.outside_witness: XFAIL B3. prepared request has no outside signature / witness slot or sighash commitment

### c08_outside_reveal.sil

Contract RevealChoice. Features: outside resolution by revealed preimage, fallback after age. Expected to compile: yes. Redeem 270 bytes.

- compile.silverc: PASS. compiled 270 bytes, contract RevealChoice
- compile.api: PASS. HTTP 200, 270 bytes
- abi.entries: PASS. 3 entries: fallback(sig s); first(sig s, bytes reveal); second(sig s, bytes reveal)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: fallback, first, second. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints fallback, first, second; address kaspa:prmwkz7tquqlvdklp67rj52z0cwq44cdt37jt6hcx9909pjjshsqxqwvcgjlp
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (270 bytes) } }; P2SH aa20f6eb0bcb0701...; fixture plan verified. Not posted.
- studio.entries: PASS. 3 entries, 5 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 3 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: fallback -> Fallback; first -> First; second -> Second
- studio.opcodes: PASS. 75 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 3 of 3 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1720 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 3 sig/datasig argument(s) render as plain text inputs the visitor must type (fallback.s, first.s, second.s); studioTools.jsx EntryButtonBody has no wallet-filled path

### c09_equal_inputs_fixed_split.sil

Contract EqualShares. Features: N inputs of equal value, fixed output split, output script binding, loop over inputs. Expected to compile: yes. Redeem 457 bytes.

- compile.silverc: PASS. compiled 457 bytes, contract EqualShares
- compile.api: PASS. HTTP 200, 457 bytes
- abi.entries: PASS. 2 entries: settleFirst(sig s, bytes reveal); settleSecond(sig s, bytes reveal)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: settleFirst, settleSecond. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints settleFirst, settleSecond; address kaspa:pqnxuw3er5uc44m7c3llw7jkd6vd56xupzewn2h5k6ayzq8apjqmzl0f44y2t
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (457 bytes) } }; P2SH aa20266e3a391d39...; fixture plan verified. Not posted.
- studio.entries: PASS. 2 entries, 4 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 2 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: settleFirst -> Settle first; settleSecond -> Settle second
- studio.opcodes: PASS. 175 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1907 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 2 sig/datasig argument(s) render as plain text inputs the visitor must type (settleFirst.s, settleSecond.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- spend.extra_inputs: XFAIL B5. validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs

### c10_proportional_pools.sil

Contract PoolSettlement. Features: several pools in one spend, proportional amounts (multiply, divide), rounding remainder to a fixed output (minimizer), fee in basis points, array arguments. Expected to compile: yes. Redeem 2529 bytes.

- compile.silverc: PASS. compiled 2529 bytes, contract PoolSettlement
- compile.api: PASS. HTTP 200, 2529 bytes
- abi.entries: PASS. 1 entries: settle(sig s, int winningPool, int poolCount, dynamic_array poolTotals, dynamic_array positionAmounts, dynamic_array positionPools, dynamic_array positionKeys)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: settle. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints settle; address kaspa:pr39j9gsntg2x7ypvzw5r5as93cq46drynwd4sukysn0l7vje0tgwmzvuuf4y
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (2529 bytes) } }; P2SH aa20e25915109ad0...; fixture plan verified. Not posted.
- studio.entries: PASS. 1 entries, 7 argument fields
- studio.arg_types_complete: XFAIL R1-G7. Studio keeps only the ABI kind, so a field cannot know a length or item type. settle.poolTotals: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionAmounts: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionPools: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionKeys: ABI {"kind":"dynamic_array","item":{"kind":"pubkey"}} -> Studio "array(pubkey)"
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 1 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: settle -> Run Settle
- studio.opcodes: PASS. 2152 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 3979 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (settle.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- spend.extra_inputs: XFAIL B4. validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs

### c11_shared_condition.sil

Contract JointMember. Features: multi-covenant spend, partner input by script hash, covenant id input count. Expected to compile: yes. Redeem 473 bytes.

- compile.silverc: PASS. compiled 473 bytes, contract JointMember
- compile.api: PASS. HTTP 200, 473 bytes
- abi.entries: PASS. 2 entries: sameFamily(sig s); together(sig s)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: sameFamily, together. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints sameFamily, together; address kaspa:ppugl5fpp8fhrydvle4sgyqzd7tzmn92jme53mthk29lyhhp3zzd2h2g070t4
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (473 bytes) } }; P2SH aa20788fd12109d3...; fixture plan verified. Not posted.
- studio.entries: PASS. 2 entries, 2 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 2 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: sameFamily -> Same family; together -> Together
- studio.opcodes: PASS. 351 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1923 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 2 sig/datasig argument(s) render as plain text inputs the visitor must type (sameFamily.s, together.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- spend.extra_inputs: XFAIL B6. validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs

### c12_refund_after_timeout.sil

Contract TwoPartyEscrow. Features: two-party normal path, recover after timeout, bound recovery outputs. Expected to compile: yes. Redeem 277 bytes.

- compile.silverc: PASS. compiled 277 bytes, contract TwoPartyEscrow
- compile.api: PASS. HTTP 200, 277 bytes
- abi.entries: PASS. 2 entries: complete(sig a, sig b); recover(sig s)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: complete, recover. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints complete, recover; address kaspa:pzax33cjqey8zwlw826hcl7hw3weve8um4rw4ckwphdn6903mjv358w84c9lv
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (277 bytes) } }; P2SH aa20ba68c7120648...; fixture plan verified. Not posted.
- studio.entries: PASS. 2 entries, 3 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 2 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: complete -> Complete; recover -> Recover
- studio.opcodes: PASS. 64 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 2 of 2 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1727 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 3 sig/datasig argument(s) render as plain text inputs the visitor must type (complete.a, complete.b, recover.s); studioTools.jsx EntryButtonBody has no wallet-filled path

### c13_many_entries.sil

Contract ManyDoors. Features: ten entries (no cap), int, bytes, byte[32], pubkey, bool arguments, program over 520 bytes. Expected to compile: yes. Redeem 718 bytes.

- compile.silverc: PASS. compiled 718 bytes, contract ManyDoors
- compile.api: PASS. HTTP 200, 718 bytes
- abi.entries: PASS. 10 entries: door1(sig s); door10(sig s); door2(sig s, int a); door3(sig s, int a, int b); door4(sig s, bytes d); door5(sig s, fixed_bytes h); door6(sig s, pubkey other); door7(sig s, bool flag); door8(sig s, int a, int b, int c); door9(sig s)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: door1, door10, door2, door3, door4, door5, door6, door7, door8, door9. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints door1, door10, door2, door3, door4, door5, door6, door7, door8, door9; address kaspa:pqa96sr04fn7hspwas8vdkfnzus0he4wrd952ear8nlqymwulkaa7wvq5qech
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (718 bytes) } }; P2SH aa203a5d406faa67...; fixture plan verified. Not posted.
- studio.entries: PASS. 10 entries, 20 argument fields
- studio.arg_types_complete: XPASS R1-G7. sized and array types keep their length and item type
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 10 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: door1 -> Door1; door10 -> Door10; door2 -> Door2; door3 -> Door3; door4 -> Door4; door5 -> Door5; door6 -> Door6; door7 -> Door7; door8 -> Door8; door9 -> Door9
- studio.opcodes: PASS. 275 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 10 of 10 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 2168 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 10 sig/datasig argument(s) render as plain text inputs the visitor must type (door1.s, door10.s, door2.s, door3.s, ...); studioTools.jsx EntryButtonBody has no wallet-filled path

### c14_state_multi_field.sil

Contract Ledger. Features: multi-field state, two transitions plus exit, value growth on deposit. Expected to compile: yes. Redeem 386 bytes.

- compile.silverc: PASS. compiled 386 bytes, contract Ledger
- compile.api: PASS. HTTP 200, 386 bytes
- abi.entries: PASS. 3 entries: close(sig s); commit(sig s, fixed_bytes newRoot); deposit(sig s, int added)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.state_fields: PASS. runtime_state.fields = [balance, root, controller, round], state_span {"offset":1,"len":84}
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: close, commit, deposit. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints close, commit, deposit; address kaspa:pq658pchfnu96r90cyltwdzfey7kwqqf6ds6jz5quyy6fre0aq8c27gyuc5hc
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (386 bytes) } }; P2SH aa20354387174cf8...; fixture plan verified. Not posted.
- studio.entries: PASS. 3 entries, 5 argument fields
- studio.arg_types_complete: XPASS R1-G7. sized and array types keep their length and item type
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 3 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: close -> Close; commit -> Commit; deposit -> Deposit
- studio.opcodes: PASS. 233 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 3 of 3 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1836 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 3 sig/datasig argument(s) render as plain text inputs the visitor must type (close.s, commit.s, deposit.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- studio.state_fields: XPASS B2. lock model carries state fields

### c15_output_binding.sil

Contract BoundPayout. Features: no-signature entry, exact output binding, fixed fee. Expected to compile: yes. Redeem 72 bytes.

- compile.silverc: PASS. compiled 72 bytes, contract BoundPayout
- compile.api: PASS. HTTP 200, 72 bytes
- abi.entries: PASS. 1 entries: payout()
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: payout. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints payout; address kaspa:pqdregm8neaeqmwdld2nudjyt4vzwsn5mdhnugz8edkw02p8pc8vu2668kvsk
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (72 bytes) } }; P2SH aa201a3ca3679e7b...; fixture plan verified. Not posted.
- studio.entries: PASS. 1 entries, 0 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 1 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: payout -> Payout
- studio.opcodes: PASS. 25 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1522 of 100000

### c16_helper_functions.sil

Contract Helpers. Features: helper function with return, ternary, bool argument. Expected to compile: yes. Redeem 97 bytes.

- compile.silverc: PASS. compiled 97 bytes, contract Helpers
- compile.api: PASS. HTTP 200, 97 bytes
- abi.entries: PASS. 1 entries: check(sig s, int a, bool doubled)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: check. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints check; address kaspa:prlqs8l628j3elp5gz3qsysmg5txgk3863hh30vru4n9ans8zchz2nqe6lnda
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (97 bytes) } }; P2SH aa20fe081ffa51e5...; fixture plan verified. Not posted.
- studio.entries: PASS. 1 entries, 3 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 1 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: check -> Check
- studio.opcodes: PASS. 57 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 1547 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (check.s); studioTools.jsx EntryButtonBody has no wallet-filled path

### c17_wide_settlement.sil

Contract WidePoolSettlement. Features: c10 settlement at wider loop bounds (32 pools, 64 inputs, 64 positions), program over the 10000-byte pre-Toccata script size. Expected to compile: yes. Redeem 9180 bytes.

- compile.silverc: PASS. compiled 9180 bytes, contract WidePoolSettlement
- compile.api: PASS. HTTP 200, 9180 bytes
- abi.entries: PASS. 1 entries: settle(sig s, int winningPool, int poolCount, dynamic_array poolTotals, dynamic_array positionAmounts, dynamic_array positionPools, dynamic_array positionKeys)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: settle. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints settle; address kaspa:prhyarpaes486p7h5lde3nv4az38x4fr5fu4a7z0uz9de52z2fnkkxhm7lf82
- deploy.request_shape: PASS. POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (9180 bytes) } }; P2SH aa20ee4e8c3dcc2a...; fixture plan verified. Not posted.
- studio.entries: PASS. 1 entries, 7 argument fields
- studio.arg_types_complete: XFAIL R1-G7. Studio keeps only the ABI kind, so a field cannot know a length or item type. settle.poolTotals: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionAmounts: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionPools: ABI {"kind":"dynamic_array","item":{"kind":"int"}} -> Studio "array(int)"; settle.positionKeys: ABI {"kind":"dynamic_array","item":{"kind":"pubkey"}} -> Studio "array(pubkey)"
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 1 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: settle -> Run Settle
- studio.opcodes: PASS. 7933 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 10630 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (settle.s); studioTools.jsx EntryButtonBody has no wallet-filled path
- spend.extra_inputs: XFAIL B4. validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs

### c18_large_program.sil

Contract LongCheck. Features: program over 10000 bytes (pre-Toccata script size), runtime loop bound 600. Expected to compile: yes. Redeem 12078 bytes.

- compile.silverc: PASS. compiled 12078 bytes, contract LongCheck
- compile.api: PASS. HTTP 200, 12078 bytes
- abi.entries: PASS. 1 entries: release(sig s, int count)
- abi.dispatch_tags: PASS. every entry has a 4-byte dispatch tag
- abi.api_matches_silverc: PASS. API abi entries equal the silverc artifact
- api.compiler_identity: XPASS B8. names 1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f
- api.entry_opcodes: XPASS B1. per-entry opcodes present
- deploy.record_from_api: XPASS B8. One deploy of this SilverScript. Compiler 1548bbdd442ae3bc. Entrypoints: release. This page does not send KAS.
- deploy.record_pinned: PASS. entrypoints release; address kaspa:pr6nl3dyypv8q8khhrgmh32z935wnslylnt8yt5s6d9pt3udml7zgz2hhv5ee
- deploy.request_shape: XFAIL R1-G5. Backend 10,000-byte cap on a silverscript redeem is a Covex cap, not a protocol limit. redeem 12078 bytes is over the backend cap 10000 (build_redeem_from_spec)
- studio.entries: PASS. 1 entries, 2 argument fields
- studio.source_fallback: PASS. entryShapes(source) lists the same entries and argument names as the ABI
- studio.buttons: PASS. 1 entry buttons prepare a request with one field per argument
- studio.default_label: PASS. every default button text (defaultEntryButtonText) passes validateButtonLabel: release -> Release
- studio.opcodes: PASS. 10235 opcodes read from the redeem (script-wide)
- studio.next_output: XFAIL B7. next_output is null for these entries; no built next_output plan. 1 of 1 prepared requests have next_output null (no next_output_plan)
- studio.mass_estimate: INFO. estimate 13528 of 100000
- studio.sig_args_wallet_filled: XFAIL R1-G7. sig and datasig render as typed text; the wallet should supply sig. 1 sig/datasig argument(s) render as plain text inputs the visitor must type (release.s); studioTools.jsx EntryButtonBody has no wallet-filled path

### n01_syntax_error.sil

Contract Broken. Features: negative control: must not compile. Expected to compile: no.

- compile.silverc: PASS. refused: compile error: parse error:  --> 7:5   | 7 |     }   |     ^---
- compile.api: PASS. HTTP 400: compilation failed
- Later checks need a successful compile.

### p01_multisig_builtin.sil

Contract ThresholdBuiltin. Features: probe: threshold signature builtin (expected absent on the pinned compiler; c03 covers the rule). Expected to compile: no.

- compile.silverc: PASS. refused: compile error: parse error:  --> 7:31   | 7 |         require(checkMultiSig([s1, s2], [m1, m2, m3]));   |                               ^---
- compile.api: PASS. HTTP 400: compilation failed
- Later checks need a successful compile.

