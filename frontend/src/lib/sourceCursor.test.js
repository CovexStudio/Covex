import { expect, it } from 'vitest';
import { editorLineStarts, editorPosition } from './sourceCursor.js';

it.each(['', 'abc', '\r\n', 'a\rb\r\n\nc\t☺\n', '𐌰\u0301\n\rxyz'])('tracks each native caret offset in %j', source => {
  const starts = editorLineStarts(source);
  const normalized = source.replace(/\r\n?/g, '\n');
  expect(starts).toHaveLength(normalized.split('\n').length);
  for (let i=0; i<=normalized.length; i++) {
    const before = normalized.slice(0,i);
    expect(editorPosition(starts,i)).toEqual({line:before.split('\n').length,column:i-before.lastIndexOf('\n')});
  }
});
