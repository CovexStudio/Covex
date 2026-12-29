import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import roadmap from '../../lib/roadmap.json';
import edition from '../../lib/roadmapEdition.json';
import Roadmap from '../Roadmap.jsx';

const notes = readFileSync(new URL('../../../../docs/evolving-with-kaspa.md', import.meta.url), 'utf8');
const notesUrl = 'https://github.com/CovexStudio/Covex/blob/main/docs/evolving-with-kaspa.md';
function render(search='', state, hash='#opcodes') {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[{pathname:'/roadmap',search,state,hash}]}><Roadmap/></MemoryRouter>);
}

describe('public roadmap and maintained reference', () => {
  it('keeps research and historical evidence in a dated read-only reference', () => {
    const html = render('',{},'');
    expect(html).toContain('href="'+notesUrl+'"');
    expect(html).toContain('noreferrer');
    expect(html).toContain('dateTime="'+edition.reviewed+'"');
    expect(html).not.toMatch(/vprog=|grant example in Studio|fictional credits|type="checkbox"|<form|<select|<iframe|0xDB|data-research-only/);
    expect(html).not.toMatch(/<(ul|ol|li)\b|[•·]/);
    expect(html).toContain('cx-readme');
    expect(html).toContain('h-display');
    for (const word of ['Bigger picture','vProg','SilverScript','Argent','HTML, CSS and JavaScript','conventions','KCC-20','DAGKnight','Account abstraction','recovery','signature','arithmetic','scalability']) {
      expect(notes).toContain(word);
    }
    expect(notes).toContain('unavailable for spending');
    expect(notes).toContain('frontend/src/lib/roadmap.json');
    expect(notes).toContain(roadmap.sources.prototype);
    for(const entry of roadmap.tracks) expect(roadmap.sources[entry.source]).toMatch(/^https:\/\/github\.com\/kaspanet\//);
    expect(Object.values(roadmap.sources)).toHaveLength(9);
    expect(roadmap.opcodes.map(op => op.byte)).toEqual(['0xDB', '0xDC', '0xDD', '0xE0', '0xE1', '0xE2', '0xE3', '0xE4', '0xE5']);
  });

  it('registers the public entry points', () => {
    for(const file of ['App.jsx','components/LearnMenu.jsx','pages/Developers.jsx','pages/Readme.jsx',
      'components/learn/LearnNav.jsx','lib/shareCards.js','../public/sitemap.xml']) {
      expect(readFileSync(new URL('../../' + file, import.meta.url), 'utf8')).toContain('/roadmap');
    }
  });

  it('keeps delivery evidence separate from protocol dependencies and research data',()=>{
    expect(edition.schema).toBe('covex.roadmap.v2');
    expect(edition.milestones.map(row=>row.id)).toEqual(['01','02','03','04','05','06']);
    const html = render();
    for(const row of edition.milestones){
      expect(row.owner).toBe('Covex Studio');
      expect(row.reviewed).toMatch(/^\d{4}-\d\d-\d\d$/);
      expect(Date.parse(row.reviewed)).toBeLessThanOrEqual(Date.parse(edition.reviewed));
      expect(['Available','In development','Planned','Research','In testing']).toContain(row.status);
      expect(row.dependencies.length).toBeGreaterThan(30);
      expect(row.evidence.length).toBeGreaterThan(0);
      for(const src of row.evidence){
        expect(src).toMatch(/^https:\/\/(?:docs\.kaspa\.org\/|github\.com\/(?:CovexStudio|kaspanet)\/)/);
        expect(html).not.toContain(src);
      }
      for(const field of ['title','summary','detail']) expect(html).toContain(row[field]);
      expect(html).not.toContain(row.dependencies);
    }
    expect(edition.milestones[3].status).toBe('Planned');
    expect(edition.milestones[4].status).toBe('Research');
    expect(roadmap.policy_input).toBe(false);
  });

  it('retains the six legacy research areas with scoped histories, owners and exact source revisions',()=>{
    expect(edition.legacy.areas).toEqual(roadmap.tracks.map(item=>item.id));
    expect(new Set(edition.legacy.areas).size).toBe(6);
    for (const item of roadmap.tracks) {
      expect(item.revision).toMatch(/^[a-f0-9]{40}$/);
      expect(roadmap.sources[item.source]).toContain('/' + item.revision);
      expect(item.reviewed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Date.parse(item.reviewed)).toBeLessThanOrEqual(Date.parse(edition.reviewed));
      for(const field of ['status','summary','owner','dependency','next']) expect(item[field].length).toBeGreaterThan(3);
      for(const change of item.history) {
        expect(Date.parse(change.date)).toBeLessThanOrEqual(Date.parse(item.reviewed));
        expect(change.note.length).toBeGreaterThan(3);
      }
      const html=render('?area='+item.id,{},'#review');
      expect(html).toContain('href="'+notesUrl+'#'+item.id+'"');
      expect(notes.toLowerCase()).toContain('### '+item.id+'\n');
      expect(html).not.toContain(item.revision);
    }
  });

  it('keeps every completed milestone linked to its revision and rejects forged areas',()=>{
    const html=render('?area=enabled',{},'#review');
    expect(html).toContain('href="'+notesUrl+'"');
    expect(html).not.toContain('enabled');
    for(const change of roadmap.milestones) {
      expect(change.revision).toMatch(/^[a-f0-9]{40}$/);
      expect(notes).toContain('https://github.com/CovexStudio/Covex/commit/'+change.revision);
      expect(notes).toContain(change.label);
      expect(Date.parse(change.date)).toBeLessThanOrEqual(Date.parse(roadmap.reviewed));
    }
  });

  it.each(roadmap.opcodes)('maps the original $name bookmark to its exact, read-only comparison',op=>{
    const html = render('?area=execution&opcode='+op.name);
    expect(edition.legacy.opcodes).toEqual(roadmap.opcodes.map(o=>o.name));
    expect(notes).toContain('### '+op.name+'\n\n'+op.byte);
    expect(notes).toContain('/opcodes#op-'+op.released);
    expect(notes).toContain(op.constraint);
    expect(html).toContain('href="'+notesUrl+'#'+op.name.toLowerCase()+'"');
    expect(html).not.toContain(op.name);
    expect(html).not.toContain(op.byte);
    expect(html).not.toMatch(/<form|<input|<select|[?]opcode=/);
  });

  it.each(['', '0xE5', 'OpUnknown229', 'OpFieldDefine&opcode=OpSphincs', 'OpFieldDefine&opcode=OpFieldDefine', '__proto__', 'opfielddefine'])(
    'keeps unknown or ambiguous values out of the selected reference (%s)', value=>{
      const html=render('?opcode='+value+'&enabled=1&roadmapGrant=15');
      expect(html).toContain('href="'+notesUrl+'#opcodes"');
      expect(html).not.toMatch(/enabled=|roadmapGrant|Approved locally|Replay blocked|<(form|input|select)\b/);
      expect(html.match(/<button[^>]*type="button"/g)).toHaveLength(6);
    },
  );

  it('discards ambiguous work areas, unrelated queries and private choices',()=>{
    const shared=render('?area=execution&opcode=OpFieldSub&enabled=true&roadmapGrant=15',{roadmapGrant:15});
    expect(shared).toContain('href="'+notesUrl+'#opfieldsub"');
    expect(shared).not.toMatch(/enabled=true|roadmapGrant|Replay blocked/);
    const ambiguous=render('?area=execution&area=adoption&opcode=OpFieldSub&opcode=OpSphincs');
    expect(ambiguous).toContain('href="'+notesUrl+'#opcodes"');
    expect(ambiguous).not.toContain('area=');
  });
});
