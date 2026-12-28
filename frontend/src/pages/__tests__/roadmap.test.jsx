import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { evaluateGrant } from '../../lib/treasuryExample.js';
import roadmap from '../../lib/roadmap.json';
import GrantExample from '../../../research/GrantExample.jsx';
import Roadmap from '../Roadmap.jsx';

describe('public roadmap', () => {
  it('renders without a wallet and lists the dated sources', () => {
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={['/roadmap']}><Roadmap /></MemoryRouter>);
    const copy = html.replace(/<[^>]+>/g, '');
    expect(copy).toContain('Return to My activity to review transactions');
    expect(copy).toContain('Bigger picture');
    expect(copy).toContain('A verifiable program, or vProg');
    expect(html).not.toMatch(/vprog=|[Tt]ry the|grant example in Studio|type="checkbox"/);
    expect(copy).toContain('local preview shows the layout with scripts off');
    expect(copy).toContain('Rehearse participant actions with simulated responses');
    expect(copy).toContain('A home for every Kaspa covenant');
    expect(copy).toContain('Design before funding');
    expect(copy).toContain('HTML, CSS and JavaScript');
    expect(copy).toContain('simulate a payment, a refusal and a missed deadline');
    expect(copy).toContain('Kaspa mainnet');
    expect(copy.indexOf('Design before funding')).toBeLessThan(copy.indexOf('Covex Wallet'));
    expect(copy.indexOf('Bigger picture')).toBeLessThan(copy.indexOf('vProg'));
    expect(copy).toContain('independently');
    expect(html).toMatch(/<details[^>]*>[^]*data-research-only/);
    expect(html).toContain('href="/roadmap#bigger-picture"');
    expect(html).not.toContain('fictional credits');
    const prototype = html.match(/Kaspa prototype<\/a> we reviewed\s+on <time dateTime="([^"]+)"/);
    const footer = html.match(/Reviewed <time dateTime="([^"]+)"/);
    expect(prototype?.[1]).toEqual(roadmap.reviewed);
    expect(footer?.[1]).toEqual(roadmap.reviewed);
    expect(html).toContain(roadmap.reviewed);
    expect(roadmap.tracks).toHaveLength(6);
    for (const track of roadmap.tracks) {
      expect(html).toContain(track.title);
      expect(roadmap.sources[track.source]).toMatch(/^https:\/\/github\.com\/kaspanet\//);
    }
    expect(roadmap.opcodes.map(op => op.byte)).toEqual(['0xDB', '0xDC', '0xDD', '0xE0', '0xE1', '0xE2', '0xE3', '0xE4', '0xE5']);
    for (const op of roadmap.opcodes) expect(html).toContain(op.name);
    expect(html).not.toContain('<form');
    expect(html).not.toMatch(/<(ul|ol|li)\b|[•·]/);
    expect(html).toContain('cx-readme');
    expect(html).toContain('h-display');
  });
  it('registers the public entry points', () => {
    for (const file of ['App.jsx', 'components/LearnMenu.jsx', 'pages/Developers.jsx', 'pages/OpcodeCookbook.jsx',
      'pages/studio-ide/IdePicker.jsx', 'pages/Readme.jsx', 'components/learn/LearnNav.jsx', 'lib/shareCards.js', '../public/sitemap.xml']) {
      expect(readFileSync(new URL('../../' + file, import.meta.url), 'utf8')).toContain('/roadmap');
    }
  });
  for (const processed of [false, true]) {
    it.each([0,1,2,3,4,5,6,7])('checks reviewer mask %i, processed=' + processed, mask => {
      const votes = ['Mira', 'Leo', 'Kai'].filter((_, bit) => mask & (1 << bit));
      const ok = !processed && [3,5,6,7].includes(mask);
      const result = evaluateGrant(votes, processed);
      expect(result.accepted).toBe(ok);
      expect(result.available).toBe(processed || ok ? 750 : 1000);
      expect(result.available + result.reserved).toBe(1000);
      if (processed) expect(result.outcome).toBe('Replay blocked');
    });
  }
  it('counts unique eligible reviewers only', () => {
    expect(evaluateGrant(['Leo', 'Leo', 'unrecognized'], false).accepted).toBe(false);
  });
});

