// gen_input.mjs - generate samples/outcome_attestation/input.json for a TRUE statement.
//
// The outcome_attestation circuit declares outcome and inputsCommitment as PUBLIC INPUTS that the
// witness must supply (the circuit then CONSTRAINS them: outcome === GreaterEqThan(valueA, valueB)
// and inputsCommitment === Poseidon(valueA, valueB, salt, requestId)). So we precompute both with
// the SAME Poseidon circomlibjs exposes (byte-identical to circomlib's in-circuit Poseidon), pick
// valueA >= valueB so outcome = 1, and write every input signal. snarkjs then runs the wasm witness
// generator + groth16 fullprove over this input; if either value were wrong the circuit's equality
// constraints would reject it, so a successful proof is itself the check that these are correct.
//
// Run from circuits/: node samples/outcome_attestation/gen_input.mjs

import { buildPoseidon } from "circomlibjs";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

// A true statement: valueA >= valueB so outcome = 1. requestId is one BN254 field element (here a
// small fixed value standing in for a content-addressed request id reduced into the field); salt is
// a blinding factor. All are decimal field elements.
const valueA = 1_000_000n;
const valueB = 999_999n;
const salt = 0xabcdn;
const requestId = 0x1234_5678n;

const outcome = valueA >= valueB ? 1n : 0n;

const poseidon = await buildPoseidon();
const F = poseidon.F;
// Poseidon(valueA, valueB, salt, requestId), matching the circuit's Poseidon(4).
const commitment = F.toObject(poseidon([valueA, valueB, salt, requestId]));

const input = {
  requestId: requestId.toString(),
  outcome: outcome.toString(),
  inputsCommitment: commitment.toString(),
  valueA: valueA.toString(),
  valueB: valueB.toString(),
  salt: salt.toString(),
};

const out = join(here, "input.json");
writeFileSync(out, JSON.stringify(input, null, 2) + "\n");
console.log("wrote", out);
console.log(input);
