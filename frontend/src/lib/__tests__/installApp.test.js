import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  COVEX_APP_PROTOCOL,
  computerInstallPlace,
  isIosDevice,
  promptInstall,
} from '../installApp.js';

const app = readFileSync(new URL('../../App.jsx', import.meta.url), 'utf8');
const manifest = readFileSync(new URL('../../../public/manifest.json', import.meta.url), 'utf8');

describe('Covex desktop app install', () => {
  it('names a protocol the installed PWA can open', () => {
    expect(COVEX_APP_PROTOCOL).toBe('web+covex://open');
    expect(readFileSync(new URL('../installApp.js', import.meta.url), 'utf8')).toContain("siteUrl('/?app=open')");
    expect(manifest).toContain('"protocol": "web+covex"');
    expect(manifest).toContain('"platform": "webapp"');
    expect(manifest).toContain('focus-existing');
  });

  it('keeps the header free of an Open app chip', () => {
    expect(app).not.toContain('InstallAppButton');
    expect(app).not.toContain('requestFullscreen');
  });

  it('describes Windows, Mac, and iPhone install places', () => {
    expect(computerInstallPlace('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('the Start menu');
    expect(computerInstallPlace('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('Applications and the Dock');
    expect(isIosDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(true);
    expect(isIosDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(false);
  });

  it('refuses to prompt when this browser has not offered install', async () => {
    await expect(promptInstall()).resolves.toEqual({ outcome: 'unavailable' });
  });
});
