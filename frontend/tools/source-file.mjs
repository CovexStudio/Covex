// Local public-file utility. Does not read wallet or deployment configuration.
import { readFile, writeFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { decodeSource, encodeSource, readSourceFile, sourceFormat } from '../src/lib/sourceProject.js';
import { normalizeNetworkId } from '../src/lib/kaspaNetworkIds.js';

async function main([command, network, input, output, ...extras]) {
  const write = ['pack','repack'].includes(command);
  if (!input || (!write && command !== 'check') || Boolean(output)!==write || extras.length) {
    throw Error('Use node tools/source-file.mjs check NETWORK file.json, or pack|repack NETWORK input output.json');
  }
  const info=await stat(input);
  if(!info.isFile()||info.size>280000) throw Error('Choose a regular source or project file up to 280 KB.');
  const bytes=await readFile(input);
  const utf8=()=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  let file;
  if(command==='pack'){
    if(input.toLowerCase().endsWith('.json')) throw Error('Use check to verify a package. Only repack your own edits.');
    const text=await readSourceFile(new File([bytes],basename(input)),network);
    file=encodeSource(text);
  } else if(command==='repack'){
    // Repack is a deliberate new revision. Regenerate only the checksum.
    // Validate the full field set so unsupported data never silently disappears.
    const original=JSON.parse(utf8());
    if(original?.format!==sourceFormat || original.network!==normalizeNetworkId(network))
      throw Error('Use a matching network and a covex.source.v1 file.');
    const amended=JSON.parse(encodeSource(original));
    decodeSource(JSON.stringify({...original,sha256:amended.sha256}),network);
    file=JSON.stringify(amended,null,2);
  } else file=utf8();
  const checked=decodeSource(file,network);
  if(write) {
    if(!output.toLowerCase().endsWith('.json')) throw Error('Choose a new .json file.');
    await writeFile(output,file,{flag:'wx',mode:0o600});
  }
  console.log(checked.format,checked.network,checked.language,checked.sha256);
}
try { await main(process.argv.slice(2)); }
catch(error) {
  // JSON parser diagnostics and system paths can contain input fragments.
  const reason=error instanceof SyntaxError?'Invalid project JSON.':
    error.code==='EEXIST'?'That output already exists. Choose a new file.':
      error.code?'The file could not be read or written. Check the path and encoding.':error.message;
  console.error(reason);
  process.exitCode=1;
}
