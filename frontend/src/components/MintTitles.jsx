import { useLayoutEffect } from 'react';
import { accentTitles } from '../lib/mintTitles.js';

// Page titles and section subtitles keep one Kaspa-green word after each render.
export default function MintTitles() {
  useLayoutEffect(() => {
    const root = document.getElementById('root');
    if (!root) return undefined;
    const run = () => accentTitles(root);
    run();
    const observer = new MutationObserver(run);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);
  return null;
}
