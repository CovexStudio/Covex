import {it,expect} from 'vitest';
import {MemoryRouter} from 'react-router-dom';
import {renderToStaticMarkup} from 'react-dom/server';
import BuildLockPanel from '../BuildLockPanel.jsx';

it.each([1,120,121,4096])('does not price selected coins from %i compiled bytes',bytecode_len=>{
  const html=renderToStaticMarkup(<MemoryRouter><BuildLockPanel source="OP_TRUE" language="script"
    compiled={{result:{success:true,bytecode_len}}}/></MemoryRouter>);
  expect(html).toContain(bytecode_len+' bytes');
  expect(html).toContain('selected coins and change');
  expect(html).not.toMatch(/deploy fee about|[0-9.] KAS/);
});
