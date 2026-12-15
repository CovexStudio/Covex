import { describe, expect, it, beforeEach } from 'vitest';
import { installBrowserEnvStub } from '../__tests__/helpers/browserEnvStub.js';
import {
  storageIsPrivate,
  welcomeNoticeDismissed,
  dismissWelcomeNotice,
  WELCOME_NOTICE_KEY,
  __resetWelcomeConsentForTests,
} from './welcomeConsent.js';

installBrowserEnvStub();

describe('welcome notice helpers', () => {
  beforeEach(() => {
    __resetWelcomeConsentForTests();
    try { sessionStorage.removeItem(WELCOME_NOTICE_KEY); } catch { /* */ }
    try { localStorage.clear(); } catch { /* */ }
  });

  it('treats a working localStorage as a normal window', () => {
    expect(storageIsPrivate()).toBe(false);
  });

  it('remembers a dismissed notice for the tab', () => {
    expect(welcomeNoticeDismissed()).toBe(false);
    dismissWelcomeNotice();
    expect(welcomeNoticeDismissed()).toBe(true);
  });
});
