import {describe, expect, it} from 'vitest';
import {studioPreviewLabel,studioSaveLabel} from '../detailsState.js';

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

describe('Studio save status', () => {
  it('distinguishes a published view with no local files from a saved copy', () => {
    for (const state of ['local','saved']) {
      expect(studioSaveLabel({liveOnly:true,state})).toBe('Viewing the published version');
    }
    expect(studioSaveLabel({state:'local'})).toBe('Saved in this browser');
    expect(studioSaveLabel({state:'local',connected:true})).toBe('Saving');
    expect(studioSaveLabel({state:'saved'})).toBe('Saved');
  });
  it('never reports an unknown or failed write as saved', () => {
    expect(studioSaveLabel({state:'pending'})).toBe('Editing');
    expect(studioSaveLabel({state:'saving'})).toBe('Saving');
    expect(studioSaveLabel({state:'error'})).toBe('Not saved');
    expect(studioSaveLabel({state:'unknown'})).toBe('Save status unavailable');
  });
});
