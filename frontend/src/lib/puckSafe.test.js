import { describe, expect, it } from 'vitest';
import { safePuckData } from './puckSafe.js';

const config = { components: { Hero: {}, CoverStage: {}, UnknownBlock: {} } };

describe('safePuckData', () => {
  it('keeps registered blocks and remaps missing types', () => {
    const next = safePuckData({
      root: { props: { accentColor: '#49EACB' } },
      content: [
        { type: 'CoverStage', props: { id: 'cover', title: 'A' } },
        { type: 'DeletedWidget', props: { id: 'gone' } },
      ],
    }, config);
    expect(next.content[0].type).toBe('CoverStage');
    expect(next.content[1].type).toBe('UnknownBlock');
    expect(next.content[1].props.name).toBe('DeletedWidget');
    expect(next.root.props.accentColor).toBe('#49EACB');
  });
});