describe('maintained research entries', () => {
  it('links every stable key to dated evidence without enabling a transaction', () => {
    expect(roadmap.policy_input).toBe(false);
    expect(new Set(roadmap.tracks.map(item => item.id)).size).toBe(6);
    for(const entry of roadmap.tracks) {
      expect(entry.revision).toMatch(/^[a-f0-9]{40}$/);
      expect(entry.reviewed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const html=renderToStaticMarkup(<MemoryRouter initialEntries={['/roadmap?area='+entry.id+'#review']}><Roadmap/></MemoryRouter>);
      expect(html).toContain('data-work-area="'+entry.id+'"');
      expect(html).toContain('<details open=""');
      expect(html).toContain(roadmap.sources[entry.source]);
      expect(roadmap.sources[entry.source]).toContain('/' + entry.revision);
      expect(html).toContain('Source reviewed ' + entry.reviewed + ' UTC');
      expect(html).toContain('Reference only');
      expect(html).toContain(entry.revision.slice(0, 10));
      for(const field of ['status','summary','owner','dependency','next']) {
        expect(entry[field].length).toBeGreaterThan(3);
        expect(html).toContain(entry[field].replaceAll('&','&amp;'));
      }
      for(const item of entry.history) {
        expect(Date.parse(item.date)).toBeLessThanOrEqual(Date.parse(entry.reviewed));
        expect(html).toContain(item.note);
      }
    }
  });
  it('keeps all milestone references and rejects forged anchors as work areas',()=>{
    const html=renderToStaticMarkup(<MemoryRouter initialEntries={['/roadmap?area=enabled#review']}><Roadmap/></MemoryRouter>);
    expect(html).not.toContain('data-work-area="enabled"');
    expect(html).toContain('data-work-area="foundation"');
    for(const change of roadmap.milestones) {
      expect(change.revision).toMatch(/^[a-f0-9]{40}$/);
      expect(html).toContain('https://github.com/CovexStudio/Covex/commit/'+change.revision);
      expect(Date.parse(change.date)).toBeLessThanOrEqual(Date.parse(roadmap.reviewed));
    }
  });
});

describe('public lesson links', () => {
  function render(search, state) {
    return renderToStaticMarkup(<MemoryRouter initialEntries={[{pathname:'/roadmap',search,state,hash:'#opcodes'}]}><Roadmap/></MemoryRouter>);
  }

  it.each(roadmap.opcodes)('opens the read-only $name comparison while preserving a shared work area', op => {
    const html = render('?area=execution&opcode='+op.name);
    expect(html).toContain('data-research-only="'+op.byte+'"');
    expect(html).toContain('href="/opcodes#op-'+op.released+'"');
    expect(html).toContain('data-work-area="execution"');
    expect(html).toContain('unavailable for spending');
  });

  it.each(['', '0xE5', 'OpUnknown229', 'OpFieldDefine&opcode=OpSphincs', 'OpFieldDefine&opcode=OpFieldDefine', '__proto__', 'opfielddefine'])(
    'keeps an unknown or ambiguous proposal in the first read-only lesson (%s)', value => {
      const html = render('?opcode='+value+'&enabled=1&roadmapGrant=15');
      expect(html).toContain('data-research-only="0xDB"');
      expect(html).toContain('href="/opcodes#op-OpUnknown219"');
      expect(html).toContain('unavailable for spending');
      expect(html).not.toContain('Approved locally');
      expect(html).not.toMatch(/<(button|form)\b/);
    },
  );

  it('shares only unambiguous work areas and comparisons without copying private choices', () => {
    const shared = render('?area=execution&opcode=OpFieldSub&enabled=true&roadmapGrant=15', {roadmapGrant:15});
    expect(shared).toContain('href="/roadmap?area=execution&amp;opcode=OpFieldSub#review"');
    for (const id of ['studio','activity','bigger-picture','history']) {
      expect(shared).toContain('href="/roadmap?area=execution&amp;opcode=OpFieldSub#'+id+'"');
    }
    expect(shared).not.toContain('enabled=true');
    expect(shared).not.toContain('roadmapGrant');
    expect(shared).not.toContain('Replay blocked');
    const ambiguous = render('?area=execution&area=adoption&opcode=OpFieldSub&opcode=OpSphincs');
    expect(ambiguous).toContain('data-work-area="foundation"');
    expect(ambiguous).toContain('href="/roadmap?area=foundation#review"');
  });

  it('only reads four fictional choices from the current history entry', () => {
    const offline = mask => renderToStaticMarkup(
      <MemoryRouter initialEntries={[{pathname:'/grant',state:{roadmapGrant:mask}}]}><GrantExample/></MemoryRouter>,
    );
    for (let mask = 0; mask < 16; mask++) {
      expect(render('', {roadmapGrant:mask})).not.toMatch(/Approved locally|Replay blocked|Approval pending/);
      const html = offline(mask);
      expect(html).toContain(mask >= 8 ? 'Replay blocked' : [3,5,6,7].includes(mask) ? 'Approved locally' : 'Approval pending');
    }
    for (const mask of [-1, 16, '9', 2.5, null, {}, [8]]) {
      expect(offline(mask)).toContain('Approved locally');
    }
  });

  it('distinguishes the native and visual editors and a fresh Studio sample', () => {
    const html = render('');
    expect(html).toMatch(/SilverScript[^<]*<a [^>]+>Build<\/a>/);
    expect(html).toContain('>Logic Studio</a>');
    expect(html).toContain('id="bigger-picture"');
    expect(html).not.toMatch(/grant example in Studio|[?]vprog=/);
  });
});

it('OP3b stale editorial claims cannot grant unsupported byte operations', async () => {
  const original = { ...roadmap };
  try {
    roadmap.policy_input = true;
    roadmap.reviewed = '2024-01-01';
    roadmap.tracks = roadmap.tracks.map(item => item.id === 'scripting'
      ? { ...item, reviewed:roadmap.reviewed, status:'Unsupported instructions enabled for spending' }
      : item);
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/roadmap?area=scripting&opcode=OpFieldDefine#review']}><Roadmap/></MemoryRouter>,
    );
    expect(html).toContain('Unsupported instructions enabled for spending');
    expect(html).toContain('Source reviewed ' + roadmap.reviewed);
    expect(html).toContain('unavailable for spending');
    expect(html).not.toMatch(/<(button|form)\b/);

    const { assertOpcodeOperation, opcodeReadiness } = await import('../../lib/opcodePolicy.js');
    for (const {byte} of roadmap.opcodes) {
      expect(opcodeReadiness(Number(byte),'inspect').allowed).toBe(true);
      for (const operation of ['author','compile','execute','publish','fund','sign','spend','recover']) {
        expect(opcodeReadiness(Number(byte), operation).allowed).toBe(false);
        expect(() => assertOpcodeOperation(byte.slice(2), {
          operation, network:'mainnet', enabled:true, policy_input:true,
        })).toThrow(/Unsupported Kaspa opcode/);
      }
    }
  } finally {
    Object.assign(roadmap,original);
  }
});
