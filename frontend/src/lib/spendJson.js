// Shared by Spend imports and detached Co-sign replies. Keep this parser
// independent of the compiler, wallet and transaction builders.
export const SPEND_PACKAGE_LIMIT = 512 * 1024;
const check = (ok, message) => {
  if (!ok) throw Error(message);
};
const bytes = value => new TextEncoder().encode(value).length;

// JSON.parse alone accepts duplicate keys and can round a non-integer to an
// integer. Validate the token spelling as well as the decoded JS values.
export function readSpendJson(input, limitBytes = SPEND_PACKAGE_LIMIT) {
  check(
    typeof input === 'string' && input.length <= limitBytes && bytes(input) <= limitBytes,
    'Choose a JSON file up to ' + limitBytes / 1024 + ' KiB.',
  );
  let value;
  try {
    value = JSON.parse(input);
  } catch {
    throw Error('Choose a valid UTF-8 JSON record.');
  }
  const stack = [];
  for (const [token] of input.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]|-?[\d.eE+-]+/g)) {
    if (token === '{' || token === '[') {
      check(stack.length < 24, 'The record is nested too deeply.');
      stack.push(new Set());
    } else if (token === '}' || token === ']') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      check(!stack.at(-1).has(key), 'Duplicate JSON field. Use one value per field.');
      stack.at(-1).add(key);
    } else if (/^[-\d]/.test(token)) {
      check(
        /^-?\d+$/.test(token) && Number.isSafeInteger(Number(token)),
        'Use exact integer JSON values. Quote large integers.',
      );
    }
  }
  return value;
}
