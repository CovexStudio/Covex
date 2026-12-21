import { mimeOf } from './ideCanvasExport.js';

// Per mounted canvas. Only committed changes allocate or release object URLs.
// Keep a chosen image alive while the picker closes and Image decodes its size.
export function canvasMedia() {
  let snapshot = new Map();
  const subscribers = new Set();
  return {
    subscribe(callback) {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
    snapshot: () => snapshot,
    sync(files, paths) {
      let next;
      for (const [path, saved] of snapshot) {
        if (files?.[path] === saved.file) continue;
        if (saved.url) URL.revokeObjectURL(saved.url);
        (next ??= new Map(snapshot)).delete(path);
      }
      for (const path of paths) {
        const file = files?.[path];
        if (!path || !file || (next || snapshot).has(path)) continue;
        let url;
        try {
          url = URL.createObjectURL(new Blob([file.bytes || file.text || ''], { type: mimeOf(path) }));
        } catch { /* Leave the preview empty if object URLs are unavailable. */ }
        (next ??= new Map(snapshot)).set(path, { file, url });
      }
      if (!next) return;
      snapshot = next;
      for (const notify of subscribers) notify();
    },
    dispose() {
      for (const { url } of snapshot.values()) if (url) URL.revokeObjectURL(url);
      snapshot = new Map();
    },
  };
}
