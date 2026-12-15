import { describe, it, expect } from 'vitest';
import { kindToJson, kindFromJson, slugProblem } from './kindJson.js';

const form = { enabled: true, slug: 'my-ev-1', title: 'Rounds', instance: 'Pool', action: 'Join', fields: [{ key: 'pot', label: 'Pot', from: 'value', format: 'kas' }, { key: 'st', label: 'State', from: 'state:s', format: 'enum', enumText: '0: Waiting, 1: Running' }], phaseField: 'state:s', open: '0', live: '1', done: '2, 3' };

describe('instances as JSON', () => {
  it('round trips through the record form', () => {
    const j = JSON.parse(kindToJson(form));
    expect(j).toMatchObject({ slug: 'my-ev-1', instance: 'Pool', phases: { field: 'state:s', done: [2, 3] } });
    expect(j.fields[1].enum).toEqual({ 0: 'Waiting', 1: 'Running' });
    const back = kindFromJson(JSON.stringify(j));
    expect(back).toMatchObject({ slug: 'my-ev-1', title: 'Rounds', done: '2, 3', phaseField: 'state:s' });
    expect(back.fields[1].enumText).toBe('0: Waiting, 1: Running');
  });
  it('says what is wrong', () => {
    expect(() => kindFromJson('{')).toThrow(/not JSON/);
    expect(() => kindFromJson('{"slug":"Bad Slug"}')).toThrow(/slug/);
    expect(() => kindFromJson('{"fields":[{}]}')).toThrow(/Field 1/);
    expect(slugProblem('')).toBe('');
  });
});
