import { parseContractSignature, buildConstructorArgs } from '../../lib/silverContract.js';
import { publicParameter, checkedInputs } from '../../lib/platform/studioDraftInputs.js';
import { sha256Hex, hexToBytes } from '../../lib/platform/codec.js';
import { encodeSource } from '../../lib/sourceProject.js';
import { p2shLockHex, kaspaScriptArtifact } from '../../lib/kaspaScript.js';
import { resolveKaspaScript } from '../../lib/opcodeScript.js';
import { usesR0Succinct, R0_SUCCINCT_CLOSED } from '../../lib/compileClient.js';
import { isCovenantTemplate } from '../../lib/covenantRail.js';

export function programFingerprint({language,source,inputs=[]}) {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(['mainnet',language,source,inputs])));
}
export function localSignature({language,source}) {
  if (language!=='silverscript') return null;
  const parsed=parseContractSignature(source);
  if (!parsed || parsed.unparsed || parsed.params.length>64 ||
      parsed.params.some(field=>!publicParameter(field)) ||
      new Set(parsed.params.map(p=>p.name)).size!==parsed.params.length) return null;
  return parsed;
}
export function inputValues(program, signature) {
  return signature.params.map(({name,type})=>({
    name,type,value:program.inputs?.find(row=>row.name===name && row.type===type)?.value || '',
  }));
}

export async function inspectProgram(program, send, signal) {
  const {source,language}=program;
  const fingerprint=programFingerprint(program);
  encodeSource({source,language,network:'mainnet'});
  if (language==='script') {
    const bytes=resolveKaspaScript(source);
    if (!bytes.ok) throw Error(bytes.error);
    const script=kaspaScriptArtifact(bytes.hex);
    if (!script.ok) throw Error(script.error);
    return {fingerprint, script:bytes.hex, lock:script.result.lock_script_hex,
      compiler:'Local Kaspa assembler',entries:[],language};
  }
  const signature=localSignature(program);
  if (!signature) throw Error('Use Build to review this contract and its inputs.');
  if (usesR0Succinct(source)) throw Error(R0_SUCCINCT_CLOSED);
  if (isCovenantTemplate(source)) throw Error('Review rule blocks in Build.');
  const rows=checkedInputs(inputValues(program,signature));
  const values=Object.fromEntries(rows.map(row=>[row.name,row.value]));
  const {args,errors}=buildConstructorArgs(signature.params,values);
  if (errors) throw Error(Object.entries(errors).map(([field,error])=>field+' · '+error).join(' '));
  const result=await send(source,args,language,signal);
  signal.throwIfAborted();
  const script=String(result.script_hex || '').toLowerCase();
  if (result.success!==true || !/^(?:[0-9a-f]{2})+$/.test(script) ||
    script.length>20000 || signature.name!==(result.contract_name || result.contract)) {
    throw Error('The compiler did not return the requested contract. Check the source in Build.');
  }
  const lock=p2shLockHex(hexToBytes(script));
  for (const supplied of [result.p2sh_script_hex,result.lock_script_hex]) {
    if (supplied!=null && supplied!==lock) throw Error('Compiler lock does not match the script. Review in Build.');
  }
  const contract=signature.name;
  const entries=Object.keys(result.abi?.contracts?.[contract]?.entries || {});
  return {fingerprint,script,lock,args,language,contract,entries,
    compiler:typeof result.compiler_version==='string'?result.compiler_version:'SilverScript · version unavailable'};
}

// The token supplements cancellation because a service can finish an older
// request after a newer response has already arrived.
export function inspectionQueue(send,show) {
  let pending;
  function cancel() { pending?.abort(); pending=null; }
  async function run(program) {
    cancel();
    const current=new AbortController();
    pending=current;
    const fingerprint=programFingerprint(program);
    show({fingerprint,busy:true});
    try {
      const result=await inspectProgram(program,send,current.signal);
      if (current===pending) show(result);
    } catch (reason) {
      if (current===pending) show({fingerprint,error:reason.message});
    } finally { if (pending===current) pending=null; }
  }
  return {run,cancel};
}
