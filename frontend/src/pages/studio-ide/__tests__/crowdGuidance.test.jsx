import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import IdeCrowd from '../IdeCrowd.jsx';
import { CROWD_TICKET_SOURCE, crowdTicketSompi, writeCrowd } from '../../../lib/crowdEntry.js';

const source = 'contract Event(int initial) { int participants = initial;\n' +
  'entry enter(int amount) { require(tx.outputs[0].value == tx.inputs[0].value + amount); ' +
  'validateOutputState(0, State { participants: participants + 1 }); }\n}\n';
const render = amount => {
  const project = writeCrowd(source, { entryKas:amount });
  expect(project.ok).toBe(true);
  return {project, html:renderToStaticMarkup(<IdeCrowd source={project.source} hasSource />)};
};

describe('Studio crowd entry terms', () => {
  it('explains who can reclaim an unmerged entry and what the companion requires', () => {
    const {project,html} = render('1.5');
    expect(CROWD_TICKET_SOURCE).toContain('require(tx.daa >= reclaim_daa)');
    expect(CROWD_TICKET_SOURCE).toContain('require(checkSig(s, pubkey(owner)))');
    expect(html).toMatch(/reclaim DAA score/);
    expect(html).toMatch(/owner (?:must|can) sign and submit a reclaim transaction/);
    expect(html + project.source).not.toMatch(/goes back to its owner|pays whoever|never collide/);
    expect(project.source).toContain('owner signature');
  });
  it.each([['0.00000001','1.02000001'],['1.5','2.52'],['12.99999999','14.01999999']])(
    'shows the full output for %s KAS separately from the creation fee', (amount, total) => {
      const {html} = render(amount);
      expect(html).toContain(total+' KAS');
      expect(html).toContain('1 KAS');
      expect(html).toContain('0.02 KAS');
      expect(html).toContain('fee to create the entry is separate');
    });
  it('refuses totals outside the signed amount range used by the rule', () => {
    expect(crowdTicketSompi('92233720367.52775807')).toBe(9223372036854775807n);
    expect(crowdTicketSompi('92233720367.52775808')).toBeNull();
    for (const invalid of ['0','-1','1e3','1.000000001','']) expect(crowdTicketSompi(invalid)).toBeNull();
    const result = writeCrowd(source,{entryKas:'92233720368.54775807'});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/receipt|fee/);
  });
});
