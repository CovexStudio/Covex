import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  workers: 2,
  retries: 0,
  forbidOnly: true,
  reporter: [['list'], ['html', { outputFolder: 'e2e-report', open: 'never' }]],
  use: {
    browserName: 'chromium', serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' },
    screenshot: 'only-on-failure', trace: 'off',
  },
  projects: ['visual', 'smoke', 'overflow', 'hosted', 'extension', 'studio-local', 'public-pages', 'shell-mobile', 'activity', 'home-resize', 'recovery-ui', 'wallet-startup', 'game-clock', 'home-paths', 'studio-mark', 'research-boundary', 'offline-research', 'closed-events', 'game-runner'].map(name => ({
    name, testMatch: '**/' + name + '.spec.js',
  })),
});
