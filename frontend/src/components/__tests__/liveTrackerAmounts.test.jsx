import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import LiveTrackersBar from '../LiveTrackersBar.jsx';

const show = (lockedKas,lockedVerified=true) => renderToStaticMarkup(
  <LiveTrackersBar lockedKas={lockedKas} lockedVerified={lockedVerified} />
);
it('shows verified amounts to the exact sompi, including a real empty output',()=>{
  expect(show(1.12345678)).toContain('1.12345678 KAS');
  expect(show('0.00000001')).toContain('0.00000001 KAS');
  expect(show(0)).toContain('0 KAS');
});
it('never creates a balance from missing or malformed evidence',()=>{
  for (const bad of [null,undefined,'',' ',false,true,'bad',Infinity,-1,NaN]) expect(show(bad)).toBe('');
  expect(show(2,false)).toBe('');
});
