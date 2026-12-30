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
