import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8');

describe('Welcome notice is browse-first', () => {
  it('renders the app shell without a first-visit wall', () => {
    expect(source).toContain('<ShellOrWelcome>');
    expect(source).toContain('{children}');
    expect(source).toContain('data-welcome-notice="1"');
    expect(source).toContain('welcome-notice');
    const notice = source.slice(source.indexOf('data-welcome-notice'), source.indexOf('data-welcome-notice') + 280);
    expect(notice).toContain('z-30');
    expect(notice).not.toContain('z-[45]');
    expect(source).toContain('Spending rules locked on Kaspa.');
    expect(source).toContain('Connecting a wallet, signing, or deploying');
    expect(source).toContain('Dismiss');
    expect(source).not.toContain('welcome-notice-mark');
    expect(source).toContain('<LegalGateHost />');
    expect(source).not.toContain('Welcome to COVEX');
    expect(source).not.toContain('Proceed to required acceptance');
    expect(source).not.toContain('Accept and continue');
  });

  it('keeps the private-window note behind a private-window check', () => {
    expect(source).toContain('storageIsPrivate');
    expect(source).toContain('A private window remembers this for this visit only.');
    expect(source).toContain('{privateWindow ?');
  });

  it('skips the notice on embeds and legal documents', () => {
    expect(source).toContain("startsWith('/embed/')");
    expect(source).toContain('isWelcomeOpenPath');
  });
});
