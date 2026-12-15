import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EXEC_MODES,
  LABEL_SCRIPT_ACCEPTED,
  LABEL_UNCHECKED,
  LABEL_VERIFIED,
  compileStatusLabel,
  execArgFields,
  isExecVerified,
  isScriptExecVerified,
  parseExecArgs,
  parseScriptSatisfier,
  witnessTextFromValues,
} from '../execVerify.js';

const TERMINAL = readFileSync(new URL('../../components/SilverTerminal.jsx', import.meta.url), 'utf8');
const DEPLOY = readFileSync(new URL('../../components/BuildDeploy.jsx', import.meta.url), 'utf8');

const KEY = '0b'.repeat(32);

describe('compile status is unchecked until the engine passes', () => {
  it('names the two labels exactly', () => {
    expect(compileStatusLabel(false)).toBe(LABEL_UNCHECKED);
    expect(compileStatusLabel(true)).toBe(LABEL_VERIFIED);
    expect(LABEL_UNCHECKED).toBe('Compiled. Not yet test-run.');
    expect(LABEL_VERIFIED).toBe('Compiled + exec-verified');
  });

  it('refuses a silverc body that only says success', () => {
    expect(isExecVerified({
      success: true,
      exec_verified: false,
      verification: 'unchecked',
      script_hex: '00',
    })).toBe(false);
    expect(isExecVerified({ success: true })).toBe(false);
    expect(isExecVerified({
      success: true,
      exec_verified: true,
      verification: 'unchecked',
    })).toBe(false);
  });

  it('accepts only the engine body with the preflight on', () => {
    expect(isExecVerified({
      success: true,
      exec_verified: true,
      verification: 'exec-verified',
      exit_code: 0,
    })).toBe(false);
    expect(isExecVerified({
      success: true,
      exec_verified: true,
      verification: 'exec-verified',
      preflight: 'off',
      exit_code: 0,
    })).toBe(false);
    expect(isExecVerified({
      success: true,
      exec_verified: true,
      verification: 'exec-verified',
      preflight: 'on',
      exit_code: 0,
    })).toBe(true);
  });

  it('keeps a short witness from being sent', () => {
    expect(parseExecArgs('singlesig', '').error).toBeTruthy();
    expect(parseExecArgs('singlesig', 'abcd').error).toBeTruthy();
    expect(parseExecArgs('singlesig', KEY).args).toEqual([KEY]);
    expect(parseExecArgs('singlesig', `0x${KEY}`).args).toEqual([KEY]);
  });

  it('labels each engine mode and keeps a gap from shifting a later field', () => {
    expect(execArgFields('standalone')).toEqual([]);
    expect(execArgFields('nope')).toEqual([]);
    for (const mode of EXEC_MODES) {
      if (mode === 'standalone') continue;
      const fields = execArgFields(mode);
      expect(fields.length).toBeGreaterThan(0);
      expect(fields.map((field) => field.index)).toEqual(fields.map((_, index) => index));
    }
    const hash = execArgFields('hashlock');
    expect(hash.map((field) => field.label)).toEqual(['32-byte key', 'Preimage']);
    expect(hash[0].placeholder).toBe('64 hex characters');
    expect(hash[1].placeholder).toBe('even-length hex');
    expect(execArgFields('binary').find((field) => field.label === 'Branch byte').placeholder).toBe('00, 01, or 02');
    expect(execArgFields('htlc').find((field) => field.label === 'Branch byte').placeholder).toBe('00 or 01');
    const channel = execArgFields('channel').map((field) => field.label);
    expect(new Set(channel).size).toBe(channel.length);
    expect(witnessTextFromValues('standalone', { 0: 'aa' })).toBe('');
    expect(witnessTextFromValues('hashlock', { 0: ' aa ', 1: '' })).toBe('aa');
    expect(parseExecArgs('hashlock', witnessTextFromValues('hashlock', { 0: 'aa', 1: '' })).error).toBeTruthy();
    const pre = 'cd'.repeat(4);
    expect(parseExecArgs('hashlock', witnessTextFromValues('hashlock', { 0: ` ${KEY} `, 1: pre })).args).toEqual([KEY, pre]);
    const gapped = witnessTextFromValues('htlc', { 0: KEY, 1: '', 2: '01', 3: pre });
    expect(parseExecArgs('htlc', gapped).error).toBeTruthy();
    expect(TERMINAL).toContain('witnessTextFromValues');
    expect(TERMINAL).not.toContain('setExecArgs');
  });

  it('the compile panel uses the labels and does not treat silverc success as verified', () => {
    expect(TERMINAL).toContain("exec_verified: false");
    expect(TERMINAL).toContain("verification: 'unchecked'");
    expect(TERMINAL).toContain('compileStatusLabel(verified)');
    expect(TERMINAL).toContain('isExecVerified(data)');
    expect(TERMINAL).toContain('preflight: data.preflight');
    expect(TERMINAL).toContain('execution preflight off');
    expect(TERMINAL).toContain('apiUrl(\'/script/exec\')');
    expect(TERMINAL).toContain("data-verification={verified ? 'exec-verified' : 'unchecked'}");
    expect(TERMINAL).toContain("mode: 'p2sh'");
    expect(TERMINAL).toContain('script_hex: result.script_hex');
    expect(TERMINAL).toContain('isScriptExecVerified(data)');
    expect(TERMINAL).toContain('exec_verified: false');
    expect(TERMINAL).toContain('LABEL_SCRIPT_ACCEPTED');
    expect(TERMINAL).toContain('data-script-engine="1"');
    expect(TERMINAL).toContain('This page did not build a proof.');
    expect(TERMINAL).not.toContain('does not fund this script from this page');
    expect(TERMINAL).not.toContain('did not run the script');
    expect(TERMINAL).not.toMatch(/>compiled<\/span>/);
    expect(DEPLOY).toContain("artifact.language === 'silverscript'");
    expect(DEPLOY).toContain('compiledReceiverBound(source)');
    const shield = TERMINAL.indexOf('verified ? <ShieldCheck');
    expect(shield).toBeGreaterThan(-1);
  });

  it('verifies a p2sh satisfier only when the preflight is on and the compile flag stays false', () => {
    const accepted = {
      success: false,
      exec_verified: false,
      script_exec_verified: true,
      engine_accepted: true,
      verification: 'script-exec-verified',
      preflight: 'on',
      mode: 'p2sh',
    };
    expect(isScriptExecVerified(accepted)).toBe(true);
    expect(isExecVerified(accepted)).toBe(false);
    expect(LABEL_SCRIPT_ACCEPTED).toBe('Engine accepted this satisfier.');
    expect(isScriptExecVerified({ ...accepted, preflight: 'off' })).toBe(false);
    expect(isScriptExecVerified({ ...accepted, success: true })).toBe(false);
    expect(isScriptExecVerified({ ...accepted, exec_verified: true })).toBe(false);
    expect(isScriptExecVerified({ ...accepted, mode: 'singlesig' })).toBe(false);
    expect(isScriptExecVerified({ ...accepted, verification: 'exec-verified' })).toBe(false);
    expect(parseScriptSatisfier('').args).toEqual(['']);
    expect(parseScriptSatisfier('  0xAB ').args).toEqual(['ab']);
    expect(parseScriptSatisfier('abc').error).toBeTruthy();
    expect(compileStatusLabel(false)).toBe('Compiled. Not yet test-run.');
  });

  it('surfaces a rejected engine body as not verified', () => {
    const rejected = {
      success: false,
      exec_verified: false,
      verification: 'rejected',
      exit_code: 1,
      stderr: 'VerifyError',
    };
    expect(isExecVerified(rejected)).toBe(false);
    expect(compileStatusLabel(isExecVerified(rejected))).toBe('Compiled. Not yet test-run.');
  });
});
