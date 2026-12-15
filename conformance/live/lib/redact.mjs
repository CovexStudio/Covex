import fs from 'node:fs'; import os from 'node:os';
const env = fs.readFileSync(`${os.homedir()}/.secrets/covex-test-wallet.env`, 'utf8');
const m = env.match(/COVEX_TEST_MNEMONIC="?([^"\n]+)"?/); const pk = env.match(/COVEX_TEST_PRIVKEY=([0-9a-fA-F]+)/);
export const MNEMONIC = m[1].trim(); export const PRIVHEX = pk[1];
const words = new Set(MNEMONIC.split(/\s+/));
export function redact(s) { s = String(s).split(PRIVHEX).join('[KEY]'); return s.replace(/[a-z]+/g, (w) => (words.has(w) ? '***' : w)); }
