import { describe, it, expect } from 'vitest';
import { parseRequest, parseLog, startBridge } from './bridge.js';

describe('bridge page methods (integrated shell)', () => {
  it('accepts the page calls with strict params', () => {
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.info' }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.share' }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.share', params: { copy: false } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.share', params: { copy: 'false' } }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.details', params: { part: 'coins' } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.details', params: { part: 'wallet' } }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.theme', params: { bg: '#000', radius: 8 } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.theme', params: { bg: { x: 1 } } }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.layout', params: { layout: 'integrated', theme: 'bg=#000' } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'page.layout', params: { theme: 'x'.repeat(601) } }).ok).toBe(false);
  });
  it('reads console lines and skips the rate count for them', async () => {
    expect(parseLog({ cvx: 1, log: 'warn', text: 'hi' })).toEqual({ level: 'warn', text: 'hi' });
    expect(parseLog({ cvx: 1, log: 'eval', text: 'x' })).toBeNull();
    const frameWin = { postMessage: () => {} };
    let onMsg = null;
    const win = { addEventListener: (_, f) => { onMsg = f; }, removeEventListener: () => {} };
    const lines = [];
    startBridge({ frame: { contentWindow: frameWin }, handlers: {}, win, onLog: (l) => lines.push(l) });
    for (let i = 0; i < 50; i += 1) await onMsg({ source: frameWin, data: { cvx: 1, log: 'log', text: String(i) } });
    await onMsg({ source: { other: 1 }, data: { cvx: 1, log: 'log', text: 'not ours' } });
    expect(lines.length).toBe(50);
  });
});
