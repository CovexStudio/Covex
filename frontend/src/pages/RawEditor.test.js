import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe,it,expect,vi } from 'vitest';
import RawEditor from './RawEditor.jsx';

function markup(value,error) {
  const change=vi.fn();
  const body=renderToStaticMarkup(createElement(RawEditor,{value,onChange:change,error}));
  expect(change).not.toHaveBeenCalled();
  return body;
}

describe('Raw public script editor',()=>{
  it('keeps the existing native input and its name on a blank project',()=>{
    const body=markup('');
    expect(body.match(/<textarea /g)).toHaveLength(1);
    expect(body).toContain('aria-label="Redeem hex or assembly"');
    expect(body).toContain('aria-autocomplete="list"');
    expect(body).toContain('Cut selection');
    expect(body).toContain('Find and replace');
    expect(body).toContain('Control+f Meta+f');
    expect(body).not.toContain('role="listbox"');
  });
  it('preserves offsets, tabs, whitespace and empty final lines while highlighting assembly',()=>{
    const text='Op2\tOp3 OpAdd\n5 OpEqual  # compare\n\n';
    const body=markup(text);
    expect(body).toContain('1\n2\n3\n4');
    expect(body).toContain('data-tone="sv-keyword">OpAdd</span>');
    expect(body).toContain('data-tone="sv-comment"># compare</span>');
    expect(body).toContain('data-tone="sv-number">5</span>');
    expect(body).toContain(text+'</textarea>');
    expect(body.replace(/<[^>]+>/g,'')).toContain(text);
  });
  it('treats a raw hex buffer as bytes, preserving exact input, spacing and case',()=>{
    const text='0xAC 02\n5203';
    const body=markup(text);
    expect(body).toContain('data-tone="bytes">'+text+'</span>');
    expect(body).not.toContain('data-tone="sv-keyword"');
    expect(body).toContain(text+'</textarea>');
  });
  it('never evaluates literal or comment markup',()=>{
    const body=markup('"x\\"#y" OpDrop // <img src=example>');
    expect(body).not.toContain('<img');
    expect(body).toContain('data-tone="sv-comment">// &lt;img src=example&gt;');
    expect(body).toContain('data-tone="sv-string">&quot;x\\&quot;#y&quot;');
  });
  it('exposes an exact jump target only for diagnostics with a valid source location',()=>{
    const source='Op1\n  OpBroken';
    const body=markup(source,'Line 2, column 3. Unknown opcode.');
    expect(body).toContain('Error at line 2, column 3');
    expect(body).toContain('<mark>OpBroken</mark>');
    expect(body).toContain(source+'</textarea>');
    expect(markup(source,'No location')).not.toContain('raw-jump');
  });
  it('bounds decorative DOM nodes for large scripts',()=>{
    const text='Op1\n'.repeat(10000);
    const body=markup(text);
    expect(body).toContain(text+'</textarea>');
    expect((body.match(/<span/g)||[]).length).toBeLessThan(30);
  });
});
