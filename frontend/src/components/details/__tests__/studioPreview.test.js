import {describe, expect, it} from 'vitest';
import {studioPreviewLabel} from '../detailsState.js';

describe('Studio preview source in Details', () => {
  it('distinguishes a selected design scene from the server snapshot behind it', () => {
    expect(studioPreviewLabel({scene:true,saved:true,revision:7})).toBe('Design scene');
    expect(studioPreviewLabel({saved:true,revision:7})).toBe('Saved revision 7');
    expect(studioPreviewLabel({saved:true,revision:0})).toBe('No preview loaded');
  });
  it('labels public, running, static and empty views separately', () => {
    expect(studioPreviewLabel({published:true})).toBe('Published event');
    expect(studioPreviewLabel({running:true})).toBe('Local preview with scripts');
    expect(studioPreviewLabel({layout:true})).toBe('Static layout with scripts off');
    expect(studioPreviewLabel({})).toBe('No preview loaded');
  });
});
