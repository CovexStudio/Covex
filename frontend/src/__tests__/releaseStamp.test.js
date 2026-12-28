import { expect, it } from 'vitest';
import { resolveConfig } from 'vite';
import config from '../../vite.config.js';

it('only a production build can replace the deployment stamp when Vite closes', async () => {
  const active = async command => {
    const resolved = await resolveConfig({ ...config, configFile: false }, command);
    return resolved.plugins.filter(plugin => plugin.name === 'covex-build-stamp');
  };
  expect(await active('serve')).toHaveLength(0);
  expect(await active('build')).toHaveLength(1);
});
