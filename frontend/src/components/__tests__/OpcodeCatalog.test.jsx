import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import OpcodeCatalog from '../OpcodeCatalog.jsx';
import { opcodeLibrary } from '../../lib/opcodeChoices.js';

it('lists all byte values once and derives each disclosure count from the visible family', () => {
  const html = renderToStaticMarkup(<OpcodeCatalog />);
  expect(html).toContain('placeholder="Search opcodes"');
  expect(html).toMatch(/aria-label="About opcodes" aria-expanded="false"/);
  expect(html).not.toContain('data-script-opcode=');
  const bytes = [...html.matchAll(/data-opcode-entry="([a-f0-9]{2})"/g)].map(m => m[1]);
  expect(bytes.sort()).toEqual(opcodeLibrary.map(op => op.hex));
  const groups = new Map([...html.matchAll(/data-opcode-family="([^"]+)">([\s\S]*?)<\/details>/g)]
    .map(([,name,body]) => [name,body]));
  for (const body of groups.values()) {
    const expected = body.match(/data-opcode-entry=/g).length;
    expect(body).toContain(`class="opcode-family-count">${expected}</span>`);
  }
  expect(groups.get('Crypto')).toContain('OpSHA256');
  expect(groups.get('Crypto')).toContain('OpBlake3WithKey');
  expect(groups.get('Signatures')).toContain('OpCheckSigFromStack');
  expect(groups.get('Covenants')).toContain('OpInputCovenantId');
  expect(groups.get('Inspection only')).toContain('OpInvalidOpCode');
});

it('offers raw script insertion only for verified editable fragments', () => {
  const html = renderToStaticMarkup(<OpcodeCatalog onPick={() => { throw Error('Unexpected edit'); }} />);
  const editable = [...html.matchAll(/data-script-opcode="([^"]+)"/g)].map(m => m[1]);
  expect(editable.sort()).toEqual(opcodeLibrary.filter(op => op.fragment).map(op => op.name).sort());
});
