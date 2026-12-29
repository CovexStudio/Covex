import { afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { copyDesignValue, studioCopyController } from '../ideCanvasColor.js';
import { addDesignBlock } from '../ideArt.js';
import ManualCopy from '../ManualCopy.jsx';
import { SentTransaction } from '../IdeTx.jsx';
import IdeStyle from '../IdeStyle.jsx';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('provides complete selectable content on failure, including long IDs and multiline code', () => {
  for (const text of ['#4de3c8', 'ab'.repeat(32), 'a {\n  color: #000;\n}']) {
    const markup = renderToStaticMarkup(<ManualCopy text={text} label="Copy value" />);
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-label="Copy value"');
    expect(markup).toContain('readOnly');
    expect(markup).toContain(text);
    const field = ManualCopy({ text }).props.children[1];
    expect(field.type).toBe(text.length <= 40 && !text.includes('\n') ? 'input' : 'textarea');
    const currentTarget = { select: vi.fn(), selectionStart: 0, selectionEnd: 0 };
    field.props.onFocus({ currentTarget });
    field.props.onClick({ currentTarget });
    currentTarget.selectionEnd = 3;
    field.props.onClick({ currentTarget });
    expect(currentTarget.select).toHaveBeenCalledTimes(2);
  }
  const markup = renderToStaticMarkup(<ManualCopy text={'</textarea>\n<script>example()</script>'} />);
  expect(markup).not.toContain('<script>');
});

it('labels transaction copies and keeps the initial style and transaction panels passive', () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const sent = renderToStaticMarkup(<SentTransaction entry="Settle" txid={'12'.repeat(32)} setToast={vi.fn()} />);
  expect(sent).toContain('Copy transaction ID ending in 121212');
  expect(sent).toContain('12121212…121212');
  const style = renderToStaticMarkup(<IdeStyle files={{}} onInsert={vi.fn()} />);
  expect(style).toContain('ide-style-code');
  expect(style).toContain('>Copy</button>');
  expect(sent + style).not.toMatch(/Copied|Clipboard unavailable/);
  expect(writeText).not.toHaveBeenCalled();
});

it('adds stylesheet rules only after the open editor confirms the markup insertion', () => {
  const code = { html: '<main>Terms</main>', css: 'main { margin: 0; }' };
  const onInsert = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(undefined).mockReturnValueOnce(true);
  const onWrite = vi.fn();
  const onAppend = vi.fn();
  const options = { code, files: {}, activePath: 'terms.html', onInsert, onWrite, onAppend };
  expect(addDesignBlock(options)).toBe(false);
  expect(addDesignBlock(options)).toBe(false);
  expect(onWrite).not.toHaveBeenCalled();
  expect(onAppend).not.toHaveBeenCalled();
  expect(addDesignBlock(options)).toBe(true);
  expect(onInsert).toHaveBeenCalledWith(code.html);
  expect(onAppend.mock.calls).toEqual([['style.css', code.css]]);
});

it('preserves direct insertion into index.html and recognizes pre-existing markup', () => {
  const code = { html: '<main>Terms</main>', css: 'main { margin: 0; }' };
  const files = { 'index.html': { text: '<body></body>' } };
  const onInsert = vi.fn();
  const onWrite = vi.fn((name, text) => { files[name] = { text }; });
  const onAppend = vi.fn();
  const options = { code, files, activePath: 'style.css', onInsert, onWrite, onAppend };
  expect(addDesignBlock(options)).toBe(true);
  expect(files['index.html'].text).toBe('<body>  <main>Terms</main>\n</body>');
  expect(addDesignBlock(options)).toBe(false);
  expect(onInsert).not.toHaveBeenCalled();
  expect(onWrite).toHaveBeenCalledTimes(1);
  expect(onAppend).toHaveBeenCalledWith('style.css', code.css);
});

it('distinguishes a confirmed clipboard write from a missing or refused operation', async () => {
  const notify = vi.fn();
  const fallback = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText: fallback } });
  for (const clipboard of [
    null, {}, { writeText: () => undefined }, { writeText: async () => false },
    { writeText: () => { throw Error('unavailable'); } },
    { writeText: async () => { throw Error('permission denied'); } },
  ]) {
    notify.mockClear();
    const result = await copyDesignValue('code', notify, clipboard, { failure: 'Copy the code manually.' });
    expect(result).toBe(false);
    expect(notify.mock.calls).toEqual([['Copy the code manually.']]);
  }
  expect(fallback).not.toHaveBeenCalled();
});

it('handles inaccessible browser permissions without reading from the clipboard', async () => {
  const notify = vi.fn();
  vi.stubGlobal('navigator', { get clipboard() { throw Error('blocked'); } });
  expect(await copyDesignValue('text', notify)).toBe(false);
  expect(notify).toHaveBeenCalledWith(expect.stringMatching(/copy.*manually/i));
  vi.stubGlobal('navigator', {});
  expect(await copyDesignValue('text')).toBe(false);
});

it('only confirms the exact complete value after permission and write have resolved', async () => {
  const notify = vi.fn();
  const text = '12af'.repeat(16);
  let release;
  const writeText = vi.fn(() => new Promise(resolve => { release = resolve; }));
  const pending = copyDesignValue(text, notify, { writeText }, { success: 'Transaction ID copied.' });
  expect(writeText.mock.calls).toEqual([[text]]);
  expect(notify).not.toHaveBeenCalled();
  release();
  expect(await pending).toBe(true);
  expect(notify.mock.calls).toEqual([['Transaction ID copied.']]);
});

it('keeps the most recent refusal visible when an earlier write finishes late', async () => {
  vi.useFakeTimers();
  let release;
  const writeText = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockRejectedValueOnce(Error('denied')).mockResolvedValueOnce(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const report = vi.fn();
  const action = studioCopyController(report);
  const first = action.copy('old');
  expect(report.mock.calls).toEqual([['pending', 'old']]);
  expect(await action.copy('new')).toBe(false);
  release();
  expect(await first).toBe(false);
  vi.advanceTimersByTime(5000);
  expect(report.mock.calls).toEqual([['pending', 'old'], ['pending', 'new'], ['blocked', 'new']]);
  expect(await action.copy('retry')).toBe(true);
  expect(report).toHaveBeenLastCalledWith('copied', 'retry');
  vi.advanceTimersByTime(1600);
  expect(report).toHaveBeenLastCalledWith('idle', '');
});

it('clears timers and drops stale writes after the panel or its value changes', async () => {
  vi.useFakeTimers();
  let release;
  const writeText = vi.fn().mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const report = vi.fn();
  const action = studioCopyController(report);
  expect(await action.copy('first')).toBe(true);
  expect(vi.getTimerCount()).toBe(1);
  const pending = action.copy('second');
  expect(vi.getTimerCount()).toBe(0);
  action.reset();
  report.mockClear();
  release();
  expect(await pending).toBe(false);
  expect(report).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
