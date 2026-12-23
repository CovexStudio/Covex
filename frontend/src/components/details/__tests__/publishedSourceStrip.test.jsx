import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { Snippet } from '../PublishedSource.jsx';
import { stripComments } from '../../../lib/platform/stripComments.js';

const raw = ['// header note','pragma silverscript ^0.1.0;','contract Lobby(int a) {','  /* block */','  entrypoint function join(int n) {','    require(n > 0); // inline','  }','}'].join('\n');

describe('PublishedSource strips covenant comments for display', () => {
  it('renders covenant source without // or /* */ comments', () => {
    const html = renderToString(<Snippet name="lobby.sil" text={raw} display={stripComments(raw)} hash="x"/>);
    expect(html).not.toContain('header note');
    expect(html).not.toContain('block');
    expect(html).not.toContain('inline');
    expect(html).toContain('require');
  });
  it('wraps both RemoteFile and the Covenant source tab in stripComments', () => {
    const src = readFileSync(resolve(import.meta.dirname, '..', 'PublishedSource.jsx'), 'utf8');
    expect(src).toContain('display:stripComments(text)');
    expect(src).toContain('display={stripComments(source)}');
    expect(src).toContain('hash={c.sourceSha256}');
  });
});
