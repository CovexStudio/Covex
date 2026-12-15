import { describe, it, expect } from 'vitest';
import { valuesFromJson, valuesToJson } from './ctorJson.js';

const P = [{ name: 'owner', type: 'pubkey' }, { name: 'count', type: 'int' }, { name: 'open', type: 'bool' }];

describe('constructor values as JSON', () => {
  it('reads an object keyed by name with byte lists, hex and numbers', () => {
    const r = valuesFromJson(P, '{"owner":[1,2,255],"count":3,"open":true}');
    expect(r.errors).toEqual([]);
    expect(r.values).toEqual({ owner: '0102ff', count: '3', open: 'true' });
  });
  it('reads a positional list and silverc kind value form', () => {
    const r = valuesFromJson(P, '[{"kind":"bytes","value":[10]},{"kind":"int","value":7},false]');
    expect(r.values).toEqual({ owner: '0a', count: '7', open: 'false' });
    expect(valuesFromJson(P, '{"constructor_args":["0xAB",1,true]}').values.owner).toBe('AB');
  });
  it('names unknown keys, wrong lengths and bad JSON in plain sentences', () => {
    expect(valuesFromJson(P, '{"nope":1}').errors[0]).toBe('The contract has no value named nope.');
    expect(valuesFromJson(P, '[1]').errors[0]).toMatch(/has 1 value and the contract takes 3/);
    expect(valuesFromJson(P, '{').errors[0]).toMatch(/^That is not valid JSON/);
  });
  it('writes the fields back out typed', () => {
    expect(JSON.parse(valuesToJson(P, { owner: 'aa', count: '5', open: 'false' }))).toEqual({ owner: 'aa', count: 5, open: false });
  });
});
