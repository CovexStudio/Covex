import { describe, expect, it } from 'vitest';
import { liveStatusColor, liveStatusKey, liveStatusProps } from '../liveStatus.js';

describe('host-owned live status colour', () => {
  it('paints Open and Active mint, never a creator accent', () => {
    expect(liveStatusKey('Open')).toBe('open');
    expect(liveStatusKey('Active')).toBe('open');
    expect(liveStatusColor('Open')).toBe('#49EACB');
    expect(liveStatusColor('Closed')).toBe('#86868b');
    expect(liveStatusProps('Status', 'Open')).toMatchObject({
      'data-live-status': 'open',
      style: { color: '#49EACB' },
    });
  });
});
