import {describe, it, expect} from 'vitest';
import {sourceLocation, findInSource} from '../publishedSourceSearch.js';

describe('published file navigation', () => {
  it('uses the displayed line numbers, including a final empty line', () => {
    expect(sourceLocation('120', 121)).toEqual({line:120, page:0});
    expect(sourceLocation('121', 121)).toEqual({line:121, page:1});
    for (const value of ['0','122','-1','1.2','1e1',' ', '', '1abc','9007199254740993']) {
      expect(sourceLocation(value, 121)).toBeNull();
    }
  });
  it('wraps in both directions across unrendered pages', () => {
    const lines = Array(241).fill('');
    lines[0] = 'target';
    lines[120] = ' target';
    lines[240] = '  target';
    const next = cursor => findInSource(lines,'target',cursor);
    const prev = cursor => findInSource(lines,'target',cursor,true);
    const first = next(), last = prev();
    expect(next(first)).toEqual({line:121,page:1,offset:1,query:'target'});
    expect(last).toEqual({line:241,page:2,offset:2,query:'target'});
    expect(prev(first)).toEqual(last);
    expect(next(last)).toEqual(first);
    expect(prev(last)).toEqual(next(first));
  });
  it('treats markup and regex characters as literal text at UTF-16 offsets', () => {
    const query = '<script>.*[\\';
    const lines = ['🟢'+query];
    const hit = findInSource(lines,query);
    expect(hit.offset).toBe(2);
    expect(lines[0].slice(hit.offset, hit.offset+query.length)).toBe(query);
    expect(findInSource(lines,query,hit)).toEqual(hit);
    for(const input of ['', '🟢\n', 'SCRIPT', 'missing']) expect(findInSource(lines,input)).toBeNull();
  });
  it('handles overlapping matches without skipping the first one on reverse', () => {
    const lines = ['aaa'];
    const first = findInSource(lines,'aa');
    expect(first.offset).toBe(0);
    expect(findInSource(lines,'aa',first,true).offset).toBe(1);
    expect(findInSource(lines,'aa',first).offset).toBe(1);
    expect(findInSource(lines,'a',first).offset).toBe(0);
  });
  it('does not need to collect every match in a minified file', () => {
    const hit = findInSource(['x'.repeat(2**21)], 'x', null, true);
    expect(hit.offset).toBe(2**21 - 1);
  });
});
