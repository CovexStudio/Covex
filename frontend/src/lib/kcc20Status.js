// KCC-20 reference status. The SilverScript is the generated KCC20 contract
// from argent-lang/kcc20-reference 27f8403fee55863125b044c73b2c9449d997a6ca.
// Kind byte compiles. Kind int and kind bytes do not. This module does not
// offer a token button, post a token, or change KRC-20.

export const KCC20_REFERENCE = '27f8403fee55863125b044c73b2c9449d997a6ca';
export const KCC20_COMPILER_ERROR = 'compile error: unsupported feature: cannot convert artifact int to byte';
export const KCC20_BYTES_ERROR = 'compile error: unsupported feature: cannot convert artifact bytes to byte';

function schemeBodies(source) {
  const zeros = (count) => ({ kind: 'bytes', value: Array(count).fill(0), data: Array(count).fill(0) });
  const int0 = { kind: 'int', value: 0, data: 0 };
  const byte0 = { kind: 'byte', value: 0, data: 0 };
  const body = (scheme) => ({
    source: String(source || ''),
    constructor_args: [zeros(32), int0, zeros(32), scheme, scheme, zeros(32), zeros(32)],
  });
  return {
    byte: body(byte0),
    int: body(int0),
    bytes: body(zeros(1)),
  };
}

/** The three constructors. Kind byte is the one the pinned compiler accepts. */
export function kcc20CompareBodies(source) {
  return schemeBodies(source);
}

/** The constructor the pinned compiler accepts. The two single-byte fields are kind byte. */
export function kcc20CompileBody(source) {
  return schemeBodies(source).byte;
}

/** The compiler answer. A script still does not add a token button. */
export function kcc20CompileReading(data) {
  const message = String((data && (data.compiler_message || data.error)) || '');
  const hex = String((data && data.script_hex) || '').replace(/\s+/g, '');
  const compiled = !!(data && data.success === true && hex.length > 0 && hex.length % 2 === 0);
  const bytes = compiled ? hex.length / 2 : 0;
  const shown = message || (compiled ? '' : KCC20_COMPILER_ERROR);
  const sentence = shown && !/[.]$/.test(shown) ? `${shown}.` : shown;
  return {
    compiles: compiled,
    bytes,
    byteConstructor: compiled,
    offersTokenButton: false,
    posts: false,
    fundable: false,
    broadcast: false,
    message: shown,
    bytesError: KCC20_BYTES_ERROR,
    reason: compiled
      ? `The KCC-20 reference compiled to ${bytes} bytes. This page does not offer a token button and does not broadcast it.`
      : `${sentence} The byte constructor fails. This page does not offer a token button. KRC-20 stays an indexer record.`,
  };
}

function compiledAnswer(data) {
  const hex = String((data && data.script_hex) || '').replace(/\s+/g, '');
  return !!(data && data.success === true && hex.length > 0 && hex.length % 2 === 0);
}

function messageOf(data, fallback) {
  const message = String((data && (data.compiler_message || data.error)) || '');
  return message || fallback;
}

/** Kind byte, kind int, and kind bytes on one box. A script still does not add a token button. */
export function kcc20CompareReading(byteData, intData, bytesData) {
  const byte = kcc20CompileReading(byteData);
  const intConstructor = compiledAnswer(intData);
  const bytesConstructor = compiledAnswer(bytesData);
  return {
    ...byte,
    byteConstructor: byte.compiles === true,
    intConstructor,
    bytesConstructor,
    intMessage: messageOf(intData, KCC20_COMPILER_ERROR),
    bytesMessage: messageOf(bytesData, KCC20_BYTES_ERROR),
    offersTokenButton: false,
    posts: false,
    fundable: false,
    broadcast: false,
    reason: byte.compiles
      ? `The KCC-20 reference compiled to ${byte.bytes} bytes with kind byte. The int constructor and the bytes constructor still fail. This page does not offer a token button and does not broadcast it.`
      : byte.reason,
  };
}

export function kcc20Status() {
  return {
    offersTokenButton: false,
    compiles: false,
    posts: false,
    fundable: false,
    broadcast: false,
    error: KCC20_COMPILER_ERROR,
    sentence: `KCC-20 is Final in kaspanet/kccs. Reference commit ${KCC20_REFERENCE} contract KCC20. Check KCC-20 sends kind byte for the two single-byte fields. An int constructor returns: ${KCC20_COMPILER_ERROR}. A bytes constructor returns: ${KCC20_BYTES_ERROR}. This page does not offer a token button. KRC-20 stays an indexer record.`,
  };
}
