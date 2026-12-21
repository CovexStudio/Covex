import { expect, it, vi } from 'vitest';
import { canvasMedia } from '../ideCanvasMedia.js';

it('shares image previews through picker close, cleans up replacements, deletions and unmounts', () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:next').mockReturnValueOnce('blob:last');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    const media = canvasMedia();
    const update = vi.fn();
    const unsubscribe = media.subscribe(update);
    const path = 'assets/star.svg';
    const files = { [path]: { text: '<svg/>' }, 'assets/photo.png': { bytes: new Uint8Array([0]) } };
    media.sync(files, [path, path, undefined, 'assets/missing.jpg']);
    const first = media.snapshot();
    expect(first.get(path).url).toBe('blob:first');
    expect(create.mock.calls[0][0].type).toBe('image/svg+xml');
    media.sync({ ...files }, []);
    media.sync(files, [path]);
    expect(media.snapshot()).toBe(first);
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
    const changed = { ...files, [path]: { text: '<svg width="8"/>' } };
    media.sync(changed, [path]);
    expect(media.snapshot().get(path).url).toBe('blob:next');
    expect(first.get(path).url).toBe('blob:first');
    expect(revoke).toHaveBeenCalledWith('blob:first');
    unsubscribe();
    media.sync({}, [path]);
    expect(media.snapshot().has(path)).toBe(false);
    expect(revoke).toHaveBeenCalledWith('blob:next');
    expect(update).toHaveBeenCalledTimes(2);
    media.sync(files, ['assets/photo.png']);
    expect(create.mock.calls[2][0].type).toBe('image/png');
    media.dispose();
    media.dispose();
    expect(revoke).toHaveBeenLastCalledWith('blob:last');
    expect(revoke).toHaveBeenCalledTimes(3);
    expect(media.snapshot().size).toBe(0);
  } finally { create.mockRestore(); revoke.mockRestore(); }
});
