// The editor limits the whole redeem script, independently of witness limits.
export const EDITOR_REDEEM_LIMIT = 10_000;

const lengthWidth = byte => byte < 76 ? 0 : 2 ** (byte - 76);

function isNonminimal(byte, size, first) {
  if (byte >= 76) return size < (byte === 76 ? 76 : byte === 77 ? 256 : 65536);
  return size === 1 && (first === 129 || (first >= 1 && first <= 16));
}

// Visit only complete instructions. Offsets refer to bytes, including when
// a push has a zero-length payload. Never allocate a claimed payload length.
// A caller can stop early by returning a diagnostic. No policy is implied.
export function visitInstructions(hex, visit, limit = 1_000_000) {
  if (typeof hex !== 'string' || hex.length % 2 || hex.length > limit * 2 || /[^0-9a-f]/i.test(hex)) {
    return { ok:false, error:'Provide complete hexadecimal bytes within the script limit.' };
  }
  const length = hex.length / 2;
  const read = i => Number.parseInt(hex.slice(2*i, 2*i+2),16);
  for (let cursor = 0; cursor < length;) {
    const offset = cursor;
    const byte = read(cursor++);
    let dataOffset = null, nonminimal = false;
    if (byte >= 1 && byte <= 78) {
      const width = lengthWidth(byte);
      if (width > length - cursor) {
        return {ok:false, incomplete:true, offset, error:'Incomplete data push at byte ' + offset +
          '. Provide a ' + width + '-byte little-endian length.'};
      }
      let size = width ? 0 : byte;
      // JavaScript bitwise arithmetic would sign-extend a four-byte length.
      for (let i=0; i<width; ++i) size += read(cursor++) * 256 ** i;
      if (size > length - cursor) {
        return {ok:false, incomplete:true, offset, error:'Incomplete data push at byte ' + offset + '. Expected ' +
          size + ' bytes, found ' + (length - cursor) + '. Check the length or supply the missing data.'};
      }
      dataOffset = cursor;
      nonminimal = isNonminimal(byte, size, size === 1 ? read(cursor) : null);
      cursor += size;
    }
    const error = visit(byte, offset, cursor, dataOffset, nonminimal);
    if (typeof error === 'string' && error) return {ok:false, offset, error};
  }
  return {ok:true};
}

// One complete instruction. A fixed-size push and a length-prefixed push
// can carry the same data but must never silently become one another.
export function encodeDataPush(byte, payload) {
  if (!Number.isInteger(byte) || byte < 1 || byte > 78) return {error:'Choose a data push.'};
  if (typeof payload !== 'string' || payload.length % 2 || /[^0-9a-f]/i.test(payload)) return {error:'Enter complete hex bytes.'};
  const n = payload.length / 2;
  const width = lengthWidth(byte);
  if (!width && n !== byte) return {error:'Enter exactly '+byte+(byte===1?' byte.':' bytes.')};
  if (width && n >= 2 ** (width * 8)) return {error:'This instruction cannot encode that length.'};
  if (n + width + 1 > EDITOR_REDEEM_LIMIT) return {error:'A script can contain up to 10,000 bytes in this editor.'};
  const bytes = new Uint8Array(1 + width + n);
  bytes[0] = byte;
  for (let i=0; i<width; ++i) bytes[i+1] = (n >>> (8*i)) & 255;
  for (let i=0; i<n; ++i) bytes[1+width+i] = parseInt(payload.slice(i*2,i*2+2),16);
  return {bytes, nonminimal:isNonminimal(byte,n,bytes[1+width])};
}
