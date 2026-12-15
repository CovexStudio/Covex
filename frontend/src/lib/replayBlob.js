// Encode the blob `toccata-exec replay` runs. This does not start the engine
// and does not broadcast.

function pushU16(out, n) {
  out.push(n & 0xff, (n >> 8) & 0xff);
}

function pushU32(out, n) {
  const v = n >>> 0;
  out.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
}

function pushU64(out, n) {
  let v = BigInt(n);
  for (let i = 0; i < 8; i += 1) {
    out.push(Number(v & 0xffn));
    v >>= 8n;
  }
}

export function replayBlob({ version = 0, lockTime = 0n, payload = new Uint8Array(), inputs, outputs, executeIndex = 0 }) {
  const out = [];
  pushU16(out, version);
  pushU64(out, lockTime);
  pushU32(out, payload.length);
  for (const byte of payload) out.push(byte);
  pushU16(out, inputs.length);
  for (const inp of inputs) {
    for (const byte of inp.txid) out.push(byte);
    pushU32(out, inp.index);
    pushU64(out, inp.sequence ?? 0n);
    out.push(inp.sigop & 0xff);
    pushU32(out, inp.sigScript.length);
    for (const byte of inp.sigScript) out.push(byte);
    pushU64(out, inp.amount);
    pushU16(out, inp.spkVersion ?? 0);
    pushU32(out, inp.spk.length);
    for (const byte of inp.spk) out.push(byte);
    pushU64(out, inp.daa ?? 0n);
    out.push(inp.coinbase ? 1 : 0);
  }
  pushU16(out, outputs.length);
  for (const row of outputs) {
    pushU64(out, row.value);
    pushU16(out, row.spkVersion ?? 0);
    pushU32(out, row.spk.length);
    for (const byte of row.spk) out.push(byte);
  }
  pushU16(out, executeIndex);
  return Uint8Array.from(out);
}
