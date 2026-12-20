import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { highlightSegments } from '../../lib/silverContract.js';
import { highlightKaspaScript } from '../../lib/opcodeScript.js';
import TerminalSource, { TerminalInk } from '../TerminalSource.jsx';

function roles(tokens, cls) {
  return tokens.filter(token => token.cls === 'sv-' + cls).map(token => token.text);
}

describe('Build editor syntax', () => {
  it('distinguishes declaration and reference roles without rewriting the source', () => {
    const source = [
      'contract Vault(byte[32] key, int days) {',
      '\tentry release(sig proof) {',
      '    int constant LIMIT = 7;',
      '    bool valid = checkSig(proof, key);',
      '    require(valid && this.age >= days); // checkSig(ignored)',
      '    string note = "fee > 1";',
      '  }',
      '}',
      '',
    ].join('\n');
    const tokens = highlightSegments(source);
    expect(tokens.map(token => token.text).join('')).toBe(source);
    expect(roles(tokens, 'function')).toEqual(['release', 'checkSig']);
    expect(roles(tokens, 'type')).toContain('Vault');
    expect(roles(tokens, 'param')).toEqual(['key', 'days', 'proof', 'proof', 'key', 'days']);
    expect(roles(tokens, 'constant')).toContain('LIMIT');
    expect(roles(tokens, 'variable')).toContain('valid');
    expect(roles(tokens, 'builtin')).toEqual(['this.age']);
    expect(roles(tokens, 'operator')).toContain('>=');
    expect(roles(tokens, 'string')).toEqual(['"fee > 1"']);
  });

  it('recognises Argent actors, state types and parameters, including incomplete edits', () => {
    const source = 'state Balance { int value; }\r\nactor Bank owns Balance {\n' +
      'fn copy(Balance original) -> Balance { return original; }\n/* entry false()\n';
    const tokens = highlightSegments(source, 'argent');
    expect(tokens.map(token => token.text).join('')).toBe(source);
    expect(roles(tokens, 'type')).toContain('Balance');
    expect(roles(tokens, 'keyword')).toEqual(['state', 'actor', 'owns', 'fn', 'return']);
    expect(roles(tokens, 'param')).toEqual(['original', 'original']);
    expect(roles(tokens, 'function')).toEqual(['copy']);
    expect(roles(tokens, 'comment')).toEqual(['/* entry false()\n']);
  });

  it('uses the assembler opcode families while retaining literal escapes and comment markers', () => {
    const source = 'Op2 Op3 OP_ADD OP_CHECKSIG "a\\"#b" # fee';
    const tokens = highlightKaspaScript(source, { families: true });
    expect(tokens.map(token => token.text).join('')).toBe(source);
    expect(roles(tokens, 'constant')).toEqual(['Op2', 'Op3']);
    expect(roles(tokens, 'function')).toEqual(['OP_ADD']);
    expect(roles(tokens, 'builtin')).toEqual(['OP_CHECKSIG']);
    expect(roles(tokens, 'string')).toEqual(['"a\\"#b"']);
    expect(roles(tokens, 'comment')).toEqual(['# fee']);
  });

  it('preserves empty final lines, escapes markup and marks only real diagnostic lines', () => {
    const source = '// <script>alert(1)</script>\r\nentry\n';
    const render = line => renderToStaticMarkup(
      <TerminalSource field={{ current: null }} language="silver" source={source} errorLine={line}>
        <pre><TerminalInk source={source} language="silver" /></pre>
      </TerminalSource>,
    );
    expect(render(2)).toContain('1\n2\n3');
    expect(render(2)).toContain('data-error-line="2"');
    expect(render(2)).not.toContain('<script>');
    expect(render(4)).not.toContain('data-error-line=');
  });

  it('keeps syntax legible on the editor, active line and error background', () => {
    const css = readFileSync(new URL('../terminalSource.css', import.meta.url), 'utf8');
    function luminance(hex) {
      const channels = hex.match(/\w\w/g).map(byte => parseInt(byte, 16) / 255)
        .map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    }
    const ink = [...css.matchAll(/data-syntax="sv-\w+"\]\s*\{ color: (#[a-f0-9]{6})/g)];
    expect(ink.length).toBeGreaterThanOrEqual(10);
    for (const surface of ['paper', 'current', 'error']) {
      const ground = css.match(new RegExp('--' + surface + ': (#[a-f0-9]{6})'))[1];
      for (const [, token] of ink) {
        expect((luminance(token) + 0.05) / (luminance(ground) + 0.05), token + ' on ' + ground).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
