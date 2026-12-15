// ctorJson.js (grokbot3 CS-30 R2, buildform G1). Constructor values written as JSON. Accepts an object
// keyed by parameter name, a positional array, or silverc's own [{ kind, value }] form, for every type:
// numbers, bools, text, bytes as hex or a list of numbers, lists (nested, fixed or any length) and
// structs as objects. Each value becomes what the field holds: text for a scalar, a list for a list
// and an object for a struct (see ctorValues.js).
import { fromPortable, shapeOf, toPlain } from './ctorValues.js';

const shapeFor = (p) => p.shape || shapeOf(p.type);

/** Values for the fields from JSON text. Returns { values, errors }; values only has set names. */
export function valuesFromJson(params, text) {
  const list = params || [];
  const names = list.map((p) => p.name);
  let data;
  try { data = JSON.parse(String(text || '').trim() || 'null'); } catch (e) {
    return { values: {}, errors: [`That is not valid JSON: ${String(e.message || e).replace(/^JSON\.parse: /, '')}`] };
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.constructor_args)) data = data.constructor_args;
  const values = {};
  const errors = [];
  const read = (p, v) => {
    try { values[p.name] = fromPortable(shapeFor(p), v); } catch (e) { errors.push(`${p.name} ${e.message}.`); }
  };
  // One list parameter and a list that is not one value per parameter: the list is that parameter's value.
  if (Array.isArray(data) && list.length === 1 && data.length !== 1 && shapeFor(list[0]).k === 'array') {
    read(list[0], data);
  } else if (Array.isArray(data)) {
    if (data.length !== names.length) errors.push(`The list has ${data.length} ${data.length === 1 ? 'value' : 'values'} and the contract takes ${names.length}.`);
    data.slice(0, names.length).forEach((v, i) => read(list[i], v));
  } else if (data && typeof data === 'object') {
    for (const k of Object.keys(data)) {
      const p = list.find((x) => x.name === k);
      if (!p) { errors.push(`The contract has no value named ${k}.`); continue; }
      read(p, data[k]);
    }
  } else {
    errors.push('Write an object such as {"name": value} or a list in the contract order.');
  }
  return { values, errors };
}

/** The current field values as JSON text, keyed by name, numbers, bools, lists and objects typed. */
export function valuesToJson(params, args) {
  const out = {};
  for (const p of params || []) out[p.name] = toPlain(shapeFor(p), args?.[p.name]);
  return JSON.stringify(out, null, 2);
}
