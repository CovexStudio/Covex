import { defineConfig } from '@playwright/test';

const visualEngine=process.env.COVEX_VISUAL_ENGINE || 'chromium';
if(!['chromium','firefox','webkit'].includes(visualEngine))throw Error('Unknown visual inspection engine');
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
    ...(name==='visual'?{use:{browserName:visualEngine,launchOptions:visualEngine==='webkit' && process.env.WEBKIT_EXECUTABLE_PATH ?
      {executablePath:process.env.WEBKIT_EXECUTABLE_PATH}:{}}}:{}),
    name, testMatch: '**/' + name + '.spec.js',
  })),
});
