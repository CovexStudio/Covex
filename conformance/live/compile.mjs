// usage: node compile.mjs <file.sil> <ctor.json> <out.json>
import fs from 'node:fs'; import { post } from './lib/api.mjs';
const [src, ctorFile, outFile] = process.argv.slice(2);
const r = await post('/compile', { source: fs.readFileSync(src, 'utf8'), constructor_args: JSON.parse(fs.readFileSync(ctorFile, 'utf8')) });
fs.writeFileSync(outFile, JSON.stringify(r, null, 1));
const b = r.body; console.log('HTTP', r.status, 'success', b.success, 'lang', b.language, 'compiler_sha256', b.compiler_sha256, 'exec_verified', b.exec_verified);
console.log('script_hex len', (b.script_hex||'').length/2, 'address', b.address || b.p2sh_address, 'keys', Object.keys(b).join(','));
if (!b.success) console.log(JSON.stringify(b).slice(0, 1500));
