import { describe, expect, it } from 'vitest';
import { detectSource, siteFromCode } from '../siteFromCode.js';
import { blake2b256, emptyBoard, redeemRaffle, termsFrom } from '../ticket10.js';
import { publicKit } from '../ticket10Plan.js';

const toHex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('');

describe('siteFromCode', () => {
  it('detects redeem hex, raffle kits, SilverScript, and HTML', () => {
    expect(detectSource('<h1>Hi</h1>').kind).toBe('html');
    expect(detectSource('aa20' + 'ab'.repeat(32) + '87').kind).toBe('redeem_hex');
    expect(detectSource('pragma silverscript ^0.1.0;\ncontract Vault() {}').kind).toBe('silverscript');
    const key = new Uint8Array(32).fill(3);
    const kit = publicKit(termsFrom(key, key, blake2b256('secret'), 565768305n), emptyBoard());
    expect(detectSource(JSON.stringify(kit)).kind).toBe('raffle_kit');
  });

  it('builds a page from the ten-seat redeem', async () => {
    const key = new Uint8Array(32).fill(7);
    const hex = toHex(redeemRaffle(emptyBoard(), termsFrom(key, key, blake2b256('secret'), 565768305n)));
    const built = await siteFromCode(hex);
    expect(built.ok).toBe(true);
    expect(built.html).toContain('Ten-seat ticket board');
    expect(built.html).toContain('98 KAS');
    expect(built.html).toContain('custom-ui-bridge.js');
    expect(built.note).toMatch(/bytes of redeem/);
  });

  it('keeps HTML as a page', async () => {
    const built = await siteFromCode('<main><h1>Hello</h1></main>');
    expect(built.ok).toBe(true);
    expect(built.source).toBe('html');
    expect(built.html).toContain('<h1>Hello</h1>');
  });

  it('builds a hall from a raffle kit', async () => {
    const key = new Uint8Array(32).fill(9);
    const kit = publicKit(termsFrom(key, key, blake2b256('kit'), 565768305n), emptyBoard());
    const built = await siteFromCode(JSON.stringify(kit));
    expect(built.ok).toBe(true);
    expect(built.html).toContain('Seat 01');
    expect(built.html).toContain('Ticket lock');
  });
});
