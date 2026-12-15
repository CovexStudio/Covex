// Loads the TEST wallet secrets from ~/.secrets/covex-test-wallet.env. Never prints them.
import fs from 'node:fs';
import os from 'node:os';
import * as kaspaMod from '@onekeyfe/kaspa-wasm/kaspa.js';
const wasmBytes = fs.readFileSync(new URL('../node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin', import.meta.url));
kaspaMod.initSync({ module: wasmBytes });
export const kaspa = kaspaMod;

function loadEnv() {
  const txt = fs.readFileSync(`${os.homedir()}/.secrets/covex-test-wallet.env`, 'utf8');
  const out = {};
  for (const line of txt.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
const ENV = loadEnv();
export const MAIN_ADDRESS = ENV.COVEX_TEST_ADDRESS;

// index 0 uses the raw private key (checked against the address); other indexes derive from the mnemonic.
export function keyAt(index = 0) {
  let pk;
  if (index === 0) pk = new kaspa.PrivateKey(ENV.COVEX_TEST_PRIVKEY);
  else {
    const mn = new kaspa.Mnemonic(ENV.COVEX_TEST_MNEMONIC);
    const seed = mn.toSeed('');
    const xprv = new kaspa.XPrv(seed);
    pk = xprv.derivePath(`m/44'/111111'/0'/0/${index}`).toPrivateKey();
  }
  const address = pk.toAddress('mainnet').toString();
  const xonly = pk.toPublicKey().toXOnlyPublicKey().toString();
  if (index === 0 && address !== MAIN_ADDRESS) throw new Error('private key does not match the test address');
  return { index, address, xonly, _hex: pk.toString() };
}

export function selfCheck() {
  const mn = new kaspa.Mnemonic(ENV.COVEX_TEST_MNEMONIC);
  const xprv = new kaspa.XPrv(mn.toSeed(''));
  const a0 = xprv.derivePath("m/44'/111111'/0'/0/0").toPrivateKey().toAddress('mainnet').toString();
  return a0 === MAIN_ADDRESS;
}
