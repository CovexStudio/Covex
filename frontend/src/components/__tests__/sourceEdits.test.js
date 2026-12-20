import { expect, it } from 'vitest';
import { partner } from '../SourceEditTools.jsx';

it('matches nested brackets in both directions without reading literals and comments as delimiters',()=>{
  const text = '{ [("]")] /* } */ // }\n}';
  expect(partner(text,0)).toBe(text.length-1);
  expect(partner(text,text.length-1)).toBe(0);
  expect(partner(text,2)).toBe(8);
  expect(partner('([)]',1)).toBe(-1);
});
