// One complete instruction. A fixed-size push and a length-prefixed push
// can carry the same data but must never silently become one another.
export function encodeDataPush(byte, payload) {
  if (!Number.isInteger(byte) || byte < 1 || byte > 78) return {error:'Choose a data push.'};
  if (typeof payload !== 'string' || !/^(?:[\da-fA-F]{2})+$/.test(payload)) return {error:'Enter complete hex bytes.'};
  const n = payload.length / 2;
  const width = byte < 76 ? 0 : 1 << (byte - 76);
  if (!width && n !== byte) return {error:'Enter exactly '+byte+(byte===1?' byte.':' bytes.')};
  if (width && n >= 2 ** (width * 8)) return {error:'This instruction cannot encode that length.'};
  if (n + width + 1 > 10000) return {error:'A script can contain up to 10,000 bytes in this editor.'};
  const bytes = new Uint8Array(1 + width + n);
  bytes[0] = byte;
  for (let i=0; i<width; ++i) bytes[i+1] = (n >>> (8*i)) & 255;
  for (let i=0; i<n; ++i) bytes[1+width+i] = parseInt(payload.slice(i*2,i*2+2),16);
  return {bytes, nonminimal: (width>0 && n < [0,76,256,0,65536][width]) ||
    (n===1 && (bytes[1]===129 || (bytes[1]>=1 && bytes[1]<=16)))};
}
