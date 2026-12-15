import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CSS = readFileSync(fileURLToPath(new URL('../../../../wallet/web/style.css', import.meta.url)), 'utf8');
const CONNECT = readFileSync(fileURLToPath(new URL('../../../../wallet/web/connect.js', import.meta.url)), 'utf8');
const HTML = readFileSync(fileURLToPath(new URL('../../../../wallet/web/index.html', import.meta.url)), 'utf8');

describe('wallet passphrase Show control', () => {
  it('reserves padding inside the field so Show cannot sit on the typed text', () => {
    expect(CSS).toContain('.password-field,\n.input-action-field {\n  position: relative;\n  display: block;');
    expect(CSS).toContain('padding: 12px 4.5rem 12px 14px;');
    expect(CSS).toContain('.password-toggle,\n.input-action-field button {\n  position: absolute;');
    expect(CSS).toContain('right: 4px;');
    expect(CSS).not.toMatch(/\.password-field[\s\S]{0,80}grid-template-columns/);
  });

  it('keeps Show on the approval unlock sheet and the hosted forms', () => {
    expect(CONNECT).toContain("inputWrap.className = 'password-field'");
    expect(CONNECT).toContain("show.className = 'password-toggle'");
    expect(HTML).toContain('class="password-field"');
    expect(HTML).toContain('class="password-toggle"');
  });
});
